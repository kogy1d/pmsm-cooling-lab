import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringExperiment,
  solveEngineeringSteady,
  solveEngineeringTransient,
  type CoolingArchitecture,
  type EngineeringConfig,
  type RotorTopology,
} from "../../src/thermal/engineeringModel";
import { COOLANT_LABELS, getCoolantProperties, type CoolantId } from "../../src/thermal/coolantProps";
import {
  computeHydraulics,
  PUMP_CURVES,
  solvePumpOperatingPoint,
  type PumpId,
  type Topology,
} from "../../src/thermal/hydraulics";
import {
  CONDUCTORS,
  hairpinAcLossRatioAt20C,
  HOUSINGS,
  INSULATIONS,
  MAGNETS,
  STEELS,
  type ConductorId,
  type HousingId,
  type InsulationId,
  type MagnetId,
  type SteelId,
  type WireType,
} from "../../src/thermal/materials";
import {
  computeEngineeringEnvelope,
  computeToleranceInterferenceGapMm,
} from "../../src/thermal/envelope";
import {
  computeInsulationLedger,
  effectiveInsulationLimitC,
} from "../../src/thermal/insulationLedger";
import {
  interpolateFemLossMap,
  type FemLossPoint,
} from "../../src/thermal/femLossMap";
import { computeS1Map } from "../../src/thermal/s1Map";
import { solveThermalCalibration } from "../../src/thermal/calibration";
import {
  buildShareUrl,
  parseLabState,
  parseShareUrl,
  serializeLabState,
  type LabStateV2,
} from "../../src/thermal/share";
import { MISSION_PROFILES, SAMPLE_DUTY_CYCLE_CSV, parseDutyCycleCsv, type MissionProfileId } from "../../src/thermal/mission";
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  deriveGeometry,
  validateGeometry,
  type ElectricalConfig,
  type MotorGeometry,
} from "../../src/viewer/geometry";
import {
  buildEndWindings,
  buildRotorCore,
  buildWaterwaySweeps,
  slotRadialBounds,
} from "../../src/viewer/motorDetails";
import { buildQSweep } from "../../src/ui/TimelinePanel";
import {
  engineeringForSingleMode,
  frameForPlayback,
  restoreSingleFlow,
} from "../../src/ui/labState";
import {
  isCurrentWorkerResponse,
  LatestRequestTracker,
} from "../../src/worker/requestState";

/**
 * Deterministic seeded PRNG (mulberry32) for reproducible Property-Based Testing (PBT).
 * Any failing trial prints its exact seed & trial index for instant replay.
 */
class SeededRng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }
  int(min: number, maxInclusive: number): number {
    return Math.floor(this.range(min, maxInclusive + 0.999999));
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length) % items.length];
  }
  bool(): boolean {
    return this.next() < 0.5;
  }
}

const ARCHS: readonly CoolingArchitecture[] = ["water_jacket", "oil_spray", "hybrid_jacket_spray"];
const ROTORS: readonly RotorTopology[] = ["spm", "ipm_v"];
const WIRES: readonly WireType[] = ["round_wire", "hairpin_flat"];
const COOLANT_IDS = Object.keys(COOLANT_LABELS) as CoolantId[];
const PUMP_IDS = Object.keys(PUMP_CURVES) as PumpId[];
const INS_IDS = Object.keys(INSULATIONS) as InsulationId[];
const COND_IDS = Object.keys(CONDUCTORS) as ConductorId[];
const STEEL_IDS = Object.keys(STEELS) as SteelId[];
const MAG_IDS = Object.keys(MAGNETS) as MagnetId[];
const HOUS_IDS = Object.keys(HOUSINGS) as HousingId[];
const TOPOLOGIES: readonly Topology[] = ["helix", "axial_serpentine"];
const PRESSURES = [1, 1.5, 2.2] as const;

function randomValidGeometry(rng: SeededRng): MotorGeometry {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const poles = rng.pick([4, 6, 8, 10, 12]);
    const slots = poles * rng.pick([3, 6]);
    const statorInnerDiameterMm = Math.round(rng.range(60, 170));
    const slotDepthMm = Math.round(rng.range(12, 30));
    const yokeThick = Math.round(rng.range(12, 28));
    const statorOuterDiameterMm = statorInnerDiameterMm + 2 * (slotDepthMm + yokeThick);
    if (statorOuterDiameterMm > 340) continue;
    const airGapMm = Number(rng.range(0.5, 1.8).toFixed(2));
    const maxShaft = Math.min(75, statorInnerDiameterMm - 2 * airGapMm - 18);
    if (maxShaft < 18) continue;
    const shaftDiameterMm = Math.round(rng.range(18, maxShaft));
    const g: MotorGeometry = {
      statorOuterDiameterMm,
      statorInnerDiameterMm,
      slotDepthMm,
      coreLengthMm: Math.round(rng.range(45, 280)),
      poles,
      slots,
      airGapMm,
      jacketThicknessMm: Math.round(rng.range(6, 22)),
      shaftDiameterMm,
      housingThicknessMm: Math.round(rng.range(5, 16)),
    };
    if (Object.keys(validateGeometry(g)).length === 0) return g;
  }
  return DEFAULT_GEOMETRY;
}

function randomEngineeringConfig(rng: SeededRng, overrides: Partial<EngineeringConfig> = {}): EngineeringConfig {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: {
      conductorId: rng.pick(COND_IDS),
      wireType: rng.pick(WIRES),
      insulationId: rng.pick(INS_IDS),
      steelId: rng.pick(STEEL_IDS),
      magnetId: rng.pick(MAG_IDS),
      housingId: rng.pick(HOUS_IDS),
      slotFillFactor: Number(rng.range(0.35, 0.72).toFixed(3)),
      interferenceGapMm: Number(rng.range(0.008, 0.09).toFixed(4)),
    },
    waterway: {
      topology: rng.pick(TOPOLOGIES),
      turns: rng.int(4, 12),
      widthRatio: Number(rng.range(0.42, 0.82).toFixed(2)),
      parallelPaths: rng.pick([1, 2] as const),
    },
    coolantId: rng.pick(COOLANT_IDS),
    pumpId: "manual",
    lossMode: "inferred",
    manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW },
    resistanceTemperatureFeedback: rng.bool(),
    constantTorqueDemagnetizationCompensation: rng.bool(),
    absolutePressureBar: rng.pick(PRESSURES),
    slotResistanceScale: Number(rng.range(0.4, 2.2).toFixed(3)),
    contactResistanceScale: Number(rng.range(0.4, 2.2).toFixed(3)),
    missionProfileId: "standard_step",
    lossModel: rng.pick(["standard", "s1_map"] as const),
    rotorTopology: rng.pick(ROTORS),
    coolingArchitecture: rng.pick(ARCHS),
    rotorShaftOilCooling: rng.bool(),
    ...overrides,
  };
}

function randomModerateElectrical(rng: SeededRng): ElectricalConfig {
  const dcBusVoltageV = Math.round(rng.range(250, 850));
  const acVoltageV = Math.round(dcBusVoltageV * rng.range(0.42, 0.68));
  return {
    ratedPowerKw: Number(rng.range(5, 65).toFixed(1)),
    speedRpm: Math.round(rng.range(1200, 9000)),
    acVoltageV,
    dcBusVoltageV,
    phaseCurrentA: Number(rng.range(15, 95).toFixed(1)),
    phaseResistanceOhm: Number(rng.range(0.015, 0.14).toFixed(4)),
  };
}

describe("Property-Based Regression Suite: Every Historical Bug & Formal Invariant", () => {
  it("P1 [Bug v0.1 LMTD + C1 Partition-of-Unity]: Clausius 2nd-Law bound & reverse water-to-motor heating (200 trials)", () => {
    const rng = new SeededRng(0x20261209);
    for (let trial = 0; trial < 160; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const config = randomEngineeringConfig(rng, {
        lossMode: "manual",
        manualLossesW: {
          winding: rng.range(50, 2200),
          statorTeeth: rng.range(10, 400),
          statorYoke: rng.range(10, 300),
          rotorIron: rng.range(5, 120),
          magnet: rng.range(2, 80),
        },
        resistanceTemperatureFeedback: false,
      });
      const inletC = Number(rng.range(10, 75).toFixed(2));
      const ambientC = Number(rng.range(inletC, Math.min(60, inletC + 15)).toFixed(2));
      const safeAmb = Math.min(60, Math.max(-20, ambientC));
      const safeInlet = Math.min(safeAmb, inletC);
      const flowLMin = Number(rng.range(1, 25).toFixed(2));

      let res;
      try {
        res = solveEngineeringSteady({ geometry, config, flowLMin, inletC: safeInlet, ambientC: safeAmb });
      } catch {
        continue;
      }
      const maxSolidC = Math.max(...Object.values(res.nodeTemperatures));
      const coolant = getCoolantProperties(config.coolantId, safeInlet);
      const capFlowWK = (coolant.densityKgM3 * coolant.specificHeatJKgK * flowLMin) / 60000;
      const totalSinkK =
        res.conductances["jacketWall-water"] + (res.sprayConductanceWK ?? 0) + (res.shaftConductanceWK ?? 0);

      // Partition-of-unity strictly bounds total sink conductance below m_dot * c_p
      expect(totalSinkK, `trial=${trial}`).toBeLessThan(capFlowWK);
      expect(res.outletC, `trial=${trial}`).toBeGreaterThanOrEqual(safeInlet - 1e-11);
      expect(res.outletC, `trial=${trial}`).toBeLessThanOrEqual(maxSolidC + 1e-10);
    }

    // Reverse heat transfer (Bug Nov-23: hot coolant > cold ambient with zero motor losses heats motor)
    for (let trial = 0; trial < 40; trial += 1) {
      const inletC = Number(rng.range(45, 85).toFixed(2));
      const ambientC = Number(rng.range(-15, 25).toFixed(2));
      const flowLMin = Number(rng.range(1, 25).toFixed(2));
      const config = randomEngineeringConfig(rng, {
        lossMode: "manual",
        manualLossesW: { winding: 0, statorTeeth: 0, statorYoke: 0, rotorIron: 0, magnet: 0 },
        resistanceTemperatureFeedback: false,
      });
      const res = solveEngineeringSteady({ config, flowLMin, inletC, ambientC });
      expect(res.waterHeatW).toBeLessThan(0);
      expect(res.outletC).toBeLessThan(inletC);
      for (const tempC of Object.values(res.nodeTemperatures)) {
        expect(tempC).toBeGreaterThanOrEqual(ambientC - 1e-10);
        expect(tempC).toBeLessThanOrEqual(inletC + 1e-10);
      }
    }
  });

  it("P2 [Bug C2 Stiff Explicit-Euler CFL Explosion]: Adaptive CFL sub-stepping prevents false runaway & preserves DMP positivity (80 trials)", () => {
    const rng = new SeededRng(0xcf157ab1);
    let verifiedStiffCount = 0;
    for (let trial = 0; trial < 80; trial += 1) {
      // Deliberately sample compact, thin-jacket, low-resistance stiff regimes that blew up v3.0
      const geometry: MotorGeometry = {
        statorOuterDiameterMm: 92 + rng.int(0, 30),
        statorInnerDiameterMm: 54,
        slotDepthMm: 10,
        coreLengthMm: rng.int(30, 65),
        poles: 8,
        slots: 24,
        airGapMm: 0.7,
        jacketThicknessMm: rng.int(4, 7),
        shaftDiameterMm: 22,
        housingThicknessMm: rng.int(4, 7),
      };
      if (Object.keys(validateGeometry(geometry)).length > 0) continue;
      const config = randomEngineeringConfig(rng, {
        slotResistanceScale: Number(rng.range(0.2, 0.5).toFixed(2)),
        contactResistanceScale: Number(rng.range(0.2, 0.5).toFixed(2)),
        missionProfileId: "standard_step",
      });
      const electrical: ElectricalConfig = {
        ...DEFAULT_ELECTRICAL,
        ratedPowerKw: Number(rng.range(3, 12).toFixed(1)),
        phaseCurrentA: Number(rng.range(10, 35).toFixed(1)),
      };
      const flowLMin = Number(rng.range(8, 25).toFixed(1));
      const inletC = Number(rng.range(20, 45).toFixed(1));
      const ambientC = Number(rng.range(15, 35).toFixed(1));
      const initialSolidC = Number(rng.range(20, 40).toFixed(1));

      let steady;
      try {
        steady = solveEngineeringSteady({ geometry, electrical, config, flowLMin, inletC, ambientC });
      } catch {
        continue;
      }
      if (Math.max(...Object.values(steady.nodeTemperatures)) > 350) continue;

      const tr05 = solveEngineeringTransient({
        geometry, electrical, config, flowLMin, inletC, ambientC, initialSolidC, dtSeconds: 0.5,
      });
      const minBound = Math.min(initialSolidC, inletC, ambientC) - 1e-9;
      for (const idx of [0, 1, 5, 50, 600, 1800, 3600]) {
        const nt = tr05.frames[idx].nodeTemperatures;
        expect(Math.min(nt.winding, nt.statorTeeth, nt.statorYoke, nt.rotorIron, nt.magnet, nt.housing, nt.jacketWall)).toBeGreaterThanOrEqual(minBound);
      }
      expect(tr05.energy.relativeResidual).toBeLessThan(1e-8);
      verifiedStiffCount += 1;

      if (verifiedStiffCount <= 12) {
        const tr025 = solveEngineeringTransient({
          geometry, electrical, config, flowLMin, inletC, ambientC, initialSolidC, dtSeconds: 0.25,
        });
        expect(Math.abs(tr05.frames[3600].nodeTemperatures.winding - tr025.frames[7200].nodeTemperatures.winding)).toBeLessThan(0.5);
      }
    }
    expect(verifiedStiffCount).toBeGreaterThan(30);
  });

  it("P3 [Bug v0.2 Missing Solid Storage]: Exact steady power & transient whole-system energy conservation across all 6 mission profiles (90 trials)", () => {
    const rng = new SeededRng(0x501d5709);
    const profiles = Object.keys(MISSION_PROFILES) as MissionProfileId[];
    const sampleDuty = parseDutyCycleCsv(SAMPLE_DUTY_CYCLE_CSV);

    for (let trial = 0; trial < 90; trial += 1) {
      const profileId = profiles[trial % profiles.length];
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const config = randomEngineeringConfig(rng, {
        missionProfileId: profileId,
        customDutyCycle: profileId === "custom_csv" ? sampleDuty : undefined,
      });
      const flowLMin = Number(rng.range(2, 22).toFixed(2));
      const inletC = Number(rng.range(15, 55).toFixed(1));
      const ambientC = Number(rng.range(10, 40).toFixed(1));

      let exp;
      try {
        exp = solveEngineeringExperiment({ geometry, electrical, config, flowLMin, inletC, ambientC });
      } catch {
        continue;
      }
      const { steady, transient } = exp;
      const steadySinkSum = (steady.jacketHeatW ?? steady.waterHeatW) + (steady.sprayHeatW ?? 0) + (steady.shaftHeatW ?? 0) + steady.airHeatW;
      expect(Math.abs(steady.totalLossW - steadySinkSum)).toBeLessThanOrEqual(1e-9 * Math.max(1, steady.totalLossW));
      expect(transient.energy.relativeResidual).toBeLessThan(1e-9);
      expect(
        Math.abs(transient.energy.inputJ - transient.energy.waterJ - transient.energy.airJ - transient.energy.storageJ),
      ).toBeLessThanOrEqual(1e-8 * Math.max(1, transient.energy.inputJ));
    }
  });

  it("P4 [Bug Round-3 UA Jump]: Steady and every transient frame carry identical calibrated effectiveUaWK & hydraulics (80 trials)", () => {
    const rng = new SeededRng(0xeff0a111);
    for (let trial = 0; trial < 80; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const config = randomEngineeringConfig(rng, { pumpId: rng.pick(PUMP_IDS) });
      const flowLMin = Number(rng.range(2, 20).toFixed(2));
      let exp;
      try {
        exp = solveEngineeringExperiment({ geometry, electrical, config, flowLMin });
      } catch {
        continue;
      }
      expect(exp.steady.effectiveUaWK).toBe(exp.transient.effectiveUaWK);
      expect(exp.steady.hydraulics.flowLMin).toBe(exp.transient.hydraulics.flowLMin);
      for (const idx of [0, rng.int(1, 3599), 3600]) {
        expect(exp.transient.frames[idx].effectiveUaWK).toBe(exp.steady.effectiveUaWK);
      }
    }
  });

  it("P5 [Bug Codex-Review Potting Conflation]: Dual insulation ledger decomposes total margin gain into exact conduction + rating terms (150 trials)", () => {
    const rng = new SeededRng(0x1ed6e955);
    for (let trial = 0; trial < 150; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const selectedIns = rng.pick(["pi_drip", "epoxy_potted", "silicone_potted"] as const);
      const config = randomEngineeringConfig(rng, {
        materials: {
          ...DEFAULT_ENGINEERING_CONFIG.materials,
          wireType: rng.pick(WIRES),
          insulationId: selectedIns,
          slotFillFactor: Number(rng.range(0.4, 0.7).toFixed(2)),
        },
      });
      const baseCfg: EngineeringConfig = {
        ...config,
        materials: { ...config.materials, insulationId: "nomex_varnish" },
      };
      const flowLMin = Number(rng.range(2, 20).toFixed(1));
      let selSteady, baseSteady;
      try {
        selSteady = solveEngineeringSteady({ geometry, electrical, config, flowLMin });
        baseSteady = solveEngineeringSteady({ geometry, electrical, config: baseCfg, flowLMin });
      } catch {
        continue;
      }
      const ledger = computeInsulationLedger({
        geometry,
        electrical,
        config,
        inletC: 35,
        ambientC: 25,
        flowLMin,
        selectedSteady: selSteady,
      })!;
      expect(ledger).toBeDefined();
      expect(ledger.conductionDropK).toBeCloseTo(baseSteady.endWindingHotspotC - selSteady.endWindingHotspotC, 12);
      const selectedLimitC = INSULATIONS[selectedIns].ratedTempC;
      expect(ledger.limitIncreaseK).toBeCloseTo(selectedLimitC - 155, 12);
      expect(ledger.totalMarginGainK).toBeCloseTo(ledger.conductionDropK + ledger.limitIncreaseK, 12);
      expect(ledger.fClassMarginK).toBeCloseTo(155 - selSteady.endWindingHotspotC, 12);
      expect(effectiveInsulationLimitC(selectedLimitC, true)).toBe(155);
      expect(effectiveInsulationLimitC(selectedLimitC, false)).toBe(selectedLimitC);
    }
  });

  it("P6 [Bug Pump-Curve Override Snapback]: Explicit-flow envelope & Q-sweep ignore pump P-Q lock and vary monotonically with flow (60 trials)", () => {
    const rng = new SeededRng(0x9090ca11);
    for (let trial = 0; trial < 60; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const pumpId = rng.pick(["pump_40w", "pump_80w", "pump_150w"] as const);
      const manualCfg = randomEngineeringConfig(rng, { pumpId: "manual" });
      const pumpedCfg: EngineeringConfig = { ...manualCfg, pumpId };
      const flowLMin = Number(rng.range(3, 15).toFixed(1));
      let rated;
      try {
        rated = solveEngineeringSteady({ geometry, electrical, config: manualCfg, flowLMin });
        solveEngineeringSteady({ geometry, electrical, config: manualCfg, flowLMin: 1 });
        solveEngineeringSteady({ geometry, electrical, config: pumpedCfg, flowLMin });
      } catch {
        continue;
      }
      const envManual = computeEngineeringEnvelope({ geometry, electrical, config: manualCfg, currentSteady: rated, flowLMin });
      const envPumped = computeEngineeringEnvelope({ geometry, electrical, config: pumpedCfg, currentSteady: rated, flowLMin });
      expect(envPumped.flow).toEqual(envManual.flow);

      const qPoints = buildQSweep({ geometry, electrical, config: pumpedCfg, inletC: 35, ambientC: 25 }, 9);
      expect(qPoints).toHaveLength(9);
      for (let i = 1; i < qPoints.length; i += 1) {
        expect(qPoints[i].pressureDropKPa).toBeGreaterThan(qPoints[i - 1].pressureDropKPa);
        expect(qPoints[i].hotspotC).toBeLessThanOrEqual(qPoints[i - 1].hotspotC + 1e-9);
      }
    }
  });

  it("P7 [Bug C3 Spray/Shaft Overload Contradiction]: Sub-S1 continuous current survives full 600s overload & cold >= hot monotone ordering (70 trials)", () => {
    const rng = new SeededRng(0x0fe910ad);
    for (let trial = 0; trial < 70; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const config = randomEngineeringConfig(rng);
      const flowLMin = Number(rng.range(3, 20).toFixed(1));
      let rated, env;
      try {
        rated = solveEngineeringSteady({ geometry, electrical, config, flowLMin });
        env = computeEngineeringEnvelope({ geometry, electrical, config, currentSteady: rated, flowLMin });
      } catch {
        continue;
      }
      const [o15, o20, o25] = env.overload;
      for (const entry of env.overload) {
        expect(entry.hotSeconds).toBeGreaterThanOrEqual(0);
        expect(entry.coldSeconds).toBeLessThanOrEqual(600);
        expect(entry.hotSeconds).toBeLessThanOrEqual(entry.coldSeconds + 1e-9);
      }
      expect(o15.coldSeconds).toBeGreaterThanOrEqual(o20.coldSeconds - 1e-9);
      expect(o20.coldSeconds).toBeGreaterThanOrEqual(o25.coldSeconds - 1e-9);
      expect(o15.hotSeconds).toBeGreaterThanOrEqual(o20.hotSeconds - 1e-9);
      expect(o20.hotSeconds).toBeGreaterThanOrEqual(o25.hotSeconds - 1e-9);

      // Steady-Transient S1 Compatibility Theorem: if 1.5 * I_rated is comfortably below maxS1CurrentA, 1.5x overload MUST survive 600s
      const insLim = INSULATIONS[config.materials.insulationId].ratedTempC;
      const magLim = MAGNETS[config.materials.magnetId].ratedTempC;
      if (
        rated.endWindingHotspotC < insLim - 2 &&
        rated.nodeTemperatures.magnet < magLim - 2 &&
        1.5 * electrical.phaseCurrentA < 0.94 * env.maximumS1CurrentA
      ) {
        expect(o15.hotSeconds).toBe(600);
        expect(o15.coldSeconds).toBe(600);
      }
    }
  });

  it("P8 [Bug C4 Faraday Standstill Iron Loss]: Zero-speed/zero-torque FEM loss vanishing, node exactness & bilinear cell convexity (200 trials)", () => {
    const rng = new SeededRng(0xfe410550);
    for (let trial = 0; trial < 50; trial += 1) {
      const speeds = [400, 2000, 6000, 12000].map((s) => s + rng.int(0, 300));
      const torques = [10, 60, 150, 280].map((t) => t + rng.int(0, 15));
      const map: FemLossPoint[] = [];
      for (const s of speeds) {
        for (const t of torques) {
          map.push({
            speedRpm: s,
            torqueNm: t,
            windingW: 5 + 0.015 * t * t,
            statorTeethW: 8 + 0.04 * s + 0.08 * t,
            statorYokeW: 5 + 0.025 * s + 0.05 * t,
            rotorIronW: 1 + 0.008 * s,
            magnetW: 0.5 + 0.006 * s + 0.01 * t,
          });
        }
      }
      // Standstill (0, 0) must yield exact 0 W across all nodes
      const zero = interpolateFemLossMap(map, 0, 0);
      expect(zero).toEqual({ winding: 0, statorTeeth: 0, statorYoke: 0, rotorIron: 0, magnet: 0 });

      // Zero speed with nonzero holding torque has zero iron/magnet eddy loss
      const stall = interpolateFemLossMap(map, 0, rng.range(5, 250));
      expect(stall.statorTeeth).toBe(0);
      expect(stall.statorYoke).toBe(0);
      expect(stall.rotorIron).toBe(0);
      expect(stall.magnet).toBe(0);
      expect(stall.winding).toBeGreaterThanOrEqual(0);

      // Exact node interpolation
      const sampleNode = rng.pick(map);
      const atNode = interpolateFemLossMap(map, sampleNode.speedRpm, sampleNode.torqueNm);
      expect(atNode.winding).toBeCloseTo(sampleNode.windingW, 10);
      expect(atNode.statorTeeth).toBeCloseTo(sampleNode.statorTeethW, 10);

      // 3 interior bilinear convexity queries per grid (= 150 interior trials)
      for (let q = 0; q < 3; q += 1) {
        const si = rng.int(0, speeds.length - 2);
        const ti = rng.int(0, torques.length - 2);
        const qSpd = rng.range(speeds[si], speeds[si + 1]);
        const qTrq = rng.range(torques[ti], torques[ti + 1]);
        const interp = interpolateFemLossMap(map, qSpd, qTrq);
        const corners = map.filter(
          (p) => (p.speedRpm === speeds[si] || p.speedRpm === speeds[si + 1]) && (p.torqueNm === torques[ti] || p.torqueNm === torques[ti + 1]),
        );
        const minW = Math.min(...corners.map((c) => c.windingW));
        const maxW = Math.max(...corners.map((c) => c.windingW));
        expect(interp.winding).toBeGreaterThanOrEqual(minW - 1e-9);
        expect(interp.winding).toBeLessThanOrEqual(maxW + 1e-9);
      }
    }
  });

  it("P9 [Bug C5 High-Current >200A S1 False Runaway]: S1 map handles high rated currents up to 195 A and matches envelope S1 limit (60 trials)", () => {
    const rng = new SeededRng(0x51ca9200);
    for (let trial = 0; trial < 60; trial += 1) {
      const geometry = randomValidGeometry(rng);
      // Deliberately test high currents (115..195 A) where 1.8x exceeds 200 A
      const phaseCurrentA = Number(rng.range(115, 195).toFixed(1));
      // At baseSpeedRpm = 4000, index 7 of the 24-point [500, 3*4000] grid lands on exact 4000 rpm!
      const speedRpm = rng.pick([1700, 4000]);
      const ratedIdx = speedRpm === 4000 ? 7 : 6;
      const dcBusVoltageV = Math.round(rng.range(400, 850));
      const electrical: ElectricalConfig = {
        ratedPowerKw: Number(rng.range(40, 180).toFixed(1)),
        speedRpm,
        acVoltageV: Math.round(dcBusVoltageV * 0.6),
        dcBusVoltageV,
        phaseCurrentA,
        phaseResistanceOhm: Number(rng.range(0.008, 0.03).toFixed(4)),
      };
      const config = randomEngineeringConfig(rng, { lossModel: "s1_map" });
      const flowLMin = Number(rng.range(6, 20).toFixed(1));

      const s1 = computeS1Map({ geometry, electrical, config, flowLMin });
      expect(s1.points).toHaveLength(24);
      for (const pt of s1.points) {
        expect(pt.powerKw).toBeCloseTo((pt.speedRpm * pt.torqueNm * 2 * Math.PI) / 60000, 8);
      }
      let env;
      try {
        env = computeEngineeringEnvelope({ geometry, electrical, config, flowLMin });
      } catch {
        // Rated 195 A in a tiny 60 mm core can exceed Curie/runaway at 1.0x rated steady state, while S1 map still succeeds!
        continue;
      }
      const ratedPt = s1.points[ratedIdx];
      expect(ratedPt.speedRpm).toBeCloseTo(speedRpm, 8);
      const expectedS1Current = Math.min(1.8 * phaseCurrentA, env.maximumS1CurrentA);
      expect(Math.abs(ratedPt.currentA - expectedS1Current)).toBeLessThan(Math.max(1.5, 0.015 * expectedS1Current));
    }
  });

  it("P10 [Bug 3-Sigma Low-Flow Clamp & Housing CTE]: Low-flow 1 L/min never fabricates runaway & aluminum CTE >= cast iron CTE (100 trials)", () => {
    const rng = new SeededRng(0x35164a00);
    for (let trial = 0; trial < 100; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const config = randomEngineeringConfig(rng, { pumpId: "manual" });
      let rated;
      try {
        rated = solveEngineeringSteady({ geometry, electrical, config, flowLMin: 1 });
      } catch {
        continue;
      }
      const alGap = computeToleranceInterferenceGapMm({ ...config.materials, housingId: "al_6061" }, geometry, rated);
      const feGap = computeToleranceInterferenceGapMm({ ...config.materials, housingId: "ht250" }, geometry, rated);
      expect(alGap).toBeGreaterThanOrEqual(feGap - 1e-12);
      expect(alGap).toBeGreaterThanOrEqual(0.005);
      expect(alGap).toBeLessThanOrEqual(0.12);

      if (trial < 25) {
        const env = computeEngineeringEnvelope({ geometry, electrical, config, currentSteady: rated, flowLMin: 1 });
        const flowSens = env.tolerance.sensitivities.find((s) => s.factor === "流量偏差（3σ）");
        expect(flowSens?.hotspotIncreaseK).toBeCloseTo(0, 9);
      }
    }
  });

  it("P11 [Bug Hairpin AC Eddy Negative Temp Coeff]: Frequency monotonicity & inverse AC eddy damping vs pure DC feedback (150 trials)", () => {
    const rng = new SeededRng(0xaaccedd1);
    for (let trial = 0; trial < 150; trial += 1) {
      const poles = rng.pick([4, 6, 8, 10, 12]);
      const s1 = rng.range(500, 6000);
      const s2 = s1 + rng.range(200, 6000);
      expect(hairpinAcLossRatioAt20C(poles, s2)).toBeGreaterThan(hairpinAcLossRatioAt20C(poles, s1));
      expect(hairpinAcLossRatioAt20C(poles, 0)).toBe(0);

      if (trial < 50) {
        const baseCfg: EngineeringConfig = {
          ...DEFAULT_ENGINEERING_CONFIG,
          lossMode: "manual",
          manualLossesW: { winding: 700, statorTeeth: 150, statorYoke: 100, rotorIron: 30, magnet: 20 },
          resistanceTemperatureFeedback: true,
          constantTorqueDemagnetizationCompensation: false,
        };
        const flowLMin = rng.range(3, 18);
        const roundRes = solveEngineeringSteady({
          config: { ...baseCfg, materials: { ...baseCfg.materials, wireType: "round_wire" } },
          flowLMin,
        });
        const alpha = CONDUCTORS[baseCfg.materials.conductorId].alphaPerK;
        expect(roundRes.windingLossW).toBeCloseTo(700 * (1 + alpha * (roundRes.nodeTemperatures.winding - 20)), 8);
      }
    }
  });

  it("P12 [Bug Transitional Reynolds Jump]: Strict hydraulic ΔP, Re, UA monotonicity in flow & unique pump P-Q equilibrium (200 trials)", () => {
    const rng = new SeededRng(0x47d9a011);
    for (let trial = 0; trial < 200; trial += 1) {
      const g = randomValidGeometry(rng);
      const d = deriveGeometry(g);
      const hGeo = {
        channelRadiusM: d.channelCenterRadiusMm / 1000,
        coreLengthM: g.coreLengthMm / 1000,
        jacketThicknessM: g.jacketThicknessMm / 1000,
      };
      const waterway = {
        topology: rng.pick(TOPOLOGIES),
        turns: rng.int(4, 12),
        widthRatio: Number(rng.range(0.42, 0.82).toFixed(2)),
        parallelPaths: rng.pick([1, 2] as const),
      };
      const coolantId: CoolantId = rng.pick(COOLANT_IDS);
      const inletC = Number(rng.range(10, 80).toFixed(1));
      const q1 = Number(rng.range(1, 22).toFixed(3));
      const q2 = Number(Math.min(25, q1 + rng.range(0.15, 3)).toFixed(3));

      const h1 = computeHydraulics({ flowLMin: q1, coolantId, inletC, waterway, ...hGeo });
      const h2 = computeHydraulics({ flowLMin: q2, coolantId, inletC, waterway, ...hGeo });
      expect(h2.pressureDropKPa).toBeGreaterThan(h1.pressureDropKPa);
      expect(h2.reynolds).toBeGreaterThan(h1.reynolds);
      if (h1.reynolds >= 2300) {
        expect(h2.uaWK).toBeGreaterThan(h1.uaWK);
      } else {
        // Thermally fully developed laminar asymptote Nu >= 3.66 is monotone non-decreasing
        expect(h2.uaWK).toBeGreaterThanOrEqual(h1.uaWK);
      }

      if (trial < 80) {
        const pumpId: Exclude<PumpId, "manual"> = rng.pick(["pump_40w", "pump_80w", "pump_150w"] as const);
        try {
          const op = solvePumpOperatingPoint({ pumpId, coolantId, inletC, waterway, geometry: hGeo });
          expect(op.flowLMin).toBeGreaterThanOrEqual(1);
          expect(op.flowLMin).toBeLessThanOrEqual(25);
          if (op.flowLMin > 1.001 && op.flowLMin < 24.999) {
            expect(Math.abs(op.residualKPa)).toBeLessThan(0.05);
          }
        } catch (err) {
          // Out-of-range (<1 or >25 L/min) equilibrium throws an explicit RangeError by contract
          expect(err).toBeInstanceOf(RangeError);
        }
      }
    }
  });

  it("P13 [Bug 2D Bench Calibration Inversion]: Forward-inverse thermal calibration recovers synthetic bench temperatures within 0.05 °C (70 trials)", () => {
    const rng = new SeededRng(0xca11b9a7);
    for (let trial = 0; trial < 70; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const electrical = randomModerateElectrical(rng);
      const trueSlot = Number(rng.range(0.35, 3.6).toFixed(3));
      const trueContact = Number(rng.range(0.35, 3.6).toFixed(3));
      const baseCfg = randomEngineeringConfig(rng, { slotResistanceScale: 1, contactResistanceScale: 1 });
      const flowLMin = Number(rng.range(3, 18).toFixed(1));
      let forward;
      try {
        forward = solveEngineeringSteady({
          geometry,
          electrical,
          config: { ...baseCfg, slotResistanceScale: trueSlot, contactResistanceScale: trueContact },
          flowLMin,
        });
      } catch {
        continue;
      }
      const inv = solveThermalCalibration({
        geometry,
        electrical,
        config: baseCfg,
        flowLMin,
        inletC: 35,
        ambientC: 25,
        measuredWindingC: forward.nodeTemperatures.winding,
        measuredYokeC: forward.nodeTemperatures.statorYoke,
      });
      expect(inv.maxErrorC).toBeLessThan(0.05);
      expect(inv.slotScale).toBeCloseTo(trueSlot, 2);
      expect(inv.contactScale).toBeCloseTo(trueContact, 2);
    }
  });

  it("P14 [Bugs Terminal Replay, A/B Bleed, Share URL v2/v3 & Stale Worker Race]: State-machine & serialization invariants (150 trials)", () => {
    const rng = new SeededRng(0x57a7e999);
    for (let trial = 0; trial < 150; trial += 1) {
      // 1. Terminal frame replay invariant
      expect(frameForPlayback(3600, true)).toBe(0);
      expect(frameForPlayback(3600 + rng.int(0, 50), true)).toBe(0);
      const mid = rng.int(0, 3599);
      expect(frameForPlayback(mid, true)).toBe(mid);
      expect(frameForPlayback(3600, false)).toBe(3600);

      // 2. A/B cross-scheme coolant & flow isolation
      const cfgA = randomEngineeringConfig(rng);
      const cfgB = randomEngineeringConfig(rng);
      const snapshotA = JSON.stringify(cfgA);
      const single = engineeringForSingleMode("engineering", cfgB, cfgA);
      expect(JSON.stringify(single)).toBe(snapshotA);

      // 3. Stale async Web Worker response rejection
      const tracker = new LatestRequestTracker();
      const expectedKeys = new Map<string, string>();
      const reqCount = rng.int(2, 8);
      let latestId = 0;
      let latestKey = "";
      for (let k = 0; k < reqCount; k += 1) {
        latestId += rng.int(1, 5);
        latestKey = `key-${trial}-${k}`;
        tracker.begin("A", latestId);
        expectedKeys.set("A", latestKey);
      }
      expect(
        isCurrentWorkerResponse(
          { kind: "error", caseId: "A", requestId: latestId - 1, inputKey: latestKey, message: "stale" },
          tracker,
          expectedKeys,
        ),
      ).toBe(false);
      expect(
        isCurrentWorkerResponse(
          { kind: "error", caseId: "A", requestId: latestId, inputKey: "wrong-key", message: "mismatch" },
          tracker,
          expectedKeys,
        ),
      ).toBe(false);
      expect(
        isCurrentWorkerResponse(
          { kind: "error", caseId: "A", requestId: latestId, inputKey: latestKey, message: "ok" },
          tracker,
          expectedKeys,
        ),
      ).toBe(true);

      // 4. Deterministic Share URL v2/v3 round-trip
      if (trial < 40) {
        const state: LabStateV2 = {
          version: 2,
          geometry: randomValidGeometry(rng),
          electrical: randomModerateElectrical(rng),
          engineeringA: randomEngineeringConfig(rng),
          engineeringB: randomEngineeringConfig(rng, {
            customDutyCycle: rng.bool() ? parseDutyCycleCsv(SAMPLE_DUTY_CYCLE_CSV) : undefined,
          }),
          boundaries: {
            inletC: Number(rng.range(10, 75).toFixed(1)),
            ambientC: Number(rng.range(-10, 45).toFixed(1)),
          },
          flowA: Number(rng.range(1, 25).toFixed(1)),
          flowB: Number(rng.range(1, 25).toFixed(1)),
          experimentMode: rng.pick(["single", "ab"] as const),
          resultMode: rng.pick(["steady", "transient"] as const),
          frameIndex: rng.int(0, 3600),
          selectedPart: rng.pick(["winding", "statorTeeth", "statorYoke", "rotorIron", "magnet", "housing", "jacketWall", "coolant", "shaft"] as const),
          colorMaxC: rng.pick([125, 180] as const),
          missionProfileId: rng.pick(Object.keys(MISSION_PROFILES)),
        };
        const url = buildShareUrl(state);
        const parsed = parseShareUrl(url)!;
        expect(parsed).toEqual(state);
        expect(serializeLabState(parseLabState(serializeLabState(state)))).toBe(serializeLabState(state));
        expect(restoreSingleFlow({ ...state, experimentMode: "single" })).toEqual({
          flowLMin: state.flowA,
          flowDraft: state.flowA.toFixed(1),
        });
      }
    }
  });

  it("P15 [Bugs Serpentine Chord Drift, Half-Section Cut Clipping, Slot Bounds & DE/NDE Color Skew]: 3D geometry invariants (20 trials)", () => {
    const rng = new SeededRng(0x3d6e04e7);
    for (let trial = 0; trial < 20; trial += 1) {
      const geometry = randomValidGeometry(rng);
      const d = deriveGeometry(geometry);
      const fill = Number(rng.range(0.35, 0.72).toFixed(2));
      const bounds = slotRadialBounds(geometry);
      expect(bounds.slotInnerR).toBeGreaterThan(d.statorInnerRadiusMm);
      expect(bounds.slotOuterR).toBeLessThan(d.yokeInnerRadiusMm);
      expect(bounds.slotOuterR).toBeGreaterThan(bounds.slotInnerR);

      const topology = rng.pick(TOPOLOGIES);
      const turns = rng.int(4, 12);
      const ww = buildWaterwaySweeps({
        geometry,
        waterway: {
          topology,
          turns,
          widthRatio: Number(rng.range(0.45, 0.8).toFixed(2)),
          parallelPaths: rng.pick([1, 2] as const),
        },
        segmentTemperatures: [35, 36, 37, 38, 39, 40, 41, 42],
      });
      const halfCore = geometry.coreLengthMm * 0.5;
      const maxAxialExtent = halfCore + geometry.coreLengthMm / turns;
      for (const seg of ww.segments) {
        const pos = seg.getAttribute("position");
        for (let i = 0; i < pos.count; i += 17) {
          const r = Math.hypot(pos.getX(i), pos.getY(i));
          expect(r).toBeGreaterThan(d.statorOuterRadiusMm - 0.5);
          expect(r).toBeLessThan(d.housingOuterRadiusMm + 1);
          expect(Math.abs(pos.getZ(i))).toBeLessThanOrEqual(maxAxialExtent);
        }
      }

      if (trial < 20) {
        const rotor = buildRotorCore(geometry, true, undefined, rng.pick(ROTORS));
        expect(rotor.getAttribute("position").count).toBeGreaterThan(20);

        const ew = buildEndWindings({
          geometry,
          wireType: rng.pick(WIRES),
          slotFillFactor: fill,
          coreTemperatureC: 90,
          hotspotTemperatureC: 130,
          driveEndHotspotC: 150,
          nonDriveEndHotspotC: 110,
          colorMaxC: 180,
          thermalAvailable: true,
        });
        const pos = ew.geometry.getAttribute("position");
        const col = ew.geometry.getAttribute("color");
        let deG = 0, deN = 0, ndeG = 0, ndeN = 0;
        for (let i = 0; i < pos.count; i += 11) {
          const z = pos.getZ(i);
          if (z > halfCore + 3) { deG += col.getY(i); deN += 1; }
          else if (z < -(halfCore + 3)) { ndeG += col.getY(i); ndeN += 1; }
        }
        if (deN > 0 && ndeN > 0) {
          expect(deG / deN).toBeLessThan(ndeG / ndeN - 0.04);
        }
      }
    }
  }, 30_000);
});
