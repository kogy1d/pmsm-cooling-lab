import { describe, expect, it } from "vitest";
import {
  computeEngineeringEnvelope,
  computeTemperatureAdjustedWindingLoss,
  computeToleranceInterferenceGapMm,
} from "../../src/thermal/envelope";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import {
  INSULATIONS,
  MAGNETS,
  type MaterialSelection,
} from "../../src/thermal/materials";
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

function config(
  patch: Omit<
    Partial<EngineeringConfig>,
    "materials" | "waterway" | "manualLossesW"
  > & {
    materials?: Partial<MaterialSelection>;
    waterway?: Partial<EngineeringConfig["waterway"]>;
    manualLossesW?: Partial<EngineeringConfig["manualLossesW"]>;
  } = {},
): EngineeringConfig {
  const { materials, waterway, manualLossesW, ...rest } = patch;
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    ...rest,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, ...materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway, ...waterway },
    manualLossesW: {
      ...DEFAULT_ENGINEERING_CONFIG.manualLossesW,
      ...manualLossesW,
    },
  };
}

const BASE_CONFIG = config({ materials: { insulationId: "epoxy_potted" } });

function input(
  patch: Partial<Parameters<typeof computeEngineeringEnvelope>[0]> = {},
) {
  return {
    geometry: DEFAULT_GEOMETRY,
    electrical: DEFAULT_ELECTRICAL,
    config: BASE_CONFIG,
    inletC: 35,
    ambientC: 25,
    flowLMin: 4,
    ...patch,
  };
}

function expectFinite(value: unknown): void {
  if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
  else if (Array.isArray(value)) value.forEach(expectFinite);
  else if (value && typeof value === "object")
    Object.values(value).forEach(expectFinite);
}

describe("engineering envelope", () => {
  it("applies an explicit insulation limit to every envelope margin calculation", () => {
    const normal = computeEngineeringEnvelope(input());
    const locked = computeEngineeringEnvelope(input({ insulationLimitC: 120 }));
    expect(locked.maximumInletC).toBeLessThan(normal.maximumInletC);
    expect(locked.maximumS1CurrentA).toBeLessThan(normal.maximumS1CurrentA);
    expect(locked.flow.minimumLMin).toBeGreaterThanOrEqual(
      normal.flow.minimumLMin,
    );
    expect(() =>
      computeEngineeringEnvelope(input({ insulationLimitC: Number.NaN })),
    ).toThrow(/insulationLimitC/);
  });

  it("brackets the minimum feasible flow and reports a flow-unsolvable load", () => {
    const flowConfig = config({ materials: { insulationId: "pi_drip" } });
    const feasible = computeEngineeringEnvelope(input({ config: flowConfig }));
    expect(feasible.flow.status).toBe("feasible");
    expect(feasible.flow.minimumLMin).toBeGreaterThanOrEqual(1);
    expect(feasible.flow.minimumLMin).toBeLessThanOrEqual(25);
    const insulationLimit =
      INSULATIONS[flowConfig.materials.insulationId].ratedTempC;
    const magnetLimit = MAGNETS[flowConfig.materials.magnetId].ratedTempC;
    const below = solveEngineeringSteady({
      config: flowConfig,
      flowLMin: Math.max(1, feasible.flow.minimumLMin - 0.05),
    });
    if (feasible.flow.minimumLMin > 1) {
      expect(
        Math.max(
          below.endWindingHotspotC - insulationLimit,
          below.nodeTemperatures.magnet - magnetLimit,
        ),
      ).toBeGreaterThan(0);
    } else {
      expect(
        Math.max(
          below.endWindingHotspotC - insulationLimit,
          below.nodeTemperatures.magnet - magnetLimit,
        ),
      ).toBeLessThanOrEqual(0);
    }

    const impossible = computeEngineeringEnvelope(
      input({
        config: config({
          ...BASE_CONFIG,
          lossMode: "manual",
          manualLossesW: {
            winding: 5000,
            statorTeeth: 0,
            statorYoke: 0,
            rotorIron: 0,
            magnet: 0,
          },
        }),
      }),
    );
    expect(impossible.flow.status).toBe("unsolvableByFlow");
    expect(impossible.flow.minimumLMin).toBe(25);
    expect(impossible.flow.overTemperatureK).toBeGreaterThan(0);
  });

  it("keeps the default 40 A duty healthy with more than 90 s coolant-loss survival", () => {
    const result = computeEngineeringEnvelope(
      input({ config: DEFAULT_ENGINEERING_CONFIG }),
    );
    expect(result.maximumS1CurrentA).toBeGreaterThan(40);
    expect(result.coolantLoss.survivalSeconds).toBeGreaterThan(90);
  });

  it("bisects inlet temperature and S1 current against both thermal limits", () => {
    const result = computeEngineeringEnvelope(input());
    const insulationLimit =
      INSULATIONS[BASE_CONFIG.materials.insulationId].ratedTempC;
    const magnetLimit = MAGNETS[BASE_CONFIG.materials.magnetId].ratedTempC;
    expect(result.maximumInletC).toBeGreaterThan(5);
    expect(result.maximumInletC).toBeLessThanOrEqual(85);
    const hotInlet = solveEngineeringSteady({
      config: BASE_CONFIG,
      inletC: Math.min(85, result.maximumInletC + 0.05),
    });
    if (result.maximumInletC < 85) {
      expect(
        Math.max(
          hotInlet.endWindingHotspotC - insulationLimit,
          hotInlet.nodeTemperatures.magnet - magnetLimit,
        ),
      ).toBeGreaterThan(0);
    } else {
      expect(
        Math.max(
          hotInlet.endWindingHotspotC - insulationLimit,
          hotInlet.nodeTemperatures.magnet - magnetLimit,
        ),
      ).toBeLessThanOrEqual(0);
    }

    expect(result.maximumS1CurrentA).toBeGreaterThan(1);
    expect(result.maximumS1CurrentA).toBeLessThan(200);
    const highCurrent = solveEngineeringSteady({
      config: BASE_CONFIG,
      electrical: {
        ...DEFAULT_ELECTRICAL,
        phaseCurrentA: result.maximumS1CurrentA + 0.05,
      },
    });
    expect(
      Math.max(
        highCurrent.endWindingHotspotC - insulationLimit,
        highCurrent.nodeTemperatures.magnet - magnetLimit,
      ),
    ).toBeGreaterThan(0);
  });

  it.each(["round_wire", "hairpin_flat"] as const)(
    "raises %s overload copper loss monotonically with winding temperature",
    (wireType) => {
      const feedbackConfig = config({
        resistanceTemperatureFeedback: true,
        materials: { wireType },
      });
      const rated = solveEngineeringSteady({ config: feedbackConfig });
      const losses = [80, 100, 120, 140, 160, 180].map((windingC) =>
        computeTemperatureAdjustedWindingLoss({
          config: feedbackConfig,
          geometry: DEFAULT_GEOMETRY,
          electrical: DEFAULT_ELECTRICAL,
          reference: rated,
          currentRatio: 2,
          windingC,
          magnetC: rated.nodeTemperatures.magnet,
        }),
      );
      for (let index = 1; index < losses.length; index += 1) {
        expect(losses[index]).toBeGreaterThan(losses[index - 1]);
      }
      expect(
        computeTemperatureAdjustedWindingLoss({
          config: feedbackConfig,
          geometry: DEFAULT_GEOMETRY,
          electrical: DEFAULT_ELECTRICAL,
          reference: rated,
          currentRatio: 1,
          windingC: rated.nodeTemperatures.winding,
          magnetC: rated.nodeTemperatures.magnet,
        }),
      ).toBeCloseTo(rated.heatSources.winding, 12);
    },
  );

  it("forces explicit-flow envelope scans to manual hydraulics", () => {
    const rated = solveEngineeringSteady({ config: BASE_CONFIG, flowLMin: 4 });
    const pumped = computeEngineeringEnvelope(
      input({
        config: config({ ...BASE_CONFIG, pumpId: "pump_40w" }),
        currentSteady: rated,
        flowLMin: 4,
      }),
    );
    const manual = computeEngineeringEnvelope(
      input({ currentSteady: rated, flowLMin: 4 }),
    );
    const doubled = solveEngineeringSteady({
      config: BASE_CONFIG,
      flowLMin: 8,
    });
    expect(pumped.flow).toEqual(manual.flow);
    expect(manual.improvements[0].hotspotReductionK).toBeCloseTo(
      rated.endWindingHotspotC - doubled.endWindingHotspotC,
      10,
    );
    expect(pumped.improvements[0]).toEqual(manual.improvements[0]);
  });

  it("clamps the 3 sigma low-flow case at 1 L/min instead of fabricating runaway", () => {
    const lowFlowConfig = config({
      materials: { insulationId: "epoxy_potted" },
    });
    const rated = solveEngineeringSteady({
      config: lowFlowConfig,
      flowLMin: 1,
    });
    const result = computeEngineeringEnvelope(
      input({
        config: lowFlowConfig,
        currentSteady: rated,
        flowLMin: 1,
      }),
    );
    const flowSensitivity = result.tolerance.sensitivities.find(
      (item) => item.factor === "流量偏差（3σ）",
    );
    expect(flowSensitivity?.hotspotIncreaseK).toBeCloseTo(0, 10);
    expect(result.tolerance.worstHotspotC).toBeLessThan(250);
  });

  it("uses housing expansion and the yoke-jacket interface temperature for gap mismatch", () => {
    const rated = solveEngineeringSteady({ config: BASE_CONFIG });
    const interfaceRiseK =
      (rated.nodeTemperatures.statorYoke + rated.nodeTemperatures.jacketWall) /
        2 -
      20;
    const aluminumGap = computeToleranceInterferenceGapMm(
      { ...BASE_CONFIG.materials, housingId: "al_6061" },
      DEFAULT_GEOMETRY,
      rated,
    );
    const castIronGap = computeToleranceInterferenceGapMm(
      { ...BASE_CONFIG.materials, housingId: "ht250" },
      DEFAULT_GEOMETRY,
      rated,
    );
    expect(aluminumGap).toBeCloseTo(
      Math.max(
        0.005,
        Math.min(
          0.12,
          BASE_CONFIG.materials.interferenceGapMm +
            Math.min(
              0.12,
              3 *
                (23e-6 - 12e-6) *
                interfaceRiseK *
                DEFAULT_GEOMETRY.statorOuterDiameterMm,
            ),
        ),
      ),
      12,
    );
    expect(castIronGap).toBeCloseTo(
      Math.max(
        0.005,
        Math.min(
          0.12,
          BASE_CONFIG.materials.interferenceGapMm +
            Math.min(
              0.12,
              3 *
                (11.5e-6 - 12e-6) *
                interfaceRiseK *
                DEFAULT_GEOMETRY.statorOuterDiameterMm,
            ),
        ),
      ),
      12,
    );
    expect(aluminumGap).toBeGreaterThan(castIronGap);
  });

  it("gives shorter overload limits from the rated hot state without a t=0 hotspot jump", () => {
    const result = computeEngineeringEnvelope(input());
    expect(result.overload.map((entry) => entry.multiplier)).toEqual([
      1.5, 2, 2.5,
    ]);
    for (const entry of result.overload) {
      expect(entry.coldSeconds).toBeGreaterThan(0);
      expect(entry.coldSeconds).toBeLessThanOrEqual(600);
      expect(entry.hotSeconds).toBeGreaterThanOrEqual(0);
      expect(entry.hotSeconds).toBeLessThanOrEqual(entry.coldSeconds);
    }
    expect(result.overload[2].coldSeconds).toBeLessThanOrEqual(
      result.overload[0].coldSeconds,
    );
  });

  it("finds a finite coolant-loss survival time and 180 s limp current", () => {
    const result = computeEngineeringEnvelope(input());
    expect(result.coolantLoss.survivalSeconds).toBeGreaterThan(0);
    expect(result.coolantLoss.survivalSeconds).toBeLessThanOrEqual(7200);
    expect(["winding", "magnet", "boiling", "window"]).toContain(
      result.coolantLoss.mechanism,
    );
    expect(result.coolantLoss.limpCurrentFor180SA).toBeGreaterThanOrEqual(0);
    if (result.coolantLoss.survivalSeconds < 180) {
      expect(result.coolantLoss.limpCurrentFor180SA).toBeLessThan(
        DEFAULT_ELECTRICAL.phaseCurrentA,
      );
    }
  });

  it("raises the Antoine boiling point for 50% ethylene glycol", () => {
    const water = computeEngineeringEnvelope(input());
    const glycol = computeEngineeringEnvelope(
      input({
        config: config({ ...BASE_CONFIG, coolantId: "dowtherm_sr1_50" }),
      }),
    );
    expect(glycol.boiling.saturationC - water.boiling.saturationC).toBeCloseTo(
      8.1,
      8,
    );
    expect(water.boiling.saturationC).toBeGreaterThan(105);
    expect(water.boiling.saturationC).toBeLessThan(120);
    expect(water.boiling.peakWallC + water.boiling.subcoolingK).toBeCloseTo(
      water.boiling.saturationC,
      10,
    );
  });

  it("sorts 3σ sensitivities and retains a finite demagnetization margin", () => {
    const result = computeEngineeringEnvelope(input());
    expect(result.tolerance.sensitivities).toHaveLength(3);
    const increases = result.tolerance.sensitivities.map(
      (item) => item.hotspotIncreaseK,
    );
    expect(increases).toEqual([...increases].sort((a, b) => b - a));
    expect(
      increases.every((value) => value >= 0 && Number.isFinite(value)),
    ).toBe(true);
    expect(result.tolerance.worstHotspotC).toBeGreaterThanOrEqual(
      solveEngineeringSteady({ config: BASE_CONFIG }).endWindingHotspotC,
    );
    expect(
      Number.isFinite(result.tolerance.irreversibleDemagnetizationMarginC),
    ).toBe(true);
    expect(result.improvements.length).toBeGreaterThan(0);
    expect(
      result.improvements.every(
        (item) =>
          item.hotspotReductionK >= 0.2 &&
          Number.isFinite(item.hotspotReductionK),
      ),
    ).toBe(true);
  });

  it("filters negligible or self-referential improvement suggestions", () => {
    const result = computeEngineeringEnvelope(
      input({
        config: config({ materials: { insulationId: "epoxy_potted" } }),
      }),
    );
    expect(
      result.improvements.every((item) => item.hotspotReductionK >= 0.2),
    ).toBe(true);
    expect(
      result.improvements.some((item) => item.action === "升级环氧灌封"),
    ).toBe(false);
  });

  it("returns only finite numbers throughout the envelope", () => {
    expectFinite(computeEngineeringEnvelope(input()));
  });
});
