export type MissionProfileId = 'standard_step' | 'evtol_mission' | 'ev_climb';

export interface MissionSegment {
  readonly startS: number;
  readonly endS: number;
  readonly currentMultiplier: number;
  readonly label: string;
}

export interface MissionProfile {
  readonly label: string;
  readonly segments: readonly MissionSegment[];
}

export const MISSION_PROFILES: Readonly<Record<MissionProfileId, MissionProfile>> = Object.freeze({
  standard_step: Object.freeze({
    label: '标准阶跃任务',
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 600, currentMultiplier: 1, label: '基准负载（热源 ×0.6）' }),
      Object.freeze({ startS: 600, endS: 1800, currentMultiplier: 1, label: '额定负载' }),
    ]),
  }),
  evtol_mission: Object.freeze({
    label: 'eVTOL 起降与巡航',
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 90, currentMultiplier: 1.9, label: '起飞' }),
      Object.freeze({ startS: 90, endS: 1200, currentMultiplier: 0.7, label: '巡航' }),
      Object.freeze({ startS: 1200, endS: 1290, currentMultiplier: 2.1, label: '进近与悬停' }),
      Object.freeze({ startS: 1290, endS: 1800, currentMultiplier: 1.2, label: '降落与续航' }),
    ]),
  }),
  ev_climb: Object.freeze({
    label: '电动车爬坡与高速',
    segments: Object.freeze([
      Object.freeze({ startS: 0, endS: 180, currentMultiplier: 1.6, label: '低速爬坡' }),
      Object.freeze({ startS: 180, endS: 1080, currentMultiplier: 1.25, label: '中速巡航' }),
      Object.freeze({ startS: 1080, endS: 1200, currentMultiplier: 1.85, label: '高速超车' }),
      Object.freeze({ startS: 1200, endS: 1800, currentMultiplier: 0.4, label: '高速续航' }),
    ]),
  }),
});

const MISSION_DURATION_S = 1800;

/** Loss scale for one mission instant; segment ends are exclusive except 1800 s. */
export function missionLossScaleAt(profile: MissionProfileId, time: number): number {
  if (profile === 'standard_step') return time < 600 ? 0.6 : 1;
  const segments = MISSION_PROFILES[profile].segments;
  const boundedTime = Math.max(0, Math.min(MISSION_DURATION_S, time));
  const segment = segments.find(({ startS, endS }) => (
    boundedTime >= startS && (boundedTime < endS || boundedTime === MISSION_DURATION_S && endS === MISSION_DURATION_S)
  ));
  return segment?.currentMultiplier ?? segments[segments.length - 1].currentMultiplier;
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
    integratedAfSeconds += (current.time - previous.time) * (
      accelerationFactor(previous.hotspot, classTempC)
      + accelerationFactor(current.hotspot, classTempC)
    ) / 2;
  }

  return {
    equivalentRatedHours: integratedAfSeconds / 3600,
    meanAcceleration: integratedAfSeconds / MISSION_DURATION_S,
    peakHotspotC: Math.max(...unique.map(({ hotspot }) => hotspot)),
  };
}
