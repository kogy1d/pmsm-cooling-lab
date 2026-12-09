import { ThermalInputError } from './errors';
import { COOLANT_LABELS, type CoolantId } from './coolantProps';
import type { EngineeringConfig, LossMode } from './engineeringModel';
import { validateFemLossMap, type FemLossPoint } from './femLossMap';
import { MISSION_PROFILES, validateDutyCycle, type DutyCyclePoint, type MissionProfileId } from './mission';
import { PUMP_CURVES, validateWaterway, type PumpId } from './hydraulics';
import {
  CONDUCTORS,
  HOUSINGS,
  INSULATIONS,
  MAGNETS,
  STEELS,
  WIRE_DEFINITIONS,
  type HousingId,
  type InsulationId,
  type MagnetId,
  type SteelId,
  type WireType,
} from './materials';
import {
  PART_LABELS,
  validateBoundaries,
  validateElectrical,
  validateFlow,
  validateGeometry,
  type BoundaryConditions,
  type ElectricalConfig,
  type MotorGeometry,
  type MotorPartId,
} from '../viewer/geometry';

type LabEngineeringConfig = EngineeringConfig & {
  slotResistanceScale: number;
  contactResistanceScale: number;
};

export interface LabStateV2 {
  version: 2;
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  engineeringA: LabEngineeringConfig;
  engineeringB: LabEngineeringConfig;
  boundaries: BoundaryConditions;
  flowA: number;
  flowB: number;
  experimentMode: 'single' | 'ab';
  resultMode: 'steady' | 'transient';
  frameIndex: number;
  selectedPart: MotorPartId;
  colorMaxC: 125 | 180;
  missionProfileId: string;
}

type JsonObject = Record<string, unknown>;

const STATE_KEYS = [
  'version', 'geometry', 'electrical', 'engineeringA', 'engineeringB', 'boundaries',
  'flowA', 'flowB', 'experimentMode', 'resultMode', 'frameIndex', 'selectedPart',
  'colorMaxC', 'missionProfileId',
] as const;
const GEOMETRY_KEYS = [
  'statorOuterDiameterMm', 'statorInnerDiameterMm', 'slotDepthMm', 'coreLengthMm',
  'poles', 'slots', 'airGapMm', 'jacketThicknessMm', 'shaftDiameterMm', 'housingThicknessMm',
] as const;
const ELECTRICAL_KEYS = [
  'ratedPowerKw', 'speedRpm', 'acVoltageV', 'dcBusVoltageV', 'phaseCurrentA', 'phaseResistanceOhm',
] as const;
const ENGINEERING_KEYS = [
  'materials', 'waterway', 'coolantId', 'pumpId', 'lossMode', 'manualLossesW',
  'resistanceTemperatureFeedback', 'constantTorqueDemagnetizationCompensation',
  'absolutePressureBar', 'slotResistanceScale', 'contactResistanceScale',
  'missionProfileId', 'lossModel',
] as const;
const OPTIONAL_ENGINEERING_KEYS = [
  'rotorTopology',
  'coolingArchitecture',
  'rotorShaftOilCooling',
  'femLossMap',
  'customDutyCycle',
] as const;
const MATERIAL_KEYS = [
  'conductorId', 'wireType', 'insulationId', 'steelId', 'magnetId', 'housingId',
  'slotFillFactor', 'interferenceGapMm',
] as const;
const WATERWAY_KEYS = ['topology', 'turns', 'widthRatio', 'parallelPaths'] as const;
const MANUAL_LOSS_KEYS = ['winding', 'statorTeeth', 'statorYoke', 'rotorIron', 'magnet'] as const;
const PART_IDS = [
  'winding', 'statorTeeth', 'statorYoke', 'rotorIron', 'magnet', 'housing', 'jacketWall', 'coolant', 'shaft',
] as const satisfies readonly MotorPartId[];

function exactObject(
  value: unknown,
  keys: readonly string[],
  path: string,
  optionalKeys: readonly string[] = [],
): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${path}必须是对象。`);
  }
  const object = value as JsonObject;
  const actualKeys = Object.keys(object);
  const allowedKeys = [...keys, ...optionalKeys];
  const missing = keys.filter((key) => !Object.prototype.hasOwnProperty.call(object, key));
  const unexpected = actualKeys.filter((key) => !allowedKeys.includes(key));
  if (missing.length > 0 || unexpected.length > 0) {
    const details = [
      missing.length > 0 ? `缺少 ${missing.join(', ')}` : '',
      unexpected.length > 0 ? `未知字段 ${unexpected.join(', ')}` : '',
    ].filter(Boolean).join('；');
    throw new ThermalInputError(`${path}结构不合法：${details}。`);
  }
  return object;
}

function finiteNumber(value: unknown, path: string, min?: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ThermalInputError(`${path}必须是有限数值。`);
  }
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    const range = min !== undefined && max !== undefined
      ? `${min}–${max}`
      : min !== undefined ? `不小于 ${min}` : `不大于 ${max}`;
    throw new ThermalInputError(`${path}必须在${range}范围内。`);
  }
  return value;
}

function integer(value: unknown, path: string, min: number, max: number): number {
  const number = finiteNumber(value, path, min, max);
  if (!Number.isInteger(number)) throw new ThermalInputError(`${path}必须是整数。`);
  return number;
}

function oneOf<T extends string | number>(value: unknown, allowed: readonly T[], path: string): T {
  if (!allowed.includes(value as T)) {
    throw new ThermalInputError(`${path}必须是 ${allowed.join(' | ')} 之一。`);
  }
  return value as T;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${path}必须是布尔值。`);
  return value;
}

function nonEmptyString(value: unknown, path: string, maxLength: number): string {
  if (typeof value !== 'string') throw new TypeError(`${path}必须是字符串。`);
  if (value.trim().length === 0 || value.length > maxLength) {
    throw new ThermalInputError(`${path}必须是非空字符串，且长度不超过 ${maxLength}。`);
  }
  return value;
}

function firstError(errors: Record<string, string>, path: string): void {
  const message = Object.values(errors)[0];
  if (message) throw new ThermalInputError(`${path}不合法：${message}`);
}

function normalizeGeometry(value: unknown): MotorGeometry {
  const object = exactObject(value, GEOMETRY_KEYS, 'geometry');
  const geometry: MotorGeometry = {
    statorOuterDiameterMm: finiteNumber(object.statorOuterDiameterMm, 'geometry.statorOuterDiameterMm', 0),
    statorInnerDiameterMm: finiteNumber(object.statorInnerDiameterMm, 'geometry.statorInnerDiameterMm', 0),
    slotDepthMm: finiteNumber(object.slotDepthMm, 'geometry.slotDepthMm', 0),
    coreLengthMm: finiteNumber(object.coreLengthMm, 'geometry.coreLengthMm', 30, 400),
    poles: integer(object.poles, 'geometry.poles', 2, Number.MAX_SAFE_INTEGER),
    slots: integer(object.slots, 'geometry.slots', 6, Number.MAX_SAFE_INTEGER),
    airGapMm: finiteNumber(object.airGapMm, 'geometry.airGapMm', 0),
    jacketThicknessMm: finiteNumber(object.jacketThicknessMm, 'geometry.jacketThicknessMm', 4, 30),
    shaftDiameterMm: finiteNumber(object.shaftDiameterMm, 'geometry.shaftDiameterMm', 0),
    housingThicknessMm: finiteNumber(object.housingThicknessMm, 'geometry.housingThicknessMm', 0),
  };
  firstError(validateGeometry(geometry), 'geometry');
  return geometry;
}

function normalizeElectrical(value: unknown): ElectricalConfig {
  const object = exactObject(value, ELECTRICAL_KEYS, 'electrical');
  const electrical: ElectricalConfig = {
    ratedPowerKw: finiteNumber(object.ratedPowerKw, 'electrical.ratedPowerKw', 0),
    speedRpm: finiteNumber(object.speedRpm, 'electrical.speedRpm', 0),
    acVoltageV: finiteNumber(object.acVoltageV, 'electrical.acVoltageV', 0, 1200),
    dcBusVoltageV: finiteNumber(object.dcBusVoltageV, 'electrical.dcBusVoltageV', 0, 1200),
    phaseCurrentA: finiteNumber(object.phaseCurrentA, 'electrical.phaseCurrentA', 0, 200),
    phaseResistanceOhm: finiteNumber(object.phaseResistanceOhm, 'electrical.phaseResistanceOhm', 0),
  };
  firstError(validateElectrical(electrical), 'electrical');
  return electrical;
}

function normalizeEngineering(value: unknown, path: string): LabEngineeringConfig {
  const object = exactObject(value, ENGINEERING_KEYS, path, OPTIONAL_ENGINEERING_KEYS);
  const materialsObject = exactObject(object.materials, MATERIAL_KEYS, `${path}.materials`);
  const waterwayObject = exactObject(object.waterway, WATERWAY_KEYS, `${path}.waterway`);
  const lossesObject = exactObject(object.manualLossesW, MANUAL_LOSS_KEYS, `${path}.manualLossesW`);
  const conductorId = oneOf(materialsObject.conductorId, Object.keys(CONDUCTORS), `${path}.materials.conductorId`) as keyof typeof CONDUCTORS;
  const wireType = oneOf(materialsObject.wireType, Object.keys(WIRE_DEFINITIONS), `${path}.materials.wireType`) as keyof typeof WIRE_DEFINITIONS;
  const insulationId = oneOf(materialsObject.insulationId, Object.keys(INSULATIONS), `${path}.materials.insulationId`) as keyof typeof INSULATIONS;
  const steelId = oneOf(materialsObject.steelId, Object.keys(STEELS), `${path}.materials.steelId`) as keyof typeof STEELS;
  const magnetId = oneOf(materialsObject.magnetId, Object.keys(MAGNETS), `${path}.materials.magnetId`) as keyof typeof MAGNETS;
  const housingId = oneOf(materialsObject.housingId, Object.keys(HOUSINGS), `${path}.materials.housingId`) as keyof typeof HOUSINGS;
  const materials = {
    conductorId: conductorId as keyof typeof CONDUCTORS & import('./materials').ConductorId,
    wireType: wireType as keyof typeof WIRE_DEFINITIONS & WireType,
    insulationId: insulationId as keyof typeof INSULATIONS & InsulationId,
    steelId: steelId as keyof typeof STEELS & SteelId,
    magnetId: magnetId as keyof typeof MAGNETS & MagnetId,
    housingId: housingId as keyof typeof HOUSINGS & HousingId,
    slotFillFactor: finiteNumber(materialsObject.slotFillFactor, `${path}.materials.slotFillFactor`, 0.3, 0.75),
    interferenceGapMm: finiteNumber(materialsObject.interferenceGapMm, `${path}.materials.interferenceGapMm`, 0.005, 0.12),
  };
  const waterway = {
    topology: oneOf(waterwayObject.topology, ['helix', 'axial_serpentine'] as const, `${path}.waterway.topology`),
    turns: integer(waterwayObject.turns, `${path}.waterway.turns`, 4, 12),
    widthRatio: finiteNumber(waterwayObject.widthRatio, `${path}.waterway.widthRatio`, 0.4, 0.85),
    parallelPaths: oneOf(waterwayObject.parallelPaths, [1, 2] as const, `${path}.waterway.parallelPaths`),
  };
  firstError(validateWaterway(waterway), `${path}.waterway`);

  const manualLossesW = {
    winding: finiteNumber(lossesObject.winding, `${path}.manualLossesW.winding`, 0),
    statorTeeth: finiteNumber(lossesObject.statorTeeth, `${path}.manualLossesW.statorTeeth`, 0),
    statorYoke: finiteNumber(lossesObject.statorYoke, `${path}.manualLossesW.statorYoke`, 0),
    rotorIron: finiteNumber(lossesObject.rotorIron, `${path}.manualLossesW.rotorIron`, 0),
    magnet: finiteNumber(lossesObject.magnet, `${path}.manualLossesW.magnet`, 0),
  };
  return {
    materials,
    waterway,
    coolantId: oneOf(object.coolantId, Object.keys(COOLANT_LABELS), `${path}.coolantId`) as CoolantId,
    pumpId: oneOf(object.pumpId, Object.keys(PUMP_CURVES), `${path}.pumpId`) as PumpId,
    lossMode: oneOf(object.lossMode, ['inferred', 'manual', 'fem_map'] as const, `${path}.lossMode`) as LossMode,
    manualLossesW,
    resistanceTemperatureFeedback: boolean(object.resistanceTemperatureFeedback, `${path}.resistanceTemperatureFeedback`),
    constantTorqueDemagnetizationCompensation: boolean(object.constantTorqueDemagnetizationCompensation, `${path}.constantTorqueDemagnetizationCompensation`),
    absolutePressureBar: oneOf(object.absolutePressureBar, [1, 1.5, 2.2] as const, `${path}.absolutePressureBar`),
    slotResistanceScale: finiteNumber(object.slotResistanceScale, `${path}.slotResistanceScale`, 0.2, 5),
    contactResistanceScale: finiteNumber(object.contactResistanceScale, `${path}.contactResistanceScale`, 0.2, 5),
    missionProfileId: oneOf(object.missionProfileId, Object.keys(MISSION_PROFILES), `${path}.missionProfileId`) as MissionProfileId,
    lossModel: oneOf(object.lossModel, ['standard', 's1_map'] as const, `${path}.lossModel`),
    ...(object.rotorTopology !== undefined
      ? {
          rotorTopology: oneOf(
            object.rotorTopology,
            ['spm', 'ipm_v'] as const,
            `${path}.rotorTopology`,
          ),
        }
      : {}),
    ...(object.coolingArchitecture !== undefined
      ? {
          coolingArchitecture: oneOf(
            object.coolingArchitecture,
            ['water_jacket', 'oil_spray', 'hybrid_jacket_spray'] as const,
            `${path}.coolingArchitecture`,
          ),
        }
      : {}),
    ...(object.rotorShaftOilCooling !== undefined
      ? {
          rotorShaftOilCooling: boolean(
            object.rotorShaftOilCooling,
            `${path}.rotorShaftOilCooling`,
          ),
        }
      : {}),
    ...(object.femLossMap !== undefined
      ? {
          femLossMap: (() => {
            if (!Array.isArray(object.femLossMap)) {
              throw new TypeError(`${path}.femLossMap必须是数组。`);
            }
            const points: FemLossPoint[] = object.femLossMap.map((entry, idx) => {
              const row = exactObject(
                entry,
                ['speedRpm', 'torqueNm', 'windingW', 'statorTeethW', 'statorYokeW', 'rotorIronW', 'magnetW'] as const,
                `${path}.femLossMap[${idx}]`,
              );
              return {
                speedRpm: finiteNumber(row.speedRpm, `${path}.femLossMap[${idx}].speedRpm`, 0, 100000),
                torqueNm: finiteNumber(row.torqueNm, `${path}.femLossMap[${idx}].torqueNm`, 0, 50000),
                windingW: finiteNumber(row.windingW, `${path}.femLossMap[${idx}].windingW`, 0, 500000),
                statorTeethW: finiteNumber(row.statorTeethW, `${path}.femLossMap[${idx}].statorTeethW`, 0, 500000),
                statorYokeW: finiteNumber(row.statorYokeW, `${path}.femLossMap[${idx}].statorYokeW`, 0, 500000),
                rotorIronW: finiteNumber(row.rotorIronW, `${path}.rotorIronW`, 0, 500000),
                magnetW: finiteNumber(row.magnetW, `${path}.magnetW`, 0, 500000),
              };
            });
            validateFemLossMap(points);
            return points;
          })(),
        }
      : {}),
    ...(object.customDutyCycle !== undefined
      ? {
          customDutyCycle: (() => {
            if (!Array.isArray(object.customDutyCycle)) {
              throw new TypeError(`${path}.customDutyCycle必须是数组。`);
            }
            const points: DutyCyclePoint[] = object.customDutyCycle.map((entry, idx) => {
              const row = exactObject(
                entry,
                ['timeS', 'speedRpm', 'torqueNm'] as const,
                `${path}.customDutyCycle[${idx}]`,
              );
              return {
                timeS: finiteNumber(row.timeS, `${path}.customDutyCycle[${idx}].timeS`, 0, 1800),
                speedRpm: finiteNumber(row.speedRpm, `${path}.customDutyCycle[${idx}].speedRpm`, 0, 100000),
                torqueNm: finiteNumber(row.torqueNm, `${path}.customDutyCycle[${idx}].torqueNm`, 0, 50000),
              };
            });
            validateDutyCycle(points);
            return points;
          })(),
        }
      : {}),
  };
}

function normalizeLabState(value: unknown): LabStateV2 {
  const object = exactObject(value, STATE_KEYS, 'state');
  if (object.version !== 2) throw new ThermalInputError('state.version 必须为 2。');
  const boundariesObject = exactObject(object.boundaries, ['inletC', 'ambientC'], 'boundaries');
  const boundaries: BoundaryConditions = {
    inletC: finiteNumber(boundariesObject.inletC, 'boundaries.inletC', 5, 85),
    ambientC: finiteNumber(boundariesObject.ambientC, 'boundaries.ambientC', -20, 60),
  };
  firstError(validateBoundaries(boundaries), 'boundaries');
  const flowA = finiteNumber(object.flowA, 'flowA', 1, 25);
  const flowB = finiteNumber(object.flowB, 'flowB', 1, 25);
  const flowError = validateFlow(flowA) ?? validateFlow(flowB);
  if (flowError) throw new ThermalInputError(flowError);

  return {
    version: 2,
    geometry: normalizeGeometry(object.geometry),
    electrical: normalizeElectrical(object.electrical),
    engineeringA: normalizeEngineering(object.engineeringA, 'engineeringA'),
    engineeringB: normalizeEngineering(object.engineeringB, 'engineeringB'),
    boundaries,
    flowA,
    flowB,
    experimentMode: oneOf(object.experimentMode, ['single', 'ab'] as const, 'experimentMode'),
    resultMode: oneOf(object.resultMode, ['steady', 'transient'] as const, 'resultMode'),
    frameIndex: integer(object.frameIndex, 'frameIndex', 0, 3600),
    selectedPart: oneOf(object.selectedPart, PART_IDS, 'selectedPart'),
    colorMaxC: oneOf(object.colorMaxC, [125, 180] as const, 'colorMaxC'),
    missionProfileId: nonEmptyString(object.missionProfileId, 'missionProfileId', 80),
  };
}

/** Stable, compact v2 JSON with a fixed schema and property order. */
export function serializeLabState(state: LabStateV2): string {
  return JSON.stringify(normalizeLabState(state));
}

export function parseLabState(json: string): LabStateV2 {
  if (typeof json !== 'string') throw new TypeError('json 必须是字符串。');
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new ThermalInputError('分享配置不是合法 JSON。');
  }
  return normalizeLabState(value);
}

export function buildShareUrl(state: LabStateV2, baseUrl = 'http://localhost:4173/'): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError('分享链接必须使用 http 或 https 协议。');
  }
  url.search = `?cfg=${encodeURIComponent(serializeLabState(state))}&v=2`;
  return url.toString();
}

export function parseShareUrl(url: string): LabStateV2 | undefined {
  if (typeof url !== 'string') throw new TypeError('url 必须是字符串。');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const configurations = parsed.searchParams.getAll('cfg');
  if (configurations.length === 0) return undefined;
  if (configurations.length !== 1) throw new ThermalInputError('分享链接只能包含一个 cfg 参数。');
  const versions = parsed.searchParams.getAll('v');
  if (versions.length > 1 || (versions.length === 1 && versions[0] !== '2')) {
    throw new ThermalInputError('分享链接版本必须为 v=2。');
  }
  return parseLabState(configurations[0]);
}

export interface MarkdownReportInput {
  title: string;
  state: LabStateV2;
  summaryLines: string[];
}

/** Produce a deterministic handoff report without claiming production sign-off. */
export function generateMarkdownReport(input: MarkdownReportInput): string {
  if (typeof input !== 'object' || input === null) throw new TypeError('报告输入必须是对象。');
  const title = nonEmptyString(input.title, 'title', 200);
  const state = normalizeLabState(input.state);
  if (!Array.isArray(input.summaryLines)) throw new TypeError('summaryLines 必须是数组。');
  const summaryLines = input.summaryLines.map((line, index) => nonEmptyString(line, `summaryLines[${index}]`, 2000));
  const modeLabel = state.experimentMode === 'single' ? '单工况' : 'A/B 对比';
  const resultLabel = state.resultMode === 'steady' ? '独立稳态' : `瞬态帧 ${state.frameIndex}（${(state.frameIndex * 0.5).toFixed(1)} s）`;
  const configSummary = (config: LabEngineeringConfig): string => [
    `导体 ${CONDUCTORS[config.materials.conductorId].label}`,
    `线型 ${WIRE_DEFINITIONS[config.materials.wireType].label}`,
    `绝缘 ${INSULATIONS[config.materials.insulationId].label}`,
    `电工钢 ${STEELS[config.materials.steelId].label}`,
    `磁钢 ${MAGNETS[config.materials.magnetId].label}`,
    `机壳 ${HOUSINGS[config.materials.housingId].label}`,
    `冷却液 ${COOLANT_LABELS[config.coolantId]}`,
    `水泵 ${config.pumpId}`,
    `绝对压力 ${config.absolutePressureBar} bar`,
    `损耗模式 ${config.lossMode}`,
    `损耗模型 ${config.lossModel}`,
    `工程任务剖面 ${config.missionProfileId}`,
    `槽绝缘热阻倍率 ${config.slotResistanceScale}`,
    `轭-水套接触热阻倍率 ${config.contactResistanceScale}`,
  ].join('；');

  return [
    `# ${title}`,
    '',
    '## 配置',
    `- 状态版本：v${state.version}`,
    `- 任务剖面：${state.missionProfileId}`,
    `- 实验模式：${modeLabel}；结果模式：${resultLabel}`,
    `- 流量：A ${state.flowA} L/min；B ${state.flowB} L/min`,
    `- 边界：入口 ${state.boundaries.inletC} ℃；环境 ${state.boundaries.ambientC} ℃`,
    `- 几何：${Object.entries(state.geometry).map(([key, value]) => `${key}=${value}`).join('；')}`,
    `- 电气：${Object.entries(state.electrical).map(([key, value]) => `${key}=${value}`).join('；')}`,
    `- A 组工程配置：${configSummary(state.engineeringA)}`,
    `- B 组工程配置：${configSummary(state.engineeringB)}`,
    `- 显示：部件 ${PART_LABELS[state.selectedPart]}；色标上限 ${state.colorMaxC} ℃`,
    '',
    '<details>',
    '<summary>完整机器可读配置</summary>',
    '',
    '```json',
    serializeLabState(state),
    '```',
    '',
    '</details>',
    '',
    '## 结果摘要',
    ...(summaryLines.length > 0 ? summaryLines.map((line) => `- ${line}`) : ['- 未提供结果摘要。']),
    '',
    '## 工程签字边界',
    '本报告来自教学用集总热网络与一阶工程缩放，仅用于方案初算、趋势比较和试验规划；未完成下列专项验证并完成工程复核签字前，不得作为量产设计、安全认证或最终温度合规结论。',
    '',
    '## 固定交接清单',
    '- [ ] 周向死水区流固共轭CFD',
    '- [ ] 铝合金-定子过盈热应力FEA',
    '- [ ] 高温峰值电枢局部退磁瞬态电磁场',
    '',
  ].join('\n');
}
