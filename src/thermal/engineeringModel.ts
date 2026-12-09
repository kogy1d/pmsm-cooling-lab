import {
  AMBIENT_RESISTANCE_K_PER_W,
  DEFAULT_BOUNDARY_CONDITIONS,
  DEFAULT_THERMAL_CONFIG,
  NODE_DEFINITIONS,
  THERMAL_LINKS,
  WATER_SEGMENT_COUNT,
} from "./baseline";
import { getCoolantProperties, type CoolantId } from "./coolantProps";
import { ThermalConvergenceError, ThermalInputError } from "./errors";
import {
  computeHydraulics,
  DEFAULT_WATERWAY,
  PUMP_CURVES,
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
} from "./materials";
import {
  computeGeometryElectricalScaling,
  type GeometryScaleResult,
} from "./scaling";
import {
  interpolateFemLossMap,
  validateFemLossMap,
  type FemLossPoint,
} from "./femLossMap";
import {
  evaluateMissionInstant,
  integrateInsulationAging,
  MISSION_PROFILES,
  parseDutyCycleCsv,
  SAMPLE_DUTY_CYCLE_CSV,
  validateDutyCycle,
  type DutyCyclePoint,
  type MissionProfileId,
} from "./mission";
import {
  solveLinearSystemPartialPivot,
  solveSteadyDirect,
  solveTransientDirect,
} from "./solver";
import type {
  AxialThermalProfile,
  EngineeringExperimentResult,
  EngineeringFrame,
  EngineeringSteadyResult,
  EngineeringTransientResult,
  NodeHeatSources,
  NodeId,
  NodeTemperatures,
  SolveTransientDirectOptions,
  ThermalFrame,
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

export type {
  EngineeringExperimentResult,
  EngineeringFrame,
  EngineeringSteadyResult,
  EngineeringTransientResult,
} from "./types";

export type ManualLossNodeId =
  "winding" | "statorTeeth" | "statorYoke" | "rotorIron" | "magnet";
export type LossMode = "inferred" | "manual" | "fem_map";
export type LossModel = "standard" | "s1_map";
export type RotorTopology = "spm" | "ipm_v";
export type CoolingArchitecture =
  | "water_jacket"
  | "oil_spray"
  | "hybrid_jacket_spray";
export type { DutyCyclePoint, MissionProfileId } from "./mission";
export type { FemLossPoint } from "./femLossMap";

export const ROTOR_TOPOLOGY_LABELS: Readonly<Record<RotorTopology, string>> =
  Object.freeze({
    spm: "SPM 表贴式永磁转子",
    ipm_v: "IPM 车规内置 V 型永磁转子",
  });

export const COOLING_ARCHITECTURE_LABELS: Readonly<
  Record<CoolingArchitecture, string>
> = Object.freeze({
  water_jacket: "机壳水套间接冷却",
  oil_spray: "端部喷油直冷（Oil Spray）",
  hybrid_jacket_spray: "水套 + 端部喷油复合直冷",
});

export interface EngineeringConfig {
  readonly materials: MaterialSelection;
  readonly waterway: WaterwayConfig;
  readonly coolantId: CoolantId;
  readonly pumpId: PumpId;
  readonly lossMode: LossMode;
  readonly manualLossesW: Readonly<Record<ManualLossNodeId, number>>;
  readonly resistanceTemperatureFeedback: boolean;
  readonly constantTorqueDemagnetizationCompensation: boolean;
  readonly absolutePressureBar: 1 | 1.5 | 2.2;
  readonly slotResistanceScale: number;
  readonly contactResistanceScale: number;
  readonly missionProfileId: MissionProfileId;
  readonly lossModel: LossModel;
  readonly rotorTopology?: RotorTopology;
  readonly coolingArchitecture?: CoolingArchitecture;
  readonly rotorShaftOilCooling?: boolean;
  readonly femLossMap?: readonly FemLossPoint[];
  readonly customDutyCycle?: readonly DutyCyclePoint[];
}

export const DEFAULT_MANUAL_LOSSES: Readonly<Record<ManualLossNodeId, number>> =
  Object.freeze({
    winding: 600,
    statorTeeth: 200,
    statorYoke: 130,
    rotorIron: 40,
    magnet: 30,
  });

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
  readonly flowLMin?: number;
  readonly inletC?: number;
  readonly ambientC?: number;
  readonly initialSolidC?: number;
  readonly dtSeconds?: number;
  readonly geometry?: MotorGeometry;
  readonly electrical?: ElectricalConfig;
  readonly config?: EngineeringConfig;
  readonly operatingSpeedRpm?: number;
  readonly operatingTorqueNm?: number;
}

export function resolveRotorTopology(
  config?: Pick<EngineeringConfig, "rotorTopology">,
): RotorTopology {
  return config?.rotorTopology ?? "spm";
}

export function resolveCoolingArchitecture(
  config?: Pick<EngineeringConfig, "coolingArchitecture">,
): CoolingArchitecture {
  return config?.coolingArchitecture ?? "water_jacket";
}

interface PreparedModel {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  config: EngineeringConfig;
  materials: MaterialSelection;
  rotorTopology: RotorTopology;
  coolingArchitecture: CoolingArchitecture;
  inletC: number;
  ambientC: number;
  flowLMin: number;
  operatingSpeedRpm: number;
  operatingTorqueNm: number;
  hydraulics: HydraulicResult;
  uaEffective: number;
  waterConductance: number;
  sprayConductance: number;
  shaftConductance: number;
  scaling: GeometryScaleResult;
  capacities: Readonly<Record<NodeId, number>>;
  links: Readonly<
    Record<string, { nodeA: NodeId; nodeB: NodeId; resistanceKPerW: number }>
  >;
  housingAmbientResistanceKPerW: number;
}

const NODE_INDEX = Object.freeze(
  Object.fromEntries(
    NODE_DEFINITIONS.map((node, index) => [node.id, index]),
  ) as Record<NodeId, number>,
);
const RELATIVE_TOLERANCE = 1e-10;
const RUNAWAY_TEMPERATURE_C = 600;

/** Raw hydraulic UA anchor for default geometry, water, 6-turn single helix at 4 L/min. */
export const DEFAULT_WATER_UA_REFERENCE = computeHydraulics({
  channelRadiusM: deriveGeometry(DEFAULT_GEOMETRY).channelCenterRadiusMm / 1000,
  coreLengthM: DEFAULT_GEOMETRY.coreLengthMm / 1000,
  jacketThicknessM: DEFAULT_GEOMETRY.jacketThicknessMm / 1000,
  flowLMin: 4,
  coolantId: "water",
  inletC: 35,
  waterway: DEFAULT_WATERWAY,
}).uaWK;

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-12;
}

export function isDefaultEngineeringConfig(config: EngineeringConfig): boolean {
  return (
    config.materials.conductorId === DEFAULT_MATERIALS.conductorId &&
    config.materials.wireType === DEFAULT_MATERIALS.wireType &&
    config.materials.insulationId === DEFAULT_MATERIALS.insulationId &&
    config.materials.steelId === DEFAULT_MATERIALS.steelId &&
    config.materials.magnetId === DEFAULT_MATERIALS.magnetId &&
    config.materials.housingId === DEFAULT_MATERIALS.housingId &&
    sameNumber(
      config.materials.slotFillFactor,
      DEFAULT_MATERIALS.slotFillFactor,
    ) &&
    sameNumber(
      config.materials.interferenceGapMm,
      DEFAULT_MATERIALS.interferenceGapMm,
    ) &&
    config.waterway.topology === DEFAULT_WATERWAY.topology &&
    config.waterway.turns === DEFAULT_WATERWAY.turns &&
    sameNumber(config.waterway.widthRatio, DEFAULT_WATERWAY.widthRatio) &&
    config.waterway.parallelPaths === DEFAULT_WATERWAY.parallelPaths &&
    config.coolantId === "water" &&
    config.pumpId === "manual" &&
    config.lossMode === "inferred" &&
    (Object.keys(DEFAULT_MANUAL_LOSSES) as ManualLossNodeId[]).every((node) =>
      sameNumber(config.manualLossesW[node], DEFAULT_MANUAL_LOSSES[node]),
    ) &&
    config.resistanceTemperatureFeedback === false &&
    config.constantTorqueDemagnetizationCompensation === false &&
    config.absolutePressureBar === 1.5 &&
    sameNumber(config.slotResistanceScale, 1) &&
    sameNumber(config.contactResistanceScale, 1) &&
    config.missionProfileId === "standard_step" &&
    config.lossModel === "standard" &&
    resolveRotorTopology(config) === "spm" &&
    resolveCoolingArchitecture(config) === "water_jacket" &&
    !config.rotorShaftOilCooling &&
    !config.femLossMap &&
    !config.customDutyCycle
  );
}

export function buildEngineeringInputKey(
  geometry: MotorGeometry,
  electrical: ElectricalConfig,
  config: EngineeringConfig,
  boundary: BoundaryConditions,
  flowLMin: number,
): string {
  return JSON.stringify({
    schema: "engineering-input-v1",
    geometry,
    electrical,
    config,
    boundary,
    flowLMin,
  });
}

function validateOptions(options: EngineeringSolveOptions): void {
  const geometry = options.geometry ?? DEFAULT_GEOMETRY;
  const electrical = options.electrical ?? DEFAULT_ELECTRICAL;
  const config = options.config ?? DEFAULT_ENGINEERING_CONFIG;
  const flowLMin =
    options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC;
  const ambientC = options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC;
  const boundaryErrors = validateBoundaries({ inletC, ambientC });
  const flowError = validateFlow(flowLMin);
  const materialErrors = validateMaterials(config.materials);
  const waterwayErrors = validateWaterway(config.waterway);
  const geometryErrors = validateGeometry(geometry);
  const electricalErrors = validateElectrical(electrical);
  const manualErrors: Record<string, string> = {};
  if (config.lossMode === "manual") {
    for (const node of Object.keys(
      DEFAULT_MANUAL_LOSSES,
    ) as ManualLossNodeId[]) {
      const value = config.manualLossesW[node];
      if (!Number.isFinite(value) || value < 0)
        manualErrors[node] = "手动损耗必须是非负有限数";
    }
  }
  const firstError = [
    ...Object.values(geometryErrors),
    ...Object.values(electricalErrors),
    ...Object.values(boundaryErrors),
    flowError,
    ...Object.values(materialErrors),
    ...Object.values(waterwayErrors),
    ...Object.values(manualErrors),
  ].find(Boolean);
  if (firstError) throw new ThermalInputError(String(firstError));
  if (
    config.lossMode !== "inferred" &&
    config.lossMode !== "manual" &&
    config.lossMode !== "fem_map"
  ) {
    throw new ThermalInputError("不支持的损耗模式。");
  }
  if (config.lossMode === "fem_map") {
    validateFemLossMap(config.femLossMap ?? []);
  }
  if (![1, 1.5, 2.2].includes(config.absolutePressureBar))
    throw new ThermalInputError("绝对压力必须为 1.0 / 1.5 / 2.2 bar。");
  if (
    !Number.isFinite(config.slotResistanceScale) ||
    config.slotResistanceScale <= 0
  )
    throw new ThermalInputError("槽绝缘热阻倍率必须为正数。");
  if (
    !Number.isFinite(config.contactResistanceScale) ||
    config.contactResistanceScale <= 0
  )
    throw new ThermalInputError("接触热阻倍率必须为正数。");
  if (!Object.prototype.hasOwnProperty.call(MISSION_PROFILES, config.missionProfileId))
    throw new ThermalInputError("不支持的任务剖面。");
  if (config.customDutyCycle !== undefined) {
    validateDutyCycle(config.customDutyCycle);
  }
  if (config.lossModel !== "standard" && config.lossModel !== "s1_map")
    throw new ThermalInputError("不支持的损耗模型。");
  const rotorTopology = resolveRotorTopology(config);
  if (rotorTopology !== "spm" && rotorTopology !== "ipm_v")
    throw new ThermalInputError("不支持的转子磁路拓扑。");
  const coolingArchitecture = resolveCoolingArchitecture(config);
  if (
    !["water_jacket", "oil_spray", "hybrid_jacket_spray"].includes(
      coolingArchitecture,
    )
  )
    throw new ThermalInputError("不支持的冷却架构。");
  getCoolantProperties(config.coolantId, inletC);
}

function shouldUseLegacyBaseline(
  geometry: MotorGeometry,
  electrical: ElectricalConfig,
  config: EngineeringConfig,
  inletC: number,
): boolean {
  return (
    geometryMatchesBaseline(geometry) &&
    electricalMatchesBaseline(electrical) &&
    isDefaultEngineeringConfig(config) &&
    config.coolantId === "water" &&
    sameNumber(inletC, 35)
  );
}

function hydraulicGeometry(geometry: MotorGeometry): HydraulicGeometry {
  const d = deriveGeometry(geometry);
  return {
    channelRadiusM: d.channelCenterRadiusMm / 1000,
    coreLengthM: geometry.coreLengthMm / 1000,
    jacketThicknessM: geometry.jacketThicknessMm / 1000,
  };
}

function prepareModel(options: EngineeringSolveOptions): PreparedModel {
  validateOptions(options);
  const geometry = { ...(options.geometry ?? DEFAULT_GEOMETRY) };
  const electrical = { ...(options.electrical ?? DEFAULT_ELECTRICAL) };
  const config: EngineeringConfig = {
    ...(options.config ?? DEFAULT_ENGINEERING_CONFIG),
    materials: { ...(options.config?.materials ?? DEFAULT_MATERIALS) },
    waterway: { ...(options.config?.waterway ?? DEFAULT_WATERWAY) },
    manualLossesW: {
      ...(options.config?.manualLossesW ?? DEFAULT_MANUAL_LOSSES),
    },
  };
  const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC;
  const ambientC = options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC;
  const requestedFlow =
    options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  const geometryForHydraulics = hydraulicGeometry(geometry);
  const operating =
    config.pumpId === "manual"
      ? {
          flowLMin: requestedFlow,
          hydraulics: computeHydraulics({
            flowLMin: requestedFlow,
            coolantId: config.coolantId,
            inletC,
            waterway: config.waterway,
            ...geometryForHydraulics,
          }),
        }
      : solvePumpOperatingPoint({
          pumpId: config.pumpId,
          coolantId: config.coolantId,
          inletC,
          waterway: config.waterway,
          geometry: geometryForHydraulics,
        });
  const scaling = computeGeometryElectricalScaling({
    geometry,
    electrical,
    materials: config.materials,
  });
  const rotorTopology = resolveRotorTopology(config);
  const coolingArchitecture = resolveCoolingArchitecture(config);
  const capacityFlowWPerK =
    (operating.hydraulics.coolant.densityKgM3 *
      operating.hydraulics.coolant.specificHeatJKgK *
      operating.flowLMin) /
    60000;
  const uaJacketRaw =
    190 * (operating.hydraulics.uaWK / DEFAULT_WATER_UA_REFERENCE);
  const coolant = operating.hydraulics.coolant;
  const uaSprayRaw =
    68 *
    (operating.flowLMin / 4) ** 0.62 *
    (coolant.thermalConductivityWmK / 0.139) ** 0.55 *
    (13.4e-3 / coolant.viscosityPaS) ** 0.24 *
    scaling.areaFactors.slotPerimeter;
  let uaEffective = uaJacketRaw;
  let waterConductance =
    -capacityFlowWPerK * Math.expm1(-uaJacketRaw / capacityFlowWPerK);
  let sprayConductance = 0;
  let shaftConductance = 0;
  if (coolingArchitecture === "oil_spray") {
    const gSpray = 0.78 * capacityFlowWPerK;
    const gSplash = 0.22 * capacityFlowWPerK;
    const uaSplash = 0.26 * uaSprayRaw;
    sprayConductance = -gSpray * Math.expm1(-uaSprayRaw / gSpray);
    waterConductance = -gSplash * Math.expm1(-uaSplash / gSplash);
    uaEffective = uaSprayRaw + uaSplash;
  } else if (coolingArchitecture === "hybrid_jacket_spray") {
    const gJacket = 0.68 * capacityFlowWPerK;
    const gSpray = 0.32 * capacityFlowWPerK;
    const uaJacketSplit = 0.82 * uaJacketRaw;
    const uaSpraySplit = 0.58 * uaSprayRaw;
    waterConductance = -gJacket * Math.expm1(-uaJacketSplit / gJacket);
    sprayConductance = -gSpray * Math.expm1(-uaSpraySplit / gSpray);
    uaEffective = uaJacketSplit + uaSpraySplit;
  }
  if (config.rotorShaftOilCooling) {
    const uaShaftRaw =
      24 *
      (operating.flowLMin / 4) ** 0.58 *
      (coolant.thermalConductivityWmK / 0.139) ** 0.5 *
      (13.4e-3 / coolant.viscosityPaS) ** 0.2 *
      (geometry.shaftDiameterMm / 34) *
      (geometry.coreLengthMm / 130);
    const gShaft = 0.18 * capacityFlowWPerK;
    shaftConductance = -gShaft * Math.expm1(-uaShaftRaw / gShaft);
    uaEffective += uaShaftRaw;
  }
  const operatingSpeedRpm = options.operatingSpeedRpm ?? electrical.speedRpm;
  const operatingTorqueNm =
    options.operatingTorqueNm ??
    (9549.2966 * electrical.ratedPowerKw) / Math.max(1, electrical.speedRpm);
  const conductor = CONDUCTORS[config.materials.conductorId];
  const defaultConductor = CONDUCTORS.cu_t2;
  const capacities = Object.fromEntries(
    NODE_DEFINITIONS.map((node) => {
      const materialVolumeCapacityFactor =
        node.id === "winding"
          ? (conductor.densityKgM3 * conductor.specificHeatJKgK) /
            (defaultConductor.densityKgM3 * defaultConductor.specificHeatJKgK)
          : rotorTopology === "ipm_v" && node.id === "rotorIron"
            ? 1.06
            : rotorTopology === "ipm_v" && node.id === "magnet"
              ? 1.08
              : 1;
      return [
        node.id,
        node.heatCapacityJPerK *
          scaling.volumeRatios[node.id] *
          materialVolumeCapacityFactor,
      ];
    }),
  ) as Record<NodeId, number>;

  const defaultInsulationK = effectiveInsulationK(DEFAULT_MATERIALS);
  const insulationK = effectiveInsulationK(config.materials);
  const insulation = INSULATIONS[config.materials.insulationId];
  const defaultInsulation = INSULATIONS.nomex_varnish;
  const wire = WIRE_DEFINITIONS[config.materials.wireType];
  const insulationFactor =
    (insulation.paperThicknessMm / defaultInsulation.paperThicknessMm) *
    (defaultInsulationK / insulationK);
  const housing = HOUSINGS[config.materials.housingId];
  const defaultHousing = HOUSINGS.al_6061;
  const links: PreparedModel["links"] = {
    "winding-statorTeeth": {
      nodeA: "winding",
      nodeB: "statorTeeth",
      resistanceKPerW:
        (0.072 *
          insulationFactor *
          wire.slotResistanceFactor *
          config.slotResistanceScale) /
        scaling.areaFactors.slotPerimeter,
    },
    "statorTeeth-statorYoke": {
      nodeA: "statorTeeth",
      nodeB: "statorYoke",
      resistanceKPerW: 0.015 / scaling.areaFactors.toothConduction,
    },
    "statorYoke-jacketWall": {
      nodeA: "statorYoke",
      nodeB: "jacketWall",
      resistanceKPerW:
        0.015 *
        (0.45 *
          (config.materials.interferenceGapMm /
            DEFAULT_MATERIALS.interferenceGapMm) *
          config.contactResistanceScale +
          0.55 * scaling.areaFactors.yokeLog),
    },
    "statorTeeth-rotorIron": {
      nodeA: "statorTeeth",
      nodeB: "rotorIron",
      resistanceKPerW: 0.18 / scaling.airGap.resistanceFactor,
    },
    "rotorIron-magnet": {
      nodeA: "rotorIron",
      nodeB: "magnet",
      resistanceKPerW:
        ((rotorTopology === "ipm_v" ? 0.74 : 1) * 0.14) /
        scaling.areaFactors.magnetContact,
    },
    "statorYoke-housing": {
      nodeA: "statorYoke",
      nodeB: "housing",
      resistanceKPerW: 0.12 / scaling.areaFactors.jacketContact,
    },
    "housing-jacketWall": {
      nodeA: "housing",
      nodeB: "jacketWall",
      resistanceKPerW:
        0.1 *
        (defaultHousing.thermalConductivityWmK /
          housing.thermalConductivityWmK),
    },
  };

  return {
    geometry,
    electrical,
    config,
    materials: config.materials,
    rotorTopology,
    coolingArchitecture,
    inletC,
    ambientC,
    flowLMin: operating.flowLMin,
    operatingSpeedRpm,
    operatingTorqueNm,
    hydraulics: operating.hydraulics,
    uaEffective,
    waterConductance,
    sprayConductance,
    shaftConductance,
    scaling,
    capacities,
    links,
    housingAmbientResistanceKPerW:
      AMBIENT_RESISTANCE_K_PER_W / scaling.areaFactors.housingExternal,
  };
}

function baseLosses(
  model: PreparedModel,
  querySpeedRpm = model.operatingSpeedRpm,
  queryTorqueNm = model.operatingTorqueNm,
): NodeHeatSources {
  const rotorBridgeFactor = model.rotorTopology === "ipm_v" ? 1.18 : 1;
  const magnetShieldFactor = model.rotorTopology === "ipm_v" ? 0.38 : 1;
  if (model.config.lossMode === "fem_map") {
    const fem = interpolateFemLossMap(
      model.config.femLossMap ?? [],
      querySpeedRpm,
      queryTorqueNm,
    );
    return {
      winding: fem.winding,
      statorTeeth: fem.statorTeeth,
      statorYoke: fem.statorYoke,
      rotorIron: fem.rotorIron,
      magnet: fem.magnet,
      housing: 0,
      jacketWall: 0,
    };
  }
  if (model.config.lossMode === "manual") {
    return {
      winding: model.config.manualLossesW.winding,
      statorTeeth: model.config.manualLossesW.statorTeeth,
      statorYoke: model.config.manualLossesW.statorYoke,
      rotorIron: model.config.manualLossesW.rotorIron,
      magnet: model.config.manualLossesW.magnet,
      housing: 0,
      jacketWall: 0,
    };
  }
  if (model.config.lossModel === "s1_map") {
    const speedRatio = model.electrical.speedRpm / DEFAULT_ELECTRICAL.speedRpm;
    const acVoltageRatio =
      model.electrical.acVoltageV / DEFAULT_ELECTRICAL.acVoltageV;
    const dcBusRatio =
      model.electrical.dcBusVoltageV / DEFAULT_ELECTRICAL.dcBusVoltageV;
    const steel = STEELS[model.materials.steelId];
    const magnet = MAGNETS[model.materials.magnetId];
    const statorVolumeRatio =
      (model.scaling.volumeRatios.statorTeeth +
        model.scaling.volumeRatios.statorYoke) /
      2;
    const ironTotal =
      330 *
      statorVolumeRatio *
      speedRatio ** 0.45 *
      acVoltageRatio *
      dcBusRatio ** 0.35 *
      steel.ironLossRatio;
    return {
      winding: 600 * model.scaling.lossScaling.copperRatio20C,
      statorTeeth: ironTotal * (200 / 330),
      statorYoke: ironTotal * (130 / 330),
      rotorIron: 40 * speedRatio * rotorBridgeFactor,
      magnet:
        30 *
        model.scaling.volumeRatios.magnet *
        speedRatio ** 1.25 *
        Math.sqrt(model.scaling.lossScaling.currentRatio) *
        magnet.eddyLossRatio *
        magnetShieldFactor,
      housing: 0,
      jacketWall: 0,
    };
  }
  const ironTotal = 330 * model.scaling.lossScaling.ironRatio;
  return {
    winding: 600 * model.scaling.lossScaling.copperRatio20C,
    statorTeeth: ironTotal * (200 / 330),
    statorYoke: ironTotal * (130 / 330),
    rotorIron: 40 * rotorBridgeFactor,
    magnet: 30 * model.scaling.lossScaling.magnetEddyRatio * magnetShieldFactor,
    housing: 0,
    jacketWall: 0,
  };
}

interface EvaluatedLosses {
  sources: NodeHeatSources;
  windingConstantW: number;
  windingSlopeWPerK: number;
  magnetCouplingWPerK: number;
  demagnetizationFactor: number;
}

function evaluateLosses(
  model: PreparedModel,
  temperatures: NodeTemperatures,
  profileScale: number,
  profileKind: "heat" | "current" = "heat",
  speedMultiplier = 1,
  querySpeedRpm = model.operatingSpeedRpm,
  queryTorqueNm = model.operatingTorqueNm,
): EvaluatedLosses {
  const isFemMap = model.config.lossMode === "fem_map";
  const base = isFemMap
    ? baseLosses(
        model,
        profileKind === "current" ? querySpeedRpm : model.operatingSpeedRpm,
        profileKind === "current" ? queryTorqueNm : model.operatingTorqueNm,
      )
    : baseLosses(model);
  const conductor = CONDUCTORS[model.materials.conductorId];
  const magnet = MAGNETS[model.materials.magnetId];
  const alpha = conductor.alphaPerK;
  const temperatureFactor = 1 + alpha * (temperatures.winding - 20);
  if (!Number.isFinite(temperatureFactor) || temperatureFactor <= 0) {
    throw new ThermalInputError("导体电阻温漂因子非正，当前配置不可求解。");
  }
  const demagnetizationFactor = model.config
    .constantTorqueDemagnetizationCompensation
    ? 1 / (1 + magnet.alphaBrPerK * (temperatures.magnet - 20))
    : 1;
  if (!Number.isFinite(demagnetizationFactor) || demagnetizationFactor <= 0) {
    throw new ThermalInputError(
      "恒转矩退磁补流因子非正，当前磁钢/温度组合不可求解。",
    );
  }
  const dc20W = isFemMap
    ? base.winding * (profileKind === "heat" ? profileScale : 1)
    : base.winding *
      (profileKind === "current" ? profileScale ** 2 : profileScale);
  const dcConstantW = model.config.resistanceTemperatureFeedback
    ? demagnetizationFactor ** 2 * dc20W * (1 - 20 * alpha)
    : demagnetizationFactor ** 2 * dc20W;
  const dcSlopeWPerK = model.config.resistanceTemperatureFeedback
    ? demagnetizationFactor ** 2 * dc20W * alpha
    : 0;
  const hairpin = !isFemMap && WIRE_DEFINITIONS[model.materials.wireType].hairpin;
  const instantSpeedRpm = Math.max(0, model.electrical.speedRpm * speedMultiplier);
  const ac20W = hairpin
    ? dc20W * hairpinAcLossRatioAt20C(model.geometry.poles, instantSpeedRpm)
    : 0;
  const acAtReferenceW =
    (demagnetizationFactor ** 2 * ac20W) / temperatureFactor;
  const acSlopeWPerK =
    (-(demagnetizationFactor ** 2) * ac20W * alpha) / temperatureFactor ** 2;
  const windingLossW =
    dcConstantW + dcSlopeWPerK * temperatures.winding + acAtReferenceW;
  const demagnetizationDenominator =
    1 + magnet.alphaBrPerK * (temperatures.magnet - 20);
  const demagnetizationDerivative = model.config
    .constantTorqueDemagnetizationCompensation
    ? -magnet.alphaBrPerK / demagnetizationDenominator ** 2
    : 0;
  const magnetCouplingWPerK =
    2 *
    demagnetizationFactor *
    demagnetizationDerivative *
    (dcConstantW + dcSlopeWPerK * temperatures.winding + acAtReferenceW);
  const windingSlopeWPerK = dcSlopeWPerK + acSlopeWPerK;
  const windingConstantW =
    windingLossW -
    windingSlopeWPerK * temperatures.winding -
    magnetCouplingWPerK * temperatures.magnet;
  const hasVariableSpeed = !isFemMap && Math.abs(speedMultiplier - 1) > 1e-12;
  const femHeatScale = profileKind === "heat" ? profileScale : 1;
  const statorIronScale = isFemMap
    ? femHeatScale
    : hasVariableSpeed
      ? speedMultiplier ** 1.35 * (0.72 + 0.28 * Math.min(2.2, profileScale))
      : profileScale;
  const rotorIronScale = isFemMap
    ? femHeatScale
    : hasVariableSpeed
      ? speedMultiplier ** 1.4 * (0.65 + 0.35 * Math.min(2.2, profileScale))
      : profileScale;
  const magnetScale = isFemMap
    ? femHeatScale
    : hasVariableSpeed
      ? speedMultiplier ** 1.5 * Math.max(0.2, profileScale)
      : profileScale;
  return {
    sources: {
      ...base,
      winding: windingLossW,
      statorTeeth: base.statorTeeth * statorIronScale,
      statorYoke: base.statorYoke * statorIronScale,
      rotorIron: base.rotorIron * rotorIronScale,
      magnet: base.magnet * magnetScale,
      housing: 0,
      jacketWall: 0,
    },
    windingConstantW,
    windingSlopeWPerK,
    magnetCouplingWPerK,
    demagnetizationFactor,
  };
}

function matrixAndRhs(
  model: PreparedModel,
  evaluated: EvaluatedLosses,
): { matrix: number[][]; rhs: number[] } {
  const matrix = Array.from({ length: NODE_DEFINITIONS.length }, () =>
    new Array<number>(NODE_DEFINITIONS.length).fill(0),
  );
  const rhs = NODE_DEFINITIONS.map((node) => evaluated.sources[node.id]);
  rhs[NODE_INDEX.winding] = evaluated.windingConstantW;
  for (const link of Object.values(model.links)) {
    const a = NODE_INDEX[link.nodeA];
    const b = NODE_INDEX[link.nodeB];
    const conductance = 1 / link.resistanceKPerW;
    matrix[a][a] += conductance;
    matrix[b][b] += conductance;
    matrix[a][b] -= conductance;
    matrix[b][a] -= conductance;
  }
  const housingIndex = NODE_INDEX.housing;
  const ambientConductance = 1 / model.housingAmbientResistanceKPerW;
  matrix[housingIndex][housingIndex] += ambientConductance;
  rhs[housingIndex] += ambientConductance * model.ambientC;
  const waterConductance = model.waterConductance;
  const jacketIndex = NODE_INDEX.jacketWall;
  matrix[jacketIndex][jacketIndex] += waterConductance;
  rhs[jacketIndex] += waterConductance * model.inletC;
  if (model.sprayConductance > 0) {
    matrix[NODE_INDEX.winding][NODE_INDEX.winding] += model.sprayConductance;
    rhs[NODE_INDEX.winding] += model.sprayConductance * model.inletC;
  }
  if (model.shaftConductance > 0) {
    matrix[NODE_INDEX.rotorIron][NODE_INDEX.rotorIron] += model.shaftConductance;
    rhs[NODE_INDEX.rotorIron] += model.shaftConductance * model.inletC;
  }
  matrix[NODE_INDEX.winding][NODE_INDEX.winding] -= evaluated.windingSlopeWPerK;
  matrix[NODE_INDEX.winding][NODE_INDEX.magnet] -=
    evaluated.magnetCouplingWPerK;
  return { matrix, rhs };
}

function temperaturesFromSolution(solution: number[]): NodeTemperatures {
  return Object.fromEntries(
    NODE_DEFINITIONS.map((node, index) => [node.id, solution[index]]),
  ) as NodeTemperatures;
}

function maxDifference(a: NodeTemperatures, b: NodeTemperatures): number {
  return Math.max(
    ...NODE_DEFINITIONS.map((node) => Math.abs(a[node.id] - b[node.id])),
  );
}

function assertTemperatures(temperatures: NodeTemperatures): void {
  for (const node of NODE_DEFINITIONS) {
    if (!Number.isFinite(temperatures[node.id]))
      throw new ThermalConvergenceError("瞬态/稳态温度出现非有限值。");
    if (temperatures[node.id] > RUNAWAY_TEMPERATURE_C) {
      throw new ThermalInputError(
        `热失控：${node.label}温度 ${temperatures[node.id].toFixed(1)} ℃ 超过 600 ℃。`,
      );
    }
  }
}

function nodalResidual(
  model: PreparedModel,
  temperatures: NodeTemperatures,
  sources: NodeHeatSources,
): number[] {
  const residual = NODE_DEFINITIONS.map((node) => sources[node.id]);
  for (const link of Object.values(model.links)) {
    const flux =
      (temperatures[link.nodeA] - temperatures[link.nodeB]) /
      link.resistanceKPerW;
    residual[NODE_INDEX[link.nodeA]] -= flux;
    residual[NODE_INDEX[link.nodeB]] += flux;
  }
  residual[NODE_INDEX.housing] -=
    (temperatures.housing - model.ambientC) /
    model.housingAmbientResistanceKPerW;
  residual[NODE_INDEX.jacketWall] -=
    model.waterConductance * (temperatures.jacketWall - model.inletC);
  if (model.sprayConductance > 0) {
    residual[NODE_INDEX.winding] -=
      model.sprayConductance * (temperatures.winding - model.inletC);
  }
  if (model.shaftConductance > 0) {
    residual[NODE_INDEX.rotorIron] -=
      model.shaftConductance * (temperatures.rotorIron - model.inletC);
  }
  return residual;
}

function waterBoundary(
  model: PreparedModel,
  jacketWallC: number,
  windingC = jacketWallC,
  rotorIronC = jacketWallC,
): {
  waterHeatW: number;
  jacketHeatW: number;
  sprayHeatW: number;
  shaftHeatW: number;
  outletC: number;
  deltaTK: number;
  waterSegments: readonly WaterSegment[];
} {
  const capacityFlow =
    (model.hydraulics.coolant.densityKgM3 *
      model.hydraulics.coolant.specificHeatJKgK *
      model.flowLMin) /
    60000;
  const jacketHeatW = model.waterConductance * (jacketWallC - model.inletC);
  const sprayHeatW = model.sprayConductance * (windingC - model.inletC);
  const shaftHeatW = model.shaftConductance * (rotorIronC - model.inletC);
  const waterHeatW = jacketHeatW + sprayHeatW + shaftHeatW;
  const outletC = model.inletC + waterHeatW / capacityFlow;
  const fullDenominator = -Math.expm1(-model.uaEffective / capacityFlow);
  const waterSegments = Array.from(
    { length: WATER_SEGMENT_COUNT },
    (_, index) => {
      const fractionUA = (index + 1) / WATER_SEGMENT_COUNT;
      if (model.sprayConductance === 0 && model.shaftConductance === 0) {
        const conductance =
          -capacityFlow *
          Math.expm1((-model.uaEffective * fractionUA) / capacityFlow);
        return {
          id: `water-segment-${index + 1}`,
          fractionUA,
          temperatureC:
            model.inletC +
            (conductance * (jacketWallC - model.inletC)) / capacityFlow,
        };
      }
      const progress =
        fullDenominator > 1e-12
          ? -Math.expm1((-model.uaEffective * fractionUA) / capacityFlow) /
            fullDenominator
          : fractionUA;
      return {
        id: `water-segment-${index + 1}`,
        fractionUA,
        temperatureC: model.inletC + (outletC - model.inletC) * progress,
      };
    },
  );
  return {
    waterHeatW,
    jacketHeatW,
    sprayHeatW,
    shaftHeatW,
    outletC,
    deltaTK: outletC - model.inletC,
    waterSegments,
  };
}

export function computeEndWindingDynamics(
  materials: MaterialSelection,
  wireType: WireType = materials.wireType,
  coolingArchitecture: CoolingArchitecture = "water_jacket",
): {
  resistanceKPerW: number;
  steadyRisePerWattKW: number;
  localOverhangR: number;
  capacitanceJK: number;
  timeConstantS: number;
  maximumRiseK: number;
} {
  const process = INSULATIONS[materials.insulationId];
  const wireFactor = WIRE_DEFINITIONS[wireType].hairpin ? 1.15 : 1;
  const fillFactor =
    0.85 + 0.15 * (materials.slotFillFactor / DEFAULT_MATERIALS.slotFillFactor);
  const sprayFactor =
    coolingArchitecture === "oil_spray"
      ? 0.26
      : coolingArchitecture === "hybrid_jacket_spray"
        ? 0.35
        : 1;
  const steadyRisePerWattKW =
    0.0295 *
    wireFactor *
    fillFactor *
    (1 - 0.75 * process.endWindingCoefficient) *
    sprayFactor;
  const localOverhangR = steadyRisePerWattKW / 0.28;
  const capacitanceJK =
    360 * fillFactor * (1 + 0.3 * process.endWindingCoefficient);
  const minTau = coolingArchitecture === "water_jacket" ? 22 : 12;
  const timeConstantS = Math.max(
    minTau,
    Math.min(60, localOverhangR * capacitanceJK),
  );
  return {
    resistanceKPerW: steadyRisePerWattKW,
    steadyRisePerWattKW,
    localOverhangR,
    capacitanceJK,
    timeConstantS,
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
  const dynamics = computeEndWindingDynamics(
    materials,
    wireType,
    coolingArchitecture,
  );
  return (
    windingMeanC +
    Math.min(dynamics.maximumRiseK, windingLossW * dynamics.steadyRisePerWattKW)
  );
}

export function computeAxialThermalProfile(options: {
  readonly hotspotC: number;
  readonly endWindingRiseK: number;
  readonly deltaTK: number;
  readonly speedRpm: number;
  readonly torqueNm: number;
  readonly shaftDiameterMm: number;
  readonly wireType: WireType;
  readonly waterwayTopology: WaterwayConfig["topology"];
  readonly coolingArchitecture: CoolingArchitecture;
}): AxialThermalProfile {
  const safeSpeed = Math.max(0, options.speedRpm);
  const safeTorque = Math.max(0, options.torqueNm);
  const omega = (2 * Math.PI * safeSpeed) / 60;
  const shaftRatio = Math.max(0.4, options.shaftDiameterMm / 34);
  const viscousTorqueNm =
    0.032 * shaftRatio ** 2.2 * (safeSpeed / 3000) ** 0.65;
  const loadTorqueNm = 0.00085 * safeTorque * shaftRatio;
  const bearingFrictionW = omega * (viscousTorqueNm + loadTorqueNm);
  const streamSkewFactor =
    options.waterwayTopology === "axial_serpentine" ? 0.42 : 0.85;
  const sprayDamping =
    options.coolingArchitecture === "oil_spray"
      ? 0.48
      : options.coolingArchitecture === "hybrid_jacket_spray"
        ? 0.6
        : 1;
  const bearingSkewK = Math.min(9.5, bearingFrictionW * 0.055 * sprayDamping);
  const crownAsymmetryK =
    Math.max(0, options.endWindingRiseK) *
    (options.wireType === "hairpin_flat" ? 0.24 : 0.14) *
    sprayDamping;
  const axialSkewK =
    streamSkewFactor * Math.max(0, options.deltaTK) * sprayDamping +
    bearingSkewK +
    crownAsymmetryK;
  return {
    driveEndHotspotC: options.hotspotC + 0.5 * axialSkewK,
    nonDriveEndHotspotC: options.hotspotC - 0.5 * axialSkewK,
    axialSkewK,
    bearingFrictionW,
    hottestEnd: "DE",
  };
}

export function summarizeTransientPeaks(
  frames: readonly EngineeringFrame[],
  insulationRatedC: number,
  magnetRatedC: number,
): TransientPeakSummary {
  let peakHotspotC = -Infinity;
  let peakHotspotTimeS = 0;
  let peakMagnetC = -Infinity;
  let peakMagnetTimeS = 0;
  let peakTotalLossW = 0;
  for (const frame of frames) {
    if (frame.endWindingHotspotC > peakHotspotC) {
      peakHotspotC = frame.endWindingHotspotC;
      peakHotspotTimeS = frame.timeSeconds;
    }
    if (frame.nodeTemperatures.magnet > peakMagnetC) {
      peakMagnetC = frame.nodeTemperatures.magnet;
      peakMagnetTimeS = frame.timeSeconds;
    }
    const frameLossW = Object.values(frame.heatSources).reduce(
      (sum, value) => sum + value,
      0,
    );
    if (frameLossW > peakTotalLossW) {
      peakTotalLossW = frameLossW;
    }
  }
  const safeHotspot = Number.isFinite(peakHotspotC) ? peakHotspotC : insulationRatedC;
  const safeMagnet = Number.isFinite(peakMagnetC) ? peakMagnetC : magnetRatedC;
  const minInsulationMarginC = insulationRatedC - safeHotspot;
  const minMagnetMarginC = magnetRatedC - safeMagnet;
  return {
    peakHotspotC: safeHotspot,
    peakHotspotTimeS,
    peakMagnetC: safeMagnet,
    peakMagnetTimeS,
    peakTotalLossW,
    minInsulationMarginC,
    minMagnetMarginC,
    s2Pass: minInsulationMarginC >= 0 && minMagnetMarginC >= 0,
  };
}

function decorateSteady(
  result: ReturnType<typeof solveSteadyDirect>,
  model: PreparedModel,
): EngineeringSteadyResult {
  const hotspot = estimateEndWindingHotspotC(
    result.nodeTemperatures.winding,
    result.heatSources.winding,
    model.config.materials,
  );
  const endRiseK = hotspot - result.nodeTemperatures.winding;
  const insulation = INSULATIONS[model.config.materials.insulationId];
  const magnet = MAGNETS[model.config.materials.magnetId];
  return {
    ...result,
    windingLossW: result.heatSources.winding,
    endWindingHotspotC: hotspot,
    endWindingRiseK: endRiseK,
    insulationMarginC: insulation.ratedTempC - hotspot,
    magnetMarginC: magnet.ratedTempC - result.nodeTemperatures.magnet,
    magnetHcjMarginRatio:
      1 + magnet.alphaHcjPerK * (result.nodeTemperatures.magnet - 20),
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    axialProfile: computeAxialThermalProfile({
      hotspotC: hotspot,
      endWindingRiseK: endRiseK,
      deltaTK: result.deltaTK,
      speedRpm: model.operatingSpeedRpm,
      torqueNm: model.operatingTorqueNm,
      shaftDiameterMm: model.geometry.shaftDiameterMm,
      wireType: model.config.materials.wireType,
      waterwayTopology: model.config.waterway.topology,
      coolingArchitecture: model.coolingArchitecture,
    }),
    modelLabel: "baseline",
  };
}

function decorateTransient(
  result: ReturnType<typeof solveTransientDirect>,
  model: PreparedModel,
): EngineeringTransientResult {
  const dynamics = computeEndWindingDynamics(model.config.materials);
  const insulation = INSULATIONS[model.config.materials.insulationId];
  const magnet = MAGNETS[model.config.materials.magnetId];
  let hotspotRise = 0;
  const frames: EngineeringFrame[] = result.frames.map((frame) => {
    const targetRise =
      estimateEndWindingHotspotC(
        frame.nodeTemperatures.winding,
        frame.heatSources.winding,
        model.config.materials,
      ) - frame.nodeTemperatures.winding;
    hotspotRise +=
      (targetRise - hotspotRise) *
      (1 - Math.exp(-result.dtSeconds / dynamics.timeConstantS));
    const hotspotC = frame.nodeTemperatures.winding + hotspotRise;
    const scale = frame.timeSeconds < 600 ? 0.6 : 1;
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
        hotspotC,
        endWindingRiseK: hotspotRise,
        deltaTK: frame.deltaTK,
        speedRpm: model.operatingSpeedRpm,
        torqueNm: model.operatingTorqueNm * Math.sqrt(scale),
        shaftDiameterMm: model.geometry.shaftDiameterMm,
        wireType: model.config.materials.wireType,
        waterwayTopology: model.config.waterway.topology,
        coolingArchitecture: model.coolingArchitecture,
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
    insulationAging: integrateInsulationAging(frames, insulation.ratedTempC),
    peakSummary: summarizeTransientPeaks(
      frames,
      insulation.ratedTempC,
      magnet.ratedTempC,
    ),
    modelLabel: "baseline",
  };
}

function solveEngineeringSteadyAdvanced(
  model: PreparedModel,
): EngineeringSteadyResult {
  let temperatures = Object.fromEntries(
    NODE_DEFINITIONS.map((node) => [node.id, 35]),
  ) as NodeTemperatures;
  let converged = false;
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const evaluated = evaluateLosses(model, temperatures, 1);
    const { matrix, rhs } = matrixAndRhs(model, evaluated);
    let solution: number[];
    try {
      solution = solveLinearSystemPartialPivot(matrix, rhs);
    } catch (error) {
      throw new ThermalInputError(
        `稳态热网络求解失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const next = temperaturesFromSolution(solution);
    assertTemperatures(next);
    if (maxDifference(next, temperatures) < 1e-10) {
      temperatures = next;
      converged = true;
      break;
    }
    temperatures = Object.fromEntries(
      NODE_DEFINITIONS.map((node) => [
        node.id,
        temperatures[node.id] + 0.55 * (next[node.id] - temperatures[node.id]),
      ]),
    ) as NodeTemperatures;
  }
  if (!converged)
    throw new ThermalConvergenceError("铜耗/退磁补流隐式不动点未收敛。");
  const evaluated = evaluateLosses(model, temperatures, 1);
  const residual = Math.max(
    ...nodalResidual(model, temperatures, evaluated.sources).map(Math.abs),
  );
  const totalLoss = Object.values(evaluated.sources).reduce(
    (sum, value) => sum + value,
    0,
  );
  if (residual > RELATIVE_TOLERANCE * Math.max(1, totalLoss)) {
    throw new ThermalConvergenceError(
      `稳态节点残差 ${residual.toExponential(3)} W 超过 1e-8 相对门槛。`,
    );
  }
  const water = waterBoundary(
    model,
    temperatures.jacketWall,
    temperatures.winding,
    temperatures.rotorIron,
  );
  const airHeatW =
    (temperatures.housing - model.ambientC) /
    model.housingAmbientResistanceKPerW;
  const conductances = Object.fromEntries([
    ...Object.entries(model.links).map(([id, link]) => [
      id,
      1 / link.resistanceKPerW,
    ]),
    ["housing-ambient", 1 / model.housingAmbientResistanceKPerW],
    ["jacketWall-water", model.waterConductance],
  ]) as EngineeringSteadyResult["conductances"];
  const hotspot = estimateEndWindingHotspotC(
    temperatures.winding,
    evaluated.sources.winding,
    model.config.materials,
    model.config.materials.wireType,
    model.coolingArchitecture,
  );
  const endRiseK = hotspot - temperatures.winding;
  const insulation = INSULATIONS[model.config.materials.insulationId];
  const magnet = MAGNETS[model.config.materials.magnetId];
  return {
    nodeTemperatures: temperatures,
    heatSources: evaluated.sources,
    conductances,
    inletC: model.inletC,
    outletC: water.outletC,
    deltaTK: water.deltaTK,
    waterHeatW: water.waterHeatW,
    jacketHeatW: water.jacketHeatW,
    sprayHeatW: water.sprayHeatW,
    shaftHeatW: water.shaftHeatW,
    sprayConductanceWK: model.sprayConductance,
    shaftConductanceWK: model.shaftConductance,
    airHeatW,
    waterSegments: water.waterSegments,
    residualW: residual,
    totalLossW: totalLoss,
    windingLossW: evaluated.sources.winding,
    endWindingHotspotC: hotspot,
    endWindingRiseK: endRiseK,
    insulationMarginC: insulation.ratedTempC - hotspot,
    magnetMarginC: magnet.ratedTempC - temperatures.magnet,
    magnetHcjMarginRatio: 1 + magnet.alphaHcjPerK * (temperatures.magnet - 20),
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    axialProfile: computeAxialThermalProfile({
      hotspotC: hotspot,
      endWindingRiseK: endRiseK,
      deltaTK: water.deltaTK,
      speedRpm: model.operatingSpeedRpm,
      torqueNm: model.operatingTorqueNm,
      shaftDiameterMm: model.geometry.shaftDiameterMm,
      wireType: model.config.materials.wireType,
      waterwayTopology: model.config.waterway.topology,
      coolingArchitecture: model.coolingArchitecture,
    }),
    modelLabel: "engineering",
  };
}

function solveEngineeringTransientAdvanced(
  model: PreparedModel,
  options: EngineeringSolveOptions,
): EngineeringTransientResult {
  const dtSeconds = options.dtSeconds ?? 0.5;
  const initialSolidC = options.initialSolidC ?? 35;
  if (dtSeconds !== 0.25 && dtSeconds !== 0.5)
    throw new ThermalInputError("dtSeconds 必须为 0.25 或 0.5。");
  const stepCount = 1800 / dtSeconds;
  const initialTemperatures = Object.fromEntries(
    NODE_DEFINITIONS.map((node) => [node.id, initialSolidC]),
  ) as NodeTemperatures;
  const dynamics = computeEndWindingDynamics(
    model.config.materials,
    model.config.materials.wireType,
    model.coolingArchitecture,
  );
  let hotspotRise = 0;
  let temperatures = initialTemperatures;
  let inputJ = 0;
  let waterJ = 0;
  let airJ = 0;

  const activeDutyCycle =
    model.config.missionProfileId === "custom_csv"
      ? (model.config.customDutyCycle ?? parseDutyCycleCsv(SAMPLE_DUTY_CYCLE_CSV))
      : undefined;
  const baseSpeedRpm = model.electrical.speedRpm;
  const baseTorqueNm =
    (9549.2966 * model.electrical.ratedPowerKw) / Math.max(1, baseSpeedRpm);

  const makeFrame = (
    timeSeconds: number,
    frameTemperatures: NodeTemperatures,
    sources: NodeHeatSources,
    water: ReturnType<typeof waterBoundary>,
    airHeatW: number,
    storageW: number,
    nodeStorageW: NodeHeatSources,
    residualW: number,
    instant: ReturnType<typeof evaluateMissionInstant>,
    updateHotspot: boolean,
  ): EngineeringFrame => {
    if (updateHotspot) {
      const targetRise =
        estimateEndWindingHotspotC(
          frameTemperatures.winding,
          sources.winding,
          model.config.materials,
          model.config.materials.wireType,
          model.coolingArchitecture,
        ) - frameTemperatures.winding;
      hotspotRise +=
        (targetRise - hotspotRise) *
        (1 - Math.exp(-dtSeconds / dynamics.timeConstantS));
    }
    const hotspotC = frameTemperatures.winding + hotspotRise;
    return {
      timeSeconds,
      nodeTemperatures: frameTemperatures,
      heatSources: sources,
      inletC: model.inletC,
      outletC: water.outletC,
      deltaTK: water.deltaTK,
      waterHeatW: water.waterHeatW,
      jacketHeatW: water.jacketHeatW,
      sprayHeatW: water.sprayHeatW,
      shaftHeatW: water.shaftHeatW,
      sprayConductanceWK: model.sprayConductance,
      shaftConductanceWK: model.shaftConductance,
      airHeatW,
      storageW,
      nodeStorageW,
      residualW,
      waterSegments: water.waterSegments,
      windingLossW: sources.winding,
      endWindingHotspotC: hotspotC,
      endWindingRiseK: hotspotRise,
      effectiveUaWK: model.uaEffective,
      instantSpeedRpm: instant.speedRpm,
      instantTorqueNm: instant.torqueNm,
      loadMultiplier: instant.currentMultiplier,
      axialProfile: computeAxialThermalProfile({
        hotspotC,
        endWindingRiseK: hotspotRise,
        deltaTK: water.deltaTK,
        speedRpm: instant.speedRpm,
        torqueNm: instant.torqueNm,
        shaftDiameterMm: model.geometry.shaftDiameterMm,
        wireType: model.config.materials.wireType,
        waterwayTopology: model.config.waterway.topology,
        coolingArchitecture: model.coolingArchitecture,
      }),
      modelLabel: "engineering",
    };
  };

  const initialInstant = evaluateMissionInstant(
    model.config.missionProfileId,
    0,
    baseSpeedRpm,
    baseTorqueNm,
    activeDutyCycle,
  );
  const initialEvaluated = evaluateLosses(
    model,
    initialTemperatures,
    initialInstant.currentMultiplier,
    initialInstant.profileKind,
    initialInstant.speedMultiplier,
    initialInstant.speedRpm,
    initialInstant.torqueNm,
  );
  const initialWater = waterBoundary(
    model,
    initialTemperatures.jacketWall,
    initialTemperatures.winding,
    initialTemperatures.rotorIron,
  );
  const initialAir =
    (initialTemperatures.housing - model.ambientC) /
    model.housingAmbientResistanceKPerW;
  const initialNet = nodalResidual(
    model,
    initialTemperatures,
    initialEvaluated.sources,
  );
  const frames: EngineeringFrame[] = [
    makeFrame(
      0,
      initialTemperatures,
      initialEvaluated.sources,
      initialWater,
      initialAir,
      initialNet.reduce((sum, value) => sum + value, 0),
      Object.freeze(
        Object.fromEntries(
          NODE_DEFINITIONS.map((node, index) => [node.id, initialNet[index]]),
        ) as NodeHeatSources,
      ),
      0,
      initialInstant,
      false,
    ),
  ];

  for (let step = 1; step <= stepCount; step += 1) {
    const timeSeconds = step * dtSeconds;
    const stepInstant = evaluateMissionInstant(
      model.config.missionProfileId,
      timeSeconds - dtSeconds,
      baseSpeedRpm,
      baseTorqueNm,
      activeDutyCycle,
    );
    const frameInstant = evaluateMissionInstant(
      model.config.missionProfileId,
      timeSeconds,
      baseSpeedRpm,
      baseTorqueNm,
      activeDutyCycle,
    );
    const evaluated = evaluateLosses(
      model,
      temperatures,
      stepInstant.currentMultiplier,
      stepInstant.profileKind,
      stepInstant.speedMultiplier,
      stepInstant.speedRpm,
      stepInstant.torqueNm,
    );
    const water = waterBoundary(
      model,
      temperatures.jacketWall,
      temperatures.winding,
      temperatures.rotorIron,
    );
    const airHeatW =
      (temperatures.housing - model.ambientC) /
      model.housingAmbientResistanceKPerW;
    const netPower = nodalResidual(model, temperatures, evaluated.sources);
    const next = Object.fromEntries(
      NODE_DEFINITIONS.map((node, index) => [
        node.id,
        temperatures[node.id] +
          (dtSeconds * netPower[index]) / model.capacities[node.id],
      ]),
    ) as NodeTemperatures;
    assertTemperatures(next);
    let storageW = 0;
    const nodeStorage = {} as Record<
      (typeof NODE_DEFINITIONS)[number]["id"],
      number
    >;
    let maxResidual = 0;
    for (const node of NODE_DEFINITIONS) {
      const nodeStorageW =
        (model.capacities[node.id] * (next[node.id] - temperatures[node.id])) /
        dtSeconds;
      nodeStorage[node.id] = nodeStorageW;
      storageW += nodeStorageW;
      maxResidual = Math.max(
        maxResidual,
        Math.abs(netPower[NODE_INDEX[node.id]] - nodeStorageW),
      );
    }
    const totalLoss = Object.values(evaluated.sources).reduce(
      (sum, value) => sum + value,
      0,
    );
    if (maxResidual >= 1e-8 * Math.max(1, totalLoss)) {
      throw new ThermalConvergenceError(
        `瞬态点功率残差在 ${timeSeconds} s 超限。`,
      );
    }
    inputJ += totalLoss * dtSeconds;
    waterJ += water.waterHeatW * dtSeconds;
    airJ += airHeatW * dtSeconds;
    frames.push(
      makeFrame(
        timeSeconds,
        next,
        evaluated.sources,
        water,
        airHeatW,
        storageW,
        Object.freeze({ ...nodeStorage }),
        maxResidual,
        frameInstant,
        true,
      ),
    );
    temperatures = next;
  }

  const storageJ = NODE_DEFINITIONS.reduce(
    (sum, node) =>
      sum + model.capacities[node.id] * (temperatures[node.id] - initialSolidC),
    0,
  );
  const residualJ = inputJ - waterJ - airJ - storageJ;
  const relativeResidual =
    inputJ > 1e-9 ? Math.abs(residualJ) / inputJ : Math.abs(residualJ);
  const energy: TransientEnergy = {
    inputJ,
    waterJ,
    airJ,
    storageJ,
    residualJ,
    relativeResidual,
  };
  if (
    !Number.isFinite(energy.relativeResidual) ||
    energy.relativeResidual >= 1e-8
  ) {
    throw new ThermalConvergenceError(
      `瞬态累计能量相对残差 ${energy.relativeResidual} 超过 1e-8。`,
    );
  }
  const insulationRatedC =
    INSULATIONS[model.config.materials.insulationId].ratedTempC;
  const magnetRatedC = MAGNETS[model.config.materials.magnetId].ratedTempC;
  return {
    dtSeconds,
    durationSeconds: 1800,
    frameCount: frames.length,
    frames,
    energy,
    hydraulics: model.hydraulics,
    effectiveUaWK: model.uaEffective,
    missionProfileId: model.config.missionProfileId,
    insulationAging: integrateInsulationAging(frames, insulationRatedC),
    peakSummary: summarizeTransientPeaks(
      frames,
      insulationRatedC,
      magnetRatedC,
    ),
    modelLabel: "engineering",
  };
}

export function solveEngineeringSteady(
  options: EngineeringSolveOptions = {},
): EngineeringSteadyResult {
  const model = prepareModel(options);
  if (
    shouldUseLegacyBaseline(
      model.geometry,
      model.electrical,
      model.config,
      model.inletC,
    )
  ) {
    return decorateSteady(
      solveSteadyDirect({
        flowLMin: model.flowLMin,
        inletC: model.inletC,
        ambientC: model.ambientC,
      }),
      model,
    );
  }
  return solveEngineeringSteadyAdvanced(model);
}

export function solveEngineeringTransient(
  options: EngineeringSolveOptions = {},
): EngineeringTransientResult {
  const model = prepareModel(options);
  if (
    shouldUseLegacyBaseline(
      model.geometry,
      model.electrical,
      model.config,
      model.inletC,
    )
  ) {
    return decorateTransient(
      solveTransientDirect({
        flowLMin: model.flowLMin,
        inletC: model.inletC,
        ambientC: model.ambientC,
        initialSolidC: options.initialSolidC,
        dtSeconds: options.dtSeconds,
      }),
      model,
    );
  }
  return solveEngineeringTransientAdvanced(model, options);
}

export function solveEngineeringExperiment(
  options: EngineeringSolveOptions = {},
): EngineeringExperimentResult {
  const steady = solveEngineeringSteady(options);
  const transient = solveEngineeringTransient(options);
  return { steady, transient };
}
