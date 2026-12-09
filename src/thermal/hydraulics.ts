import { getCoolantProperties, type CoolantId, type CoolantProperties } from "./coolantProps";
export type Topology = "helix" | "axial_serpentine";
export type PumpId = "manual" | "pump_40w" | "pump_80w" | "pump_150w";
export interface WaterwayConfig { topology: Topology; turns: number; widthRatio: number; parallelPaths: 1 | 2; }
export interface HydraulicGeometry { channelRadiusM: number; coreLengthM: number; jacketThicknessM: number; }
export interface HydraulicInput extends HydraulicGeometry { flowLMin: number; coolantId: CoolantId; inletC: number; waterway: WaterwayConfig; }
export interface HydraulicResult {
  flowLMin: number; coolant: CoolantProperties; hydraulicDiameterM: number; pathLengthM: number; totalPasses: number; velocityMs: number; reynolds: number;
  regime: "laminar" | "transitional" | "turbulent"; nusselt: number; convectionCoefficientWm2K: number; uaWK: number; pressureDropKPa: number; localPressureShare: number;
  residenceVolumeL: number; pumpPowerW: number;
}
export interface PumpCurve { shutoffKPa: number; maxFlowLMin: number; externalKPaAt10: number; }
export interface SolvePumpOperatingPointInput {
  pumpId: PumpId; coolantId: CoolantId; inletC: number; waterway: WaterwayConfig; geometry: HydraulicGeometry; flowLMin?: number;
}
export interface PumpOperatingPoint { flowLMin: number; hydraulics: HydraulicResult; pumpHeadKPa: number; systemDropKPa: number; residualKPa: number; }
export const DEFAULT_WATERWAY: WaterwayConfig = Object.freeze({
  topology: "helix", turns: 6, widthRatio: 0.72, parallelPaths: 1,
});
export const PUMP_CURVES: Record<PumpId, PumpCurve> = Object.freeze({
  manual: Object.freeze({ shutoffKPa: 0, maxFlowLMin: Number.POSITIVE_INFINITY, externalKPaAt10: 0 }),
  pump_40w: Object.freeze({ shutoffKPa: 55, maxFlowLMin: 14, externalKPaAt10: 16 }),
  pump_80w: Object.freeze({ shutoffKPa: 95, maxFlowLMin: 22, externalKPaAt10: 18 }),
  pump_150w: Object.freeze({ shutoffKPa: 155, maxFlowLMin: 30, externalKPaAt10: 20 }),
}); const TAU = 2 * Math.PI; const AXIAL_EFFECTIVENESS = 0.89; const PUMP_EFFICIENCY = 0.45; const F_TURB_4000 = Math.min(0.08, Math.max(0.005, 0.3164 * 4000 ** -0.25));
const F_LAM_2300 = 64 / 2300;
export type WaterwayErrors = Partial<Record<keyof WaterwayConfig, string>>;
export function validateWaterway(config: WaterwayConfig): WaterwayErrors {
  if (typeof config !== "object" || config === null) return { topology: "waterway must be an object." };
  const errors: WaterwayErrors = {};
  if (config.topology !== "helix" && config.topology !== "axial_serpentine") errors.topology = "topology must be helix or axial_serpentine.";
  if (!Number.isInteger(config.turns) || config.turns < 4 || config.turns > 12) errors.turns = "turns must be an integer from 4 to 12.";
  if (!Number.isFinite(config.widthRatio) || config.widthRatio < 0.4 || config.widthRatio > 0.85) errors.widthRatio = "widthRatio must be within 0.40–0.85.";
  if (config.parallelPaths !== 1 && config.parallelPaths !== 2) errors.parallelPaths = "parallelPaths must be 1 or 2."; return errors;
}
function reqPos(v: number, name: string): void {
  if (!Number.isFinite(v)) throw new TypeError(`${name} must be a finite number.`); if (v <= 0) throw new RangeError(`${name} must be greater than zero.`);
}
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export function blasiusFrictionFactor(reynolds: number): number { reqPos(reynolds, "reynolds"); return clamp(0.3164 * Math.sqrt(1 / Math.sqrt(reynolds)), 0.005, 0.08); }
function frictionAt(re: number): number {
  if (re < 2300) return 64 / re;
  if (re <= 4000) return F_LAM_2300 + ((re - 2300) / 1700) * (F_TURB_4000 - F_LAM_2300);
  return clamp(0.3164 * Math.sqrt(1 / Math.sqrt(re)), 0.005, 0.08);
}
export function gnielinskiNusselt(reynolds: number, prandtl: number, friction = blasiusFrictionFactor(reynolds)): number {
  reqPos(reynolds, "reynolds"); reqPos(prandtl, "prandtl"); const f8 = friction * 0.125;
  return clamp((f8 * (reynolds - 1000) * prandtl) / (1 + 12.7 * Math.sqrt(f8) * (prandtl ** (2 / 3) - 1)), 3.6, 1000);
}
function nusseltAt(re: number, pr: number, pr23Minus1: number): number {
  if (re < 2300) return 4.36;
  const f8_4000 = F_TURB_4000 * 0.125; const nu4000 = clamp((f8_4000 * 3000 * pr) / (1 + 12.7 * Math.sqrt(f8_4000) * pr23Minus1), 3.6, 1000);
  if (re <= 4000) return 4.36 + ((re - 2300) / 1700) * (nu4000 - 4.36);
  const f8 = clamp(0.3164 * Math.sqrt(1 / Math.sqrt(re)), 0.005, 0.08) * 0.125; return clamp((f8 * (re - 1000) * pr) / (1 + 12.7 * Math.sqrt(f8) * pr23Minus1), 3.6, 1000);
}
export function darcyPressureDropPa(input: { reynolds: number; lengthM: number; diameterM: number; densityKgM3: number; velocityMs: number; friction?: number; }): number {
  const f = input.friction ?? blasiusFrictionFactor(input.reynolds);
  return f * (input.lengthM / input.diameterM) * 0.5 * input.densityKgM3 * input.velocityMs * input.velocityMs;
}
interface ChannelGeom {
  coolant: CoolantProperties; hydraulicDiameterM: number; pathLengthM: number; totalPasses: number; effectiveAreaM2: number; wettedPerimeterM: number; parallelPaths: 1 | 2;
  isAxial: boolean; localLossCoeff: number; residenceVolumeL: number; rePerFlowLMin: number; velPerFlowLMin: number; pr: number; pr23Minus1: number;
}
function prepareChannel(g: HydraulicGeometry, ww: WaterwayConfig, coolantId: CoolantId, inletC: number): ChannelGeom {
  reqPos(g.channelRadiusM, "channelRadiusM"); reqPos(g.coreLengthM, "coreLengthM"); reqPos(g.jacketThicknessM, "jacketThicknessM");
  const errs = Object.values(validateWaterway(ww)); if (errs.length > 0) throw new RangeError(`Invalid waterway: ${errs.join(" ")}`);
  const coolant = getCoolantProperties(coolantId, inletC); const depth = clamp(g.jacketThicknessM * 0.35, 0.0025, 0.006); const circ = TAU * g.channelRadiusM;
  const isAxial = ww.topology === "axial_serpentine"; const pitchM = g.coreLengthM / ww.turns; const widthM = ww.widthRatio * pitchM;
  let pathLengthM: number, totalPasses: number, bends: number;
  if (isAxial) {
    totalPasses = Math.round(circ / pitchM);
    if (totalPasses < 1) throw new RangeError("The geometry produces no axial serpentine passes; increase channelRadiusM or coreLengthM.");
    const passesPerPath = ww.parallelPaths === 2 ? Math.max(2, Math.round(totalPasses / 2)) : totalPasses; pathLengthM = passesPerPath * g.coreLengthM;
    bends = passesPerPath - 1;
  } else { pathLengthM = (ww.turns * Math.hypot(circ, pitchM * ww.parallelPaths)) / ww.parallelPaths; totalPasses = ww.turns; bends = 0; }
  const effectiveAreaM2 = widthM * depth * (isAxial ? AXIAL_EFFECTIVENESS : 1); const wettedPerimeterM = 2 * (widthM + depth);
  const hydraulicDiameterM = (4 * effectiveAreaM2) / wettedPerimeterM; const velPerFlowLMin = 1 / (60000 * ww.parallelPaths * effectiveAreaM2);
  const rePerFlowLMin = (coolant.densityKgM3 * velPerFlowLMin * hydraulicDiameterM) / coolant.viscosityPaS;
  const pr = (coolant.specificHeatJKgK * coolant.viscosityPaS) / coolant.thermalConductivityWmK;
  return {
    coolant, hydraulicDiameterM, pathLengthM, totalPasses, effectiveAreaM2, wettedPerimeterM,
    parallelPaths: ww.parallelPaths, isAxial,
    localLossCoeff: isAxial ? 2.2 * bends : 0.4 + 0.1 * ww.turns,
    residenceVolumeL: effectiveAreaM2 * pathLengthM * ww.parallelPaths * 1000,
    rePerFlowLMin, velPerFlowLMin, pr, pr23Minus1: pr ** (2 / 3) - 1,
  };
}
function pressureDropFastKPa(ch: ChannelGeom, flowLMin: number): number {
  const v = flowLMin * ch.velPerFlowLMin; const re = flowLMin * ch.rePerFlowLMin; const dynKPa = 0.0005 * ch.coolant.densityKgM3 * v * v;
  return dynKPa * (frictionAt(re) * (ch.pathLengthM / ch.hydraulicDiameterM) + ch.localLossCoeff);
}
function buildResultFromChannel(ch: ChannelGeom, flowLMin: number): HydraulicResult {
  const velocityMs = flowLMin * ch.velPerFlowLMin; const reynolds = flowLMin * ch.rePerFlowLMin; const nusselt = nusseltAt(reynolds, ch.pr, ch.pr23Minus1);
  const convectionCoefficientWm2K = (nusselt * ch.coolant.thermalConductivityWmK) / ch.hydraulicDiameterM;
  const uaWK = convectionCoefficientWm2K * ch.wettedPerimeterM * ch.pathLengthM * ch.parallelPaths * (ch.isAxial ? AXIAL_EFFECTIVENESS : 1);
  const dynKPa = 0.0005 * ch.coolant.densityKgM3 * velocityMs * velocityMs; const darcyKPa = dynKPa * frictionAt(reynolds) * (ch.pathLengthM / ch.hydraulicDiameterM);
  const localKPa = dynKPa * ch.localLossCoeff; const pressureDropKPa = darcyKPa + localKPa;
  return {
    flowLMin, coolant: ch.coolant, hydraulicDiameterM: ch.hydraulicDiameterM, pathLengthM: ch.pathLengthM,
    totalPasses: ch.totalPasses, velocityMs, reynolds,
    regime: reynolds < 2300 ? "laminar" : reynolds <= 4000 ? "transitional" : "turbulent",
    nusselt, convectionCoefficientWm2K, uaWK, pressureDropKPa,
    localPressureShare: localKPa / pressureDropKPa,
    residenceVolumeL: ch.residenceVolumeL,
    pumpPowerW: ((flowLMin / 60000) * pressureDropKPa * 1000) / PUMP_EFFICIENCY,
  };
}
export function computeHydraulics(input: HydraulicInput): HydraulicResult {
  reqPos(input.flowLMin, "flowLMin"); return buildResultFromChannel(prepareChannel(input, input.waterway, input.coolantId, input.inletC), input.flowLMin);
}
const PUMP_OP_CACHE = new Map<string, PumpOperatingPoint>();
export function solvePumpOperatingPoint(input: SolvePumpOperatingPointInput): PumpOperatingPoint {
  if (!Object.hasOwn(PUMP_CURVES, input.pumpId)) throw new TypeError(`Unsupported pumpId: ${String(input.pumpId)}.`); const pump = PUMP_CURVES[input.pumpId];
  if (input.pumpId === "manual") {
    const flowLMin = input.flowLMin ?? 4;
    const hydraulics = computeHydraulics({ ...input.geometry, flowLMin, coolantId: input.coolantId, inletC: input.inletC, waterway: input.waterway });
    return { flowLMin, hydraulics, pumpHeadKPa: 0, systemDropKPa: hydraulics.pressureDropKPa, residualKPa: -hydraulics.pressureDropKPa };
  }
  const key = `${input.pumpId}:${input.coolantId}:${input.inletC}:${input.waterway.topology}:${input.waterway.turns}:${input.waterway.widthRatio}:${input.waterway.parallelPaths}:${input.geometry.channelRadiusM}:${input.geometry.coreLengthM}:${input.geometry.jacketThicknessM}`;
  const cached = PUMP_OP_CACHE.get(key); if (cached) return cached;
  const ch = prepareChannel(input.geometry, input.waterway, input.coolantId, input.inletC);
  const evalRes = (q: number) => pump.shutoffKPa * (1 - (q / pump.maxFlowLMin) ** 1.75) - (pressureDropFastKPa(ch, q) + pump.externalKPaAt10 * (q * 0.1) * (q * 0.1));
  let lo = 1e-9, hi = pump.maxFlowLMin; let fLo = pump.shutoffKPa, fHi = evalRes(hi); let flowLMin = hi * 0.5, residualKPa = 0;
  for (let i = 0; i < 40; i += 1) {
    const denom = fHi - fLo; let next = Math.abs(denom) > 1e-18 ? hi - (fHi * (hi - lo)) / denom : (lo + hi) * 0.5;
    if (!(next > lo + 1e-12 * (hi - lo) && next < hi - 1e-12 * (hi - lo)) || (i & 3) === 3) { next = (lo + hi) * 0.5; }
    flowLMin = next; residualKPa = evalRes(flowLMin); if (Math.abs(residualKPa) < 1e-11 || hi - lo < 1e-13) break;
    if (residualKPa > 0) { lo = flowLMin; fLo = residualKPa; if ((i & 1) === 1) fHi *= 0.5; } else { hi = flowLMin; fHi = residualKPa; if ((i & 1) === 1) fLo *= 0.5; }
  }
  const hydraulics = buildResultFromChannel(ch, flowLMin); const pumpHeadKPa = pump.shutoffKPa * (1 - (flowLMin / pump.maxFlowLMin) ** 1.75);
  const systemDropKPa = hydraulics.pressureDropKPa + pump.externalKPaAt10 * (flowLMin * 0.1) ** 2; residualKPa = pumpHeadKPa - systemDropKPa;
  if (!Number.isFinite(residualKPa) || Math.abs(residualKPa) >= 1e-8) {
    throw new Error(`Pump ${input.pumpId} failed to converge: residual ${residualKPa} kPa exceeds 1e-8 kPa.`);
  }
  if (flowLMin < 1 || flowLMin > 25) {
    throw new RangeError(`Pump ${input.pumpId} operating point ${flowLMin.toFixed(3)} L/min is outside the supported 1–25 L/min range; check the waterway and pump selection.`);
  }
  const out: PumpOperatingPoint = { flowLMin, hydraulics, pumpHeadKPa, systemDropKPa, residualKPa }; if (PUMP_OP_CACHE.size >= 128) PUMP_OP_CACHE.clear();
  PUMP_OP_CACHE.set(key, out); return out;
}
