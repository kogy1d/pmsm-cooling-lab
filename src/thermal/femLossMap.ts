import { ThermalInputError } from "./errors";

export interface FemLossPoint {
  readonly speedRpm: number;
  readonly torqueNm: number;
  readonly windingW: number;
  readonly statorTeethW: number;
  readonly statorYokeW: number;
  readonly rotorIronW: number;
  readonly magnetW: number;
}

export interface FemLossMapSummary {
  readonly pointCount: number;
  readonly minSpeedRpm: number;
  readonly maxSpeedRpm: number;
  readonly minTorqueNm: number;
  readonly maxTorqueNm: number;
  readonly isRegularGrid: boolean;
}

export interface InterpolatedFemLosses {
  readonly winding: number;
  readonly statorTeeth: number;
  readonly statorYoke: number;
  readonly rotorIron: number;
  readonly magnet: number;
}

const MAX_FEM_POINTS = 600;

/**
 * Calibrated 25-point (5 speeds × 5 torques) sample Ansys Maxwell 2D/3D FEM loss map
 * for an automotive 800V IPM hairpin traction motor (scaled cleanly around rated operating point).
 */
export const SAMPLE_MAXWELL_LOSS_MAP_CSV = [
  "speed_rpm,torque_nm,winding_w,stator_teeth_w,stator_yoke_w,rotor_iron_w,magnet_w",
  "500,0,12,24,16,3,1",
  "500,80,410,32,21,5,2",
  "500,160,1580,44,28,8,4",
  "500,240,3520,58,38,12,7",
  "500,320,6240,74,49,17,11",
  "3000,0,28,165,108,22,8",
  "3000,80,465,198,129,28,12",
  "3000,160,1740,245,160,36,19",
  "3000,240,3860,302,196,47,28",
  "3000,320,6820,368,240,60,39",
  "6000,0,65,420,275,58,22",
  "6000,80,580,485,316,72,31",
  "6000,160,2060,575,374,90,45",
  "6000,240,4480,680,442,114,62",
  "6000,320,5950,760,494,132,78",
  "9000,0,135,760,495,112,44",
  "9000,80,740,855,556,134,58",
  "9000,160,2420,980,638,162,79",
  "9000,240,3650,1090,708,186,96",
  "9000,320,4200,1160,754,204,110",
  "12000,0,240,1180,768,185,74",
  "12000,80,960,1295,842,214,95",
  "12000,160,2280,1440,936,248,122",
  "12000,240,2950,1530,994,272,138",
  "12000,320,3320,1595,1036,288,150",
].join("\n");

export const FEM_LOSS_MAP_TEMPLATE_CSV = [
  "# Ansys Maxwell / Motor-CAD / JMAG 电磁损耗表导入模板（单位：rpm, N·m, W）",
  "# 支持 7 列完整分项，或 4–5 列精简格式（speed_rpm, torque_nm, copper_w, iron_w [, magnet_w]）",
  "speed_rpm,torque_nm,winding_w,stator_teeth_w,stator_yoke_w,rotor_iron_w,magnet_w",
  "1000,20,180,55,36,8,4",
  "1000,50,620,68,44,11,7",
  "1000,90,1850,86,56,16,12",
  "3000,20,210,175,114,28,15",
  "3000,50,680,205,133,38,26",
  "3000,90,1980,248,162,52,40",
  "6000,20,290,410,266,72,42",
  "6000,50,820,468,304,88,58",
  "6000,90,1540,530,345,106,76",
].join("\n");

function splitCsvRow(line: string): string[] {
  return line
    .trim()
    .split(/[,;\t]+/)
    .map((cell) => cell.trim());
}

function isHeaderRow(cells: readonly string[]): boolean {
  return cells.some((cell) => /[a-zA-Z\u4e00-\u9fff]/.test(cell) && Number.isNaN(Number(cell)));
}

export function validateFemLossMap(points: readonly FemLossPoint[]): void {
  if (!Array.isArray(points) || points.length < 4) {
    throw new ThermalInputError("电磁损耗表至少需要 4 个工况点（建议 ≥ 2×2 转速/转矩网格）。");
  }
  if (points.length > MAX_FEM_POINTS) {
    throw new ThermalInputError(`电磁损耗表工况点数不能超过 ${MAX_FEM_POINTS} 个。`);
  }
  let minSpeed = Infinity;
  let maxSpeed = -Infinity;
  let minTorque = Infinity;
  let maxTorque = -Infinity;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (
      !Number.isFinite(point.speedRpm) ||
      point.speedRpm < 0 ||
      point.speedRpm > 100000
    ) {
      throw new ThermalInputError(`电磁损耗表第 ${index + 1} 点转速必须在 0–100000 rpm 之间。`);
    }
    if (
      !Number.isFinite(point.torqueNm) ||
      point.torqueNm < 0 ||
      point.torqueNm > 50000
    ) {
      throw new ThermalInputError(`电磁损耗表第 ${index + 1} 点转矩必须在 0–50000 N·m 之间。`);
    }
    for (const [field, value] of [
      ["windingW", point.windingW],
      ["statorTeethW", point.statorTeethW],
      ["statorYokeW", point.statorYokeW],
      ["rotorIronW", point.rotorIronW],
      ["magnetW", point.magnetW],
    ] as const) {
      if (!Number.isFinite(value) || value < 0 || value > 500000) {
        throw new ThermalInputError(`电磁损耗表第 ${index + 1} 点 ${field} 必须是非负有限功率 (W)。`);
      }
    }
    minSpeed = Math.min(minSpeed, point.speedRpm);
    maxSpeed = Math.max(maxSpeed, point.speedRpm);
    minTorque = Math.min(minTorque, point.torqueNm);
    maxTorque = Math.max(maxTorque, point.torqueNm);
  }
  if (maxSpeed - minSpeed < 1e-6 && maxTorque - minTorque < 1e-6) {
    throw new ThermalInputError("电磁损耗表所有点重合，无法插值；请提供不同转速或转矩的工况点。");
  }
}

/**
 * Parse Maxwell / Motor-CAD / JMAG CSV loss maps.
 * Accepted column layouts:
 * - 7 columns: speed_rpm, torque_nm, winding_w, stator_teeth_w, stator_yoke_w, rotor_iron_w, magnet_w
 * - 6 columns: speed_rpm, torque_nm, winding_w, stator_iron_w, rotor_iron_w, magnet_w
 * - 5 columns: speed_rpm, torque_nm, winding_w, iron_total_w, magnet_w
 * - 4 columns: speed_rpm, torque_nm, winding_w, iron_total_w
 */
export function parseFemLossMapCsv(csvText: string): FemLossPoint[] {
  if (typeof csvText !== "string" || csvText.trim().length === 0) {
    throw new ThermalInputError("电磁损耗表内容为空。");
  }
  const rawLines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  if (rawLines.length === 0) {
    throw new ThermalInputError("电磁损耗表未包含有效数据行。");
  }

  const firstCells = splitCsvRow(rawLines[0]);
  const dataLines = isHeaderRow(firstCells) ? rawLines.slice(1) : rawLines;
  const points: FemLossPoint[] = [];

  for (let rowIndex = 0; rowIndex < dataLines.length; rowIndex += 1) {
    const cells = splitCsvRow(dataLines[rowIndex]);
    if (cells.length < 4 || cells.length > 7) {
      throw new ThermalInputError(
        `电磁损耗表第 ${rowIndex + 1} 数据行列数为 ${cells.length}，须为 4–7 列（转速, 转矩, 铜损, 铁损...）。`,
      );
    }
    const nums = cells.map(Number);
    if (nums.some((value) => !Number.isFinite(value))) {
      throw new ThermalInputError(`电磁损耗表第 ${rowIndex + 1} 数据行存在非数值内容。`);
    }
    const [speedRpm, torqueNm] = nums;
    let windingW = 0;
    let statorTeethW = 0;
    let statorYokeW = 0;
    let rotorIronW = 0;
    let magnetW = 0;
    if (nums.length === 7) {
      [, , windingW, statorTeethW, statorYokeW, rotorIronW, magnetW] = nums;
    } else if (nums.length === 6) {
      const statorIronW = nums[3];
      windingW = nums[2];
      statorTeethW = statorIronW * (200 / 330);
      statorYokeW = statorIronW * (130 / 330);
      rotorIronW = nums[4];
      magnetW = nums[5];
    } else if (nums.length === 5) {
      const totalIronW = nums[3];
      windingW = nums[2];
      statorTeethW = totalIronW * 0.54;
      statorYokeW = totalIronW * 0.35;
      rotorIronW = totalIronW * 0.11;
      magnetW = nums[4];
    } else {
      const totalIronW = nums[3];
      windingW = nums[2];
      statorTeethW = totalIronW * 0.54;
      statorYokeW = totalIronW * 0.35;
      rotorIronW = totalIronW * 0.11;
      magnetW = totalIronW * 0.06;
    }
    points.push({
      speedRpm,
      torqueNm,
      windingW,
      statorTeethW,
      statorYokeW,
      rotorIronW,
      magnetW,
    });
  }

  validateFemLossMap(points);
  return points;
}

export function summarizeFemLossMap(points: readonly FemLossPoint[]): FemLossMapSummary {
  validateFemLossMap(points);
  const speeds = Array.from(new Set(points.map((point) => point.speedRpm))).sort((a, b) => a - b);
  const torques = Array.from(new Set(points.map((point) => point.torqueNm))).sort((a, b) => a - b);
  const keySet = new Set(points.map((point) => `${point.speedRpm}::${point.torqueNm}`));
  const isRegularGrid =
    speeds.length >= 2 &&
    torques.length >= 2 &&
    speeds.length * torques.length === keySet.size &&
    keySet.size === points.length;
  return {
    pointCount: points.length,
    minSpeedRpm: speeds[0],
    maxSpeedRpm: speeds[speeds.length - 1],
    minTorqueNm: torques[0],
    maxTorqueNm: torques[torques.length - 1],
    isRegularGrid,
  };
}

function bracketIndex(sorted: readonly number[], target: number): [number, number, number] {
  if (sorted.length === 1) return [0, 0, 0];
  const clamped = Math.max(sorted[0], Math.min(sorted[sorted.length - 1], target));
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const low = sorted[index];
    const high = sorted[index + 1];
    if (clamped >= low && clamped <= high) {
      const span = high - low;
      return [index, index + 1, span > 1e-12 ? (clamped - low) / span : 0];
    }
  }
  return [sorted.length - 1, sorted.length - 1, 0];
}

/**
 * Interpolate 5-node electromagnetic losses at (speedRpm, torqueNm).
 * - Uses exact clamped bilinear interpolation when points form a structured speed × torque grid.
 * - Falls back to normalized inverse-distance-squared (Shepard) interpolation for scattered clouds.
 */
export function interpolateFemLossMap(
  points: readonly FemLossPoint[],
  speedRpm: number,
  torqueNm: number,
): InterpolatedFemLosses {
  validateFemLossMap(points);
  const qSpeed = Math.max(0, speedRpm);
  const qTorque = Math.max(0, torqueNm);

  const speeds = Array.from(new Set(points.map((point) => point.speedRpm))).sort((a, b) => a - b);
  const torques = Array.from(new Set(points.map((point) => point.torqueNm))).sort((a, b) => a - b);
  const grid = new Map<string, FemLossPoint>();
  for (const point of points) {
    grid.set(`${point.speedRpm}::${point.torqueNm}`, point);
  }

  const isRegularGrid =
    speeds.length >= 2 &&
    torques.length >= 2 &&
    speeds.length * torques.length === grid.size &&
    grid.size === points.length;

  if (isRegularGrid) {
    const [s0, s1, alpha] = bracketIndex(speeds, qSpeed);
    const [t0, t1, beta] = bracketIndex(torques, qTorque);
    const p00 = grid.get(`${speeds[s0]}::${torques[t0]}`)!;
    const p10 = grid.get(`${speeds[s1]}::${torques[t0]}`)!;
    const p01 = grid.get(`${speeds[s0]}::${torques[t1]}`)!;
    const p11 = grid.get(`${speeds[s1]}::${torques[t1]}`)!;
    const bilerp = (field: keyof Omit<FemLossPoint, "speedRpm" | "torqueNm">): number =>
      (1 - alpha) * (1 - beta) * p00[field] +
      alpha * (1 - beta) * p10[field] +
      (1 - alpha) * beta * p01[field] +
      alpha * beta * p11[field];

    // Gentle physical extrapolation when queried slightly above max table torque/speed
    const speedOver = qSpeed > speeds[speeds.length - 1] && speeds[speeds.length - 1] > 1e-6
      ? qSpeed / speeds[speeds.length - 1]
      : 1;
    const torqueOver = qTorque > torques[torques.length - 1] && torques[torques.length - 1] > 1e-6
      ? qTorque / torques[torques.length - 1]
      : 1;

    return {
      winding: bilerp("windingW") * torqueOver ** 2,
      statorTeeth: bilerp("statorTeethW") * speedOver ** 1.35,
      statorYoke: bilerp("statorYokeW") * speedOver ** 1.35,
      rotorIron: bilerp("rotorIronW") * speedOver ** 1.4,
      magnet: bilerp("magnetW") * speedOver ** 1.5 * Math.sqrt(torqueOver),
    };
  }

  const speedSpan = Math.max(1, speeds[speeds.length - 1] - speeds[0]);
  const torqueSpan = Math.max(1, torques[torques.length - 1] - torques[0]);

  for (const point of points) {
    const ds = (qSpeed - point.speedRpm) / speedSpan;
    const dt = (qTorque - point.torqueNm) / torqueSpan;
    if (ds * ds + dt * dt < 1e-16) {
      return {
        winding: point.windingW,
        statorTeeth: point.statorTeethW,
        statorYoke: point.statorYokeW,
        rotorIron: point.rotorIronW,
        magnet: point.magnetW,
      };
    }
  }

  let weightSum = 0;
  let winding = 0;
  let statorTeeth = 0;
  let statorYoke = 0;
  let rotorIron = 0;
  let magnet = 0;

  for (const point of points) {
    const ds = (qSpeed - point.speedRpm) / speedSpan;
    const dt = (qTorque - point.torqueNm) / torqueSpan;
    const weight = 1 / (ds * ds + dt * dt + 1e-6);
    weightSum += weight;
    winding += weight * point.windingW;
    statorTeeth += weight * point.statorTeethW;
    statorYoke += weight * point.statorYokeW;
    rotorIron += weight * point.rotorIronW;
    magnet += weight * point.magnetW;
  }

  return {
    winding: winding / weightSum,
    statorTeeth: statorTeeth / weightSum,
    statorYoke: statorYoke / weightSum,
    rotorIron: rotorIron / weightSum,
    magnet: magnet / weightSum,
  };
}
