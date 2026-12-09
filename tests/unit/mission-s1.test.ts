import { beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import {
  integrateInsulationAging,
  MISSION_PROFILES,
  missionLossScaleAt,
  type InsulationAgingFrame,
  type MissionProfileId,
} from "../../src/thermal/mission";
import { computeS1Map, type S1MapResult } from "../../src/thermal/s1Map";
import { computeEngineeringEnvelope } from "../../src/thermal/envelope";
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

function config(patch: Partial<EngineeringConfig> = {}): EngineeringConfig {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, ...patch.materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway, ...patch.waterway },
    manualLossesW: {
      ...DEFAULT_ENGINEERING_CONFIG.manualLossesW,
      ...patch.manualLossesW,
    },
    ...patch,
  };
}

function agingFrame(
  timeSeconds: number,
  hotspotC: number,
  includeHotspot = true,
): InsulationAgingFrame {
  return {
    timeSeconds,
    nodeTemperatures: { winding: hotspotC - 5 },
    ...(includeHotspot ? { endWindingHotspotC: hotspotC } : {}),
  };
}

describe("mission profiles", () => {
  it.each<[MissionProfileId, number, number]>([
    ["standard_step", 0, 0.6],
    ["standard_step", 599.999, 0.6],
    ["standard_step", 600, 1],
    ["standard_step", 1800, 1],
    ["evtol_mission", 0, 1.9],
    ["evtol_mission", 89.999, 1.9],
    ["evtol_mission", 90, 0.7],
    ["evtol_mission", 1199.999, 0.7],
    ["evtol_mission", 1200, 2.1],
    ["evtol_mission", 1289.999, 2.1],
    ["evtol_mission", 1290, 1.2],
    ["evtol_mission", 1800, 1.2],
    ["ev_climb", 0, 1.6],
    ["ev_climb", 179.999, 1.6],
    ["ev_climb", 180, 1.25],
    ["ev_climb", 1079.999, 1.25],
    ["ev_climb", 1080, 1.85],
    ["ev_climb", 1199.999, 1.85],
    ["ev_climb", 1200, 0.4],
    ["ev_climb", 1800, 0.4],
  ])("%s at %s s uses loss scale %s", (profile, time, expected) => {
    expect(missionLossScaleAt(profile, time)).toBe(expected);
  });

  it("defines contiguous 1800 s segments with Chinese labels", () => {
    for (const profile of Object.values(MISSION_PROFILES)) {
      expect(profile.label).toMatch(/[\u4e00-\u9fff]/);
      expect(profile.segments[0].startS).toBe(0);
      expect(profile.segments.at(-1)?.endS).toBe(1800);
      for (let index = 1; index < profile.segments.length; index += 1) {
        expect(profile.segments[index].startS).toBe(
          profile.segments[index - 1].endS,
        );
      }
    }
  });
});

describe("insulation aging", () => {
  it("uses the Arrhenius class-temperature half-life rule over 1800 s", () => {
    const result = integrateInsulationAging(
      [agingFrame(0, 165), agingFrame(1800, 165)],
      155,
    );
    expect(result.equivalentRatedHours).toBeCloseTo(1, 12);
    expect(result.meanAcceleration).toBeCloseTo(2, 12);
    expect(result.peakHotspotC).toBe(165);
  });

  it("prefers end-winding hotspot and falls back to winding node temperature", () => {
    const preferred = integrateInsulationAging(
      [agingFrame(0, 175), agingFrame(1800, 175)],
      155,
    );
    const fallback = integrateInsulationAging(
      [agingFrame(0, 160, false), agingFrame(1800, 160, false)],
      155,
    );
    expect(preferred.equivalentRatedHours).toBeCloseTo(2, 12);
    expect(fallback.equivalentRatedHours).toBeCloseTo(0.5, 12);
    expect(fallback.peakHotspotC).toBe(155);
  });

  it("trapezoid-integrates unevenly spaced frames", () => {
    const result = integrateInsulationAging(
      [agingFrame(0, 155), agingFrame(600, 165), agingFrame(1800, 155)],
      155,
    );
    expect(result.equivalentRatedHours).toBeCloseTo(0.75, 12);
    expect(result.meanAcceleration).toBeCloseTo(1.5, 12);
  });
});

describe("S1 operating map", () => {
  let map: S1MapResult;

  beforeAll(() => {
    map = computeS1Map({
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      config: config(),
    });
  }, 30_000);

  it("returns 24 finite points from 500 rpm to three times rated speed", () => {
    expect(map.points).toHaveLength(24);
    expect(map.points[0].speedRpm).toBe(500);
    expect(map.points.at(-1)?.speedRpm).toBe(3 * DEFAULT_ELECTRICAL.speedRpm);
    expect(map.baseSpeedRpm).toBe(DEFAULT_ELECTRICAL.speedRpm);
    expect(map.baseTorqueNm).toBeCloseTo(
      (9549.2966 * DEFAULT_ELECTRICAL.ratedPowerKw) /
        DEFAULT_ELECTRICAL.speedRpm,
      12,
    );
    for (const point of map.points) {
      expect(
        Object.values(point).every(
          (value) => typeof value !== "number" || Number.isFinite(value),
        ),
      ).toBe(true);
      expect(point.currentA).toBeGreaterThan(0);
      expect(point.torqueNm).toBeGreaterThan(0);
      expect(point.powerKw).toBeCloseTo(
        (point.torqueNm * point.speedRpm * 2 * Math.PI) / 60000,
        12,
      );
    }
  });

  it("uses dynamic current/voltage ceilings and permits real high-speed thermal recovery", () => {
    for (const point of map.points) {
      const speedRatio = point.speedRpm / map.baseSpeedRpm;
      const voltageRatio = 1 / Math.max(1, speedRatio);
      expect(point.voltageV).toBeCloseTo(
        DEFAULT_ELECTRICAL.dcBusVoltageV * voltageRatio,
        12,
      );
      expect(point.currentA).toBeLessThanOrEqual(
        (1.8 * DEFAULT_ELECTRICAL.phaseCurrentA) / Math.max(1, speedRatio) +
          1e-8,
      );
      expect(point.torqueNm).toBeCloseTo(
        (map.baseTorqueNm * point.currentA) / DEFAULT_ELECTRICAL.phaseCurrentA,
        12,
      );
    }
    expect(
      map.points.some(
        (point, index) =>
          index > 0 && point.currentA > map.points[index - 1].currentA + 1e-6,
      ),
    ).toBe(true);
  });

  it("derives the complete external characteristic from custom electrical inputs", () => {
    const electrical = {
      ...DEFAULT_ELECTRICAL,
      ratedPowerKw: 22,
      speedRpm: 4000,
      acVoltageV: 600,
      dcBusVoltageV: 800,
      phaseCurrentA: 55,
    };
    const custom = computeS1Map({
      geometry: DEFAULT_GEOMETRY,
      electrical,
      config: config(),
    });
    expect(custom.baseSpeedRpm).toBe(4000);
    expect(custom.baseTorqueNm).toBeCloseTo((9549.2966 * 22) / 4000, 12);
    expect(custom.points.at(-1)?.speedRpm).toBe(12000);
    for (const point of custom.points) {
      const speedRatio = point.speedRpm / 4000;
      const voltageRatio = 1 / Math.max(1, speedRatio);
      expect(point.voltageV).toBeCloseTo(800 * voltageRatio, 12);
      expect(point.currentA).toBeLessThanOrEqual(
        (1.8 * 55) / Math.max(1, speedRatio) + 1e-8,
      );
      expect(point.torqueNm).toBeCloseTo(
        (custom.baseTorqueNm * point.currentA) / 55,
        12,
      );
    }
  });

  it("matches the envelope current limit at an exact rated-speed map point", () => {
    const electrical = {
      ...DEFAULT_ELECTRICAL,
      ratedPowerKw: 22,
      speedRpm: 1700,
      acVoltageV: 600,
      dcBusVoltageV: 800,
      phaseCurrentA: 55,
    };
    const s1Config = config();
    const custom = computeS1Map({
      geometry: DEFAULT_GEOMETRY,
      electrical,
      config: s1Config,
    });
    const ratedPoint = custom.points.find(
      (point) => point.speedRpm === electrical.speedRpm,
    );
    const envelope = computeEngineeringEnvelope({
      geometry: DEFAULT_GEOMETRY,
      electrical,
      config: s1Config,
    });
    expect(ratedPoint).toBeDefined();
    expect(ratedPoint!.currentA).toBeCloseTo(envelope.maximumS1CurrentA, 2);
  });

  it("reports high-speed magnet limiting with rotor-oil-cooling guidance", () => {
    expect(map.highSpeedMagnetLimited).toBe(true);
    expect(
      map.points.some(
        (point) =>
          point.speedRpm > map.baseSpeedRpm && point.limitedBy === "magnet",
      ),
    ).toBe(true);
    expect(map.diagnostic).toBe("高速气隙隔热 · 建议评估转子油冷");
  });
});
