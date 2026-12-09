import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ENGINEERING_CONFIG } from "../../src/thermal/engineeringModel";
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";
import {
  buildQSweep,
  currentQSweepPoint,
  focusedTemperatureDomain,
  Q_SWEEP_MAX_FLOW,
  Q_SWEEP_MIN_FLOW,
  qSweepSubtitle,
  type QSweepPoint,
} from "../../src/ui/TimelinePanel";
import {
  buildS1ChartData,
  S1_LIMIT_LABELS,
  S1_THERMAL_CLAMP_LABEL,
  s1LimitDisplayLabel,
  type S1ChartData,
} from "../../src/ui/S1MapChart";

const input = {
  geometry: DEFAULT_GEOMETRY,
  electrical: DEFAULT_ELECTRICAL,
  config: { ...DEFAULT_ENGINEERING_CONFIG, pumpId: "pump_40w" as const },
  inletC: 35,
  ambientC: 25,
};

function expectFiniteQSweep(points: readonly QSweepPoint[]): void {
  expect(points.length).toBeGreaterThan(0);
  for (const point of points) {
    expect(Number.isFinite(point.flowLMin)).toBe(true);
    expect(Number.isFinite(point.slotMeanC)).toBe(true);
    expect(Number.isFinite(point.hotspotC)).toBe(true);
    expect(Number.isFinite(point.pressureDropKPa)).toBe(true);
    expect(point.pressureDropKPa).toBeGreaterThanOrEqual(0);
  }
}

describe("Q-Sweep 图表数据", () => {
  let points: QSweepPoint[];

  beforeAll(() => {
    points = buildQSweep(input);
  }, 30_000);

  it("在 1–25 L/min 内返回 25 个有限采样点，并强制手动恒流", () => {
    expect(points).toHaveLength(25);
    expect(points[0].flowLMin).toBe(Q_SWEEP_MIN_FLOW);
    expect(points.at(-1)?.flowLMin).toBe(Q_SWEEP_MAX_FLOW);
    expect(
      points.every((point) => point.flowLMin >= 1 && point.flowLMin <= 25),
    ).toBe(true);
    expectFiniteQSweep(points);
    expect(points.at(-1)!.pressureDropKPa).toBeGreaterThan(
      points[0].pressureDropKPa,
    );
  });

  it("支持 49 点扫描并保持有限值", () => {
    expectFiniteQSweep(buildQSweep(input, 49));
  }, 30_000);

  it("labels manual and pump scans from the active hydraulic mode", () => {
    expect(qSweepSubtitle("manual", "standard_step")).toContain(
      "手动恒流扫描 · 1–25 L/min",
    );
    expect(qSweepSubtitle("pump_80w", "evtol_mission")).toContain(
      "流量特性扫描（圆点为当前水泵平衡工作点）",
    );
    expect(qSweepSubtitle("pump_80w", "evtol_mission")).toContain(
      "eVTOL 起降与巡航",
    );
  });

  it("将当前流量限制在扫描范围并吸附最近点", () => {
    expect(currentQSweepPoint(points, 12.6)?.flowLMin).toBe(13);
    expect(currentQSweepPoint(points, 100)?.flowLMin).toBe(25);
    expect(currentQSweepPoint(points, -5)?.flowLMin).toBe(1);
    expect(currentQSweepPoint(points, Number.NaN)?.flowLMin).toBe(1);
    expect(currentQSweepPoint([], 4)).toBeUndefined();
  });

  it("在热失控配置下明确报错而不是渲染空白曲线", () => {
    expect(() =>
      buildQSweep(
        {
          ...input,
          config: {
            ...input.config,
            lossMode: "manual",
            manualLossesW: {
              winding: 1_000_000,
              statorTeeth: 0,
              statorYoke: 0,
              rotorIron: 0,
              magnet: 0,
            },
          },
        },
        2,
      ),
    ).toThrow(/热失控/);
  });
});

describe("瞬态纵轴聚焦", () => {
  it("uses observed extrema with exactly 12% padding on both sides", () => {
    const domain = focusedTemperatureDomain([35, 55, 135, Number.NaN]);
    expect(domain.minimum).toBeCloseTo(23, 10);
    expect(domain.maximum).toBeCloseTo(147, 10);
  });

  it("keeps a finite nonzero domain for flat or empty series", () => {
    expect(focusedTemperatureDomain([42, 42])).toEqual({
      minimum: 41,
      maximum: 43,
    });
    expect(focusedTemperatureDomain([])).toEqual({ minimum: 0, maximum: 1 });
  });
});

describe("S1 双轴图表数据", () => {
  let chart: S1ChartData;

  beforeAll(() => {
    chart = buildS1ChartData(input, input, true);
  }, 30_000);

  it("将 A/B 各 24 点投影到有限的转矩与功率双轴", () => {
    expect(chart.maps).toHaveLength(2);
    expect(chart.points).toHaveLength(48);
    expect(chart.points.filter((point) => point.caseIndex === 0)).toHaveLength(
      24,
    );
    expect(chart.points.filter((point) => point.caseIndex === 1)).toHaveLength(
      24,
    );
    for (const point of chart.points) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.torqueY)).toBe(true);
      expect(Number.isFinite(point.powerY)).toBe(true);
      expect(Number.isFinite(point.torqueNm)).toBe(true);
      expect(Number.isFinite(point.powerKw)).toBe(true);
      expect(point.torqueY).not.toBe(point.powerY);
    }
    expect(chart.maxTorqueNm).toBeGreaterThan(47.75);
    expect(chart.maxPowerKw).toBeGreaterThan(15);
  });

  it("scales rated reference lines and axes from custom electrical inputs", () => {
    const electrical = {
      ...DEFAULT_ELECTRICAL,
      ratedPowerKw: 22,
      speedRpm: 4000,
      acVoltageV: 600,
      dcBusVoltageV: 800,
      phaseCurrentA: 55,
    };
    const custom = buildS1ChartData({ ...input, electrical });
    const ratedTorqueNm = (9549.2966 * 22) / 4000;
    expect(custom.ratedTorqueNm).toBeCloseTo(ratedTorqueNm, 12);
    expect(custom.ratedPowerKw).toBeCloseTo(22, 7);
    expect(custom.maxTorqueNm).toBeGreaterThanOrEqual(ratedTorqueNm * 1.08);
    expect(custom.maxPowerKw).toBeGreaterThanOrEqual(22 * 1.08);
    expect(custom.maxSpeedRpm).toBe(12000);
  }, 30_000);

  it("明确标注热平衡与绝缘温升形成的降额钳位包络", () => {
    const base = chart.points[0];
    for (const limitedBy of ["thermal", "insulation"] as const) {
      const label = s1LimitDisplayLabel({ ...base, limitedBy });
      expect(label).toContain(S1_THERMAL_CLAMP_LABEL);
      expect(label).toContain(S1_LIMIT_LABELS[limitedBy]);
    }
    expect(s1LimitDisplayLabel({ ...base, limitedBy: "voltage" })).toBe(
      S1_LIMIT_LABELS.voltage,
    );
  });

  it("全部瓶颈原因映射为中文且不暴露英文枚举", () => {
    expect(S1_LIMIT_LABELS).toEqual({
      current: "额定电流上限",
      voltage: "母线电压弱磁受限",
      magnet: "永磁高温退磁受限",
      insulation: "绕组绝缘超温受限",
      thermal: "热平衡受限",
    });
    for (const label of Object.values(S1_LIMIT_LABELS)) {
      expect(label).toMatch(/[\u4e00-\u9fff]/);
      expect(label).not.toMatch(/[a-z]/i);
    }
  });
});
