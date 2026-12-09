import { describe, expect, it } from "vitest";
import { solveEngineeringSteady } from "../../src/thermal/engineeringModel";
import { buildReportVerdict } from "../../src/ui/reportVerdict";

describe("report compliance verdict", () => {
  it("reports the default healthy margin and a CFD/FEA handoff", () => {
    const steady = solveEngineeringSteady();
    const verdict = buildReportVerdict({
      snapshot: steady,
      hotspotC: steady.endWindingHotspotC,
      insulationLimitC: 155,
      magnetLimitC: 150,
    });
    expect(verdict.level).toBe("healthy");
    expect(verdict.title).toContain("通过热安全初筛");
    expect(verdict.title).toContain("25.4 K");
    expect(verdict.detail).toContain("CFD / FEA");
  });

  it("distinguishes warning and danger and identifies the internal bottleneck", () => {
    const steady = solveEngineeringSteady();
    const warning = buildReportVerdict({
      snapshot: steady,
      hotspotC: steady.endWindingHotspotC,
      insulationLimitC: steady.endWindingHotspotC + 10,
      magnetLimitC: 150,
    });
    expect(warning.level).toBe("warning");
    expect(warning.title).toContain("接近热安全红线");

    const danger = buildReportVerdict({
      snapshot: steady,
      hotspotC: steady.endWindingHotspotC,
      insulationLimitC: steady.endWindingHotspotC - 5,
      magnetLimitC: 150,
    });
    expect(danger.level).toBe("danger");
    expect(danger.title).toContain("超温风险");
    expect(danger.title).toContain("内部槽绝缘+端部");
  });

  it("recommends the highest hotspot-reduction improvement rather than the first item", () => {
    const steady = solveEngineeringSteady();
    const verdict = buildReportVerdict({
      snapshot: steady,
      hotspotC: steady.endWindingHotspotC,
      insulationLimitC: 155,
      magnetLimitC: 150,
      improvements: [
        { action: "流量翻倍", hotspotReductionK: 3 },
        { action: "换环氧灌封", hotspotReductionK: 42 },
        { action: "加长铁芯", hotspotReductionK: 8 },
      ],
    });
    expect(verdict.detail).toContain("换环氧灌封");
    expect(verdict.detail).toContain("42.0 K");
  });
});
