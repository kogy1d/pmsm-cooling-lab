import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  solveEngineeringTransient,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import { computeEngineeringEnvelope } from "../../src/thermal/envelope";
import {
  interpolateFemLossMap,
  parseFemLossMapCsv,
  SAMPLE_MAXWELL_LOSS_MAP_CSV,
  summarizeFemLossMap,
} from "../../src/thermal/femLossMap";
import {
  parseDutyCycleCsv,
  SAMPLE_DUTY_CYCLE_CSV,
} from "../../src/thermal/mission";
import { computeS1Map } from "../../src/thermal/s1Map";
import { parseLabState, serializeLabState, type LabStateV2 } from "../../src/thermal/share";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";
import { buildEndWindings } from "../../src/viewer/motorDetails";

function makeConfig(patch: Partial<EngineeringConfig> = {}): EngineeringConfig {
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

describe("v3.0 CAE productivity upgrades", () => {
  it("parses 4-to-7 column Maxwell FEM loss maps and performs exact bilinear grid interpolation", () => {
    const points = parseFemLossMapCsv(SAMPLE_MAXWELL_LOSS_MAP_CSV);
    const summary = summarizeFemLossMap(points);
    expect(summary.pointCount).toBe(25);
    expect(summary.isRegularGrid).toBe(true);
    expect(summary.minSpeedRpm).toBe(500);
    expect(summary.maxSpeedRpm).toBe(12000);

    // Exact grid node match at (3000 rpm, 160 Nm)
    const exact = interpolateFemLossMap(points, 3000, 160);
    expect(exact.winding).toBeCloseTo(1740, 10);
    expect(exact.statorTeeth).toBeCloseTo(245, 10);

    // Midpoint bilinear interpolation between (3000, 80..160) and (6000, 80..160)
    const mid = interpolateFemLossMap(points, 4500, 120);
    expect(mid.winding).toBeCloseTo((465 + 1740 + 580 + 2060) / 4, 10);

    // 4-column compact Motor-CAD format
    const compact = parseFemLossMapCsv(
      [
        "speed_rpm,torque_nm,copper_w,iron_total_w",
        "1000,20,200,100",
        "1000,60,900,140",
        "4000,20,250,360",
        "4000,60,1050,440",
      ].join("\n"),
    );
    expect(compact).toHaveLength(4);
    const q = interpolateFemLossMap(compact, 1000, 20);
    expect(q.winding).toBeCloseTo(200, 10);
    expect(q.statorTeeth + q.statorYoke + q.rotorIron).toBeCloseTo(100, 10);
  });

  it("solves dynamic WLTC, S2 60s peak overload, and custom CSV road cycles with < 1e-10 energy conservation", () => {
    const customCycle = parseDutyCycleCsv(SAMPLE_DUTY_CYCLE_CSV);
    expect(customCycle.length).toBeGreaterThanOrEqual(10);

    for (const profileId of [
      "s2_peak_overload",
      "wltc_drive_cycle",
      "custom_csv",
    ] as const) {
      const transient = solveEngineeringTransient({
        flowLMin: 6,
        config: makeConfig({
          missionProfileId: profileId,
          ...(profileId === "custom_csv" ? { customDutyCycle: customCycle } : {}),
        }),
      });
      expect(transient.frames).toHaveLength(3601);
      expect(transient.energy.relativeResidual).toBeLessThan(1e-10);
      expect(transient.peakSummary).toBeDefined();
      expect(transient.peakSummary!.peakHotspotC).toBeGreaterThan(
        transient.frames[0].endWindingHotspotC + 20,
      );
      expect(transient.peakSummary!.peakHotspotTimeS).toBeGreaterThan(0);
    }
  });

  it("couples FEM loss maps end-to-end across steady state, WLTC transient, S1 map, envelope, and share state", () => {
    const femPoints = parseFemLossMapCsv(SAMPLE_MAXWELL_LOSS_MAP_CSV);
    const cfg = makeConfig({
      lossMode: "fem_map",
      femLossMap: femPoints,
      missionProfileId: "wltc_drive_cycle",
      coolingArchitecture: "hybrid_jacket_spray",
      coolantId: "atf_oil",
      rotorTopology: "ipm_v",
    });

    const steady = solveEngineeringSteady({
      flowLMin: 8,
      config: cfg,
    });
    expect(steady.residualW).toBeLessThan(1e-10);
    expect(
      Math.abs(steady.totalLossW - steady.waterHeatW - steady.airHeatW),
    ).toBeLessThan(1e-10);

    const transient = solveEngineeringTransient({
      flowLMin: 8,
      config: cfg,
    });
    expect(transient.energy.relativeResidual).toBeLessThan(1e-10);

    const s1 = computeS1Map({
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      config: cfg,
      flowLMin: 8,
    });
    expect(s1.points).toHaveLength(24);
    expect(s1.points.every((p) => Number.isFinite(p.torqueNm) && p.torqueNm > 0)).toBe(
      true,
    );

    const env = computeEngineeringEnvelope({
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      config: cfg,
      flowLMin: 8,
      currentSteady: steady,
    });
    expect(Number.isFinite(env.maximumS1CurrentA)).toBe(true);

    const state: LabStateV2 = {
      version: 2,
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      engineeringA: DEFAULT_ENGINEERING_CONFIG,
      engineeringB: {
        ...cfg,
        rotorShaftOilCooling: true,
        customDutyCycle: parseDutyCycleCsv(SAMPLE_DUTY_CYCLE_CSV),
      },
      boundaries: DEFAULT_BOUNDARIES,
      flowA: 2,
      flowB: 8,
      experimentMode: "ab",
      resultMode: "transient",
      frameIndex: 480,
      selectedPart: "winding",
      colorMaxC: 180,
      missionProfileId: "wltc_drive_cycle",
    };
    const parsed = parseLabState(serializeLabState(state));
    expect(parsed.engineeringB.lossMode).toBe("fem_map");
    expect(parsed.engineeringB.femLossMap).toHaveLength(25);
    expect(parsed.engineeringB.customDutyCycle?.length).toBeGreaterThan(5);
    expect(parsed.engineeringB.rotorShaftOilCooling).toBe(true);
  });

  it("extracts rotor/magnet heat via hollow-shaft oil cooling with exact nodal conservation", () => {
    const highSpeedElectrical = {
      ...DEFAULT_ELECTRICAL,
      ratedPowerKw: 45,
      speedRpm: 7500,
      phaseCurrentA: 95,
    };
    const withoutShaft = solveEngineeringSteady({
      electrical: highSpeedElectrical,
      flowLMin: 8,
      config: makeConfig({
        lossModel: "s1_map",
        rotorShaftOilCooling: false,
      }),
    });
    const withShaft = solveEngineeringSteady({
      electrical: highSpeedElectrical,
      flowLMin: 8,
      config: makeConfig({
        lossModel: "s1_map",
        rotorShaftOilCooling: true,
      }),
    });
    expect(withShaft.shaftHeatW ?? 0).toBeGreaterThan(25);
    expect(withShaft.nodeTemperatures.magnet).toBeLessThan(
      withoutShaft.nodeTemperatures.magnet - 8,
    );
    expect(
      Math.abs(
        withShaft.totalLossW -
          (withShaft.jacketHeatW ?? 0) -
          (withShaft.sprayHeatW ?? 0) -
          (withShaft.shaftHeatW ?? 0) -
          withShaft.airHeatW,
      ),
    ).toBeLessThan(1e-10);
  });

  it("computes axial DE vs NDE hotspot skew and tints 3D end-winding crowns asymmetrically", () => {
    const helixSteady = solveEngineeringSteady({
      flowLMin: 3,
      config: makeConfig({
        waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway, topology: "helix" },
      }),
    });
    const serpentineSteady = solveEngineeringSteady({
      flowLMin: 3,
      config: makeConfig({
        waterway: {
          ...DEFAULT_ENGINEERING_CONFIG.waterway,
          topology: "axial_serpentine",
        },
      }),
    });
    expect(helixSteady.axialProfile).toBeDefined();
    expect(helixSteady.axialProfile!.driveEndHotspotC).toBeGreaterThan(
      helixSteady.axialProfile!.nonDriveEndHotspotC + 3,
    );
    expect(serpentineSteady.axialProfile!.axialSkewK).toBeLessThan(
      helixSteady.axialProfile!.axialSkewK,
    );

    const endMesh = buildEndWindings({
      geometry: DEFAULT_GEOMETRY,
      wireType: "hairpin_flat",
      slotFillFactor: 0.68,
      coreTemperatureC: 95,
      hotspotTemperatureC: 130,
      driveEndHotspotC: 145,
      nonDriveEndHotspotC: 115,
      colorMaxC: 180,
      thermalAvailable: true,
    });
    const pos = endMesh.geometry.getAttribute("position");
    const col = endMesh.geometry.getAttribute("color");
    let deGreenSum = 0;
    let deCount = 0;
    let ndeGreenSum = 0;
    let ndeCount = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const z = pos.getZ(i);
      if (z > DEFAULT_GEOMETRY.coreLengthMm / 2 + 6) {
        deGreenSum += col.getY(i);
        deCount += 1;
      } else if (z < -(DEFAULT_GEOMETRY.coreLengthMm / 2 + 6)) {
        ndeGreenSum += col.getY(i);
        ndeCount += 1;
      }
    }
    expect(deCount).toBeGreaterThan(100);
    expect(ndeCount).toBeGreaterThan(100);
    // Hotter DE (145 °C) shifts toward deep red (lower green channel) than cooler NDE (115 °C, orange-yellow)
    expect(deGreenSum / deCount).toBeLessThan(ndeGreenSum / ndeCount - 0.08);
  });
});
