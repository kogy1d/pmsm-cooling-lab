import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ENGINEERING_CONFIG, type EngineeringConfig } from '../../src/thermal/engineeringModel';
import {
  computeHydraulics,
  DEFAULT_WATERWAY,
  PUMP_CURVES,
  solvePumpOperatingPoint,
  type HydraulicGeometry,
  type PumpId,
  type SolvePumpOperatingPointInput,
  type Topology,
} from '../../src/thermal/hydraulics';
import PumpOperatingChart, {
  pumpHeadAt,
  systemPressureAt,
  type SystemPressureInput,
} from '../../src/ui/PumpOperatingChart';
import { DEFAULT_GEOMETRY, type MotorGeometry } from '../../src/viewer/geometry';

const POWERED_PUMPS = ['pump_40w', 'pump_80w', 'pump_150w'] as const;
const GEOMETRY: HydraulicGeometry = {
  channelRadiusM: 0.0944,
  coreLengthM: 0.13,
  jacketThicknessM: 0.01,
};
const CONFIGURATIONS: Array<[Topology, 1 | 2]> = [
  ['helix', 1],
  ['helix', 2],
  ['axial_serpentine', 1],
  ['axial_serpentine', 2],
];

function systemInput(overrides: Partial<SystemPressureInput> = {}): SystemPressureInput {
  return {
    geometry: GEOMETRY,
    coolantId: 'water',
    inletC: 35,
    waterway: { ...DEFAULT_WATERWAY },
    pumpId: 'pump_80w',
    ...overrides,
  };
}

function solveInput(pumpId: PumpId, overrides: Partial<SolvePumpOperatingPointInput> = {}): SolvePumpOperatingPointInput {
  return {
    pumpId,
    geometry: GEOMETRY,
    coolantId: 'water',
    inletC: 35,
    waterway: { ...DEFAULT_WATERWAY },
    ...overrides,
  };
}

function engineeringWith(pumpId: PumpId, topology: Topology = 'helix', parallelPaths: 1 | 2 = 1): EngineeringConfig {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    pumpId,
    waterway: { ...DEFAULT_WATERWAY, topology, parallelPaths },
  };
}

function renderChart(
  pumpId: PumpId,
  topology: Topology = 'helix',
  parallelPaths: 1 | 2 = 1,
  geometry: MotorGeometry = DEFAULT_GEOMETRY,
  flowLMin = 4,
): string {
  return renderToStaticMarkup(createElement(PumpOperatingChart, {
    geometry,
    engineering: engineeringWith(pumpId, topology, parallelPaths),
    inletC: 35,
    flowLMin,
  }));
}

function curvePath(markup: string, className: string): string {
  const match = markup.match(new RegExp(`<path class="${className}" d="([^"]+)"`));
  expect(match, `${className} path should be rendered`).not.toBeNull();
  return match![1];
}

describe('pump P–Q chart pure functions', () => {
  it.each(POWERED_PUMPS)('matches the head, midpoint and tail of %s', (pumpId) => {
    const pump = PUMP_CURVES[pumpId];
    expect(pumpHeadAt(pumpId, 0)).toBe(pump.shutoffKPa);
    expect(pumpHeadAt(pumpId, pump.maxFlowLMin)).toBeCloseTo(0, 12);
    const flow = pump.maxFlowLMin * 0.4;
    expect(pumpHeadAt(pumpId, flow)).toBeCloseTo(pump.shutoffKPa * (1 - 0.4 ** 1.75), 12);

    const heads = [0, 0.25, 0.5, 0.75, 1].map((fraction) => pumpHeadAt(pumpId, pump.maxFlowLMin * fraction));
    for (let index = 1; index < heads.length; index += 1) expect(heads[index]).toBeLessThan(heads[index - 1]);
  });

  it.each<Topology>(['helix', 'axial_serpentine'])('reduces %s system pressure with two parallel paths', (topology) => {
    for (const pumpId of POWERED_PUMPS) {
      const one = systemInput({ pumpId, waterway: { ...DEFAULT_WATERWAY, topology, parallelPaths: 1 } });
      const two = systemInput({ pumpId, waterway: { ...DEFAULT_WATERWAY, topology, parallelPaths: 2 } });
      const flow = 8;
      const oneDrop = systemPressureAt(one, flow);
      const twoDrop = systemPressureAt(two, flow);
      const oneHydraulics = computeHydraulics({
        ...one.geometry,
        flowLMin: flow,
        coolantId: one.coolantId,
        inletC: one.inletC,
        waterway: one.waterway,
      });
      const twoHydraulics = computeHydraulics({
        ...two.geometry,
        flowLMin: flow,
        coolantId: two.coolantId,
        inletC: two.inletC,
        waterway: two.waterway,
      });
      const external = PUMP_CURVES[pumpId].externalKPaAt10 * (flow / 10) ** 2;

      expect(oneDrop).toBeCloseTo(oneHydraulics.pressureDropKPa + external, 12);
      expect(twoDrop).toBeCloseTo(twoHydraulics.pressureDropKPa + external, 12);
      expect(twoDrop).toBeLessThan(oneDrop);
      expect(oneDrop - twoDrop).toBeCloseTo(oneHydraulics.pressureDropKPa - twoHydraulics.pressureDropKPa, 12);
      expect(systemPressureAt(one, 0)).toBe(0);
      expect(systemPressureAt(two, 0)).toBe(0);
    }
  });

  it('solves every pump and waterway with a residual below 1e-8 kPa', () => {
    for (const [topology, parallelPaths] of CONFIGURATIONS) {
      const waterway = { ...DEFAULT_WATERWAY, topology, parallelPaths };
      for (const pumpId of POWERED_PUMPS) {
        const point = solvePumpOperatingPoint(solveInput(pumpId, { waterway }));
        const residual = pumpHeadAt(pumpId, point.flowLMin) - systemPressureAt(systemInput({ pumpId, waterway }), point.flowLMin);
        expect(Math.abs(point.residualKPa)).toBeLessThan(1e-8);
        expect(Math.abs(residual)).toBeLessThan(1e-8);
        expect(point.systemDropKPa).toBeCloseTo(point.pumpHeadKPa, 8);
      }
    }
  });

  it('recomputes different operating flows when topology or parallel paths change', () => {
    const flowAt = (topology: Topology, parallelPaths: 1 | 2) => solvePumpOperatingPoint(solveInput('pump_80w', {
      waterway: { ...DEFAULT_WATERWAY, topology, parallelPaths },
    })).flowLMin;
    expect(flowAt('helix', 2)).toBeGreaterThan(flowAt('helix', 1));
    expect(flowAt('axial_serpentine', 2)).toBeGreaterThan(flowAt('axial_serpentine', 1));
    expect(flowAt('axial_serpentine', 1)).toBeLessThan(flowAt('helix', 1));
  });

  it('keeps manual flow fixed and rejects a fictitious manual pump curve', () => {
    const point = solvePumpOperatingPoint(solveInput('manual', { flowLMin: 7.3 }));
    expect(point.flowLMin).toBe(7.3);
    expect(point.pumpHeadKPa).toBe(0);
    expect(point.systemDropKPa).toBe(point.hydraulics.pressureDropKPa);
    expect(point.residualKPa).toBe(-point.systemDropKPa);
    expect(() => pumpHeadAt('manual', 7.3)).toThrow(/no pump curve/);
  });
});

describe('PumpOperatingChart SVG', () => {
  it.each(POWERED_PUMPS)('renders 56 samples, two curves and the solved point for %s', (pumpId) => {
    const markup = renderChart(pumpId);
    expect(curvePath(markup, 'pump-curve').match(/[ML]/g)).toHaveLength(56);
    expect(curvePath(markup, 'pump-system').match(/[ML]/g)).toHaveLength(56);
    expect(markup).toContain('class="pump-operating-point"');
    expect(markup).toContain('class="pump-chart-readout"');
    expect(markup).toContain('Q*');
    expect(markup).toContain('Δp*');
    expect(markup).toContain('kPa');
    expect(markup).toContain('L/min');
  });

  it('shows manual constant flow without drawing a curve or fake intersection', () => {
    const markup = renderChart('manual', 'helix', 1, DEFAULT_GEOMETRY, 7.3);
    expect(markup).toContain('data-testid="pump-manual"');
    expect(markup).toContain('7.3 L/min');
    expect(markup).toContain('manual 理想恒流');
    expect(markup).toContain('不求解 P–Q 交点');
    expect(markup).not.toContain('class="pump-operating-point"');
    expect(markup).not.toContain('class="pump-curve"');
    expect(markup).not.toContain('class="pump-system"');
  });

  it('naturally updates both the operating point and system curve after waterway changes', () => {
    const variants = CONFIGURATIONS.map(([topology, parallelPaths]) => {
      const markup = renderChart('pump_80w', topology, parallelPaths);
      const flow = markup.match(/class="pump-operating-point" data-flow-l-min="([^"]+)"/);
      expect(flow).not.toBeNull();
      return { flow: Number(flow![1]), systemPath: curvePath(markup, 'pump-system') };
    });
    expect(new Set(variants.map((variant) => variant.flow)).size).toBe(CONFIGURATIONS.length);
    expect(new Set(variants.map((variant) => variant.systemPath)).size).toBe(CONFIGURATIONS.length);
  });
});
