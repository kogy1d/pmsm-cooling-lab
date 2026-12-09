import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { deriveGeometry, PREVIEW_COLORS, type MotorGeometry } from "./geometry";
import { temperatureToThreeColor } from "../thermal/colorScale";
import type { NodeTemperatures } from "../thermal/types";
import type { WireType } from "../thermal/materials";
import type { RotorTopology } from "../thermal/engineeringModel";
import type { Topology, WaterwayConfig } from "../thermal/hydraulics";

const TAU = Math.PI * 2;
const THERMAL_SEGMENT_COUNT = 8;

export interface EndWindingInput {
  geometry: MotorGeometry;
  wireType: WireType;
  slotFillFactor: number;
  coreTemperatureC: number;
  hotspotTemperatureC: number;
  driveEndHotspotC?: number;
  nonDriveEndHotspotC?: number;
  colorMaxC: 125 | 180;
  thermalAvailable: boolean;
}

export interface EndWindingResult {
  geometry: THREE.BufferGeometry;
  bindings: THREE.BufferGeometry;
  welds: THREE.BufferGeometry;
  overhangSpanMm: number;
  vertexCount: number;
}

export interface WaterwayBuildInput {
  geometry: MotorGeometry;
  waterway: WaterwayConfig;
  segmentTemperatures: number[];
}

export interface WaterwayHole {
  x: number;
  y: number;
  widthMm: number;
  depthMm: number;
  angleRad: number;
  segmentIndex: number;
}

export interface WaterwayPath {
  branch: number;
  points: THREE.Vector3[];
}

export interface WaterwayBuildResult {
  segments: THREE.BufferGeometry[];
  paths: WaterwayPath[];
  sectionHoles: WaterwayHole[];
  branchCount: number;
  topology: Topology;
}

interface Frame {
  tangent: THREE.Vector3;
  widthAxis: THREE.Vector3;
  depthAxis: THREE.Vector3;
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finitePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number.`);
  }
  return value;
}

export function waterwayChannelDepthMm(geometry: MotorGeometry): number {
  return clamp(geometry.jacketThicknessMm * 0.35, 2.5, 6);
}

export function waterwayCenterRadiusMm(
  geometry: MotorGeometry,
  depthMm = waterwayChannelDepthMm(geometry),
): number {
  const statorOuterRadiusMm = deriveGeometry(geometry).statorOuterRadiusMm;
  return statorOuterRadiusMm + depthMm / 2 + 1.2;
}

function emptyGeometry(
  userData: Record<string, unknown> = {},
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
  geometry.userData = { ...userData };
  return geometry;
}

function nonIndexed(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  return geometry.index ? geometry.toNonIndexed() : geometry;
}

function mergeMeshGeometries(
  parts: THREE.BufferGeometry[],
  userData: Record<string, unknown> = {},
): THREE.BufferGeometry {
  if (parts.length === 0) return emptyGeometry(userData);
  const normalized = parts.map((geometry) => {
    const converted = nonIndexed(geometry);
    if (converted !== geometry) geometry.dispose();
    return converted;
  });
  const merged = mergeGeometries(normalized, false);
  normalized.forEach((geometry) => geometry.dispose());
  if (!merged) throw new Error("Unable to merge motor detail geometries.");
  merged.userData = { ...userData };
  merged.computeBoundingSphere();
  return merged;
}

function cylinderZ(
  radius: number,
  depth: number,
  segments = 64,
): THREE.CylinderGeometry {
  const geometry = new THREE.CylinderGeometry(radius, radius, depth, segments);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

function extrudeCentered(
  shape: THREE.Shape,
  depth: number,
  bevel = 0,
): THREE.ExtrudeGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelSegments: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 48,
  });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}

function circlePath(
  x: number,
  y: number,
  radius: number,
  clockwise = true,
): THREE.Path {
  const path = new THREE.Path();
  path.absarc(x, y, radius, 0, TAU, clockwise);
  return path;
}

function ringShape(outerRadius: number, innerRadius: number): THREE.Shape {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerRadius, 0, TAU, false);
  shape.holes.push(circlePath(0, 0, innerRadius));
  return shape;
}

function normalizeAngle(angle: number): number {
  return ((angle % TAU) + TAU) % TAU;
}

function keptInHalfSection(angle: number): boolean {
  const normalized = normalizeAngle(angle);
  return normalized < Math.PI / 6 || normalized > (Math.PI * 5) / 6;
}

function holeClearsHalfSectionCuts(
  x: number,
  y: number,
  holeRadius: number,
  innerRadius: number,
  outerRadius: number,
): boolean {
  for (const cutAngle of [Math.PI / 6, (Math.PI * 5) / 6]) {
    const radialX = Math.cos(cutAngle);
    const radialY = Math.sin(cutAngle);
    const projection = clamp(
      x * radialX + y * radialY,
      innerRadius,
      outerRadius,
    );
    const distance = Math.hypot(
      x - radialX * projection,
      y - radialY * projection,
    );
    if (distance < holeRadius + 1.2) return false;
  }
  return true;
}

/**
 * Sweep a closed rectangular section along a curve. The section width follows
 * the helix/axial direction and its depth remains radial. radialMm offsets the
 * whole section outward from the curve's cylindrical centreline.
 */
export function sweepRectangular(
  curve: THREE.Curve<THREE.Vector3>,
  widthMm: number,
  depthMm: number,
  radialMm: number,
  segments: number,
): THREE.BufferGeometry {
  finitePositive(widthMm, "widthMm");
  finitePositive(depthMm, "depthMm");
  if (!Number.isFinite(radialMm))
    throw new TypeError("radialMm must be finite.");
  const steps = Math.max(2, Math.floor(segments));
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  let previous: Frame | undefined;
  const frames: Frame[] = [];

  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const point = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();
    if (tangent.lengthSq() < 1e-12)
      throw new Error("The sweep curve has a zero tangent.");
    let depthAxis = new THREE.Vector3(point.x, point.y, 0);
    if (depthAxis.lengthSq() < 1e-12)
      depthAxis = previous?.depthAxis.clone() ?? new THREE.Vector3(1, 0, 0);
    depthAxis.addScaledVector(tangent, -depthAxis.dot(tangent));
    if (depthAxis.lengthSq() < 1e-12)
      depthAxis = previous?.depthAxis.clone() ?? new THREE.Vector3(1, 0, 0);
    depthAxis.normalize();
    const widthAxis = new THREE.Vector3()
      .crossVectors(depthAxis, tangent)
      .normalize();
    // Preserve the section orientation when a curve doubles back.
    if (previous && widthAxis.dot(previous.widthAxis) < 0) widthAxis.negate();
    const frame = { tangent, widthAxis, depthAxis };
    frames.push(frame);
    previous = frame;
  }

  const corners = [
    [-widthMm / 2, -depthMm / 2],
    [widthMm / 2, -depthMm / 2],
    [widthMm / 2, depthMm / 2],
    [-widthMm / 2, depthMm / 2],
  ];
  const points = frames.map((frame) => corners.map(() => new THREE.Vector3()));
  frames.forEach((frame, index) => {
    const center = curve.getPoint(index / steps);
    corners.forEach((corner, cornerIndex) => {
      points[index][cornerIndex]
        .copy(center)
        .addScaledVector(frame.widthAxis, corner[0])
        .addScaledVector(frame.depthAxis, corner[1] + radialMm);
    });
  });

  const pushTriangle = (
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    side: number,
  ): void => {
    const normal = new THREE.Vector3()
      .crossVectors(b.clone().sub(a), c.clone().sub(a))
      .normalize();
    [a, b, c].forEach((point) => {
      positions.push(point.x, point.y, point.z);
      normals.push(normal.x, normal.y, normal.z);
    });
    uvs.push(0, side, 1, side, 1, side + 1);
  };

  for (let index = 0; index < steps; index += 1) {
    for (let side = 0; side < 4; side += 1) {
      const next = (side + 1) % 4;
      const a = points[index][side];
      const b = points[index + 1][side];
      const c = points[index + 1][next];
      const d = points[index][next];
      pushTriangle(a, b, c, side / 4);
      pushTriangle(a, c, d, side / 4);
    }
  }
  for (let corner = 1; corner < 3; corner += 1) {
    pushTriangle(points[0][0], points[0][corner], points[0][corner + 1], 1);
    pushTriangle(
      points[steps][0],
      points[steps][corner + 1],
      points[steps][corner],
      1,
    );
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingSphere();
  return geometry;
}

function applyEndWindingColors(
  geometry: THREE.BufferGeometry,
  coreLengthMm: number,
  overhangSpanMm: number,
  coreTemperatureC: number,
  hotspotTemperatureC: number,
  colorMaxC: 125 | 180,
  thermalAvailable: boolean,
  driveEndHotspotC = hotspotTemperatureC,
  nonDriveEndHotspotC = hotspotTemperatureC,
): void {
  const position = geometry.getAttribute("position");
  const colors = new Float32Array(position.count * 3);
  const previewColor = new THREE.Color(PREVIEW_COLORS.winding);
  for (let index = 0; index < position.count; index += 1) {
    const z = position.getZ(index);
    const u = clamp(
      (Math.abs(z) - coreLengthMm / 2) / overhangSpanMm,
      0,
      1,
    );
    const targetEndHotspot = z >= 0 ? driveEndHotspotC : nonDriveEndHotspotC;
    const localTemperatureC =
      coreTemperatureC + (targetEndHotspot - coreTemperatureC) * u;
    const color = thermalAvailable
      ? temperatureToThreeColor(localTemperatureC, colorMaxC)
      : previewColor;
    colors[index * 3] = color.r;
    colors[index * 3 + 1] = color.g;
    colors[index * 3 + 2] = color.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

export type RadialThermalPart = "statorTeeth" | "statorYoke" | "rotorIron";

export interface RadialThermalColorInput {
  part: RadialThermalPart;
  geometry: MotorGeometry;
  temperatures: NodeTemperatures;
  colorMaxC: 125 | 180;
}

/** Update only vertex colors from the exact seven-node thermal solution. */
export function applyRadialThermalColors(
  geometry: THREE.BufferGeometry,
  input: RadialThermalColorInput,
): void {
  const position = geometry.getAttribute("position");
  const d = deriveGeometry(input.geometry);
  let innerRadiusMm: number;
  let outerRadiusMm: number;
  let innerTemperatureC: number;
  let outerTemperatureC: number;
  let logarithmic = false;

  if (input.part === "statorTeeth") {
    innerRadiusMm = d.statorInnerRadiusMm;
    outerRadiusMm = d.yokeInnerRadiusMm;
    innerTemperatureC =
      0.45 * input.temperatures.statorTeeth + 0.55 * input.temperatures.winding;
    outerTemperatureC =
      0.5 * (input.temperatures.statorTeeth + input.temperatures.statorYoke);
  } else if (input.part === "statorYoke") {
    innerRadiusMm = d.yokeInnerRadiusMm;
    outerRadiusMm = d.statorOuterRadiusMm;
    innerTemperatureC =
      0.5 * (input.temperatures.statorTeeth + input.temperatures.statorYoke);
    outerTemperatureC =
      0.5 * input.temperatures.statorYoke + 0.5 * input.temperatures.jacketWall;
    logarithmic = true;
  } else {
    innerRadiusMm = d.shaftRadiusMm;
    outerRadiusMm = d.rotorOuterRadiusMm;
    innerTemperatureC = input.temperatures.rotorIron - 4;
    outerTemperatureC =
      0.45 * input.temperatures.rotorIron + 0.55 * input.temperatures.magnet;
  }

  const radialSpanMm = outerRadiusMm - innerRadiusMm;
  if (radialSpanMm <= 0) {
    throw new RangeError(
      "Radial thermal interpolation requires a positive radial span.",
    );
  }
  const logarithmicSpan = Math.log(outerRadiusMm / innerRadiusMm);
  const existingColor = geometry.getAttribute("color");
  const colors =
    existingColor instanceof THREE.BufferAttribute &&
    existingColor.count === position.count
      ? existingColor
      : new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  colors.setUsage(THREE.DynamicDrawUsage);
  const colorCache = new Map<number, THREE.Color>();

  for (let index = 0; index < position.count; index += 1) {
    const radiusMm = Math.hypot(position.getX(index), position.getY(index));
    const normalizedRadius = clamp(
      logarithmic
        ? Math.log(radiusMm / innerRadiusMm) / logarithmicSpan
        : (radiusMm - innerRadiusMm) / radialSpanMm,
      0,
      1,
    );
    const localTemperatureC =
      innerTemperatureC +
      (outerTemperatureC - innerTemperatureC) * normalizedRadius;
    let color = colorCache.get(localTemperatureC);
    if (!color) {
      color = temperatureToThreeColor(localTemperatureC, input.colorMaxC);
      colorCache.set(localTemperatureC, color);
    }
    colors.setXYZ(index, color.r, color.g, color.b);
  }

  colors.needsUpdate = true;
  geometry.setAttribute("color", colors);
  geometry.userData.thermalMapping = {
    part: input.part,
    mode: logarithmic
      ? "cylindrical logarithmic radial conduction"
      : "linear radial conduction",
    colorMaxC: input.colorMaxC,
    innerTemperatureC,
    outerTemperatureC,
  };
}

export function slotRadialBounds(geometry: MotorGeometry): {
  slotInnerR: number;
  slotOuterR: number;
  slotSpanR: number;
  rLayer0: number;
  rLayer1: number;
  rMidSlot: number;
} {
  const d = deriveGeometry(geometry);
  const slotInnerR = d.statorInnerRadiusMm + 1.8;
  const slotOuterR = Math.max(slotInnerR + 2.4, d.yokeInnerRadiusMm - 0.5);
  const slotSpanR = slotOuterR - slotInnerR;
  const rLayer0 = slotInnerR + slotSpanR * 0.26;
  const rLayer1 = slotInnerR + slotSpanR * 0.74;
  return {
    slotInnerR,
    slotOuterR,
    slotSpanR,
    rLayer0,
    rLayer1,
    rMidSlot: (rLayer0 + rLayer1) / 2,
  };
}

function polar(radius: number, angle: number, z: number): THREE.Vector3 {
  return new THREE.Vector3(
    radius * Math.cos(angle),
    radius * Math.sin(angle),
    z,
  );
}

function roundBasketCurve(
  slotAngle: number,
  endAngle: number,
  rLayer0: number,
  rMidSlot: number,
  rLayer1: number,
  side: -1 | 1,
  halfLength: number,
  span: number,
  slotPitch: number,
): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(
    [
      polar(rLayer0, slotAngle, side * halfLength),
      polar(
        rLayer0,
        slotAngle + slotPitch * 0.15,
        side * (halfLength + span * 0.28),
      ),
      polar(rMidSlot, slotAngle + slotPitch, side * (halfLength + span)),
      polar(
        rLayer1,
        endAngle - slotPitch * 0.15,
        side * (halfLength + span * 0.28),
      ),
      polar(rLayer1, endAngle, side * halfLength),
    ],
    false,
    "centripetal",
  );
}

class AxialEndpointCatmullRomCurve extends THREE.CatmullRomCurve3 {
  getTangent(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    if (t <= 1e-8) {
      return target.set(
        0,
        0,
        Math.sign(this.points[1].z - this.points[0].z) || 1,
      );
    }
    if (t >= 1 - 1e-8) {
      return target.set(
        0,
        0,
        Math.sign(this.points[4].z - this.points[3].z) || 1,
      );
    }
    return super.getTangent(t, target);
  }
}

function hairpinLegCurve(
  startRadius: number,
  startAngle: number,
  crownRadius: number,
  crownAngle: number,
  side: -1 | 1,
  halfLength: number,
  span: number,
): AxialEndpointCatmullRomCurve {
  const travelAngle = crownAngle - startAngle;
  return new AxialEndpointCatmullRomCurve(
    [
      polar(startRadius, startAngle, side * halfLength),
      polar(startRadius, startAngle, side * (halfLength + 1.8)),
      polar(
        THREE.MathUtils.lerp(startRadius, crownRadius, 0.55),
        startAngle + travelAngle * 0.38,
        side * (halfLength + span * 0.42),
      ),
      polar(crownRadius, crownAngle, side * (halfLength + span * 0.74)),
      polar(crownRadius, crownAngle, side * (halfLength + span)),
    ],
    false,
    "centripetal",
  );
}

export function buildEndWindings(input: EndWindingInput): EndWindingResult {
  finitePositive(input.geometry.coreLengthMm, "coreLengthMm");
  if (!Number.isFinite(input.slotFillFactor) || input.slotFillFactor <= 0) {
    throw new RangeError("slotFillFactor must be positive and finite.");
  }
  if (
    !Number.isFinite(input.coreTemperatureC) ||
    !Number.isFinite(input.hotspotTemperatureC)
  ) {
    throw new TypeError("End-winding temperatures must be finite.");
  }
  if (input.colorMaxC !== 125 && input.colorMaxC !== 180) {
    throw new RangeError("colorMaxC must be 125 or 180.");
  }
  if (typeof input.thermalAvailable !== "boolean") {
    throw new TypeError("thermalAvailable must be boolean.");
  }
  const { geometry: motor, wireType } = input;
  const d = deriveGeometry(motor);
  const halfLength = motor.coreLengthMm / 2;
  const rMid = (d.statorInnerRadiusMm + d.toothRootRadiusMm) / 2;
  const span = clamp(((Math.PI * rMid) / motor.poles) * 0.52, 10.5, 22);
  const slotPitch = TAU / motor.slots;
  const { slotInnerR, slotOuterR, slotSpanR, rLayer0, rLayer1, rMidSlot } =
    slotRadialBounds(motor);
  const fillScale = Math.sqrt(clamp(input.slotFillFactor, 0.05, 1) / 0.45);
  const conductors: THREE.BufferGeometry[] = [];
  const bindings: THREE.BufferGeometry[] = [];
  const welds: THREE.BufferGeometry[] = [];
  let bindingCount = 0;
  let weldCount = 0;

  if (wireType === "round_wire") {
    const radius = clamp(slotPitch * rLayer0 * 0.23 * fillScale, 0.85, 2.1);
    for (let slot = 0; slot < motor.slots; slot += 1) {
      const slotAngle = slot * slotPitch + slotPitch / 2;
      const endAngle = slotAngle + slotPitch * 2;
      for (const side of [-1, 1] as const) {
        const curve = roundBasketCurve(
          slotAngle,
          endAngle,
          rLayer0,
          rMidSlot,
          rLayer1,
          side,
          halfLength,
          span,
          slotPitch,
        );
        conductors.push(new THREE.TubeGeometry(curve, 28, radius, 8, false));
        for (const t of [0.28, 0.72]) {
          const ring = new THREE.TorusGeometry(
            radius * 1.09,
            Math.max(0.16, radius * 0.07),
            6,
            20,
          );
          const bindingPoint = curve.getPointAt(t);
          const bindingTangent = curve.getTangentAt(t).normalize();
          ring.applyQuaternion(
            new THREE.Quaternion().setFromUnitVectors(Z_AXIS, bindingTangent),
          );
          ring.translate(bindingPoint.x, bindingPoint.y, bindingPoint.z);
          bindings.push(ring);
          bindingCount += 1;
        }
      }
    }
  } else if (wireType === "hairpin_flat") {
    const width = clamp(slotPitch * rLayer0 * 0.34 * fillScale, 1.1, 3.2);
    const depth = clamp(slotSpanR * 0.22, 0.8, 2.2);
    for (let slot = 0; slot < motor.slots; slot += 1) {
      const slotAngle = slot * slotPitch + slotPitch / 2;
      const crownAngle = slotAngle + slotPitch * 1.5;
      const pairedAngle = slotAngle + slotPitch * 3;
      for (const side of [-1, 1] as const) {
        const innerCurve = hairpinLegCurve(
          rLayer0,
          slotAngle,
          rMidSlot - depth * 0.55,
          crownAngle,
          side,
          halfLength,
          span,
        );
        const outerCurve = hairpinLegCurve(
          rLayer1,
          pairedAngle,
          rMidSlot + depth * 0.55,
          crownAngle,
          side,
          halfLength,
          span,
        );
        conductors.push(
          sweepRectangular(innerCurve, width, depth, 0, 40),
          sweepRectangular(outerCurve, width, depth, 0, 40),
        );
        const crown = polar(rMidSlot, crownAngle, side * (halfLength + span));
        const bend = new THREE.BoxGeometry(width * 1.08, depth * 1.16, 1.3);
        bend.rotateZ(crownAngle);
        bend.translate(crown.x, crown.y, crown.z);
        welds.push(bend);
        const weld = new THREE.BoxGeometry(width * 0.42, depth * 0.7, 0.65);
        weld.rotateZ(crownAngle);
        weld.translate(crown.x, crown.y, crown.z + side * 0.85);
        welds.push(weld);
        weldCount += 2;
      }
    }
  } else {
    throw new RangeError(`Unsupported wire type: ${wireType}`);
  }

  const winding = mergeMeshGeometries(conductors, {
    wireType,
    slotCount: motor.slots,
    overhangSpanMm: span,
    coreTemperatureC: input.coreTemperatureC,
    hotspotTemperatureC: input.hotspotTemperatureC,
    colorMaxC: input.colorMaxC,
    thermalAvailable: input.thermalAvailable,
    thermalMapping: "local temperature by overhang u, shared fixed color scale",
    slotInnerR,
    slotOuterR,
    slotSpanR,
    rLayer0,
    rLayer1,
    rMidSlot,
    routing:
      wireType === "round_wire"
        ? "two-layer basket weave"
        : "inner-forward outer-reverse hairpin",
  });
  applyEndWindingColors(
    winding,
    motor.coreLengthMm,
    span,
    input.coreTemperatureC,
    input.hotspotTemperatureC,
    input.colorMaxC,
    input.thermalAvailable,
    input.driveEndHotspotC ?? input.hotspotTemperatureC,
    input.nonDriveEndHotspotC ?? input.hotspotTemperatureC,
  );
  const bindingGeometry = mergeMeshGeometries(bindings, {
    wireType,
    bindingCount,
  });
  const weldGeometry = mergeMeshGeometries(welds, { wireType, weldCount });
  return {
    geometry: winding,
    bindings: bindingGeometry,
    welds: weldGeometry,
    overhangSpanMm: span,
    vertexCount: winding.getAttribute("position").count,
  };
}

class CylindricalCurve extends THREE.Curve<THREE.Vector3> {
  constructor(
    private readonly radius: number,
    private readonly startAngle: number,
    private readonly angleSpan: number,
    private readonly startZ: number,
    private readonly endZ: number,
  ) {
    super();
  }

  getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const angle = this.startAngle + this.angleSpan * t;
    const z = THREE.MathUtils.lerp(this.startZ, this.endZ, t);
    return target.set(
      this.radius * Math.cos(angle),
      this.radius * Math.sin(angle),
      z,
    );
  }
}

class CylindricalUBendCurve extends THREE.Curve<THREE.Vector3> {
  constructor(
    private readonly radius: number,
    private readonly fromAngle: number,
    private readonly toAngle: number,
    private readonly baseZ: number,
    private readonly zSign: -1 | 1,
    private readonly axialBulge: number,
  ) {
    super();
  }

  getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const phi = Math.PI * t;
    const midAngle = (this.fromAngle + this.toAngle) / 2;
    const halfSpan = (this.toAngle - this.fromAngle) / 2;
    const angle = midAngle - halfSpan * Math.cos(phi);
    const z = this.baseZ + this.zSign * this.axialBulge * Math.sin(phi);
    return target.set(
      this.radius * Math.cos(angle),
      this.radius * Math.sin(angle),
      z,
    );
  }
}

function axialPath(
  radius: number,
  length: number,
  _width: number,
  angles: number[],
): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const dAngle = angles.length > 1 ? Math.abs(angles[1] - angles[0]) : 0;
  const arcSpan = radius * dAngle;
  const axialBulge = Math.min(length * 0.18, Math.max(2.5, arcSpan * 0.5));
  const straightHalf = Math.max(length * 0.2, length / 2 - axialBulge);
  for (let pass = 0; pass < angles.length; pass += 1) {
    const fromZ = pass % 2 === 0 ? -straightHalf : straightHalf;
    const toZ = -fromZ;
    path.add(
      new THREE.LineCurve3(
        polar(radius, angles[pass], fromZ),
        polar(radius, angles[pass], toZ),
      ),
    );
    if (pass < angles.length - 1) {
      path.add(
        new CylindricalUBendCurve(
          radius,
          angles[pass],
          angles[pass + 1],
          toZ,
          toZ > 0 ? 1 : -1,
          axialBulge,
        ),
      );
    }
  }
  return path;
}

function sectionIndex(t: number): number {
  return Math.min(
    THERMAL_SEGMENT_COUNT - 1,
    Math.floor(t * THERMAL_SEGMENT_COUNT),
  );
}

function waterwayHole(
  radius: number,
  angle: number,
  width: number,
  depth: number,
  segmentIndex: number,
): WaterwayHole {
  return {
    x: radius * Math.cos(angle),
    y: radius * Math.sin(angle),
    widthMm: width,
    depthMm: depth,
    angleRad: angle,
    segmentIndex,
  };
}

function waterwayPieces(
  curve: THREE.Curve<THREE.Vector3>,
): THREE.Curve<THREE.Vector3>[] {
  return curve instanceof THREE.CurvePath ? curve.curves : [curve];
}

function sampleWaterwayPath(
  curve: THREE.Curve<THREE.Vector3>,
  topology: Topology,
): THREE.Vector3[] {
  if (topology === "helix") {
    return Array.from({ length: 321 }, (_, index) =>
      curve.getPointAt(index / 320),
    );
  }
  const points: THREE.Vector3[] = [];
  waterwayPieces(curve).forEach((piece, pieceIndex) => {
    const steps = piece instanceof THREE.LineCurve3 ? 24 : 32;
    for (let index = 0; index <= steps; index += 1) {
      if (pieceIndex > 0 && index === 0) continue;
      points.push(piece.getPointAt(index / steps));
    }
  });
  return points;
}

interface WaterwayBucketArrays {
  positions: number[];
  normals: number[];
  uvs: number[];
}

function pushWaterwayTriangle(
  arrays: WaterwayBucketArrays,
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
): void {
  const normal = new THREE.Vector3()
    .crossVectors(b.clone().sub(a), c.clone().sub(a))
    .normalize();
  for (const point of [a, b, c]) {
    arrays.positions.push(point.x, point.y, point.z);
    arrays.normals.push(normal.x, normal.y, normal.z);
  }
  arrays.uvs.push(0, 0, 1, 0, 1, 1);
}

function appendWaterwayRingPair(
  arrays: WaterwayBucketArrays,
  from: THREE.Vector3[],
  to: THREE.Vector3[],
): void {
  pushWaterwayTriangle(arrays, from[0], from[1], to[1]);
  pushWaterwayTriangle(arrays, from[0], to[1], to[0]);
  pushWaterwayTriangle(arrays, from[1], from[2], to[2]);
  pushWaterwayTriangle(arrays, from[1], to[2], to[1]);
  pushWaterwayTriangle(arrays, from[2], from[3], to[3]);
  pushWaterwayTriangle(arrays, from[2], to[3], to[2]);
  pushWaterwayTriangle(arrays, from[3], from[0], to[0]);
  pushWaterwayTriangle(arrays, from[3], to[0], to[3]);
}

function appendWaterwayCap(
  arrays: WaterwayBucketArrays,
  ring: THREE.Vector3[],
  reverse: boolean,
): void {
  if (reverse) {
    pushWaterwayTriangle(arrays, ring[0], ring[2], ring[1]);
    pushWaterwayTriangle(arrays, ring[0], ring[3], ring[2]);
  } else {
    pushWaterwayTriangle(arrays, ring[0], ring[1], ring[2]);
    pushWaterwayTriangle(arrays, ring[0], ring[2], ring[3]);
  }
}

function buildWaterwayRings(
  points: THREE.Vector3[],
  width: number,
  depth: number,
): THREE.Vector3[][] {
  const corners = [
    [-width / 2, -depth / 2],
    [width / 2, -depth / 2],
    [width / 2, depth / 2],
    [-width / 2, depth / 2],
  ];
  return points.map((point, index) => {
    const depthAxis = new THREE.Vector3(point.x, point.y, 0).normalize();
    const tangent =
      index === 0
        ? points[1].clone().sub(points[0])
        : index === points.length - 1
          ? points[index].clone().sub(points[index - 1])
          : points[index + 1].clone().sub(points[index - 1]);
    tangent.addScaledVector(depthAxis, -tangent.dot(depthAxis));
    if (tangent.lengthSq() < 1e-12) {
      throw new Error(
        "The waterway sweep curve has a zero cylindrical tangent.",
      );
    }
    tangent.normalize();
    const widthAxis = new THREE.Vector3()
      .crossVectors(depthAxis, tangent)
      .normalize();
    return corners.map(([widthOffset, depthOffset]) =>
      point
        .clone()
        .addScaledVector(widthAxis, widthOffset)
        .addScaledVector(depthAxis, depthOffset),
    );
  });
}

function bucketWaterwayGeometry(
  paths: THREE.Curve<THREE.Vector3>[],
  width: number,
  depth: number,
  radius: number,
  topology: Topology,
  temperatures: number[],
  totalPasses: number,
): { segments: THREE.BufferGeometry[]; pathSamples: WaterwayPath[] } {
  const buckets: WaterwayBucketArrays[] = Array.from(
    { length: THERMAL_SEGMENT_COUNT },
    () => ({ positions: [], normals: [], uvs: [] }),
  );
  const samples = paths.map((curve, branch) => ({
    branch,
    points: sampleWaterwayPath(curve, topology),
  }));
  let sweepPrimitiveCount = 0;
  let sweepStepCount = 0;
  let minimumPrimitiveSteps = Number.POSITIVE_INFINITY;
  let maximumPrimitiveSteps = 0;

  paths.forEach((curve, branch) => {
    const points = samples[branch].points;
    const rings = buildWaterwayRings(points, width, depth);
    const cumulative = [0];
    for (let index = 1; index < points.length; index += 1) {
      cumulative.push(
        cumulative[index - 1] + points[index].distanceTo(points[index - 1]),
      );
    }
    const totalLength = cumulative.at(-1)!;
    const ranges: Array<Array<{ start: number; end: number }>> = Array.from(
      { length: THERMAL_SEGMENT_COUNT },
      () => [],
    );
    const pieces = waterwayPieces(curve);
    sweepPrimitiveCount += pieces.length;
    sweepStepCount += points.length - 1;
    for (const piece of pieces) {
      const steps =
        topology === "helix"
          ? 320
          : piece instanceof THREE.LineCurve3
            ? 24
            : 32;
      minimumPrimitiveSteps = Math.min(minimumPrimitiveSteps, steps);
      maximumPrimitiveSteps = Math.max(maximumPrimitiveSteps, steps);
    }

    for (let index = 0; index < rings.length - 1; index += 1) {
      const midpoint = (cumulative[index] + cumulative[index + 1]) / 2;
      const bucket = Math.min(
        THERMAL_SEGMENT_COUNT - 1,
        Math.floor((midpoint / totalLength) * THERMAL_SEGMENT_COUNT),
      );
      appendWaterwayRingPair(buckets[bucket], rings[index], rings[index + 1]);
      const bucketRanges = ranges[bucket];
      const current = bucketRanges.at(-1);
      if (current && current.end === index) current.end = index + 1;
      else bucketRanges.push({ start: index, end: index + 1 });
    }
    ranges.forEach((bucketRanges, bucket) => {
      bucketRanges.forEach((range) => {
        appendWaterwayCap(buckets[bucket], rings[range.start], true);
        appendWaterwayCap(buckets[bucket], rings[range.end], false);
      });
    });
  });

  const holeCount = topology === "helix" ? paths.length : totalPasses;
  const segments = buckets.map((arrays, segment) => {
    const temperature = temperatures[segment] ?? temperatures[0];
    const color = temperatureToThreeColor(temperature, 125);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(arrays.positions, 3),
    );
    geometry.setAttribute(
      "normal",
      new THREE.Float32BufferAttribute(arrays.normals, 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.Float32BufferAttribute(arrays.uvs, 2),
    );
    geometry.userData = {
      topology,
      segmentIndex: segment,
      branchCount: paths.length,
      holeCount,
      channelCenterRadiusMm: radius,
      widthMm: width,
      depthMm: depth,
      temperatureC: temperature,
      totalPasses,
      sweepPrimitiveCount,
      sweepStepCount,
      minimumPrimitiveSteps,
      maximumPrimitiveSteps,
    };
    const count = geometry.getAttribute("position").count;
    const colors = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      colors[index * 3] = color.r;
      colors[index * 3 + 1] = color.g;
      colors[index * 3 + 2] = color.b;
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.computeBoundingSphere();
    return geometry;
  });
  return { segments, pathSamples: samples };
}

export function buildWaterwaySweeps(
  input: WaterwayBuildInput,
): WaterwayBuildResult {
  const { geometry: motor, waterway } = input;
  finitePositive(motor.coreLengthMm, "coreLengthMm");
  finitePositive(waterway.turns, "turns");
  finitePositive(waterway.widthRatio, "widthRatio");
  if (waterway.parallelPaths !== 1 && waterway.parallelPaths !== 2) {
    throw new RangeError("parallelPaths must be 1 or 2.");
  }
  if (
    waterway.topology !== "helix" &&
    waterway.topology !== "axial_serpentine"
  ) {
    throw new RangeError(`Unsupported waterway topology: ${waterway.topology}`);
  }
  const temperatures = Array.from(
    { length: THERMAL_SEGMENT_COUNT },
    (_, index) => {
      const value = input.segmentTemperatures[index];
      if (!Number.isFinite(value))
        throw new TypeError(`segmentTemperatures[${index}] must be finite.`);
      return value;
    },
  );
  const length = motor.coreLengthMm;
  const pitch = length / waterway.turns;
  const width = waterway.widthRatio * pitch;
  const depth = waterwayChannelDepthMm(motor);
  const radius = waterwayCenterRadiusMm(motor, depth);
  const branchCount = waterway.parallelPaths;
  let paths: THREE.Curve<THREE.Vector3>[];
  let holes: WaterwayHole[];
  let totalPasses: number;

  if (waterway.topology === "helix") {
    paths = Array.from(
      { length: branchCount },
      (_, branch) =>
        new CylindricalCurve(
          radius,
          branch * Math.PI,
          waterway.turns * TAU,
          -length / 2,
          length / 2,
        ),
    );
    const middleAngle = waterway.turns * Math.PI;
    holes = paths.map((_, branch) =>
      waterwayHole(
        radius,
        middleAngle + branch * Math.PI,
        width,
        depth,
        sectionIndex(0.5),
      ),
    );
    totalPasses = waterway.turns;
  } else {
    const totalAvailablePasses = Math.max(
      1,
      Math.round((TAU * radius) / pitch),
    );
    const passesPerPath =
      branchCount === 2
        ? Math.max(2, Math.round(totalAvailablePasses / 2))
        : totalAvailablePasses;
    paths = Array.from({ length: branchCount }, (_, branch) => {
      const center = branch === 0 ? Math.PI : 0;
      const angles = Array.from(
        { length: passesPerPath },
        (_, pass) =>
          center +
          (pass - (passesPerPath - 1) / 2) * (TAU / totalAvailablePasses),
      );
      return axialPath(radius, length, width, angles);
    });
    holes = paths.flatMap((_, branch) => {
      const center = branch === 0 ? Math.PI : 0;
      return Array.from({ length: passesPerPath }, (_, pass) =>
        waterwayHole(
          radius,
          center +
            (pass - (passesPerPath - 1) / 2) * (TAU / totalAvailablePasses),
          width,
          depth,
          sectionIndex(0.5),
        ),
      );
    });
    totalPasses = passesPerPath * branchCount;
  }

  const built = bucketWaterwayGeometry(
    paths,
    width,
    depth,
    radius,
    waterway.topology,
    temperatures,
    totalPasses,
  );
  return {
    segments: built.segments,
    paths: built.pathSamples,
    sectionHoles: holes,
    branchCount,
    topology: waterway.topology,
  };
}

interface VMagnetLegSpec {
  centerX: number;
  centerY: number;
  angleRad: number;
  magnetLengthMm: number;
  magnetThicknessMm: number;
  pocketLengthMm: number;
  pocketThicknessMm: number;
}

function rectCorners2D(
  cx: number,
  cy: number,
  angleRad: number,
  lengthMm: number,
  thicknessMm: number,
): Array<[number, number]> {
  const ux = Math.cos(angleRad);
  const uy = Math.sin(angleRad);
  const nx = -uy;
  const ny = ux;
  const hl = lengthMm / 2;
  const ht = thicknessMm / 2;
  return [
    [cx - ux * hl - nx * ht, cy - uy * hl - ny * ht],
    [cx + ux * hl - nx * ht, cy + uy * hl - ny * ht],
    [cx + ux * hl + nx * ht, cy + uy * hl + ny * ht],
    [cx - ux * hl + nx * ht, cy - uy * hl + ny * ht],
  ];
}

function computeIpmVLegs(
  geometry: MotorGeometry,
  rotorRadiusMm: number,
  innerRadiusMm: number,
): VMagnetLegSpec[] {
  const radialSpan = rotorRadiusMm - innerRadiusMm;
  if (radialSpan < 6) return [];
  const polePitch = TAU / geometry.poles;
  const rInnerPivot = innerRadiusMm + radialSpan * 0.53;
  const rOuterTip = rotorRadiusMm - Math.max(1.0, radialSpan * 0.055);
  const magnetThicknessMm = clamp(radialSpan * 0.095, 1.5, 3.4);
  const specs: VMagnetLegSpec[] = [];

  for (let pole = 0; pole < geometry.poles; pole += 1) {
    const poleAngle = pole * polePitch;
    for (const sign of [-1, 1] as const) {
      const a0 = poleAngle + sign * polePitch * 0.055;
      const a1 = poleAngle + sign * polePitch * 0.34;
      const x0 = rInnerPivot * Math.cos(a0);
      const y0 = rInnerPivot * Math.sin(a0);
      const x1 = rOuterTip * Math.cos(a1);
      const y1 = rOuterTip * Math.sin(a1);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const fullLen = Math.hypot(dx, dy);
      if (fullLen < 3.2) continue;
      const pocketLengthMm = fullLen * 0.96;
      const magnetLengthMm = fullLen * 0.76;
      specs.push({
        centerX: (x0 + x1) / 2,
        centerY: (y0 + y1) / 2,
        angleRad: Math.atan2(dy, dx),
        magnetLengthMm,
        magnetThicknessMm,
        pocketLengthMm,
        pocketThicknessMm: magnetThicknessMm + 0.95,
      });
    }
  }
  return specs;
}

function cornersClearHalfSection(
  corners: ReadonlyArray<[number, number]>,
  innerRadius: number,
  outerRadius: number,
): boolean {
  return corners.every(([x, y]) => {
    const r = Math.hypot(x, y);
    if (r <= innerRadius + 0.5 || r >= outerRadius - 0.5) return false;
    const ang = Math.atan2(y, x);
    return (
      keptInHalfSection(ang) &&
      holeClearsHalfSectionCuts(x, y, 0.4, innerRadius, outerRadius)
    );
  });
}

export function buildIpmVMagnets(
  geometry: MotorGeometry,
  halfSection = false,
  axialLengthMm?: number,
): THREE.BufferGeometry[] {
  const d = deriveGeometry(geometry);
  const radius = d.rotorOuterRadiusMm - 0.14;
  const innerRadius = d.shaftRadiusMm + 0.25;
  const legs = computeIpmVLegs(geometry, radius, innerRadius);
  const depth = axialLengthMm ?? Math.max(1, geometry.coreLengthMm - 1);
  const meshes: THREE.BufferGeometry[] = [];

  for (const leg of legs) {
    const corners = rectCorners2D(
      leg.centerX,
      leg.centerY,
      leg.angleRad,
      leg.magnetLengthMm,
      leg.magnetThicknessMm,
    );
    if (halfSection && !cornersClearHalfSection(corners, innerRadius, radius)) {
      continue;
    }
    const shape = new THREE.Shape();
    corners.forEach(([x, y], idx) => {
      if (idx === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
    shape.closePath();
    meshes.push(extrudeCentered(shape, depth));
  }
  return meshes;
}

export function buildOilSprayRings(
  geometry: MotorGeometry,
  halfSection = false,
  sectionOnlyRear = false,
): THREE.BufferGeometry {
  const d = deriveGeometry(geometry);
  const ringRadius = d.statorInnerRadiusMm + geometry.slotDepthMm * 0.72;
  const tubeRadius = clamp(geometry.jacketThicknessMm * 0.16, 1.3, 2.4);
  const halfCore = geometry.coreLengthMm / 2;
  const sides: Array<-1 | 1> = sectionOnlyRear ? [-1] : [-1, 1];
  const parts: THREE.BufferGeometry[] = [];

  for (const side of sides) {
    const zRing = side * (halfCore + 15.5);
    const arcSpan = halfSection ? (Math.PI * 4) / 3 : TAU;
    const torus = new THREE.TorusGeometry(ringRadius, tubeRadius, 12, 56, arcSpan);
    if (halfSection) torus.rotateZ((Math.PI * 5) / 6);
    torus.translate(0, 0, zRing);
    parts.push(torus);

    const nozzleCount = 16;
    for (let i = 0; i < nozzleCount; i += 1) {
      const ang = (i * TAU) / nozzleCount + Math.PI / nozzleCount;
      if (halfSection && !keptInHalfSection(ang)) continue;
      const nozzle = new THREE.CylinderGeometry(0.65, 0.95, 4.2, 10);
      nozzle.rotateX(Math.PI / 2);
      nozzle.translate(
        ringRadius * Math.cos(ang),
        ringRadius * Math.sin(ang),
        zRing - side * 2.4,
      );
      parts.push(nozzle);
    }
  }
  return mergeMeshGeometries(parts, {
    part: "oilSprayManifold",
    ringCount: sides.length,
  });
}

export function buildRotorCore(
  geometry: MotorGeometry,
  halfSection = false,
  axialLengthMm?: number,
  rotorTopology: RotorTopology = "spm",
): THREE.BufferGeometry {
  const d = deriveGeometry(geometry);
  const isIpm = rotorTopology === "ipm_v";
  const radius = d.rotorOuterRadiusMm - (isIpm ? 0.14 : 0.3);
  const innerRadius = d.shaftRadiusMm + 0.25;
  const radialSpan = radius - innerRadius;
  const holeRadius = isIpm
    ? clamp(radialSpan * 0.105, 1.8, 5.2)
    : clamp(radius * 0.105, 2.5, 8);
  const holeOrbit = isIpm
    ? innerRadius + radialSpan * 0.27
    : (d.shaftRadiusMm + radius) / 2;
  const shape = new THREE.Shape();
  if (halfSection) {
    const startAngle = (Math.PI * 5) / 6;
    const endAngle = (Math.PI * 13) / 6;
    shape.moveTo(radius * Math.cos(startAngle), radius * Math.sin(startAngle));
    shape.absarc(0, 0, radius, startAngle, endAngle, false);
    shape.lineTo(
      innerRadius * Math.cos(endAngle),
      innerRadius * Math.sin(endAngle),
    );
    shape.absarc(0, 0, innerRadius, endAngle, startAngle, true);
    shape.closePath();
  } else {
    shape.absarc(0, 0, radius, 0, TAU, false);
    shape.holes.push(circlePath(0, 0, innerRadius));
  }
  let holeCount = 0;
  for (let index = 0; index < 8; index += 1) {
    const angle = (index * TAU) / 8 + Math.PI / 8;
    const x = holeOrbit * Math.cos(angle);
    const y = holeOrbit * Math.sin(angle);
    if (
      halfSection &&
      (!keptInHalfSection(angle) ||
        !holeClearsHalfSectionCuts(x, y, holeRadius, innerRadius, radius))
    ) {
      continue;
    }
    shape.holes.push(circlePath(x, y, holeRadius));
    holeCount += 1;
  }
  let vPocketCount = 0;
  if (isIpm) {
    const legs = computeIpmVLegs(geometry, radius, innerRadius);
    for (const leg of legs) {
      const corners = rectCorners2D(
        leg.centerX,
        leg.centerY,
        leg.angleRad,
        leg.pocketLengthMm,
        leg.pocketThicknessMm,
      );
      if (halfSection && !cornersClearHalfSection(corners, innerRadius, radius)) {
        continue;
      }
      // Clockwise winding for THREE.Shape hole path
      const hole = new THREE.Path();
      for (let idx = corners.length - 1; idx >= 0; idx -= 1) {
        const [x, y] = corners[idx];
        if (idx === corners.length - 1) hole.moveTo(x, y);
        else hole.lineTo(x, y);
      }
      hole.closePath();
      shape.holes.push(hole);
      vPocketCount += 1;
    }
  }
  const extrudeDepth =
    axialLengthMm ?? Math.max(1, geometry.coreLengthMm - 0.8);
  const rotor = extrudeCentered(
    shape,
    extrudeDepth,
    halfSection || axialLengthMm !== undefined ? 0 : 0.22,
  );
  rotor.userData = {
    part: "rotorCore",
    rotorTopology,
    holeCount,
    vPocketCount,
    shaftHoleCount: 1,
    holeRadiusMm: holeRadius,
    holeOrbitRadiusMm: holeOrbit,
    angleOffsetRad: Math.PI / 8,
    halfSection,
    axialLengthMm: extrudeDepth,
  };
  rotor.computeBoundingSphere();
  return rotor;
}

export function buildShaftDetails(geometry: MotorGeometry): {
  shoulders: THREE.BufferGeometry;
  key: THREE.BufferGeometry;
} {
  const d = deriveGeometry(geometry);
  const halfLength = geometry.coreLengthMm / 2;
  const shoulders: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const shoulder = cylinderZ(d.shaftRadiusMm + 3, 7, 64);
    shoulder.translate(0, 0, side * (halfLength + 8));
    shoulders.push(shoulder);
  }
  const keyLength = Math.min(30, geometry.coreLengthMm * 0.3);
  const keyWidth = d.shaftRadiusMm * 0.58;
  const keyHeight = Math.max(1.8, d.shaftRadiusMm * 0.24);
  const key = new THREE.BoxGeometry(keyWidth, keyHeight, keyLength);
  key.translate(
    0,
    d.shaftRadiusMm + keyHeight / 2,
    halfLength - keyLength / 2 - 3,
  );
  key.userData = {
    part: "outputShaftKey",
    widthMm: keyWidth,
    heightMm: keyHeight,
    lengthMm: keyLength,
  };
  return {
    shoulders: mergeMeshGeometries(shoulders, {
      part: "bearingShoulders",
      shoulderCount: 2,
    }),
    key,
  };
}

function endCover(geometry: MotorGeometry, side: -1 | 1): THREE.BufferGeometry {
  const d = deriveGeometry(geometry);
  const outer = d.housingOuterRadiusMm - 1.5;
  const hubRadius = d.shaftRadiusMm * 1.95;
  const plate = extrudeCentered(
    ringShape(outer, d.rotorOuterRadiusMm + 4),
    3.5,
    0.35,
  );
  const boss = extrudeCentered(
    ringShape(hubRadius, d.shaftRadiusMm + 0.3),
    11,
    0.3,
  );
  boss.translate(0, 0, side * 6.5);
  const parts: THREE.BufferGeometry[] = [plate, boss];
  for (let rib = 0; rib < 8; rib += 1) {
    const angle = (rib * TAU) / 8;
    const inner = hubRadius - 0.5;
    const length = outer - inner - 1;
    const mesh = new THREE.BoxGeometry(length, 3.2, 5);
    mesh.rotateZ(angle);
    mesh.translate(
      (inner + length / 2) * Math.cos(angle),
      (inner + length / 2) * Math.sin(angle),
      side * 2.6,
    );
    parts.push(mesh);
  }
  for (let bolt = 0; bolt < 6; bolt += 1) {
    const angle = (bolt * TAU) / 6 + Math.PI / 6;
    const ear = extrudeCentered(ringShape(5, 2.25), 5.5, 0.25);
    ear.translate(
      (outer + 0.8) * Math.cos(angle),
      (outer + 0.8) * Math.sin(angle),
      0,
    );
    parts.push(ear);
  }
  return mergeMeshGeometries(parts, {
    part: side === 1 ? "frontEndCover" : "backEndCover",
    material: "cast aluminum",
    ribCount: 8,
    boltCount: 6,
    bearingSeatCount: 1,
    side,
  });
}

export function buildEndCovers(geometry: MotorGeometry): {
  front: THREE.BufferGeometry;
  back: THREE.BufferGeometry;
} {
  return { front: endCover(geometry, 1), back: endCover(geometry, -1) };
}

export function buildThermalPathPoints(
  geometry: MotorGeometry,
  angle = Math.PI * 0.28,
  zOffsetMm = 8,
): THREE.Vector3[] {
  const d = deriveGeometry(geometry);
  const radii = [
    (d.statorInnerRadiusMm + d.toothRootRadiusMm) / 2,
    (d.statorInnerRadiusMm + d.yokeInnerRadiusMm) / 2,
    (d.yokeInnerRadiusMm + d.statorOuterRadiusMm) / 2,
    d.statorOuterRadiusMm + 0.5,
    d.channelCenterRadiusMm,
  ];
  const z = geometry.coreLengthMm / 2 + zOffsetMm;
  return radii.map(
    (radius) =>
      new THREE.Vector3(radius * Math.cos(angle), radius * Math.sin(angle), z),
  );
}

export function buildReferenceChassis(radiusMm: number): THREE.BufferGeometry {
  finitePositive(radiusMm, "radiusMm");
  const positions: number[] = [];
  const circleSegments = 128;
  const addSegment = (a: THREE.Vector3, b: THREE.Vector3): void => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };
  for (let ring = 1; ring <= 4; ring += 1) {
    const radius = (radiusMm * ring) / 4;
    for (let step = 0; step < circleSegments; step += 1) {
      const a = (step * TAU) / circleSegments;
      const b = ((step + 1) * TAU) / circleSegments;
      addSegment(polar(radius, a, 0), polar(radius, b, 0));
    }
  }
  for (let axis = 0; axis < 4; axis += 1) {
    const angle = (axis * Math.PI) / 2;
    addSegment(polar(0, angle, 0), polar(radiusMm * 1.08, angle, 0));
    for (let tick = 1; tick <= 4; tick += 1) {
      const center = polar((radiusMm * tick) / 4, angle, 0);
      const halfTick = radiusMm * 0.012;
      addSegment(
        center
          .clone()
          .add(
            new THREE.Vector3(
              -Math.sin(angle) * halfTick,
              Math.cos(angle) * halfTick,
              0,
            ),
          ),
        center
          .clone()
          .add(
            new THREE.Vector3(
              Math.sin(angle) * halfTick,
              -Math.cos(angle) * halfTick,
              0,
            ),
          ),
      );
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.userData = { radiusMm, circleCount: 4, tickCount: 16, unit: "mm" };
  geometry.computeBoundingSphere();
  return geometry;
}
