import { describe, expect, it } from "vitest";
import { DEFAULT_WATERWAY } from "../../thermal/hydraulics";
import { DEFAULT_GEOMETRY, deriveGeometry } from "../geometry";
import { buildRotorCore, buildWaterwaySweeps } from "../motorDetails";

describe("axial serpentine waterway geometry", () => {
  it("keeps every vertex on the cylindrical channel and inside the core axial span", () => {
    const result = buildWaterwaySweeps({
      geometry: DEFAULT_GEOMETRY,
      waterway: {
        ...DEFAULT_WATERWAY,
        topology: "axial_serpentine",
        turns: 8,
        widthRatio: 0.72,
        parallelPaths: 2,
      },
      segmentTemperatures: [35, 38, 42, 47, 53, 60, 68, 76],
    });
    const radius = result.segments[0].userData.channelCenterRadiusMm as number;
    const depth = result.segments[0].userData.depthMm as number;
    const width = result.segments[0].userData.widthMm as number;
    const radialMinimum = radius - depth / 2 - 0.2;
    const radialMaximum = radius + depth / 2 + 0.2;
    const axialMaximum = DEFAULT_GEOMETRY.coreLengthMm / 2 + width / 2 + 0.5;

    for (const segment of result.segments) {
      const position = segment.getAttribute("position");
      expect(position.count).toBeGreaterThan(0);
      for (let index = 0; index < position.count; index += 1) {
        const radial = Math.hypot(position.getX(index), position.getY(index));
        expect(radial).toBeGreaterThanOrEqual(radialMinimum);
        expect(radial).toBeLessThanOrEqual(radialMaximum);
        expect(Math.abs(position.getZ(index))).toBeLessThanOrEqual(
          axialMaximum,
        );
      }
    }
  });
});

describe("rotor axial section length", () => {
  it("supports an explicit sharp half-core extrusion without changing default calls", () => {
    const halfCore = DEFAULT_GEOMETRY.coreLengthMm / 2;
    const sectionRotor = buildRotorCore(DEFAULT_GEOMETRY, false, halfCore);
    sectionRotor.computeBoundingBox();
    expect(sectionRotor.userData.axialLengthMm).toBe(halfCore);
    expect(
      sectionRotor.boundingBox!.max.z - sectionRotor.boundingBox!.min.z,
    ).toBeCloseTo(halfCore, 6);

    const defaultRotor = buildRotorCore(DEFAULT_GEOMETRY);
    defaultRotor.computeBoundingBox();
    expect(defaultRotor.userData.axialLengthMm).toBe(
      DEFAULT_GEOMETRY.coreLengthMm - 0.8,
    );
  });
});

describe("half-section rotor core", () => {
  it("removes the 120 degree sector and avoids holes crossing the cuts", () => {
    const rotor = buildRotorCore(DEFAULT_GEOMETRY, true);
    const position = rotor.getAttribute("position");
    const shaftRadiusMm = deriveGeometry(DEFAULT_GEOMETRY).shaftRadiusMm;
    expect(position.count).toBeGreaterThan(0);
    expect(rotor.userData.halfSection).toBe(true);
    expect(rotor.userData.holeCount).toBeLessThan(8);

    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const angle = (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2);
      const insideCut =
        angle > Math.PI / 6 + 1e-4 && angle < (Math.PI * 5) / 6 - 1e-4;
      expect(insideCut).toBe(false);
    }

    const hasNinetyDegreeVertex = Array.from(
      { length: position.count },
      (_, index) => index,
    ).some(
      (index) =>
        Math.abs(position.getX(index)) < 1e-5 &&
        position.getY(index) > shaftRadiusMm + 2,
    );
    expect(hasNinetyDegreeVertex).toBe(false);
  });
});
