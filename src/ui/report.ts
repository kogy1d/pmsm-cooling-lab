import type {
  EngineeringConfig,
  EngineeringSteadyResult,
} from "../thermal/engineeringModel";
import {
  computeEngineeringEnvelope,
  type EngineeringEnvelopeResult,
} from "../thermal/envelope";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";
import {
  formatSimulationTime,
  type CaseId,
  type ResultMode,
  type ThermalSnapshot,
} from "./experiment";

export interface EngineeringReportSummaryInput {
  snapshot: ThermalSnapshot;
  steady: EngineeringSteadyResult;
  activeCaseId: CaseId;
  resultMode: ResultMode;
  frameIndex: number;
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  config: EngineeringConfig;
  inletC: number;
  ambientC: number;
  envelope?: EngineeringEnvelopeResult;
  insulationLimitC?: number;
}

export function parseReportSummaryLine(line: string): {
  label: string;
  value: string;
} {
  const separator = line.indexOf("：");
  if (separator < 0) return { label: line, value: "" };
  return {
    label: line.slice(0, separator),
    value: line.slice(separator + 1),
  };
}

export function buildEngineeringReportSummary(
  input: EngineeringReportSummaryInput,
): string[] {
  let envelope = input.envelope;
  let envelopeError = "";
  if (!envelope) {
    try {
      envelope = computeEngineeringEnvelope({
        geometry: input.geometry,
        electrical: input.electrical,
        config: input.config,
        inletC: input.inletC,
        ambientC: input.ambientC,
        flowLMin: input.steady.hydraulics.flowLMin,
        currentSteady: input.steady,
        insulationLimitC: input.insulationLimitC,
      });
    } catch (error) {
      envelopeError = error instanceof Error ? error.message : "未知计算错误";
    }
  }

  const hotspotC =
    "endWindingHotspotC" in input.snapshot
      ? input.snapshot.endWindingHotspotC
      : input.steady.endWindingHotspotC;
  const activeCaseLabel =
    input.activeCaseId === "single" ? "单工况" : `${input.activeCaseId} 组`;
  const summary = [
    `当前方案：${activeCaseLabel}，${input.resultMode === "steady" ? "独立稳态" : formatSimulationTime(input.frameIndex)}`,
    `绕组均温：${input.snapshot.nodeTemperatures.winding.toFixed(1)} ℃`,
    `端部绕组热点峰值：${hotspotC.toFixed(1)} ℃`,
    `出口水温：${input.snapshot.outletC.toFixed(1)} ℃`,
    `水取热：${input.snapshot.waterHeatW.toFixed(2)} W`,
  ];

  if (envelope) {
    summary.push(
      `Q_min：${envelope.flow.status === "unsolvableByFlow" ? "水路无解 (>25 L/min)" : `${envelope.flow.minimumLMin.toFixed(2)} L/min`}`,
      `T_in,max：${envelope.maximumInletC.toFixed(1)} ℃`,
      `S1 最大持续电流：${envelope.maximumS1CurrentA.toFixed(1)} A`,
      `断水生存时间：${envelope.coolantLoss.survivalSeconds.toFixed(0)} s`,
      `3σ 最坏热点：${envelope.tolerance.worstHotspotC.toFixed(1)} ℃`,
    );
  } else {
    summary.push(`工程包络计算失败：${envelopeError}`);
  }
  return summary;
}
