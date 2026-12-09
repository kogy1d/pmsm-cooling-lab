import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BOUNDARY_CONDITIONS,
  DEFAULT_THERMAL_CONFIG,
  NODE_DEFINITIONS,
  THERMAL_RESISTANCES_K_PER_W,
} from '../../src/thermal/baseline';
import {
  COLOR_SCALE_EXTENDED_MAX_C,
  COLOR_SCALE_MAX_C,
  COLOR_SCALE_MIN_C,
  colorScaleGradientCss,
  temperatureToCss,
  temperatureToThreeColor,
} from '../../src/thermal/colorScale';
import {
  buildThermalInputKey,
  solveLinearSystemPartialPivot,
  solveSteady,
  solveSteadyDirect,
} from '../../src/thermal/solver';
import type { ThermalRequest } from '../../src/thermal/types';

function makeRequest(flowLMin = 4): ThermalRequest {
  const boundary = DEFAULT_BOUNDARY_CONDITIONS;
  return {
    requestId: `steady-${flowLMin}`,
    caseId: 'default-water',
    inputKey: buildThermalInputKey(DEFAULT_THERMAL_CONFIG, boundary, flowLMin),
    sharedConfig: DEFAULT_THERMAL_CONFIG,
    boundary,
    flowLMin,
    mode: 'steady',
  };
}

const STEADY_BASELINE = [
  { flowLMin: 2, windingC: 116.29, outletC: 41.78, waterHeatW: 939.29 },
  { flowLMin: 4, windingC: 111.87, outletC: 38.43, waterHeatW: 949.10 },
  { flowLMin: 8, windingC: 109.26, outletC: 36.72, waterHeatW: 954.89 },
  { flowLMin: 12, windingC: 108.24, outletC: 36.15, waterHeatW: 957.14 },
] as const;

describe('documented thermal baseline', () => {
  it('preserves node order, losses, capacities, and all eight resistances', () => {
    expect(NODE_DEFINITIONS.map((node) => node.id)).toEqual([
      'winding', 'statorTeeth', 'statorYoke', 'rotorIron', 'magnet', 'housing', 'jacketWall',
    ]);
    expect(NODE_DEFINITIONS.map((node) => node.heatSourceW)).toEqual([600, 200, 130, 40, 30, 0, 0]);
    expect(NODE_DEFINITIONS.map((node) => node.heatCapacityJPerK)).toEqual([1200, 1800, 3000, 2000, 450, 2400, 1500]);
    expect(THERMAL_RESISTANCES_K_PER_W).toEqual({
      'winding-statorTeeth': 0.072,
      'statorTeeth-statorYoke': 0.015,
      'statorYoke-jacketWall': 0.015,
      'statorTeeth-rotorIron': 0.180,
      'rotorIron-magnet': 0.140,
      'statorYoke-housing': 0.120,
      'housing-jacketWall': 0.100,
      'housing-ambient': 0.400,
    });
  });
});

describe('seven-node steady solver', () => {
  it('matches the three 4 L/min anchors and air heat within tolerance', () => {
    const response = solveSteady(makeRequest(4));
    const { steady, diagnostics } = response;

    expect(Math.abs(steady.nodeTemperatures.winding - 111.87)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(steady.outletC - 38.43)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(steady.waterHeatW - 949.10)).toBeLessThanOrEqual(2);
    expect(Math.abs(steady.airHeatW - 50.90)).toBeLessThanOrEqual(2);
    expect(Math.abs(steady.nodeTemperatures.magnet - 85.47)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(steady.nodeTemperatures.housing - 45.36)).toBeLessThanOrEqual(0.1);
    expect(response.requestId).toBe('steady-4');
    expect(response.caseId).toBe('default-water');
    expect(diagnostics.converged).toBe(true);
  });

  it.each(STEADY_BASELINE)(
    'matches the steady baseline at $flowLMin L/min',
    ({ flowLMin, windingC, outletC, waterHeatW }) => {
      const { steady } = solveSteady(makeRequest(flowLMin));
      expect(Math.abs(steady.nodeTemperatures.winding - windingC)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(steady.outletC - outletC)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(steady.waterHeatW - waterHeatW)).toBeLessThanOrEqual(2);
      expect(Object.values(steady.nodeTemperatures).every(Number.isFinite)).toBe(true);
      expect(steady.totalLossW).toBe(1000);
    },
  );

  it('conserves energy with tiny nodal and whole-system residuals', () => {
    const { steady, diagnostics } = solveSteady(makeRequest());
    expect(steady.residualW).toBeLessThan(1e-8);
    expect(steady.totalLossW).toBeCloseTo(steady.waterHeatW + steady.airHeatW, 8);
    expect(diagnostics.residualW).toBe(steady.residualW);
    expect(Math.abs(diagnostics.energyResidualW)).toBeLessThan(1e-8);
    expect(diagnostics.storageW).toBe(0);
    expect(diagnostics.totalLossW).toBe(1000);
    expect(steady.deltaTK).toBeCloseTo(steady.waterHeatW / (994 * 4180 * 4 / 60000), 10);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects invalid flow %s',
    (flowLMin) => {
      expect(() => solveSteadyDirect({ flowLMin })).toThrow(/flowLMin/);
    },
  );

  it('includes flow and boundaries in a deterministic input key', () => {
    const at4 = makeRequest(4).inputKey;
    const at8 = makeRequest(8).inputKey;
    expect(at8).not.toBe(at4);
    expect(buildThermalInputKey(DEFAULT_THERMAL_CONFIG, DEFAULT_BOUNDARY_CONDITIONS, 4)).toBe(at4);
    expect(buildThermalInputKey(DEFAULT_THERMAL_CONFIG, { ...DEFAULT_BOUNDARY_CONDITIONS, inletC: 40 }, 4)).not.toBe(at4);
    expect(buildThermalInputKey(DEFAULT_THERMAL_CONFIG, { ...DEFAULT_BOUNDARY_CONDITIONS, ambientC: 30 }, 4)).not.toBe(at4);
  });

  it('produces monotonically warming water segments ending at the outlet', () => {
    const { steady } = solveSteady(makeRequest());
    const temperatures = [steady.inletC, ...steady.waterSegments.map((segment) => segment.temperatureC)];
    for (let index = 1; index < temperatures.length; index += 1) {
      expect(temperatures[index]).toBeGreaterThanOrEqual(temperatures[index - 1]);
    }
    expect(steady.waterSegments.at(-1)?.fractionUA).toBe(1);
    expect(steady.waterSegments.at(-1)?.temperatureC).toBeCloseTo(steady.outletC, 10);
    expect(steady.waterSegments[0].temperatureC).toBeGreaterThan(steady.inletC);
  });

  it('supports custom finite inlet and ambient boundaries', () => {
    const request = makeRequest(4);
    const { steady } = solveSteady({
      ...request,
      boundary: { ...DEFAULT_BOUNDARY_CONDITIONS, inletC: 40, ambientC: 30 },
    });
    expect(steady.inletC).toBe(40);
    expect(steady.airHeatW).toBeCloseTo((steady.nodeTemperatures.housing - 30) / 0.4, 10);
    expect(steady.totalLossW).toBeCloseTo(steady.waterHeatW + steady.airHeatW, 8);
  });

  it('uses partial pivoting and rejects a singular matrix', () => {
    const matrix = [[0, 2], [1, 3]] as const;
    expect(solveLinearSystemPartialPivot(matrix, [2, 4])).toEqual([1, 1]);
    expect(matrix).toEqual([[0, 2], [1, 3]]);
    expect(() => solveLinearSystemPartialPivot([[1, 2], [2, 4]], [1, 2])).toThrow(/Singular/);
  });
});

describe('fixed temperature color scale', () => {
  it('maps the four documented stops exactly', () => {
    expect(COLOR_SCALE_MIN_C).toBe(25);
    expect(COLOR_SCALE_MAX_C).toBe(125);
    expect(temperatureToCss(25)).toBe('rgb(0, 0, 255)');
    expect(temperatureToCss(55)).toBe('rgb(0, 255, 255)');
    expect(temperatureToCss(85)).toBe('rgb(255, 255, 0)');
    expect(temperatureToCss(125)).toBe('rgb(255, 0, 0)');
  });

  it('clamps out-of-range colors without changing the supplied temperature', () => {
    const coldReading = -20;
    const hotReading = 180;
    expect(temperatureToCss(coldReading)).toBe(temperatureToCss(COLOR_SCALE_MIN_C));
    expect(temperatureToCss(hotReading)).toBe(temperatureToCss(COLOR_SCALE_MAX_C));
    expect(temperatureToThreeColor(coldReading).getHexString()).toBe('0000ff');
    expect(temperatureToThreeColor(hotReading).getHexString()).toBe('ff0000');
    expect(coldReading).toBe(-20);
    expect(hotReading).toBe(180);
  });

  it('supports the 25–180 C engineering range without changing the default scale', () => {
    expect(temperatureToCss(180, COLOR_SCALE_EXTENDED_MAX_C)).toBe('rgb(255, 0, 0)');
    expect(temperatureToCss(150, COLOR_SCALE_MAX_C)).toBe('rgb(255, 0, 0)');
    expect(temperatureToCss(150, COLOR_SCALE_EXTENDED_MAX_C)).not.toBe('rgb(255, 0, 0)');
    expect(colorScaleGradientCss(COLOR_SCALE_EXTENDED_MAX_C)).toContain('100.00%');
    expect(() => temperatureToCss(100, 160)).toThrow(/125 or 180/);
  });

  it('rejects non-finite color inputs', () => {
    expect(() => temperatureToCss(Number.NaN)).toThrow(/finite/);
    expect(() => temperatureToThreeColor(Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });
});
