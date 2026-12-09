import { describe, expect, it } from 'vitest';
import { COOLANT_LABELS, getCoolantProperties } from '../../src/thermal/coolantProps';
import type { CoolantId, CoolantProperties } from '../../src/thermal/coolantProps';
import {
  computeHydraulics,
  DEFAULT_WATERWAY,
  PUMP_CURVES,
  solvePumpOperatingPoint,
  validateWaterway,
} from '../../src/thermal/hydraulics';
import type {
  HydraulicGeometry,
  HydraulicInput,
  PumpId,
  SolvePumpOperatingPointInput,
  Topology,
  WaterwayConfig,
} from '../../src/thermal/hydraulics';

const GEOMETRY: HydraulicGeometry = {
  channelRadiusM: 0.095,
  coreLengthM: 0.13,
  jacketThicknessM: 0.01,
};

const PROPERTY_KEYS = [
  'densityKgM3',
  'specificHeatJKgK',
  'thermalConductivityWmK',
  'viscosityPaS',
] as const;

function makeInput(topology: Topology = 'helix', overrides: Partial<HydraulicInput> = {}): HydraulicInput {
  return {
    ...GEOMETRY,
    flowLMin: 4,
    coolantId: 'water',
    inletC: 35,
    waterway: { ...DEFAULT_WATERWAY, topology },
    ...overrides,
  };
}

function makePumpInput(
  pumpId: PumpId,
  topology: Topology = 'helix',
  coolantId: CoolantId = 'water',
): SolvePumpOperatingPointInput {
  return {
    pumpId,
    coolantId,
    inletC: coolantId === 'water' ? 35 : 40,
    waterway: { ...DEFAULT_WATERWAY, topology },
    geometry: GEOMETRY,
  };
}

describe('coolant properties', () => {
  it('anchors every water property exactly at 35 °C', () => {
    expect(getCoolantProperties('water', 35)).toStrictEqual({
      densityKgM3: 994,
      specificHeatJKgK: 4180,
      thermalConductivityWmK: 0.620,
      viscosityPaS: 0.720e-3,
    });
  });

  it('anchors every Dowtherm SR-1 50% property exactly at 40 °C', () => {
    expect(getCoolantProperties('dowtherm_sr1_50', 40)).toStrictEqual({
      densityKgM3: 1064.9,
      specificHeatJKgK: 3361,
      thermalConductivityWmK: 0.394,
      viscosityPaS: 2.26e-3,
    });
  });

  it.each<CoolantId>(['water', 'dowtherm_sr1_50'])('linearly interpolates %s between table rows', (id) => {
    const lowerTempC = id === 'water' ? 35 : 40;
    const midpointTempC = id === 'water' ? 40 : 42.5;
    const lower = getCoolantProperties(id, lowerTempC);
    const upper = getCoolantProperties(id, 45);
    const midpoint = getCoolantProperties(id, midpointTempC);
    for (const key of PROPERTY_KEYS) {
      const fraction = (midpointTempC - lowerTempC) / (45 - lowerTempC);
      expect(midpoint[key]).toBeCloseTo(lower[key] + (upper[key] - lower[key]) * fraction, 12);
    }
    const at20 = getCoolantProperties(id, 20);
    const at25 = getCoolantProperties(id, 25);
    const at30 = getCoolantProperties(id, 30);
    for (const key of PROPERTY_KEYS) {
      expect(at20[key]).toBeCloseTo((getCoolantProperties(id, 15)[key] + at25[key]) / 2, 12);
      expect(at30[key]).toBeCloseTo((at25[key] + getCoolantProperties(id, 35)[key]) / 2, 12);
    }
  });

  it('covers every requested temperature and has finite, ordered properties', () => {
    const temperatures = [5, 15, 25, 35, 45, 55, 65, 75, 85, 95];
    for (const id of ['water', 'dowtherm_sr1_50'] as const) {
      const rows = temperatures.map((tempC) => getCoolantProperties(id, tempC));
      for (const row of rows) {
        for (const key of PROPERTY_KEYS) expect(Number.isFinite(row[key]) && row[key] > 0).toBe(true);
      }
      for (let index = 1; index < rows.length; index += 1) {
        expect(rows[index].densityKgM3).toBeLessThan(rows[index - 1].densityKgM3);
        expect(rows[index].viscosityPaS).toBeLessThan(rows[index - 1].viscosityPaS);
        if (id === 'water') {
          expect(rows[index].thermalConductivityWmK).toBeGreaterThan(rows[index - 1].thermalConductivityWmK);
        } else {
          expect(rows[index].thermalConductivityWmK).toBeLessThan(rows[index - 1].thermalConductivityWmK);
        }
        if (id === 'water') {
          expect(rows[index].specificHeatJKgK).toBeLessThanOrEqual(rows[index - 1].specificHeatJKgK);
        } else {
          expect(rows[index].specificHeatJKgK).toBeGreaterThanOrEqual(rows[index - 1].specificHeatJKgK);
        }
      }
      expect(COOLANT_LABELS[id]).toBeTruthy();
    }
    expect(getCoolantProperties('dowtherm_sr1_50', 40).densityKgM3).toBe(1064.9);
  });

  it('rejects temperatures outside 5–95 °C and non-finite temperatures', () => {
    for (const id of ['water', 'dowtherm_sr1_50'] as const) {
      expect(() => getCoolantProperties(id, 4.999)).toThrow(RangeError);
      expect(() => getCoolantProperties(id, 95.001)).toThrow(RangeError);
      expect(() => getCoolantProperties(id, Number.NaN)).toThrow(/finite/);
    }
    expect(() => getCoolantProperties('unknown' as CoolantId, 35)).toThrow(/coolantId/);
  });
});

describe('waterway validation and geometry', () => {
  it('accepts defaults and inclusive control limits', () => {
    expect(DEFAULT_WATERWAY).toStrictEqual({ topology: 'helix', turns: 6, widthRatio: 0.72, parallelPaths: 1 });
    expect(validateWaterway(DEFAULT_WATERWAY)).toEqual({});
    expect(validateWaterway({ topology: 'helix', turns: 4, widthRatio: 0.4, parallelPaths: 1 })).toEqual({});
    expect(validateWaterway({ topology: 'axial_serpentine', turns: 12, widthRatio: 0.85, parallelPaths: 2 })).toEqual({});
  });

  it('reports each invalid control independently', () => {
    expect(validateWaterway({ ...DEFAULT_WATERWAY, topology: 'spiral' } as unknown as WaterwayConfig)).toHaveProperty('topology');
    expect(validateWaterway({ ...DEFAULT_WATERWAY, turns: 3 })).toHaveProperty('turns');
    expect(validateWaterway({ ...DEFAULT_WATERWAY, turns: 13 })).toHaveProperty('turns');
    expect(validateWaterway({ ...DEFAULT_WATERWAY, turns: 4.5 })).toHaveProperty('turns');
    expect(validateWaterway({ ...DEFAULT_WATERWAY, widthRatio: 0.39 })).toHaveProperty('widthRatio');
    expect(validateWaterway({ ...DEFAULT_WATERWAY, widthRatio: 0.86 })).toHaveProperty('widthRatio');
    expect(validateWaterway({ ...DEFAULT_WATERWAY, parallelPaths: 3 } as unknown as WaterwayConfig)).toHaveProperty('parallelPaths');
  });

  it('uses pitch-based helical width and the specified per-path length', () => {
    const circumference = 2 * Math.PI * GEOMETRY.channelRadiusM;
    const pitch = GEOMETRY.coreLengthM / 6;
    for (const parallelPaths of [1, 2] as const) {
      const result = computeHydraulics(makeInput('helix', {
        waterway: { ...DEFAULT_WATERWAY, parallelPaths },
      }));
      const width = 0.72 * pitch;
      const depth = 0.0035;
      const area = width * depth;
      const perimeter = 2 * (width + depth);
      const pathLength = 6 * Math.hypot(circumference, pitch * parallelPaths) / parallelPaths;
      expect(result.hydraulicDiameterM).toBeCloseTo((4 * area) / perimeter, 12);
      expect(result.hydraulicDiameterM).not.toBeCloseTo(
        (4 * ((0.72 * circumference) / 6 * depth)) / (2 * (((0.72 * circumference) / 6) + depth)),
        6,
      );
      expect(result.pathLengthM).toBeCloseTo(pathLength, 12);
      expect(result.totalPasses).toBe(6);
      expect(result.velocityMs).toBeCloseTo((4 / 60000 / parallelPaths) / area, 12);
      expect(result.uaWK).toBeCloseTo(
        result.convectionCoefficientWm2K * perimeter * pathLength * parallelPaths,
        10,
      );
      expect(result.residenceVolumeL).toBeCloseTo(area * pathLength * parallelPaths * 1000, 10);
      expect(result.pumpPowerW).toBeCloseTo(((4 / 60000) * result.pressureDropKPa * 1000) / 0.45, 10);
    }
  });

  it('uses rounded axial passes, per-path lengths and bends, and the 0.89 reductions', () => {
    const pitch = GEOMETRY.coreLengthM / 6;
    const totalPasses = Math.round((2 * Math.PI * GEOMETRY.channelRadiusM) / pitch);
    const width = 0.72 * pitch;
    const area = width * 0.0035 * 0.89;
    const perimeter = 2 * (width + 0.0035);
    const density = getCoolantProperties('water', 35).densityKgM3;
    for (const parallelPaths of [1, 2] as const) {
      const result = computeHydraulics(makeInput('axial_serpentine', {
        waterway: { ...DEFAULT_WATERWAY, topology: 'axial_serpentine', parallelPaths },
      }));
      const passesPerPath = parallelPaths === 2
        ? Math.max(2, Math.round(totalPasses / parallelPaths))
        : totalPasses;
      const pathLength = passesPerPath * GEOMETRY.coreLengthM;
      const bends = passesPerPath - 1;
      const dynamicPressureKPa = 0.5 * density * result.velocityMs ** 2 / 1000;
      const localPressureKPa = result.localPressureShare * result.pressureDropKPa;
      expect(result.totalPasses).toBe(totalPasses);
      expect(result.pathLengthM).toBeCloseTo(pathLength, 12);
      expect(localPressureKPa / dynamicPressureKPa).toBeCloseTo(2.2 * bends, 10);
      expect(result.hydraulicDiameterM).toBeCloseTo((4 * area) / perimeter, 12);
      expect(result.uaWK).toBeCloseTo(
        result.convectionCoefficientWm2K * perimeter * pathLength * parallelPaths * 0.89,
        10,
      );
      expect(result.residenceVolumeL).toBeCloseTo(area * pathLength * parallelPaths * 1000, 10);
    }
  });

  it.each<Topology>(['helix', 'axial_serpentine'])('returns finite Reynolds and UA for %s with one or two paths', (topology) => {
    for (const parallelPaths of [1, 2] as const) {
      const result = computeHydraulics(makeInput(topology, {
        flowLMin: 8,
        waterway: { ...DEFAULT_WATERWAY, topology, parallelPaths },
      }));
      expect(Number.isFinite(result.reynolds) && result.reynolds > 0).toBe(true);
      expect(Number.isFinite(result.uaWK) && result.uaWK > 0).toBe(true);
      expect(Number.isFinite(result.nusselt) && result.nusselt >= 4.36).toBe(true);
      expect(Number.isFinite(result.pressureDropKPa) && result.pressureDropKPa > 0).toBe(true);
    }
  });

  it('splits parallel-branch flow while scaling wetted area and residence volume', () => {
    const waterway = { ...DEFAULT_WATERWAY, parallelPaths: 1 as const };
    const one = computeHydraulics(makeInput('helix', { flowLMin: 8, waterway }));
    const two = computeHydraulics(makeInput('helix', {
      flowLMin: 8,
      waterway: { ...waterway, parallelPaths: 2 },
    }));
    expect(two.flowLMin).toBe(8);
    expect(two.velocityMs).toBeCloseTo(one.velocityMs / 2, 12);
    expect(two.reynolds).toBeCloseTo(one.reynolds / 2, 12);
    const width = 0.72 * (GEOMETRY.coreLengthM / 6);
    const perimeter = 2 * (width + 0.0035);
    expect(two.uaWK).toBeCloseTo(two.convectionCoefficientWm2K * perimeter * two.pathLengthM * 2, 10);
    expect(two.residenceVolumeL).toBeCloseTo(width * 0.0035 * two.pathLengthM * 2 * 1000, 10);
    expect(two.pressureDropKPa).toBeLessThan(one.pressureDropKPa);
  });

  it('makes two axial paths much less restrictive than one path at equal total flow', () => {
    const waterway = { ...DEFAULT_WATERWAY, topology: 'axial_serpentine' as const, parallelPaths: 1 as const };
    const one = computeHydraulics(makeInput('axial_serpentine', { flowLMin: 4, waterway }));
    const two = computeHydraulics(makeInput('axial_serpentine', {
      flowLMin: 4,
      waterway: { ...waterway, parallelPaths: 2 },
    }));
    expect(two.pathLengthM).toBeCloseTo(one.pathLengthM / 2, 12);
    expect(two.pressureDropKPa).toBeLessThan(one.pressureDropKPa / 4);
  });

  it('makes axial pressure and bend-local share dominate at equal flow', () => {
    const helix = computeHydraulics(makeInput('helix'));
    const axial = computeHydraulics(makeInput('axial_serpentine'));
    expect(axial.pressureDropKPa).toBeGreaterThan(helix.pressureDropKPa * 2);
    expect(axial.localPressureShare).toBeGreaterThan(0.65);
    expect(helix.localPressureShare).toBeGreaterThan(0);
    expect(helix.localPressureShare).toBeLessThan(0.25);
  });
});

describe('pump operating points', () => {
  const poweredPumps: PumpId[] = ['pump_40w', 'pump_80w', 'pump_150w'];

  it.each<[Topology, CoolantId]>([
    ['helix', 'water'],
    ['helix', 'dowtherm_sr1_50'],
    ['axial_serpentine', 'water'],
    ['axial_serpentine', 'dowtherm_sr1_50'],
  ])('solves all pumps for %s with %s and gives monotonic P–Q flow', (topology, coolantId) => {
    const flows = poweredPumps.map((pumpId) => {
      const point = solvePumpOperatingPoint(makePumpInput(pumpId, topology, coolantId));
      const curve = PUMP_CURVES[pumpId];
      const external = curve.externalKPaAt10 * (point.flowLMin / 10) ** 2;
      const expectedHead = curve.shutoffKPa * (1 - (point.flowLMin / curve.maxFlowLMin) ** 1.75);
      expect(point.flowLMin).toBeGreaterThanOrEqual(1);
      expect(point.flowLMin).toBeLessThanOrEqual(25);
      expect(point.pumpHeadKPa).toBeCloseTo(expectedHead, 10);
      expect(point.systemDropKPa).toBeCloseTo(point.hydraulics.pressureDropKPa + external, 10);
      expect(Math.abs(point.residualKPa)).toBeLessThan(1e-8);
      expect(point.hydraulics.flowLMin).toBe(point.flowLMin);
      return point.flowLMin;
    });
    expect(flows[0]).toBeLessThan(flows[1]);
    expect(flows[1]).toBeLessThan(flows[2]);
  });

  it('keeps axial bend dominance at every powered-pump working point', () => {
    for (const pumpId of poweredPumps) {
      const point = solvePumpOperatingPoint(makePumpInput(pumpId, 'axial_serpentine'));
      expect(point.hydraulics.localPressureShare).toBeGreaterThan(0.65);
    }
  });

  it('returns the requested manual flow, defaulting to 4 L/min', () => {
    const defaultPoint = solvePumpOperatingPoint(makePumpInput('manual'));
    expect(defaultPoint.flowLMin).toBe(4);
    expect(defaultPoint.pumpHeadKPa).toBe(0);
    expect(defaultPoint.systemDropKPa).toBe(defaultPoint.hydraulics.pressureDropKPa);
    expect(defaultPoint.residualKPa).toBe(-defaultPoint.systemDropKPa);

    const requestedPoint = solvePumpOperatingPoint({ ...makePumpInput('manual'), flowLMin: 7 });
    expect(requestedPoint.flowLMin).toBe(7);
    expect(requestedPoint.hydraulics.flowLMin).toBe(7);
    expect(requestedPoint.residualKPa).toBe(-requestedPoint.systemDropKPa);
  });

  it('rejects invalid hydraulic inputs and unsupported pumps', () => {
    expect(() => computeHydraulics(makeInput('helix', { flowLMin: 0 }))).toThrow(/flowLMin/);
    expect(() => computeHydraulics(makeInput('helix', { flowLMin: Number.NaN }))).toThrow(/flowLMin/);
    expect(() => computeHydraulics(makeInput('helix', { channelRadiusM: -1 }))).toThrow(/channelRadiusM/);
    expect(() => computeHydraulics(makeInput('helix', { coreLengthM: 0 }))).toThrow(/coreLengthM/);
    expect(() => computeHydraulics(makeInput('helix', { jacketThicknessM: Number.POSITIVE_INFINITY }))).toThrow(/jacketThicknessM/);
    expect(() => computeHydraulics(makeInput('helix', { inletC: 96 }))).toThrow(RangeError);
    expect(() => computeHydraulics(makeInput('helix', {
      waterway: { ...DEFAULT_WATERWAY, turns: 2 },
    }))).toThrow(/turns/);
    expect(() => solvePumpOperatingPoint({ ...makePumpInput('manual'), flowLMin: -1 })).toThrow(/flowLMin/);
    expect(() => solvePumpOperatingPoint({
      ...makePumpInput('manual'),
      pumpId: 'unknown' as PumpId,
    })).toThrow(/pumpId/);
  });

  it('throws a clear error when the operating point falls below 1 L/min', () => {
    expect(() => solvePumpOperatingPoint({
      ...makePumpInput('pump_40w'),
      waterway: { topology: 'helix', turns: 12, widthRatio: 0.4, parallelPaths: 1 },
      geometry: { channelRadiusM: 0.001, coreLengthM: 0.01, jacketThicknessM: 0.1 },
    })).toThrow(/outside the supported 1–25 L\/min/);
  });
});
