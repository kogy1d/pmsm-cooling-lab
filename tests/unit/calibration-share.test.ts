import { describe, expect, it } from "vitest";
import { solveThermalCalibration } from "../../src/thermal/calibration";
import {
  ThermalConvergenceError,
  ThermalInputError,
} from "../../src/thermal/errors";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import {
  buildShareUrl,
  generateMarkdownReport,
  parseLabState,
  parseShareUrl,
  serializeLabState,
  type LabStateV2,
} from "../../src/thermal/share";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

type ResistanceScaleConfig = EngineeringConfig & {
  slotResistanceScale: number;
  contactResistanceScale: number;
};

function engineeringConfig(): ResistanceScaleConfig {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway },
    manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW },
    slotResistanceScale: 1,
    contactResistanceScale: 1,
  };
}

function labState(): LabStateV2 {
  return {
    version: 2,
    geometry: { ...DEFAULT_GEOMETRY },
    electrical: { ...DEFAULT_ELECTRICAL },
    engineeringA: engineeringConfig(),
    engineeringB: engineeringConfig(),
    boundaries: { ...DEFAULT_BOUNDARIES },
    flowA: 2,
    flowB: 8,
    experimentMode: "ab",
    resultMode: "transient",
    frameIndex: 1800,
    selectedPart: "statorYoke",
    colorMaxC: 180,
    missionProfileId: "城市通勤·高温峰值",
  };
}

describe("thermal resistance calibration", () => {
  it("recovers unit resistance scales from synthetic default steady measurements", () => {
    const measured = solveEngineeringSteady();
    const result = solveThermalCalibration({
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      config: DEFAULT_ENGINEERING_CONFIG,
      measuredWindingC: measured.nodeTemperatures.winding,
      measuredYokeC: measured.nodeTemperatures.statorYoke,
    });

    expect(result.converged).toBe(true);
    expect(result.maxErrorC).toBeLessThan(0.1);
    expect(
      Math.abs(result.predictedWindingC - measured.nodeTemperatures.winding),
    ).toBeLessThan(0.1);
    expect(
      Math.abs(result.predictedYokeC - measured.nodeTemperatures.statorYoke),
    ).toBeLessThan(0.1);
    expect(Math.abs(result.slotScale - 1)).toBeLessThan(0.02);
    expect(Math.abs(result.contactScale - 1)).toBeLessThan(0.02);
  });

  it.each([
    [1.6, 2.4],
    [0.35, 4.2],
    [4.2, 0.35],
  ])(
    "recovers non-unit resistance scales (%s, %s) from synthetic measurements",
    (slotScale, contactScale) => {
      const sourceConfig: ResistanceScaleConfig = {
        ...engineeringConfig(),
        slotResistanceScale: slotScale,
        contactResistanceScale: contactScale,
      };
      const measured = solveEngineeringSteady({ config: sourceConfig });
      const result = solveThermalCalibration({
        geometry: DEFAULT_GEOMETRY,
        electrical: DEFAULT_ELECTRICAL,
        config: DEFAULT_ENGINEERING_CONFIG,
        measuredWindingC: measured.nodeTemperatures.winding,
        measuredYokeC: measured.nodeTemperatures.statorYoke,
      });

      expect(result.converged).toBe(true);
      expect(result.maxErrorC).toBeLessThan(0.1);
      expect(Math.abs(result.slotScale - slotScale)).toBeLessThan(0.02);
      expect(Math.abs(result.contactScale - contactScale)).toBeLessThan(0.02);
    },
  );

  it("throws a Chinese friendly diagnostic when measured temperatures are incompatible", () => {
    const measured = solveEngineeringSteady();
    let error: unknown;
    try {
      solveThermalCalibration({
        geometry: DEFAULT_GEOMETRY,
        electrical: DEFAULT_ELECTRICAL,
        config: DEFAULT_ENGINEERING_CONFIG,
        measuredWindingC: 500,
        measuredYokeC: measured.nodeTemperatures.statorYoke,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ThermalConvergenceError);
    const message = (error as Error).message;
    expect(message).toContain("热阻倍率在 [0.2×, 5.0×] 范围内未找到精确匹配解");
    expect(message).toContain("请检查实测温度与损耗输入是否自洽");
    expect(message).not.toContain("slot=");
    expect(message).not.toContain("maxError=");
  });

  it("rejects non-finite measurements", () => {
    expect(() =>
      solveThermalCalibration({
        geometry: DEFAULT_GEOMETRY,
        electrical: DEFAULT_ELECTRICAL,
        config: DEFAULT_ENGINEERING_CONFIG,
        measuredWindingC: Number.NaN,
        measuredYokeC: 100,
      }),
    ).toThrow(ThermalInputError);
  });
});

describe("lab state v2 sharing", () => {
  it("serializes a stable schema independent of object insertion order", () => {
    const state = labState();
    const config = engineeringConfig();
    const reorderedConfig = Object.fromEntries(
      Object.entries(config).reverse(),
    ) as ResistanceScaleConfig;
    const reordered = {
      missionProfileId: state.missionProfileId,
      colorMaxC: state.colorMaxC,
      selectedPart: state.selectedPart,
      frameIndex: state.frameIndex,
      resultMode: state.resultMode,
      experimentMode: state.experimentMode,
      flowB: state.flowB,
      flowA: state.flowA,
      boundaries: state.boundaries,
      engineeringB: reorderedConfig,
      engineeringA: reorderedConfig,
      electrical: state.electrical,
      geometry: state.geometry,
      version: state.version,
    };
    expect(serializeLabState(reordered)).toBe(serializeLabState(state));
  });

  it("round-trips Chinese text through JSON and an encoded share URL", () => {
    const state = labState();
    expect(parseLabState(serializeLabState(state))).toEqual(state);
    const url = buildShareUrl(state, "https://example.test/lab?old=1#view");
    expect(url).toBe(
      `https://example.test/lab?cfg=${encodeURIComponent(serializeLabState(state))}&v=2#view`,
    );
    expect(parseShareUrl(url)).toEqual(state);
    expect(parseShareUrl("https://example.test/lab")).toBeUndefined();
    expect(parseShareUrl("not a URL")).toBeUndefined();
  });

  it("rejects invalid versions, non-finite values, enums, and ranges", () => {
    const state = labState();
    expect(() =>
      parseLabState(JSON.stringify({ ...state, version: 1 })),
    ).toThrow(ThermalInputError);
    expect(() => serializeLabState({ ...state, flowA: Number.NaN })).toThrow(
      ThermalInputError,
    );
    expect(() =>
      parseLabState(
        JSON.stringify({
          ...state,
          geometry: { ...state.geometry, airGapMm: Number.NaN },
        }),
      ),
    ).toThrow(ThermalInputError);
    expect(() =>
      parseLabState(JSON.stringify({ ...state, resultMode: "invalid" })),
    ).toThrow(ThermalInputError);
    expect(() =>
      parseLabState(JSON.stringify({ ...state, colorMaxC: 130 })),
    ).toThrow(ThermalInputError);
    expect(() =>
      parseLabState(JSON.stringify({ ...state, frameIndex: 3601 })),
    ).toThrow(ThermalInputError);
    expect(() =>
      parseLabState(
        JSON.stringify({
          ...state,
          engineeringA: { ...state.engineeringA, slotResistanceScale: 0.1 },
        }),
      ),
    ).toThrow(ThermalInputError);
    expect(() => parseLabState("{")).toThrow(ThermalInputError);
  });

  it("includes configuration, summary, sign-off boundary, and the fixed handoff checklist", () => {
    const report = generateMarkdownReport({
      title: "永磁同步电机冷却实验交接",
      state: labState(),
      summaryLines: ["绕组最高温度 120.5 ℃", "定子轭最高温度 95.2 ℃"],
    });
    expect(report).toContain("# 永磁同步电机冷却实验交接");
    expect(report).toContain("城市通勤·高温峰值");
    expect(report).toContain("绕组最高温度 120.5 ℃");
    expect(report).toContain("工程签字边界");
    expect(report).toContain("周向死水区流固共轭CFD");
    expect(report).toContain("铝合金-定子过盈热应力FEA");
    expect(report).toContain("高温峰值电枢局部退磁瞬态电磁场");
  });
});
