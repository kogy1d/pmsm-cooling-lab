import { describe, expect, it } from 'vitest';
import {
  CONDUCTORS,
  DEFAULT_MATERIALS,
  HOUSINGS,
  INSULATIONS,
  MAGNETS,
  STEELS,
  WIRE_DEFINITIONS,
  effectiveInsulationK,
  hairpinAcLossRatioAt20C,
  validateMaterials,
} from '../../src/thermal/materials';
import type {
  ConductorId,
  HousingId,
  InsulationId,
  MagnetId,
  MaterialDefinition,
  MaterialSelection,
  SteelId,
  WireType,
} from '../../src/thermal/materials';

const conductorIds: ConductorId[] = ['cu_t2', 'al_ec'];
const wireTypes: WireType[] = ['round_wire', 'hairpin_flat'];
const insulationIds: InsulationId[] = ['nomex_varnish', 'pi_drip', 'epoxy_potted', 'silicone_potted'];
const steelIds: SteelId[] = ['35ww270', '50ww470', '20jneh1200'];
const magnetIds: MagnetId[] = ['n42sh', 'n45uh', 'n38eh', 'n48m', 'ferrite_y30'];
const housingIds: HousingId[] = ['al_6061', 'adc12', 'ht250'];

describe('material catalog', () => {
  it('exports every supported ID with matching definition IDs and labels', () => {
    const catalogs: readonly (readonly [
      Readonly<Record<string, MaterialDefinition>>,
      readonly string[],
    ])[] = [
      [CONDUCTORS, conductorIds],
      [WIRE_DEFINITIONS, wireTypes],
      [INSULATIONS, insulationIds],
      [STEELS, steelIds],
      [MAGNETS, magnetIds],
      [HOUSINGS, housingIds],
    ];

    for (const [definitions, ids] of catalogs) {
      expect(Object.keys(definitions).sort()).toEqual([...ids].sort());
      expect(Object.keys(definitions)).toHaveLength(ids.length);
      for (const id of ids) {
        expect(definitions[id].id).toBe(id);
        expect(definitions[id].label.length).toBeGreaterThan(0);
      }
    }
  });

  it('preserves conductor and wire anchors', () => {
    expect(CONDUCTORS.cu_t2).toMatchObject({
      densityKgM3: 8960,
      specificHeatJKgK: 385,
      thermalConductivityWmK: 390,
      resistivityRatio: 1.0,
      alphaPerK: 0.00393,
    });
    expect(CONDUCTORS.al_ec).toMatchObject({
      densityKgM3: 2703,
      specificHeatJKgK: 900,
      thermalConductivityWmK: 230,
      resistivityRatio: 1.64,
      alphaPerK: 0.00403,
    });
    expect(WIRE_DEFINITIONS.round_wire).toMatchObject({ slotResistanceFactor: 1, hairpin: false });
    expect(WIRE_DEFINITIONS.hairpin_flat).toMatchObject({ slotResistanceFactor: 0.82, hairpin: true });
  });

  it('preserves all insulation anchors', () => {
    expect(INSULATIONS.nomex_varnish).toMatchObject({
      ratedTempC: 155, paperThicknessMm: 0.30, paperK: 0.14, fillK: 0.24, endWindingCoefficient: 0,
    });
    expect(INSULATIONS.pi_drip).toMatchObject({
      ratedTempC: 180, paperThicknessMm: 0.22, paperK: 0.18, fillK: 0.36, endWindingCoefficient: 0.20,
    });
    expect(INSULATIONS.epoxy_potted).toMatchObject({
      ratedTempC: 180, paperThicknessMm: 0.25, paperK: 0.22, fillK: 1.25, endWindingCoefficient: 0.72,
    });
    expect(INSULATIONS.silicone_potted).toMatchObject({
      ratedTempC: 180, paperThicknessMm: 0.25, paperK: 0.25, fillK: 2.00, endWindingCoefficient: 0.85,
    });
  });

  it('preserves all steel, magnet and housing anchors', () => {
    expect(STEELS['35ww270']).toMatchObject({ thermalConductivityWmK: 28, ironLossRatio: 1 });
    expect(STEELS['50ww470']).toMatchObject({ thermalConductivityWmK: 30, ironLossRatio: 1.32 });
    expect(STEELS['20jneh1200']).toMatchObject({ thermalConductivityWmK: 22, ironLossRatio: 0.62 });
    expect(MAGNETS.n42sh).toMatchObject({
      ratedTempC: 150, alphaBrPerK: -0.0011, alphaHcjPerK: -0.0055, eddyLossRatio: 1,
    });
    expect(MAGNETS.n45uh).toMatchObject({
      ratedTempC: 180, alphaBrPerK: -0.0011, alphaHcjPerK: -0.0048, eddyLossRatio: 1,
    });
    expect(MAGNETS.n38eh).toMatchObject({
      ratedTempC: 200, alphaBrPerK: -0.00105, alphaHcjPerK: -0.0042, eddyLossRatio: 1,
    });
    expect(MAGNETS.n48m).toMatchObject({
      ratedTempC: 100, alphaBrPerK: -0.0012, alphaHcjPerK: -0.0062, eddyLossRatio: 1,
    });
    expect(MAGNETS.ferrite_y30).toMatchObject({
      ratedTempC: 200, alphaBrPerK: -0.0019, alphaHcjPerK: 0.0032, eddyLossRatio: 0.02,
    });
    expect(HOUSINGS.al_6061.thermalConductivityWmK).toBe(167);
    expect(HOUSINGS.adc12.thermalConductivityWmK).toBe(96);
    expect(HOUSINGS.ht250.thermalConductivityWmK).toBe(48);
  });

  it('keeps the documented default selection', () => {
    expect(DEFAULT_MATERIALS).toEqual({
      conductorId: 'cu_t2',
      wireType: 'round_wire',
      insulationId: 'nomex_varnish',
      steelId: '35ww270',
      magnetId: 'n42sh',
      housingId: 'al_6061',
      slotFillFactor: 0.45,
      interferenceGapMm: 0.035,
    });
  });
});

describe('validateMaterials', () => {
  it('accepts every valid catalog ID', () => {
    for (const conductorId of conductorIds) {
      for (const wireType of wireTypes) {
        for (const insulationId of insulationIds) {
          for (const steelId of steelIds) {
            for (const magnetId of magnetIds) {
              for (const housingId of housingIds) {
                expect(validateMaterials({
                  conductorId, wireType, insulationId, steelId, magnetId, housingId,
                  slotFillFactor: 0.45, interferenceGapMm: 0.035,
                })).toEqual({});
              }
            }
          }
        }
      }
    }
  });

  it('accepts inclusive slot-fill and interference-gap boundaries', () => {
    expect(validateMaterials({ ...DEFAULT_MATERIALS, slotFillFactor: 0.30, interferenceGapMm: 0.005 })).toEqual({});
    expect(validateMaterials({ ...DEFAULT_MATERIALS, slotFillFactor: 0.75, interferenceGapMm: 0.12 })).toEqual({});
  });

  it('rejects values just outside boundaries and non-finite numbers', () => {
    for (const slotFillFactor of [0.2999, 0.7501, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateMaterials({ ...DEFAULT_MATERIALS, slotFillFactor }).slotFillFactor).toContain('0.30–0.75');
    }
    for (const interferenceGapMm of [0.0049, 0.1201, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(validateMaterials({ ...DEFAULT_MATERIALS, interferenceGapMm }).interferenceGapMm).toContain('0.005–0.12');
    }
  });

  it('reports every invalid ID independently', () => {
    const errors = validateMaterials({
      conductorId: 'unknown',
      wireType: 'unknown',
      insulationId: 'unknown',
      steelId: 'unknown',
      magnetId: 'unknown',
      housingId: 'unknown',
      slotFillFactor: 0.45,
      interferenceGapMm: 0.035,
    } as unknown as MaterialSelection);
    expect(Object.keys(errors).sort()).toEqual([
      'conductorId', 'housingId', 'insulationId', 'magnetId', 'steelId', 'wireType',
    ]);
    for (const message of Object.values(errors)) expect(message).toContain('有效');
  });
});

describe('derived material effects', () => {
  it('uses the squared hairpin AC loss formula at 20 °C', () => {
    expect(hairpinAcLossRatioAt20C(8, 3000)).toBeCloseTo(0.24, 12);
    expect(hairpinAcLossRatioAt20C(8, 1500)).toBeCloseTo(0.06, 12);
    expect(hairpinAcLossRatioAt20C(4, 3000)).toBeCloseTo(0.06, 12);
    expect(hairpinAcLossRatioAt20C(8, 0)).toBe(0);
  });

  it('combines paper and fill as series resistances with 55/45 weights', () => {
    for (const insulationId of insulationIds) {
      const material = INSULATIONS[insulationId];
      const expectedK = 1 / (0.55 / material.paperK + 0.45 / material.fillK);
      const actualK = effectiveInsulationK({ ...DEFAULT_MATERIALS, insulationId });
      expect(actualK).toBeCloseTo(expectedK, 12);
      expect(actualK).toBeGreaterThan(material.paperK);
      expect(actualK).toBeLessThan(material.fillK);
    }
    expect(effectiveInsulationK(DEFAULT_MATERIALS)).toBeCloseTo(0.1723076923076923, 12);
  });

  it('keeps ferrite coercivity temperature coefficient positive', () => {
    expect(MAGNETS.ferrite_y30.alphaHcjPerK).toBe(0.0032);
    expect(MAGNETS.ferrite_y30.alphaHcjPerK).toBeGreaterThan(0);
  });
});
