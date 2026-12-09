import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  DEFAULT_GEOMETRY,
  PREVIEW_COLORS,
  deriveGeometry,
  type MotorGeometry,
} from "../../src/viewer/geometry";
import { temperatureToThreeColor } from "../../src/thermal/colorScale";
import { solveEngineeringSteady } from "../../src/thermal/engineeringModel";
import { DEFAULT_WATERWAY } from "../../src/thermal/hydraulics";
import {
  buildEndCovers,
  buildEndWindings,
  buildReferenceChassis,
  buildRotorCore,
  buildShaftDetails,
  buildThermalPathPoints,
  buildWaterwaySweeps,
  applyRadialThermalColors,
  slotRadialBounds,
  sweepRectangular,
  waterwayCenterRadiusMm,
  type EndWindingInput,
  type WaterwayBuildInput,
} from "../../src/viewer/motorDetails";

function expectNonEmpty(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute("position");
  expect(position).toBeDefined();
  expect(position.count).toBeGreaterThan(0);
  const values = position.array;
  expect(values.every((value) => Number.isFinite(value))).toBe(true);
  geometry.computeBoundingBox();
  expect(geometry.boundingBox?.isEmpty()).toBe(false);
}

function windingInput(
  wireType: EndWindingInput["wireType"],
  geometry: MotorGeometry = DEFAULT_GEOMETRY,
): EndWindingInput {
  return {
    geometry,
    wireType,
    slotFillFactor: 0.45,
    coreTemperatureC: 70,
    hotspotTemperatureC: 155,
    colorMaxC: 125,
    thermalAvailable: true,
  };
}

function waterwayInput(
  overrides: Partial<WaterwayBuildInput["waterway"]> = {},
  geometry: MotorGeometry = DEFAULT_GEOMETRY,
): WaterwayBuildInput {
  return {
    geometry,
    waterway: { ...DEFAULT_WATERWAY, ...overrides },
    segmentTemperatures: [35, 38, 42, 47, 53, 60, 68, 76],
  };
}

function colorsAtExtremeZ(
  geometry: THREE.BufferGeometry,
  hottest: boolean,
): number[][] {
  const position = geometry.getAttribute("position");
  const color = geometry.getAttribute("color");
  let extreme = hottest ? -Infinity : Infinity;
  for (let index = 0; index < position.count; index += 1) {
    const z = Math.abs(position.getZ(index));
    extreme = hottest ? Math.max(extreme, z) : Math.min(extreme, z);
  }
  const colors: number[][] = [];
  for (let index = 0; index < position.count; index += 1) {
    if (Math.abs(Math.abs(position.getZ(index)) - extreme) < 1e-5) {
      colors.push([
        color.getX(index),
        color.getY(index),
        color.getZ(index),
        Math.abs(position.getZ(index)),
      ]);
    }
  }
  return colors;
}

describe("industrial end windings", () => {
  it("builds distinct round-wire and double-layer hairpin crowns with thermal colors", () => {
    const round = buildEndWindings(windingInput("round_wire"));
    const hairpin = buildEndWindings(windingInput("hairpin_flat"));
    expectNonEmpty(round.geometry);
    expectNonEmpty(hairpin.geometry);
    expect(round.vertexCount).toBe(
      round.geometry.getAttribute("position").count,
    );
    expect(hairpin.vertexCount).toBe(
      hairpin.geometry.getAttribute("position").count,
    );
    expect(hairpin.vertexCount).not.toBe(round.vertexCount);
    expect(round.geometry).not.toBeInstanceOf(THREE.EdgesGeometry);
    expect(hairpin.geometry).not.toBeInstanceOf(THREE.EdgesGeometry);
    expectNonEmpty(round.bindings);
    expectNonEmpty(hairpin.welds);
    expect(round.bindings.userData.bindingCount).toBe(
      DEFAULT_GEOMETRY.slots * 4,
    );
    expect(hairpin.welds.userData.weldCount).toBe(DEFAULT_GEOMETRY.slots * 4);

    const cold = temperatureToThreeColor(70, 125);
    const hot = temperatureToThreeColor(155, 125);
    for (const result of [round, hairpin]) {
      const colors = result.geometry.getAttribute("color");
      expect(colors).toBeDefined();
      expect(colors.count).toBe(result.vertexCount);
      for (const rgb of colorsAtExtremeZ(result.geometry, false)) {
        expect(rgb[0]).toBeCloseTo(cold.r, 5);
        expect(rgb[1]).toBeCloseTo(cold.g, 5);
        expect(rgb[2]).toBeCloseTo(cold.b, 5);
      }
      for (const rgb of colorsAtExtremeZ(result.geometry, true)) {
        expect(
          rgb[0],
          `${result.geometry.userData.wireType} z=${rgb[3]} span=${result.overhangSpanMm}`,
        ).toBeCloseTo(hot.r, 5);
        expect(rgb[1]).toBeCloseTo(hot.g, 5);
        expect(rgb[2]).toBeCloseTo(hot.b, 5);
      }
    }
  });

  it("aligns both winding types to the same full-slot radial bounds", () => {
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    const expectedInner = d.statorInnerRadiusMm + 1.8;
    const expectedOuter = Math.max(
      expectedInner + 2.4,
      d.yokeInnerRadiusMm - 0.5,
    );
    const bounds = slotRadialBounds(DEFAULT_GEOMETRY);
    expect(bounds.slotInnerR).toBe(expectedInner);
    expect(bounds.slotOuterR).toBe(expectedOuter);
    for (const wireType of ["round_wire", "hairpin_flat"] as const) {
      const result = buildEndWindings(windingInput(wireType));
      expect(result.geometry.userData.slotInnerR).toBe(expectedInner);
      expect(result.geometry.userData.slotOuterR).toBe(expectedOuter);
      expect(result.geometry.userData.rLayer0).toBe(bounds.rLayer0);
      expect(result.geometry.userData.rLayer1).toBe(bounds.rLayer1);
    }
  });

  it("keeps hairpin roots and crowns on exact axial planes with a radial layer gap", () => {
    const result = buildEndWindings(windingInput("hairpin_flat"));
    const position = result.geometry.getAttribute("position");
    const halfLength = DEFAULT_GEOMETRY.coreLengthMm / 2;
    const crownZ = halfLength + result.overhangSpanMm;
    let minimumAbsZ = Number.POSITIVE_INFINITY;
    let maximumAbsZ = 0;
    let maximumInnerRadius = 0;
    let minimumOuterRadius = Number.POSITIVE_INFINITY;
    for (let index = 0; index < position.count; index += 1) {
      const absZ = Math.abs(position.getZ(index));
      minimumAbsZ = Math.min(minimumAbsZ, absZ);
      maximumAbsZ = Math.max(maximumAbsZ, absZ);
      if (
        absZ > halfLength + result.overhangSpanMm * 0.35 &&
        absZ < halfLength + result.overhangSpanMm * 0.65
      ) {
        const radius = Math.hypot(position.getX(index), position.getY(index));
        if (radius < result.geometry.userData.rMidSlot) {
          maximumInnerRadius = Math.max(maximumInnerRadius, radius);
        } else {
          minimumOuterRadius = Math.min(minimumOuterRadius, radius);
        }
      }
    }
    expect(minimumAbsZ).toBeCloseTo(halfLength, 6);
    expect(maximumAbsZ).toBeCloseTo(crownZ, 6);
    expect(maximumInnerRadius).toBeLessThan(minimumOuterRadius);
  });

  it("keeps a 35 C cold end winding blue-cyan and matches the shared scale at every vertex", () => {
    const result = buildEndWindings({
      ...windingInput("round_wire"),
      coreTemperatureC: 35,
      hotspotTemperatureC: 35,
      colorMaxC: 125,
      thermalAvailable: true,
    });
    const expected = temperatureToThreeColor(35, 125);
    const colors = result.geometry.getAttribute("color");
    let maximumError = 0;
    let maximumRed = 0;
    for (let index = 0; index < colors.count; index += 1) {
      maximumError = Math.max(
        maximumError,
        Math.abs(colors.getX(index) - expected.r),
        Math.abs(colors.getY(index) - expected.g),
        Math.abs(colors.getZ(index) - expected.b),
      );
      maximumRed = Math.max(maximumRed, colors.getX(index));
    }
    expect(maximumError).toBeLessThan(1e-6);
    expect(maximumRed).toBeLessThan(1e-6);
    for (const rootColor of colorsAtExtremeZ(result.geometry, false)) {
      expect(rootColor[0]).toBeCloseTo(expected.r, 6);
      expect(rootColor[1]).toBeCloseTo(expected.g, 6);
      expect(rootColor[2]).toBeCloseTo(expected.b, 6);
    }
  });

  it("shifts a 125 C crown from red to orange-yellow on the 25–180 C scale", () => {
    const narrow = buildEndWindings({
      ...windingInput("hairpin_flat"),
      coreTemperatureC: 125,
      hotspotTemperatureC: 125,
      colorMaxC: 125,
      thermalAvailable: true,
    });
    const wide = buildEndWindings({
      ...windingInput("hairpin_flat"),
      coreTemperatureC: 125,
      hotspotTemperatureC: 125,
      colorMaxC: 180,
      thermalAvailable: true,
    });
    const narrowColor = colorsAtExtremeZ(narrow.geometry, true)[0];
    const wideColor = colorsAtExtremeZ(wide.geometry, true)[0];
    expect(narrowColor[0]).toBeCloseTo(1, 6);
    expect(narrowColor[1]).toBeCloseTo(0, 6);
    expect(wideColor[0]).toBeCloseTo(1, 6);
    expect(wideColor[1]).toBeGreaterThan(narrowColor[1] + 0.1);
    expect(wideColor[2]).toBeCloseTo(0, 6);
  });

  it("uses the shared preview winding color when thermal output is unavailable", () => {
    const result = buildEndWindings({
      ...windingInput("round_wire"),
      coreTemperatureC: 35,
      hotspotTemperatureC: 129.57,
      colorMaxC: 180,
      thermalAvailable: false,
    });
    const expected = new THREE.Color(PREVIEW_COLORS.winding);
    const colors = result.geometry.getAttribute("color");
    let maximumError = 0;
    for (let index = 0; index < colors.count; index += 1) {
      maximumError = Math.max(
        maximumError,
        Math.abs(colors.getX(index) - expected.r),
        Math.abs(colors.getY(index) - expected.g),
        Math.abs(colors.getZ(index) - expected.b),
      );
    }
    expect(maximumError).toBeLessThan(1e-6);
  });

  it("uses the specified overhang formula and clamps its bounds", () => {
    for (const geometry of [
      DEFAULT_GEOMETRY,
      { ...DEFAULT_GEOMETRY, statorInnerDiameterMm: 90, coreLengthMm: 300 },
      { ...DEFAULT_GEOMETRY, statorInnerDiameterMm: 150, coreLengthMm: 30 },
    ]) {
      const d = deriveGeometry(geometry);
      const rMid = (d.statorInnerRadiusMm + d.toothRootRadiusMm) / 2;
      const expected = Math.min(
        22,
        Math.max(10.5, ((Math.PI * rMid) / geometry.poles) * 0.52),
      );
      expect(
        buildEndWindings(windingInput("round_wire", geometry)).overhangSpanMm,
      ).toBeCloseTo(expected, 10);
    }
  });
});

function radialColorGeometry(radiiMm: number[]): THREE.BufferGeometry {
  return new THREE.BufferGeometry().setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      radiiMm.flatMap((radius) => [radius, 0, 0]),
      3,
    ),
  );
}

function colorAtRadius(
  geometry: THREE.BufferGeometry,
  radiusMm: number,
): THREE.Color {
  const position = geometry.getAttribute("position");
  const color = geometry.getAttribute("color");
  const index = Array.from(
    { length: position.count },
    (_, value) => value,
  ).find((value) => Math.abs(position.getX(value) - radiusMm) < 1e-4);
  if (index === undefined)
    throw new Error(`Missing vertex at radius ${radiusMm}.`);
  return new THREE.Color(
    color.getX(index),
    color.getY(index),
    color.getZ(index),
  );
}

describe("radial thermal core coloring", () => {
  it("moves stator-tooth color from the hot slot side to the cooler tooth root", () => {
    const steady = solveEngineeringSteady();
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    const geometry = radialColorGeometry([
      d.statorInnerRadiusMm,
      (d.statorInnerRadiusMm + d.yokeInnerRadiusMm) / 2,
      d.yokeInnerRadiusMm,
    ]);
    const positions = Array.from(geometry.getAttribute("position").array);
    const innerTemperatureC =
      0.45 * steady.nodeTemperatures.statorTeeth +
      0.55 * steady.nodeTemperatures.winding;
    const outerTemperatureC =
      0.5 *
      (steady.nodeTemperatures.statorTeeth +
        steady.nodeTemperatures.statorYoke);
    applyRadialThermalColors(geometry, {
      part: "statorTeeth",
      geometry: DEFAULT_GEOMETRY,
      temperatures: steady.nodeTemperatures,
      colorMaxC: 125,
    });

    const inner = colorAtRadius(geometry, d.statorInnerRadiusMm);
    const outer = colorAtRadius(geometry, d.yokeInnerRadiusMm);
    expect(inner.r).toBeGreaterThan(outer.r);
    expect(inner.b).toBeLessThan(outer.b);
    expect(inner.r).toBeCloseTo(
      temperatureToThreeColor(innerTemperatureC, 125).r,
      6,
    );
    expect(outer.r).toBeCloseTo(
      temperatureToThreeColor(outerTemperatureC, 125).r,
      6,
    );
    expect(Array.from(geometry.getAttribute("position").array)).toEqual(
      positions,
    );
  });

  it("uses logarithmic cylindrical conduction from the yoke root to the jacket", () => {
    const steady = solveEngineeringSteady();
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    const middleRadiusMm = Math.sqrt(
      d.yokeInnerRadiusMm * d.statorOuterRadiusMm,
    );
    const geometry = radialColorGeometry([
      d.yokeInnerRadiusMm,
      middleRadiusMm,
      d.statorOuterRadiusMm,
    ]);
    const innerTemperatureC =
      0.5 *
      (steady.nodeTemperatures.statorTeeth +
        steady.nodeTemperatures.statorYoke);
    const outerTemperatureC =
      0.5 * steady.nodeTemperatures.statorYoke +
      0.5 * steady.nodeTemperatures.jacketWall;
    applyRadialThermalColors(geometry, {
      part: "statorYoke",
      geometry: DEFAULT_GEOMETRY,
      temperatures: steady.nodeTemperatures,
      colorMaxC: 125,
    });

    const inner = colorAtRadius(geometry, d.yokeInnerRadiusMm);
    const middle = colorAtRadius(geometry, middleRadiusMm);
    const outer = colorAtRadius(geometry, d.statorOuterRadiusMm);
    expect(inner.r).toBeGreaterThan(outer.r);
    expect(inner.b).toBeLessThan(outer.b);
    expect(middle.r).toBeCloseTo(
      temperatureToThreeColor((innerTemperatureC + outerTemperatureC) / 2, 125)
        .r,
      6,
    );
  });

  it("warms the rotor outward toward the adjacent permanent magnets", () => {
    const steady = solveEngineeringSteady();
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    const geometry = radialColorGeometry([
      d.shaftRadiusMm,
      d.rotorOuterRadiusMm,
    ]);
    const innerTemperatureC = steady.nodeTemperatures.rotorIron - 4;
    const outerTemperatureC =
      0.45 * steady.nodeTemperatures.rotorIron +
      0.55 * steady.nodeTemperatures.magnet;
    applyRadialThermalColors(geometry, {
      part: "rotorIron",
      geometry: DEFAULT_GEOMETRY,
      temperatures: steady.nodeTemperatures,
      colorMaxC: 125,
    });
    const inner = colorAtRadius(geometry, d.shaftRadiusMm);
    const outer = colorAtRadius(geometry, d.rotorOuterRadiusMm);
    expect(outer.r).toBeGreaterThan(inner.r);
    expect(outer.b).toBeLessThan(inner.b);
    expect(outer.r).toBeCloseTo(
      temperatureToThreeColor(outerTemperatureC, 125).r,
      6,
    );
  });

  it("updates the existing color attribute in place when the scale changes", () => {
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    const geometry = radialColorGeometry([d.statorInnerRadiusMm]);
    const temperatures = {
      ...solveEngineeringSteady().nodeTemperatures,
      winding: 180,
      statorTeeth: 160,
      statorYoke: 140,
    };
    const input = {
      part: "statorTeeth" as const,
      geometry: DEFAULT_GEOMETRY,
      temperatures,
    };
    applyRadialThermalColors(geometry, { ...input, colorMaxC: 125 });
    const attribute = geometry.getAttribute("color");
    const narrow = Array.from(attribute.array);
    applyRadialThermalColors(geometry, { ...input, colorMaxC: 180 });
    expect(geometry.getAttribute("color")).toBe(attribute);
    expect(Array.from(attribute.array)).not.toEqual(narrow);
  });
});

describe("rectangular waterway sweeps", () => {
  it.each([1, 2] as const)(
    "builds eight nonempty helix buckets for %i branch(es)",
    (parallelPaths) => {
      const result = buildWaterwaySweeps(
        waterwayInput({ topology: "helix", turns: 6, parallelPaths }),
      );
      expect(result.topology).toBe("helix");
      expect(result.branchCount).toBe(parallelPaths);
      expect(result.segments).toHaveLength(8);
      result.segments.forEach((segment, index) => {
        expectNonEmpty(segment);
        expect(segment.userData.topology).toBe("helix");
        expect(segment.userData.branchCount).toBe(parallelPaths);
        expect(segment.userData.segmentIndex).toBe(index);
        expect(segment.userData.holeCount).toBe(parallelPaths);
        expect(segment.getAttribute("color").count).toBe(
          segment.getAttribute("position").count,
        );
      });
      expect(result.paths).toHaveLength(parallelPaths);
      expect(result.sectionHoles).toHaveLength(parallelPaths);
      expect(result.paths[0].points[0].z).toBeCloseTo(
        -DEFAULT_GEOMETRY.coreLengthMm / 2,
        8,
      );
      expect(result.paths[0].points.at(-1)?.z).toBeCloseTo(
        DEFAULT_GEOMETRY.coreLengthMm / 2,
        8,
      );
      if (parallelPaths === 2) {
        const [a, b] = result.sectionHoles;
        expect(a.x).toBeCloseTo(-b.x, 8);
        expect(a.y).toBeCloseTo(-b.y, 8);
      }
    },
  );

  it("uses the requested helix turns and rectangular jacket dimensions", () => {
    const input = waterwayInput({ turns: 7, widthRatio: 0.6 });
    const result = buildWaterwaySweeps(input);
    const radius = waterwayCenterRadiusMm(input.geometry);
    const pitch = input.geometry.coreLengthMm / 7;
    expect(result.segments[0].userData.totalPasses).toBe(7);
    expect(result.segments[0].userData.widthMm).toBeCloseTo(0.6 * pitch, 10);
    expect(result.segments[0].userData.depthMm).toBeCloseTo(3.5, 10);
    expect(result.segments[0].userData.channelCenterRadiusMm).toBeCloseTo(
      radius,
      10,
    );
    for (const point of result.paths[0].points) {
      expect(Math.hypot(point.x, point.y)).toBeCloseTo(radius, 8);
    }
  });

  it("builds dense axial passes, symmetric branches and all mid-section intersections", () => {
    const single = buildWaterwaySweeps(
      waterwayInput({ topology: "axial_serpentine", parallelPaths: 1 }),
    );
    const dual = buildWaterwaySweeps(
      waterwayInput({ topology: "axial_serpentine", parallelPaths: 2 }),
    );
    expect(single.paths).toHaveLength(1);
    expect(dual.paths).toHaveLength(2);
    expect(dual.branchCount).toBe(2);
    expect(single.sectionHoles.length).toBeGreaterThan(2);
    expect(dual.sectionHoles.length).toBeGreaterThan(2);
    expect(dual.sectionHoles.length).toBeGreaterThanOrEqual(
      single.sectionHoles.length,
    );
    expect(dual.sectionHoles.filter((hole) => hole.x < 0)).toHaveLength(
      dual.sectionHoles.length / 2,
    );
    expect(dual.sectionHoles.filter((hole) => hole.x > 0)).toHaveLength(
      dual.sectionHoles.length / 2,
    );
    expect(single.segments).toHaveLength(8);
    single.segments.forEach(expectNonEmpty);
    dual.segments.forEach((segment) => {
      expectNonEmpty(segment);
      expect(segment.userData.holeCount).toBe(dual.sectionHoles.length);
    });
    const pitch = DEFAULT_GEOMETRY.coreLengthMm / DEFAULT_WATERWAY.turns;
    const radius = waterwayCenterRadiusMm(DEFAULT_GEOMETRY);
    expect(single.segments[0].userData.totalPasses).toBe(
      Math.max(1, Math.round((2 * Math.PI * radius) / pitch)),
    );
    expect(single.sectionHoles.every((hole) => hole.segmentIndex === 4)).toBe(
      true,
    );
    expect(single.sectionHoles[0].widthMm).toBeCloseTo(
      DEFAULT_WATERWAY.widthRatio * pitch,
      10,
    );
  });

  it("keeps the channel outside the stator and densifies every axial U-bend independently", () => {
    const input = waterwayInput({
      topology: "axial_serpentine",
      turns: 8,
      widthRatio: 0.72,
      parallelPaths: 2,
    });
    const result = buildWaterwaySweeps(input);
    const statorOuterRadiusMm = deriveGeometry(
      input.geometry,
    ).statorOuterRadiusMm;
    const expectedRadius = waterwayCenterRadiusMm(input.geometry);
    const passesPerPath =
      result.segments[0].userData.totalPasses / result.branchCount;
    const expectedPrimitives = (2 * passesPerPath - 1) * result.branchCount;
    const width =
      input.waterway.widthRatio *
      (input.geometry.coreLengthMm / input.waterway.turns);

    for (const segment of result.segments) {
      expect(segment.userData.channelCenterRadiusMm).toBeCloseTo(
        expectedRadius,
        10,
      );
      expect(segment.userData.sweepPrimitiveCount).toBe(expectedPrimitives);
      expect(segment.userData.minimumPrimitiveSteps).toBe(24);
      expect(segment.userData.maximumPrimitiveSteps).toBe(32);
    }
    for (const path of result.paths) {
      expect(path.points.length).toBe(
        1 + passesPerPath * 24 + (passesPerPath - 1) * 32,
      );
      let minimumRadius = Number.POSITIVE_INFINITY;
      let maximumGapMm = 0;
      path.points.forEach((point, index) => {
        minimumRadius = Math.min(minimumRadius, Math.hypot(point.x, point.y));
        if (index > 0)
          maximumGapMm = Math.max(
            maximumGapMm,
            point.distanceTo(path.points[index - 1]),
          );
      });
      expect(minimumRadius).toBeGreaterThanOrEqual(
        statorOuterRadiusMm + 1.2 - 1e-6,
      );
      expect(maximumGapMm).toBeLessThan(width * 0.8);
    }
  });

  it("sweeps a genuinely rectangular section with a radial offset", () => {
    const curve = new THREE.LineCurve3(
      new THREE.Vector3(10, 0, 0),
      new THREE.Vector3(10, 0, 10),
    );
    const geometry = sweepRectangular(curve, 4, 2, 1, 8);
    expectNonEmpty(geometry);
    geometry.computeBoundingBox();
    expect(geometry.boundingBox?.min.x).toBeCloseTo(10, 6);
    expect(geometry.boundingBox?.max.x).toBeCloseTo(12, 6);
    expect(geometry.boundingBox?.min.y).toBeCloseTo(-2, 6);
    expect(geometry.boundingBox?.max.y).toBeCloseTo(2, 6);
    expect(geometry.boundingBox?.min.z).toBeCloseTo(0, 6);
    expect(geometry.boundingBox?.max.z).toBeCloseTo(10, 6);
  });
});

describe("rotor, shaft, covers and reference chassis", () => {
  it("extrudes a rotor disk with eight real circular reduction holes", () => {
    const rotor = buildRotorCore(DEFAULT_GEOMETRY);
    expectNonEmpty(rotor);
    expect(rotor).toBeInstanceOf(THREE.ExtrudeGeometry);
    expect(rotor.userData.holeCount).toBe(8);
    expect(rotor.userData.angleOffsetRad).toBeCloseTo(Math.PI / 8, 10);
    expect(rotor.userData.shaftHoleCount).toBe(1);
  });

  it("builds paired bearing shoulders and an output key", () => {
    const details = buildShaftDetails(DEFAULT_GEOMETRY);
    expectNonEmpty(details.shoulders);
    expectNonEmpty(details.key);
    expect(details.shoulders.userData.shoulderCount).toBe(2);
    expect(details.key.userData.lengthMm).toBeGreaterThan(0);
  });

  it("merges cast end covers with eight ribs and six bolt ears each", () => {
    const covers = buildEndCovers(DEFAULT_GEOMETRY);
    for (const cover of [covers.front, covers.back]) {
      expectNonEmpty(cover);
      expect(cover.userData.ribCount).toBe(8);
      expect(cover.userData.boltCount).toBe(6);
      expect(cover.userData.bearingSeatCount).toBe(1);
      expect(cover.userData.material).toBe("cast aluminum");
    }
  });

  it("builds the thermal path from live geometry rather than fixed radii", () => {
    const points = buildThermalPathPoints(DEFAULT_GEOMETRY);
    const d = deriveGeometry(DEFAULT_GEOMETRY);
    expect(points).toHaveLength(5);
    expect(Math.hypot(points[0].x, points[0].y)).toBeCloseTo(
      (d.statorInnerRadiusMm + d.toothRootRadiusMm) / 2,
      10,
    );
    expect(Math.hypot(points[4].x, points[4].y)).toBeCloseTo(
      d.channelCenterRadiusMm,
      10,
    );
    const scaled = buildThermalPathPoints({
      ...DEFAULT_GEOMETRY,
      statorOuterDiameterMm: 200,
    });
    expect(Math.hypot(scaled[4].x, scaled[4].y)).toBeGreaterThan(
      Math.hypot(points[4].x, points[4].y),
    );
  });

  it("builds polar concentric circles and orthogonal scale ticks", () => {
    const chassis = buildReferenceChassis(105);
    expect(chassis).toBeInstanceOf(THREE.BufferGeometry);
    expectNonEmpty(chassis);
    expect(chassis.userData.circleCount).toBe(4);
    expect(chassis.userData.tickCount).toBe(16);
    expect(chassis.getAttribute("position").count).toBe((4 * 128 + 4 + 16) * 2);
  });
});
