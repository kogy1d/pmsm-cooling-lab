import type { EngineeringEnvelopeResult } from "../thermal/envelope";
import type { ThermalSnapshot } from "./experiment";
import { classifyHealth, type HealthLevel } from "./health";
import { computeThermalBreakdown } from "./thermalBreakdown";

export interface ReportVerdictInput {
  snapshot: ThermalSnapshot;
  hotspotC: number;
  insulationLimitC: number;
  magnetLimitC: number;
  improvements?: EngineeringEnvelopeResult["improvements"];
}

export interface ReportVerdict {
  level: HealthLevel;
  title: string;
  detail: string;
}

export function buildReportVerdict(input: ReportVerdictInput): ReportVerdict {
  const insulationMarginK = input.insulationLimitC - input.hotspotC;
  const magnetMarginK =
    input.magnetLimitC - input.snapshot.nodeTemperatures.magnet;
  const minimumMarginK = Math.min(insulationMarginK, magnetMarginK);
  const level = classifyHealth(minimumMarginK);
  const breakdown = computeThermalBreakdown(input.snapshot, input.hotspotC);
  const bottleneckShare =
    breakdown.internalShare >= 0.5
      ? breakdown.internalShare
      : Math.max(...breakdown.segments.map((segment) => segment.share));
  const bestImprovement = input.improvements?.reduce<
    EngineeringEnvelopeResult["improvements"][number] | undefined
  >(
    (best, item) =>
      !best || item.hotspotReductionK > best.hotspotReductionK ? item : best,
    undefined,
  );

  let title: string;
  if (level === "healthy") {
    title = `当前方案通过热安全初筛（最小安全余量 ${minimumMarginK.toFixed(1)} K）`;
  } else if (level === "warning") {
    title = `当前方案接近热安全红线（最小安全余量 ${minimumMarginK.toFixed(1)} K）`;
  } else {
    title = `当前方案存在超温风险（超红线 ${Math.abs(minimumMarginK).toFixed(1)} K，最大热阻短板：${breakdown.bottleneckLabel}占 ${(bottleneckShare * 100).toFixed(0)}%）`;
  }

  const detail = bestImprovement
    ? `建议优先采取「${bestImprovement.action}」，预计可降热点 ${bestImprovement.hotspotReductionK.toFixed(1)} K。`
    : level === "healthy"
      ? "当前热阻分配合理，建议保留设计余量并进入 CFD / FEA 专项复核。"
      : "优先降低内部槽绝缘与端部热阻，并重新评估水泵和流量组合。";
  return { level, title, detail };
}
