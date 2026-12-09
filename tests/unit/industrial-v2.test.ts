import { describe, expect, it } from "vitest";
import { COOLANT_LABELS, getCoolantProperties } from "../../src/thermal/coolantProps";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  solveEngineeringTransient,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import {
  generateThermalCsvDatasheet,
  INDUSTRIAL_PRESET_ORDER,
  INDUSTRIAL_PRESETS,
} from "../../src/thermal/industrialPresets";
import {
  parseLabState,
  serializeLabState,
  type LabStateV2,
} from "../../src/thermal/share";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  deriveGeometry,
} from "../../src/viewer/geometry";
import {
  buildIpmVMagnets,
  buildOilSprayRings,
  buildRotorCore,
} from "../../src/viewer/motorDetails";

function makeConfig(patch: Partial<EngineeringConfig>): EngineeringConfig {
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

describe("v2.0 industrial ATF coolant, IPM V-rotor, and direct oil-spray physics", () => {
  it("provides monotonic DEXRON-VI ATF oil properties across 5–95 °C", () => {
    expect(COOLANT_LABELS.atf_oil).toContain("ATF");
    const temps = [5, 15, 25, 35, 45, 55, 65, 75, 85, 95];
    const rows = temps.map((t) => getCoolantProperties("atf_oil", t));
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].densityKgM3).toBeLessThan(rows[i - 1].densityKgM3);
      expect(rows[i].viscosityPaS).toBeLessThan(rows[i - 1].viscosityPaS);
      expect(rows[i].specificHeatJKgK).toBeGreaterThan(
        rows[i - 1].specificHeatJKgK,
      );
      expect(rows[i].thermalConductivityWmK).toBeLessThanOrEqual(
        rows[i - 1].thermalConductivityWmK,
      );
    }
  });

  it("models IPM V-rotor pole-shoe eddy shielding and buried pocket conduction while conserving energy", () => {
    const spm = solveEngineeringSteady({
      config: makeConfig({
        materials: {
          ...DEFAULT_ENGINEERING_CONFIG.materials,
          wireType: "hairpin_flat",
        },
        rotorTopology: "spm",
      }),
    });
    const ipm = solveEngineeringSteady({
      config: makeConfig({
        materials: {
          ...DEFAULT_ENGINEERING_CONFIG.materials,
          wireType: "hairpin_flat",
        },
        rotorTopology: "ipm_v",
      }),
    });

    expect(ipm.heatSources.magnet).toBeCloseTo(spm.heatSources.magnet * 0.38, 8);
    expect(ipm.heatSources.rotorIron).toBeCloseTo(
      spm.heatSources.rotorIron * 1.18,
      8,
    );
    expect(ipm.conductances["rotorIron-magnet"]).toBeGreaterThan(
      spm.conductances["rotorIron-magnet"],
    );
    expect(ipm.residualW).toBeLessThan(1e-10);
    expect(
      Math.abs(ipm.totalLossW - ipm.waterHeatW - ipm.airHeatW),
    ).toBeLessThan(1e-10);
  });

  it("bypasses the 0.3 mm slot-liner bottleneck with direct oil-spray and preserves steady & transient conservation", () => {
    const highLoadElectrical = { ...DEFAULT_ELECTRICAL, phaseCurrentA: 56 };
    const jacketOnly = solveEngineeringSteady({
      electrical: highLoadElectrical,
      flowLMin: 10,
      inletC: 45,
      config: makeConfig({
        coolantId: "atf_oil",
        coolingArchitecture: "water_jacket",
      }),
    });
    const directSpray = solveEngineeringSteady({
      electrical: highLoadElectrical,
      flowLMin: 10,
      inletC: 45,
      config: makeConfig({
        coolantId: "atf_oil",
        coolingArchitecture: "oil_spray",
      }),
    });
    const hybrid = solveEngineeringSteady({
      electrical: highLoadElectrical,
      flowLMin: 10,
      inletC: 45,
      config: makeConfig({
        coolantId: "dowtherm_sr1_50",
        coolingArchitecture: "hybrid_jacket_spray",
      }),
    });

    expect(directSpray.sprayHeatW ?? 0).toBeGreaterThan(
      (directSpray.jacketHeatW ?? 0) * 3,
    );
    expect(directSpray.endWindingHotspotC).toBeLessThan(
      jacketOnly.endWindingHotspotC - 45,
    );
    for (const solved of [directSpray, hybrid]) {
      expect(solved.residualW).toBeLessThan(1e-9);
      expect(
        Math.abs(
          (solved.jacketHeatW ?? 0) +
            (solved.sprayHeatW ?? 0) -
            solved.waterHeatW,
        ),
      ).toBeLessThan(1e-10);
      expect(
        Math.abs(solved.totalLossW - solved.waterHeatW - solved.airHeatW),
      ).toBeLessThan(1e-9);
    }

    const transientSpray = solveEngineeringTransient({
      electrical: highLoadElectrical,
      flowLMin: 8,
      inletC: 45,
      config: makeConfig({
        coolantId: "atf_oil",
        rotorTopology: "ipm_v",
        coolingArchitecture: "oil_spray",
      }),
    });
    expect(transientSpray.energy.relativeResidual).toBeLessThan(1e-9);
  });

  it("builds valid 3D V-shape IPM rotor pockets, magnet slabs, and oil-spray ring manifolds", () => {
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    const rotorIpm = buildRotorCore(DEFAULT_GEOMETRY, false, undefined, "ipm_v");
    expect(rotorIpm.userData.vPocketCount).toBe(DEFAULT_GEOMETRY.poles * 2);
    expect(rotorIpm.getAttribute("position").count).toBeGreaterThan(200);

    const slabs = buildIpmVMagnets(DEFAULT_GEOMETRY, false);
    expect(slabs).toHaveLength(DEFAULT_GEOMETRY.poles * 2);
    for (const slab of slabs) {
      const pos = slab.getAttribute("position");
      expect(pos.count).toBeGreaterThan(12);
      for (let i = 0; i < pos.count; i += 1) {
        const r = Math.hypot(pos.getX(i), pos.getY(i));
        expect(r).toBeGreaterThan(d.shaftRadiusMm);
        expect(r).toBeLessThan(d.rotorOuterRadiusMm);
      }
      slab.dispose();
    }
    rotorIpm.dispose();

    const halfSlabs = buildIpmVMagnets(DEFAULT_GEOMETRY, true);
    expect(halfSlabs.length).toBeGreaterThan(0);
    expect(halfSlabs.length).toBeLessThan(DEFAULT_GEOMETRY.poles * 2);
    halfSlabs.forEach((s) => s.dispose());

    const sprayFull = buildOilSprayRings(DEFAULT_GEOMETRY, false, false);
    const spraySection = buildOilSprayRings(DEFAULT_GEOMETRY, false, true);
    expect(sprayFull.userData.ringCount).toBe(2);
    expect(spraySection.userData.ringCount).toBe(1);
    expect(sprayFull.getAttribute("position").count).toBeGreaterThan(400);
    sprayFull.dispose();
    spraySection.dispose();
  });

  it("solves all 4 industrial presets, exports UTF-8 BOM CSV datasheets, and round-trips v2 share state", () => {
    for (const id of INDUSTRIAL_PRESET_ORDER) {
      const preset = INDUSTRIAL_PRESETS[id];
      const solved = solveEngineeringSteady({
        geometry: preset.geometry,
        electrical: preset.electrical,
        config: preset.engineering,
        inletC: preset.boundaries.inletC,
        ambientC: preset.boundaries.ambientC,
        flowLMin: preset.flowLMin,
      });
      expect(Number.isFinite(solved.endWindingHotspotC)).toBe(true);
      expect(solved.insulationMarginC).toBeGreaterThan(10);
      expect(solved.magnetMarginC).toBeGreaterThan(15);
      expect(solved.residualW).toBeLessThan(1e-8);
      if (id === "teaching_15kw") {
        expect(solved.modelLabel).toBe("baseline");
      } else {
        expect(solved.modelLabel).toBe("engineering");
      }

      const csv = generateThermalCsvDatasheet({
        geometry: preset.geometry,
        electrical: preset.electrical,
        boundaries: preset.boundaries,
        engineering: preset.engineering,
        steady: solved,
      });
      expect(csv.startsWith("\uFEFFSection,Parameter,Value,Unit")).toBe(true);
      expect(csv).toContain("Direct End-Spray Heat Extraction");
    }

    const ev = INDUSTRIAL_PRESETS.ev_800v_150kw;
    const state: LabStateV2 = {
      version: 2,
      geometry: ev.geometry,
      electrical: ev.electrical,
      engineeringA: { ...ev.engineering },
      engineeringB: { ...ev.engineering },
      boundaries: ev.boundaries,
      flowA: 4,
      flowB: 8.5,
      experimentMode: "single",
      resultMode: "steady",
      frameIndex: 3600,
      selectedPart: "magnet",
      colorMaxC: 180,
      missionProfileId: "800V主驱峰值校核",
    };
    const parsed = parseLabState(serializeLabState(state));
    expect(parsed.engineeringB.rotorTopology).toBe("ipm_v");
    expect(parsed.engineeringB.coolingArchitecture).toBe("oil_spray");
    expect(parsed.engineeringB.coolantId).toBe("atf_oil");
  });
});
