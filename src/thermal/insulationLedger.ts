import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  type EngineeringConfig,
  type EngineeringSteadyResult,
} from "./engineeringModel";
import { INSULATIONS } from "./materials";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";

export const F_CLASS_LIMIT_C = INSULATIONS.nomex_varnish.ratedTempC;

export interface InsulationLedgerInput {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  config: EngineeringConfig;
  inletC: number;
  ambientC: number;
  flowLMin: number;
  selectedSteady?: EngineeringSteadyResult;
}

export interface InsulationLedger {
  baselineInsulationId: "nomex_varnish";
  selectedInsulationId: Exclude<
    EngineeringConfig["materials"]["insulationId"],
    "nomex_varnish"
  >;
  baselineLimitC: number;
  selectedLimitC: number;
  baselineHotspotC: number;
  selectedHotspotC: number;
  conductionDropK: number;
  fClassMarginK: number;
  limitIncreaseK: number;
  totalMarginGainK: number;
}

export function computeInsulationLedger(
  input: InsulationLedgerInput,
): InsulationLedger | undefined {
  const selectedInsulationId = input.config.materials.insulationId;
  if (selectedInsulationId === "nomex_varnish") return undefined;

  const baselineConfig: EngineeringConfig = {
    ...input.config,
    materials: {
      ...input.config.materials,
      insulationId: DEFAULT_ENGINEERING_CONFIG.materials.insulationId,
    },
  };
  const baseline = solveEngineeringSteady({
    geometry: input.geometry,
    electrical: input.electrical,
    config: baselineConfig,
    inletC: input.inletC,
    ambientC: input.ambientC,
    flowLMin: input.flowLMin,
  });
  const selected =
    input.selectedSteady ??
    solveEngineeringSteady({
      geometry: input.geometry,
      electrical: input.electrical,
      config: input.config,
      inletC: input.inletC,
      ambientC: input.ambientC,
      flowLMin: input.flowLMin,
    });
  const baselineLimitC = F_CLASS_LIMIT_C;
  const selectedLimitC = INSULATIONS[selectedInsulationId].ratedTempC;
  const conductionDropK =
    baseline.endWindingHotspotC - selected.endWindingHotspotC;
  const limitIncreaseK = selectedLimitC - baselineLimitC;

  return {
    baselineInsulationId: "nomex_varnish",
    selectedInsulationId,
    baselineLimitC,
    selectedLimitC,
    baselineHotspotC: baseline.endWindingHotspotC,
    selectedHotspotC: selected.endWindingHotspotC,
    conductionDropK,
    fClassMarginK: baselineLimitC - selected.endWindingHotspotC,
    limitIncreaseK,
    totalMarginGainK: conductionDropK + limitIncreaseK,
  };
}

export function effectiveInsulationLimitC(
  selectedLimitC: number,
  lockFClassLimit: boolean,
): number {
  return lockFClassLimit ? F_CLASS_LIMIT_C : selectedLimitC;
}

export function insulationLedgerReportLines(
  ledger: InsulationLedger | undefined,
  lockFClassLimit: boolean,
): string[] {
  if (!ledger) return [];
  return [
    `双账本·纯导热改善：热点 ${ledger.baselineHotspotC.toFixed(1)} → ${ledger.selectedHotspotC.toFixed(1)} ℃（净降温 −${ledger.conductionDropK.toFixed(1)} K）`,
    `双账本·原 F 级红线裕度：${ledger.fClassMarginK >= 0 ? "+" : ""}${ledger.fClassMarginK.toFixed(1)} K`,
    `双账本·绝缘等级变更：耐温上限 ${ledger.baselineLimitC.toFixed(0)} → ${ledger.selectedLimitC.toFixed(0)} ℃（红线上移 +${ledger.limitIncreaseK.toFixed(1)} K）`,
    `双账本·合计安全余量增益：+${ledger.totalMarginGainK.toFixed(1)} K`,
    `单变量对照：${lockFClassLimit ? "已锁定原 F 级 155 ℃ 红线" : "使用当前绝缘等级红线"}`,
  ];
}
