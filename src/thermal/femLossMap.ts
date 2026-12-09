import { ThermalInputError } from "./errors";
export interface FemLossPoint {
  readonly speedRpm: number; readonly torqueNm: number; readonly windingW: number; readonly statorTeethW: number; readonly statorYokeW: number; readonly rotorIronW: number;
  readonly magnetW: number;
}
export interface FemLossMapSummary {
  readonly pointCount: number; readonly minSpeedRpm: number; readonly maxSpeedRpm: number; readonly minTorqueNm: number; readonly maxTorqueNm: number;
  readonly isRegularGrid: boolean;
}
export interface InterpolatedFemLosses {
  readonly winding: number; readonly statorTeeth: number; readonly statorYoke: number; readonly rotorIron: number; readonly magnet: number;
}
const MAX_FEM_POINTS = 600;
export const SAMPLE_MAXWELL_LOSS_MAP_CSV = [
  "speed_rpm,torque_nm,winding_w,stator_teeth_w,stator_yoke_w,rotor_iron_w,magnet_w",
  "500,0,12,24,16,3,1", "500,80,410,32,21,5,2", "500,160,1580,44,28,8,4", "500,240,3520,58,38,12,7", "500,320,6240,74,49,17,11",
  "3000,0,28,165,108,22,8", "3000,80,465,198,129,28,12", "3000,160,1740,245,160,36,19", "3000,240,3860,302,196,47,28", "3000,320,6820,368,240,60,39",
  "6000,0,65,420,275,58,22", "6000,80,580,485,316,72,31", "6000,160,2060,575,374,90,45", "6000,240,4480,680,442,114,62", "6000,320,5950,760,494,132,78",
  "9000,0,135,760,495,112,44", "9000,80,740,855,556,134,58", "9000,160,2420,980,638,162,79", "9000,240,3650,1090,708,186,96", "9000,320,4200,1160,754,204,110",
  "12000,0,240,1180,768,185,74", "12000,80,960,1295,842,214,95", "12000,160,2280,1440,936,248,122", "12000,240,2950,1530,994,272,138", "12000,320,3320,1595,1036,288,150",
].join("\n");
export const FEM_LOSS_MAP_TEMPLATE_CSV = [
  "# Ansys Maxwell / Motor-CAD / JMAG 电磁损耗表导入模板（单位：rpm, N·m, W）",
  "speed_rpm,torque_nm,winding_w,stator_teeth_w,stator_yoke_w,rotor_iron_w,magnet_w",
  "1000,20,180,55,36,8,4", "1000,50,620,68,44,11,7", "1000,90,1850,86,56,16,12",
  "3000,20,210,175,114,28,15", "3000,50,680,205,133,38,26", "3000,90,1980,248,162,52,40",
  "6000,20,290,410,266,72,42", "6000,50,820,468,304,88,58", "6000,90,1540,530,345,106,76",
].join("\n");
interface CompiledFemMap {
  readonly summary: FemLossMapSummary; readonly speeds: Float64Array; readonly torques: Float64Array;
  readonly grid?: Float64Array; // [sIdx * nT + tIdx] * 5
}
const COMPILED_CACHE = new WeakMap<readonly FemLossPoint[], CompiledFemMap>();
export function validateFemLossMap(points: readonly FemLossPoint[]): void {
  if (!Array.isArray(points) || points.length < 4) { throw new ThermalInputError("电磁损耗表至少需要 4 个工况点（建议 ≥ 2×2 转速/转矩网格）。"); }
  if (points.length > MAX_FEM_POINTS) { throw new ThermalInputError(`电磁损耗表工况点数不能超过 ${MAX_FEM_POINTS} 个。`); }
  let minS = Infinity, maxS = -Infinity, minT = Infinity, maxT = -Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]; if (!Number.isFinite(p.speedRpm) || p.speedRpm < 0 || p.speedRpm > 100000) { throw new ThermalInputError(`电磁损耗表第 ${i + 1} 点转速必须在 0–100000 rpm 之间。`); }
    if (!Number.isFinite(p.torqueNm) || p.torqueNm < 0 || p.torqueNm > 50000) { throw new ThermalInputError(`电磁损耗表第 ${i + 1} 点转矩必须在 0–50000 N·m 之间。`); }
    if (
      !Number.isFinite(p.windingW) || p.windingW < 0 || p.windingW > 500000 || !Number.isFinite(p.statorTeethW) || p.statorTeethW < 0 || p.statorTeethW > 500000 ||
      !Number.isFinite(p.statorYokeW) || p.statorYokeW < 0 || p.statorYokeW > 500000 ||
      !Number.isFinite(p.rotorIronW) || p.rotorIronW < 0 || p.rotorIronW > 500000 ||
      !Number.isFinite(p.magnetW) || p.magnetW < 0 || p.magnetW > 500000
    ) { throw new ThermalInputError(`电磁损耗表第 ${i + 1} 点损耗必须是非负有限功率 (W)。`); }
    if (p.speedRpm < minS) minS = p.speedRpm; if (p.speedRpm > maxS) maxS = p.speedRpm; if (p.torqueNm < minT) minT = p.torqueNm; if (p.torqueNm > maxT) maxT = p.torqueNm;
  }
  if (maxS - minS < 1e-6 && maxT - minT < 1e-6) { throw new ThermalInputError("电磁损耗表所有点重合，无法插值；请提供不同转速或转矩的工况点。"); }
}
function compileFemMap(points: readonly FemLossPoint[]): CompiledFemMap {
  const hit = COMPILED_CACHE.get(points); if (hit) return hit;
  validateFemLossMap(points); const speedArr = Array.from(new Set(points.map((p) => p.speedRpm))).sort((a, b) => a - b);
  const torqueArr = Array.from(new Set(points.map((p) => p.torqueNm))).sort((a, b) => a - b); const sMap = new Map<number, number>(speedArr.map((v, i) => [v, i]));
  const tMap = new Map<number, number>(torqueArr.map((v, i) => [v, i])); const nS = speedArr.length, nT = torqueArr.length;
  let isRegularGrid = nS >= 2 && nT >= 2 && nS * nT === points.length; let grid: Float64Array | undefined;
  if (isRegularGrid) {
    grid = new Float64Array(nS * nT * 5); const seen = new Uint8Array(nS * nT);
    for (const p of points) {
      const idx = sMap.get(p.speedRpm)! * nT + tMap.get(p.torqueNm)!; if (seen[idx]) { isRegularGrid = false; grid = undefined; break; } seen[idx] = 1; const base = idx * 5;
      grid[base] = p.windingW; grid[base + 1] = p.statorTeethW; grid[base + 2] = p.statorYokeW; grid[base + 3] = p.rotorIronW; grid[base + 4] = p.magnetW;
    }
  }
  const compiled: CompiledFemMap = {
    summary: { pointCount: points.length, minSpeedRpm: speedArr[0], maxSpeedRpm: speedArr[nS - 1], minTorqueNm: torqueArr[0], maxTorqueNm: torqueArr[nT - 1], isRegularGrid },
    speeds: Float64Array.from(speedArr),
    torques: Float64Array.from(torqueArr),
    grid,
  }; COMPILED_CACHE.set(points, compiled); return compiled;
}
export function parseFemLossMapCsv(csvText: string): FemLossPoint[] {
  if (typeof csvText !== "string" || csvText.trim().length === 0) { throw new ThermalInputError("电磁损耗表内容为空。"); }
  const rawLines = csvText.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("#"));
  if (rawLines.length === 0) throw new ThermalInputError("电磁损耗表未包含有效数据行。"); const split = (line: string) => line.split(/[,;\t]+/).map((c) => c.trim());
  const first = split(rawLines[0]); const hasHeader = first.some((c) => /[a-zA-Z\u4e00-\u9fff]/.test(c) && Number.isNaN(Number(c)));
  const rows = hasHeader ? rawLines.slice(1) : rawLines;
  const points: FemLossPoint[] = rows.map((row, idx) => {
    const cells = split(row); if (cells.length < 4 || cells.length > 7) { throw new ThermalInputError(`电磁损耗表第 ${idx + 1} 数据行列数为 ${cells.length}，须为 4–7 列。`); }
    const nums = cells.map(Number); if (nums.some((v) => !Number.isFinite(v))) { throw new ThermalInputError(`电磁损耗表第 ${idx + 1} 数据行存在非数值内容。`); }
    const [speedRpm, torqueNm, windingW] = nums;
    if (nums.length === 7) { return { speedRpm, torqueNm, windingW, statorTeethW: nums[3], statorYokeW: nums[4], rotorIronW: nums[5], magnetW: nums[6] }; }
    if (nums.length === 6) {
      return { speedRpm, torqueNm, windingW, statorTeethW: nums[3] * (200 / 330), statorYokeW: nums[3] * (130 / 330), rotorIronW: nums[4], magnetW: nums[5] };
    }
    const iron = nums[3];
    return { speedRpm, torqueNm, windingW, statorTeethW: iron * 0.54, statorYokeW: iron * 0.35, rotorIronW: iron * 0.11, magnetW: nums.length === 5 ? nums[4] : iron * 0.06 };
  }); compileFemMap(points); return points;
}
export function summarizeFemLossMap(points: readonly FemLossPoint[]): FemLossMapSummary { return compileFemMap(points).summary; }
function bracket(sorted: Float64Array, target: number): [number, number, number] {
  const n = sorted.length; if (n === 1 || target <= sorted[0]) return [0, 0, 0];
  if (target >= sorted[n - 1]) return [n - 1, n - 1, 0];
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sorted[mid] <= target) lo = mid; else hi = mid; } const span = sorted[hi] - sorted[lo];
  return [lo, hi, span > 1e-12 ? (target - sorted[lo]) / span : 0];
}
export function interpolateFemLossMap(
  points: readonly FemLossPoint[],
  speedRpm: number,
  torqueNm: number,
): InterpolatedFemLosses {
  const compiled = compileFemMap(points); const qSpeed = Math.max(0, speedRpm); const qTorque = Math.max(0, torqueNm);
  const { minSpeedRpm, maxSpeedRpm, minTorqueNm, maxTorqueNm } = compiled.summary;
  const speedScale = qSpeed > maxSpeedRpm && maxSpeedRpm > 1e-6 ? qSpeed / maxSpeedRpm : qSpeed < minSpeedRpm && minSpeedRpm > 1e-6 ? qSpeed / minSpeedRpm : 1;
  const torqueScale = qTorque > maxTorqueNm && maxTorqueNm > 1e-6 ? qTorque / maxTorqueNm : qTorque < minTorqueNm && minTorqueNm > 1e-6 ? qTorque / minTorqueNm : 1;
  const noLoadSpeedRoll = qTorque <= 1e-9 && qSpeed < minSpeedRpm && minSpeedRpm > 1e-6 ? (qSpeed / minSpeedRpm) ** 2 : 1; let w = 0, st = 0, sy = 0, ri = 0, mg = 0;
  if (compiled.grid) {
    const [s0, s1, a] = bracket(compiled.speeds, qSpeed); const [t0, t1, b] = bracket(compiled.torques, qTorque); const nT = compiled.torques.length; const g = compiled.grid;
    const i00 = (s0 * nT + t0) * 5, i10 = (s1 * nT + t0) * 5; const i01 = (s0 * nT + t1) * 5, i11 = (s1 * nT + t1) * 5;
    const w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w01 = (1 - a) * b, w11 = a * b; w = w00 * g[i00] + w10 * g[i10] + w01 * g[i01] + w11 * g[i11];
    st = w00 * g[i00 + 1] + w10 * g[i10 + 1] + w01 * g[i01 + 1] + w11 * g[i11 + 1]; sy = w00 * g[i00 + 2] + w10 * g[i10 + 2] + w01 * g[i01 + 2] + w11 * g[i11 + 2];
    ri = w00 * g[i00 + 3] + w10 * g[i10 + 3] + w01 * g[i01 + 3] + w11 * g[i11 + 3]; mg = w00 * g[i00 + 4] + w10 * g[i10 + 4] + w01 * g[i01 + 4] + w11 * g[i11 + 4];
  } else {
    const clampedS = Math.max(minSpeedRpm, Math.min(maxSpeedRpm, qSpeed)); const clampedT = Math.max(minTorqueNm, Math.min(maxTorqueNm, qTorque));
    const sSpan = Math.max(1, maxSpeedRpm - minSpeedRpm); const tSpan = Math.max(1, maxTorqueNm - minTorqueNm); let wSum = 0;
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i]; const ds = (clampedS - p.speedRpm) / sSpan; const dt = (clampedT - p.torqueNm) / tSpan; const d2 = ds * ds + dt * dt;
      if (d2 < 1e-16) { w = p.windingW; st = p.statorTeethW; sy = p.statorYokeW; ri = p.rotorIronW; mg = p.magnetW; wSum = 1; break; }
      const weight = 1 / (d2 + 1e-6); wSum += weight; w += weight * p.windingW; st += weight * p.statorTeethW; sy += weight * p.statorYokeW; ri += weight * p.rotorIronW;
      mg += weight * p.magnetW;
    }
    if (wSum !== 1) { w /= wSum; st /= wSum; sy /= wSum; ri /= wSum; mg /= wSum; }
  }
  return {
    winding: w * torqueScale ** 2 * noLoadSpeedRoll,
    statorTeeth: st * speedScale ** 1.35,
    statorYoke: sy * speedScale ** 1.35,
    rotorIron: ri * speedScale ** 1.4,
    magnet: mg * speedScale ** 1.5 * (torqueScale > 1 ? Math.sqrt(torqueScale) : 1),
  };
}
