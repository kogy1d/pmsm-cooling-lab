import { ThermalInputError } from "./errors";

export type MissionProfileId =
  | "standard_step"
  | "s2_peak_overload"
  | "wltc_drive_cycle"
  | "evtol_mission"
  | "ev_climb"
  | "custom_csv";

export interface MissionSegment {
  readonly startS: number;
  readonly endS: number;
  readonly currentMultiplier: number;
  readonly speedMultiplier?: number;
  readonly label: string;
}

export interface MissionProfile {
  readonly label: string;
  readonly segments: readonly MissionSegment[];
}

export interface DutyCyclePoint {
  readonly timeS: number;
  readonly speedRpm: number;
  readonly torqueNm: number;
}

/**
 * Built-in 1800 s duty cycles.
 * Note: WLTC Class 3 (ISO 23274 / UN GTR No. 15) has an exact 1800 s total duration
 * (Low 0–589 s, Medium 589–1022 s, High 1022–1477 s, Extra-High 1477–1800 s).
 */
export const MISSION_PROFILES: Readonly<Record<MissionProfileId, MissionProfile>> = Object.freeze({
  standard_step: Object.freeze({
    label: "标准阶跃任务",
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 600, currentMultiplier: 1, label: "基准负载（热源 ×0.6）" }),
      Object.freeze({ startS: 600, endS: 1800, currentMultiplier: 1, label: "额定负载" }),
    ]),
  }),
  s2_peak_overload: Object.freeze({
    label: "S2 短时峰值过载（60s 陡坡冲刺）",
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 180, currentMultiplier: 1.0, speedMultiplier: 1.0, label: "额定热底" }),
      Object.freeze({ startS: 180, endS: 240, currentMultiplier: 2.25, speedMultiplier: 0.75, label: "60s 陡坡峰值 (2.25×)" }),
      Object.freeze({ startS: 240, endS: 780, currentMultiplier: 0.76, speedMultiplier: 1.05, label: "平路巡航回冷" }),
      Object.freeze({ startS: 780, endS: 840, currentMultiplier: 2.35, speedMultiplier: 1.22, label: "60s 极限超车 (2.35×)" }),
      Object.freeze({ startS: 840, endS: 1800, currentMultiplier: 0.95, speedMultiplier: 1.12, label: "高速稳态巡航" }),
    ]),
  }),
  wltc_drive_cycle: Object.freeze({
    label: "WLTC 城市—郊区—高速路谱",
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 320, currentMultiplier: 0.55, speedMultiplier: 0.35, label: "WLTC 低速拥堵启停" }),
      Object.freeze({ startS: 320, endS: 589, currentMultiplier: 0.92, speedMultiplier: 0.55, label: "WLTC 城市主干加速" }),
      Object.freeze({ startS: 589, endS: 820, currentMultiplier: 1.25, speedMultiplier: 0.85, label: "WLTC 郊区中速爬升" }),
      Object.freeze({ startS: 820, endS: 1022, currentMultiplier: 0.72, speedMultiplier: 0.78, label: "WLTC 郊区匀速滑行" }),
      Object.freeze({ startS: 1022, endS: 1280, currentMultiplier: 1.48, speedMultiplier: 1.18, label: "WLTC 快速路提速" }),
      Object.freeze({ startS: 1280, endS: 1477, currentMultiplier: 0.95, speedMultiplier: 1.12, label: "WLTC 快速路巡航" }),
      Object.freeze({ startS: 1477, endS: 1690, currentMultiplier: 1.78, speedMultiplier: 1.55, label: "WLTC 超高速 131km/h" }),
      Object.freeze({ startS: 1690, endS: 1800, currentMultiplier: 0.45, speedMultiplier: 0.65, label: "WLTC 减速回冷" }),
    ]),
  }),
  evtol_mission: Object.freeze({
    label: "eVTOL 起降与巡航",
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 90, currentMultiplier: 1.9, label: "起飞" }),
      Object.freeze({ startS: 90, endS: 1200, currentMultiplier: 0.7, label: "巡航" }),
      Object.freeze({ startS: 1200, endS: 1290, currentMultiplier: 2.1, label: "进近与悬停" }),
      Object.freeze({ startS: 1290, endS: 1800, currentMultiplier: 1.2, label: "降落与续航" }),
    ]),
  }),
  ev_climb: Object.freeze({
    label: "电动车爬坡与高速",
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 180, currentMultiplier: 1.6, label: "低速爬坡" }),
      Object.freeze({ startS: 180, endS: 1080, currentMultiplier: 1.25, label: "中速巡航" }),
      Object.freeze({ startS: 1080, endS: 1200, currentMultiplier: 1.85, label: "高速超车" }),
      Object.freeze({ startS: 1200, endS: 1800, currentMultiplier: 0.4, label: "高速续航" }),
    ]),
  }),
  custom_csv: Object.freeze({
    label: "自定义动态路谱 CSV",
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 1800, currentMultiplier: 1.0, speedMultiplier: 1.0, label: "CSV 动态时间序列" }),
    ]),
  }),
});

export const MISSION_DURATION_S = 1800;
const MAX_DUTY_POINTS = 2000;

export const SAMPLE_DUTY_CYCLE_CSV = [
  "time_s,speed_rpm,torque_nm",
  "0,1500,42",
  "120,2800,55",
  "180,2200,115",
  "240,2400,122",
  "270,3200,62",
  "540,3600,48",
  "780,3400,52",
  "810,4200,128",
  "870,4600,118",
  "930,4000,58",
  "1260,4800,66",
  "1440,5400,88",
  "1560,5600,92",
  "1680,3200,35",
  "1800,2000,28",
].join("\n");

export const DUTY_CYCLE_TEMPLATE_CSV = [
  "# 动态路谱导入模板（时间 0–1800 s，转速 rpm，轴端转矩 N·m）",
  "time_s,speed_rpm,torque_nm",
  "0,1500,30",
  "180,2200,110",
  "240,2200,110",
  "600,3500,48",
  "1200,4500,65",
  "1800,2500,25",
].join("\n");

export function validateDutyCycle(points: readonly DutyCyclePoint[]): void {
  if (!Array.isArray(points) || points.length < 2) {
    throw new ThermalInputError("动态路谱 CSV 至少需要 2 个时间采样点。");
  }
  if (points.length > MAX_DUTY_POINTS) {
    throw new ThermalInputError(`动态路谱采样点数不能超过 ${MAX_DUTY_POINTS} 行。`);
  }
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (!Number.isFinite(point.timeS) || point.timeS < 0 || point.timeS > MISSION_DURATION_S) {
      throw new ThermalInputError(`路谱第 ${index + 1} 点时间必须在 0–1800 s 范围内。`);
    }
    if (!Number.isFinite(point.speedRpm) || point.speedRpm < 0 || point.speedRpm > 100000) {
      throw new ThermalInputError(`路谱第 ${index + 1} 点转速必须在 0–100000 rpm 范围内。`);
    }
    if (!Number.isFinite(point.torqueNm) || point.torqueNm < 0 || point.torqueNm > 50000) {
      throw new ThermalInputError(`路谱第 ${index + 1} 点转矩必须在 0–50000 N·m 范围内。`);
    }
    if (index > 0 && point.timeS <= points[index - 1].timeS) {
      throw new ThermalInputError(`路谱第 ${index + 1} 点时间 (${point.timeS} s) 必须严格递增。`);
    }
  }
}

export function parseDutyCycleCsv(csvText: string): DutyCyclePoint[] {
  if (typeof csvText !== "string" || csvText.trim().length === 0) {
    throw new ThermalInputError("动态路谱 CSV 内容为空。");
  }
  const rawLines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  if (rawLines.length === 0) {
    throw new ThermalInputError("动态路谱 CSV 未包含有效数据行。");
  }
  const splitRow = (line: string) => line.split(/[,;\t]+/).map((cell) => cell.trim());
  const firstCells = splitRow(rawLines[0]);
  const hasHeader = firstCells.some(
    (cell) => /[a-zA-Z\u4e00-\u9fff]/.test(cell) && Number.isNaN(Number(cell)),
  );
  const dataLines = hasHeader ? rawLines.slice(1) : rawLines;

  const rawPoints: Array<{ timeS: number; speedRpm: number; torqueNm: number }> = [];
  for (let rowIndex = 0; rowIndex < dataLines.length; rowIndex += 1) {
    const cells = splitRow(dataLines[rowIndex]);
    if (cells.length < 3) {
      throw new ThermalInputError(
        `路谱第 ${rowIndex + 1} 数据行至少需要 3 列（time_s, speed_rpm, torque_nm）。`,
      );
    }
    const timeS = Number(cells[0]);
    const speedRpm = Number(cells[1]);
    const torqueNm = Number(cells[2]);
    if (![timeS, speedRpm, torqueNm].every(Number.isFinite)) {
      throw new ThermalInputError(`路谱第 ${rowIndex + 1} 数据行存在非数值内容。`);
    }
    rawPoints.push({ timeS, speedRpm, torqueNm });
  }

  // If uploaded cycle exceeds 1800 s, linearly compress time onto [0, 1800] so full cycle plays cleanly
  const maxTime = Math.max(...rawPoints.map((point) => point.timeS));
  const timeScale = maxTime > MISSION_DURATION_S ? MISSION_DURATION_S / maxTime : 1;
  const normalized = rawPoints.map((point) => ({
    timeS: Number((point.timeS * timeScale).toFixed(4)),
    speedRpm: point.speedRpm,
    torqueNm: point.torqueNm,
  }));

  validateDutyCycle(normalized);
  return normalized;
}

function findSegment(profile: MissionProfileId, time: number): MissionSegment {
  const segments = MISSION_PROFILES[profile].segments;
  const boundedTime = Math.max(0, Math.min(MISSION_DURATION_S, time));
  return (
    segments.find(
      ({ startS, endS }) =>
        boundedTime >= startS &&
        (boundedTime < endS ||
          (boundedTime === MISSION_DURATION_S && endS === MISSION_DURATION_S)),
    ) ?? segments[segments.length - 1]
  );
}

/** Loss scale for one mission instant; segment ends are exclusive except 1800 s. */
export function missionLossScaleAt(profile: MissionProfileId, time: number): number {
  if (profile === "standard_step") return time < 600 ? 0.6 : 1;
  return findSegment(profile, time).currentMultiplier;
}

export function missionSpeedScaleAt(profile: MissionProfileId, time: number): number {
  if (profile === "standard_step") return 1;
  return findSegment(profile, time).speedMultiplier ?? 1;
}

export interface MissionInstantState {
  readonly currentMultiplier: number;
  readonly speedMultiplier: number;
  readonly speedRpm: number;
  readonly torqueNm: number;
  readonly profileKind: "heat" | "current";
}

export function evaluateMissionInstant(
  profile: MissionProfileId,
  timeSeconds: number,
  baseSpeedRpm: number,
  baseTorqueNm: number,
  customDutyCycle?: readonly DutyCyclePoint[],
): MissionInstantState {
  const safeBaseSpeed = Math.max(1, baseSpeedRpm);
  const safeBaseTorque = Math.max(0.1, baseTorqueNm);
  const boundedTime = Math.max(0, Math.min(MISSION_DURATION_S, timeSeconds));

  if (profile === "custom_csv" && customDutyCycle && customDutyCycle.length >= 2) {
    let speedRpm = customDutyCycle[customDutyCycle.length - 1].speedRpm;
    let torqueNm = customDutyCycle[customDutyCycle.length - 1].torqueNm;
    if (boundedTime <= customDutyCycle[0].timeS) {
      speedRpm = customDutyCycle[0].speedRpm;
      torqueNm = customDutyCycle[0].torqueNm;
    } else {
      for (let index = 0; index < customDutyCycle.length - 1; index += 1) {
        const a = customDutyCycle[index];
        const b = customDutyCycle[index + 1];
        if (boundedTime >= a.timeS && boundedTime <= b.timeS) {
          const ratio = b.timeS > a.timeS ? (boundedTime - a.timeS) / (b.timeS - a.timeS) : 0;
          speedRpm = a.speedRpm + ratio * (b.speedRpm - a.speedRpm);
          torqueNm = a.torqueNm + ratio * (b.torqueNm - a.torqueNm);
          break;
        }
      }
    }
    return {
      currentMultiplier: torqueNm / safeBaseTorque,
      speedMultiplier: speedRpm / safeBaseSpeed,
      speedRpm,
      torqueNm,
      profileKind: "current",
    };
  }

  if (profile === "standard_step") {
    const scale = boundedTime < 600 ? 0.6 : 1;
    return {
      currentMultiplier: scale,
      speedMultiplier: 1,
      speedRpm: safeBaseSpeed,
      torqueNm: safeBaseTorque * Math.sqrt(scale),
      profileKind: "heat",
    };
  }

  const currentMultiplier = missionLossScaleAt(profile, boundedTime);
  const speedMultiplier = missionSpeedScaleAt(profile, boundedTime);
  return {
    currentMultiplier,
    speedMultiplier,
    speedRpm: safeBaseSpeed * speedMultiplier,
    torqueNm: safeBaseTorque * currentMultiplier,
    profileKind: "current",
  };
}

export interface InsulationAgingFrame {
  readonly timeSeconds: number;
  readonly nodeTemperatures: { readonly winding: number };
  readonly endWindingHotspotC?: number;
}

export interface InsulationAgingResult {
  readonly equivalentRatedHours: number;
  readonly meanAcceleration: number;
  readonly peakHotspotC: number;
}

function accelerationFactor(hotspotC: number, classTempC: number): number {
  return 2 ** ((hotspotC - classTempC) / 10);
}

/**
 * Arrhenius aging over the 1800 s mission. Uneven frame spacing is supported;
 * missing mission endpoints are held at the nearest sampled hotspot.
 */
export function integrateInsulationAging(
  frames: readonly InsulationAgingFrame[],
  classTempC: number,
): InsulationAgingResult {
  if (frames.length === 0) {
    return { equivalentRatedHours: 0, meanAcceleration: 0, peakHotspotC: classTempC };
  }

  const samples = frames
    .map((frame) => ({
      time: Math.max(0, Math.min(MISSION_DURATION_S, frame.timeSeconds)),
      hotspot: frame.endWindingHotspotC ?? frame.nodeTemperatures.winding,
    }))
    .filter(({ time, hotspot }) => Number.isFinite(time) && Number.isFinite(hotspot))
    .sort((a, b) => a.time - b.time);
  if (samples.length === 0) {
    return { equivalentRatedHours: 0, meanAcceleration: 0, peakHotspotC: classTempC };
  }

  const unique: Array<{ time: number; hotspot: number }> = [];
  for (const sample of samples) {
    if (unique.length === 0 || sample.time !== unique[unique.length - 1].time) unique.push(sample);
  }
  if (unique[0].time > 0) unique.unshift({ time: 0, hotspot: unique[0].hotspot });
  if (unique[unique.length - 1].time < MISSION_DURATION_S) {
    unique.push({ time: MISSION_DURATION_S, hotspot: unique[unique.length - 1].hotspot });
  }

  let integratedAfSeconds = 0;
  for (let index = 1; index < unique.length; index += 1) {
    const previous = unique[index - 1];
    const current = unique[index];
    integratedAfSeconds +=
      ((current.time - previous.time) *
        (accelerationFactor(previous.hotspot, classTempC) +
          accelerationFactor(current.hotspot, classTempC))) /
      2;
  }

  return {
    equivalentRatedHours: integratedAfSeconds / 3600,
    meanAcceleration: integratedAfSeconds / MISSION_DURATION_S,
    peakHotspotC: Math.max(...unique.map(({ hotspot }) => hotspot)),
  };
}
