import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  type EngineeringConfig,
} from "../../src/thermal/engineeringModel";
import {
  buildShareUrl,
  parseLabState,
  parseShareUrl,
  serializeLabState,
  type LabStateV2,
} from "../../src/thermal/share";
import {
  flowAForSharedState,
  comparisonFlowState,
  engineeringForSingleMode,
  frameForPlayback,
  heatGuideEngineering,
  restoreSingleFlow,
  withEpoxyInsulation,
  withManualPump,
} from "../../src/ui/labState";
import { STORY_PRESETS } from "../../src/ui/stories";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

function engineeringConfig(): LabStateV2["engineeringB"] {
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway },
    manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW },
    slotResistanceScale: 1,
    contactResistanceScale: 1,
  };
}

function singleState(): LabStateV2 {
  return {
    version: 2,
    geometry: { ...DEFAULT_GEOMETRY },
    electrical: { ...DEFAULT_ELECTRICAL },
    engineeringA: engineeringConfig(),
    engineeringB: engineeringConfig(),
    boundaries: { ...DEFAULT_BOUNDARIES },
    flowA: 16.5,
    flowB: 8,
    experimentMode: "single",
    resultMode: "steady",
    frameIndex: 3600,
    selectedPart: "winding",
    colorMaxC: 125,
    missionProfileId: "standard_step",
  };
}

describe("lab state flow and guide synchronization", () => {
  it("round-trips a 16.5 L/min single-case share and restores both flow controls", () => {
    expect(flowAForSharedState("single", 2, 16.5)).toBe(16.5);
    expect(flowAForSharedState("ab", 2, 16.5)).toBe(2);
    const serialized = serializeLabState(singleState());
    const jsonState = parseLabState(serialized);
    const urlState = parseShareUrl(
      buildShareUrl(singleState(), "https://example.test/lab"),
    );
    expect(jsonState.flowA).toBe(16.5);
    expect(urlState?.flowA).toBe(16.5);
    expect(restoreSingleFlow(jsonState)).toEqual({
      flowLMin: 16.5,
      flowDraft: "16.5",
    });
    expect(restoreSingleFlow(urlState!)).toEqual({
      flowLMin: 16.5,
      flowDraft: "16.5",
    });
  });

  it("keeps comparison presets on the current single-case flow", () => {
    expect(comparisonFlowState(6.5)).toEqual({
      flowA: 6.5,
      flowB: 6.5,
      flowBInput: "6.5",
    });
  });

  it("restores the locked A baseline when leaving engineering A/B mode", () => {
    const baseline = engineeringConfig();
    const changed = {
      ...baseline,
      coolantId: "dowtherm_sr1_50" as const,
    };
    expect(engineeringForSingleMode("engineering", changed, baseline)).toBe(
      baseline,
    );
    expect(engineeringForSingleMode("flow", changed, baseline)).toBe(changed);
  });

  it("restarts playback from frame zero only when requested at the final frame", () => {
    expect(frameForPlayback(3600, true)).toBe(0);
    expect(frameForPlayback(3600, false)).toBe(3600);
    expect(frameForPlayback(1200, true)).toBe(1200);
  });

  it("builds direct guide jumps from the complete heat preset instead of stale drafts", () => {
    const staleDraft: EngineeringConfig = {
      ...DEFAULT_ENGINEERING_CONFIG,
      pumpId: "pump_80w",
      materials: {
        ...DEFAULT_ENGINEERING_CONFIG.materials,
        conductorId: "al_ec",
        wireType: "hairpin_flat",
        insulationId: "pi_drip",
        slotFillFactor: 0.65,
      },
    };
    const heat = STORY_PRESETS.heat.engineering;
    const directRescue = heatGuideEngineering("daily", staleDraft, heat, 3);
    expect(directRescue.materials).toEqual({
      ...heat.materials,
      insulationId: "epoxy_potted",
    });
    expect(directRescue.materials.conductorId).toBe(heat.materials.conductorId);
    const directFlow = heatGuideEngineering("daily", staleDraft, heat, 2);
    expect(directFlow.pumpId).toBe("manual");
    expect(directFlow.materials).toEqual(heat.materials);
  });

  it("preserves every current material field when upgrading only insulation", () => {
    const current: EngineeringConfig = {
      ...DEFAULT_ENGINEERING_CONFIG,
      materials: {
        ...DEFAULT_ENGINEERING_CONFIG.materials,
        conductorId: "al_ec",
        wireType: "hairpin_flat",
        insulationId: "pi_drip",
        steelId: "20jneh1200",
        magnetId: "n45uh",
        housingId: "ht250",
        slotFillFactor: 0.65,
        interferenceGapMm: 0.08,
      },
    };
    const snapshot = structuredClone(current);
    const upgraded = withEpoxyInsulation(current);
    expect(upgraded.materials).toEqual({
      ...current.materials,
      insulationId: "epoxy_potted",
    });
    expect(current).toEqual(snapshot);
    const fromHeat = heatGuideEngineering(
      "heat",
      current,
      STORY_PRESETS.heat.engineering,
      3,
    );
    expect(fromHeat.materials).toEqual(upgraded.materials);
    expect(withManualPump(upgraded)).toBe(upgraded);
  });
});
