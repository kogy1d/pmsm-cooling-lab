import { ThermalInputError } from './errors';
import {
  CONDUCTORS,
  DEFAULT_MATERIALS,
  MAGNETS,
  STEELS,
  type MaterialSelection,
} from './materials';
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  deriveGeometry,
  type DerivedGeometry,
  type ElectricalConfig,
  type MotorGeometry,
  type SolidNodeId,
} from '../viewer/geometry';

export interface GeometryScaleResult {
  volumeRatios: Record<SolidNodeId, number>;
  areaFactors: {
    slotPerimeter: number;
    toothConduction: number;
    yokeLog: number;
    magnetContact: number;
    housingExternal: number;
    jacketContact: number;
    gapArea: number;
  };
  airGap: {
    taModified: number;
    nusselt: number;
    resistanceFactor: number;
  };
  lossScaling: {
    currentRatio: number;
    copperRatio20C: number;
    ironRatio: number;
    magnetEddyRatio: number;
    magnetVolumeRatio: number;
  };
}

interface GeometryElectricalScalingInput {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  materials: MaterialSelection;
}

interface GeometryMeasures {
  volumes: Record<SolidNodeId, number>;
  areas: GeometryScaleResult['areaFactors'];
}

export const BASE_AIR_GAP_NUSSELT = 2.0;

const TAU = 2 * Math.PI;
const AIR_KINEMATIC_VISCOSITY_M2_S = 2.15e-5;
const REFERENCE_STEEL_K_W_MK = 28;
const MAGNET_CONTACT_FRACTION = 0.74;
/** Radial thickness is fixed; only the contact area changes with geometry. */
const MAGNET_THICKNESS_MM = 3;

function requireObject(value: unknown, name: string): void {
  if (typeof value !== 'object' || value === null) {
    throw new ThermalInputError(`${name}必须是对象。`);
  }
}

function validateGeometryForScaling(geometry: MotorGeometry): void {
  requireObject(geometry, 'geometry');
  const positiveFields: Array<keyof MotorGeometry> = [
    'statorOuterDiameterMm',
    'statorInnerDiameterMm',
    'slotDepthMm',
    'coreLengthMm',
    'airGapMm',
    'jacketThicknessMm',
    'shaftDiameterMm',
    'housingThicknessMm',
  ];
  for (const field of positiveFields) {
    if (!Number.isFinite(geometry[field]) || geometry[field] <= 0) {
      throw new ThermalInputError(`${field}必须是正有限数。`);
    }
  }
  if (!Number.isInteger(geometry.poles) || geometry.poles < 2 || geometry.poles % 2 !== 0) {
    throw new ThermalInputError('poles必须是大于等于 2 的偶数。');
  }
  if (!Number.isInteger(geometry.slots) || geometry.slots < 6) {
    throw new ThermalInputError('slots必须是不小于 6 的整数。');
  }
  if (geometry.slots % geometry.poles !== 0 || geometry.slots / geometry.poles < 2) {
    throw new ThermalInputError('slots必须是poles的整数倍，且每极至少 2 槽。');
  }
  if (geometry.statorOuterDiameterMm <= geometry.statorInnerDiameterMm) {
    throw new ThermalInputError('定子外径必须大于内径。');
  }
  if (geometry.slotDepthMm >= (geometry.statorOuterDiameterMm - geometry.statorInnerDiameterMm) / 2) {
    throw new ThermalInputError('槽深必须小于定子径向厚度。');
  }
  const d = deriveGeometry(geometry);
  if (d.rotorOuterRadiusMm <= d.shaftRadiusMm + 2) {
    throw new ThermalInputError('气隙过大，转子无法容纳转轴。');
  }
  if (geometry.coreLengthMm < 30 || geometry.coreLengthMm > 400) {
    throw new ThermalInputError('铁芯长度需在 30–400 mm 范围内。');
  }
  if (geometry.jacketThicknessMm < 4 || geometry.jacketThicknessMm > 30) {
    throw new ThermalInputError('水套厚度需在 4–30 mm 范围内。');
  }
}

function validateElectricalForScaling(electrical: ElectricalConfig): void {
  requireObject(electrical, 'electrical');
  const fields: Array<keyof ElectricalConfig> = [
    'ratedPowerKw',
    'speedRpm',
    'acVoltageV',
    'dcBusVoltageV',
    'phaseCurrentA',
    'phaseResistanceOhm',
  ];
  for (const field of fields) {
    if (!Number.isFinite(electrical[field]) || electrical[field] <= 0) {
      throw new ThermalInputError(`${field}必须是正有限数。`);
    }
  }
  if (electrical.phaseCurrentA > 200) {
    throw new ThermalInputError('每相电流需在 0–200 A 范围内。');
  }
  if (electrical.acVoltageV > 1200) {
    throw new ThermalInputError('交流相电压需在 0–1200 V 范围内。');
  }
  if (electrical.dcBusVoltageV > 1200) {
    throw new ThermalInputError('母线电压需在 0–1200 V 范围内。');
  }
}

function validateMaterialsForScaling(materials: MaterialSelection): void {
  requireObject(materials, 'materials');
  if (!Object.prototype.hasOwnProperty.call(CONDUCTORS, materials.conductorId)) {
    throw new ThermalInputError('请选择有效的导体材料。');
  }
  if (!Object.prototype.hasOwnProperty.call(STEELS, materials.steelId)) {
    throw new ThermalInputError('请选择有效的电工钢。');
  }
  if (!Object.prototype.hasOwnProperty.call(MAGNETS, materials.magnetId)) {
    throw new ThermalInputError('请选择有效的永磁材料。');
  }
  if (!Number.isFinite(materials.slotFillFactor)
    || materials.slotFillFactor < 0.30
    || materials.slotFillFactor > 0.75) {
    throw new ThermalInputError('槽满率必须在 0.30–0.75 之间。');
  }
}

function chordWidth(radiusMm: number, fullAngleRad: number): number {
  return 2 * radiusMm * Math.sin(fullAngleRad / 2);
}

/** Parallel slot walls give a trapezoidal tooth cross-section. */
function toothCrossSectionMm2(geometry: MotorGeometry, d: DerivedGeometry): number {
  const slotWidthMm = chordWidth(d.toothRootRadiusMm, d.slotHalfAngleRad * 2);
  const rootWidthMm = chordWidth(d.statorInnerRadiusMm, d.slotPitchRad) - slotWidthMm;
  const tipWidthMm = chordWidth(d.toothRootRadiusMm, d.slotPitchRad) - slotWidthMm;
  return (rootWidthMm + tipWidthMm) * 0.5 * geometry.slotDepthMm;
}

function measureGeometry(geometry: MotorGeometry, materials: MaterialSelection): GeometryMeasures {
  const d = deriveGeometry(geometry);
  const lengthMm = geometry.coreLengthMm;
  const slotWidthMm = chordWidth(d.toothRootRadiusMm, d.slotHalfAngleRad * 2);
  const toothAreaMm2 = toothCrossSectionMm2(geometry, d);
  const polePitchRad = TAU / geometry.poles;
  const magnetContactMm2 = d.rotorOuterRadiusMm * polePitchRad
    * MAGNET_CONTACT_FRACTION * lengthMm;

  const volumes: Record<SolidNodeId, number> = {
    winding: geometry.slots * geometry.slotDepthMm * slotWidthMm
      * lengthMm * materials.slotFillFactor,
    statorTeeth: toothAreaMm2 * geometry.slots * lengthMm,
    statorYoke: Math.PI * (
      d.statorOuterRadiusMm ** 2 - d.yokeInnerRadiusMm ** 2
    ) * lengthMm,
    rotorIron: Math.PI * (
      d.rotorOuterRadiusMm ** 2 - d.shaftRadiusMm ** 2
    ) * lengthMm,
    magnet: geometry.poles * magnetContactMm2 * MAGNET_THICKNESS_MM,
    housing: Math.PI * (
      d.housingOuterRadiusMm ** 2 - d.jacketOuterRadiusMm ** 2
    ) * lengthMm,
    jacketWall: Math.PI * (
      d.jacketOuterRadiusMm ** 2 - d.statorOuterRadiusMm ** 2
    ) * lengthMm,
  };

  const areas: GeometryMeasures['areas'] = {
    slotPerimeter: 2 * (geometry.slotDepthMm + slotWidthMm) * lengthMm,
    toothConduction: toothAreaMm2 * lengthMm
      * (STEELS[materials.steelId].thermalConductivityWmK / REFERENCE_STEEL_K_W_MK),
    yokeLog: Math.log(d.statorOuterRadiusMm / d.toothRootRadiusMm) / lengthMm,
    magnetContact: magnetContactMm2,
    housingExternal: TAU * d.housingOuterRadiusMm * lengthMm,
    jacketContact: TAU * d.statorOuterRadiusMm * lengthMm,
    gapArea: TAU * d.rotorOuterRadiusMm * lengthMm,
  };

  for (const value of [...Object.values(volumes), ...Object.values(areas)]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new ThermalInputError('几何参数无法形成有效的体积或面积。');
    }
  }
  return { volumes, areas };
}

export function airGapNusselt(
  geometry: MotorGeometry,
  speedRpm: number,
): { taModified: number; nusselt: number } {
  validateGeometryForScaling(geometry);
  if (!Number.isFinite(speedRpm) || speedRpm < 0) {
    throw new ThermalInputError('转速必须是非负有限数。');
  }
  const d = deriveGeometry(geometry);
  const angularSpeedRadS = speedRpm * TAU / 60;
  const rotorRadiusM = d.rotorOuterRadiusMm / 1000;
  const airGapM = geometry.airGapMm / 1000;
  const taModified = angularSpeedRadS ** 2 * rotorRadiusM * airGapM ** 3
    / AIR_KINEMATIC_VISCOSITY_M2_S ** 2;
  if (!Number.isFinite(taModified)) {
    throw new ThermalInputError('转速过大，无法计算气隙泰勒数。');
  }
  const nusselt = taModified <= 1700
    ? BASE_AIR_GAP_NUSSELT
    : taModified <= 1e4
      ? 0.128 * taModified ** 0.367
      : 0.409 * taModified ** 0.241;
  return { taModified, nusselt };
}

export function computeGeometryElectricalScaling(
  input: GeometryElectricalScalingInput,
): GeometryScaleResult {
  requireObject(input, 'input');
  const { geometry, electrical, materials } = input;
  validateGeometryForScaling(geometry);
  validateElectricalForScaling(electrical);
  validateMaterialsForScaling(materials);

  const current = measureGeometry(geometry, materials);
  const reference = measureGeometry(DEFAULT_GEOMETRY, DEFAULT_MATERIALS);
  const volumeRatios = Object.fromEntries(
    (Object.keys(current.volumes) as SolidNodeId[]).map((id) => [
      id,
      current.volumes[id] / reference.volumes[id],
    ]),
  ) as Record<SolidNodeId, number>;
  const areaFactors = Object.fromEntries(
    (Object.keys(current.areas) as Array<keyof GeometryMeasures['areas']>).map((key) => [
      key,
      current.areas[key] / reference.areas[key],
    ]),
  ) as GeometryScaleResult['areaFactors'];

  const { taModified, nusselt } = airGapNusselt(geometry, electrical.speedRpm);
  const airGap = {
    taModified,
    nusselt,
    resistanceFactor: (geometry.airGapMm / DEFAULT_GEOMETRY.airGapMm)
      * (reference.areas.gapArea / current.areas.gapArea)
      * (BASE_AIR_GAP_NUSSELT / nusselt),
  };

  const currentRatio = electrical.phaseCurrentA !== DEFAULT_ELECTRICAL.phaseCurrentA
    ? electrical.phaseCurrentA / DEFAULT_ELECTRICAL.phaseCurrentA
    : electrical.ratedPowerKw !== DEFAULT_ELECTRICAL.ratedPowerKw
      ? electrical.ratedPowerKw / DEFAULT_ELECTRICAL.ratedPowerKw
      : 1;
  const conductor = CONDUCTORS[materials.conductorId];
  const defaultConductor = CONDUCTORS[DEFAULT_MATERIALS.conductorId];
  const steel = STEELS[materials.steelId];
  const defaultSteel = STEELS[DEFAULT_MATERIALS.steelId];
  const magnet = MAGNETS[materials.magnetId];
  const defaultMagnet = MAGNETS[DEFAULT_MATERIALS.magnetId];
  const speedRatio = electrical.speedRpm / DEFAULT_ELECTRICAL.speedRpm;
  const voltageRatio = electrical.acVoltageV / DEFAULT_ELECTRICAL.acVoltageV;
  const dcBusRatio = electrical.dcBusVoltageV / DEFAULT_ELECTRICAL.dcBusVoltageV;
  const magnetVolumeRatio = volumeRatios.magnet;
  /** The iron-loss source in the main network is the stator iron volume. */
  const statorIronVolumeRatio = (
    current.volumes.statorTeeth + current.volumes.statorYoke
  ) / (
    reference.volumes.statorTeeth + reference.volumes.statorYoke
  );

  const lossScaling: GeometryScaleResult['lossScaling'] = {
    currentRatio,
    copperRatio20C: currentRatio ** 2
      * (electrical.phaseResistanceOhm / DEFAULT_ELECTRICAL.phaseResistanceOhm)
      * (conductor.resistivityRatio / defaultConductor.resistivityRatio),
    ironRatio: statorIronVolumeRatio * speedRatio ** 1.3 * voltageRatio * dcBusRatio ** 0.35
      * (steel.ironLossRatio / defaultSteel.ironLossRatio),
    magnetEddyRatio: magnetVolumeRatio * speedRatio ** 1.5
      * Math.sqrt(currentRatio) * (magnet.eddyLossRatio / defaultMagnet.eddyLossRatio),
    magnetVolumeRatio,
  };

  for (const value of [
    ...Object.values(volumeRatios),
    ...Object.values(areaFactors),
    ...Object.values(airGap),
    ...Object.values(lossScaling),
  ]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new ThermalInputError('输入无法形成有效的几何、电气或材料比例。');
    }
  }
  return { volumeRatios, areaFactors, airGap, lossScaling };
}
