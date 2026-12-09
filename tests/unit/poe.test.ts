import { describe, expect, it } from "vitest";
import { solveEngineeringSteady } from "../../src/thermal/engineeringModel";
import { buildPoeReportLines, poePredictionIsCorrect } from "../../src/ui/poe";

describe("POE flow experiment", () => {
  it("recognizes only the increased-heat-rejection prediction as correct", () => {
    expect(poePredictionIsCorrect("less")).toBe(false);
    expect(poePredictionIsCorrect("same")).toBe(false);
    expect(poePredictionIsCorrect("more")).toBe(true);
  });

  it("writes the prediction and live verification conclusion into the report", () => {
    const snapshotA = solveEngineeringSteady({ flowLMin: 2 });
    const snapshotB = solveEngineeringSteady({ flowLMin: 8 });
    const lines = buildPoeReportLines("more", snapshotA, snapshotB);
    expect(lines[0]).toContain("反而变多了（正确）");
    expect(lines[1]).toContain("出口变凉但取热功率增加");
    expect(lines[1]).toContain(snapshotA.waterHeatW.toFixed(1));
    expect(lines[1]).toContain(snapshotB.waterHeatW.toFixed(1));
  });
});
