import { ThermalConvergenceError, ThermalInputError } from "./errors";
import { createSteadySweepEvaluator, type EngineeringConfig, type FastSteadySample } from "./engineeringModel";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";
export interface CalibrationInput {
  geometry: MotorGeometry; electrical: ElectricalConfig; config: EngineeringConfig; inletC?: number; ambientC?: number; flowLMin?: number; measuredWindingC: number;
  measuredYokeC: number;
}
export interface CalibrationResult { slotScale: number; contactScale: number; predictedWindingC: number; predictedYokeC: number; maxErrorC: number; converged: boolean; }
const MIN_SCALE = 0.2; const MAX_SCALE = 5; const OUTER_BISECTIONS = 28; const INNER_BISECTIONS = 24; const TARGET_ERROR_C = 0.04; const INNER_TARGET_ERROR_C = 0.008;
interface Candidate {
  readonly sample: FastSteadySample | null; readonly slotScale: number; readonly contactScale: number; readonly windingErrorC: number; readonly yokeErrorC: number;
  readonly contactMatched: boolean;
}
const maxErr = (c: Candidate) => Math.max(Math.abs(c.windingErrorC), Math.abs(c.yokeErrorC));
const describeFail = (c: Candidate) => {
  const res = Number.isFinite(maxErr(c)) ? `${maxErr(c).toFixed(1)} ℃` : "超温"; return `热阻倍率在 [0.2×, 5.0×] 范围内未找到精确匹配解（最小残余偏差 ${res}），请检查实测温度与损耗输入是否自洽`;
};
export function solveThermalCalibration(input: CalibrationInput): CalibrationResult {
  if (typeof input !== "object" || input === null) throw new TypeError("CalibrationInput 必须是对象。");
  if (!Number.isFinite(input.measuredWindingC) || !Number.isFinite(input.measuredYokeC)) { throw new ThermalInputError("实测绕组与定子轭温度必须是有限数值。"); }
  if (typeof input.config !== "object" || input.config === null) throw new TypeError("config 必须是对象。");
  const evaluator = createSteadySweepEvaluator({
    geometry: input.geometry,
    electrical: input.electrical,
    config: { ...input.config, slotResistanceScale: 1, contactResistanceScale: 1 },
    inletC: input.inletC,
    ambientC: input.ambientC,
    flowLMin: input.flowLMin,
  });
  {
    let s = 1, c = 1;
    for (let iter = 0; iter < 14; iter += 1) {
      const f0 = evaluator.evalResistanceScales(s, c); if (!f0) break; const ew = f0.windingC - input.measuredWindingC; const ey = f0.statorYokeC - input.measuredYokeC;
      if (Math.max(Math.abs(ew), Math.abs(ey)) < 1e-4 && s >= MIN_SCALE && s <= MAX_SCALE && c >= MIN_SCALE && c <= MAX_SCALE) {
        return {
          slotScale: s,
          contactScale: c,
          predictedWindingC: f0.windingC,
          predictedYokeC: f0.statorYokeC,
          maxErrorC: Math.max(Math.abs(ew), Math.abs(ey)),
          converged: true
        };
      }
      const ds = 1e-4 * Math.max(0.2, s), dc = 1e-4 * Math.max(0.2, c); const fs = evaluator.evalResistanceScales(s + ds, c);
      const fc = evaluator.evalResistanceScales(s, c + dc); if (!fs || !fc) break; const j00 = (fs.windingC - f0.windingC) / ds, j01 = (fc.windingC - f0.windingC) / dc;
      const j10 = (fs.statorYokeC - f0.statorYokeC) / ds, j11 = (fc.statorYokeC - f0.statorYokeC) / dc; const det = j00 * j11 - j01 * j10;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-12) break; const stepS = (j11 * ew - j01 * ey) / det; const stepC = (-j10 * ew + j00 * ey) / det;
      const damp = Math.min(1, 0.75 / Math.max(0.75, Math.abs(stepS) / Math.max(0.2, s), Math.abs(stepC) / Math.max(0.2, c)));
      s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, s - damp * stepS)); c = Math.max(MIN_SCALE, Math.min(MAX_SCALE, c - damp * stepC));
    }
  }
  const makeCand = (slotScale: number, contactScale: number): Candidate => {
    const sample = evaluator.evalResistanceScales(slotScale, contactScale);
    if (!sample) return { sample: null, slotScale, contactScale, windingErrorC: Infinity, yokeErrorC: Infinity, contactMatched: false };
    const windingErrorC = sample.windingC - input.measuredWindingC; const yokeErrorC = sample.statorYokeC - input.measuredYokeC;
    return { sample, slotScale, contactScale, windingErrorC, yokeErrorC, contactMatched: Math.abs(yokeErrorC) <= INNER_TARGET_ERROR_C };
  };
  const matchContact = (slotScale: number): Candidate => {
    let lo = MIN_SCALE, hi = MAX_SCALE; let best = makeCand(slotScale, lo);
    if (!best.sample || Math.abs(best.yokeErrorC) <= INNER_TARGET_ERROR_C || best.yokeErrorC > 0) return best;
    const hiCand = makeCand(slotScale, hi);
    if (hiCand.sample) { if (Math.abs(hiCand.yokeErrorC) <= INNER_TARGET_ERROR_C || hiCand.yokeErrorC < 0) return hiCand; best = hiCand; }
    for (let i = 0; i < INNER_BISECTIONS; i += 1) {
      const mid = (lo + hi) * 0.5; const cand = makeCand(slotScale, mid); if (!cand.sample) { hi = mid; continue; }
      if (Math.abs(cand.yokeErrorC) < Math.abs(best.yokeErrorC) || cand.contactMatched) best = cand; if (cand.contactMatched) return cand;
      if (cand.yokeErrorC > 0) hi = mid; else lo = mid;
    }
    return best;
  }; const better = (a: Candidate, b: Candidate) => (a.contactMatched !== b.contactMatched ? (a.contactMatched ? a : b) : maxErr(a) <= maxErr(b) ? a : b);
  const toRes = (c: Candidate): CalibrationResult => {
    if (!c.sample) throw new ThermalConvergenceError("热阻标定落入超温区，无法返回有限温度。");
    return { slotScale: c.slotScale, contactScale: c.contactScale, predictedWindingC: c.sample.windingC, predictedYokeC: c.sample.statorYokeC, maxErrorC: maxErr(c), converged: true };
  }; let lo = matchContact(MIN_SCALE); if (lo.contactMatched && maxErr(lo) < TARGET_ERROR_C) return toRes(lo);
  let hi = matchContact(MAX_SCALE); if (hi.contactMatched && maxErr(hi) < TARGET_ERROR_C) return toRes(hi);
  if (lo.windingErrorC > 0 || hi.windingErrorC < 0) throw new ThermalConvergenceError(describeFail(better(lo, hi))); let best = better(lo, hi);
  for (let i = 0; i < OUTER_BISECTIONS; i += 1) {
    const mid = (lo.slotScale + hi.slotScale) * 0.5; const cand = matchContact(mid); best = better(best, cand);
    if (cand.contactMatched && maxErr(cand) < TARGET_ERROR_C) return toRes(cand);
    if (cand.windingErrorC > 0) hi = cand; else lo = cand;
  }
  const fin = better(better(lo, hi), best); if (fin.contactMatched && maxErr(fin) < TARGET_ERROR_C) return toRes(fin);
  throw new ThermalConvergenceError(describeFail(fin));
}
