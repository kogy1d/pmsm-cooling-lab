import { describe, expect, it } from "vitest";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
} from "../../src/viewer/geometry";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
} from "../../src/thermal/engineeringModel";
import { STORY_ORDER, STORY_PRESETS } from "../../src/ui/stories";
import {
  canSuggestInsulationUpgrade,
  classifyHealth,
  getHealthVerdict,
  microwaveAnalogy,
} from "../../src/ui/health";

describe("story presets", () => {
  it("keeps daily cruise exactly on the default baseline", () => {
    const daily = STORY_PRESETS.daily;
    expect(daily.electrical).toEqual(DEFAULT_ELECTRICAL);
    expect(daily.boundaries).toEqual(DEFAULT_BOUNDARIES);
    expect(daily.engineering).toEqual(DEFAULT_ENGINEERING_CONFIG);
    expect(daily.flowLMin).toBe(4);
    expect(daily.resultMode).toBe("steady");
    expect(daily.viewerMode).toBe("assembled");
  });

  it("defines the four ordered competitive stories", () => {
    expect(STORY_ORDER).toEqual(["daily", "heat", "hairpin", "evtol"]);
    expect(STORY_PRESETS.heat.electrical.phaseCurrentA).toBe(54);
    expect(STORY_PRESETS.heat.boundaries.inletC).toBe(48);
    expect(STORY_PRESETS.heat.engineering.resistanceTemperatureFeedback).toBe(
      true,
    );
    expect(STORY_PRESETS.daily.viewerMode).toBe("assembled");
    expect(STORY_PRESETS.heat.viewerMode).toBe("assembled");
    expect(STORY_PRESETS.hairpin.engineering.materials.wireType).toBe(
      "hairpin_flat",
    );
    expect(STORY_PRESETS.hairpin.engineering.materials.slotFillFactor).toBe(
      0.65,
    );
    expect(STORY_PRESETS.hairpin.engineering.waterway).toMatchObject({
      topology: "axial_serpentine",
      turns: 8,
      parallelPaths: 2,
    });
    expect(STORY_PRESETS.hairpin.engineering.pumpId).toBe("pump_80w");
    expect(STORY_PRESETS.hairpin.viewerMode).toBe("half");
    expect(STORY_PRESETS.evtol.frameIndex).toBe(2580);
    expect(STORY_PRESETS.evtol.engineering).toMatchObject({
      missionProfileId: "evtol_mission",
      absolutePressureBar: 2.2,
      constantTorqueDemagnetizationCompensation: true,
    });
    expect(STORY_PRESETS.evtol.colorMaxC).toBe(180);
  });
});

describe("human health verdict", () => {
  it("only suggests potting upgrades for the conventional Nomex baseline", () => {
    expect(canSuggestInsulationUpgrade("nomex_varnish")).toBe(true);
    expect(canSuggestInsulationUpgrade("pi_drip")).toBe(false);
    expect(canSuggestInsulationUpgrade("epoxy_potted")).toBe(false);
    expect(canSuggestInsulationUpgrade("silicone_potted")).toBe(false);
  });

  it("classifies the 18 K green boundary and yellow band", () => {
    expect(classifyHealth(18)).toBe("healthy");
    expect(classifyHealth(17.9)).toBe("warning");
    expect(classifyHealth(0)).toBe("warning");
    expect(classifyHealth(-0.1)).toBe("danger");
  });

  it("explains the counterintuitive full-flow overheat state", () => {
    const low = getHealthVerdict({
      minMargin: -12,
      insulationMargin: -12,
      magnetMargin: 50,
      flowLMin: 4,
    });
    expect(low.title).toContain("危险超温");
    const high = getHealthVerdict({
      minMargin: -8,
      insulationMargin: -8,
      magnetMargin: 50,
      flowLMin: 25,
    });
    expect(high.title).toContain("水已开到最大仍超红线");
    expect(high.detail).toContain("模型推演超出限值");
    expect(high.detail).toContain("未标定");
  });

  it("makes the three-step overheating story physically close from danger to healthy", () => {
    const heat = STORY_PRESETS.heat;
    const solve = (
      flowLMin: number,
      insulationId: "nomex_varnish" | "epoxy_potted",
    ) =>
      solveEngineeringSteady({
        electrical: heat.electrical,
        config: {
          ...heat.engineering,
          materials: { ...heat.engineering.materials, insulationId },
        },
        inletC: heat.boundaries.inletC,
        ambientC: heat.boundaries.ambientC,
        flowLMin,
      });
    const lowFlow = solve(4, "nomex_varnish");
    const maxFlow = solve(25, "nomex_varnish");
    const rescued = solve(25, "epoxy_potted");
    expect(
      getHealthVerdict({
        minMargin: 155 - lowFlow.endWindingHotspotC,
        insulationMargin: 155 - lowFlow.endWindingHotspotC,
        magnetMargin: 150 - lowFlow.nodeTemperatures.magnet,
        flowLMin: 4,
      }).level,
    ).toBe("danger");
    expect(
      getHealthVerdict({
        minMargin: 155 - maxFlow.endWindingHotspotC,
        insulationMargin: 155 - maxFlow.endWindingHotspotC,
        magnetMargin: 150 - maxFlow.nodeTemperatures.magnet,
        flowLMin: 25,
      }).level,
    ).toBe("danger");
    expect(
      getHealthVerdict({
        minMargin: 180 - rescued.endWindingHotspotC,
        insulationMargin: 180 - rescued.endWindingHotspotC,
        magnetMargin: 150 - rescued.nodeTemperatures.magnet,
        flowLMin: 25,
      }).level,
      JSON.stringify({
        hotspot: rescued.endWindingHotspotC,
        magnet: rescued.nodeTemperatures.magnet,
        low: lowFlow.endWindingHotspotC,
        max: maxFlow.endWindingHotspotC,
      }),
    ).toBe("healthy");
    expect(
      maxFlow.endWindingHotspotC - rescued.endWindingHotspotC,
    ).toBeGreaterThan(30);
  });

  it("uses a live microwave analogy", () => {
    expect(microwaveAnalogy(949.1)).toContain("949 W ≈ 1 台");
    expect(microwaveAnalogy(1800)).toContain("3 台");
  });
});
