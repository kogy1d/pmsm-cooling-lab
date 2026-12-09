import { AMBIENT_RESISTANCE_K_PER_W, NODE_DEFINITIONS } from "./baseline";
import { ThermalInputError } from "./errors";
import {
  computeEndWindingDynamics,
  createSteadySweepEvaluator,
  DEFAULT_ENGINEERING_CONFIG,
  resolveCoolingArchitecture,
  resolveRotorTopology,
  solveEngineeringSteady,
  type EngineeringConfig,
  type EngineeringSteadyResult,
} from "./engineeringModel"; import { CONDUCTORS, hairpinAcLossRatioAt20C, INSULATIONS, MAGNETS, WIRE_DEFINITIONS, type MaterialSelection } from "./materials";
import { computeGeometryElectricalScaling } from "./scaling";
import { DEFAULT_ELECTRICAL, type ElectricalConfig, type MotorGeometry } from "../viewer/geometry";
export interface EngineeringEnvelopeInput {
  geometry: MotorGeometry; electrical: ElectricalConfig; config: EngineeringConfig; inletC?: number; ambientC?: number; flowLMin?: number;
  currentSteady?: EngineeringSteadyResult; insulationLimitC?: number;
}
export interface EngineeringEnvelopeResult {
  flow: { minimumLMin: number; status: "feasible" | "unsolvableByFlow"; overTemperatureK: number }; maximumInletC: number; maximumS1CurrentA: number;
  overload: Array<{ multiplier: 1.5 | 2 | 2.5; coldSeconds: number; hotSeconds: number }>; improvements: Array<{ action: string; hotspotReductionK: number }>;
  coolantLoss: { survivalSeconds: number; mechanism: "winding" | "magnet" | "boiling" | "window"; limpCurrentFor180SA: number };
  boiling: { saturationC: number; subcoolingK: number; peakWallC: number };
  tolerance: { worstHotspotC: number; sensitivities: Array<{ factor: string; hotspotIncreaseK: number }>; irreversibleDemagnetizationMarginC: number; };
}
const BISECTIONS = 12; const OVERLOAD_DURATION_S = 600; const COOLANT_LOSS_HORIZON_S = 7200; const TRANSIENT_DT_S = 5; const COOLANT_DT_S = 5; const RUNAWAY_C = 600;
interface EnvelopeContext {
  geometry: MotorGeometry; electrical: ElectricalConfig; config: EngineeringConfig; inletC: number; ambientC: number; flowLMin: number; rated: EngineeringSteadyResult;
  insulationLimitC: number; magnetLimitC: number;
}
interface LossFailure { seconds: number; mechanism: "winding" | "magnet" | "boiling" | "window"; }
const finite = (v: number, fb = 0) => (Number.isFinite(v) ? v : fb);
function normalizeConfig(c: EngineeringConfig): EngineeringConfig {
  return {
    ...c,
    materials: { ...c.materials },
    waterway: { ...c.waterway },
    manualLossesW: { ...c.manualLossesW },
    absolutePressureBar: c.absolutePressureBar ?? DEFAULT_ENGINEERING_CONFIG.absolutePressureBar,
    slotResistanceScale: c.slotResistanceScale ?? 1,
    contactResistanceScale: c.contactResistanceScale ?? 1,
    missionProfileId: c.missionProfileId ?? "standard_step",
  };
}
function solveAt(
  ctx: EnvelopeContext,
  patch: Partial<{ inletC: number; flowLMin: number; currentA: number; electrical: Partial<ElectricalConfig>; geometry: MotorGeometry; config: EngineeringConfig }> = {},
): EngineeringSteadyResult {
  const currentA = patch.currentA ?? ctx.electrical.phaseCurrentA;
  const refCurRatio =
    ctx.electrical.phaseCurrentA !== DEFAULT_ELECTRICAL.phaseCurrentA
      ? ctx.electrical.phaseCurrentA / DEFAULT_ELECTRICAL.phaseCurrentA
      : ctx.electrical.ratedPowerKw / DEFAULT_ELECTRICAL.ratedPowerKw;
  const electrical: ElectricalConfig =
    currentA > 200
      ? {
          ...ctx.electrical,
          phaseCurrentA: DEFAULT_ELECTRICAL.phaseCurrentA,
          ratedPowerKw: (DEFAULT_ELECTRICAL.ratedPowerKw * refCurRatio * currentA) / ctx.electrical.phaseCurrentA,
        }
      : { ...ctx.electrical, phaseCurrentA: currentA };
  const baseCfg = patch.config ?? ctx.config; const flowCfg: EngineeringConfig = patch.flowLMin === undefined ? baseCfg : { ...baseCfg, pumpId: "manual" };
  const config: EngineeringConfig =
    flowCfg.lossMode === "manual"
      ? {...flowCfg, manualLossesW: {...flowCfg.manualLossesW, winding: flowCfg.manualLossesW.winding * (currentA / ctx.electrical.phaseCurrentA) ** 2 } }
      : flowCfg;
  const baseTorqueNm = (9549.2966 * ctx.electrical.ratedPowerKw) / Math.max(1, ctx.electrical.speedRpm);
  const operatingSpeedRpm = patch.electrical?.speedRpm ?? ctx.electrical.speedRpm;
  const operatingTorqueNm = baseTorqueNm * (currentA / Math.max(1e-6, ctx.electrical.phaseCurrentA));
  return solveEngineeringSteady({
    geometry: patch.geometry ?? ctx.geometry,
    electrical: { ...electrical, ...patch.electrical },
    config,
    inletC: patch.inletC ?? ctx.inletC,
    ambientC: ctx.ambientC,
    flowLMin: patch.flowLMin ?? ctx.flowLMin,
    operatingSpeedRpm,
    operatingTorqueNm,
    skipValidation: true,
  });
}
function maximumInlet(ctx: EnvelopeContext, sweep: ReturnType<typeof createSteadySweepEvaluator>, effFlow: number, usePump: boolean): number {
  const okSample = (s: { hotspotC: number; magnetC: number } | null) => Boolean(s && s.hotspotC <= ctx.insulationLimitC && s.magnetC <= ctx.magnetLimitC);
  if (okSample(sweep.evalBoundaryFlowInlet(effFlow, 85, usePump))) return 85;
  if (!okSample(sweep.evalBoundaryFlowInlet(effFlow, 5, usePump))) return 5;
  let lo = 5, hi = 85;
  for (let i = 0; i < BISECTIONS; i += 1) { const mid = (lo + hi) * 0.5; if (okSample(sweep.evalBoundaryFlowInlet(effFlow, mid, usePump))) lo = mid; else hi = mid; }
  return lo;
}
function maximumCurrent(ctx: EnvelopeContext): number {
  const s1Cfg: EngineeringConfig = { ...ctx.config, lossModel: "s1_map" };
  const evaluator = createSteadySweepEvaluator({
    geometry: ctx.geometry,
    electrical: ctx.electrical,
    config: s1Cfg,
    inletC: ctx.inletC,
    ambientC: ctx.ambientC,
    flowLMin: ctx.flowLMin,
    precomputedHydraulics: { flowLMin: ctx.rated.hydraulics.flowLMin, hydraulics: ctx.rated.hydraulics },
  }); const speed = ctx.electrical.speedRpm; const acV = ctx.electrical.dcBusVoltageV; const baseTorque = (9549.2966 * ctx.electrical.ratedPowerKw) / Math.max(1, speed);
  const baseCur = Math.max(1e-6, ctx.electrical.phaseCurrentA);
  const okAt = (curA: number): boolean => {
    const s = evaluator.evalS1Point(speed, curA, acV, baseTorque * (curA / baseCur)); return Boolean(s && s.hotspotC <= ctx.insulationLimitC && s.magnetC <= ctx.magnetLimitC);
  }; if (!okAt(1)) return 1;
  let lo = 1, hi = Math.max(200, ctx.electrical.phaseCurrentA * 2); let hiOk = false;
  for (let exp = 0; exp < 6; exp += 1) { hiOk = okAt(hi); if (!hiOk) break; lo = hi; hi *= 2; }
  if (hiOk) return lo;
  for (let i = 0; i < 24; i += 1) { const mid = (lo + hi) * 0.5; if (okAt(mid)) lo = mid; else hi = mid; }
  return lo;
}
export interface TemperatureAdjustedWindingLossInput {
  config: EngineeringConfig; geometry: MotorGeometry; electrical: ElectricalConfig; reference: EngineeringSteadyResult; currentRatio: number; windingC: number;
  magnetC: number;
}
export function computeTemperatureAdjustedWindingLoss(input: TemperatureAdjustedWindingLossInput): number {
  const { config, geometry, electrical, reference, currentRatio, windingC, magnetC } = input; const ratio = Math.max(0, currentRatio);
  const scaledRefW = reference.heatSources.winding * ratio * ratio; if (!config.resistanceTemperatureFeedback) return scaledRefW;
  const alpha = CONDUCTORS[config.materials.conductorId].alphaPerK; const alphaBr = MAGNETS[config.materials.magnetId].alphaBrPerK;
  const refDm = config.constantTorqueDemagnetizationCompensation ? 1 / (1 + alphaBr * (reference.nodeTemperatures.magnet - 20)) : 1;
  const dm = config.constantTorqueDemagnetizationCompensation ? 1 / (1 + alphaBr * (magnetC - 20)) : 1;
  if (refDm <= 0 || dm <= 0) throw new ThermalInputError("恒转矩退磁补流因子非正，当前包络不可求解。"); const refTf = Math.max(0.05, 1 + alpha * (reference.nodeTemperatures.winding - 20));
  const tf = Math.max(0.05, 1 + alpha * (windingC - 20));
  const acRatio20 = config.lossMode !== "fem_map" && WIRE_DEFINITIONS[config.materials.wireType].hairpin ? hairpinAcLossRatioAt20C(geometry.poles, electrical.speedRpm) : 0;
  const dc20W = scaledRefW / (refDm * refDm * (refTf + acRatio20 / refTf)); return dm * dm * (dc20W * tf + (dc20W * acRatio20) / tf);
}
export function computeToleranceInterferenceGapMm(
  materials: MaterialSelection,
  geometry: MotorGeometry,
  reference: EngineeringSteadyResult,
): number {
  const hExp = materials.housingId === "ht250" ? 11.5e-6 : 23e-6;
  const riseK = Math.max(0, (reference.nodeTemperatures.statorYoke + reference.nodeTemperatures.jacketWall) * 0.5 - 20);
  const diffMm = Math.min(0.12, 3 * (hExp - 12e-6) * riseK * geometry.statorOuterDiameterMm); return Math.max(0.005, Math.min(0.12, materials.interferenceGapMm + diffMm));
}
function modelCapacities(ctx: EnvelopeContext): Float64Array {
  const scaling = computeGeometryElectricalScaling({ geometry: ctx.geometry, electrical: ctx.electrical, materials: ctx.config.materials });
  const cond = CONDUCTORS[ctx.config.materials.conductorId]; const defCond = CONDUCTORS[DEFAULT_ENGINEERING_CONFIG.materials.conductorId];
  const condRatio = (cond.densityKgM3 * cond.specificHeatJKgK) / (defCond.densityKgM3 * defCond.specificHeatJKgK); const rotor = resolveRotorTopology(ctx.config);
  const vr = scaling.volumeRatios;
  return new Float64Array([
    NODE_DEFINITIONS[0].heatCapacityJPerK * vr.winding * condRatio,
    NODE_DEFINITIONS[1].heatCapacityJPerK * vr.statorTeeth,
    NODE_DEFINITIONS[2].heatCapacityJPerK * vr.statorYoke,
    NODE_DEFINITIONS[3].heatCapacityJPerK * vr.rotorIron * (rotor === "ipm_v" ? 1.06 : 1),
    NODE_DEFINITIONS[4].heatCapacityJPerK * vr.magnet * (rotor === "ipm_v" ? 1.08 : 1),
    NODE_DEFINITIONS[5].heatCapacityJPerK * vr.housing,
    NODE_DEFINITIONS[6].heatCapacityJPerK * vr.jacketWall,
  ]);
}
function integrateFailure(
  ctx: EnvelopeContext,
  hotStart: boolean,
  caps: Float64Array,
  currentRatio: number,
  durationS: number,
  dtS: number,
  fluid: { initialC: number; capacitanceJK: number; conductanceKPerW: number; saturationC: number } | null,
): LossFailure {
  const activeArch = fluid === null ? resolveCoolingArchitecture(ctx.config) : "water_jacket";
  const dynamics = computeEndWindingDynamics(ctx.config.materials, ctx.config.materials.wireType, activeArch); const cond = ctx.rated.conductances;
  const g01 = cond["winding-statorTeeth"], g12 = cond["statorTeeth-statorYoke"], g26 = cond["statorYoke-jacketWall"];
  const g13 = cond["statorTeeth-rotorIron"], g34 = cond["rotorIron-magnet"], g25 = cond["statorYoke-housing"];
  const g56 = cond["housing-jacketWall"], gAmb = cond["housing-ambient"] ?? 1 / AMBIENT_RESISTANCE_K_PER_W;
  const gWater = fluid === null ? cond["jacketWall-water"] : fluid.conductanceKPerW; const gSpray = fluid === null ? (ctx.rated.sprayConductanceWK ?? 0) : 0;
  const gShaft = fluid === null ? (ctx.rated.shaftConductanceWK ?? 0) : 0;
  const invC0 = 1 / caps[0], invC1 = 1 / caps[1], invC2 = 1 / caps[2], invC3 = 1 / caps[3], invC4 = 1 / caps[4], invC5 = 1 / caps[5], invC6 = 1 / caps[6];
  const maxRate = Math.max(
    (g01 + gSpray) * invC0, (g01 + g12 + g13) * invC1, (g12 + g26 + g25) * invC2,
    (g13 + g34 + gShaft) * invC3, g34 * invC4, (g25 + g56 + gAmb) * invC5, (g26 + g56 + gWater) * invC6,
    fluid ? fluid.conductanceKPerW / Math.max(1, fluid.capacitanceJK) : 0,
  ); const subSteps = Math.max(1, Math.ceil((dtS * maxRate) / 0.85)); const subDt = dtS / subSteps; const decay = 1 - Math.exp(-dtS / dynamics.timeConstantS);
  const rt = ctx.rated.nodeTemperatures; let t0 = hotStart ? rt.winding : 35, t1 = hotStart ? rt.statorTeeth : 35, t2 = hotStart ? rt.statorYoke : 35;
  let t3 = hotStart ? rt.rotorIron : 35, t4 = hotStart ? rt.magnet : 35, t5 = hotStart ? rt.housing : 35, t6 = hotStart ? rt.jacketWall : 35;
  let riseK = hotStart ? ctx.rated.endWindingRiseK : 0; let fluidC = fluid ? fluid.initialC : 0; const ratio = Math.max(0, currentRatio);
  const q1 = ctx.rated.heatSources.statorTeeth; const q2 = ctx.rated.heatSources.statorYoke; const q3 = ctx.rated.heatSources.rotorIron;
  const q4 = ctx.rated.heatSources.magnet * Math.sqrt(ratio); const insDen = 1 / Math.max(1, ctx.insulationLimitC - 35); const magDen = 1 / Math.max(1, ctx.magnetLimitC - 35);
  const satC = fluid ? fluid.saturationC : 0; const boilDen = fluid ? 1 / Math.max(1, satC - 35) : 0; let worstMech: LossFailure["mechanism"] = "winding";
  const evalMetric = (): number => {
    const wVal = (t0 + riseK - ctx.insulationLimitC) * insDen; const mVal = (t4 - ctx.magnetLimitC) * magDen; const bVal = fluid ? (fluidC - satC) * boilDen : -Infinity;
    const maxNode = Math.max(t0, t1, t2, t3, t4, t5, t6, fluid ? fluidC : -Infinity); const winVal = (maxNode - RUNAWAY_C) * 0.01; let best = wVal; worstMech = "winding";
    if (mVal > best) { best = mVal; worstMech = "magnet"; }
    if (bVal > best) { best = bVal; worstMech = "boiling"; }
    if (winVal > best) { best = winVal; worstMech = "window"; }
    return best;
  }; let prevVal = evalMetric(); if (prevVal >= 0) return { seconds: 0, mechanism: worstMech };
  const scaledRefW = ctx.rated.heatSources.winding * ratio * ratio; const feedback = ctx.config.resistanceTemperatureFeedback;
  const demag = ctx.config.constantTorqueDemagnetizationCompensation; const alpha = CONDUCTORS[ctx.config.materials.conductorId].alphaPerK;
  const alphaBr = MAGNETS[ctx.config.materials.magnetId].alphaBrPerK; let dc20W = scaledRefW, ac20W = 0;
  if (feedback) {
    const refDm = demag ? 1 / (1 + alphaBr * (rt.magnet - 20)) : 1; if (refDm <= 0) throw new ThermalInputError("恒转矩退磁补流因子非正，当前包络不可求解。");
    const refTf = Math.max(0.05, 1 + alpha * (rt.winding - 20));
    const acRatio20 = ctx.config.lossMode !== "fem_map" && WIRE_DEFINITIONS[ctx.config.materials.wireType].hairpin
      ? hairpinAcLossRatioAt20C(ctx.geometry.poles, ctx.electrical.speedRpm)
      : 0;
    dc20W = scaledRefW / (refDm * refDm * (refTf + acRatio20 / refTf)); ac20W = dc20W * acRatio20;
  }
  const steps = Math.ceil(durationS / dtS); const inletC = ctx.inletC, ambientC = ctx.ambientC;
  for (let step = 1; step <= steps; step += 1) {
    let lastQ0 = scaledRefW;
    for (let sub = 0; sub < subSteps; sub += 1) {
      if (feedback) {
        const dm = demag ? 1 / (1 + alphaBr * (t4 - 20)) : 1; if (dm <= 0) throw new ThermalInputError("恒转矩退磁补流因子非正，当前包络不可求解。");
        const tf = Math.max(0.05, 1 + alpha * (t0 - 20)); lastQ0 = dm * dm * (dc20W * tf + (ac20W > 0 ? ac20W / tf : 0));
      }
      const f01 = g01 * (t0 - t1), f12 = g12 * (t1 - t2), f26 = g26 * (t2 - t6);
      const f13 = g13 * (t1 - t3), f34 = g34 * (t3 - t4), f25 = g25 * (t2 - t5), f56 = g56 * (t5 - t6); const sinkC = fluid ? fluidC : inletC;
      t0 += subDt * (lastQ0 - f01 - gSpray * (t0 - inletC)) * invC0; t1 += subDt * (q1 + f01 - f12 - f13) * invC1; t2 += subDt * (q2 + f12 - f26 - f25) * invC2;
      t3 += subDt * (q3 + f13 - f34 - gShaft * (t3 - inletC)) * invC3; t4 += subDt * (q4 + f34) * invC4; t5 += subDt * (f25 - f56 - gAmb * (t5 - ambientC)) * invC5;
      t6 += subDt * (f26 + f56 - gWater * (t6 - sinkC)) * invC6; if (fluid) fluidC += (subDt * fluid.conductanceKPerW * (t6 - fluidC)) / fluid.capacitanceJK;
    }
    const targetRiseK = Math.min(dynamics.maximumRiseK, lastQ0 * dynamics.steadyRisePerWattKW); riseK += (targetRiseK - riseK) * decay; const curVal = evalMetric();
    if (curVal >= 0) { const frac = Math.max(0, Math.min(1, -prevVal / (curVal - prevVal))); return { seconds: (step - 1 + frac) * dtS, mechanism: worstMech }; }
    prevVal = curVal;
  }
  return { seconds: steps * dtS, mechanism: "window" };
}
function antoineSaturationC(config: EngineeringConfig): number {
  const pMmHg = config.absolutePressureBar * 750.061683; const pureWaterC = 1730.63 / (8.07131 - Math.log10(pMmHg)) - 233.426;
  return pureWaterC + (config.coolantId === "dowtherm_sr1_50" ? 8.1 : config.coolantId === "atf_oil" ? 115 : 0);
}
export function computeEngineeringEnvelope(input: EngineeringEnvelopeInput): EngineeringEnvelopeResult {
  const config = normalizeConfig(input.config); const insulationLimitC = input.insulationLimitC ?? INSULATIONS[config.materials.insulationId].ratedTempC;
  if (!Number.isFinite(insulationLimitC) || insulationLimitC <= 0) { throw new ThermalInputError("insulationLimitC 必须为有限正温度。"); }
  const inletC = input.inletC ?? 35; const ambientC = input.ambientC ?? 25; const flowLMin = input.flowLMin ?? 4;
  const rated = input.currentSteady ?? solveEngineeringSteady({ geometry: input.geometry, electrical: input.electrical, config, inletC, ambientC, flowLMin });
  const ctx: EnvelopeContext = {
    geometry: input.geometry,
    electrical: input.electrical,
    config,
    inletC,
    ambientC,
    flowLMin,
    rated,
    insulationLimitC,
    magnetLimitC: MAGNETS[config.materials.magnetId].ratedTempC,
  }; const caps = modelCapacities(ctx);
  const baseSweep = createSteadySweepEvaluator({
    geometry: ctx.geometry,
    electrical: ctx.electrical,
    config,
    inletC,
    ambientC,
    flowLMin,
    precomputedHydraulics: { flowLMin: rated.hydraulics.flowLMin, hydraulics: rated.hydraulics },
  });
  const flow = ((): EngineeringEnvelopeResult["flow"] => {
    const okSample = (s: { hotspotC: number; magnetC: number } | null) => Boolean(s && s.hotspotC <= ctx.insulationLimitC && s.magnetC <= ctx.magnetLimitC);
    if (okSample(baseSweep.evalBoundaryFlowInlet(1, ctx.inletC))) return { minimumLMin: 1, status: "feasible", overTemperatureK: 0 };
    const hiRes = baseSweep.evalBoundaryFlowInlet(25, ctx.inletC);
    if (!hiRes || !okSample(hiRes)) {
      return {
        minimumLMin: 25,
        status: "unsolvableByFlow",
        overTemperatureK: hiRes
          ? Math.max(0, hiRes.hotspotC - ctx.insulationLimitC, hiRes.magnetC - ctx.magnetLimitC)
          : Math.max(0, RUNAWAY_C - Math.min(ctx.insulationLimitC, ctx.magnetLimitC)),
      };
    }
    let lo = 1, hi = 25;
    for (let i = 0; i < BISECTIONS; i += 1) { const mid = (lo + hi) * 0.5; if (okSample(baseSweep.evalBoundaryFlowInlet(mid, ctx.inletC))) hi = mid; else lo = mid; }
    return { minimumLMin: hi, status: "feasible", overTemperatureK: 0 };
  })(); const effInletFlow = config.pumpId === "manual" ? flowLMin : rated.hydraulics.flowLMin;
  const maximumInletC = maximumInlet(ctx, baseSweep, effInletFlow, config.pumpId !== "manual"); const maximumS1CurrentA = maximumCurrent(ctx);
  const saturationC = antoineSaturationC(config); const peakWallC = Math.max(rated.nodeTemperatures.jacketWall, rated.outletC);
  const boiling = { saturationC, subcoolingK: saturationC - peakWallC, peakWallC };
  const overload = ([1.5, 2, 2.5] as const).map((multiplier) => ({
    multiplier,
    coldSeconds: integrateFailure(ctx, false, caps, multiplier, OVERLOAD_DURATION_S, TRANSIENT_DT_S, null).seconds,
    hotSeconds: integrateFailure(ctx, true, caps, multiplier, OVERLOAD_DURATION_S, TRANSIENT_DT_S, null).seconds,
  })); const hyd = rated.hydraulics; const wettedAreaM2 = hyd.uaWK / hyd.convectionCoefficientWm2K;
  const fluidCond = Math.max(0.1, (2 * hyd.coolant.thermalConductivityWmK * wettedAreaM2) / hyd.hydraulicDiameterM);
  const fluidCap = (hyd.residenceVolumeL / 1000) * hyd.coolant.densityKgM3 * hyd.coolant.specificHeatJKgK;
  const fluid = { initialC: (rated.inletC + rated.outletC) * 0.5, capacitanceJK: fluidCap, conductanceKPerW: fluidCond, saturationC };
  const baseCur = ctx.electrical.phaseCurrentA; const survival = (curA: number, durS: number) => integrateFailure(ctx, true, caps, curA / baseCur, durS, COOLANT_DT_S, fluid);
  const fullLoad = survival(baseCur, COOLANT_LOSS_HORIZON_S); let lo = 0, hi = Math.max(200, baseCur * 2); let hiOk = survival(hi, 180).seconds >= 180;
  if (hiOk) { lo = hi; for (let exp = 0; exp < 5; exp += 1) { hi *= 2; hiOk = survival(hi, 180).seconds >= 180; if (!hiOk) break; lo = hi; } }
  if (hiOk) hi = lo; for (let i = 0; i < BISECTIONS; i += 1) { const mid = (lo + hi) * 0.5; if (survival(mid, 180).seconds >= 180) lo = mid; else hi = mid; }
  const coolantLoss = { survivalSeconds: finite(fullLoad.seconds, COOLANT_LOSS_HORIZON_S), mechanism: fullLoad.mechanism, limpCurrentFor180SA: finite(lo) };
  const baseHot = rated.endWindingHotspotC; const improvements: EngineeringEnvelopeResult["improvements"] = [];
  const pushImp = (action: string, sampleHotC: number | undefined) => {
    if (sampleHotC === undefined) return; const red = Math.max(0, baseHot - sampleHotC); if (red >= 0.2) improvements.push({ action, hotspotReductionK: red });
  }; pushImp("流量翻倍（封顶 25 L/min）", baseSweep.evalBoundaryFlowInlet(Math.min(25, ctx.flowLMin * 2), ctx.inletC)?.hotspotC);
  try {
    pushImp("铁芯长度 +20%", solveAt(ctx, { geometry: { ...ctx.geometry, coreLengthMm: Math.min(400, ctx.geometry.coreLengthMm * 1.2) } }).endWindingHotspotC);
  } catch (e) { if (!(e instanceof ThermalInputError || e instanceof RangeError)) throw e; }
  if (ctx.config.materials.insulationId !== "epoxy_potted") {
    try { pushImp("升级环氧灌封", solveAt(ctx, { config: { ...ctx.config, materials: { ...ctx.config.materials, insulationId: "epoxy_potted" } } }).endWindingHotspotC); } catch (e) { if (!(e instanceof ThermalInputError || e instanceof RangeError)) throw e; }
  }
  if (ctx.config.materials.insulationId !== "silicone_potted") {
    try { pushImp("升级硅凝胶灌封", solveAt(ctx, { config: { ...ctx.config, materials: { ...ctx.config.materials, insulationId: "silicone_potted" } } }).endWindingHotspotC); } catch (e) { if (!(e instanceof ThermalInputError || e instanceof RangeError)) throw e; }
  }
  const tolFlow = Math.max(1, ctx.flowLMin * 0.88); const expGap = computeToleranceInterferenceGapMm(ctx.config.materials, ctx.geometry, rated);
  const gapScale = (expGap / ctx.config.materials.interferenceGapMm) * ctx.config.contactResistanceScale; const bubbleScale = ctx.config.slotResistanceScale * 1.25;
  const evalTolInc = (sample: { hotspotC: number } | null): number => Math.max(0, finite((sample ? sample.hotspotC : RUNAWAY_C) - baseHot));
  const sensitivities = [
    { factor: "间隙热膨胀失配（3σ）", hotspotIncreaseK: evalTolInc(baseSweep.evalResistanceScales(ctx.config.slotResistanceScale, gapScale)) },
    { factor: "槽内气泡（3σ）", hotspotIncreaseK: evalTolInc(baseSweep.evalResistanceScales(bubbleScale, ctx.config.contactResistanceScale)) },
    { factor: "流量偏差（3σ）", hotspotIncreaseK: evalTolInc(baseSweep.evalBoundaryFlowInlet(tolFlow, ctx.inletC)) },
  ].sort((a, b) => b.hotspotIncreaseK - a.hotspotIncreaseK); let worstHotspot = baseHot; let worstMagnetC = rated.nodeTemperatures.magnet;
  try {
    const bubbleCfg: EngineeringConfig = { ...ctx.config, materials: { ...ctx.config.materials, interferenceGapMm: expGap }, slotResistanceScale: bubbleScale };
    const worst = solveAt(ctx, { flowLMin: tolFlow, config: bubbleCfg }); worstHotspot = Math.max(baseHot, worst.endWindingHotspotC);
    worstMagnetC = worst.nodeTemperatures.magnet;
  } catch (e) {
    if (!(e instanceof ThermalInputError)) throw e; const sumInc = sensitivities.reduce((s, x) => s + x.hotspotIncreaseK, 0); worstHotspot = baseHot + sumInc;
    worstMagnetC += sumInc;
  }
  const magnet = MAGNETS[ctx.config.materials.magnetId]; const irreversibleC = magnet.alphaHcjPerK < 0 ? 20 - 1 / magnet.alphaHcjPerK : magnet.ratedTempC;
  const peakCurRatio = Math.max(1, maximumS1CurrentA / baseCur);
  const tolerance = {
    worstHotspotC: finite(worstHotspot, baseHot),
    sensitivities,
    irreversibleDemagnetizationMarginC: finite(irreversibleC - worstMagnetC - 20 * (peakCurRatio - 1)),
  }; return { flow, maximumInletC, maximumS1CurrentA, overload, improvements, coolantLoss, boiling, tolerance };
}
