import { describe, expect, it } from "vitest";
import { computeValidationBenchmarks } from "../../src/thermal/validationBenchmarks";
import {
  formatValidationReference,
  formatValidationValue,
} from "../../src/ui/ValidationModal";

function benchmark(id: string) {
  const row = computeValidationBenchmarks().benchmarks.find(
    (item) => item.id === id,
  );
  expect(row, `missing benchmark ${id}`).toBeDefined();
  return row!;
}

describe("live model-validation benchmarks", () => {
  it("returns five independently recomputed rows and explicit non-applicability boundaries", () => {
    const result = computeValidationBenchmarks();
    expect(result.benchmarks.map((item) => item.id)).toEqual([
      "ntu",
      "closure",
      "gnielinski",
      "darcy",
      "pmsm",
    ]);
    expect(result.boundaries).toHaveLength(3);
    expect(result.boundaries.join("\n")).toMatch(/沸腾|干涸/);
    expect(result.boundaries.join("\n")).toMatch(/FEA|认证/);
    expect(result.boundaries.join("\n")).toMatch(/退磁|涡流/);
    expect(result.benchmarks.every((item) => item.boundary.length > 8)).toBe(
      true,
    );
  });

  it("matches the NTU analytic outlet within 1e-12 relative deviation", () => {
    const row = benchmark("ntu");
    expect(row.passed).toBe(true);
    expect(row.relativeDeviation).toBeLessThan(1e-12);
    expect(row.referenceLabel).toContain("exp");
    expect(row.inputs).toContain("UA=");
    expect(row.inputs).toContain("G=");
  });

  it("reports sub-1e-12 W direct-steady and transient-final power closure", () => {
    const row = benchmark("closure");
    expect(row.toolValue, JSON.stringify(row)).toBeLessThan(1e-12);
    expect(row.referenceValue).toBe(0);
    expect(row.inputs).toContain("最大节点温差");
    expect(row.boundary).toContain("不宣称");
  });

  it("reproduces Gnielinski at Re=10000 and Pr=4.3 within 0.5%", () => {
    const row = benchmark("gnielinski");
    expect(row.inputs).toContain("Re = 10000");
    expect(row.inputs).toContain("Pr = 4.3");
    expect(row.tolerance).toBe(0.005);
    expect(row.relativeDeviation).toBeLessThan(0.005);
    expect(row.passed).toBe(true);
  });

  it("reproduces Darcy–Weisbach straight-pipe pressure drop within 0.5%", () => {
    const row = benchmark("darcy");
    expect(row.inputs).toContain("L = 1 m");
    expect(row.inputs).toContain("D = 0.02 m");
    expect(row.tolerance).toBe(0.005);
    expect(row.relativeDeviation).toBeLessThan(0.005);
    expect(row.passed).toBe(true);
    expect(row.boundary).toContain("不含 U 弯");
  });

  it("formats each benchmark at its physically meaningful precision", () => {
    expect(formatValidationValue("ntu", 38.426406, "℃")).toBe("38.4264 ℃");
    expect(formatValidationValue("closure", 7.67e-13, "W")).toBe("7.67e-13 W");
    expect(formatValidationValue("gnielinski", 66.164863, "")).toBe("66.16");
    expect(formatValidationValue("darcy", 791.00004, "Pa")).toBe("791.0 Pa");
    expect(formatValidationValue("pmsm", 111.87042, "℃")).toBe("111.9 ℃");
    expect(formatValidationReference(benchmark("pmsm"))).toBe("100–130 ℃");
  });

  it("keeps the 15 kW water-cooled PMSM winding result in the literature-order range", () => {
    const row = benchmark("pmsm");
    expect(row.inputs).toContain("15 kW");
    expect(row.inputs).toContain("3000 r/min");
    expect(row.toolValue).toBeGreaterThanOrEqual(100);
    expect(row.toolValue).toBeLessThanOrEqual(130);
    expect(row.passed).toBe(true);
    expect(row.boundary).toContain("不是特定机型设计点");
  });
});
