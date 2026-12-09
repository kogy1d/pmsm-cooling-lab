import type { ThermalSnapshot } from "../thermal/types";

export type PoePrediction = "less" | "same" | "more";

export const POE_PREDICTION_LABELS: Readonly<Record<PoePrediction, string>> =
  Object.freeze({
    less: "变少了",
    same: "不变",
    more: "反而变多了",
  });

export function poePredictionIsCorrect(prediction: PoePrediction): boolean {
  return prediction === "more";
}

export function buildPoeReportLines(
  prediction: PoePrediction | undefined,
  snapshotA?: ThermalSnapshot,
  snapshotB?: ThermalSnapshot,
): string[] {
  if (!prediction) return [];
  const lines = [
    `POE 实验①预测：${POE_PREDICTION_LABELS[prediction]}（${poePredictionIsCorrect(prediction) ? "正确" : "错误"}）`,
  ];
  if (snapshotA && snapshotB) {
    lines.push(
      `POE 实验①验证：出水 ${snapshotA.outletC.toFixed(1)} → ${snapshotB.outletC.toFixed(1)} ℃，水取热 ${snapshotA.waterHeatW.toFixed(1)} → ${snapshotB.waterHeatW.toFixed(1)} W；出口变凉但取热功率增加。`,
    );
  }
  return lines;
}
