import { describe, expect, it } from 'vitest';
import { solveSteadyDirect } from '../../src/thermal/solver';
import { computeThermalBreakdown, coolantLossMechanismLabel } from '../../src/ui/thermalBreakdown';
import { estimateEndWindingHotspotC, DEFAULT_ENGINEERING_CONFIG } from '../../src/thermal/engineeringModel';

describe('thermal drop breakdown', () => {
  it('sums the default inlet-to-hotspot rise and identifies the internal bottleneck', () => {
    const snapshot = solveSteadyDirect({ flowLMin: 4, inletC: 35, ambientC: 25 });
    const hotspot = estimateEndWindingHotspotC(snapshot.nodeTemperatures.winding, snapshot.heatSources.winding, DEFAULT_ENGINEERING_CONFIG.materials);
    const result = computeThermalBreakdown(snapshot, hotspot);
    expect(result.totalRiseK).toBeCloseTo(hotspot - 35, 10);
    expect(result.segments.reduce((sum, segment) => sum + segment.temperatureDropK, 0)).toBeCloseTo(result.totalRiseK, 10);
    expect(result.segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(1, 10);
    expect(result.internalShare).toBeGreaterThan(0.5);
    expect(result.bottleneckLabel).toBe('内部槽绝缘+端部');
  });

  it('uses finite non-negative bar segments for unusual signed drops', () => {
    const snapshot = solveSteadyDirect({ flowLMin: 4, inletC: 35, ambientC: 25 });
    const result = computeThermalBreakdown(snapshot, 20);
    expect(result.segments.every((segment) => Number.isFinite(segment.temperatureDropK) && segment.temperatureDropK >= 0)).toBe(true);
    expect(result.segments.every((segment) => segment.share >= 0 && segment.share <= 1)).toBe(true);
  });

  it('translates every coolant-loss mechanism', () => {
    expect(coolantLossMechanismLabel('winding')).toBe('绕组超温触发');
    expect(coolantLossMechanismLabel('magnet')).toBe('永磁退磁触发');
    expect(coolantLossMechanismLabel('boiling')).toBe('冷却液沸腾气阻');
  });
});
