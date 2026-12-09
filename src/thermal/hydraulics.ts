import { getCoolantProperties } from "./coolantProps";
import type { CoolantId, CoolantProperties } from "./coolantProps";

export type Topology = "helix" | "axial_serpentine";
export type PumpId = "manual" | "pump_40w" | "pump_80w" | "pump_150w";

export interface WaterwayConfig {
  topology: Topology;
  turns: number;
  widthRatio: number;
  parallelPaths: 1 | 2;
}

export interface HydraulicGeometry {
  channelRadiusM: number;
  coreLengthM: number;
  jacketThicknessM: number;
}

export interface HydraulicInput extends HydraulicGeometry {
  flowLMin: number;
  coolantId: CoolantId;
  inletC: number;
  waterway: WaterwayConfig;
}

export interface HydraulicResult {
  flowLMin: number;
  coolant: CoolantProperties;
  hydraulicDiameterM: number;
  pathLengthM: number;
  totalPasses: number;
  velocityMs: number;
  reynolds: number;
  regime: "laminar" | "transitional" | "turbulent";
  nusselt: number;
  convectionCoefficientWm2K: number;
  uaWK: number;
  pressureDropKPa: number;
  localPressureShare: number;
  residenceVolumeL: number;
  pumpPowerW: number;
}

export interface PumpCurve {
  shutoffKPa: number;
  maxFlowLMin: number;
  externalKPaAt10: number;
}

export interface SolvePumpOperatingPointInput {
  pumpId: PumpId;
  coolantId: CoolantId;
  inletC: number;
  waterway: WaterwayConfig;
  geometry: HydraulicGeometry;
  /** Used only by the manual pump; defaults to 4 L/min. */
  flowLMin?: number;
}

export interface PumpOperatingPoint {
  flowLMin: number;
  hydraulics: HydraulicResult;
  pumpHeadKPa: number;
  /** Jacket/system-waterway drop plus the pump's external circuit drop. */
  systemDropKPa: number;
  /** pumpHeadKPa - systemDropKPa. */
  residualKPa: number;
}

export const DEFAULT_WATERWAY: WaterwayConfig = Object.freeze({
  topology: "helix",
  turns: 6,
  widthRatio: 0.72,
  parallelPaths: 1,
});

export const PUMP_CURVES: Record<PumpId, PumpCurve> = Object.freeze({
  manual: Object.freeze({
    shutoffKPa: 0,
    maxFlowLMin: Number.POSITIVE_INFINITY,
    externalKPaAt10: 0,
  }),
  pump_40w: Object.freeze({
    shutoffKPa: 55,
    maxFlowLMin: 14,
    externalKPaAt10: 16,
  }),
  pump_80w: Object.freeze({
    shutoffKPa: 95,
    maxFlowLMin: 22,
    externalKPaAt10: 18,
  }),
  pump_150w: Object.freeze({
    shutoffKPa: 155,
    maxFlowLMin: 30,
    externalKPaAt10: 20,
  }),
});

const TAU = 2 * Math.PI;
const AXIAL_EFFECTIVENESS = 0.89;
const PUMP_EFFICIENCY = 0.45;
const MIN_OPERATING_FLOW_L_MIN = 1;
const MAX_OPERATING_FLOW_L_MIN = 25;
const PUMP_RESIDUAL_TOLERANCE_KPA = 1e-8;
const PUMP_BISECTION_ITERATIONS = 80;

export type WaterwayErrors = Partial<Record<keyof WaterwayConfig, string>>;

/** Validate the user-facing waterway controls without throwing. */
export function validateWaterway(config: WaterwayConfig): WaterwayErrors {
  if (typeof config !== "object" || config === null) {
    return { topology: "waterway must be an object." };
  }

  const errors: WaterwayErrors = {};
  if (config.topology !== "helix" && config.topology !== "axial_serpentine") {
    errors.topology = "topology must be helix or axial_serpentine.";
  }
  if (
    !Number.isInteger(config.turns) ||
    config.turns < 4 ||
    config.turns > 12
  ) {
    errors.turns = "turns must be an integer from 4 to 12.";
  }
  if (
    !Number.isFinite(config.widthRatio) ||
    config.widthRatio < 0.4 ||
    config.widthRatio > 0.85
  ) {
    errors.widthRatio = "widthRatio must be within 0.40–0.85.";
  }
  if (config.parallelPaths !== 1 && config.parallelPaths !== 2) {
    errors.parallelPaths = "parallelPaths must be 1 or 2.";
  }
  return errors;
}

function requireValidWaterway(config: WaterwayConfig): void {
  const errors = validateWaterway(config);
  const messages = Object.values(errors);
  if (messages.length > 0) {
    throw new RangeError(`Invalid waterway: ${messages.join(" ")}`);
  }
}

function requirePositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number.`);
  }
  if (value <= 0) {
    throw new RangeError(`${name} must be greater than zero.`);
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/** Blasius smooth-pipe Darcy friction factor for turbulent flow. */
export function blasiusFrictionFactor(reynolds: number): number {
  requirePositiveFinite(reynolds, "reynolds");
  return clamp(0.3164 * reynolds ** -0.25, 0.005, 0.08);
}

function turbulentFrictionFactor(reynolds: number): number {
  return blasiusFrictionFactor(reynolds);
}

function frictionFactor(reynolds: number): number {
  const laminarAt2300 = 64 / 2300;
  if (reynolds < 2300) return 64 / reynolds;
  if (reynolds <= 4000) {
    const fraction = (reynolds - 2300) / (4000 - 2300);
    return (
      laminarAt2300 + fraction * (turbulentFrictionFactor(4000) - laminarAt2300)
    );
  }
  return turbulentFrictionFactor(reynolds);
}

/** Gnielinski correlation; the viscosity ratio is one for coolant heating. */
export function gnielinskiNusselt(
  reynolds: number,
  prandtl: number,
  friction = blasiusFrictionFactor(reynolds),
): number {
  requirePositiveFinite(reynolds, "reynolds");
  requirePositiveFinite(prandtl, "prandtl");
  const fOver8 = friction / 8;
  const denominator = 1 + 12.7 * Math.sqrt(fOver8) * (prandtl ** (2 / 3) - 1);
  return clamp((fOver8 * (reynolds - 1000) * prandtl) / denominator, 3.6, 1000);
}

function turbulentNusselt(
  reynolds: number,
  prandtl: number,
  friction: number,
): number {
  return gnielinskiNusselt(reynolds, prandtl, friction);
}

function nusseltNumber(reynolds: number, prandtl: number): number {
  if (reynolds < 2300) return 4.36;
  const turbulentAt4000 = turbulentNusselt(
    4000,
    prandtl,
    turbulentFrictionFactor(4000),
  );
  if (reynolds <= 4000) {
    return (
      4.36 + ((reynolds - 2300) / (4000 - 2300)) * (turbulentAt4000 - 4.36)
    );
  }
  return turbulentNusselt(reynolds, prandtl, turbulentFrictionFactor(reynolds));
}

export function darcyPressureDropPa(input: {
  reynolds: number;
  lengthM: number;
  diameterM: number;
  densityKgM3: number;
  velocityMs: number;
  friction?: number;
}): number {
  const friction = input.friction ?? blasiusFrictionFactor(input.reynolds);
  return (
    friction *
    (input.lengthM / input.diameterM) *
    0.5 *
    input.densityKgM3 *
    input.velocityMs ** 2
  );
}

/** Compute one hydraulic operating state at a requested total flow. */
export function computeHydraulics(input: HydraulicInput): HydraulicResult {
  requirePositiveFinite(input.channelRadiusM, "channelRadiusM");
  requirePositiveFinite(input.coreLengthM, "coreLengthM");
  requirePositiveFinite(input.jacketThicknessM, "jacketThicknessM");
  requirePositiveFinite(input.flowLMin, "flowLMin");
  requireValidWaterway(input.waterway);

  const coolant = getCoolantProperties(input.coolantId, input.inletC);
  const { topology, turns, widthRatio, parallelPaths } = input.waterway;
  const radius = input.channelRadiusM;
  const length = input.coreLengthM;
  const depth = clamp(input.jacketThicknessM * 0.35, 0.0025, 0.006);
  const circumference = TAU * radius;
  const isAxial = topology === "axial_serpentine";

  const pitchM = length / turns;
  let widthM: number;
  let pathLengthM: number;
  let totalPasses: number;
  let bends: number;
  if (isAxial) {
    totalPasses = Math.round(circumference / pitchM);
    if (totalPasses < 1) {
      throw new RangeError(
        "The geometry produces no axial serpentine passes; increase channelRadiusM or coreLengthM.",
      );
    }
    const passesPerPath =
      parallelPaths === 2
        ? Math.max(2, Math.round(totalPasses / parallelPaths))
        : totalPasses;
    widthM = widthRatio * pitchM;
    pathLengthM = passesPerPath * length;
    bends = passesPerPath - 1;
  } else {
    widthM = widthRatio * pitchM;
    pathLengthM =
      (turns * Math.hypot(circumference, pitchM * parallelPaths)) /
      parallelPaths;
    totalPasses = turns;
    bends = 0;
  }

  const effectiveAreaM2 = widthM * depth * (isAxial ? AXIAL_EFFECTIVENESS : 1);
  const wettedPerimeterM = 2 * (widthM + depth);
  const hydraulicDiameterM = (4 * effectiveAreaM2) / wettedPerimeterM;
  const flowM3S = input.flowLMin / 60000;
  const branchFlowM3S = flowM3S / parallelPaths;
  const velocityMs = branchFlowM3S / effectiveAreaM2;
  const reynolds =
    (coolant.densityKgM3 * velocityMs * hydraulicDiameterM) /
    coolant.viscosityPaS;
  const prandtl =
    (coolant.specificHeatJKgK * coolant.viscosityPaS) /
    coolant.thermalConductivityWmK;
  const nusselt = nusseltNumber(reynolds, prandtl);
  const convectionCoefficientWm2K =
    (nusselt * coolant.thermalConductivityWmK) / hydraulicDiameterM;
  const uaWK =
    convectionCoefficientWm2K *
    wettedPerimeterM *
    pathLengthM *
    parallelPaths *
    (isAxial ? AXIAL_EFFECTIVENESS : 1);

  const dynamicPressurePa = 0.5 * coolant.densityKgM3 * velocityMs ** 2;
  const darcyPressureKPa =
    darcyPressureDropPa({
      reynolds,
      lengthM: pathLengthM,
      diameterM: hydraulicDiameterM,
      densityKgM3: coolant.densityKgM3,
      velocityMs,
      friction: frictionFactor(reynolds),
    }) / 1000;
  // Helical curvature is continuous and has a small minor-loss allowance.
  // Every axial U-bend uses the explicitly specified loss coefficient.
  const localLossCoefficient = isAxial ? 2.2 * bends : 0.4 + 0.1 * turns;
  const localPressureKPa = (localLossCoefficient * dynamicPressurePa) / 1000;
  const pressureDropKPa = darcyPressureKPa + localPressureKPa;
  const residenceVolumeL = effectiveAreaM2 * pathLengthM * parallelPaths * 1000;

  return {
    flowLMin: input.flowLMin,
    coolant,
    hydraulicDiameterM,
    pathLengthM,
    totalPasses,
    velocityMs,
    reynolds,
    regime:
      reynolds < 2300
        ? "laminar"
        : reynolds <= 4000
          ? "transitional"
          : "turbulent",
    nusselt,
    convectionCoefficientWm2K,
    uaWK,
    pressureDropKPa,
    localPressureShare: localPressureKPa / pressureDropKPa,
    residenceVolumeL,
    pumpPowerW: (flowM3S * pressureDropKPa * 1000) / PUMP_EFFICIENCY,
  };
}

function externalPressureKPa(pump: PumpCurve, flowLMin: number): number {
  return pump.externalKPaAt10 * (flowLMin / 10) ** 2;
}

function pumpHeadKPa(pump: PumpCurve, flowLMin: number): number {
  return pump.shutoffKPa * (1 - (flowLMin / pump.maxFlowLMin) ** 1.75);
}

/** Solve pump head = waterway drop + external circuit drop by 80 bisections. */
export function solvePumpOperatingPoint(
  input: SolvePumpOperatingPointInput,
): PumpOperatingPoint {
  if (!Object.hasOwn(PUMP_CURVES, input.pumpId)) {
    throw new TypeError(`Unsupported pumpId: ${String(input.pumpId)}.`);
  }
  const pump = PUMP_CURVES[input.pumpId];

  if (input.pumpId === "manual") {
    const flowLMin = input.flowLMin ?? 4;
    const hydraulics = computeHydraulics({
      ...input.geometry,
      flowLMin,
      coolantId: input.coolantId,
      inletC: input.inletC,
      waterway: input.waterway,
    });
    const pumpHeadKPaValue = 0;
    const systemDropKPa = hydraulics.pressureDropKPa;
    return {
      flowLMin,
      hydraulics,
      pumpHeadKPa: pumpHeadKPaValue,
      systemDropKPa,
      residualKPa: pumpHeadKPaValue - systemDropKPa,
    };
  }

  let lowFlow = 0;
  let highFlow = pump.maxFlowLMin;
  let flowLMin = 0;
  let hydraulics: HydraulicResult | undefined;
  let pumpHeadKPaValue = 0;
  let systemDropKPa = 0;
  let residualKPa = 0;

  for (
    let iteration = 0;
    iteration < PUMP_BISECTION_ITERATIONS;
    iteration += 1
  ) {
    flowLMin = (lowFlow + highFlow) / 2;
    hydraulics = computeHydraulics({
      ...input.geometry,
      flowLMin,
      coolantId: input.coolantId,
      inletC: input.inletC,
      waterway: input.waterway,
    });
    pumpHeadKPaValue = pumpHeadKPa(pump, flowLMin);
    systemDropKPa =
      hydraulics.pressureDropKPa + externalPressureKPa(pump, flowLMin);
    residualKPa = pumpHeadKPaValue - systemDropKPa;
    if (residualKPa > 0) lowFlow = flowLMin;
    else highFlow = flowLMin;
  }

  if (
    !hydraulics ||
    !Number.isFinite(residualKPa) ||
    Math.abs(residualKPa) >= PUMP_RESIDUAL_TOLERANCE_KPA
  ) {
    throw new Error(
      `Pump ${input.pumpId} failed to converge: residual ${residualKPa} kPa exceeds 1e-8 kPa.`,
    );
  }
  if (
    flowLMin < MIN_OPERATING_FLOW_L_MIN ||
    flowLMin > MAX_OPERATING_FLOW_L_MIN
  ) {
    throw new RangeError(
      `Pump ${input.pumpId} operating point ${flowLMin.toFixed(3)} L/min is outside the supported 1–25 L/min range; check the waterway and pump selection.`,
    );
  }

  return {
    flowLMin,
    hydraulics,
    pumpHeadKPa: pumpHeadKPaValue,
    systemDropKPa,
    residualKPa,
  };
}
