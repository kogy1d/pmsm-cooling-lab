import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
} from "../../src/thermal/engineeringModel";
import {
  computeInsulationLedger,
  effectiveInsulationLimitC,
  F_CLASS_LIMIT_C,
  insulationLedgerReportLines,
} from "../../src/thermal/insulationLedger";
import { STORY_PRESETS } from "../../src/ui/stories";
import { DEFAULT_ELECTRICAL, DEFAULT_GEOMETRY } from "../../src/viewer/geometry";

describe("insulation upgrade dual ledger", () => {
  it("separates real conduction cooling from the temperature-limit increase", () => {
    const heat = STORY_PRESETS.heat;
    const config = {
      ...heat.engineering,
      materials: {
        ...heat.engineering.materials,
        insulationId: "epoxy_potted" as const,
      },
    };
    const selected = solveEngineeringSteady({
      geometry: DEFAULT_GEOMETRY,
      electrical: heat.electrical,
      config,
      inletC: heat.boundaries.inletC,
      ambientC: heat.boundaries.ambientC,
      flowLMin: 25,
    });
    const ledger = computeInsulationLedger({
      geometry: DEFAULT_GEOMETRY,
      electrical: heat.electrical,
      config,
      inletC: heat.boundaries.inletC,
      ambientC: heat.boundaries.ambientC,
      flowLMin: 25,
      selectedSteady: selected,
    });
    expect(ledger).toBeDefined();
    expect(ledger!.baselineHotspotC).toBeGreaterThan(ledger!.selectedHotspotC);
    expect(ledger!.conductionDropK).toBeCloseTo(
      ledger!.baselineHotspotC - ledger!.selectedHotspotC,
      12,
    );
    expect(ledger!.limitIncreaseK).toBe(25);
    expect(ledger!.totalMarginGainK).toBeCloseTo(
      ledger!.selectedLimitC -
        ledger!.selectedHotspotC -
        (ledger!.baselineLimitC - ledger!.baselineHotspotC),
      12,
    );
    expect(ledger!.fClassMarginK).toBeCloseTo(
      F_CLASS_LIMIT_C - ledger!.selectedHotspotC,
      12,
    );
    expect(insulationLedgerReportLines(ledger, true).join("\n")).toContain(
      "已锁定原 F 级 155 ℃ 红线",
    );
  });

  it("does not create a ledger for the unchanged Nomex baseline", () => {
    expect(
      computeInsulationLedger({
        geometry: DEFAULT_GEOMETRY,
        electrical: DEFAULT_ELECTRICAL,
        config: DEFAULT_ENGINEERING_CONFIG,
        inletC: 35,
        ambientC: 25,
        flowLMin: 4,
      }),
    ).toBeUndefined();
  });

  it("locks all displayed margin calculations to the original F-class limit", () => {
    expect(effectiveInsulationLimitC(180, true)).toBe(155);
    expect(effectiveInsulationLimitC(180, false)).toBe(180);
  });
});
