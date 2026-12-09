import type { EngineeringConfig } from "../thermal/engineeringModel";
import type { LabStateV2 } from "../thermal/share";
import type { ExperimentMode } from "./experiment";
import type { StoryId } from "./stories";

export function flowAForSharedState(
  experimentMode: ExperimentMode,
  flowA: number,
  flowLMin: number,
): number {
  return experimentMode === "single" ? flowLMin : flowA;
}

export function comparisonFlowState(flowLMin: number): {
  flowA: number;
  flowB: number;
  flowBInput: string;
} {
  return {
    flowA: flowLMin,
    flowB: flowLMin,
    flowBInput: flowLMin.toFixed(1),
  };
}

export function engineeringForSingleMode(
  abMode: "flow" | "engineering",
  current: EngineeringConfig,
  baseline: EngineeringConfig,
): EngineeringConfig {
  return abMode === "engineering" ? baseline : current;
}

export function frameForPlayback(frameIndex: number, playing: boolean): number {
  return playing && frameIndex >= 3600 ? 0 : frameIndex;
}

export function restoreSingleFlow(state: LabStateV2): {
  flowLMin: number;
  flowDraft: string;
} {
  const flowLMin = state.experimentMode === "single" ? state.flowA : 4;
  return { flowLMin, flowDraft: flowLMin.toFixed(1) };
}

export function withManualPump(config: EngineeringConfig): EngineeringConfig {
  return config.pumpId === "manual" ? config : { ...config, pumpId: "manual" };
}

export function withEpoxyInsulation(
  config: EngineeringConfig,
): EngineeringConfig {
  return {
    ...config,
    materials: { ...config.materials, insulationId: "epoxy_potted" },
  };
}

export function heatGuideEngineering(
  activeStory: StoryId,
  currentDraft: EngineeringConfig,
  heatPreset: EngineeringConfig,
  step: 2 | 3,
): EngineeringConfig {
  const base = activeStory === "heat" ? currentDraft : heatPreset;
  return step === 3 ? withEpoxyInsulation(base) : withManualPump(base);
}
