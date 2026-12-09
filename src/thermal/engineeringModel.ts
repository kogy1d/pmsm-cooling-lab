import { AMBIENT_RESISTANCE_K_PER_W, DEFAULT_BOUNDARY_CONDITIONS, NODE_DEFINITIONS, WATER_SEGMENT_COUNT } from "./baseline";
import { getCoolantProperties, type CoolantId } from "./coolantProps";
import { ThermalConvergenceError, ThermalInputError } from "./errors";
import {
  computeHydraulics,
  DEFAULT_WATERWAY,
  solvePumpOperatingPoint,
  validateWaterway,
  type HydraulicGeometry,
  type HydraulicResult,
  type PumpId,
  type WaterwayConfig,
} from "./hydraulics";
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
  type MaterialSelection,
  type WireType,
} from "./materials"; import { BASE_AIR_GAP_NUSSELT, computeGeometryElectricalScaling, type GeometryScaleResult } from "./scaling";
import { interpolateFemLossMap, validateFemLossMap, type FemLossPoint } from "./femLossMap";
import {
   integrateInsulationAging,
  MISSION_DURATION_S,
  MISSION_PROFILES,
  parseDutyCycleCsv,
  SAMPLE_DUTY_CYCLE_CSV,
  validateDutyCycle,
  type DutyCyclePoint,
  type MissionProfileId,
} from "./mission"; import { solveSteadyDirect, solveTransientDirect } from "./solver";
import type {
  AxialThermalProfile,
  EngineeringExperimentResult,
  EngineeringFrame,
  EngineeringSteadyResult,
  EngineeringTransientResult,
  NodeHeatSources,
  NodeTemperatures,
  TransientEnergy,
  TransientPeakSummary,
  WaterSegment,
} from "./types";
import {
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  deriveGeometry,
  electricalMatchesBaseline,
  geometryMatchesBaseline,
  validateBoundaries,
  validateElectrical,
  validateFlow,
  validateGeometry,
  type BoundaryConditions,
  type ElectricalConfig,
  type MotorGeometry,
} from "../viewer/geometry";
export type { EngineeringExperimentResult, EngineeringFrame, EngineeringSteadyResult, EngineeringTransientResult } from "./types";
export type ManualLossNodeId = "winding" | "statorTeeth" | "statorYoke" | "rotorIron" | "magnet";
export type LossMode = "inferred" | "manual" | "fem_map";
export type LossModel = "standard" | "s1_map";
export type RotorTopology = "spm" | "ipm_v";
export type CoolingArchitecture = "water_jacket" | "oil_spray" | "hybrid_jacket_spray";
export type { DutyCyclePoint, MissionProfileId } from "./mission";
export type { FemLossPoint } from "./femLossMap";
export const ROTOR_TOPOLOGY_LABELS: Readonly<Record<RotorTopology, string>> = Object.freeze({
  spm: "SPM 表贴式永磁转子",
  ipm_v: "IPM 车规内置 V 型永磁转子",
});
export const COOLING_ARCHITECTURE_LABELS: Readonly<Record<CoolingArchitecture, string>> = Object.freeze({
  water_jacket: "机壳水套间接冷却",
  oil_spray: "端部喷油直冷（Oil Spray）",
  hybrid_jacket_spray: "水套 + 端部喷油复合直冷",
});
export interface EngineeringConfig {
  readonly materials: MaterialSelection; readonly waterway: WaterwayConfig; readonly coolantId: CoolantId; readonly pumpId: PumpId; readonly lossMode: LossMode;
  readonly manualLossesW: Readonly<Record<ManualLossNodeId, number>>; readonly resistanceTemperatureFeedback: boolean;
  readonly constantTorqueDemagnetizationCompensation: boolean; readonly absolutePressureBar: 1 | 1.5 | 2.2; readonly slotResistanceScale: number;
  readonly contactResistanceScale: number; readonly missionProfileId: MissionProfileId; readonly lossModel: LossModel; readonly rotorTopology?: RotorTopology;
  readonly coolingArchitecture?: CoolingArchitecture; readonly rotorShaftOilCooling?: boolean; readonly femLossMap?: readonly FemLossPoint[];
  readonly customDutyCycle?: readonly DutyCyclePoint[];
}
export const DEFAULT_MANUAL_LOSSES: Readonly<Record<ManualLossNodeId, number>> = Object.freeze({ winding: 600, statorTeeth: 200, statorYoke: 130, rotorIron: 40, magnet: 30 });
export const DEFAULT_ENGINEERING_CONFIG: EngineeringConfig = Object.freeze({
  materials: { ...DEFAULT_MATERIALS },
  waterway: { ...DEFAULT_WATERWAY },
  coolantId: "water",
  pumpId: "manual",
  lossMode: "inferred",
  manualLossesW: { ...DEFAULT_MANUAL_LOSSES },
  resistanceTemperatureFeedback: false,
  constantTorqueDemagnetizationCompensation: false,
  absolutePressureBar: 1.5,
  slotResistanceScale: 1,
  contactResistanceScale: 1,
  missionProfileId: "standard_step",
  lossModel: "standard",
});
export interface EngineeringSolveOptions {
  readonly flowLMin?: number; readonly inletC?: number; readonly ambientC?: number; readonly initialSolidC?: number; readonly dtSeconds?: number;
  readonly geometry?: MotorGeometry; readonly electrical?: ElectricalConfig; readonly config?: EngineeringConfig; readonly operatingSpeedRpm?: number;
  readonly operatingTorqueNm?: number; readonly precomputedHydraulics?: { readonly flowLMin: number; readonly hydraulics: HydraulicResult };
  readonly precomputedScaling?: GeometryScaleResult; readonly skipValidation?: boolean;
}
export function resolveRotorTopology(config?: Pick<EngineeringConfig, "rotorTopology">): RotorTopology { return config?.rotorTopology ?? "spm"; }
export function resolveCoolingArchitecture(config?: Pick<EngineeringConfig, "coolingArchitecture">): CoolingArchitecture {
  return config?.coolingArchitecture ?? "water_jacket";
}
class NodeVec implements NodeTemperatures {
  winding: number; statorTeeth: number; statorYoke: number; rotorIron: number; magnet: number; housing: number; jacketWall: number;
  constructor(w: number, st: number, sy: number, ri: number, mg: number, hs: number, jw: number) {
    this.winding = w; this.statorTeeth = st; this.statorYoke = sy; this.rotorIron = ri; this.magnet = mg; this.housing = hs; this.jacketWall = jw;
  }
}
class SegRec implements WaterSegment {
  id: string; fractionUA: number; temperatureC: number;
  constructor(id: string, fractionUA: number, temperatureC: number) { this.id = id; this.fractionUA = fractionUA; this.temperatureC = temperatureC; }
}
interface TransientSlabCtx {
  readonly data: Float64Array; // stride 15 per frame (< 512 KB, stays in V8 NewSpace!)
  readonly initStorage: Float64Array; // 7 floats for frame 0
  readonly caps: Float64Array; readonly dtSeconds: number; readonly invDt: number; readonly inletC: number; readonly invCapFlow: number; readonly gSp: number;
  readonly gSh: number; readonly singleSink: boolean; readonly uaEffective: number; readonly segRatios: Float64Array; readonly shaftDiameterMm: number;
  readonly wireType: WireType; readonly waterwayTopology: WaterwayConfig["topology"]; readonly coolingArchitecture: CoolingArchitecture; readonly profileId: MissionProfileId;
  readonly activeDuty: readonly DutyCyclePoint[] | undefined; readonly baseSpeedRpm: number; readonly baseTorqueNm: number;
}
function sampleMissionOperating(ctx: TransientSlabCtx, timeS: number): [number, number, number] {
  const t = timeS < 0 ? 0 : timeS > MISSION_DURATION_S ? MISSION_DURATION_S : timeS;
  if (ctx.profileId === "standard_step") { const mult = t < 600 ? 0.6 : 1; return [ctx.baseSpeedRpm, ctx.baseTorqueNm * Math.sqrt(mult), mult]; }
  if (ctx.profileId === "custom_csv" && ctx.activeDuty && ctx.activeDuty.length >= 2) {
    const pts = ctx.activeDuty; let rpm = pts[0].speedRpm, nm = pts[0].torqueNm;
    if (t >= pts[pts.length - 1].timeS) { rpm = pts[pts.length - 1].speedRpm; nm = pts[pts.length - 1].torqueNm; } else if (t > pts[0].timeS) {
      let lo = 0, hi = pts.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].timeS <= t) lo = mid; else hi = mid; }
      const a = pts[lo], b = pts[lo + 1]; const r = b.timeS > a.timeS ? (t - a.timeS) / (b.timeS - a.timeS) : 0; rpm = a.speedRpm + r * (b.speedRpm - a.speedRpm);
      nm = a.torqueNm + r * (b.torqueNm - a.torqueNm);
    }
    return [rpm, nm, nm / Math.max(0.1, ctx.baseTorqueNm)];
  }
  const segs = MISSION_PROFILES[ctx.profileId].segments;
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    if ((t >= s.startS && t < s.endS) || (t === MISSION_DURATION_S && s.endS === MISSION_DURATION_S)) {
      const sm = s.speedMultiplier ?? 1; return [ctx.baseSpeedRpm * sm, ctx.baseTorqueNm * s.currentMultiplier, s.currentMultiplier];
    }
  }
  const last = segs[segs.length - 1]; return [ctx.baseSpeedRpm * (last.speedMultiplier ?? 1), ctx.baseTorqueNm * last.currentMultiplier, last.currentMultiplier];
}
const F_STRIDE = 15;
class FastEngineeringFrame implements EngineeringFrame {
  readonly _idx: number; readonly _ctx: TransientSlabCtx; constructor(idx: number, ctx: TransientSlabCtx) { this._idx = idx; this._ctx = ctx; }
  get timeSeconds(): number { return this._idx * this._ctx.dtSeconds; }
  get nodeTemperatures(): NodeTemperatures {
    const d = this._ctx.data, b = this._idx * F_STRIDE; return new NodeVec(d[b], d[b + 1], d[b + 2], d[b + 3], d[b + 4], d[b + 5], d[b + 6]);
  }
  get heatSources(): NodeHeatSources { const d = this._ctx.data, b = this._idx * F_STRIDE; return new NodeVec(d[b + 7], d[b + 8], d[b + 9], d[b + 10], d[b + 11], 0, 0); }
  get nodeStorageW(): NodeHeatSources {
    if (this._idx === 0) { const s = this._ctx.initStorage; return new NodeVec(s[0], s[1], s[2], s[3], s[4], s[5], s[6]); }
    const d = this._ctx.data, b = this._idx * F_STRIDE, p = b - F_STRIDE; const c = this._ctx.caps, k = this._ctx.invDt;
    return new NodeVec(
      c[0] * (d[b] - d[p]) * k, c[1] * (d[b + 1] - d[p + 1]) * k, c[2] * (d[b + 2] - d[p + 2]) * k,
      c[3] * (d[b + 3] - d[p + 3]) * k, c[4] * (d[b + 4] - d[p + 4]) * k, c[5] * (d[b + 5] - d[p + 5]) * k,
      c[6] * (d[b + 6] - d[p + 6]) * k,
    );
  }
  get inletC(): number { return this._ctx.inletC; }
  get deltaTK(): number { return this._ctx.data[this._idx * F_STRIDE + 12] * this._ctx.invCapFlow; }
  get outletC(): number { return this._ctx.inletC + this._ctx.data[this._idx * F_STRIDE + 12] * this._ctx.invCapFlow; }
  get waterHeatW(): number { return this._ctx.data[this._idx * F_STRIDE + 12]; }
  get jacketHeatW(): number {
    const d = this._ctx.data, b = this._idx * F_STRIDE; return d[b + 12] - this._ctx.gSp * (d[b] - this._ctx.inletC) - this._ctx.gSh * (d[b + 3] - this._ctx.inletC);
  }
  get sprayHeatW(): number { return this._ctx.gSp * (this._ctx.data[this._idx * F_STRIDE] - this._ctx.inletC); }
  get shaftHeatW(): number { return this._ctx.gSh * (this._ctx.data[this._idx * F_STRIDE + 3] - this._ctx.inletC); }
  get sprayConductanceWK(): number { return this._ctx.gSp; }
  get shaftConductanceWK(): number { return this._ctx.gSh; }
  get airHeatW(): number { return this._ctx.data[this._idx * F_STRIDE + 13]; }
  get storageW(): number {
    if (this._idx === 0) { const s = this._ctx.initStorage; return s[0] + s[1] + s[2] + s[3] + s[4] + s[5] + s[6]; }
    const d = this._ctx.data, b = this._idx * F_STRIDE, p = b - F_STRIDE; const c = this._ctx.caps, k = this._ctx.invDt;
    return (
      c[0] * (d[b] - d[p]) + c[1] * (d[b + 1] - d[p + 1]) + c[2] * (d[b + 2] - d[p + 2]) +
      c[3] * (d[b + 3] - d[p + 3]) + c[4] * (d[b + 4] - d[p + 4]) + c[5] * (d[b + 5] - d[p + 5]) +
      c[6] * (d[b + 6] - d[p + 6])
    ) * k;
  }
  get residualW(): number {
    if (this._idx === 0) return 0;
    const d = this._ctx.data, b = this._idx * F_STRIDE; const loss = d[b + 7] + d[b + 8] + d[b + 9] + d[b + 10] + d[b + 11];
    return Math.abs(loss - d[b + 12] - d[b + 13] - this.storageW);
  }
  get windingLossW(): number { return this._ctx.data[this._idx * F_STRIDE + 7]; }
  get endWindingRiseK(): number { return this._ctx.data[this._idx * F_STRIDE + 14]; }
  get endWindingHotspotC(): number { const d = this._ctx.data, b = this._idx * F_STRIDE; return d[b] + d[b + 14]; }
  get effectiveUaWK(): number { return this._ctx.uaEffective; }
  get instantSpeedRpm(): number { return sampleMissionOperating(this._ctx, this._idx * this._ctx.dtSeconds)[0]; }
  get instantTorqueNm(): number { return sampleMissionOperating(this._ctx, this._idx * this._ctx.dtSeconds)[1]; }
  get loadMultiplier(): number { return sampleMissionOperating(this._ctx, this._idx * this._ctx.dtSeconds)[2]; }
  get modelLabel(): "engineering" { return "engineering"; }
  get waterSegments(): readonly WaterSegment[] {
    const d = this._ctx.data, b = this._idx * F_STRIDE;
    const wSpan = this._ctx.singleSink ? d[(this._idx > 0 ? b - F_STRIDE : 0) + 6] - this._ctx.inletC : d[b + 12] * this._ctx.invCapFlow;
    return buildWaterSegmentsFast(this._ctx.inletC, wSpan, this._ctx.segRatios);
  }
  get axialProfile(): AxialThermalProfile {
    const d = this._ctx.data, b = this._idx * F_STRIDE; const [speedRpm, torqueNm] = sampleMissionOperating(this._ctx, this._idx * this._ctx.dtSeconds);
    return computeAxialThermalProfile({
      hotspotC: d[b] + d[b + 14],
      endWindingRiseK: d[b + 14],
      deltaTK: d[b + 12] * this._ctx.invCapFlow,
      speedRpm,
      torqueNm,
      shaftDiameterMm: this._ctx.shaftDiameterMm,
      wireType: this._ctx.wireType,
      waterwayTopology: this._ctx.waterwayTopology,
      coolingArchitecture: this._ctx.coolingArchitecture,
    });
  }
}
function buildLazyFrames(totalFrames: number, slabCtx: TransientSlabCtx): EngineeringFrame[] {
  const backing = new Array<EngineeringFrame>(totalFrames);
  return new Proxy(backing, {
    get(target, prop, receiver) {
      if (typeof prop === "string") {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < totalFrames) {
          let frame = target[idx]; if (frame === undefined) { frame = new FastEngineeringFrame(idx, slabCtx); target[idx] = frame; } return frame;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (typeof prop === "string") { const idx = Number(prop); if (Number.isInteger(idx) && idx >= 0 && idx < totalFrames) return true; }
      return Reflect.has(target, prop);
    },
  });
}
export function dehydrateEngineeringTransient(result: EngineeringTransientResult): EngineeringTransientResult {
  const withSlab = result as EngineeringTransientResult & { _slabCtx?: TransientSlabCtx }; if (withSlab._slabCtx) { return { ...withSlab, frames: [] }; }
  return result;
}
export function rehydrateEngineeringTransient(result: EngineeringTransientResult): EngineeringTransientResult {
  const withSlab = result as EngineeringTransientResult & { _slabCtx?: TransientSlabCtx };
  if (withSlab._slabCtx) { return { ...withSlab, frames: buildLazyFrames(result.frameCount, withSlab._slabCtx) }; }
  if (result.modelLabel === "engineering" && result.frames.length > 0 && !(result.frames[0] instanceof FastEngineeringFrame)) {
    for (let i = 0; i < result.frames.length; i += 1) { if ("_ctx" in result.frames[i]) { Object.setPrototypeOf(result.frames[i], FastEngineeringFrame.prototype); } }
  }
  return result;
}
const SEG_IDS = Array.from({ length: WATER_SEGMENT_COUNT }, (_, i) => `water-segment-${i + 1}`);
const SEG_FRACS = Float64Array.from({ length: WATER_SEGMENT_COUNT }, (_, i) => (i + 1) / WATER_SEGMENT_COUNT); const NODE_LABELS = NODE_DEFINITIONS.map((n) => n.label);
const RELATIVE_TOLERANCE = 1e-10; const RUNAWAY_C = 600;
export const DEFAULT_WATER_UA_REFERENCE = computeHydraulics({
  channelRadiusM: deriveGeometry(DEFAULT_GEOMETRY).channelCenterRadiusMm / 1000,
  coreLengthM: DEFAULT_GEOMETRY.coreLengthMm / 1000,
  jacketThicknessM: DEFAULT_GEOMETRY.jacketThicknessMm / 1000,
  flowLMin: 4,
  coolantId: "water",
  inletC: 35,
  waterway: DEFAULT_WATERWAY,
}).uaWK; const sameNum = (a: number, b: number) => Math.abs(a - b) < 1e-12;
export function isDefaultEngineeringConfig(c: EngineeringConfig): boolean {
  return (
    c.materials.conductorId === DEFAULT_MATERIALS.conductorId && c.materials.wireType === DEFAULT_MATERIALS.wireType &&
    c.materials.insulationId === DEFAULT_MATERIALS.insulationId &&
    c.materials.steelId === DEFAULT_MATERIALS.steelId &&
    c.materials.magnetId === DEFAULT_MATERIALS.magnetId &&
    c.materials.housingId === DEFAULT_MATERIALS.housingId &&
    sameNum(c.materials.slotFillFactor, DEFAULT_MATERIALS.slotFillFactor) &&
    sameNum(c.materials.interferenceGapMm, DEFAULT_MATERIALS.interferenceGapMm) &&
    c.waterway.topology === DEFAULT_WATERWAY.topology &&
    c.waterway.turns === DEFAULT_WATERWAY.turns &&
    sameNum(c.waterway.widthRatio, DEFAULT_WATERWAY.widthRatio) &&
    c.waterway.parallelPaths === DEFAULT_WATERWAY.parallelPaths &&
    c.coolantId === "water" &&
    c.pumpId === "manual" &&
    c.lossMode === "inferred" &&
    (Object.keys(DEFAULT_MANUAL_LOSSES) as ManualLossNodeId[]).every((k) => sameNum(c.manualLossesW[k], DEFAULT_MANUAL_LOSSES[k])) &&
    !c.resistanceTemperatureFeedback &&
    !c.constantTorqueDemagnetizationCompensation &&
    c.absolutePressureBar === 1.5 &&
    sameNum(c.slotResistanceScale, 1) &&
    sameNum(c.contactResistanceScale, 1) &&
    c.missionProfileId === "standard_step" &&
    c.lossModel === "standard" &&
    resolveRotorTopology(c) === "spm" &&
    resolveCoolingArchitecture(c) === "water_jacket" &&
    !c.rotorShaftOilCooling &&
    !c.femLossMap &&
    !c.customDutyCycle
  );
}
export function buildEngineeringInputKey(
  geometry: MotorGeometry,
  electrical: ElectricalConfig,
  config: EngineeringConfig,
  boundary: BoundaryConditions,
  flowLMin: number,
): string { return JSON.stringify({ schema: "engineering-input-v1", geometry, electrical, config, boundary, flowLMin }); }
interface PreparedModel {
  geometry: MotorGeometry; electrical: ElectricalConfig; config: EngineeringConfig; materials: MaterialSelection; rotorTopology: RotorTopology;
  coolingArchitecture: CoolingArchitecture; inletC: number; ambientC: number; flowLMin: number; capFlowWK: number; operatingSpeedRpm: number; operatingTorqueNm: number;
  hydraulics: HydraulicResult; uaEffective: number; waterConductance: number; sprayConductance: number; shaftConductance: number; scaling: GeometryScaleResult;
  caps: Float64Array; // 7 capacities
  g01: number; g12: number; g26: number; g13: number; g34: number; g25: number; g56: number; gAmb: number;
}
function validateOptions(options: EngineeringSolveOptions): void {
  const geometry = options.geometry ?? DEFAULT_GEOMETRY; const electrical = options.electrical ?? DEFAULT_ELECTRICAL;
  const config = options.config ?? DEFAULT_ENGINEERING_CONFIG; const flowLMin = options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC; const ambientC = options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC;
  const firstError =
    Object.values(validateBoundaries({ inletC, ambientC }))[0] ?? validateFlow(flowLMin) ?? Object.values(validateMaterials(config.materials))[0] ??
    Object.values(validateWaterway(config.waterway))[0] ??
    Object.values(validateGeometry(geometry))[0] ??
    Object.values(validateElectrical(electrical))[0];
  if (firstError) throw new ThermalInputError(String(firstError));
  if (config.lossMode === "manual") {
    for (const k of Object.keys(DEFAULT_MANUAL_LOSSES) as ManualLossNodeId[]) {
      const v = config.manualLossesW[k]; if (!Number.isFinite(v) || v < 0) throw new ThermalInputError(`${k}手动损耗必须是非负有限数。`);
    }
  } else if (config.lossMode === "fem_map") { validateFemLossMap(config.femLossMap ?? []); } else if (config.lossMode !== "inferred") { throw new ThermalInputError("不支持的损耗模式。"); }
  if (![1, 1.5, 2.2].includes(config.absolutePressureBar)) throw new ThermalInputError("绝对压力必须为 1.0 / 1.5 / 2.2 bar。");
  if (!Number.isFinite(config.slotResistanceScale) || config.slotResistanceScale <= 0) throw new ThermalInputError("槽热阻倍率必须为正数。");
  if (!Number.isFinite(config.contactResistanceScale) || config.contactResistanceScale <= 0) throw new ThermalInputError("接触热阻倍率必须为正数。");
  if (!Object.prototype.hasOwnProperty.call(MISSION_PROFILES, config.missionProfileId)) throw new ThermalInputError("不支持的任务剖面。");
  if (config.customDutyCycle !== undefined) validateDutyCycle(config.customDutyCycle);
  if (config.lossModel !== "standard" && config.lossModel !== "s1_map") throw new ThermalInputError("不支持的损耗模型。");
  if (!["spm", "ipm_v"].includes(resolveRotorTopology(config))) throw new ThermalInputError("不支持的转子磁路拓扑。");
  if (!["water_jacket", "oil_spray", "hybrid_jacket_spray"].includes(resolveCoolingArchitecture(config))) throw new ThermalInputError("不支持的冷却架构。");
  getCoolantProperties(config.coolantId, inletC);
}
export function resolveOperatingHydraulics(
  geometry: MotorGeometry,
  config: EngineeringConfig,
  inletC: number,
  requestedFlow: number,
): { flowLMin: number; hydraulics: HydraulicResult } {
  const d = deriveGeometry(geometry);
  const hGeo: HydraulicGeometry = {
    channelRadiusM: d.channelCenterRadiusMm / 1000,
    coreLengthM: geometry.coreLengthMm / 1000,
    jacketThicknessM: geometry.jacketThicknessMm / 1000,
  };
  return config.pumpId === "manual"
    ? { flowLMin: requestedFlow, hydraulics: computeHydraulics({ flowLMin: requestedFlow, coolantId: config.coolantId, inletC, waterway: config.waterway, ...hGeo }) }
    : solvePumpOperatingPoint({ pumpId: config.pumpId, coolantId: config.coolantId, inletC, waterway: config.waterway, geometry: hGeo });
}
const DUMMY_CAPS = new Float64Array(7);
function prepareModel(options: EngineeringSolveOptions, skipValidation = false, needCaps = true): PreparedModel {
  if (!skipValidation) validateOptions(options); const geometry = options.geometry ?? DEFAULT_GEOMETRY; const electrical = options.electrical ?? DEFAULT_ELECTRICAL;
  const rawCfg = options.config ?? DEFAULT_ENGINEERING_CONFIG;
  const config: EngineeringConfig = {...rawCfg, materials: rawCfg.materials, waterway: rawCfg.waterway, manualLossesW: rawCfg.manualLossesW };
  const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC; const ambientC = options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC;
  const requestedFlow = options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  const operating = options.precomputedHydraulics ?? resolveOperatingHydraulics(geometry, config, inletC, requestedFlow);
  const scaling = options.precomputedScaling ?? computeGeometryElectricalScaling({ geometry, electrical, materials: config.materials });
  const rotorTopology = resolveRotorTopology(config); const coolingArchitecture = resolveCoolingArchitecture(config); const coolant = operating.hydraulics.coolant;
  const capFlowWK = (coolant.densityKgM3 * coolant.specificHeatJKgK * operating.flowLMin) / 60000;
  const uaJacketRaw = 190 * (operating.hydraulics.uaWK / DEFAULT_WATER_UA_REFERENCE);
  const uaSprayRaw =
    68 * (operating.flowLMin / 4) ** 0.62 * (coolant.thermalConductivityWmK / 0.139) ** 0.55 * (13.4e-3 / coolant.viscosityPaS) ** 0.24 * scaling.areaFactors.slotPerimeter;
  const shaftShare = config.rotorShaftOilCooling ? 0.16 : 0; const outerScale = 1 - shaftShare; let uaEffective = uaJacketRaw; let waterConductance = 0;
  let sprayConductance = 0; let shaftConductance = 0;
  if (coolingArchitecture === "water_jacket") {
    const gJ = outerScale * capFlowWK; waterConductance = -gJ * Math.expm1(-uaJacketRaw / gJ); uaEffective = uaJacketRaw;
  } else if (coolingArchitecture === "oil_spray") {
    const gSpray = 0.78 * outerScale * capFlowWK; const gSplash = 0.22 * outerScale * capFlowWK; const uaSplash = 0.26 * uaSprayRaw;
    sprayConductance = -gSpray * Math.expm1(-uaSprayRaw / gSpray); waterConductance = -gSplash * Math.expm1(-uaSplash / gSplash); uaEffective = uaSprayRaw + uaSplash;
  } else {
    const gJacket = 0.68 * outerScale * capFlowWK; const gSpray = 0.32 * outerScale * capFlowWK; const uaJacketSplit = 0.82 * uaJacketRaw;
    const uaSpraySplit = 0.58 * uaSprayRaw; waterConductance = -gJacket * Math.expm1(-uaJacketSplit / gJacket);
    sprayConductance = -gSpray * Math.expm1(-uaSpraySplit / gSpray); uaEffective = uaJacketSplit + uaSpraySplit;
  }
  if (config.rotorShaftOilCooling) {
    const uaShaftRaw =
      24 * (operating.flowLMin / 4) ** 0.58 * (coolant.thermalConductivityWmK / 0.139) ** 0.5 * (13.4e-3 / coolant.viscosityPaS) ** 0.2 * (geometry.shaftDiameterMm / 34) *
      (geometry.coreLengthMm / 130);
    const gShaft = shaftShare * capFlowWK; shaftConductance = -gShaft * Math.expm1(-uaShaftRaw / gShaft); uaEffective += uaShaftRaw;
  }
  let caps = DUMMY_CAPS;
  if (needCaps) {
    const cond = CONDUCTORS[config.materials.conductorId]; const defCond = CONDUCTORS.cu_t2;
    const condCapRatio = (cond.densityKgM3 * cond.specificHeatJKgK) / (defCond.densityKgM3 * defCond.specificHeatJKgK); const vr = scaling.volumeRatios;
    caps = new Float64Array([
      1200 * vr.winding * condCapRatio, 1800 * vr.statorTeeth, 3000 * vr.statorYoke,
      2000 * vr.rotorIron * (rotorTopology === "ipm_v" ? 1.06 : 1), 450 * vr.magnet * (rotorTopology === "ipm_v" ? 1.08 : 1),
      2400 * vr.housing, 1500 * vr.jacketWall,
    ]);
  }
  const insFactor =
    (INSULATIONS[config.materials.insulationId].paperThicknessMm / INSULATIONS.nomex_varnish.paperThicknessMm) *
    (effectiveInsulationK(DEFAULT_MATERIALS) / effectiveInsulationK(config.materials));
  const wire = WIRE_DEFINITIONS[config.materials.wireType]; const af = scaling.areaFactors;
  const r01 = (0.072 * insFactor * wire.slotResistanceFactor * config.slotResistanceScale) / af.slotPerimeter; const r12 = 0.015 / af.toothConduction;
  const r26 = 0.015 * (0.45 * (config.materials.interferenceGapMm / DEFAULT_MATERIALS.interferenceGapMm) * config.contactResistanceScale + 0.55 * af.yokeLog);
  const r13 = 0.18 / scaling.airGap.resistanceFactor; const r34 = ((rotorTopology === "ipm_v" ? 0.74 : 1) * 0.14) / af.magnetContact; const r25 = 0.12 / af.jacketContact;
  const r56 = 0.1 * (HOUSINGS.al_6061.thermalConductivityWmK / HOUSINGS[config.materials.housingId].thermalConductivityWmK);
  return {
    geometry, electrical, config, materials: config.materials, rotorTopology, coolingArchitecture,
    inletC, ambientC, flowLMin: operating.flowLMin, capFlowWK,
    operatingSpeedRpm: options.operatingSpeedRpm ?? electrical.speedRpm,
    operatingTorqueNm: options.operatingTorqueNm ?? (9549.2966 * electrical.ratedPowerKw) / Math.max(1, electrical.speedRpm),
    hydraulics: operating.hydraulics, uaEffective, waterConductance, sprayConductance, shaftConductance, scaling, caps,
    g01: 1 / r01, g12: 1 / r12, g26: 1 / r26, g13: 1 / r13, g34: 1 / r34, g25: 1 / r25, g56: 1 / r56,
    gAmb: af.housingExternal / AMBIENT_RESISTANCE_K_PER_W,
  };
}
const SCRATCH_AUG = new Float64Array(7 * 15); const SCRATCH_Z = new Float64Array(49); const SCRATCH_TENV = new Float64Array(7); const SCRATCH_TVEC = new Float64Array(7);
function invertPassiveNetwork(
  g01: number, g12: number, g26: number, g13: number, g34: number, g25: number, g56: number,
  gAmb: number, gWater: number, gSpray: number, gShaft: number, inletC: number, ambientC: number,
  zOut: Float64Array, tEnvOut: Float64Array,
): void {
  const aug = SCRATCH_AUG; aug.fill(0); const setG = (r: number, c: number, v: number) => { aug[r * 15 + c] = v; }; setG(0, 0, g01 + gSpray); setG(0, 1, -g01);
  setG(1, 0, -g01); setG(1, 1, g01 + g12 + g13); setG(1, 2, -g12); setG(1, 3, -g13); setG(2, 1, -g12); setG(2, 2, g12 + g26 + g25); setG(2, 5, -g25); setG(2, 6, -g26);
  setG(3, 1, -g13); setG(3, 3, g13 + g34 + gShaft); setG(3, 4, -g34); setG(4, 3, -g34); setG(4, 4, g34); setG(5, 2, -g25); setG(5, 5, g25 + g56 + gAmb); setG(5, 6, -g56);
  setG(6, 2, -g26); setG(6, 5, -g56); setG(6, 6, g26 + g56 + gWater); for (let i = 0; i < 7; i += 1) aug[i * 15 + 7 + i] = 1; aug[0 * 15 + 14] = gSpray * inletC;
  aug[3 * 15 + 14] = gShaft * inletC; aug[5 * 15 + 14] = gAmb * ambientC; aug[6 * 15 + 14] = gWater * inletC;
  for (let col = 0; col < 7; col += 1) {
    let piv = col, maxA = Math.abs(aug[col * 15 + col]);
    for (let r = col + 1; r < 7; r += 1) { const av = Math.abs(aug[r * 15 + col]); if (av > maxA) { maxA = av; piv = r; } }
    if (maxA <= 1e-18) throw new ThermalInputError("稳态热网络求解失败：奇异导纳矩阵。");
    if (piv !== col) { for (let c = col; c < 15; c += 1) { const tmp = aug[col * 15 + c]; aug[col * 15 + c] = aug[piv * 15 + c]; aug[piv * 15 + c] = tmp; } }
    const invDiag = 1 / aug[col * 15 + col]; for (let c = col; c < 15; c += 1) aug[col * 15 + c] *= invDiag;
    for (let r = 0; r < 7; r += 1) {
      if (r === col) continue; const f = aug[r * 15 + col]; if (f === 0) continue; aug[r * 15 + col] = 0;
      for (let c = col + 1; c < 15; c += 1) aug[r * 15 + c] -= f * aug[col * 15 + c];
    }
  }
  for (let r = 0; r < 7; r += 1) { for (let c = 0; c < 7; c += 1) zOut[r * 7 + c] = aug[r * 15 + 7 + c]; tEnvOut[r] = aug[r * 15 + 14]; }
}
function solveRank1Coupled(
  z: Float64Array,
  tEnv: Float64Array,
  dc20W: number,
  q1: number, q2: number, q3: number, q4: number,
  alpha: number,
  alphaBr: number,
  acRatio20: number,
  feedback: boolean,
  demagComp: boolean,
  tOut: Float64Array,
): number {
  const c0 = tEnv[0] + z[0 * 7 + 1] * q1 + z[0 * 7 + 2] * q2 + z[0 * 7 + 3] * q3 + z[0 * 7 + 4] * q4;
  const c4 = tEnv[4] + z[4 * 7 + 1] * q1 + z[4 * 7 + 2] * q2 + z[4 * 7 + 3] * q3 + z[4 * 7 + 4] * q4; const z00 = z[0], z40 = z[4 * 7 + 0]; let q0 = dc20W;
  if (feedback || demagComp || acRatio20 > 0) {
    let converged = false;
    for (let iter = 0; iter < 60; iter += 1) {
      const tw = c0 + z00 * q0; const tm = c4 + z40 * q0; const tf = 1 + alpha * (tw - 20);
      if (!Number.isFinite(tf) || tf <= 0) throw new ThermalInputError("导体电阻温漂因子非正，当前配置不可求解。"); const dmDen = 1 + alphaBr * (tm - 20); const dm = demagComp ? 1 / dmDen : 1;
      if (!Number.isFinite(dm) || dm <= 0) throw new ThermalInputError("恒转矩退磁补流因子非正，当前磁钢/温度组合不可求解。"); const dm2 = dm * dm; const dcTerm = feedback ? tf : 1;
      const acTerm = acRatio20 > 0 ? acRatio20 / tf : 0; const psi = dm2 * dc20W * (dcTerm + acTerm); const diff = q0 - psi;
      if (Math.abs(diff) <= 1e-12 * Math.max(1, psi)) { q0 = psi; converged = true; break; }
      const dPsiDtw = dm2 * dc20W * ((feedback ? alpha : 0) - (acRatio20 > 0 ? (acRatio20 * alpha) / (tf * tf) : 0)); const dPsiDtm = demagComp ? -2 * alphaBr * dm * psi : 0;
      const fPrime = 1 - (z00 * dPsiDtw + z40 * dPsiDtm);
      if (fPrime > 0.05) { const nextQ = q0 - diff / fPrime; q0 = nextQ >= 0 ? nextQ : 0.45 * q0 + 0.55 * psi; } else { q0 = 0.45 * q0 + 0.55 * psi; }
      if (c0 + z00 * q0 > 2000 && iter > 12) break;
    }
    if (!converged) {
      for (let i = 0; i < 7; i += 1) {
        const ti = tEnv[i] + z[i * 7 + 0] * q0 + z[i * 7 + 1] * q1 + z[i * 7 + 2] * q2 + z[i * 7 + 3] * q3 + z[i * 7 + 4] * q4;
        if (!Number.isFinite(ti)) throw new ThermalConvergenceError("瞬态/稳态温度出现非有限值。");
        if (ti > RUNAWAY_C) throw new ThermalInputError(`热失控：${NODE_LABELS[i]}温度 ${ti.toFixed(1)} ℃ 超过 600 ℃。`);
      }
      throw new ThermalConvergenceError("铜耗/退磁补流隐式不动点未收敛。");
    }
  }
  for (let i = 0; i < 7; i += 1) {
    const ti = tEnv[i] + z[i * 7 + 0] * q0 + z[i * 7 + 1] * q1 + z[i * 7 + 2] * q2 + z[i * 7 + 3] * q3 + z[i * 7 + 4] * q4;
    if (!Number.isFinite(ti)) throw new ThermalConvergenceError("瞬态/稳态温度出现非有限值。");
    if (ti > RUNAWAY_C) throw new ThermalInputError(`热失控：${NODE_LABELS[i]}温度 ${ti.toFixed(1)} ℃ 超过 600 ℃。`); tOut[i] = ti;
  }
  return q0;
}
function computeBaseLosses(
  model: PreparedModel,
  querySpeedRpm = model.operatingSpeedRpm,
  queryTorqueNm = model.operatingTorqueNm,
): [number, number, number, number, number] {
  const rBridge = model.rotorTopology === "ipm_v" ? 1.18 : 1; const mShield = model.rotorTopology === "ipm_v" ? 0.38 : 1;
  if (model.config.lossMode === "fem_map") {
    const f = interpolateFemLossMap(model.config.femLossMap ?? [], querySpeedRpm, queryTorqueNm); return [f.winding, f.statorTeeth, f.statorYoke, f.rotorIron, f.magnet];
  }
  if (model.config.lossMode === "manual") { const m = model.config.manualLossesW; return [m.winding, m.statorTeeth, m.statorYoke, m.rotorIron, m.magnet]; }
  if (model.config.lossModel === "s1_map") {
    const speedRatio = model.electrical.speedRpm / DEFAULT_ELECTRICAL.speedRpm; const acVRatio = model.electrical.acVoltageV / DEFAULT_ELECTRICAL.acVoltageV;
    const dcVRatio = model.electrical.dcBusVoltageV / DEFAULT_ELECTRICAL.dcBusVoltageV;
    const statorVolRatio = (model.scaling.volumeRatios.statorTeeth + model.scaling.volumeRatios.statorYoke) * 0.5;
    const ironTotal = 330 * statorVolRatio * speedRatio ** 0.45 * acVRatio * dcVRatio ** 0.35 * STEELS[model.materials.steelId].ironLossRatio;
    return [
      600 * model.scaling.lossScaling.copperRatio20C,
      ironTotal * (200 / 330),
      ironTotal * (130 / 330),
      40 * speedRatio * rBridge,
      30 * model.scaling.volumeRatios.magnet * speedRatio ** 1.25 * Math.sqrt(model.scaling.lossScaling.currentRatio) * MAGNETS[model.materials.magnetId].eddyLossRatio * mShield,
    ];
  }
  const ironTotal = 330 * model.scaling.lossScaling.ironRatio;
  return [
    600 * model.scaling.lossScaling.copperRatio20C,
    ironTotal * (200 / 330),
    ironTotal * (130 / 330),
    40 * rBridge,
    30 * model.scaling.lossScaling.magnetEddyRatio * mShield,
  ];
}
export function computeEndWindingDynamics(
  materials: MaterialSelection,
  wireType: WireType = materials.wireType,
  coolingArchitecture: CoolingArchitecture = "water_jacket",
) {
  const process = INSULATIONS[materials.insulationId]; const wireFactor = WIRE_DEFINITIONS[wireType].hairpin ? 1.15 : 1;
  const fillFactor = 0.85 + 0.15 * (materials.slotFillFactor / DEFAULT_MATERIALS.slotFillFactor);
  const sprayFactor = coolingArchitecture === "oil_spray" ? 0.26 : coolingArchitecture === "hybrid_jacket_spray" ? 0.35 : 1;
  const steadyRisePerWattKW = 0.0295 * wireFactor * fillFactor * (1 - 0.75 * process.endWindingCoefficient) * sprayFactor; const localOverhangR = steadyRisePerWattKW / 0.28;
  const capacitanceJK = 360 * fillFactor * (1 + 0.3 * process.endWindingCoefficient); const minTau = coolingArchitecture === "water_jacket" ? 22 : 12;
  return {
    resistanceKPerW: steadyRisePerWattKW,
    steadyRisePerWattKW,
    localOverhangR,
    capacitanceJK,
    timeConstantS: Math.max(minTau, Math.min(60, localOverhangR * capacitanceJK)),
    maximumRiseK: 65,
  };
}
export function estimateEndWindingHotspotC(
  windingMeanC: number,
  windingLossW: number,
  materials: MaterialSelection,
  wireType: WireType = materials.wireType,
  coolingArchitecture: CoolingArchitecture = "water_jacket",
): number {
  const d = computeEndWindingDynamics(materials, wireType, coolingArchitecture); return windingMeanC + Math.min(d.maximumRiseK, windingLossW * d.steadyRisePerWattKW);
}
export function computeAxialThermalProfile(options: {
  readonly hotspotC: number; readonly endWindingRiseK: number; readonly deltaTK: number; readonly speedRpm: number; readonly torqueNm: number;
  readonly shaftDiameterMm: number; readonly wireType: WireType; readonly waterwayTopology: WaterwayConfig["topology"]; readonly coolingArchitecture: CoolingArchitecture;
}): AxialThermalProfile {
  const safeSpeed = Math.max(0, options.speedRpm); const safeTorque = Math.max(0, options.torqueNm); const omega = (2 * Math.PI * safeSpeed) / 60;
  const shaftRatio = Math.max(0.4, options.shaftDiameterMm / 34);
  const bearingFrictionW = omega * (0.032 * shaftRatio ** 2.2 * (safeSpeed / 3000) ** 0.65 + 0.00085 * safeTorque * shaftRatio);
  const streamSkewFactor = options.waterwayTopology === "axial_serpentine" ? 0.42 : 0.85;
  const sprayDamping = options.coolingArchitecture === "oil_spray" ? 0.48 : options.coolingArchitecture === "hybrid_jacket_spray" ? 0.6 : 1;
  const bearingSkewK = Math.min(9.5, bearingFrictionW * 0.055 * sprayDamping);
  const crownAsymmetryK = Math.max(0, options.endWindingRiseK) * (options.wireType === "hairpin_flat" ? 0.24 : 0.14) * sprayDamping;
  const axialSkewK = streamSkewFactor * Math.max(0, options.deltaTK) * sprayDamping + bearingSkewK + crownAsymmetryK;
  return { driveEndHotspotC: options.hotspotC + 0.5 * axialSkewK, nonDriveEndHotspotC: options.hotspotC - 0.5 * axialSkewK, axialSkewK, bearingFrictionW, hottestEnd: "DE" };
}
export function summarizeTransientPeaks(
  frames: readonly EngineeringFrame[],
  insulationRatedC: number,
  magnetRatedC: number,
): TransientPeakSummary {
  let peakHotspotC = -Infinity, peakHotspotTimeS = 0, peakMagnetC = -Infinity, peakMagnetTimeS = 0, peakTotalLossW = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i];
    if (f instanceof FastEngineeringFrame) {
      const d = f._ctx.data, b = f._idx * F_STRIDE; const hot = d[b] + d[b + 14]; const mag = d[b + 4]; const lossW = d[b + 7] + d[b + 8] + d[b + 9] + d[b + 10] + d[b + 11];
      if (hot > peakHotspotC) { peakHotspotC = hot; peakHotspotTimeS = f.timeSeconds; }
      if (mag > peakMagnetC) { peakMagnetC = mag; peakMagnetTimeS = f.timeSeconds; }
      if (lossW > peakTotalLossW) peakTotalLossW = lossW;
    } else {
      if (f.endWindingHotspotC > peakHotspotC) { peakHotspotC = f.endWindingHotspotC; peakHotspotTimeS = f.timeSeconds; }
      if (f.nodeTemperatures.magnet > peakMagnetC) { peakMagnetC = f.nodeTemperatures.magnet; peakMagnetTimeS = f.timeSeconds; }
      const lossW = f.heatSources.winding + f.heatSources.statorTeeth + f.heatSources.statorYoke + f.heatSources.rotorIron + f.heatSources.magnet;
      if (lossW > peakTotalLossW) peakTotalLossW = lossW;
    }
  }
  const safeHot = Number.isFinite(peakHotspotC) ? peakHotspotC : insulationRatedC; const safeMag = Number.isFinite(peakMagnetC) ? peakMagnetC : magnetRatedC;
  const minInsulationMarginC = insulationRatedC - safeHot; const minMagnetMarginC = magnetRatedC - safeMag;
  return { peakHotspotC: safeHot, peakHotspotTimeS, peakMagnetC: safeMag, peakMagnetTimeS, peakTotalLossW, minInsulationMarginC, minMagnetMarginC, s2Pass: minInsulationMarginC >= 0 && minMagnetMarginC >= 0 };
}
function precomputeSegmentRatios(model: PreparedModel): Float64Array {
  const ratios = new Float64Array(WATER_SEGMENT_COUNT); const fullDen = -Math.expm1(-model.uaEffective / model.capFlowWK);
  const singleSink = model.sprayConductance === 0 && model.shaftConductance === 0;
  for (let i = 0; i < WATER_SEGMENT_COUNT; i += 1) {
    const f = SEG_FRACS[i];
    ratios[i] = singleSink ? -Math.expm1((-model.uaEffective * f) / model.capFlowWK) : fullDen > 1e-12 ? -Math.expm1((-model.uaEffective * f) / model.capFlowWK) / fullDen : f;
  }
  return ratios;
}
function buildWaterSegmentsFast(inletC: number, spanK: number, ratios: Float64Array): WaterSegment[] {
  return [
    new SegRec(SEG_IDS[0], SEG_FRACS[0], inletC + spanK * ratios[0]),
    new SegRec(SEG_IDS[1], SEG_FRACS[1], inletC + spanK * ratios[1]),
    new SegRec(SEG_IDS[2], SEG_FRACS[2], inletC + spanK * ratios[2]),
    new SegRec(SEG_IDS[3], SEG_FRACS[3], inletC + spanK * ratios[3]),
    new SegRec(SEG_IDS[4], SEG_FRACS[4], inletC + spanK * ratios[4]),
    new SegRec(SEG_IDS[5], SEG_FRACS[5], inletC + spanK * ratios[5]),
    new SegRec(SEG_IDS[6], SEG_FRACS[6], inletC + spanK * ratios[6]),
    new SegRec(SEG_IDS[7], SEG_FRACS[7], inletC + spanK * ratios[7]),
  ];
}
function shouldUseLegacyBaseline(g: MotorGeometry, e: ElectricalConfig, c: EngineeringConfig, inletC: number): boolean {
  return geometryMatchesBaseline(g) && electricalMatchesBaseline(e) && isDefaultEngineeringConfig(c) && c.coolantId === "water" && sameNum(inletC, 35);
}
function solveEngineeringSteadyAdvanced(model: PreparedModel): EngineeringSteadyResult {
  const z = SCRATCH_Z; const tEnv = SCRATCH_TENV; const tVec = SCRATCH_TVEC;
  invertPassiveNetwork(
    model.g01, model.g12, model.g26, model.g13, model.g34, model.g25, model.g56,
    model.gAmb, model.waterConductance, model.sprayConductance, model.shaftConductance,
    model.inletC, model.ambientC, z, tEnv,
  ); const [dc20W, q1, q2, q3, q4] = computeBaseLosses(model); const isFem = model.config.lossMode === "fem_map";
  const acRatio20 = !isFem && WIRE_DEFINITIONS[model.materials.wireType].hairpin ? hairpinAcLossRatioAt20C(model.geometry.poles, model.electrical.speedRpm) : 0;
  const q0 = solveRank1Coupled(
    z, tEnv, dc20W, q1, q2, q3, q4,
    CONDUCTORS[model.materials.conductorId].alphaPerK,
    MAGNETS[model.materials.magnetId].alphaBrPerK,
    acRatio20,
    model.config.resistanceTemperatureFeedback,
    model.config.constantTorqueDemagnetizationCompensation,
    tVec,
  ); const f01 = model.g01 * (tVec[0] - tVec[1]); const f12 = model.g12 * (tVec[1] - tVec[2]); const f26 = model.g26 * (tVec[2] - tVec[6]);
  const f13 = model.g13 * (tVec[1] - tVec[3]); const f34 = model.g34 * (tVec[3] - tVec[4]); const f25 = model.g25 * (tVec[2] - tVec[5]);
  const f56 = model.g56 * (tVec[5] - tVec[6]); const airHeatW = model.gAmb * (tVec[5] - model.ambientC); const jacketHeatW = model.waterConductance * (tVec[6] - model.inletC);
  const sprayHeatW = model.sprayConductance * (tVec[0] - model.inletC); const shaftHeatW = model.shaftConductance * (tVec[3] - model.inletC);
  const waterHeatW = jacketHeatW + sprayHeatW + shaftHeatW;
  const residual = Math.max(
    Math.abs(q0 - f01 - sprayHeatW),
    Math.abs(q1 + f01 - f12 - f13),
    Math.abs(q2 + f12 - f26 - f25),
    Math.abs(q3 + f13 - f34 - shaftHeatW),
    Math.abs(q4 + f34),
    Math.abs(f25 - f56 - airHeatW),
    Math.abs(f26 + f56 - jacketHeatW),
  ); const totalLoss = q0 + q1 + q2 + q3 + q4;
  if (residual > RELATIVE_TOLERANCE * Math.max(1, totalLoss)) { throw new ThermalConvergenceError(`稳态节点残差 ${residual.toExponential(3)} W 超过 1e-8 相对门槛。`); }
  const deltaTK = waterHeatW / model.capFlowWK; const outletC = model.inletC + deltaTK; const singleSink = model.sprayConductance === 0 && model.shaftConductance === 0;
  const segRatios = precomputeSegmentRatios(model); const waterSegments = buildWaterSegmentsFast(model.inletC, singleSink ? tVec[6] - model.inletC : deltaTK, segRatios);
  const temperatures = new NodeVec(tVec[0], tVec[1], tVec[2], tVec[3], tVec[4], tVec[5], tVec[6]); const sources = new NodeVec(q0, q1, q2, q3, q4, 0, 0);
  const hotspot = estimateEndWindingHotspotC(tVec[0], q0, model.materials, model.materials.wireType, model.coolingArchitecture); const endRiseK = hotspot - tVec[0];
  const insulation = INSULATIONS[model.materials.insulationId]; const magnet = MAGNETS[model.materials.magnetId];
  return {
    nodeTemperatures: temperatures,
    heatSources: sources,
    conductances: {
      "winding-statorTeeth": model.g01,
      "statorTeeth-statorYoke": model.g12,
      "statorYoke-jacketWall": model.g26,
      "statorTeeth-rotorIron": model.g13,
      "rotorIron-magnet": model.g34,
      "statorYoke-housing": model.g25,
      "housing-jacketWall": model.g56,
      "housing-ambient": model.gAmb,
      "jacketWall-water": model.waterConductance,
    },
    inletC: model.inletC,
    outletC,
    deltaTK,
    waterHeatW,
    jacketHeatW,
    sprayHeatW,
    shaftHeatW,
    sprayConductanceWK: model.sprayConductance,
    shaftConductanceWK: model.shaftConductance,
    airHeatW,
    waterSegments,
    residualW: residual,
    totalLossW: totalLoss,
    windingLossW: q0,
    endWindingHotspotC: hotspot,
    endWindingRiseK: endRiseK,
    insulationMarginC: insulation.ratedTempC - hotspot,
    magnetMarginC: magnet.ratedTempC - tVec[4],
    magnetHcjMarginRatio: 1 + magnet.alphaHcjPerK * (tVec[4] - 20),
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    axialProfile: computeAxialThermalProfile({
      hotspotC: hotspot, endWindingRiseK: endRiseK, deltaTK,
      speedRpm: model.operatingSpeedRpm, torqueNm: model.operatingTorqueNm,
      shaftDiameterMm: model.geometry.shaftDiameterMm, wireType: model.materials.wireType,
      waterwayTopology: model.config.waterway.topology, coolingArchitecture: model.coolingArchitecture,
    }),
    modelLabel: "engineering",
  };
}
export interface FastSteadySample {
  readonly windingC: number; readonly statorYokeC: number; readonly magnetC: number; readonly hotspotC: number; readonly windingLossW: number;
}
export function createSteadySweepEvaluator(baseOptions: EngineeringSolveOptions) {
  const model = prepareModel(baseOptions, false, false); const z = new Float64Array(49); const tEnv = new Float64Array(7); const tVec = new Float64Array(7);
  const dynamics = computeEndWindingDynamics(model.materials, model.materials.wireType, model.coolingArchitecture);
  const alpha = CONDUCTORS[model.materials.conductorId].alphaPerK; const alphaBr = MAGNETS[model.materials.magnetId].alphaBrPerK;
  const steelRatio = STEELS[model.materials.steelId].ironLossRatio; const magnetEddy = MAGNETS[model.materials.magnetId].eddyLossRatio;
  const rBridge = model.rotorTopology === "ipm_v" ? 1.18 : 1; const mShield = model.rotorTopology === "ipm_v" ? 0.38 : 1; const isFem = model.config.lossMode === "fem_map";
  const isManual = model.config.lossMode === "manual"; const isHairpin = !isFem && WIRE_DEFINITIONS[model.materials.wireType].hairpin;
  const statorVolRatio = (model.scaling.volumeRatios.statorTeeth + model.scaling.volumeRatios.statorYoke) * 0.5;
  const baseRefCurrentRatio =
    model.electrical.phaseCurrentA !== DEFAULT_ELECTRICAL.phaseCurrentA
      ? model.electrical.phaseCurrentA / DEFAULT_ELECTRICAL.phaseCurrentA
      : model.electrical.ratedPowerKw !== DEFAULT_ELECTRICAL.ratedPowerKw ? model.electrical.ratedPowerKw / DEFAULT_ELECTRICAL.ratedPowerKw : 1;
  const copperUnitFactor =
    model.scaling.lossScaling.currentRatio > 0
      ? model.scaling.lossScaling.copperRatio20C / (model.scaling.lossScaling.currentRatio ** 2)
      : (model.electrical.phaseResistanceOhm / DEFAULT_ELECTRICAL.phaseResistanceOhm) * (DEFAULT_MATERIALS.slotFillFactor / model.materials.slotFillFactor);
  const baseAirGapFactor = (model.geometry.airGapMm / DEFAULT_GEOMETRY.airGapMm) / model.scaling.areaFactors.gapArea; let cachedNu = Number.NaN;
  const dGeom = deriveGeometry(model.geometry); const rotorRM = dGeom.rotorOuterRadiusMm * 0.001; const airGapM3 = (model.geometry.airGapMm * 0.001) ** 3;
  const taCoeff = ((2 * Math.PI) / 60) ** 2 * rotorRM * airGapM3 / 2.15e-5 ** 2;
  const ensureSpeedImpedance = (speedRpm: number) => {
    const ta = speedRpm * speedRpm * taCoeff; const nu = ta <= 1700 ? BASE_AIR_GAP_NUSSELT : ta <= 1e4 ? 0.128 * ta ** 0.367 : 0.409 * ta ** 0.241;
    if (nu === cachedNu) return; const g13 = (baseAirGapFactor * (BASE_AIR_GAP_NUSSELT / nu)) / 0.18;
    invertPassiveNetwork(
      model.g01, model.g12, model.g26, g13, model.g34, model.g25, model.g56,
      model.gAmb, model.waterConductance, model.sprayConductance, model.shaftConductance,
      model.inletC, model.ambientC, z, tEnv,
    ); cachedNu = nu;
  };
  return {
    hydraulics: model.hydraulics,
    flowLMin: model.flowLMin,
    evalS1Point(speedRpm: number, currentA: number, acVoltageV: number, torqueNm: number): FastSteadySample | null {
      try {
        ensureSpeedImpedance(speedRpm); const curRatio = baseRefCurrentRatio * (currentA / model.electrical.phaseCurrentA);
        let dc20W: number, q1: number, q2: number, q3: number, q4: number;
        if (isFem) {
          const f = interpolateFemLossMap(model.config.femLossMap ?? [], speedRpm, torqueNm);
          dc20W = f.winding; q1 = f.statorTeeth; q2 = f.statorYoke; q3 = f.rotorIron; q4 = f.magnet;
        } else if (isManual) {
          const m = model.config.manualLossesW; dc20W = m.winding * (currentA / model.electrical.phaseCurrentA) ** 2;
          q1 = m.statorTeeth; q2 = m.statorYoke; q3 = m.rotorIron; q4 = m.magnet;
        } else {
          const speedRatio = speedRpm / DEFAULT_ELECTRICAL.speedRpm; const acVRatio = acVoltageV / DEFAULT_ELECTRICAL.acVoltageV;
          const dcVRatio = model.electrical.dcBusVoltageV / DEFAULT_ELECTRICAL.dcBusVoltageV;
          const ironTotal = 330 * statorVolRatio * speedRatio ** 0.45 * acVRatio * dcVRatio ** 0.35 * steelRatio; dc20W = 600 * curRatio ** 2 * copperUnitFactor;
          q1 = ironTotal * (200 / 330); q2 = ironTotal * (130 / 330); q3 = 40 * speedRatio * rBridge;
          q4 = 30 * model.scaling.volumeRatios.magnet * speedRatio ** 1.25 * Math.sqrt(Math.max(0, curRatio)) * magnetEddy * mShield;
        }
        const acRatio20 = isHairpin ? hairpinAcLossRatioAt20C(model.geometry.poles, speedRpm) : 0;
        const q0 = solveRank1Coupled(
          z, tEnv, dc20W, q1, q2, q3, q4, alpha, alphaBr, acRatio20,
          model.config.resistanceTemperatureFeedback,
          model.config.constantTorqueDemagnetizationCompensation,
          tVec,
        ); const hotspotC = tVec[0] + Math.min(dynamics.maximumRiseK, q0 * dynamics.steadyRisePerWattKW);
        return { windingC: tVec[0], statorYokeC: tVec[2], magnetC: tVec[4], hotspotC, windingLossW: q0 };
      } catch (err) { if (err instanceof ThermalInputError || err instanceof ThermalConvergenceError || err instanceof RangeError) return null; throw err; }
    },
    evalResistanceScales(slotScale: number, contactScale: number): FastSteadySample | null {
      try {
        const g01 = (model.g01 * model.config.slotResistanceScale) / slotScale; const af = model.scaling.areaFactors;
        const r26 = 0.015 * (0.45 * (model.materials.interferenceGapMm / DEFAULT_MATERIALS.interferenceGapMm) * contactScale + 0.55 * af.yokeLog);
        invertPassiveNetwork(
          g01, model.g12, 1 / r26, model.g13, model.g34, model.g25, model.g56,
          model.gAmb, model.waterConductance, model.sprayConductance, model.shaftConductance,
          model.inletC, model.ambientC, z, tEnv,
        ); cachedNu = Number.NaN; const [dc20W, q1, q2, q3, q4] = computeBaseLosses(model);
        const acRatio20 = isHairpin ? hairpinAcLossRatioAt20C(model.geometry.poles, model.electrical.speedRpm) : 0;
        const q0 = solveRank1Coupled(
          z, tEnv, dc20W, q1, q2, q3, q4, alpha, alphaBr, acRatio20,
          model.config.resistanceTemperatureFeedback,
          model.config.constantTorqueDemagnetizationCompensation,
          tVec,
        ); const hotspotC = tVec[0] + Math.min(dynamics.maximumRiseK, q0 * dynamics.steadyRisePerWattKW);
        return { windingC: tVec[0], statorYokeC: tVec[2], magnetC: tVec[4], hotspotC, windingLossW: q0 };
      } catch (err) { if (err instanceof ThermalInputError || err instanceof ThermalConvergenceError || err instanceof RangeError) return null; throw err; }
    },
    evalBoundaryFlowInlet(flowOverrideLMin: number, inletOverrideC: number, useConfiguredPump = false): FastSteadySample | null {
      try {
        let hyd: HydraulicResult; let effFlow = flowOverrideLMin;
        if (useConfiguredPump && model.config.pumpId !== "manual") {
          const op = resolveOperatingHydraulics(model.geometry, model.config, inletOverrideC, flowOverrideLMin); hyd = op.hydraulics; effFlow = op.flowLMin;
        } else {
          const hGeo: HydraulicGeometry = {
            channelRadiusM: dGeom.channelCenterRadiusMm / 1000,
            coreLengthM: model.geometry.coreLengthMm / 1000,
            jacketThicknessM: model.geometry.jacketThicknessMm / 1000,
          }; hyd = computeHydraulics({ flowLMin: flowOverrideLMin, coolantId: model.config.coolantId, inletC: inletOverrideC, waterway: model.config.waterway, ...hGeo });
        }
        const cool = hyd.coolant; const capFlow = (cool.densityKgM3 * cool.specificHeatJKgK * effFlow) / 60000; const uaJ = 190 * (hyd.uaWK / DEFAULT_WATER_UA_REFERENCE);
        const uaSp = 68 * (effFlow / 4) ** 0.62 * (cool.thermalConductivityWmK / 0.139) ** 0.55 * (13.4e-3 / cool.viscosityPaS) ** 0.24 * model.scaling.areaFactors.slotPerimeter;
        const shShare = model.config.rotorShaftOilCooling ? 0.16 : 0; const outScale = 1 - shShare; let gW = 0, gSp = 0, gSh = 0;
        if (model.coolingArchitecture === "water_jacket") {
          const gJ = outScale * capFlow; gW = -gJ * Math.expm1(-uaJ / gJ);
        } else if (model.coolingArchitecture === "oil_spray") {
          const g1 = 0.78 * outScale * capFlow, g2 = 0.22 * outScale * capFlow; gSp = -g1 * Math.expm1(-uaSp / g1); gW = -g2 * Math.expm1(-(0.26 * uaSp) / g2);
        } else {
          const g1 = 0.68 * outScale * capFlow, g2 = 0.32 * outScale * capFlow; gW = -g1 * Math.expm1(-(0.82 * uaJ) / g1); gSp = -g2 * Math.expm1(-(0.58 * uaSp) / g2);
        }
        if (model.config.rotorShaftOilCooling) {
          const uaSh = 24 * (effFlow / 4) ** 0.58 * (cool.thermalConductivityWmK / 0.139) ** 0.5 * (13.4e-3 / cool.viscosityPaS) ** 0.2 * (model.geometry.shaftDiameterMm / 34) * (model.geometry.coreLengthMm / 130);
          const g3 = shShare * capFlow; gSh = -g3 * Math.expm1(-uaSh / g3);
        }
        invertPassiveNetwork(model.g01, model.g12, model.g26, model.g13, model.g34, model.g25, model.g56, model.gAmb, gW, gSp, gSh, inletOverrideC, model.ambientC, z, tEnv);
        cachedNu = Number.NaN; const [dc20W, q1, q2, q3, q4] = computeBaseLosses(model);
        const acRatio20 = isHairpin ? hairpinAcLossRatioAt20C(model.geometry.poles, model.electrical.speedRpm) : 0;
        const q0 = solveRank1Coupled(
          z, tEnv, dc20W, q1, q2, q3, q4, alpha, alphaBr, acRatio20,
          model.config.resistanceTemperatureFeedback, model.config.constantTorqueDemagnetizationCompensation, tVec,
        ); const hotspotC = tVec[0] + Math.min(dynamics.maximumRiseK, q0 * dynamics.steadyRisePerWattKW);
        return { windingC: tVec[0], statorYokeC: tVec[2], magnetC: tVec[4], hotspotC, windingLossW: q0 };
      } catch (err) { if (err instanceof ThermalInputError || err instanceof ThermalConvergenceError || err instanceof RangeError) return null; throw err; }
    },
  };
}
function solveEngineeringTransientAdvanced(model: PreparedModel, options: EngineeringSolveOptions): EngineeringTransientResult {
  const dtSeconds = options.dtSeconds ?? 0.5; const initialSolidC = options.initialSolidC ?? 35;
  if (dtSeconds !== 0.25 && dtSeconds !== 0.5) throw new ThermalInputError("dtSeconds 必须为 0.25 或 0.5。"); const stepCount = 1800 / dtSeconds;
  const dynamics = computeEndWindingDynamics(model.materials, model.materials.wireType, model.coolingArchitecture);
  const decay = 1 - Math.exp(-dtSeconds / dynamics.timeConstantS);
  const { g01, g12, g26, g13, g34, g25, g56, gAmb, waterConductance: gW, sprayConductance: gSp, shaftConductance: gSh, caps, inletC, ambientC, capFlowWK } = model;
  const invC0 = 1 / caps[0], invC1 = 1 / caps[1], invC2 = 1 / caps[2], invC3 = 1 / caps[3], invC4 = 1 / caps[4], invC5 = 1 / caps[5], invC6 = 1 / caps[6];
  const maxDiagRate = Math.max(
    (g01 + gSp) * invC0, (g01 + g12 + g13) * invC1, (g12 + g26 + g25) * invC2,
    (g13 + g34 + gSh) * invC3, g34 * invC4, (g25 + g56 + gAmb) * invC5, (g26 + g56 + gW) * invC6,
  ); const subSteps = Math.max(1, Math.ceil((dtSeconds * maxDiagRate) / 0.85)); const subDt = dtSeconds / subSteps; const profileId = model.config.missionProfileId;
  const activeDuty = profileId === "custom_csv" ? (model.config.customDutyCycle ?? parseDutyCycleCsv(SAMPLE_DUTY_CYCLE_CSV)) : undefined;
  const segments = MISSION_PROFILES[profileId].segments; const baseSpeedRpm = model.electrical.speedRpm;
  const baseTorqueNm = (9549.2966 * model.electrical.ratedPowerKw) / Math.max(1, baseSpeedRpm); const isFem = model.config.lossMode === "fem_map";
  const isHairpin = !isFem && WIRE_DEFINITIONS[model.materials.wireType].hairpin; const alpha = CONDUCTORS[model.materials.conductorId].alphaPerK;
  const alphaBr = MAGNETS[model.materials.magnetId].alphaBrPerK; const feedback = model.config.resistanceTemperatureFeedback;
  const demagComp = model.config.constantTorqueDemagnetizationCompensation; const [b0, b1, b2, b3, b4] = isFem ? [0, 0, 0, 0, 0] : computeBaseLosses(model);
  const ratedFem = isFem ? computeBaseLosses(model, model.operatingSpeedRpm, model.operatingTorqueNm) : null; const singleSink = gSp === 0 && gSh === 0;
  const segRatios = precomputeSegmentRatios(model); const isStdStep = profileId === "standard_step";
  const hasCustom = profileId === "custom_csv" && activeDuty !== undefined && activeDuty.length >= 2;
  let segCursor = 0, dutyCursor = 0; let curMult = 1, spdMult = 1, instRpm = baseSpeedRpm, instNm = baseTorqueNm, isHeatKind = isStdStep;
  if (isStdStep) { curMult = 0.6; instNm = baseTorqueNm * Math.sqrt(0.6); } else if (hasCustom) {
    instRpm = activeDuty![0].speedRpm; instNm = activeDuty![0].torqueNm;
    curMult = instNm / Math.max(0.1, baseTorqueNm); spdMult = instRpm / Math.max(1, baseSpeedRpm);
  } else {
    const s0 = segments[0]; curMult = s0.currentMultiplier; spdMult = s0.speedMultiplier ?? 1; instRpm = baseSpeedRpm * spdMult; instNm = baseTorqueNm * curMult;
  }
  let q0 = 0, q1 = 0, q2 = 0, q3 = 0, q4 = 0; let cachedLossKeySpd = Number.NaN, cachedLossKeyCur = Number.NaN, cachedLossKind = !isHeatKind;
  let cachedDc20 = 0, cachedAc20 = 0;
  let t0 = initialSolidC, t1 = initialSolidC, t2 = initialSolidC, t3 = initialSolidC, t4 = initialSolidC, t5 = initialSolidC, t6 = initialSolidC;
  {
    const tf = 1 + alpha * (t0 - 20); if (!Number.isFinite(tf) || tf <= 0) throw new ThermalInputError("导体电阻温漂因子非正，当前配置不可求解。");
    const dm = demagComp ? 1 / (1 + alphaBr * (t4 - 20)) : 1; if (!Number.isFinite(dm) || dm <= 0) throw new ThermalInputError("恒转矩退磁补流因子非正，当前磁钢/温度组合不可求解。");
    cachedLossKeySpd = instRpm; cachedLossKeyCur = curMult; cachedLossKind = isHeatKind;
    if (isFem) {
      if (isHeatKind && ratedFem) { cachedDc20 = ratedFem[0] * curMult; q1 = ratedFem[1] * curMult; q2 = ratedFem[2] * curMult; q3 = ratedFem[3] * curMult; q4 = ratedFem[4] * curMult; }
      else { const f = interpolateFemLossMap(model.config.femLossMap ?? [], instRpm, instNm); cachedDc20 = f.winding; q1 = f.statorTeeth; q2 = f.statorYoke; q3 = f.rotorIron; q4 = f.magnet; }
    } else {
      cachedDc20 = b0 * (isHeatKind ? curMult : curMult * curMult);
      cachedAc20 = isHairpin ? cachedDc20 * hairpinAcLossRatioAt20C(model.geometry.poles, Math.max(0, baseSpeedRpm * spdMult)) : 0;
      if (Math.abs(spdMult - 1) > 1e-12) {
        const mc = curMult < 2.2 ? curMult : 2.2, stS = spdMult ** 1.35 * (0.72 + 0.28 * mc);
        q1 = b1 * stS; q2 = b2 * stS; q3 = b3 * spdMult ** 1.4 * (0.65 + 0.35 * mc); q4 = b4 * spdMult ** 1.5 * (curMult > 0.2 ? curMult : 0.2);
      } else { q1 = b1 * curMult; q2 = b2 * curMult; q3 = b3 * curMult; q4 = b4 * curMult; }
    }
    q0 = dm * dm * (cachedDc20 * (feedback ? tf : 1) + (cachedAc20 > 0 ? cachedAc20 / tf : 0));
  }
  let hotspotRise = 0, inputJ = 0, waterJ = 0, airJ = 0; const totalFrames = stepCount + 1; const invDt = 1 / dtSeconds; const invCapFlow = 1 / capFlowWK;
  const slabData = new Float64Array(totalFrames * F_STRIDE);
  const initJacketW = gW * (t6 - inletC), initSprayW = gSp * (t0 - inletC), initShaftW = gSh * (t3 - inletC); const initWaterW = initJacketW + initSprayW + initShaftW;
  const initAirW = gAmb * (t5 - ambientC); const initStorage = new Float64Array([q0 - initSprayW, q1, q2, q3 - initShaftW, q4, -initAirW, -initJacketW]);
  const slabCtx: TransientSlabCtx = {
    data: slabData, initStorage, caps, dtSeconds, invDt, inletC, invCapFlow,
    gSp, gSh, singleSink, uaEffective: model.uaEffective, segRatios,
    shaftDiameterMm: model.geometry.shaftDiameterMm, wireType: model.materials.wireType,
    waterwayTopology: model.config.waterway.topology, coolingArchitecture: model.coolingArchitecture,
    profileId, activeDuty, baseSpeedRpm, baseTorqueNm,
  }; const frames = buildLazyFrames(totalFrames, slabCtx);
  slabData[0] = t0; slabData[1] = t1; slabData[2] = t2; slabData[3] = t3; slabData[4] = t4; slabData[5] = t5; slabData[6] = t6;
  slabData[7] = q0; slabData[8] = q1; slabData[9] = q2; slabData[10] = q3; slabData[11] = q4; slabData[12] = initWaterW; slabData[13] = initAirW; slabData[14] = 0;
  const LN2_OVER_10 = Math.LN2 * 0.1; const insRatedC = INSULATIONS[model.materials.insulationId].ratedTempC; const magRatedC = MAGNETS[model.materials.magnetId].ratedTempC;
  let afSum = 0; let prevAf = Math.exp((t0 - insRatedC) * LN2_OVER_10); let peakHotspotC = t0, peakHotspotTimeS = 0, peakMagnetC = t4, peakMagnetTimeS = 0;
  let peakTotalLossW = q0 + q1 + q2 + q3 + q4;
  const femMap = model.config.femLossMap ?? []; const poles = model.geometry.poles;
  for (let step = 1; step <= stepCount; step += 1) {
    const timeSeconds = step * dtSeconds; let stepInputJ = 0, stepWaterJ = 0, stepAirJ = 0;
    if (instRpm !== cachedLossKeySpd || curMult !== cachedLossKeyCur || isHeatKind !== cachedLossKind) {
      cachedLossKeySpd = instRpm; cachedLossKeyCur = curMult; cachedLossKind = isHeatKind;
      if (isFem) {
        if (isHeatKind && ratedFem) { cachedDc20 = ratedFem[0] * curMult; q1 = ratedFem[1] * curMult; q2 = ratedFem[2] * curMult; q3 = ratedFem[3] * curMult; q4 = ratedFem[4] * curMult; }
        else { const f = interpolateFemLossMap(femMap, instRpm, instNm); cachedDc20 = f.winding; q1 = f.statorTeeth; q2 = f.statorYoke; q3 = f.rotorIron; q4 = f.magnet; }
        cachedAc20 = 0;
      } else {
        cachedDc20 = b0 * (isHeatKind ? curMult : curMult * curMult);
        cachedAc20 = isHairpin ? cachedDc20 * hairpinAcLossRatioAt20C(poles, Math.max(0, baseSpeedRpm * spdMult)) : 0;
        if (Math.abs(spdMult - 1) > 1e-12) {
          const mc = curMult < 2.2 ? curMult : 2.2, stS = spdMult ** 1.35 * (0.72 + 0.28 * mc);
          q1 = b1 * stS; q2 = b2 * stS; q3 = b3 * spdMult ** 1.4 * (0.65 + 0.35 * mc); q4 = b4 * spdMult ** 1.5 * (curMult > 0.2 ? curMult : 0.2);
        } else { q1 = b1 * curMult; q2 = b2 * curMult; q3 = b3 * curMult; q4 = b4 * curMult; }
      }
    }
    const qFixed = q1 + q2 + q3 + q4;
    for (let sub = 0; sub < subSteps; sub += 1) {
      const tf = 1 + alpha * (t0 - 20); if (!Number.isFinite(tf) || tf <= 0) throw new ThermalInputError("导体电阻温漂因子非正，当前配置不可求解。");
      const dm = demagComp ? 1 / (1 + alphaBr * (t4 - 20)) : 1; if (!Number.isFinite(dm) || dm <= 0) throw new ThermalInputError("恒转矩退磁补流因子非正，当前磁钢/温度组合不可求解。");
      q0 = dm * dm * (cachedDc20 * (feedback ? tf : 1) + (cachedAc20 > 0 ? cachedAc20 / tf : 0));
      const f01 = g01 * (t0 - t1), f12 = g12 * (t1 - t2), f26 = g26 * (t2 - t6);
      const f13 = g13 * (t1 - t3), f34 = g34 * (t3 - t4), f25 = g25 * (t2 - t5), f56 = g56 * (t5 - t6); const airW = gAmb * (t5 - ambientC);
      const jacketW = gW * (t6 - inletC), sprayW = gSp * (t0 - inletC), shaftW = gSh * (t3 - inletC);
      t0 += subDt * (q0 - f01 - sprayW) * invC0; t1 += subDt * (q1 + f01 - f12 - f13) * invC1; t2 += subDt * (q2 + f12 - f26 - f25) * invC2;
      t3 += subDt * (q3 + f13 - f34 - shaftW) * invC3; t4 += subDt * (q4 + f34) * invC4; t5 += subDt * (f25 - f56 - airW) * invC5;
      t6 += subDt * (f26 + f56 - jacketW) * invC6; stepInputJ += (q0 + qFixed) * subDt; stepWaterJ += (jacketW + sprayW + shaftW) * subDt; stepAirJ += airW * subDt;
    }
    if (!Number.isFinite(t0 + t1 + t2 + t3 + t4 + t5 + t6)) throw new ThermalConvergenceError("瞬态/稳态温度出现非有限值。");
    if (t0 > RUNAWAY_C || t1 > RUNAWAY_C || t2 > RUNAWAY_C || t3 > RUNAWAY_C || t4 > RUNAWAY_C || t5 > RUNAWAY_C || t6 > RUNAWAY_C) {
      const arr = [t0, t1, t2, t3, t4, t5, t6]; const idx = arr.findIndex((v) => v > RUNAWAY_C);
      throw new ThermalInputError(`热失控：${NODE_LABELS[idx]}温度 ${arr[idx].toFixed(1)} ℃ 超过 600 ℃。`);
    }
    inputJ += stepInputJ; waterJ += stepWaterJ; airJ += stepAirJ; const waterHeatW = stepWaterJ * invDt; const airHeatW = stepAirJ * invDt;
    const targetRise = Math.min(dynamics.maximumRiseK, q0 * dynamics.steadyRisePerWattKW); hotspotRise += (targetRise - hotspotRise) * decay;
    const hotspotC = t0 + hotspotRise;
    if (isStdStep) {
      curMult = timeSeconds < 600 ? 0.6 : 1; instNm = baseTorqueNm * (curMult === 1 ? 1 : Math.sqrt(0.6));
    } else if (hasCustom) {
      const pts = activeDuty!;
      if (timeSeconds <= pts[0].timeS) { instRpm = pts[0].speedRpm; instNm = pts[0].torqueNm; }
      else if (timeSeconds >= pts[pts.length - 1].timeS) { instRpm = pts[pts.length - 1].speedRpm; instNm = pts[pts.length - 1].torqueNm; }
      else {
        while (dutyCursor < pts.length - 2 && timeSeconds > pts[dutyCursor + 1].timeS) dutyCursor += 1;
        const a = pts[dutyCursor], bPt = pts[dutyCursor + 1], r = bPt.timeS > a.timeS ? (timeSeconds - a.timeS) / (bPt.timeS - a.timeS) : 0;
        instRpm = a.speedRpm + r * (bPt.speedRpm - a.speedRpm); instNm = a.torqueNm + r * (bPt.torqueNm - a.torqueNm);
      }
      curMult = instNm / Math.max(0.1, baseTorqueNm); spdMult = instRpm / Math.max(1, baseSpeedRpm);
    } else {
      while (segCursor < segments.length - 1 && timeSeconds >= segments[segCursor].endS && !(timeSeconds === MISSION_DURATION_S && segments[segCursor].endS === MISSION_DURATION_S)) segCursor += 1;
      const seg = segments[segCursor]; curMult = seg.currentMultiplier; spdMult = seg.speedMultiplier ?? 1; instRpm = baseSpeedRpm * spdMult; instNm = baseTorqueNm * curMult;
    }
    const b = step * F_STRIDE;
    slabData[b] = t0; slabData[b + 1] = t1; slabData[b + 2] = t2; slabData[b + 3] = t3; slabData[b + 4] = t4; slabData[b + 5] = t5; slabData[b + 6] = t6;
    slabData[b + 7] = q0; slabData[b + 8] = q1; slabData[b + 9] = q2; slabData[b + 10] = q3; slabData[b + 11] = q4;
    slabData[b + 12] = waterHeatW; slabData[b + 13] = airHeatW; slabData[b + 14] = hotspotRise; const curAf = Math.exp((hotspotC - insRatedC) * LN2_OVER_10);
    afSum += (prevAf + curAf) * 0.5 * dtSeconds; prevAf = curAf; if (hotspotC > peakHotspotC) { peakHotspotC = hotspotC; peakHotspotTimeS = timeSeconds; }
    if (t4 > peakMagnetC) { peakMagnetC = t4; peakMagnetTimeS = timeSeconds; }
    const lossW = q0 + qFixed; if (lossW > peakTotalLossW) peakTotalLossW = lossW;
  }
  const storageJ =
    caps[0] * (t0 - initialSolidC) + caps[1] * (t1 - initialSolidC) + caps[2] * (t2 - initialSolidC) +
    caps[3] * (t3 - initialSolidC) + caps[4] * (t4 - initialSolidC) + caps[5] * (t5 - initialSolidC) + caps[6] * (t6 - initialSolidC);
  const residualJ = inputJ - waterJ - airJ - storageJ; const relativeResidual = inputJ > 1e-9 ? Math.abs(residualJ) / inputJ : Math.abs(residualJ);
  const energy: TransientEnergy = { inputJ, waterJ, airJ, storageJ, residualJ, relativeResidual };
  if (!Number.isFinite(relativeResidual) || relativeResidual >= 1e-8) { throw new ThermalConvergenceError(`瞬态累计能量相对残差 ${relativeResidual} 超过 1e-8。`); }
  const minInsulationMarginC = insRatedC - peakHotspotC; const minMagnetMarginC = magRatedC - peakMagnetC;
  const peakSummary: TransientPeakSummary = {
    peakHotspotC, peakHotspotTimeS, peakMagnetC, peakMagnetTimeS, peakTotalLossW,
    minInsulationMarginC, minMagnetMarginC, s2Pass: minInsulationMarginC >= 0 && minMagnetMarginC >= 0,
  };
  return {
    dtSeconds,
    durationSeconds: 1800,
    frameCount: totalFrames,
    frames,
    energy,
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    missionProfileId: profileId,
    insulationAging: {
      equivalentRatedHours: afSum / 3600,
      meanAcceleration: afSum / 1800,
      peakHotspotC,
    },
    peakSummary,
    modelLabel: "engineering",
    _slabCtx: slabCtx,
  } as EngineeringTransientResult;
}
function decorateSteady(result: ReturnType<typeof solveSteadyDirect>, model: PreparedModel): EngineeringSteadyResult {
  const hotspot = estimateEndWindingHotspotC(result.nodeTemperatures.winding, result.heatSources.winding, model.materials);
  const endRiseK = hotspot - result.nodeTemperatures.winding; const insulation = INSULATIONS[model.materials.insulationId]; const magnet = MAGNETS[model.materials.magnetId];
  return {
    ...result,
    windingLossW: result.heatSources.winding,
    endWindingHotspotC: hotspot,
    endWindingRiseK: endRiseK,
    insulationMarginC: insulation.ratedTempC - hotspot,
    magnetMarginC: magnet.ratedTempC - result.nodeTemperatures.magnet,
    magnetHcjMarginRatio: 1 + magnet.alphaHcjPerK * (result.nodeTemperatures.magnet - 20),
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    axialProfile: computeAxialThermalProfile({
      hotspotC: hotspot, endWindingRiseK: endRiseK, deltaTK: result.deltaTK,
      speedRpm: model.operatingSpeedRpm, torqueNm: model.operatingTorqueNm,
      shaftDiameterMm: model.geometry.shaftDiameterMm, wireType: model.materials.wireType,
      waterwayTopology: model.config.waterway.topology, coolingArchitecture: model.coolingArchitecture,
    }),
    modelLabel: "baseline",
  };
}
function decorateTransient(result: ReturnType<typeof solveTransientDirect>, model: PreparedModel): EngineeringTransientResult {
  const dynamics = computeEndWindingDynamics(model.materials); const decay = 1 - Math.exp(-result.dtSeconds / dynamics.timeConstantS);
  const ins = INSULATIONS[model.materials.insulationId]; const mag = MAGNETS[model.materials.magnetId]; let hotspotRise = 0;
  const frames: EngineeringFrame[] = result.frames.map((frame) => {
    const targetRise = Math.min(dynamics.maximumRiseK, frame.heatSources.winding * dynamics.steadyRisePerWattKW); hotspotRise += (targetRise - hotspotRise) * decay;
    const hotspotC = frame.nodeTemperatures.winding + hotspotRise; const scale = frame.timeSeconds < 600 ? 0.6 : 1;
    return {
      ...frame,
      windingLossW: frame.heatSources.winding,
      endWindingHotspotC: hotspotC,
      endWindingRiseK: hotspotRise,
      effectiveUaWK: model.uaEffective,
      instantSpeedRpm: model.operatingSpeedRpm,
      instantTorqueNm: model.operatingTorqueNm * Math.sqrt(scale),
      loadMultiplier: scale,
      axialProfile: computeAxialThermalProfile({
        hotspotC, endWindingRiseK: hotspotRise, deltaTK: frame.deltaTK,
        speedRpm: model.operatingSpeedRpm, torqueNm: model.operatingTorqueNm * Math.sqrt(scale),
        shaftDiameterMm: model.geometry.shaftDiameterMm, wireType: model.materials.wireType,
        waterwayTopology: model.config.waterway.topology, coolingArchitecture: model.coolingArchitecture,
      }),
      modelLabel: "baseline",
    };
  });
  return {
    dtSeconds: result.dtSeconds,
    durationSeconds: result.durationSeconds,
    frameCount: result.frameCount,
    frames,
    energy: result.energy,
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    missionProfileId: "standard_step",
    insulationAging: integrateInsulationAging(frames, ins.ratedTempC),
    peakSummary: summarizeTransientPeaks(frames, ins.ratedTempC, mag.ratedTempC),
    modelLabel: "baseline",
  };
}
export function solveEngineeringSteadySummary(options: EngineeringSolveOptions): {
  endWindingHotspotC: number; magnetC: number; magnetMarginC: number; hydraulics: HydraulicResult;
} {
  const model = prepareModel(options, Boolean(options.skipValidation), false);
  if (shouldUseLegacyBaseline(model.geometry, model.electrical, model.config, model.inletC)) {
    const r = decorateSteady(solveSteadyDirect({ flowLMin: model.flowLMin, inletC: model.inletC, ambientC: model.ambientC }), model);
    return { endWindingHotspotC: r.endWindingHotspotC, magnetC: r.nodeTemperatures.magnet, magnetMarginC: r.magnetMarginC, hydraulics: r.hydraulics };
  }
  const z = SCRATCH_Z, tEnv = SCRATCH_TENV, tVec = SCRATCH_TVEC;
  invertPassiveNetwork(
    model.g01, model.g12, model.g26, model.g13, model.g34, model.g25, model.g56,
    model.gAmb, model.waterConductance, model.sprayConductance, model.shaftConductance,
    model.inletC, model.ambientC, z, tEnv,
  ); const [dc20W, q1, q2, q3, q4] = computeBaseLosses(model);
  const acRatio20 = model.config.lossMode !== "fem_map" && WIRE_DEFINITIONS[model.materials.wireType].hairpin
    ? hairpinAcLossRatioAt20C(model.geometry.poles, model.electrical.speedRpm)
    : 0;
  const q0 = solveRank1Coupled(
    z, tEnv, dc20W, q1, q2, q3, q4,
    CONDUCTORS[model.materials.conductorId].alphaPerK,
    MAGNETS[model.materials.magnetId].alphaBrPerK,
    acRatio20,
    model.config.resistanceTemperatureFeedback,
    model.config.constantTorqueDemagnetizationCompensation,
    tVec,
  ); const hotspot = estimateEndWindingHotspotC(tVec[0], q0, model.materials, model.materials.wireType, model.coolingArchitecture);
  return { endWindingHotspotC: hotspot, magnetC: tVec[4], magnetMarginC: MAGNETS[model.materials.magnetId].ratedTempC - tVec[4], hydraulics: model.hydraulics };
}
export function solveEngineeringSteady(options: EngineeringSolveOptions = {}): EngineeringSteadyResult {
  const model = prepareModel(options, Boolean(options.skipValidation || options.precomputedHydraulics), false);
  if (shouldUseLegacyBaseline(model.geometry, model.electrical, model.config, model.inletC)) {
    return decorateSteady(solveSteadyDirect({ flowLMin: model.flowLMin, inletC: model.inletC, ambientC: model.ambientC }), model);
  }
  return solveEngineeringSteadyAdvanced(model);
}
export function solveEngineeringTransient(options: EngineeringSolveOptions = {}): EngineeringTransientResult {
  const model = prepareModel(options, Boolean(options.skipValidation || options.precomputedHydraulics));
  if (shouldUseLegacyBaseline(model.geometry, model.electrical, model.config, model.inletC)) {
    return decorateTransient(
      solveTransientDirect({ flowLMin: model.flowLMin, inletC: model.inletC, ambientC: model.ambientC, initialSolidC: options.initialSolidC, dtSeconds: options.dtSeconds }),
      model,
    );
  }
  return solveEngineeringTransientAdvanced(model, options);
}
export function solveEngineeringExperiment(options: EngineeringSolveOptions = {}): EngineeringExperimentResult {
  validateOptions(options); const geometry = options.geometry ?? DEFAULT_GEOMETRY; const config = options.config ?? DEFAULT_ENGINEERING_CONFIG;
  const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC; const requestedFlow = options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  const precomputedHydraulics = resolveOperatingHydraulics(geometry, config, inletC, requestedFlow); const shared = { ...options, precomputedHydraulics };
  return { steady: solveEngineeringSteady(shared), transient: solveEngineeringTransient(shared) };
}
