import { describe, expect, it } from 'vitest';
import {
  computeEndWindingDynamics,
  DEFAULT_ENGINEERING_CONFIG,
  DEFAULT_WATER_UA_REFERENCE,
  estimateEndWindingHotspotC,
  solveEngineeringExperiment,
  solveEngineeringSteady,
  solveEngineeringTransient,
  type EngineeringConfig,
} from '../../src/thermal/engineeringModel';
import { ThermalInputError } from '../../src/thermal/errors';
import { solveSteadyDirect, solveTransientDirect } from '../../src/thermal/solver';
import { DEFAULT_ELECTRICAL, DEFAULT_GEOMETRY } from '../../src/viewer/geometry';

function config(patch: Partial<EngineeringConfig> = {}): EngineeringConfig {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, ...patch.materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway, ...patch.waterway },
    manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW, ...patch.manualLossesW },
    ...patch,
  };
}

describe('engineering model baseline bridge', () => {
  it('preserves default steady values bit-for-bit', () => {
    const legacy = solveSteadyDirect({ flowLMin: 4, inletC: 35, ambientC: 25 });
    const engineering = solveEngineeringSteady();
    expect(engineering.modelLabel).toBe('baseline');
    expect(engineering.nodeTemperatures).toEqual(legacy.nodeTemperatures);
    expect(engineering.outletC).toBe(legacy.outletC);
    expect(engineering.waterHeatW).toBe(legacy.waterHeatW);
    expect(engineering.airHeatW).toBe(legacy.airHeatW);
    expect(engineering.residualW).toBe(legacy.residualW);
  });

  it('preserves every default transient thermal frame and the integrated energy bit-for-bit', () => {
    const legacy = solveTransientDirect({ flowLMin: 4, inletC: 35, ambientC: 25 });
    const engineering = solveEngineeringTransient();
    expect(engineering.modelLabel).toBe('baseline');
    expect(engineering.energy).toEqual(legacy.energy);
    expect(engineering.frames).toHaveLength(3601);
    for (const index of [0, 1200, 1440, 3600]) {
      const frame = engineering.frames[index];
      const baseline = legacy.frames[index];
      expect(frame.nodeTemperatures).toEqual(baseline.nodeTemperatures);
      expect(frame.outletC).toBe(baseline.outletC);
      expect(frame.waterHeatW).toBe(baseline.waterHeatW);
      expect(frame.storageW).toBe(baseline.storageW);
    }
  });
});

describe('engineering scaling and materials', () => {
  it('returns a real scaled temperature for legal custom geometry', () => {
    const baseline = solveEngineeringSteady();
    const scaled = solveEngineeringSteady({ geometry: { ...DEFAULT_GEOMETRY, statorOuterDiameterMm: 190 } });
    expect(scaled.modelLabel).toBe('engineering');
    expect(Number.isFinite(scaled.nodeTemperatures.winding)).toBe(true);
    expect(scaled.nodeTemperatures.winding).not.toBe(baseline.nodeTemperatures.winding);
    expect(scaled.residualW).toBeLessThan(1e-8);
  });

  it('scales iron loss with DC bus voltage without changing geometry', () => {
    const result = solveEngineeringSteady({ electrical: { ...DEFAULT_ELECTRICAL, dcBusVoltageV: 360 } });
    expect(result.heatSources.statorTeeth + result.heatSources.statorYoke).toBeGreaterThan(330);
    expect(result.modelLabel).toBe('engineering');
  });

  it('uses manual five-node losses when selected', () => {
    const result = solveEngineeringSteady({ config: config({ lossMode: 'manual', manualLossesW: { winding: 500, statorTeeth: 100, statorYoke: 80, rotorIron: 20, magnet: 10 } }) });
    expect(result.heatSources.winding).toBe(500);
    expect(result.totalLossW).toBe(710);
    expect(result.residualW).toBeLessThan(1e-8);
  });

  it('adds Hairpin AC loss at 20 C and applies the 0.82 slot factor', () => {
    const result = solveEngineeringSteady({ config: config({ materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, wireType: 'hairpin_flat' } }) });
    const temperatureFactor = 1 + 0.00393 * (result.nodeTemperatures.winding - 20);
    expect(result.windingLossW).toBeCloseTo(600 + 144 / temperatureFactor, 8);
    expect(result.modelLabel).toBe('engineering');
  });

  it('uses the 28 percent overhang coefficient and caps single-side rise at 65 K', () => {
    const dynamics = computeEndWindingDynamics(DEFAULT_ENGINEERING_CONFIG.materials);
    expect(dynamics.steadyRisePerWattKW).toBeCloseTo(0.0295, 12);
    expect(dynamics.localOverhangR).toBeCloseTo(0.0295 / 0.28, 12);
    expect(dynamics.capacitanceJK).toBeCloseTo(360, 12);
    expect(dynamics.timeConstantS).toBeGreaterThanOrEqual(37.5);
    expect(dynamics.timeConstantS).toBeLessThanOrEqual(40);
    expect(estimateEndWindingHotspotC(111.87, 600, DEFAULT_ENGINEERING_CONFIG.materials)).toBeCloseTo(129.57, 2);
    expect(estimateEndWindingHotspotC(100, 10_000, DEFAULT_ENGINEERING_CONFIG.materials)).toBe(165);
  });

  it('reduces end-winding rise and time constant with thermal potting', () => {
    const nomex = computeEndWindingDynamics(DEFAULT_ENGINEERING_CONFIG.materials);
    const epoxy = computeEndWindingDynamics({ ...DEFAULT_ENGINEERING_CONFIG.materials, insulationId: 'epoxy_potted' });
    expect(epoxy.resistanceKPerW).toBeLessThan(nomex.resistanceKPerW * 0.7);
    expect(epoxy.timeConstantS).toBeLessThan(nomex.timeConstantS);
    expect(estimateEndWindingHotspotC(100, 600, { ...DEFAULT_ENGINEERING_CONFIG.materials, insulationId: 'silicone_potted' }))
      .toBeLessThan(estimateEndWindingHotspotC(100, 600, DEFAULT_ENGINEERING_CONFIG.materials));
  });
});

describe('NTU continuity and end-winding dynamics', () => {
  it('normalizes default water UA to 190 and keeps outlet below the wall at every flow', () => {
    expect(DEFAULT_WATER_UA_REFERENCE).toBeGreaterThan(0);
    const engineering = config({ materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, insulationId: 'pi_drip' } });
    const reference = solveEngineeringSteady({ config: engineering });
    expect(reference.effectiveUaWK).toBeCloseTo(190, 10);
    for (const flowLMin of [1, 2, 4, 8, 12, 25]) {
      const result = solveEngineeringSteady({ flowLMin, config: engineering });
      expect(result.outletC).toBeLessThan(result.nodeTemperatures.jacketWall);
      expect(result.waterSegments.at(-1)?.temperatureC).toBeCloseTo(result.outletC, 10);
    }
  });

  it('is continuous when inlet temperature moves from 35.0 to 35.1 C', () => {
    const engineering = config({ materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, insulationId: 'pi_drip' } });
    const first = solveEngineeringSteady({ inletC: 35, config: engineering });
    const second = solveEngineeringSteady({ inletC: 35.1, config: engineering });
    expect(Math.abs(second.nodeTemperatures.winding - first.nodeTemperatures.winding)).toBeLessThan(0.2);
    expect(Math.abs(second.outletC - first.outletC)).toBeLessThan(0.2);
  });

  it('keeps conventional, epoxy and silicone end time constants in the physical 22–65 s band', () => {
    const values = (['nomex_varnish', 'pi_drip', 'epoxy_potted', 'silicone_potted'] as const).map(
      (insulationId) => computeEndWindingDynamics({ ...DEFAULT_ENGINEERING_CONFIG.materials, insulationId }).timeConstantS,
    );
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(22);
      expect(value).toBeLessThanOrEqual(65);
    }
    expect(values[2]).toBeLessThan(values[0]);
    expect(values[3]).toBeLessThanOrEqual(values[2]);
  });
});

describe('coupled engineering solver', () => {
  it('keeps steady and transient conservation below 1e-8 with temperature feedback, Hairpin and demagnetization', () => {
    const engineering = config({
      materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, wireType: 'hairpin_flat', insulationId: 'epoxy_potted' },
      resistanceTemperatureFeedback: true,
      constantTorqueDemagnetizationCompensation: true,
    });
    const steady = solveEngineeringSteady({ config: engineering });
    expect(steady.residualW).toBeLessThan(1e-8);
    expect(steady.windingLossW).toBeGreaterThan(600 * 1.24);
    const transient = solveEngineeringTransient({ config: engineering });
    expect(transient.energy.relativeResidual).toBeLessThan(1e-8);
    expect(Math.max(...transient.frames.map((frame) => frame.residualW))).toBeLessThan(1e-8);
  });

  it('converges the combined Hairpin, glycol, axial and pump case', () => {
    const engineering = config({
      materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, conductorId: 'cu_t2', wireType: 'hairpin_flat', insulationId: 'epoxy_potted' },
      coolantId: 'dowtherm_sr1_50',
      waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway, topology: 'axial_serpentine', parallelPaths: 1 },
      pumpId: 'pump_80w',
      resistanceTemperatureFeedback: true,
      constantTorqueDemagnetizationCompensation: true,
    });
    const result = solveEngineeringSteady({ config: engineering });
    expect(result.modelLabel).toBe('engineering');
    expect(result.residualW).toBeLessThan(1e-8);
  });

  it('uses the pump operating flow in the thermal and hydraulic result', () => {
    const engineering = config({ pumpId: 'pump_80w' });
    const result = solveEngineeringSteady({ config: engineering });
    expect(result.hydraulics.flowLMin).toBeGreaterThan(4);
    expect(result.hydraulics.flowLMin).toBeLessThan(22);
    expect(result.hydraulics.pumpPowerW).toBeGreaterThan(0);
    expect(result.modelLabel).toBe('engineering');
  });

  it('throws a clear thermal input error above 600 C', () => {
    expect(() => solveEngineeringSteady({
      config: config({ lossMode: 'manual', manualLossesW: { winding: 1_000_000, statorTeeth: 0, statorYoke: 0, rotorIron: 0, magnet: 0 } }),
    })).toThrow(ThermalInputError);
  });

  it('returns both advanced steady and transient records', () => {
    const result = solveEngineeringExperiment({ config: config({ coolantId: 'dowtherm_sr1_50' }) });
    expect(result.steady.modelLabel).toBe('engineering');
    expect(result.transient.modelLabel).toBe('engineering');
    expect(result.steady.hydraulics.coolant.densityKgM3).toBeGreaterThan(1000);
    expect(result.transient.energy.relativeResidual).toBeLessThan(1e-8);
  });
});
