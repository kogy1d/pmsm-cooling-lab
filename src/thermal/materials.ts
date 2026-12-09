export type ConductorId = 'cu_t2' | 'al_ec';
export type WireType = 'round_wire' | 'hairpin_flat';
export type InsulationId = 'nomex_varnish' | 'pi_drip' | 'epoxy_potted' | 'silicone_potted';
export type SteelId = '35ww270' | '50ww470' | '20jneh1200';
export type MagnetId = 'n42sh' | 'n45uh' | 'n38eh' | 'n48m' | 'ferrite_y30';
export type HousingId = 'al_6061' | 'adc12' | 'ht250';

export interface MaterialDefinition {
  id: string;
  label: string;
}

export interface ConductorDefinition extends MaterialDefinition {
  densityKgM3: number;
  specificHeatJKgK: number;
  thermalConductivityWmK: number;
  resistivityRatio: number;
  alphaPerK: number;
}

export interface WireDefinition extends MaterialDefinition {
  slotResistanceFactor: number;
  hairpin: boolean;
}

export interface InsulationDefinition extends MaterialDefinition {
  ratedTempC: number;
  paperThicknessMm: number;
  paperK: number;
  fillK: number;
  endWindingCoefficient: number;
}

export interface SteelDefinition extends MaterialDefinition {
  thermalConductivityWmK: number;
  ironLossRatio: number;
}

export interface MagnetDefinition extends MaterialDefinition {
  ratedTempC: number;
  alphaBrPerK: number;
  alphaHcjPerK: number;
  eddyLossRatio: number;
}

export interface HousingDefinition extends MaterialDefinition {
  thermalConductivityWmK: number;
}

export const CONDUCTORS: Record<ConductorId, ConductorDefinition> = {
  cu_t2: {
    id: 'cu_t2',
    label: 'T2 紫铜',
    densityKgM3: 8960,
    specificHeatJKgK: 385,
    thermalConductivityWmK: 390,
    resistivityRatio: 1.0,
    alphaPerK: 0.00393,
  },
  al_ec: {
    id: 'al_ec',
    label: 'EC 级电工铝',
    densityKgM3: 2703,
    specificHeatJKgK: 900,
    thermalConductivityWmK: 230,
    resistivityRatio: 1.64,
    alphaPerK: 0.00403,
  },
};

export const WIRE_DEFINITIONS: Record<WireType, WireDefinition> = {
  round_wire: {
    id: 'round_wire',
    label: '圆漆包线',
    slotResistanceFactor: 1,
    hairpin: false,
  },
  hairpin_flat: {
    id: 'hairpin_flat',
    label: '扁平扁线',
    slotResistanceFactor: 0.82,
    hairpin: true,
  },
};

export const INSULATIONS: Record<InsulationId, InsulationDefinition> = {
  nomex_varnish: {
    id: 'nomex_varnish',
    label: 'Nomex 纸加漆',
    ratedTempC: 155,
    paperThicknessMm: 0.30,
    paperK: 0.14,
    fillK: 0.24,
    endWindingCoefficient: 0,
  },
  pi_drip: {
    id: 'pi_drip',
    label: 'PI 滴浸',
    ratedTempC: 180,
    paperThicknessMm: 0.22,
    paperK: 0.18,
    fillK: 0.36,
    endWindingCoefficient: 0.20,
  },
  epoxy_potted: {
    id: 'epoxy_potted',
    label: '环氧灌封',
    ratedTempC: 180,
    paperThicknessMm: 0.25,
    paperK: 0.22,
    fillK: 1.25,
    endWindingCoefficient: 0.72,
  },
  silicone_potted: {
    id: 'silicone_potted',
    label: '硅凝胶灌封',
    ratedTempC: 180,
    paperThicknessMm: 0.25,
    paperK: 0.25,
    fillK: 2.00,
    endWindingCoefficient: 0.85,
  },
};

export const STEELS: Record<SteelId, SteelDefinition> = {
  '35ww270': {
    id: '35ww270',
    label: '35WW270 无取向硅钢',
    thermalConductivityWmK: 28,
    ironLossRatio: 1,
  },
  '50ww470': {
    id: '50ww470',
    label: '50WW470 无取向硅钢',
    thermalConductivityWmK: 30,
    ironLossRatio: 1.32,
  },
  '20jneh1200': {
    id: '20jneh1200',
    label: '20JNEH1200 无取向硅钢',
    thermalConductivityWmK: 22,
    ironLossRatio: 0.62,
  },
};

export const MAGNETS: Record<MagnetId, MagnetDefinition> = {
  n42sh: {
    id: 'n42sh',
    label: 'N42SH 钕铁硼',
    ratedTempC: 150,
    alphaBrPerK: -0.0011,
    alphaHcjPerK: -0.0055,
    eddyLossRatio: 1,
  },
  n45uh: {
    id: 'n45uh',
    label: 'N45UH 钕铁硼',
    ratedTempC: 180,
    alphaBrPerK: -0.0011,
    alphaHcjPerK: -0.0048,
    eddyLossRatio: 1,
  },
  n38eh: {
    id: 'n38eh',
    label: 'N38EH 钕铁硼',
    ratedTempC: 200,
    alphaBrPerK: -0.00105,
    alphaHcjPerK: -0.0042,
    eddyLossRatio: 1,
  },
  n48m: {
    id: 'n48m',
    label: 'N48M 钕铁硼',
    ratedTempC: 100,
    alphaBrPerK: -0.0012,
    alphaHcjPerK: -0.0062,
    eddyLossRatio: 1,
  },
  ferrite_y30: {
    id: 'ferrite_y30',
    label: 'Y30 铁氧体',
    ratedTempC: 200,
    alphaBrPerK: -0.0019,
    alphaHcjPerK: 0.0032,
    eddyLossRatio: 0.02,
  },
};

export const HOUSINGS: Record<HousingId, HousingDefinition> = {
  al_6061: {
    id: 'al_6061',
    label: '6061 铝合金',
    thermalConductivityWmK: 167,
  },
  adc12: {
    id: 'adc12',
    label: 'ADC12 压铸铝合金',
    thermalConductivityWmK: 96,
  },
  ht250: {
    id: 'ht250',
    label: 'HT250 灰铸铁',
    thermalConductivityWmK: 48,
  },
};

export interface MaterialSelection {
  conductorId: ConductorId;
  wireType: WireType;
  insulationId: InsulationId;
  steelId: SteelId;
  magnetId: MagnetId;
  housingId: HousingId;
  slotFillFactor: number;
  interferenceGapMm: number;
}

export const DEFAULT_MATERIALS: MaterialSelection = {
  conductorId: 'cu_t2',
  wireType: 'round_wire',
  insulationId: 'nomex_varnish',
  steelId: '35ww270',
  magnetId: 'n42sh',
  housingId: 'al_6061',
  slotFillFactor: 0.45,
  interferenceGapMm: 0.035,
};

function hasId<Id extends string>(
  definitions: Readonly<Record<Id, MaterialDefinition>>,
  id: unknown,
): id is Id {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(definitions, id);
}

export function validateMaterials(selection: MaterialSelection): Record<string, string> {
  const errors: Record<string, string> = {};

  if (!hasId(CONDUCTORS, selection.conductorId)) errors.conductorId = '请选择有效的导体材料';
  if (!hasId(WIRE_DEFINITIONS, selection.wireType)) errors.wireType = '请选择有效的绕组线型';
  if (!hasId(INSULATIONS, selection.insulationId)) errors.insulationId = '请选择有效的绝缘材料';
  if (!hasId(STEELS, selection.steelId)) errors.steelId = '请选择有效的电工钢';
  if (!hasId(MAGNETS, selection.magnetId)) errors.magnetId = '请选择有效的永磁材料';
  if (!hasId(HOUSINGS, selection.housingId)) errors.housingId = '请选择有效的机壳材料';

  if (!Number.isFinite(selection.slotFillFactor)
    || selection.slotFillFactor < 0.30
    || selection.slotFillFactor > 0.75) {
    errors.slotFillFactor = '槽满率必须在 0.30–0.75 之间';
  }
  if (!Number.isFinite(selection.interferenceGapMm)
    || selection.interferenceGapMm < 0.005
    || selection.interferenceGapMm > 0.12) {
    errors.interferenceGapMm = '过盈间隙必须在 0.005–0.12 mm 之间';
  }

  return errors;
}

/** Hairpin AC loss multiplier at 20 °C; round-wire callers should ignore it. */
export function hairpinAcLossRatioAt20C(poles: number, speedRpm: number): number {
  const electricalFrequencyHz = poles * speedRpm / 120;
  return 0.24 * (electricalFrequencyHz / 200) ** 2;
}

/** Series combination with 55% paper and 45% fill resistances. */
export function effectiveInsulationK(selection: MaterialSelection): number {
  const { paperThicknessMm: thicknessMm, paperK, fillK } = INSULATIONS[selection.insulationId];
  const resistancePerArea = 0.55 * thicknessMm / paperK + 0.45 * thicknessMm / fillK;
  return thicknessMm / resistancePerArea;
}
