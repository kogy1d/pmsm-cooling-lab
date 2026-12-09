import { AMBIENT_RESISTANCE_K_PER_W, NODE_DEFINITIONS } from "./baseline";
import { ThermalInputError } from "./errors";
import {
  computeEndWindingDynamics,
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  type EngineeringConfig,
  type EngineeringSteadyResult,
} from "./engineeringModel";
import {
  CONDUCTORS,
  hairpinAcLossRatioAt20C,
  INSULATIONS,
  MAGNETS,
  WIRE_DEFINITIONS,
  type MaterialSelection,
} from "./materials";
import { computeGeometryElectricalScaling } from "./scaling";
import type { NodeHeatSources, NodeId, NodeTemperatures } from "./types";
import {
  DEFAULT_ELECTRICAL,
  type ElectricalConfig,
  type MotorGeometry,
} from "../viewer/geometry";

export interface EngineeringEnvelopeInput {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  config: EngineeringConfig;
  inletC?: number;
  ambientC?: number;
  flowLMin?: number;
  currentSteady?: EngineeringSteadyResult;
  /** Override only the safety limit, preserving the selected material's conduction. */
  insulationLimitC?: number;
}

export interface EngineeringEnvelopeResult {
  flow: {
    minimumLMin: number;
    status: "feasible" | "unsolvableByFlow";
    overTemperatureK: number;
  };
  maximumInletC: number;
  maximumS1CurrentA: number;
  overload: Array<{
    multiplier: 1.5 | 2 | 2.5;
    coldSeconds: number;
    hotSeconds: number;
  }>;
  improvements: Array<{ action: string; hotspotReductionK: number }>;
  coolantLoss: {
    survivalSeconds: number;
    mechanism: "winding" | "magnet" | "boiling" | "window";
    limpCurrentFor180SA: number;
  };
  boiling: { saturationC: number; subcoolingK: number; peakWallC: number };
  tolerance: {
    worstHotspotC: number;
    sensitivities: Array<{ factor: string; hotspotIncreaseK: number }>;
    irreversibleDemagnetizationMarginC: number;
  };
}

// Read the new engineering controls defensively while the model is being rolled
// out in parallel. Once required by EngineeringConfig these remain type-compatible.
type EnvelopeConfig = EngineeringConfig & {
  absolutePressureBar?: number;
  slotResistanceScale?: number;
  contactResistanceScale?: number;
  missionProfileId?: string;
};

const BISECTIONS = 12;
const OVERLOAD_DURATION_S = 600;
const COOLANT_LOSS_HORIZON_S = 7200;
const TRANSIENT_DT_S = 5;
const COOLANT_DT_S = 5;
const RUNAWAY_C = 600;
const NODE_INDEX = Object.fromEntries(
  NODE_DEFINITIONS.map((node, index) => [node.id, index]),
) as Record<NodeId, number>;
const NODE_COUNT = NODE_DEFINITIONS.length;

interface EnvelopeContext {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  config: EnvelopeConfig;
  inletC: number;
  ambientC: number;
  flowLMin: number;
  rated: EngineeringSteadyResult;
  insulationLimitC: number;
  magnetLimitC: number;
}

interface ThermalState {
  temperatures: NodeTemperatures;
  hotspotRiseK: number;
}

interface LossFailure {
  seconds: number;
  mechanism: "winding" | "magnet" | "boiling" | "window";
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeConfig(config: EngineeringConfig): EnvelopeConfig {
  return {
    ...config,
    materials: { ...config.materials },
    waterway: { ...config.waterway },
    manualLossesW: { ...config.manualLossesW },
    absolutePressureBar:
      config.absolutePressureBar ??
      DEFAULT_ENGINEERING_CONFIG.absolutePressureBar ??
      1.5,
    slotResistanceScale:
      config.slotResistanceScale ??
      DEFAULT_ENGINEERING_CONFIG.slotResistanceScale ??
      1,
    contactResistanceScale:
      config.contactResistanceScale ??
      DEFAULT_ENGINEERING_CONFIG.contactResistanceScale ??
      1,
    missionProfileId:
      config.missionProfileId ??
      DEFAULT_ENGINEERING_CONFIG.missionProfileId ??
      "standard_step",
  };
}

function solveAt(
  context: EnvelopeContext,
  patch: Partial<{
    inletC: number;
    flowLMin: number;
    currentA: number;
    electrical: Partial<ElectricalConfig>;
    geometry: MotorGeometry;
    config: EnvelopeConfig;
  }> = {},
): EngineeringSteadyResult {
  const currentA = patch.currentA ?? context.electrical.phaseCurrentA;
  // The public input validator caps phase current at 200 A. Above that, use
  // the scaling model's rated-power branch to represent the same current ratio
  // without losing the correct copper and magnet-eddy loss exponents.
  const referenceCurrentRatio =
    context.electrical.phaseCurrentA !== DEFAULT_ELECTRICAL.phaseCurrentA
      ? context.electrical.phaseCurrentA / DEFAULT_ELECTRICAL.phaseCurrentA
      : context.electrical.ratedPowerKw / DEFAULT_ELECTRICAL.ratedPowerKw;
  const electrical: ElectricalConfig =
    currentA > 200
      ? {
          ...context.electrical,
          phaseCurrentA: DEFAULT_ELECTRICAL.phaseCurrentA,
          ratedPowerKw:
            (DEFAULT_ELECTRICAL.ratedPowerKw *
              referenceCurrentRatio *
              currentA) /
            context.electrical.phaseCurrentA,
        }
      : { ...context.electrical, phaseCurrentA: currentA };
  const baseConfig = patch.config ?? context.config;
  // An explicit flow is a boundary condition, not a pump-curve request. Force
  // manual hydraulics so envelope scans cannot snap back to the same P–Q point.
  const flowConfig: EnvelopeConfig =
    patch.flowLMin === undefined
      ? baseConfig
      : { ...baseConfig, pumpId: "manual" };
  const config: EnvelopeConfig =
    flowConfig.lossMode === "manual"
      ? {
          ...flowConfig,
          manualLossesW: {
            ...flowConfig.manualLossesW,
            winding:
              flowConfig.manualLossesW.winding *
              (currentA / context.electrical.phaseCurrentA) ** 2,
          },
        }
      : flowConfig;
  const baseTorqueNm =
    (9549.2966 * context.electrical.ratedPowerKw) /
    Math.max(1, context.electrical.speedRpm);
  const operatingSpeedRpm =
    patch.electrical?.speedRpm ?? context.electrical.speedRpm;
  const operatingTorqueNm =
    baseTorqueNm *
    (currentA / Math.max(1e-6, context.electrical.phaseCurrentA));
  return solveEngineeringSteady({
    geometry: patch.geometry ?? context.geometry,
    electrical: { ...electrical, ...patch.electrical },
    config,
    inletC: patch.inletC ?? context.inletC,
    ambientC: context.ambientC,
    flowLMin: patch.flowLMin ?? context.flowLMin,
    operatingSpeedRpm,
    operatingTorqueNm,
  });
}

function withinLimits(
  context: EnvelopeContext,
  result: EngineeringSteadyResult,
): boolean {
  return (
    result.endWindingHotspotC <= context.insulationLimitC &&
    result.nodeTemperatures.magnet <= context.magnetLimitC
  );
}

function overTemperatureK(
  context: EnvelopeContext,
  result: EngineeringSteadyResult,
): number {
  return Math.max(
    0,
    result.endWindingHotspotC - context.insulationLimitC,
    result.nodeTemperatures.magnet - context.magnetLimitC,
  );
}

function minimumFlow(
  context: EnvelopeContext,
): EngineeringEnvelopeResult["flow"] {
  let lowResult: EngineeringSteadyResult | null = null;
  try {
    lowResult = solveAt(context, { flowLMin: 1 });
  } catch (error) {
    if (!(error instanceof ThermalInputError)) throw error;
  }
  if (lowResult && withinLimits(context, lowResult))
    return { minimumLMin: 1, status: "feasible", overTemperatureK: 0 };
  let highResult: EngineeringSteadyResult | null = null;
  try {
    highResult = solveAt(context, { flowLMin: 25 });
  } catch (error) {
    if (!(error instanceof ThermalInputError)) throw error;
  }
  if (!highResult || !withinLimits(context, highResult)) {
    return {
      minimumLMin: 25,
      status: "unsolvableByFlow",
      overTemperatureK: highResult
        ? overTemperatureK(context, highResult)
        : Math.max(
            0,
            RUNAWAY_C -
              Math.min(context.insulationLimitC, context.magnetLimitC),
          ),
    };
  }
  let low = 1;
  let high = 25;
  for (let iteration = 0; iteration < BISECTIONS; iteration += 1) {
    const midpoint = (low + high) / 2;
    let feasible = false;
    try {
      feasible = withinLimits(
        context,
        solveAt(context, { flowLMin: midpoint }),
      );
    } catch (error) {
      if (!(error instanceof ThermalInputError)) throw error;
    }
    if (feasible) high = midpoint;
    else low = midpoint;
  }
  return { minimumLMin: high, status: "feasible", overTemperatureK: 0 };
}

function maximumInlet(context: EnvelopeContext): number {
  let highFeasible = false;
  try {
    highFeasible = withinLimits(context, solveAt(context, { inletC: 85 }));
  } catch (error) {
    if (!(error instanceof ThermalInputError)) throw error;
  }
  if (highFeasible) return 85;
  let lowFeasible = false;
  try {
    lowFeasible = withinLimits(context, solveAt(context, { inletC: 5 }));
  } catch (error) {
    if (!(error instanceof ThermalInputError)) throw error;
  }
  if (!lowFeasible) return 5;
  let low = 5;
  let high = 85;
  for (let iteration = 0; iteration < BISECTIONS; iteration += 1) {
    const midpoint = (low + high) / 2;
    let feasible = false;
    try {
      feasible = withinLimits(context, solveAt(context, { inletC: midpoint }));
    } catch (error) {
      if (!(error instanceof ThermalInputError)) throw error;
    }
    if (feasible) low = midpoint;
    else high = midpoint;
  }
  return low;
}

function maximumCurrent(context: EnvelopeContext): number {
  const s1Config: EnvelopeConfig = { ...context.config, lossModel: "s1_map" };
  const solveS1At = (currentA: number): EngineeringSteadyResult =>
    solveAt(context, {
      currentA,
      electrical: { acVoltageV: context.electrical.dcBusVoltageV },
      config: s1Config,
    });
  try {
    if (!withinLimits(context, solveS1At(1))) return 1;
  } catch (error) {
    if (!(error instanceof ThermalInputError)) throw error;
    return 1;
  }
  let low = 1;
  let high = Math.max(200, context.electrical.phaseCurrentA * 2);
  let highFeasible = false;
  for (let expansion = 0; expansion < 6; expansion += 1) {
    try {
      highFeasible = withinLimits(context, solveS1At(high));
    } catch (error) {
      // ThermalInputError is the solver's overtemperature/runaway upper bracket.
      if (!(error instanceof ThermalInputError)) throw error;
      highFeasible = false;
    }
    if (!highFeasible) break;
    low = high;
    high *= 2;
  }
  if (highFeasible) return low;
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const midpoint = (low + high) / 2;
    let feasible = false;
    try {
      feasible = withinLimits(context, solveS1At(midpoint));
    } catch (error) {
      if (!(error instanceof ThermalInputError)) throw error;
    }
    if (feasible) low = midpoint;
    else high = midpoint;
  }
  return low;
}

function sourceScale(
  reference: EngineeringSteadyResult,
  currentRatio: number,
): NodeHeatSources {
  const ratio = Math.max(0, currentRatio);
  return {
    winding: reference.heatSources.winding * ratio ** 2,
    statorTeeth: reference.heatSources.statorTeeth,
    statorYoke: reference.heatSources.statorYoke,
    rotorIron: reference.heatSources.rotorIron,
    magnet: reference.heatSources.magnet * Math.sqrt(ratio),
    housing: reference.heatSources.housing,
    jacketWall: reference.heatSources.jacketWall,
  };
}

export interface TemperatureAdjustedWindingLossInput {
  config: EngineeringConfig;
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  reference: EngineeringSteadyResult;
  currentRatio: number;
  windingC: number;
  magnetC: number;
}

/** Rebuild the reference 20 C DC/AC split, then apply the steady-model laws. */
export function computeTemperatureAdjustedWindingLoss(
  input: TemperatureAdjustedWindingLossInput,
): number {
  const {
    config,
    geometry,
    electrical,
    reference,
    currentRatio,
    windingC,
    magnetC,
  } = input;
  const ratio = Math.max(0, currentRatio);
  const scaledReferenceW = reference.heatSources.winding * ratio ** 2;
  if (!config.resistanceTemperatureFeedback) return scaledReferenceW;

  const alpha = CONDUCTORS[config.materials.conductorId].alphaPerK;
  const alphaBr = MAGNETS[config.materials.magnetId].alphaBrPerK;
  const referenceDemagnetizationFactor =
    config.constantTorqueDemagnetizationCompensation
      ? 1 / (1 + alphaBr * (reference.nodeTemperatures.magnet - 20))
      : 1;
  const demagnetizationFactor = config.constantTorqueDemagnetizationCompensation
    ? 1 / (1 + alphaBr * (magnetC - 20))
    : 1;
  if (referenceDemagnetizationFactor <= 0 || demagnetizationFactor <= 0) {
    throw new ThermalInputError("恒转矩退磁补流因子非正，当前包络不可求解。");
  }

  const referenceTemperatureFactor = Math.max(
    0.05,
    1 + alpha * (reference.nodeTemperatures.winding - 20),
  );
  const temperatureFactor = Math.max(0.05, 1 + alpha * (windingC - 20));
  const acRatioAt20C =
    config.lossMode !== "fem_map" &&
    WIRE_DEFINITIONS[config.materials.wireType].hairpin
      ? hairpinAcLossRatioAt20C(geometry.poles, electrical.speedRpm)
      : 0;
  const referenceTotalFactor =
    referenceTemperatureFactor + acRatioAt20C / referenceTemperatureFactor;
  const dc20W =
    scaledReferenceW /
    (referenceDemagnetizationFactor ** 2 * referenceTotalFactor);
  const ac20W = dc20W * acRatioAt20C;

  // DC copper loss rises with resistance; Hairpin eddy loss falls as the
  // deeper effective conductor layer reduces the AC resistance.
  return (
    demagnetizationFactor ** 2 *
    (dc20W * temperatureFactor + ac20W / temperatureFactor)
  );
}

function sourceAtTemperature(
  context: EnvelopeContext,
  reference: EngineeringSteadyResult,
  currentRatio: number,
  windingC: number,
  magnetC: number,
): NodeHeatSources {
  const sources = sourceScale(reference, currentRatio);
  return {
    ...sources,
    winding: computeTemperatureAdjustedWindingLoss({
      config: context.config,
      geometry: context.geometry,
      electrical: context.electrical,
      reference,
      currentRatio,
      windingC,
      magnetC,
    }),
  };
}

export function computeToleranceInterferenceGapMm(
  materials: MaterialSelection,
  geometry: MotorGeometry,
  reference: EngineeringSteadyResult,
): number {
  const housingExpansionPerK =
    materials.housingId === "ht250" ? 11.5e-6 : 23e-6;
  const steelExpansionPerK = 12e-6;
  const interfaceRiseK = Math.max(
    0,
    (reference.nodeTemperatures.statorYoke +
      reference.nodeTemperatures.jacketWall) /
      2 -
      20,
  );
  const differentialExpansionMm = Math.min(
    0.12,
    3 *
      (housingExpansionPerK - steelExpansionPerK) *
      interfaceRiseK *
      geometry.statorOuterDiameterMm,
  );
  return Math.max(
    0.005,
    Math.min(0.12, materials.interferenceGapMm + differentialExpansionMm),
  );
}

function netPower(
  temperatures: NodeTemperatures,
  sources: NodeHeatSources,
  conductances: EngineeringSteadyResult["conductances"],
  inletC: number,
  ambientC: number,
  fluidC: number | null,
  fluidConductance: number,
): number[] {
  const net = NODE_DEFINITIONS.map((node) => sources[node.id]);
  for (const [id, conductance] of Object.entries(conductances)) {
    if (id === "housing-ambient" || id === "jacketWall-water") continue;
    const [a, b] = id.split("-") as [NodeId, NodeId];
    const ia = NODE_INDEX[a];
    const ib = NODE_INDEX[b];
    const heatW = conductance * (temperatures[a] - temperatures[b]);
    net[ia] -= heatW;
    net[ib] += heatW;
  }
  net[NODE_INDEX.housing] -=
    (conductances["housing-ambient"] ?? 1 / AMBIENT_RESISTANCE_K_PER_W) *
    (temperatures.housing - ambientC);
  net[NODE_INDEX.jacketWall] -=
    fluidC === null
      ? conductances["jacketWall-water"] * (temperatures.jacketWall - inletC)
      : fluidConductance * (temperatures.jacketWall - fluidC);
  return net;
}

function modelCapacities(context: EnvelopeContext): number[] {
  const scaling = computeGeometryElectricalScaling({
    geometry: context.geometry,
    electrical: context.electrical,
    materials: context.config.materials,
  });
  const conductor = CONDUCTORS[context.config.materials.conductorId];
  const defaultConductor =
    CONDUCTORS[DEFAULT_ENGINEERING_CONFIG.materials.conductorId];
  return NODE_DEFINITIONS.map((node) => {
    const materialFactor =
      node.id === "winding"
        ? (conductor.densityKgM3 * conductor.specificHeatJKgK) /
          (defaultConductor.densityKgM3 * defaultConductor.specificHeatJKgK)
        : 1;
    return (
      node.heatCapacityJPerK * scaling.volumeRatios[node.id] * materialFactor
    );
  });
}

function initialState(context: EnvelopeContext, hot: boolean): ThermalState {
  return hot
    ? {
        temperatures: { ...context.rated.nodeTemperatures },
        hotspotRiseK: context.rated.endWindingRiseK,
      }
    : {
        temperatures: Object.fromEntries(
          NODE_DEFINITIONS.map((node) => [node.id, 35]),
        ) as NodeTemperatures,
        hotspotRiseK: 0,
      };
}

function hotspot(context: EnvelopeContext, state: ThermalState): number {
  return state.temperatures.winding + state.hotspotRiseK;
}

function metric(
  context: EnvelopeContext,
  state: ThermalState,
  saturationC: number | null,
  fluidC: number | null,
): { value: number; mechanism: LossFailure["mechanism"] } {
  const windingValue =
    (hotspot(context, state) - context.insulationLimitC) /
    Math.max(1, context.insulationLimitC - 35);
  const magnetValue =
    (state.temperatures.magnet - context.magnetLimitC) /
    Math.max(1, context.magnetLimitC - 35);
  const boilingValue =
    saturationC === null || fluidC === null
      ? -Infinity
      : (fluidC - saturationC) / Math.max(1, saturationC - 35);
  const windowValue =
    (Math.max(...Object.values(state.temperatures), fluidC ?? -Infinity) -
      RUNAWAY_C) /
    100;
  const candidates: Array<{
    value: number;
    mechanism: LossFailure["mechanism"];
  }> = [
    { value: windingValue, mechanism: "winding" },
    { value: magnetValue, mechanism: "magnet" },
    { value: boilingValue, mechanism: "boiling" },
    { value: windowValue, mechanism: "window" },
  ];
  return candidates.reduce((worst, candidate) =>
    candidate.value > worst.value ? candidate : worst,
  );
}

function integrateFailure(
  context: EnvelopeContext,
  initial: ThermalState,
  capacities: readonly number[],
  currentRatio: number,
  durationS: number,
  dtS: number,
  fluid: {
    initialC: number;
    capacitanceJK: number;
    conductanceKPerW: number;
    saturationC: number;
  } | null,
): LossFailure {
  const dynamics = computeEndWindingDynamics(context.config.materials);
  const decay = 1 - Math.exp(-dtS / dynamics.timeConstantS);
  let state: ThermalState = {
    temperatures: { ...initial.temperatures },
    hotspotRiseK: initial.hotspotRiseK,
  };
  let fluidC = fluid?.initialC ?? null;
  let previous = metric(context, state, fluid?.saturationC ?? null, fluidC);
  if (previous.value >= 0) return { seconds: 0, mechanism: previous.mechanism };

  const steps = Math.ceil(durationS / dtS);
  for (let step = 1; step <= steps; step += 1) {
    const sources = sourceAtTemperature(
      context,
      context.rated,
      currentRatio,
      state.temperatures.winding,
      state.temperatures.magnet,
    );
    const net = netPower(
      state.temperatures,
      sources,
      context.rated.conductances,
      context.inletC,
      context.ambientC,
      fluidC,
      fluid?.conductanceKPerW ?? 0,
    );
    const nextTemperatures = Object.fromEntries(
      NODE_DEFINITIONS.map((node, index) => [
        node.id,
        state.temperatures[node.id] + (dtS * net[index]) / capacities[index],
      ]),
    ) as NodeTemperatures;
    let nextFluidC = fluidC;
    if (fluid) {
      const fluidNetW =
        fluid.conductanceKPerW *
        (nextTemperatures.jacketWall - (fluidC as number));
      nextFluidC = (fluidC as number) + (dtS * fluidNetW) / fluid.capacitanceJK;
    }
    const targetRiseK = Math.min(
      dynamics.maximumRiseK,
      sources.winding * dynamics.steadyRisePerWattKW,
    );
    const next: ThermalState = {
      temperatures: nextTemperatures,
      hotspotRiseK:
        state.hotspotRiseK + (targetRiseK - state.hotspotRiseK) * decay,
    };
    const current = metric(
      context,
      next,
      fluid?.saturationC ?? null,
      nextFluidC,
    );
    if (current.value >= 0) {
      const fraction = Math.max(
        0,
        Math.min(1, -previous.value / (current.value - previous.value)),
      );
      return {
        seconds: (step - 1 + fraction) * dtS,
        mechanism: current.mechanism,
      };
    }
    state = next;
    fluidC = nextFluidC;
    previous = current;
  }
  return { seconds: steps * dtS, mechanism: "window" };
}

function overloadEnvelope(
  context: EnvelopeContext,
  capacities: readonly number[],
): EngineeringEnvelopeResult["overload"] {
  return ([1.5, 2, 2.5] as const).map((multiplier) => {
    const ratio = multiplier;
    const duration = OVERLOAD_DURATION_S;
    const cold = integrateFailure(
      context,
      initialState(context, false),
      capacities,
      ratio,
      duration,
      TRANSIENT_DT_S,
      null,
    );
    const hot = integrateFailure(
      context,
      initialState(context, true),
      capacities,
      ratio,
      duration,
      TRANSIENT_DT_S,
      null,
    );
    return { multiplier, coldSeconds: cold.seconds, hotSeconds: hot.seconds };
  });
}

function antonneSaturationC(config: EnvelopeConfig): number {
  const pressureMmHg = config.absolutePressureBar * 750.061683;
  const pureWaterC = 1730.63 / (8.07131 - Math.log10(pressureMmHg)) - 233.426;
  return pureWaterC + (config.coolantId === "dowtherm_sr1_50" ? 8.1 : 0);
}

function coolantLossEnvelope(
  context: EnvelopeContext,
  capacities: readonly number[],
  saturationC: number,
): EngineeringEnvelopeResult["coolantLoss"] {
  const hydraulics = context.rated.hydraulics;
  const wettedAreaM2 = hydraulics.uaWK / hydraulics.convectionCoefficientWm2K;
  // At zero flow only jacket-wall/resident-fluid conduction and housing air remain.
  const fluidConductance = Math.max(
    0.1,
    (2 * hydraulics.coolant.thermalConductivityWmK * wettedAreaM2) /
      hydraulics.hydraulicDiameterM,
  );
  const fluidCapacitance =
    (hydraulics.residenceVolumeL / 1000) *
    hydraulics.coolant.densityKgM3 *
    hydraulics.coolant.specificHeatJKgK;
  const fluid = {
    initialC: (context.rated.inletC + context.rated.outletC) / 2,
    capacitanceJK: fluidCapacitance,
    conductanceKPerW: fluidConductance,
    saturationC,
  };
  const survival = (currentA: number, durationS: number): LossFailure =>
    integrateFailure(
      context,
      initialState(context, true),
      capacities,
      currentA / context.electrical.phaseCurrentA,
      durationS,
      currentA === context.electrical.phaseCurrentA ? COOLANT_DT_S : 0.5,
      fluid,
    );
  const fullLoad = survival(
    context.electrical.phaseCurrentA,
    COOLANT_LOSS_HORIZON_S,
  );
  let low = 0;
  let high = Math.max(200, context.electrical.phaseCurrentA * 2);
  let highFeasible = survival(high, 180).seconds >= 180;
  if (highFeasible) {
    low = high;
    for (let expansion = 0; expansion < 5; expansion += 1) {
      high *= 2;
      highFeasible = survival(high, 180).seconds >= 180;
      if (!highFeasible) break;
      low = high;
    }
  }
  if (highFeasible) high = low;
  for (let iteration = 0; iteration < BISECTIONS; iteration += 1) {
    const midpoint = (low + high) / 2;
    if (survival(midpoint, 180).seconds >= 180) low = midpoint;
    else high = midpoint;
  }
  return {
    survivalSeconds: finite(fullLoad.seconds, COOLANT_LOSS_HORIZON_S),
    mechanism: fullLoad.mechanism,
    limpCurrentFor180SA: finite(low),
  };
}

function improvementEnvelope(
  context: EnvelopeContext,
): EngineeringEnvelopeResult["improvements"] {
  const baselineHotspot = context.rated.endWindingHotspotC;
  const variants: Array<{
    action: string;
    run: () => EngineeringSteadyResult;
  }> = [
    {
      action: "流量翻倍（封顶 25 L/min）",
      run: () =>
        solveAt(context, { flowLMin: Math.min(25, context.flowLMin * 2) }),
    },
    {
      action: "铁芯长度 +20%",
      run: () =>
        solveAt(context, {
          geometry: {
            ...context.geometry,
            coreLengthMm: Math.min(400, context.geometry.coreLengthMm * 1.2),
          },
        }),
    },
    {
      action: "升级环氧灌封",
      run: () =>
        solveAt(context, {
          config: {
            ...context.config,
            materials: {
              ...context.config.materials,
              insulationId: "epoxy_potted",
            },
          },
        }),
    },
    {
      action: "升级硅凝胶灌封",
      run: () =>
        solveAt(context, {
          config: {
            ...context.config,
            materials: {
              ...context.config.materials,
              insulationId: "silicone_potted",
            },
          },
        }),
    },
  ];
  return variants.flatMap(({ action, run }) => {
    try {
      const hotspotReductionK = Math.max(
        0,
        baselineHotspot - run().endWindingHotspotC,
      );
      return hotspotReductionK >= 0.2 ? [{ action, hotspotReductionK }] : [];
    } catch (error) {
      if (error instanceof ThermalInputError) return [];
      throw error;
    }
  });
}

function toleranceEnvelope(
  context: EnvelopeContext,
  maximumCurrentA: number,
): EngineeringEnvelopeResult["tolerance"] {
  const baselineHotspot = context.rated.endWindingHotspotC;
  const toleranceFlowLMin = Math.max(1, context.flowLMin * 0.88);
  const expandedGapMm = computeToleranceInterferenceGapMm(
    context.config.materials,
    context.geometry,
    context.rated,
  );
  const bubbleConfig: EnvelopeConfig = {
    ...context.config,
    materials: { ...context.config.materials },
    slotResistanceScale: context.config.slotResistanceScale * 1.25,
  };
  const cases: Array<{ factor: string; run: () => EngineeringSteadyResult }> = [
    {
      factor: "间隙热膨胀失配（3σ）",
      run: () =>
        solveAt(context, {
          config: {
            ...context.config,
            materials: {
              ...context.config.materials,
              interferenceGapMm: expandedGapMm,
            },
          },
        }),
    },
    {
      factor: "槽内气泡（3σ）",
      run: () => solveAt(context, { config: bubbleConfig }),
    },
    {
      factor: "流量偏差（3σ）",
      run: () => solveAt(context, { flowLMin: toleranceFlowLMin }),
    },
  ];
  const sensitivities = cases
    .map(({ factor, run }) => {
      let increase = 0;
      try {
        increase = run().endWindingHotspotC - baselineHotspot;
      } catch (error) {
        if (!(error instanceof ThermalInputError)) throw error;
        increase = RUNAWAY_C - baselineHotspot;
      }
      return { factor, hotspotIncreaseK: Math.max(0, finite(increase)) };
    })
    .sort((a, b) => b.hotspotIncreaseK - a.hotspotIncreaseK);

  let worstHotspot = baselineHotspot;
  let worstMagnetC = context.rated.nodeTemperatures.magnet;
  try {
    const worst = solveAt(context, {
      flowLMin: toleranceFlowLMin,
      config: {
        ...bubbleConfig,
        materials: {
          ...context.config.materials,
          interferenceGapMm: expandedGapMm,
        },
      },
    });
    worstHotspot = worst.endWindingHotspotC;
    worstMagnetC = worst.nodeTemperatures.magnet;
  } catch (error) {
    if (!(error instanceof ThermalInputError)) throw error;
    worstHotspot =
      baselineHotspot +
      sensitivities.reduce((sum, item) => sum + item.hotspotIncreaseK, 0);
    worstMagnetC += sensitivities.reduce(
      (sum, item) => sum + item.hotspotIncreaseK,
      0,
    );
  }
  worstHotspot = Math.max(worstHotspot, baselineHotspot);

  const magnet = MAGNETS[context.config.materials.magnetId];
  // Hcj reaching zero is the irreversible knee for negative-alpha NdFeB grades;
  // positive-alpha ferrite instead uses its practical rated-temperature window.
  const irreversibleC =
    magnet.alphaHcjPerK < 0 ? 20 - 1 / magnet.alphaHcjPerK : magnet.ratedTempC;
  const peakCurrentRatio = Math.max(
    1,
    maximumCurrentA / context.electrical.phaseCurrentA,
  );
  // Explicit teaching approximation: each unit of peak-current ratio above
  // rated adds a 20 K temperature-equivalent armature demagnetization offset.
  const armatureDemagnetizationOffsetK = 20 * (peakCurrentRatio - 1);
  return {
    worstHotspotC: finite(worstHotspot, baselineHotspot),
    sensitivities,
    irreversibleDemagnetizationMarginC: finite(
      irreversibleC - worstMagnetC - armatureDemagnetizationOffsetK,
    ),
  };
}

/** Compute the steady, transient, fault and manufacturing-tolerance operating envelope. */
export function computeEngineeringEnvelope(
  input: EngineeringEnvelopeInput,
): EngineeringEnvelopeResult {
  const config = normalizeConfig(input.config);
  const insulationLimitC =
    input.insulationLimitC ??
    INSULATIONS[config.materials.insulationId].ratedTempC;
  if (!Number.isFinite(insulationLimitC) || insulationLimitC <= 0) {
    throw new ThermalInputError("insulationLimitC 必须为有限正温度。");
  }
  const context: EnvelopeContext = {
    geometry: input.geometry,
    electrical: input.electrical,
    config,
    inletC: input.inletC ?? 35,
    ambientC: input.ambientC ?? 25,
    flowLMin: input.flowLMin ?? 4,
    rated:
      input.currentSteady ??
      solveEngineeringSteady({
        geometry: input.geometry,
        electrical: input.electrical,
        config,
        inletC: input.inletC ?? 35,
        ambientC: input.ambientC ?? 25,
        flowLMin: input.flowLMin ?? 4,
      }),
    insulationLimitC,
    magnetLimitC: MAGNETS[config.materials.magnetId].ratedTempC,
  };
  const capacities = modelCapacities(context);
  const flow = minimumFlow(context);
  const maximumInletC = maximumInlet(context);
  const maximumS1CurrentA = maximumCurrent(context);
  const saturationC = antonneSaturationC(config);
  const peakWallC = Math.max(
    context.rated.nodeTemperatures.jacketWall,
    context.rated.outletC,
  );
  return {
    flow,
    maximumInletC,
    maximumS1CurrentA,
    overload: overloadEnvelope(context, capacities),
    improvements: improvementEnvelope(context),
    coolantLoss: coolantLossEnvelope(context, capacities, saturationC),
    boiling: { saturationC, subcoolingK: saturationC - peakWallC, peakWallC },
    tolerance: toleranceEnvelope(context, maximumS1CurrentA),
  };
}
