import { beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import { INSULATIONS, MAGNETS } from "../../src/thermal/materials";
import {
  recommendCoolingSchemes,
  type CoolingScheme,
  type SchemeOptimizationInput,
  type SchemeOptimizationResult,
} from "../../src/thermal/optimizer";
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

const DEFAULT_INPUT: SchemeOptimizationInput = {
  geometry: DEFAULT_GEOMETRY,
  electrical: DEFAULT_ELECTRICAL,
  baseConfig: DEFAULT_ENGINEERING_CONFIG,
  coolantId: "water",
  inletC: 35,
  ambientC: 25,
};

const FIXED_CONFIG_KEYS = [
  "lossMode",
  "manualLossesW",
  "resistanceTemperatureFeedback",
  "constantTorqueDemagnetizationCompensation",
  "absolutePressureBar",
  "slotResistanceScale",
  "contactResistanceScale",
  "missionProfileId",
  "lossModel",
] as const satisfies ReadonlyArray<keyof EngineeringConfig>;

function minimumMargin(candidate: CoolingScheme): number {
  return Math.min(candidate.insulationMarginK, candidate.magnetMarginK);
}

function expectFiniteNumbers(candidate: CoolingScheme): void {
  for (const value of Object.values(candidate)) {
    if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
  }
  for (const value of Object.values(candidate.config.manualLossesW)) {
    expect(Number.isFinite(value)).toBe(true);
  }
  expect(Number.isInteger(candidate.costStars)).toBe(true);
  expect(candidate.costStars).toBeGreaterThanOrEqual(1);
  expect(candidate.costStars).toBeLessThanOrEqual(5);
}

describe("recommendCoolingSchemes", () => {
  let result: SchemeOptimizationResult;

  beforeAll(() => {
    result = recommendCoolingSchemes(DEFAULT_INPUT);
    console.info(
      `[optimizer] 默认配置 48 组合耗时：${result.elapsedMs.toFixed(1)} ms`,
    );
  });

  it("locks every candidate margin to an explicit F-class limit without changing temperatures", () => {
    const unlocked = recommendCoolingSchemes(DEFAULT_INPUT);
    const locked = recommendCoolingSchemes({
      ...DEFAULT_INPUT,
      insulationLimitC: 155,
    });
    for (let index = 0; index < locked.candidates.length; index += 1) {
      const candidate = locked.candidates[index];
      expect(candidate.hotspotC).toBe(unlocked.candidates[index].hotspotC);
      expect(candidate.insulationMarginK).toBeCloseTo(
        155 - candidate.hotspotC,
        12,
      );
      expect(candidate.safe).toBe(
        candidate.insulationMarginK >= 8 && candidate.magnetMarginK >= 8,
      );
    }
  });

  it("enumerates exactly 48 combinations while preserving all fixed inputs", () => {
    const expectedIds: string[] = [];
    for (const wireType of ["round_wire", "hairpin_flat"] as const) {
      for (const insulationId of [
        "nomex_varnish",
        "pi_drip",
        "epoxy_potted",
        "silicone_potted",
      ] as const) {
        for (const [topology, parallelPaths] of [
          ["helix", 1],
          ["axial_serpentine", 2],
        ] as const) {
          for (const pumpId of ["pump_40w", "pump_80w", "pump_150w"] as const) {
            expectedIds.push(
              `${wireType}-${insulationId}-${topology}-p${parallelPaths}-${pumpId}`,
            );
          }
        }
      }
    }

    expect(result.candidates).toHaveLength(48);
    expect(new Set(result.candidates.map((candidate) => candidate.id))).toEqual(
      new Set(expectedIds),
    );
    for (const candidate of result.candidates) {
      expect(candidate.config.materials).toMatchObject({
        conductorId: DEFAULT_INPUT.baseConfig.materials.conductorId,
        steelId: DEFAULT_INPUT.baseConfig.materials.steelId,
        magnetId: DEFAULT_INPUT.baseConfig.materials.magnetId,
        housingId: DEFAULT_INPUT.baseConfig.materials.housingId,
        slotFillFactor: DEFAULT_INPUT.baseConfig.materials.slotFillFactor,
        interferenceGapMm: DEFAULT_INPUT.baseConfig.materials.interferenceGapMm,
      });
      expect(candidate.config.waterway.turns).toBe(
        DEFAULT_INPUT.baseConfig.waterway.turns,
      );
      expect(candidate.config.waterway.widthRatio).toBe(
        DEFAULT_INPUT.baseConfig.waterway.widthRatio,
      );
      expect(candidate.config.coolantId).toBe(DEFAULT_INPUT.coolantId);
      expect(candidate.insulationMarginK).toBeCloseTo(
        INSULATIONS[candidate.config.materials.insulationId].ratedTempC -
          candidate.hotspotC,
        12,
      );
      expect(candidate.magnetMarginK).toBeCloseTo(
        MAGNETS[candidate.config.materials.magnetId].ratedTempC -
          candidate.magnetC,
        12,
      );
      const insulationCosts = {
        nomex_varnish: 1,
        pi_drip: 1.2,
        epoxy_potted: 1.8,
        silicone_potted: 2.1,
      };
      expect(candidate.processCostScore).toBe(
        insulationCosts[candidate.config.materials.insulationId] +
          (candidate.config.materials.wireType === "hairpin_flat" ? 0.8 : 0),
      );
      for (const key of FIXED_CONFIG_KEYS)
        expect(candidate.config[key]).toEqual(DEFAULT_INPUT.baseConfig[key]);
    }
    expect(
      result.candidates.filter(
        (candidate) => candidate.config.pumpId === "pump_40w",
      ),
    ).toHaveLength(16);
    expect(
      result.candidates.filter(
        (candidate) => candidate.config.waterway.topology === "helix",
      ),
    ).toHaveLength(24);
  });

  it("uses the solver operating point and applies the eight-kelvin safety filter", () => {
    const sample = result.candidates[17];
    const solved = solveEngineeringSteady({
      geometry: DEFAULT_INPUT.geometry,
      electrical: DEFAULT_INPUT.electrical,
      config: sample.config,
      inletC: DEFAULT_INPUT.inletC,
      ambientC: DEFAULT_INPUT.ambientC,
    });
    expect(sample.flowLMin).toBe(solved.hydraulics.flowLMin);
    expect(sample.hotspotC).toBe(solved.endWindingHotspotC);
    expect(sample.magnetC).toBe(solved.nodeTemperatures.magnet);
    expect(sample.pumpPowerW).toBe(solved.hydraulics.pumpPowerW);

    const insulation = INSULATIONS[sample.config.materials.insulationId];
    const magnet = MAGNETS[sample.config.materials.magnetId];
    expect(sample.insulationMarginK).toBeCloseTo(
      insulation.ratedTempC - sample.hotspotC,
      12,
    );
    expect(sample.magnetMarginK).toBeCloseTo(
      magnet.ratedTempC - sample.magnetC,
      12,
    );
    expect(sample.magnetMarginK).toBeCloseTo(solved.magnetMarginC, 12);
    expect(sample.safe).toBe(
      sample.insulationMarginK >= 8 && sample.magnetMarginK >= 8,
    );
    expect(sample.violationK).toBe(
      Math.max(0, 8 - sample.insulationMarginK, 8 - sample.magnetMarginK),
    );

    const mixed = recommendCoolingSchemes({
      ...DEFAULT_INPUT,
      baseConfig: {
        ...DEFAULT_ENGINEERING_CONFIG,
        lossMode: "manual",
        manualLossesW: {
          winding: 1500,
          statorTeeth: 400,
          statorYoke: 250,
          rotorIron: 80,
          magnet: 40,
        },
      },
    });
    const safe = mixed.candidates
      .filter((candidate) => candidate.safe)
      .sort((a, b) => a.engineeringCost - b.engineeringCost);
    expect(safe.length).toBeGreaterThan(0);
    expect(safe.length).toBeLessThan(48);
    for (const candidate of mixed.candidates) {
      expect(candidate.safe).toBe(
        candidate.insulationMarginK >= 8 && candidate.magnetMarginK >= 8,
      );
      expect(candidate.violationK).toBe(
        Math.max(
          0,
          8 - candidate.insulationMarginK,
          8 - candidate.magnetMarginK,
        ),
      );
      expect(candidate.engineeringCost).toBe(
        candidate.processCostScore * 100 + candidate.pumpPowerW,
      );
      expectFiniteNumbers(candidate);
    }
    for (let index = 1; index < safe.length; index += 1) {
      expect(safe[index].engineeringCost).toBeGreaterThanOrEqual(
        safe[index - 1].engineeringCost,
      );
    }
  });

  it("recommends three distinct safe representatives in the required categories", () => {
    const safe = result.candidates
      .filter((candidate) => candidate.safe)
      .sort((a, b) => a.engineeringCost - b.engineeringCost);
    expect(result.allFailed).toBe(false);
    expect(
      result.recommendations.map((candidate) => candidate.category),
    ).toEqual(["lowest-cost", "balanced", "max-margin"]);
    expect(
      new Set(result.recommendations.map((candidate) => candidate.id)).size,
    ).toBe(3);
    expect(result.recommendations.every((candidate) => candidate.safe)).toBe(
      true,
    );
    expect(result.recommendations[0].id).toBe(safe[0].id);

    const preferred = safe.find(
      (candidate) =>
        candidate.config.materials.wireType === "hairpin_flat" &&
        candidate.config.materials.insulationId === "epoxy_potted" &&
        candidate.config.pumpId === "pump_80w" &&
        candidate.config.waterway.topology === "axial_serpentine",
    );
    expect(preferred).toBeDefined();
    expect(result.recommendations[1].id).toBe(preferred!.id);

    const remaining = safe.filter(
      (candidate) =>
        !result.recommendations
          .slice(0, 2)
          .some((item) => item.id === candidate.id),
    );
    const bestMargin = Math.max(...remaining.map(minimumMargin));
    expect(minimumMargin(result.recommendations[2])).toBeCloseTo(
      bestMargin,
      12,
    );
  });

  it("returns three deterministic rescue candidates when extreme manual losses all fail", () => {
    const baseConfig: EngineeringConfig = {
      ...DEFAULT_ENGINEERING_CONFIG,
      lossMode: "manual",
      manualLossesW: {
        winding: 1500,
        statorTeeth: 400,
        statorYoke: 250,
        rotorIron: 80,
        magnet: 40,
      },
    };
    const failed = recommendCoolingSchemes({
      ...DEFAULT_INPUT,
      inletC: 85,
      ambientC: 60,
      baseConfig,
    });
    expect(failed.candidates).toHaveLength(48);
    expect(failed.candidates.every((candidate) => !candidate.safe)).toBe(true);
    expect(failed.allFailed).toBe(true);
    expect(failed.recommendations).toHaveLength(3);
    expect(
      failed.recommendations.every(
        (candidate) => candidate.category === "rescue",
      ),
    ).toBe(true);
    expect(
      failed.recommendations.every(
        (candidate) => candidate.label === "抢救组合",
      ),
    ).toBe(true);
    expect(
      new Set(failed.recommendations.map((candidate) => candidate.id)).size,
    ).toBe(3);
    for (let index = 0; index < failed.recommendations.length; index += 1) {
      const candidate = failed.recommendations[index];
      expect(candidate.violationK).toBeGreaterThan(0);
      if (index > 0) {
        const previous = failed.recommendations[index - 1];
        expect(candidate.violationK).toBeGreaterThanOrEqual(
          previous.violationK,
        );
        if (candidate.violationK === previous.violationK) {
          expect(candidate.engineeringCost).toBeGreaterThanOrEqual(
            previous.engineeringCost,
          );
        }
      }
    }
  });

  it("is deterministic apart from elapsed time and does not mutate its input", () => {
    const snapshot = structuredClone(DEFAULT_INPUT);
    const repeated = recommendCoolingSchemes(DEFAULT_INPUT);
    expect(repeated.candidates).toEqual(result.candidates);
    expect(repeated.recommendations).toEqual(result.recommendations);
    expect(repeated.allFailed).toBe(result.allFailed);
    expect(DEFAULT_INPUT).toEqual(snapshot);
  });

  it("returns only finite numbers and normalized one-to-five-star costs", () => {
    for (const candidate of [...result.candidates, ...result.recommendations])
      expectFiniteNumbers(candidate);
    expect(Number.isFinite(result.elapsedMs)).toBe(true);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(result.elapsedMs).toBeLessThan(1000);

    const rankedSafe = result.candidates
      .filter((candidate) => candidate.safe)
      .sort((a, b) => a.engineeringCost - b.engineeringCost);
    expect(rankedSafe[0].costStars).toBe(1);
    expect(rankedSafe.at(-1)!.costStars).toBe(5);
  });
});
