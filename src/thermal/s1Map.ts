import { ThermalInputError } from "./errors";
import { createSteadySweepEvaluator, DEFAULT_ENGINEERING_CONFIG, type EngineeringConfig, type FastSteadySample } from "./engineeringModel";
import { INSULATIONS, MAGNETS } from "./materials";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";
export interface S1MapInput {
  readonly geometry: MotorGeometry; readonly electrical: ElectricalConfig; readonly config: EngineeringConfig; readonly inletC?: number; readonly ambientC?: number;
  readonly flowLMin?: number; readonly insulationLimitC?: number;
}
export interface S1MapPoint {
  readonly speedRpm: number; readonly torqueNm: number; readonly powerKw: number; readonly currentA: number; readonly voltageV: number; readonly windingC: number;
  readonly hotspotC: number; readonly magnetC: number; readonly limitedBy: "current" | "voltage" | "insulation" | "magnet" | "thermal";
}
export interface S1MapResult {
  readonly points: S1MapPoint[]; readonly baseSpeedRpm: number; readonly baseTorqueNm: number; readonly highSpeedMagnetLimited: boolean; readonly diagnostic?: string;
}
const S1_POINT_COUNT = 24; const THERMAL_CURRENT_MULTIPLIER = 1.8; const BISECTION_STEPS = 28; const MIN_CURRENT_A = 1e-6; const LIMIT_TOLERANCE_C = 1e-3;
const HIGH_SPEED_DIAGNOSTIC = "高速气隙隔热 · 建议评估转子油冷";
export function computeS1Map(input: S1MapInput): S1MapResult {
  const { geometry, electrical } = input; const baseSpeedRpm = electrical.speedRpm; const baseTorqueNm = (9549.2966 * electrical.ratedPowerKw) / baseSpeedRpm;
  const baseCurrentA = electrical.phaseCurrentA; const baseVoltageV = electrical.dcBusVoltageV; const maxSpeedRpm = 3 * baseSpeedRpm;
  const config: EngineeringConfig = {
    ...(input.config ?? DEFAULT_ENGINEERING_CONFIG),
    materials: { ...(input.config?.materials ?? DEFAULT_ENGINEERING_CONFIG.materials) },
    waterway: { ...(input.config?.waterway ?? DEFAULT_ENGINEERING_CONFIG.waterway) },
    manualLossesW: { ...(input.config?.manualLossesW ?? DEFAULT_ENGINEERING_CONFIG.manualLossesW) },
    lossModel: "s1_map"
  }; const insulationLimitC = input.insulationLimitC ?? INSULATIONS[config.materials.insulationId].ratedTempC;
  if (!Number.isFinite(insulationLimitC) || insulationLimitC <= 0) { throw new ThermalInputError("insulationLimitC 必须为有限正温度。"); }
  const magnetLimitC = MAGNETS[config.materials.magnetId].ratedTempC;
  const evaluator = createSteadySweepEvaluator({ geometry, electrical, config, inletC: input.inletC, ambientC: input.ambientC, flowLMin: input.flowLMin });
  const withinLimits = (s: FastSteadySample): boolean => s.hotspotC <= insulationLimitC + LIMIT_TOLERANCE_C && s.magnetC <= magnetLimitC + LIMIT_TOLERANCE_C;
  const points = new Array<S1MapPoint>(S1_POINT_COUNT);
  for (let index = 0; index < S1_POINT_COUNT; index += 1) {
    const speedRpm = 500 + ((maxSpeedRpm - 500) * index) / (S1_POINT_COUNT - 1); const speedRatio = speedRpm / baseSpeedRpm; const voltageRatio = 1 / Math.max(1, speedRatio);
    const currentUpper = (THERMAL_CURRENT_MULTIPLIER * baseCurrentA) / Math.max(1, speedRatio); const voltageV = baseVoltageV * voltageRatio;
    let feasibleCurrent = Math.min(MIN_CURRENT_A, currentUpper);
    let feasibleResult = evaluator.evalS1Point(speedRpm, feasibleCurrent, voltageV, baseTorqueNm * (feasibleCurrent / baseCurrentA));
    if (!feasibleResult) throw new ThermalInputError(`S1 基线求解失败：${speedRpm.toFixed(1)} rpm。`); let thermallyLimited = false;
    const upperResult = evaluator.evalS1Point(speedRpm, currentUpper, voltageV, baseTorqueNm * (currentUpper / baseCurrentA));
    if (upperResult && withinLimits(upperResult)) { feasibleCurrent = currentUpper; feasibleResult = upperResult; } else {
      thermallyLimited = true; let infeasibleCurrent = currentUpper;
      for (let iter = 0; iter < BISECTION_STEPS; iter += 1) {
        const mid = (feasibleCurrent + infeasibleCurrent) * 0.5; const cand = evaluator.evalS1Point(speedRpm, mid, voltageV, baseTorqueNm * (mid / baseCurrentA));
        if (cand && withinLimits(cand)) { feasibleCurrent = mid; feasibleResult = cand; } else { infeasibleCurrent = mid; }
      }
    }
    const limitedBy: S1MapPoint["limitedBy"] = thermallyLimited
      ? feasibleResult.magnetC >= magnetLimitC - LIMIT_TOLERANCE_C ? "magnet" : feasibleResult.hotspotC >= insulationLimitC - LIMIT_TOLERANCE_C ? "insulation" : "thermal"
      : speedRatio > 1 ? "voltage" : "current";
    const torqueNm = baseTorqueNm * (feasibleCurrent / baseCurrentA);
    points[index] = {
      speedRpm,
      torqueNm,
      powerKw: (torqueNm * speedRpm * 2 * Math.PI) / 60000,
      currentA: feasibleCurrent,
      voltageV,
      windingC: feasibleResult.windingC,
      hotspotC: feasibleResult.hotspotC,
      magnetC: feasibleResult.magnetC,
      limitedBy
    };
  }
  const highSpeedMagnetLimited = points.some((p) => p.speedRpm > baseSpeedRpm && p.limitedBy === "magnet");
  return { points, baseSpeedRpm, baseTorqueNm, highSpeedMagnetLimited,...(highSpeedMagnetLimited ? { diagnostic: HIGH_SPEED_DIAGNOSTIC } : {}) };
}
