export interface MotorGeometry {
  statorOuterDiameterMm: number;
  statorInnerDiameterMm: number;
  slotDepthMm: number;
  coreLengthMm: number;
  poles: number;
  slots: number;
  airGapMm: number;
  jacketThicknessMm: number;
  shaftDiameterMm: number;
  housingThicknessMm: number;
}

export interface ElectricalConfig {
  ratedPowerKw: number;
  speedRpm: number;
  acVoltageV: number;
  dcBusVoltageV: number;
  phaseCurrentA: number;
  phaseResistanceOhm: number;
}

export interface BoundaryConditions {
  inletC: number;
  ambientC: number;
}

export const DEFAULT_GEOMETRY: MotorGeometry = {
  statorOuterDiameterMm: 180,
  statorInnerDiameterMm: 110,
  slotDepthMm: 16,
  coreLengthMm: 130,
  poles: 8,
  slots: 48,
  airGapMm: 0.8,
  jacketThicknessMm: 10,
  shaftDiameterMm: 35,
  housingThicknessMm: 5,
};

export const DEFAULT_ELECTRICAL: ElectricalConfig = {
  ratedPowerKw: 15,
  speedRpm: 3000,
  acVoltageV: 350,
  dcBusVoltageV: 350,
  phaseCurrentA: 40,
  phaseResistanceOhm: 0.125,
};

export const DEFAULT_BOUNDARIES: BoundaryConditions = {
  inletC: 35,
  ambientC: 25,
};

export type SolidNodeId =
  | 'winding'
  | 'statorTeeth'
  | 'statorYoke'
  | 'rotorIron'
  | 'magnet'
  | 'housing'
  | 'jacketWall';

export type MotorPartId = SolidNodeId | 'coolant' | 'shaft';

export const PART_LABELS: Record<MotorPartId, string> = {
  winding: '绕组',
  statorTeeth: '定子齿',
  statorYoke: '定子轭',
  rotorIron: '转子铁芯',
  magnet: '永磁体',
  housing: '机壳',
  jacketWall: '水套壁',
  coolant: '冷却液',
  shaft: '轴',
};

export const SOLID_PART_IDS: SolidNodeId[] = [
  'winding',
  'statorTeeth',
  'statorYoke',
  'rotorIron',
  'magnet',
  'housing',
  'jacketWall',
];

export const PREVIEW_COLORS: Record<MotorPartId, number> = {
  winding: 0xb88a62,
  statorTeeth: 0x8d9ca8,
  statorYoke: 0x71818e,
  rotorIron: 0x657784,
  magnet: 0x526f82,
  housing: 0x91a0aa,
  jacketWall: 0x9caab2,
  coolant: 0xa5b7bd,
  shaft: 0x687985,
};

export interface DerivedGeometry {
  statorOuterRadiusMm: number;
  statorInnerRadiusMm: number;
  toothRootRadiusMm: number;
  yokeInnerRadiusMm: number;
  rotorOuterRadiusMm: number;
  shaftRadiusMm: number;
  jacketOuterRadiusMm: number;
  housingOuterRadiusMm: number;
  channelCenterRadiusMm: number;
  channelRadiusMm: number;
  slotPitchRad: number;
  slotHalfAngleRad: number;
  channelTurns: number;
}

export function deriveGeometry(geometry: MotorGeometry): DerivedGeometry {
  const statorOuterRadiusMm = geometry.statorOuterDiameterMm / 2;
  const statorInnerRadiusMm = geometry.statorInnerDiameterMm / 2;
  const radialThickness = statorOuterRadiusMm - statorInnerRadiusMm;
  const availableYoke = radialThickness - geometry.slotDepthMm;
  const yokeThickness = Math.max(2, Math.min(10, availableYoke * 0.45));
  const channelRadiusMm = Math.max(1.1, geometry.jacketThicknessMm * 0.17);

  return {
    statorOuterRadiusMm,
    statorInnerRadiusMm,
    toothRootRadiusMm: statorInnerRadiusMm + geometry.slotDepthMm,
    yokeInnerRadiusMm: statorOuterRadiusMm - yokeThickness,
    rotorOuterRadiusMm: statorInnerRadiusMm - geometry.airGapMm,
    shaftRadiusMm: geometry.shaftDiameterMm / 2,
    jacketOuterRadiusMm: statorOuterRadiusMm + geometry.jacketThicknessMm,
    housingOuterRadiusMm:
      statorOuterRadiusMm + geometry.jacketThicknessMm + geometry.housingThicknessMm,
    channelCenterRadiusMm: statorOuterRadiusMm + geometry.jacketThicknessMm * 0.53,
    channelRadiusMm,
    slotPitchRad: (Math.PI * 2) / geometry.slots,
    slotHalfAngleRad: ((Math.PI * 2) / geometry.slots) * 0.24,
    channelTurns: 2.5,
  };
}

export function validateGeometry(geometry: MotorGeometry): Record<string, string> {
  const errors: Record<string, string> = {};
  const d = deriveGeometry(geometry);
  const positiveFields: Array<[keyof MotorGeometry, string]> = [
    ['statorOuterDiameterMm', '定子外径'],
    ['statorInnerDiameterMm', '定子内径'],
    ['slotDepthMm', '槽深'],
    ['coreLengthMm', '铁芯长度'],
    ['airGapMm', '气隙'],
    ['jacketThicknessMm', '水套厚度'],
    ['shaftDiameterMm', '轴径'],
    ['housingThicknessMm', '外壳厚度'],
  ];

  for (const [field, label] of positiveFields) {
    if (!Number.isFinite(geometry[field]) || geometry[field] <= 0) {
      errors[field] = `${label}必须是正数`;
    }
  }
  if (!Number.isInteger(geometry.poles) || geometry.poles < 2 || geometry.poles % 2 !== 0) {
    errors.poles = '极数必须是大于等于 2 的偶数';
  }
  if (!Number.isInteger(geometry.slots) || geometry.slots < 6) {
    errors.slots = '槽数必须是不小于 6 的整数';
  } else if (
    Number.isInteger(geometry.poles) &&
    geometry.poles > 0 &&
    (geometry.slots % geometry.poles !== 0 || geometry.slots / geometry.poles < 2)
  ) {
    errors.slots = '槽数需为极数的整数倍，且每极至少 2 槽';
  }
  if (
    Number.isFinite(geometry.statorOuterDiameterMm) &&
    Number.isFinite(geometry.statorInnerDiameterMm) &&
    geometry.statorOuterDiameterMm <= geometry.statorInnerDiameterMm
  ) {
    errors.statorOuterDiameterMm = '定子外径必须大于内径';
  }
  if (
    Number.isFinite(geometry.slotDepthMm) &&
    geometry.slotDepthMm >= (geometry.statorOuterDiameterMm - geometry.statorInnerDiameterMm) / 2
  ) {
    errors.slotDepthMm = '槽深必须小于定子径向厚度';
  }
  if (
    Number.isFinite(geometry.airGapMm) &&
    Number.isFinite(geometry.shaftDiameterMm) &&
    d.rotorOuterRadiusMm <= d.shaftRadiusMm + 2
  ) {
    errors.airGapMm = '气隙过大，转子无法容纳转轴';
  }
  if (geometry.coreLengthMm < 30 || geometry.coreLengthMm > 400) {
    errors.coreLengthMm = '铁芯长度需在 30–400 mm 的教学预览范围内';
  }
  if (geometry.jacketThicknessMm < 4 || geometry.jacketThicknessMm > 30) {
    errors.jacketThicknessMm = '水套厚度需在 4–30 mm 的教学预览范围内';
  }

  return errors;
}

export function validateElectrical(electrical: ElectricalConfig): Record<string, string> {
  const errors: Record<string, string> = {};
  const fields: Array<[keyof ElectricalConfig, string]> = [
    ['ratedPowerKw', '额定轴端功率'],
    ['speedRpm', '转速'],
    ['acVoltageV', '交流相电压'],
    ['dcBusVoltageV', '直流母线电压'],
    ['phaseCurrentA', '每相电流'],
    ['phaseResistanceOhm', '每相电阻'],
  ];
  for (const [field, label] of fields) {
    if (!Number.isFinite(electrical[field]) || electrical[field] <= 0) {
      errors[field] = `${label}必须是正数`;
    }
  }
  if (electrical.phaseCurrentA > 200) errors.phaseCurrentA = '每相电流需在 0–200 A 的输入范围内';
  if (electrical.acVoltageV > 1200) errors.acVoltageV = '交流相电压需在 0–1200 V 的输入范围内';
  if (electrical.dcBusVoltageV > 1200) errors.dcBusVoltageV = '母线电压需在 0–1200 V 的输入范围内';
  return errors;
}

export function geometryMatchesBaseline(geometry: MotorGeometry): boolean {
  return (Object.keys(DEFAULT_GEOMETRY) as Array<keyof MotorGeometry>).every(
    (key) => Math.abs(geometry[key] - DEFAULT_GEOMETRY[key]) < 1e-9,
  );
}

export function electricalMatchesBaseline(electrical: ElectricalConfig): boolean {
  return (Object.keys(DEFAULT_ELECTRICAL) as Array<keyof ElectricalConfig>).every(
    (key) => Math.abs(electrical[key] - DEFAULT_ELECTRICAL[key]) < 1e-9,
  );
}

export function validateBoundaries(boundaries: BoundaryConditions): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!Number.isFinite(boundaries.inletC) || boundaries.inletC < 5 || boundaries.inletC > 85) {
    errors.inletC = '入口水温需在 5–85 ℃ 的工程核算范围内';
  }
  if (!Number.isFinite(boundaries.ambientC) || boundaries.ambientC < -20 || boundaries.ambientC > 60) {
    errors.ambientC = '环境温度需在 -20–60 ℃ 的工程核算范围内';
  }
  return errors;
}

export function validateFlow(flowLMin: number): string | undefined {
  if (!Number.isFinite(flowLMin)) return '流量必须是有限数值';
  if (flowLMin < 1 || flowLMin > 25) return '流量需在 1.0–25.0 L/min 的工程核算范围内';
  return undefined;
}

export function helixPoint(t: number, geometry: MotorGeometry): [number, number, number] {
  const d = deriveGeometry(geometry);
  const clamped = Math.max(0, Math.min(1, t));
  const angle = clamped * d.channelTurns * Math.PI * 2;
  return [
    d.channelCenterRadiusMm * Math.cos(angle),
    d.channelCenterRadiusMm * Math.sin(angle),
    (clamped - 0.5) * geometry.coreLengthMm,
  ];
}

export function helixTangent(t: number, geometry: MotorGeometry = DEFAULT_GEOMETRY): [number, number, number] {
  const d = deriveGeometry(geometry);
  const angle = t * d.channelTurns * Math.PI * 2;
  const tangential = d.channelCenterRadiusMm * d.channelTurns * Math.PI * 2;
  const length = Math.hypot(tangential, geometry.coreLengthMm);
  return [
    (-Math.sin(angle) * tangential) / length,
    (Math.cos(angle) * tangential) / length,
    geometry.coreLengthMm / length,
  ];
}

export function crossSectionChannelPoint(geometry: MotorGeometry): [number, number] {
  const d = deriveGeometry(geometry);
  const angle = d.channelTurns * Math.PI;
  return [d.channelCenterRadiusMm * Math.cos(angle), d.channelCenterRadiusMm * Math.sin(angle)];
}
