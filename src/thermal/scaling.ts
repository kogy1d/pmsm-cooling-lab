import { ThermalInputError } from "./errors";
import { CONDUCTORS, DEFAULT_MATERIALS, MAGNETS, STEELS, type MaterialSelection } from "./materials";
import { DEFAULT_ELECTRICAL, DEFAULT_GEOMETRY, deriveGeometry, type DerivedGeometry, type ElectricalConfig, type MotorGeometry, type SolidNodeId } from "../viewer/geometry";
export interface GeometryScaleResult {
  volumeRatios: Record<SolidNodeId, number>;
  areaFactors: { slotPerimeter: number; toothConduction: number; yokeLog: number; magnetContact: number; housingExternal: number; jacketContact: number; gapArea: number; };
  airGap: { taModified: number; nusselt: number; resistanceFactor: number };
  lossScaling: { currentRatio: number; copperRatio20C: number; ironRatio: number; magnetEddyRatio: number; magnetVolumeRatio: number; };
}
interface GeometryMeasures { volumes: Record<SolidNodeId, number>; areas: GeometryScaleResult["areaFactors"]; }
export const BASE_AIR_GAP_NUSSELT = 2.0;
const TAU = 2 * Math.PI; const INV_AIR_NU_SQ = 1 / 2.15e-5 ** 2; const REFERENCE_STEEL_K_W_MK = 28; const MAGNET_CONTACT_FRACTION = 0.74; const MAGNET_THICKNESS_MM = 3;
function reqObj(v: unknown, name: string): void { if (typeof v !== "object" || v === null) throw new ThermalInputError(`${name}必须是对象。`); }
function validateGeometryForScaling(g: MotorGeometry): DerivedGeometry {
  reqObj(g, "geometry");
  for (const f of ["statorOuterDiameterMm", "statorInnerDiameterMm", "slotDepthMm", "coreLengthMm", "airGapMm", "jacketThicknessMm", "shaftDiameterMm", "housingThicknessMm"] as const) {
    if (!Number.isFinite(g[f]) || g[f] <= 0) throw new ThermalInputError(`${f}必须是正有限数。`);
  }
  if (!Number.isInteger(g.poles) || g.poles < 2 || g.poles % 2 !== 0) throw new ThermalInputError("poles必须是大于等于 2 的偶数。");
  if (!Number.isInteger(g.slots) || g.slots < 6) throw new ThermalInputError("slots必须是不小于 6 的整数。");
  if (g.slots % g.poles !== 0 || g.slots / g.poles < 2) throw new ThermalInputError("slots必须是poles的整数倍，且每极至少 2 槽。");
  if (g.statorOuterDiameterMm <= g.statorInnerDiameterMm) throw new ThermalInputError("定子外径必须大于内径。");
  if (g.slotDepthMm >= (g.statorOuterDiameterMm - g.statorInnerDiameterMm) * 0.5) throw new ThermalInputError("槽深必须小于定子径向厚度。"); const d = deriveGeometry(g);
  if (d.rotorOuterRadiusMm <= d.shaftRadiusMm + 2) throw new ThermalInputError("气隙过大，转子无法容纳转轴。");
  if (g.coreLengthMm < 30 || g.coreLengthMm > 400) throw new ThermalInputError("铁芯长度需在 30–400 mm 范围内。");
  if (g.jacketThicknessMm < 4 || g.jacketThicknessMm > 30) throw new ThermalInputError("水套厚度需在 4–30 mm 范围内。"); return d;
}
function measureGeometry(g: MotorGeometry, m: MaterialSelection, d = deriveGeometry(g)): GeometryMeasures {
  const len = g.coreLengthMm; const slotW = 2 * d.toothRootRadiusMm * Math.sin(d.slotHalfAngleRad); const halfPitchSin = Math.sin(d.slotPitchRad * 0.5);
  const rootW = 2 * d.statorInnerRadiusMm * halfPitchSin - slotW; const tipW = 2 * d.toothRootRadiusMm * halfPitchSin - slotW;
  const toothArea = (rootW + tipW) * 0.5 * g.slotDepthMm; const magContact = d.rotorOuterRadiusMm * (TAU / g.poles) * MAGNET_CONTACT_FRACTION * len;
  const volumes: Record<SolidNodeId, number> = {
    winding: g.slots * g.slotDepthMm * slotW * len * m.slotFillFactor,
    statorTeeth: toothArea * g.slots * len,
    statorYoke: Math.PI * (d.statorOuterRadiusMm ** 2 - d.yokeInnerRadiusMm ** 2) * len,
    rotorIron: Math.PI * (d.rotorOuterRadiusMm ** 2 - d.shaftRadiusMm ** 2) * len,
    magnet: g.poles * magContact * MAGNET_THICKNESS_MM,
    housing: Math.PI * (d.housingOuterRadiusMm ** 2 - d.jacketOuterRadiusMm ** 2) * len,
    jacketWall: Math.PI * (d.jacketOuterRadiusMm ** 2 - d.statorOuterRadiusMm ** 2) * len,
  };
  const areas: GeometryMeasures["areas"] = {
    slotPerimeter: 2 * (g.slotDepthMm + slotW) * len,
    toothConduction: toothArea * len * (STEELS[m.steelId].thermalConductivityWmK / REFERENCE_STEEL_K_W_MK),
    yokeLog: Math.log(d.statorOuterRadiusMm / d.toothRootRadiusMm) / len,
    magnetContact: magContact,
    housingExternal: TAU * d.housingOuterRadiusMm * len,
    jacketContact: TAU * d.statorOuterRadiusMm * len,
    gapArea: TAU * d.rotorOuterRadiusMm * len,
  };
  if (
    !(volumes.winding > 0 && volumes.statorTeeth > 0 && volumes.statorYoke > 0 && volumes.rotorIron > 0 &&
      volumes.magnet > 0 && volumes.housing > 0 && volumes.jacketWall > 0 &&
      areas.slotPerimeter > 0 && areas.toothConduction > 0 && areas.yokeLog > 0)
  ) { throw new ThermalInputError("几何参数无法形成有效的体积或面积。"); }
  return { volumes, areas };
}
const REFERENCE_MEASURES = measureGeometry(DEFAULT_GEOMETRY, DEFAULT_MATERIALS);
const REF_STATOR_IRON_VOL = REFERENCE_MEASURES.volumes.statorTeeth + REFERENCE_MEASURES.volumes.statorYoke;
export function airGapNusselt(geometry: MotorGeometry, speedRpm: number): { taModified: number; nusselt: number } {
  const d = validateGeometryForScaling(geometry); if (!Number.isFinite(speedRpm) || speedRpm < 0) throw new ThermalInputError("转速必须是非负有限数。");
  const omega = (speedRpm * TAU) / 60; const airGapM = geometry.airGapMm * 0.001;
  const taModified = omega * omega * (d.rotorOuterRadiusMm * 0.001) * airGapM * airGapM * airGapM * INV_AIR_NU_SQ;
  if (!Number.isFinite(taModified)) throw new ThermalInputError("转速过大，无法计算气隙泰勒数。");
  const nusselt = taModified <= 1700 ? BASE_AIR_GAP_NUSSELT : taModified <= 1e4 ? 0.128 * taModified ** 0.367 : 0.409 * taModified ** 0.241; return { taModified, nusselt };
}
export function computeGeometryElectricalScaling(input: { geometry: MotorGeometry; electrical: ElectricalConfig; materials: MaterialSelection; }): GeometryScaleResult {
  reqObj(input, "input"); const { geometry, electrical, materials } = input; const d = validateGeometryForScaling(geometry); reqObj(electrical, "electrical");
  for (const f of ["ratedPowerKw", "speedRpm", "acVoltageV", "dcBusVoltageV", "phaseCurrentA", "phaseResistanceOhm"] as const) {
    if (!Number.isFinite(electrical[f]) || electrical[f] <= 0) throw new ThermalInputError(`${f}必须是正有限数。`);
  }
  if (electrical.phaseCurrentA > 200) throw new ThermalInputError("每相电流需在 0–200 A 范围内。");
  if (electrical.acVoltageV > 1200) throw new ThermalInputError("交流相电压需在 0–1200 V 范围内。");
  if (electrical.dcBusVoltageV > 1200) throw new ThermalInputError("母线电压需在 0–1200 V 范围内。"); reqObj(materials, "materials");
  if (!Object.prototype.hasOwnProperty.call(CONDUCTORS, materials.conductorId)) throw new ThermalInputError("请选择有效的导体材料。");
  if (!Object.prototype.hasOwnProperty.call(STEELS, materials.steelId)) throw new ThermalInputError("请选择有效的电工钢。");
  if (!Object.prototype.hasOwnProperty.call(MAGNETS, materials.magnetId)) throw new ThermalInputError("请选择有效的永磁材料。");
  if (!Number.isFinite(materials.slotFillFactor) || materials.slotFillFactor < 0.3 || materials.slotFillFactor > 0.75) { throw new ThermalInputError("槽满率必须在 0.30–0.75 之间。"); }
  const cur = measureGeometry(geometry, materials, d); const refV = REFERENCE_MEASURES.volumes; const refA = REFERENCE_MEASURES.areas;
  const volumeRatios: Record<SolidNodeId, number> = {
    winding: cur.volumes.winding / refV.winding,
    statorTeeth: cur.volumes.statorTeeth / refV.statorTeeth,
    statorYoke: cur.volumes.statorYoke / refV.statorYoke,
    rotorIron: cur.volumes.rotorIron / refV.rotorIron,
    magnet: cur.volumes.magnet / refV.magnet,
    housing: cur.volumes.housing / refV.housing,
    jacketWall: cur.volumes.jacketWall / refV.jacketWall,
  };
  const areaFactors: GeometryScaleResult["areaFactors"] = {
    slotPerimeter: cur.areas.slotPerimeter / refA.slotPerimeter,
    toothConduction: cur.areas.toothConduction / refA.toothConduction,
    yokeLog: cur.areas.yokeLog / refA.yokeLog,
    magnetContact: cur.areas.magnetContact / refA.magnetContact,
    housingExternal: cur.areas.housingExternal / refA.housingExternal,
    jacketContact: cur.areas.jacketContact / refA.jacketContact,
    gapArea: cur.areas.gapArea / refA.gapArea,
  }; const omega = (electrical.speedRpm * TAU) / 60; const airGapM = geometry.airGapMm * 0.001;
  const taModified = omega * omega * (d.rotorOuterRadiusMm * 0.001) * airGapM * airGapM * airGapM * INV_AIR_NU_SQ;
  if (!Number.isFinite(taModified)) throw new ThermalInputError("转速过大，无法计算气隙泰勒数。");
  const nusselt = taModified <= 1700 ? BASE_AIR_GAP_NUSSELT : taModified <= 1e4 ? 0.128 * taModified ** 0.367 : 0.409 * taModified ** 0.241;
  const currentRatio =
    electrical.phaseCurrentA !== DEFAULT_ELECTRICAL.phaseCurrentA
      ? electrical.phaseCurrentA / DEFAULT_ELECTRICAL.phaseCurrentA
      : electrical.ratedPowerKw !== DEFAULT_ELECTRICAL.ratedPowerKw ? electrical.ratedPowerKw / DEFAULT_ELECTRICAL.ratedPowerKw : 1;
  const cond = CONDUCTORS[materials.conductorId], defCond = CONDUCTORS[DEFAULT_MATERIALS.conductorId];
  const steel = STEELS[materials.steelId], defSteel = STEELS[DEFAULT_MATERIALS.steelId]; const mag = MAGNETS[materials.magnetId], defMag = MAGNETS[DEFAULT_MATERIALS.magnetId];
  const speedRatio = electrical.speedRpm / DEFAULT_ELECTRICAL.speedRpm; const vRatio = electrical.acVoltageV / DEFAULT_ELECTRICAL.acVoltageV;
  const dcRatio = electrical.dcBusVoltageV / DEFAULT_ELECTRICAL.dcBusVoltageV;
  const statorIronVolRatio = (cur.volumes.statorTeeth + cur.volumes.statorYoke) / REF_STATOR_IRON_VOL;
  return {
    volumeRatios,
    areaFactors,
    airGap: { taModified, nusselt, resistanceFactor: (geometry.airGapMm / DEFAULT_GEOMETRY.airGapMm) * (refA.gapArea / cur.areas.gapArea) * (BASE_AIR_GAP_NUSSELT / nusselt) },
    lossScaling: {
      currentRatio,
      copperRatio20C:
        currentRatio * currentRatio * (electrical.phaseResistanceOhm / DEFAULT_ELECTRICAL.phaseResistanceOhm) * (cond.resistivityRatio / defCond.resistivityRatio),
      ironRatio: statorIronVolRatio * speedRatio ** 1.3 * vRatio * dcRatio ** 0.35 * (steel.ironLossRatio / defSteel.ironLossRatio),
      magnetEddyRatio: volumeRatios.magnet * speedRatio ** 1.5 * Math.sqrt(currentRatio) * (mag.eddyLossRatio / defMag.eddyLossRatio),
      magnetVolumeRatio: volumeRatios.magnet,
    },
  };
}
