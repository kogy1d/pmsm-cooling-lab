import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
} from "../../src/thermal/engineeringModel";
import {
  buildEngineeringReportSummary,
  parseReportSummaryLine,
} from "../../src/ui/report";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

describe("engineering report summary", () => {
  it("computes the full envelope on demand even when no guide-view envelope exists", () => {
    const steady = solveEngineeringSteady();
    const summary = buildEngineeringReportSummary({
      snapshot: steady,
      steady,
      activeCaseId: "B",
      resultMode: "steady",
      frameIndex: 3600,
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      config: DEFAULT_ENGINEERING_CONFIG,
      inletC: DEFAULT_BOUNDARIES.inletC,
      ambientC: DEFAULT_BOUNDARIES.ambientC,
    });
    expect(summary).toHaveLength(10);
    expect(summary[0]).toContain("当前方案：B 组，独立稳态");
    expect(
      summary.every((line) => {
        const { label, value } = parseReportSummaryLine(line);
        return label.length > 0 && value.length > 0;
      }),
    ).toBe(true);
    const report = summary.join("\n");
    expect(report).toContain("端部绕组热点峰值：129.6 ℃");
    expect(report).toContain("Q_min：");
    expect(report).toContain("T_in,max：");
    expect(report).toContain("S1 最大持续电流：");
    expect(report).toContain("断水生存时间：");
    expect(report).toContain("3σ 最坏热点：");
    expect(report).not.toContain("工程包络计算失败");
  });

  it("parses report cards without dropping values that contain colons", () => {
    expect(parseReportSummaryLine("当前方案：single，独立稳态")).toEqual({
      label: "当前方案",
      value: "single，独立稳态",
    });
    expect(parseReportSummaryLine("无分隔符")).toEqual({
      label: "无分隔符",
      value: "",
    });
  });
});
