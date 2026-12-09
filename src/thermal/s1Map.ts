import { ThermalConvergenceError, ThermalInputError } from "./errors";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  type EngineeringConfig,
  type EngineeringSteadyResult,
} from "./engineeringModel";
import { INSULATIONS, MAGNETS } from "./materials";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";

export interface S1MapInput {
  readonly geometry: MotorGeometry;
  readonly electrical: ElectricalConfig;
  readonly config: EngineeringConfig;
  readonly inletC?: number;
  readonly ambientC?: number;
  readonly flowLMin?: number;
  /** Override only the insulation safety limit for single-variable comparisons. */
  readonly insulationLimitC?: number;
}

export interface S1MapPoint {
  readonly speedRpm: number;
  readonly torqueNm: number;
  readonly powerKw: number;
  readonly currentA: number;
  readonly voltageV: number;
  readonly windingC: number;
  readonly hotspotC: number;
  readonly magnetC: number;
  readonly limitedBy:
    "current" | "voltage" | "insulation" | "magnet" | "thermal";
}

export interface S1MapResult {
  readonly points: S1MapPoint[];
  readonly baseSpeedRpm: number;
  readonly baseTorqueNm: number;
  readonly highSpeedMagnetLimited: boolean;
  readonly diagnostic?: string;
}

const S1_POINT_COUNT = 24;
const THERMAL_CURRENT_MULTIPLIER = 1.8;
const BISECTION_STEPS = 28;
const MIN_CURRENT_A = 1e-6;
const LIMIT_TOLERANCE_C = 1e-3;
const HIGH_SPEED_DIAGNOSTIC = "高速气隙隔热 · 建议评估转子油冷";

/** Build the 24-point S1 envelope with thermal and voltage/current ceilings. */
export function computeS1Map(input: S1MapInput): S1MapResult {
  const { geometry, electrical } = input;
  const baseSpeedRpm = electrical.speedRpm;
  const baseTorqueNm = (9549.2966 * electrical.ratedPowerKw) / baseSpeedRpm;
  const baseCurrentA = electrical.phaseCurrentA;
  const baseVoltageV = electrical.dcBusVoltageV;
  const maxSpeedRpm = 3 * baseSpeedRpm;
  const config = {
    ...(input.config ?? DEFAULT_ENGINEERING_CONFIG),
    materials: {
      ...(input.config?.materials ?? DEFAULT_ENGINEERING_CONFIG.materials),
    },
    waterway: {
      ...(input.config?.waterway ?? DEFAULT_ENGINEERING_CONFIG.waterway),
    },
    manualLossesW: {
      ...(input.config?.manualLossesW ??
        DEFAULT_ENGINEERING_CONFIG.manualLossesW),
    },
    lossModel: "s1_map",
  } as EngineeringConfig;
  const insulationLimitC =
    input.insulationLimitC ??
    INSULATIONS[config.materials.insulationId].ratedTempC;
  if (!Number.isFinite(insulationLimitC) || insulationLimitC <= 0) {
    throw new ThermalInputError("insulationLimitC 必须为有限正温度。");
  }
  const magnetLimitC = MAGNETS[config.materials.magnetId].ratedTempC;
  const points: S1MapPoint[] = [];

  const solveCurrent = (
    speedRpm: number,
    currentA: number,
    voltageV: number,
  ): EngineeringSteadyResult | null => {
    try {
      return solveEngineeringSteady({
        geometry,
        electrical: {
          ...electrical,
          speedRpm,
          phaseCurrentA: currentA,
          acVoltageV: voltageV,
        },
        config,
        inletC: input.inletC,
        ambientC: input.ambientC,
        flowLMin: input.flowLMin,
        operatingSpeedRpm: speedRpm,
        operatingTorqueNm: baseTorqueNm * (currentA / Math.max(1e-6, baseCurrentA)),
      });
    } catch (error) {
      // An overloaded candidate can cross the solver's runaway guard. Other
      // errors indicate invalid inputs or a numerical failure and must surface.
      if (
        error instanceof ThermalInputError ||
        error instanceof ThermalConvergenceError
      )
        return null;
      throw error;
    }
  };

  const withinLimits = (result: EngineeringSteadyResult): boolean =>
    result.endWindingHotspotC <= insulationLimitC + LIMIT_TOLERANCE_C &&
    result.nodeTemperatures.magnet <= magnetLimitC + LIMIT_TOLERANCE_C;

  for (let index = 0; index < S1_POINT_COUNT; index += 1) {
    const speedRpm = 500 + ((maxSpeedRpm - 500) * index) / (S1_POINT_COUNT - 1);
    const speedRatio = speedRpm / baseSpeedRpm;
    const voltageRatio = 1 / Math.max(1, speedRatio);
    const currentUpper =
      (THERMAL_CURRENT_MULTIPLIER * baseCurrentA) / Math.max(1, speedRatio);
    const voltageV = baseVoltageV * voltageRatio;

    // Solve a positive-current seed so invalid geometry/material inputs are
    // reported rather than mistaken for an infeasible overload candidate.
    let feasibleCurrent = Math.min(MIN_CURRENT_A, currentUpper);
    let feasibleResult = solveCurrent(speedRpm, feasibleCurrent, voltageV);
    if (!feasibleResult) {
      throw new ThermalInputError(
        `S1 基线求解失败：${speedRpm.toFixed(1)} rpm。`,
      );
    }
    let thermallyLimited = false;
    const upperResult = solveCurrent(speedRpm, currentUpper, voltageV);
    if (upperResult && withinLimits(upperResult)) {
      feasibleCurrent = currentUpper;
      feasibleResult = upperResult;
    } else {
      thermallyLimited = true;
      let infeasibleCurrent = currentUpper;
      for (let iteration = 0; iteration < BISECTION_STEPS; iteration += 1) {
        const midpoint = (feasibleCurrent + infeasibleCurrent) / 2;
        const candidate = solveCurrent(speedRpm, midpoint, voltageV);
        if (candidate && withinLimits(candidate)) {
          feasibleCurrent = midpoint;
          feasibleResult = candidate;
        } else {
          infeasibleCurrent = midpoint;
        }
      }
    }

    let limitedBy: S1MapPoint["limitedBy"];
    if (thermallyLimited) {
      if (
        feasibleResult.nodeTemperatures.magnet >=
        magnetLimitC - LIMIT_TOLERANCE_C
      ) {
        limitedBy = "magnet";
      } else if (
        feasibleResult.endWindingHotspotC >=
        insulationLimitC - LIMIT_TOLERANCE_C
      ) {
        limitedBy = "insulation";
      } else {
        limitedBy = "thermal";
      }
    } else {
      limitedBy = speedRatio > 1 ? "voltage" : "current";
    }

    const torqueNm = baseTorqueNm * (feasibleCurrent / baseCurrentA);
    points.push({
      speedRpm,
      torqueNm,
      powerKw: (torqueNm * speedRpm * 2 * Math.PI) / 60000,
      currentA: feasibleCurrent,
      voltageV,
      windingC: feasibleResult.nodeTemperatures.winding,
      hotspotC: feasibleResult.endWindingHotspotC,
      magnetC: feasibleResult.nodeTemperatures.magnet,
      limitedBy,
    });
  }

  const highSpeedMagnetLimited = points.some(
    (point) => point.speedRpm > baseSpeedRpm && point.limitedBy === "magnet",
  );
  return {
    points,
    baseSpeedRpm,
    baseTorqueNm,
    highSpeedMagnetLimited,
    ...(highSpeedMagnetLimited ? { diagnostic: HIGH_SPEED_DIAGNOSTIC } : {}),
  };
}
