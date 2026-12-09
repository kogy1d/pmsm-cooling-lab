import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  type EngineeringConfig,
} from "../engineeringModel";
import { computeS1Map, type S1MapInput } from "../s1Map";
import { buildS1ChartData } from "../../ui/S1MapChart";
import { DEFAULT_ELECTRICAL, DEFAULT_GEOMETRY } from "../../viewer/geometry";

function config(
  patch: Omit<Partial<EngineeringConfig>, "materials"> & {
    materials?: Partial<EngineeringConfig["materials"]>;
  } = {},
): EngineeringConfig {
  const { materials, ...rest } = patch;
  return {
    ...DEFAULT_ENGINEERING_CONFIG,
    ...rest,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, ...materials },
  };
}

function input(
  flowLMin: number,
  overrides: Partial<S1MapInput> = {},
): S1MapInput {
  return {
    geometry: DEFAULT_GEOMETRY,
    electrical: DEFAULT_ELECTRICAL,
    config: config({
      pumpId: "manual",
      materials: { insulationId: "nomex_varnish" },
    }),
    inletC: 65,
    ambientC: 25,
    flowLMin,
    ...overrides,
  };
}

describe("S1 map hydraulic flow propagation", () => {
  it("uses an explicit insulation limit without changing the selected material", () => {
    const base = input(4, {
      config: config({ materials: { insulationId: "epoxy_potted" } }),
    });
    const normal = computeS1Map(base);
    const locked = computeS1Map({ ...base, insulationLimitC: 155 });
    expect(normal.points[0].hotspotC).toBeCloseTo(180, 0);
    expect(locked.points[0].hotspotC).toBeCloseTo(155, 0);
    expect(locked.points[0].currentA).toBeLessThan(normal.points[0].currentA);
    expect(base.config.materials.insulationId).toBe("epoxy_potted");
    expect(() => computeS1Map({ ...base, insulationLimitC: 0 })).toThrow(
      /insulationLimitC/,
    );
  });

  it("raises the 500 rpm thermal current and torque limit at 25 L/min versus 1 L/min", () => {
    const lowFlow = computeS1Map(input(1));
    const highFlow = computeS1Map(input(25));
    const lowPoint = lowFlow.points[0];
    const highPoint = highFlow.points[0];

    expect(lowPoint.speedRpm).toBe(500);
    expect(highPoint.speedRpm).toBe(500);
    expect(["insulation", "magnet", "thermal"]).toContain(lowPoint.limitedBy);
    expect(highPoint.currentA).toBeGreaterThan(lowPoint.currentA);
    expect(highPoint.torqueNm).toBeGreaterThan(lowPoint.torqueNm);
  });

  it("keeps manual A/B envelopes distinct in the thermally limited region", () => {
    const chart = buildS1ChartData(input(2), input(12), true);
    const caseA = chart.points.filter((point) => point.caseIndex === 0);
    const caseB = chart.points.filter((point) => point.caseIndex === 1);
    const thermalPairs = caseA.flatMap((pointA, index) => {
      const pointB = caseB[index];
      const thermallyLimited = [pointA.limitedBy, pointB.limitedBy].some(
        (limit) => ["insulation", "magnet", "thermal"].includes(limit),
      );
      return thermallyLimited ? [{ pointA, pointB }] : [];
    });

    expect(thermalPairs.length).toBeGreaterThan(0);
    expect(
      thermalPairs.some(
        ({ pointA, pointB }) =>
          Math.abs(pointA.currentA - pointB.currentA) > 1e-3,
      ),
    ).toBe(true);
  });

  it("leaves pump-curve operation independent of an explicit flow hint", () => {
    const pumpConfig = config({
      pumpId: "pump_80w",
      materials: { insulationId: "nomex_varnish" },
    });
    const lowHint = computeS1Map(input(1, { config: pumpConfig }));
    const highHint = computeS1Map(input(25, { config: pumpConfig }));
    expect(highHint.points).toEqual(lowHint.points);
  });
});
