export type HealthLevel = "healthy" | "warning" | "danger";

export interface HealthVerdictInput {
  minMargin: number;
  insulationMargin: number;
  magnetMargin: number;
  flowLMin: number;
}

export interface HealthVerdict {
  level: HealthLevel;
  title: string;
  detail: string;
  limitLabel: string;
}

export function classifyHealth(minMargin: number): HealthLevel {
  if (minMargin >= 18) return "healthy";
  if (minMargin >= 0) return "warning";
  return "danger";
}

export function canSuggestInsulationUpgrade(insulationId: string): boolean {
  return insulationId === "nomex_varnish";
}

export function getHealthVerdict(input: HealthVerdictInput): HealthVerdict {
  const level = classifyHealth(input.minMargin);
  const limitLabel =
    input.insulationMargin <= input.magnetMargin ? "绕组绝缘" : "磁铁退磁";
  if (level === "healthy") {
    return {
      level,
      limitLabel,
      title: "🟢 散热健康",
      detail: `距${limitLabel}红线还有 ${input.minMargin.toFixed(1)} ℃ 安全余量`,
    };
  }
  if (level === "warning") {
    return {
      level,
      limitLabel,
      title: "🟡 偏热预警",
      detail: `距红线仅剩 ${input.minMargin.toFixed(1)} ℃，绝缘寿命正加速老化`,
    };
  }
  const exceeded = Math.abs(input.minMargin).toFixed(1);
  if (input.flowLMin >= 20) {
    return {
      level,
      limitLabel,
      title: `水已开到最大仍超红线 ${exceeded} ℃！`,
      detail: "模型推演超出限值 · 建议进入三维 CFD/台架复核（未标定）",
    };
  }
  return {
    level,
    limitLabel,
    title: `🔴 危险超温 · 已超红线 ${exceeded} ℃`,
    detail: "模型推演超出限值 · 建议进入三维 CFD/台架复核（未标定）",
  };
}

export function microwaveAnalogy(waterHeatW: number): string {
  const count = Math.max(1, Math.round(Math.abs(waterHeatW) / 700));
  return `${waterHeatW.toFixed(0)} W ≈ ${count} 台家用微波炉全功率发热被水流持续带走`;
}
