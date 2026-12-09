import { describe, expect, it } from 'vitest';
import {
  crossSectionChannelPoint,
  DEFAULT_GEOMETRY,
  deriveGeometry,
  electricalMatchesBaseline,
  geometryMatchesBaseline,
  helixPoint,
  validateBoundaries,
  validateElectrical,
  validateFlow,
  validateGeometry,
} from '../../src/viewer/geometry';

describe('shared motor geometry', () => {
  it('derives the documented default radii and air gap', () => {
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    expect(d.statorOuterRadiusMm).toBe(90);
    expect(d.statorInnerRadiusMm).toBe(55);
    expect(d.rotorOuterRadiusMm).toBeCloseTo(54.2, 10);
    expect(d.jacketOuterRadiusMm).toBe(100);
    expect(d.housingOuterRadiusMm).toBe(105);
    expect(d.slotPitchRad).toBeCloseTo((Math.PI * 2) / 48, 10);
    expect(d.channelTurns).toBe(2.5);
    expect(geometryMatchesBaseline(DEFAULT_GEOMETRY)).toBe(true);
  });

  it('keeps the single helix inside the water jacket and crosses the middle section', () => {
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    for (let index = 0; index <= 100; index += 1) {
      const [x, y, z] = helixPoint(index / 100, DEFAULT_GEOMETRY);
      expect(Math.hypot(x, y)).toBeCloseTo(d.channelCenterRadiusMm, 8);
      expect(Math.abs(z)).toBeLessThanOrEqual(DEFAULT_GEOMETRY.coreLengthMm / 2);
    }
    expect(helixPoint(0, DEFAULT_GEOMETRY)[2]).toBe(-65);
    expect(helixPoint(1, DEFAULT_GEOMETRY)[2]).toBe(65);
    const [x, y] = crossSectionChannelPoint(DEFAULT_GEOMETRY);
    expect(x).toBeCloseTo(0, 8);
    expect(y).toBeCloseTo(d.channelCenterRadiusMm, 8);
    expect(helixPoint(0.5, DEFAULT_GEOMETRY)[0]).toBeCloseTo(x, 8);
    expect(helixPoint(0.5, DEFAULT_GEOMETRY)[1]).toBeCloseTo(y, 8);
  });

  it('accepts a legal 180 to 190 mm geometry preview but marks it unpaired', () => {
    const preview = { ...DEFAULT_GEOMETRY, statorOuterDiameterMm: 190 };
    expect(validateGeometry(preview)).toEqual({});
    expect(deriveGeometry(preview).statorOuterRadiusMm).toBe(95);
    expect(geometryMatchesBaseline(preview)).toBe(false);
  });

  it('rejects impossible geometry and preserves field-specific reasons', () => {
    const errors = validateGeometry({
      ...DEFAULT_GEOMETRY,
      statorOuterDiameterMm: 100,
      slotDepthMm: 50,
      airGapMm: 40,
      poles: 7,
      slots: 47,
    });
    expect(errors.statorOuterDiameterMm).toContain('外径必须大于内径');
    expect(errors.slotDepthMm).toContain('径向厚度');
    expect(errors.airGapMm).toContain('转子');
    expect(errors.poles).toContain('偶数');
    expect(errors.slots).toContain('整数倍');
  });

  it('separates electrical applicability from geometry and validates boundaries', () => {
    expect(electricalMatchesBaseline({
      ratedPowerKw: 15,
      speedRpm: 3000,
      acVoltageV: 350,
      dcBusVoltageV: 350,
      phaseCurrentA: 40,
      phaseResistanceOhm: 0.125,
    })).toBe(true);
    expect(validateElectrical({ ratedPowerKw: 20, speedRpm: 3000, acVoltageV: 350, dcBusVoltageV: 350, phaseCurrentA: 40, phaseResistanceOhm: 0.125 })).toEqual({});
    expect(validateBoundaries({ inletC: 35, ambientC: 25 })).toEqual({});
    expect(validateBoundaries({ inletC: 86, ambientC: 25 }).inletC).toContain('5–85');
    expect(validateFlow(1)).toBeUndefined();
    expect(validateFlow(25)).toBeUndefined();
    expect(validateFlow(0.9)).toContain('1.0–25.0');
    expect(validateFlow(Number.NaN)).toContain('有限');
  });
});
