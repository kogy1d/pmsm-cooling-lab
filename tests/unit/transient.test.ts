import { describe, expect, it } from 'vitest';
import { NODE_DEFINITIONS } from '../../src/thermal/baseline';
import { solveSteadyDirect, solveTransientDirect } from '../../src/thermal/solver';
import type { ThermalFrame, TransientResult } from '../../src/thermal/types';

const NODE_IDS = NODE_DEFINITIONS.map((node) => node.id);

function frameAt(result: TransientResult, timeSeconds: number): ThermalFrame {
  const index = timeSeconds / result.dtSeconds;
  expect(Number.isInteger(index)).toBe(true);
  const frame = result.frames[index];
  expect(frame.timeSeconds).toBeCloseTo(timeSeconds, 10);
  return frame;
}

function totalSourceW(frame: ThermalFrame): number {
  return NODE_IDS.reduce((sum, id) => sum + frame.heatSources[id], 0);
}

function nodeValues(frame: ThermalFrame): number[] {
  return NODE_IDS.map((id) => frame.nodeTemperatures[id]);
}

describe('seven-node transient solver', () => {
  it('returns the default 3601-frame mesh and the documented initial state', () => {
    const result = solveTransientDirect();
    const initial = result.frames[0];

    expect(result.dtSeconds).toBe(0.5);
    expect(result.durationSeconds).toBe(1800);
    expect(result.frameCount).toBe(3601);
    expect(result.frames).toHaveLength(3601);
    expect(initial.timeSeconds).toBe(0);
    expect(result.frames.at(-1)?.timeSeconds).toBe(1800);
    expect(Object.keys(initial.nodeTemperatures)).toEqual(NODE_IDS);
    expect(nodeValues(initial)).toEqual([35, 35, 35, 35, 35, 35, 35]);
    expect(NODE_IDS.map((id) => initial.heatSources[id])).toEqual([360, 120, 78, 24, 18, 0, 0]);
    expect(totalSourceW(initial)).toBe(600);
    expect(initial.inletC).toBe(35);
    expect(initial.outletC).toBe(35);
    expect(initial.deltaTK).toBe(0);
    expect(initial.waterHeatW).toBe(0);
    expect(initial.airHeatW).toBe(25);
    expect(initial.storageW).toBe(575);
    expect(initial.residualW).toBe(0);
    expect(initial.waterSegments.map((segment) => segment.temperatureC)).toEqual(Array(8).fill(35));
  });

  it('keeps the 600 s state continuous and applies rated loss on the next step', () => {
    const result = solveTransientDirect();
    const before = frameAt(result, 599.5);
    const switchFrame = frameAt(result, 600);
    const after = frameAt(result, 600.5);

    expect(totalSourceW(before)).toBe(600);
    expect(totalSourceW(switchFrame)).toBe(600);
    expect(totalSourceW(after)).toBe(1000);
    expect(NODE_IDS.map((id) => switchFrame.heatSources[id])).toEqual([360, 120, 78, 24, 18, 0, 0]);
    expect(NODE_IDS.map((id) => after.heatSources[id])).toEqual([600, 200, 130, 40, 30, 0, 0]);
    const expectedAtSwitch = before.nodeTemperatures.winding + 0.5 * (
      360 - (before.nodeTemperatures.winding - before.nodeTemperatures.statorTeeth) / 0.072
    ) / 1200;
    const expectedAfterSwitch = switchFrame.nodeTemperatures.winding + 0.5 * (
      600 - (switchFrame.nodeTemperatures.winding - switchFrame.nodeTemperatures.statorTeeth) / 0.072
    ) / 1200;
    expect(switchFrame.nodeTemperatures.winding).toBeCloseTo(expectedAtSwitch, 12);
    expect(after.nodeTemperatures.winding).toBeCloseTo(expectedAfterSwitch, 12);
  });

  it.each([
    { flowLMin: 2, timeSeconds: 720, windingC: 94.8194, outletC: 38.9899, waterHeatW: 552.584 },
    { flowLMin: 8, timeSeconds: 720, windingC: 92.2751, outletC: 36.1228, waterHeatW: 622.025 },
    { flowLMin: 5.5, timeSeconds: 720, windingC: 92.768, outletC: 36.5982, waterHeatW: 608.711 },
    { flowLMin: 5.5, timeSeconds: 1800, windingC: 109.4378, outletC: 37.4268, waterHeatW: 924.278 },
  ] as const)(
    'matches the $flowLMin L/min anchor at $timeSeconds s',
    ({ flowLMin, timeSeconds, windingC, outletC, waterHeatW }) => {
      const frame = frameAt(solveTransientDirect({ flowLMin }), timeSeconds);
      expect(Math.abs(frame.nodeTemperatures.winding - windingC)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(frame.outletC - outletC)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(frame.waterHeatW - waterHeatW)).toBeLessThanOrEqual(2);
    },
  );

  it.each([
    { flowLMin: 2, windingC: 114.57, outletC: 41.5, waterHeatW: 900.1 },
    { flowLMin: 4, windingC: 110.67, outletC: 38.32, waterHeatW: 918.83 },
    { flowLMin: 8, windingC: 108.3, outletC: 36.68, waterHeatW: 929.1 },
  ] as const)(
    'matches the 30 min baseline at $flowLMin L/min',
    ({ flowLMin, windingC, outletC, waterHeatW }) => {
      const frame = frameAt(solveTransientDirect({ flowLMin }), 1800);
      expect(Math.abs(frame.nodeTemperatures.winding - windingC)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(frame.outletC - outletC)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(frame.waterHeatW - waterHeatW)).toBeLessThanOrEqual(2);
    },
  );

  it('matches the independent 5.5 L/min steady anchor without replacing the transient', () => {
    const transient = frameAt(solveTransientDirect({ flowLMin: 5.5 }), 1800);
    const steady = solveSteadyDirect({ flowLMin: 5.5 });
    expect(Math.abs(steady.nodeTemperatures.winding - 110.5016)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(steady.outletC - 37.4999)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(steady.waterHeatW - 952.131)).toBeLessThanOrEqual(2);
    expect(transient.nodeTemperatures.winding).toBeLessThan(steady.nodeTemperatures.winding);
  });

  it('matches the 4 L/min integrated energy benchmark and left-endpoint convention', () => {
    const result = solveTransientDirect({ flowLMin: 4 });
    const { energy } = result;
    const expected = { inputJ: 1_560_000, waterJ: 1_140_880, airJ: 71_900, storageJ: 347_220 };

    expect(energy.inputJ).toBe(expected.inputJ);
    for (const key of ['waterJ', 'airJ', 'storageJ'] as const) {
      expect(Math.abs(energy[key] - expected[key]) / expected[key]).toBeLessThanOrEqual(0.01);
    }
    expect(energy.relativeResidual).toBeLessThanOrEqual(0.01);
    expect(Math.abs(energy.residualJ)).toBeLessThan(0.01);
    expect(totalSourceW(frameAt(result, 600))).toBe(600);
    expect(totalSourceW(frameAt(result, 600.5))).toBe(1000);
  });

  it('checks signed whole-system and point-power conservation on every updated frame', () => {
    const result = solveTransientDirect();
    for (const frame of result.frames) {
      const lossW = totalSourceW(frame);
      expect(lossW).toBeCloseTo(frame.waterHeatW + frame.airHeatW + frame.storageW, 8);
      expect(frame.residualW).toBeLessThan(1e-8);
      expect(Object.values(frame.nodeTemperatures).every(Number.isFinite)).toBe(true);
    }
  });

  it('reproduces identical frames for identical flow inputs', () => {
    const first = solveTransientDirect({ flowLMin: 5.5 });
    const second = solveTransientDirect({ flowLMin: 5.5 });
    expect(second).toEqual(first);
  });

  it('changes by less than 0.01 °C when the step is refined from 0.5 s to 0.25 s', () => {
    const coarse = solveTransientDirect({ flowLMin: 4, dtSeconds: 0.5 });
    const fine = solveTransientDirect({ flowLMin: 4, dtSeconds: 0.25 });
    const coarseFinal = frameAt(coarse, 1800);
    const fineFinal = frameAt(fine, 1800);
    const maxDifference = Math.max(...NODE_IDS.map((id) => (
      Math.abs(coarseFinal.nodeTemperatures[id] - fineFinal.nodeTemperatures[id])
    )));

    expect(fine.dtSeconds).toBe(0.25);
    expect(fine.frameCount).toBe(7201);
    expect(maxDifference).toBeLessThan(0.01);
    expect(fine.energy.relativeResidual).toBeLessThanOrEqual(0.01);
  });

  it('produces monotonic water segments whose last temperature equals the outlet', () => {
    const result = solveTransientDirect();
    for (const timeSeconds of [0, 300, 600, 1200, 1800]) {
      const frame = frameAt(result, timeSeconds);
      const temperatures = [frame.inletC, ...frame.waterSegments.map((segment) => segment.temperatureC)];
      for (let index = 1; index < temperatures.length; index += 1) {
        expect(temperatures[index]).toBeGreaterThanOrEqual(temperatures[index - 1]);
      }
      expect(frame.waterSegments).toHaveLength(8);
      expect(frame.waterSegments.at(-1)?.fractionUA).toBe(1);
      expect(frame.waterSegments.at(-1)?.temperatureC).toBeCloseTo(frame.outletC, 10);
      expect(frame.deltaTK).toBeCloseTo(frame.outletC - frame.inletC, 10);
    }
  });

  it('preserves signed water and air heat for custom finite boundaries', () => {
    const result = solveTransientDirect({ inletC: 30, ambientC: 25, initialSolidC: 20 });
    const initial = result.frames[0];
    expect(nodeValues(initial)).toEqual(Array(7).fill(20));
    expect(initial.waterHeatW).toBeLessThan(0);
    expect(initial.outletC).toBeLessThan(initial.inletC);
    expect(initial.airHeatW).toBe(-12.5);
    expect(result.energy.relativeResidual).toBeLessThanOrEqual(0.01);
  });

  it('freezes result arrays, records, frames, and energy summaries', () => {
    const result = solveTransientDirect();
    const frame = result.frames[0];
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.frames)).toBe(true);
    expect(Object.isFrozen(result.energy)).toBe(true);
    expect(Object.isFrozen(frame)).toBe(true);
    expect(Object.isFrozen(frame.nodeTemperatures)).toBe(true);
    expect(Object.isFrozen(frame.heatSources)).toBe(true);
    expect(Object.isFrozen(frame.waterSegments)).toBe(true);
    expect(Object.isFrozen(frame.waterSegments[0])).toBe(true);
  });

  it.each([0, -0.5, 0.3, 0.75, 1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects unsupported or invalid dt %s',
    (dtSeconds) => {
      expect(() => solveTransientDirect({ dtSeconds })).toThrow(/dtSeconds/);
    },
  );

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects invalid flow %s',
    (flowLMin) => {
      expect(() => solveTransientDirect({ flowLMin })).toThrow(/flowLMin/);
    },
  );

  it.each(['inletC', 'ambientC', 'initialSolidC'] as const)(
    'rejects non-finite %s inputs',
    (field) => {
      for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(() => solveTransientDirect({ [field]: value })).toThrow(new RegExp(field));
      }
    },
  );
});
