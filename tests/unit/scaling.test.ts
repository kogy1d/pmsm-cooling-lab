import { describe, expect, it } from 'vitest';
import {
  BASE_AIR_GAP_NUSSELT,
  airGapNusselt,
  computeGeometryElectricalScaling,
} from '../../src/thermal/scaling';
import { ThermalInputError } from '../../src/thermal/errors';
import {
  CONDUCTORS,
  DEFAULT_MATERIALS,
  MAGNETS,
  STEELS,
} from '../../src/thermal/materials';
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  deriveGeometry,
  type MotorGeometry,
} from '../../src/viewer/geometry';

function scale(
  geometry: MotorGeometry = DEFAULT_GEOMETRY,
  electrical = DEFAULT_ELECTRICAL,
  materials = DEFAULT_MATERIALS,
) {
  return computeGeometryElectricalScaling({ geometry, electrical, materials });
}

function modifiedTaylorNumber(geometry: MotorGeometry, speedRpm: number): number {
  const d = deriveGeometry(geometry);
  const rotorRadiusM = d.rotorOuterRadiusMm / 1000;
  const gapM = geometry.airGapMm / 1000;
  return (speedRpm * 2 * Math.PI / 60) ** 2 * rotorRadiusM * gapM ** 3
    / (2.15e-5 ** 2);
}

function speedForTaylorNumber(geometry: MotorGeometry, target: number): number {
  const d = deriveGeometry(geometry);
  const rotorRadiusM = d.rotorOuterRadiusMm / 1000;
  const gapM = geometry.airGapMm / 1000;
  return 60 / (2 * Math.PI) * Math.sqrt(
    target * (2.15e-5 ** 2) / (rotorRadiusM * gapM ** 3),
  );
}

function expectedToothAreaMm2(geometry: MotorGeometry): number {
  const d = deriveGeometry(geometry);
  const slotWidth = 2 * d.toothRootRadiusMm * Math.sin(d.slotHalfAngleRad);
  const rootWidth = 2 * d.statorInnerRadiusMm * Math.sin(d.slotPitchRad / 2) - slotWidth;
  const tipWidth = 2 * d.toothRootRadiusMm * Math.sin(d.slotPitchRad / 2) - slotWidth;
  return (rootWidth + tipWidth) / 2 * geometry.slotDepthMm;
}

function expectedNusselt(taModified: number): number {
  if (taModified <= 1700) return 2;
  if (taModified <= 1e4) return 0.128 * taModified ** 0.367;
  return 0.409 * taModified ** 0.241;
}

describe('geometry and electrical scaling', () => {
  it('returns exactly one for every default volume, area, and loss ratio', () => {
    const result = scale();
    expect(Object.keys(result.volumeRatios)).toEqual([
      'winding', 'statorTeeth', 'statorYoke', 'rotorIron', 'magnet', 'housing', 'jacketWall',
    ]);
    for (const ratio of Object.values(result.volumeRatios)) expect(ratio).toBe(1);
    for (const factor of Object.values(result.areaFactors)) expect(factor).toBe(1);
    for (const ratio of Object.values(result.lossScaling)) expect(ratio).toBe(1);
    expect(BASE_AIR_GAP_NUSSELT).toBe(2);
  });

  it('scales 190 mm geometry from the documented volume and area expressions', () => {
    const geometry = { ...DEFAULT_GEOMETRY, statorOuterDiameterMm: 190 };
    const result = scale(geometry);
    const base = deriveGeometry(DEFAULT_GEOMETRY);
    const changed = deriveGeometry(geometry);

    expect(result.volumeRatios.winding).toBe(1);
    expect(result.volumeRatios.statorTeeth).toBe(1);
    expect(result.volumeRatios.statorYoke).toBeCloseTo(
      (changed.statorOuterRadiusMm ** 2 - changed.yokeInnerRadiusMm ** 2)
      / (base.statorOuterRadiusMm ** 2 - base.yokeInnerRadiusMm ** 2),
      12,
    );
    expect(result.volumeRatios.rotorIron).toBe(1);
    expect(result.volumeRatios.magnet).toBe(1);
    expect(result.volumeRatios.housing).toBeCloseTo(
      (changed.housingOuterRadiusMm ** 2 - changed.jacketOuterRadiusMm ** 2)
      / (base.housingOuterRadiusMm ** 2 - base.jacketOuterRadiusMm ** 2),
      12,
    );
    expect(result.volumeRatios.jacketWall).toBeCloseTo(
      (changed.jacketOuterRadiusMm ** 2 - changed.statorOuterRadiusMm ** 2)
      / (base.jacketOuterRadiusMm ** 2 - base.statorOuterRadiusMm ** 2),
      12,
    );
    expect(result.areaFactors.slotPerimeter).toBe(1);
    expect(result.areaFactors.toothConduction).toBe(1);
    expect(result.areaFactors.yokeLog).toBeCloseTo(
      Math.log(changed.statorOuterRadiusMm / changed.toothRootRadiusMm)
      / Math.log(base.statorOuterRadiusMm / base.toothRootRadiusMm),
      12,
    );
    expect(result.areaFactors.magnetContact).toBe(1);
    expect(result.areaFactors.housingExternal).toBeCloseTo(
      changed.housingOuterRadiusMm / base.housingOuterRadiusMm,
      12,
    );
    expect(result.areaFactors.jacketContact).toBeCloseTo(
      changed.statorOuterRadiusMm / base.statorOuterRadiusMm,
      12,
    );
    expect(result.areaFactors.gapArea).toBe(1);
    expect(result.volumeRatios.housing).toBeGreaterThan(1);
    expect(result.volumeRatios.jacketWall).toBeGreaterThan(1);
  });

  it('changes only winding volume with slot fill and applies steel conductivity to teeth', () => {
    const filled = scale(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL, {
      ...DEFAULT_MATERIALS,
      slotFillFactor: 0.6,
    });
    expect(filled.volumeRatios.winding).toBeCloseTo(0.6 / DEFAULT_MATERIALS.slotFillFactor, 12);
    for (const id of ['statorTeeth', 'statorYoke', 'rotorIron', 'magnet', 'housing', 'jacketWall'] as const) {
      expect(filled.volumeRatios[id]).toBe(1);
    }
    const steel = scale(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL, {
      ...DEFAULT_MATERIALS,
      steelId: '50ww470',
    });
    expect(steel.areaFactors.toothConduction).toBeCloseTo(STEELS['50ww470'].thermalConductivityWmK / 28, 12);
    expect(steel.lossScaling.ironRatio).toBeCloseTo(STEELS['50ww470'].ironLossRatio, 12);
  });

  it('uses the stator iron volume and fixed-thickness magnet volume in loss scaling', () => {
    const geometry = { ...DEFAULT_GEOMETRY, statorOuterDiameterMm: 190 };
    const result = scale(geometry);
    const base = deriveGeometry(DEFAULT_GEOMETRY);
    const changed = deriveGeometry(geometry);
    const baseToothVolume = expectedToothAreaMm2(DEFAULT_GEOMETRY)
      * DEFAULT_GEOMETRY.slots * DEFAULT_GEOMETRY.coreLengthMm;
    const baseYokeVolume = Math.PI * (
      base.statorOuterRadiusMm ** 2 - base.yokeInnerRadiusMm ** 2
    ) * DEFAULT_GEOMETRY.coreLengthMm;
    const changedYokeVolume = Math.PI * (
      changed.statorOuterRadiusMm ** 2 - changed.yokeInnerRadiusMm ** 2
    ) * geometry.coreLengthMm;
    const expectedIronRatio = (baseToothVolume + changedYokeVolume)
      / (baseToothVolume + baseYokeVolume);
    expect(result.lossScaling.ironRatio).toBeCloseTo(expectedIronRatio, 12);
    expect(result.lossScaling.magnetVolumeRatio).toBe(result.volumeRatios.magnet);
    expect(result.lossScaling.magnetEddyRatio).toBe(result.volumeRatios.magnet);

    const morePoles = scale({ ...DEFAULT_GEOMETRY, poles: 4 });
    expect(morePoles.areaFactors.magnetContact).toBeCloseTo(2, 12);
    expect(morePoles.volumeRatios.magnet).toBeCloseTo(1, 12);
  });
});

describe('air-gap Taylor/Nusselt scaling', () => {
  it('uses SI units and the default correlation branch', () => {
    const result = airGapNusselt(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL.speedRpm);
    const expectedTa = modifiedTaylorNumber(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL.speedRpm);
    expect(result.taModified).toBeCloseTo(expectedTa, 10);
    expect(result.nusselt).toBeCloseTo(expectedNusselt(expectedTa), 12);
    expect(result.nusselt).toBeGreaterThan(2);
    expect(result.nusselt).toBeLessThan(4);
    const scaling = scale();
    expect(scaling.airGap.taModified).toBe(result.taModified);
    expect(scaling.airGap.resistanceFactor).toBeCloseTo(2 / result.nusselt, 12);
  });

  it('covers both sides of the 1700 and 10000 branch boundaries', () => {
    for (const target of [1700, 1e4]) {
      const boundarySpeed = speedForTaylorNumber(DEFAULT_GEOMETRY, target);
      const lower = airGapNusselt(DEFAULT_GEOMETRY, boundarySpeed * (1 - 1e-12));
      const upper = airGapNusselt(DEFAULT_GEOMETRY, boundarySpeed * (1 + 1e-12));
      expect(lower.taModified).toBeLessThan(target);
      expect(upper.taModified).toBeGreaterThan(target);
      expect(lower.nusselt).toBeCloseTo(expectedNusselt(lower.taModified), 12);
      expect(upper.nusselt).toBeCloseTo(expectedNusselt(upper.taModified), 12);
    }
    expect(airGapNusselt(DEFAULT_GEOMETRY, 0)).toEqual({ taModified: 0, nusselt: 2 });
  });

  it('includes gap, area, and Nusselt changes in air-gap resistance', () => {
    const geometry = { ...DEFAULT_GEOMETRY, airGapMm: 1 };
    const electrical = { ...DEFAULT_ELECTRICAL, speedRpm: 6000 };
    const result = scale(geometry, electrical);
    const gap = airGapNusselt(geometry, electrical.speedRpm);
    const base = deriveGeometry(DEFAULT_GEOMETRY);
    const changed = deriveGeometry(geometry);
    const areaRatio = (changed.rotorOuterRadiusMm * geometry.coreLengthMm)
      / (base.rotorOuterRadiusMm * DEFAULT_GEOMETRY.coreLengthMm);
    expect(result.airGap.resistanceFactor).toBeCloseTo(
      (geometry.airGapMm / DEFAULT_GEOMETRY.airGapMm) / areaRatio * (2 / gap.nusselt),
      12,
    );
  });
});

describe('loss ratios', () => {
  it('uses aluminum resistivity at 20 °C without adding material volume capacity', () => {
    const result = scale(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL, {
      ...DEFAULT_MATERIALS,
      conductorId: 'al_ec',
    });
    expect(result.lossScaling.copperRatio20C).toBeCloseTo(
      CONDUCTORS.al_ec.resistivityRatio / CONDUCTORS.cu_t2.resistivityRatio,
      12,
    );
    expect(result.volumeRatios.winding).toBe(1);
  });

  it('applies current, resistance, speed, voltage, and material loss exponents', () => {
    const electrical = {
      ratedPowerKw: 30,
      speedRpm: 6000,
      acVoltageV: 700,
      dcBusVoltageV: 700,
      phaseCurrentA: 80,
      phaseResistanceOhm: 0.25,
    };
    const materials = { ...DEFAULT_MATERIALS, steelId: '50ww470' as const, magnetId: 'ferrite_y30' as const };
    const result = scale(DEFAULT_GEOMETRY, electrical, materials);
    const currentRatio = electrical.phaseCurrentA / DEFAULT_ELECTRICAL.phaseCurrentA;
    const speedRatio = electrical.speedRpm / DEFAULT_ELECTRICAL.speedRpm;
    const voltageRatio = electrical.acVoltageV / DEFAULT_ELECTRICAL.acVoltageV;
    const dcBusRatio = electrical.dcBusVoltageV / DEFAULT_ELECTRICAL.dcBusVoltageV;
    expect(result.lossScaling.currentRatio).toBe(currentRatio);
    expect(result.lossScaling.copperRatio20C).toBeCloseTo(
      currentRatio ** 2
      * (electrical.phaseResistanceOhm / DEFAULT_ELECTRICAL.phaseResistanceOhm)
      * CONDUCTORS.cu_t2.resistivityRatio,
      12,
    );
    expect(result.lossScaling.ironRatio).toBeCloseTo(
      speedRatio ** 1.3 * voltageRatio * dcBusRatio ** 0.35 * STEELS['50ww470'].ironLossRatio,
      12,
    );
    expect(result.lossScaling.magnetEddyRatio).toBeCloseTo(
      speedRatio ** 1.5 * Math.sqrt(currentRatio) * MAGNETS.ferrite_y30.eddyLossRatio,
      12,
    );
  });

  it('falls back to shaft power only when phase current is at its reference', () => {
    const byPower = scale(DEFAULT_GEOMETRY, { ...DEFAULT_ELECTRICAL, ratedPowerKw: 30 });
    expect(byPower.lossScaling.currentRatio).toBe(2);
    expect(byPower.lossScaling.copperRatio20C).toBe(4);
    expect(byPower.lossScaling.magnetEddyRatio).toBeCloseTo(Math.sqrt(2), 12);

    const currentWins = scale(DEFAULT_GEOMETRY, {
      ...DEFAULT_ELECTRICAL,
      ratedPowerKw: 30,
      phaseCurrentA: 20,
    });
    expect(currentWins.lossScaling.currentRatio).toBe(0.5);
    expect(currentWins.lossScaling.copperRatio20C).toBe(0.25);

    const resistanceOnly = scale(DEFAULT_GEOMETRY, {
      ...DEFAULT_ELECTRICAL,
      phaseResistanceOhm: 0.25,
    });
    expect(resistanceOnly.lossScaling.currentRatio).toBe(1);
    expect(resistanceOnly.lossScaling.copperRatio20C).toBe(2);
  });
});

describe('scaling input validation', () => {
  it.each([
    ['zero outer diameter', { statorOuterDiameterMm: 0 }],
    ['negative gap', { airGapMm: -1 }],
    ['non-finite length', { coreLengthMm: Number.NaN }],
    ['outer smaller than inner', { statorOuterDiameterMm: 100 }],
    ['slot deeper than radial core', { slotDepthMm: 50 }],
    ['odd pole count', { poles: 7 }],
    ['incompatible slot count', { slots: 47 }],
    ['gap leaving no rotor annulus', { airGapMm: 40 }],
  ])('rejects invalid geometry: %s', (_label, patch) => {
    expect(() => scale({ ...DEFAULT_GEOMETRY, ...patch })).toThrow(ThermalInputError);
  });

  it('rejects invalid speed, electrical, and material inputs with ThermalInputError', () => {
    expect(() => airGapNusselt(DEFAULT_GEOMETRY, -1)).toThrow(ThermalInputError);
    expect(() => airGapNusselt(DEFAULT_GEOMETRY, Number.NaN)).toThrow(ThermalInputError);
    expect(() => scale(DEFAULT_GEOMETRY, { ...DEFAULT_ELECTRICAL, speedRpm: 0 })).toThrow(ThermalInputError);
    expect(() => scale(DEFAULT_GEOMETRY, { ...DEFAULT_ELECTRICAL, phaseCurrentA: 201 })).toThrow(ThermalInputError);
    expect(() => scale(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL, {
      ...DEFAULT_MATERIALS,
      slotFillFactor: 0.8,
    })).toThrow(ThermalInputError);
    expect(() => scale(DEFAULT_GEOMETRY, DEFAULT_ELECTRICAL, {
      ...DEFAULT_MATERIALS,
      conductorId: 'unknown',
    } as unknown as typeof DEFAULT_MATERIALS)).toThrow(ThermalInputError);
  });
});
