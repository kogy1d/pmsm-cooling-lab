import { ThermalConvergenceError, ThermalInputError } from "./errors";
import {
  solveEngineeringSteady,
  type EngineeringConfig,
  type EngineeringSteadyResult,
} from "./engineeringModel";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";

export interface CalibrationInput {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  config: EngineeringConfig;
  inletC?: number;
  ambientC?: number;
  flowLMin?: number;
  measuredWindingC: number;
  measuredYokeC: number;
}

export interface CalibrationResult {
  slotScale: number;
  contactScale: number;
  predictedWindingC: number;
  predictedYokeC: number;
  maxErrorC: number;
  converged: boolean;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const OUTER_BISECTIONS = 32;
const INNER_BISECTIONS = 24;
const TARGET_ERROR_C = 0.1;
const INNER_TARGET_ERROR_C = 0.02;

type TemperatureSample =
  | { readonly kind: "temperature"; readonly result: EngineeringSteadyResult }
  | { readonly kind: "overtemperature" };

interface CalibrationCandidate {
  readonly sample: TemperatureSample;
  readonly slotScale: number;
  readonly contactScale: number;
  readonly windingErrorC: number;
  readonly yokeErrorC: number;
  readonly contactMatched: boolean;
}

function maxError(candidate: CalibrationCandidate): number {
  return Math.max(
    Math.abs(candidate.windingErrorC),
    Math.abs(candidate.yokeErrorC),
  );
}

function describeCandidate(candidate: CalibrationCandidate): string {
  const residual = Number.isFinite(maxError(candidate))
    ? `${maxError(candidate).toFixed(1)} ℃`
    : "超温";
  return `热阻倍率在 [0.2×, 5.0×] 范围内未找到精确匹配解（最小残余偏差 ${residual}），请检查实测温度与损耗输入是否自洽`;
}

/**
 * Match measured winding/yoke temperatures by nested monotone bisection.
 * The contact resistance is inverted first to hold the measured yoke temperature;
 * the slot resistance is then inverted against the winding temperature.
 */
export function solveThermalCalibration(
  input: CalibrationInput,
): CalibrationResult {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("CalibrationInput 必须是对象。");
  }
  if (
    !Number.isFinite(input.measuredWindingC) ||
    !Number.isFinite(input.measuredYokeC)
  ) {
    throw new ThermalInputError("实测绕组与定子轭温度必须是有限数值。");
  }
  if (typeof input.config !== "object" || input.config === null) {
    throw new TypeError("config 必须是对象。");
  }

  const solveAt = (
    slotScale: number,
    contactScale: number,
  ): TemperatureSample => {
    // Construct a fresh object so neither the caller's config nor previous trials mutate.
    const config = {
      ...input.config,
      slotResistanceScale: slotScale,
      contactResistanceScale: contactScale,
    };
    try {
      return {
        kind: "temperature",
        result: solveEngineeringSteady({
          geometry: input.geometry,
          electrical: input.electrical,
          config,
          inletC: input.inletC,
          ambientC: input.ambientC,
          flowLMin: input.flowLMin,
        }),
      };
    } catch (error) {
      // A rejected high-resistance trial is the upper (too-hot) bracket, not a
      // reason to abort an otherwise valid calibration.
      if (error instanceof ThermalInputError)
        return { kind: "overtemperature" };
      throw error;
    }
  };

  const makeCandidate = (
    sample: TemperatureSample,
    slotScale: number,
    contactScale: number,
  ): CalibrationCandidate => {
    if (sample.kind === "overtemperature") {
      return {
        sample,
        slotScale,
        contactScale,
        windingErrorC: Number.POSITIVE_INFINITY,
        yokeErrorC: Number.POSITIVE_INFINITY,
        contactMatched: false,
      };
    }
    const windingErrorC =
      sample.result.nodeTemperatures.winding - input.measuredWindingC;
    const yokeErrorC =
      sample.result.nodeTemperatures.statorYoke - input.measuredYokeC;
    return {
      sample,
      slotScale,
      contactScale,
      windingErrorC,
      yokeErrorC,
      contactMatched: Math.abs(yokeErrorC) <= INNER_TARGET_ERROR_C,
    };
  };

  const matchContact = (slotScale: number): CalibrationCandidate => {
    let low = MIN_SCALE;
    let high = MAX_SCALE;
    let best = makeCandidate(solveAt(slotScale, low), slotScale, low);
    if (best.sample.kind === "overtemperature") return best;
    if (Math.abs(best.yokeErrorC) <= INNER_TARGET_ERROR_C) return best;

    // Even the largest permitted contact resistance cannot reach the measured yoke.
    if (best.yokeErrorC > 0) return best;
    const highSample = solveAt(slotScale, high);
    const highCandidate = makeCandidate(highSample, slotScale, high);
    if (highSample.kind === "temperature") {
      if (Math.abs(highCandidate.yokeErrorC) <= INNER_TARGET_ERROR_C)
        return highCandidate;
      if (highCandidate.yokeErrorC < 0) return highCandidate;
      best = highCandidate;
    }

    for (let iteration = 0; iteration < INNER_BISECTIONS; iteration += 1) {
      const contactScale = (low + high) / 2;
      const candidate = makeCandidate(
        solveAt(slotScale, contactScale),
        slotScale,
        contactScale,
      );
      if (candidate.sample.kind === "overtemperature") {
        high = contactScale;
        continue;
      }
      if (
        Math.abs(candidate.yokeErrorC) < Math.abs(best.yokeErrorC) ||
        candidate.contactMatched
      ) {
        best = candidate;
      }
      if (candidate.contactMatched) return candidate;
      if (candidate.yokeErrorC > 0) high = contactScale;
      else low = contactScale;
    }
    return best;
  };

  const better = (
    a: CalibrationCandidate,
    b: CalibrationCandidate,
  ): CalibrationCandidate => {
    if (a.contactMatched !== b.contactMatched) return a.contactMatched ? a : b;
    return maxError(a) <= maxError(b) ? a : b;
  };

  let low = matchContact(MIN_SCALE);
  if (low.contactMatched && maxError(low) < TARGET_ERROR_C) {
    return toResult(low);
  }
  let high = matchContact(MAX_SCALE);
  if (high.contactMatched && maxError(high) < TARGET_ERROR_C) {
    return toResult(high);
  }

  // Winding temperature increases with slot resistance along the yoke-matched
  // contact branch. Values outside the bracket cannot satisfy both measurements.
  if (low.windingErrorC > 0 || high.windingErrorC < 0) {
    throw new ThermalConvergenceError(describeCandidate(better(low, high)));
  }

  let best = better(low, high);
  for (let iteration = 0; iteration < OUTER_BISECTIONS; iteration += 1) {
    const slotScale = (low.slotScale + high.slotScale) / 2;
    const candidate = matchContact(slotScale);
    best = better(best, candidate);
    if (candidate.contactMatched && maxError(candidate) < TARGET_ERROR_C) {
      return toResult(candidate);
    }
    if (candidate.windingErrorC > 0) high = candidate;
    else low = candidate;
  }

  const finalCandidate = better(better(low, high), best);
  if (
    finalCandidate.contactMatched &&
    maxError(finalCandidate) < TARGET_ERROR_C
  ) {
    return toResult(finalCandidate);
  }
  throw new ThermalConvergenceError(describeCandidate(finalCandidate));
}

function toResult(candidate: CalibrationCandidate): CalibrationResult {
  if (candidate.sample.kind !== "temperature") {
    throw new ThermalConvergenceError("热阻标定落入超温区，无法返回有限温度。");
  }
  return {
    slotScale: candidate.slotScale,
    contactScale: candidate.contactScale,
    predictedWindingC: candidate.sample.result.nodeTemperatures.winding,
    predictedYokeC: candidate.sample.result.nodeTemperatures.statorYoke,
    maxErrorC: maxError(candidate),
    converged: true,
  };
}
