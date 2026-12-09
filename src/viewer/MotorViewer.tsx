import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  CSS2DObject,
  CSS2DRenderer,
} from "three/addons/renderers/CSS2DRenderer.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { ThermalSnapshot } from "../thermal/solver";
import {
  colorScaleGradientCss,
  temperatureToThreeColor,
} from "../thermal/colorScale";
import type { MaterialSelection } from "../thermal/materials";
import type {
  CoolingArchitecture,
  RotorTopology,
} from "../thermal/engineeringModel";
import type { WaterwayConfig } from "../thermal/hydraulics";
import { pickHit } from "./picking";
import {
  isPartVisibleInIsolate,
  isolateSelection,
  type IsolateMode,
} from "./isolate";
import {
  buildEndCovers,
  buildEndWindings,
  buildIpmVMagnets,
  buildOilSprayRings,
  buildReferenceChassis,
  buildRotorCore,
  buildShaftDetails,
  buildThermalPathPoints,
  buildWaterwaySweeps,
  applyRadialThermalColors,
  slotRadialBounds,
  waterwayCenterRadiusMm,
  type WaterwayHole,
} from "./motorDetails";
import {
  deriveGeometry,
  PART_LABELS,
  PREVIEW_COLORS,
  type DerivedGeometry,
  type MotorGeometry,
  type MotorPartId,
} from "./geometry";

interface MotorViewerProps {
  geometry: MotorGeometry;
  materials: MaterialSelection;
  waterway: WaterwayConfig;
  flowLMin: number;
  result?: ThermalSnapshot;
  thermalAvailable: boolean;
  statusLabel?: string;
  modelLabel?: "baseline" | "engineering";
  colorMaxC?: 125 | 180;
  insulationLimitC: number;
  magnetLimitC: number;
  selectedPart: MotorPartId;
  resetToken: number;
  viewRequest?: { mode: ViewMode; token: number };
  pathRevealToken: number;
  bottleneckHighlightToken?: number;
  rotorTopology?: RotorTopology;
  coolingArchitecture?: CoolingArchitecture;
  lang?: "zh" | "en";
  onSelectPart: (part: MotorPartId) => void;
}

type ViewMode = "assembled" | "section" | "half";
type CameraMode = "iso" | "front";
type RenderMode = "thermal" | "metal";

interface SceneHandle {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  labelRenderer: CSS2DRenderer;
  controls: OrbitControls;
  modelRoot: THREE.Group;
  requestRender: () => void;
}

interface FlowMarker {
  mesh: THREE.Mesh;
  path: THREE.Vector3[];
  offset: number;
}

interface HeatPulseMarker {
  mesh: THREE.Mesh;
  path: THREE.Vector3[];
  offset: number;
}

interface HoverProbe {
  x: number;
  y: number;
  part: MotorPartId;
  temperatureC?: number;
  lossW?: number;
  marginK?: number;
  hotspot?: boolean;
}

const METAL_COLORS: Record<MotorPartId, number> = {
  winding: 0xb87333,
  statorTeeth: 0x88949b,
  statorYoke: 0x73828b,
  rotorIron: 0x697983,
  magnet: 0x465564,
  housing: 0xb3bdc3,
  jacketWall: 0x9eabb3,
  coolant: 0x55c9c2,
  shaft: 0x707d86,
};
const HALF_CLIP_PLANES = [
  new THREE.Plane(new THREE.Vector3(0.5, -Math.sqrt(3) / 2, 0), 0),
  new THREE.Plane(new THREE.Vector3(-0.5, -Math.sqrt(3) / 2, 0), 0),
];
const SECTION_CLIP_PLANE = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.05);

function ringShape(outerRadius: number, innerRadius: number): THREE.Shape {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerRadius, 0, Math.PI * 2, false);
  if (innerRadius > 0) {
    const inner = new THREE.Path();
    inner.absarc(0, 0, innerRadius, 0, Math.PI * 2, true);
    shape.holes.push(inner);
  }
  return shape;
}

function addSectionHole(shape: THREE.Shape, hole: WaterwayHole): void {
  const radial = new THREE.Vector2(
    Math.cos(hole.angleRad),
    Math.sin(hole.angleRad),
  );
  const tangent = new THREE.Vector2(-radial.y, radial.x);
  const points = [
    [-hole.depthMm / 2, -hole.widthMm / 2],
    [hole.depthMm / 2, -hole.widthMm / 2],
    [hole.depthMm / 2, hole.widthMm / 2],
    [-hole.depthMm / 2, hole.widthMm / 2],
  ];
  const path = new THREE.Path();
  points.forEach(([r, t], index) => {
    const x = hole.x + radial.x * r + tangent.x * t;
    const y = hole.y + radial.y * r + tangent.y * t;
    if (index === 0) path.moveTo(x, y);
    else path.lineTo(x, y);
  });
  path.closePath();
  shape.holes.push(path);
}

function extrudeCentered(
  shape: THREE.Shape,
  depth: number,
  bevel = 0,
): THREE.ExtrudeGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelSegments: 1,
    steps: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 48,
  });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}

function annularSector(
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
  depth: number,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(
    innerRadius * Math.cos(startAngle),
    innerRadius * Math.sin(startAngle),
  );
  shape.lineTo(
    outerRadius * Math.cos(startAngle),
    outerRadius * Math.sin(startAngle),
  );
  shape.absarc(0, 0, outerRadius, startAngle, endAngle, false);
  shape.lineTo(
    innerRadius * Math.cos(endAngle),
    innerRadius * Math.sin(endAngle),
  );
  shape.absarc(0, 0, innerRadius, endAngle, startAngle, true);
  shape.closePath();
  return extrudeCentered(shape, depth);
}

function toothGeometry(
  d: DerivedGeometry,
  angle: number,
  depth: number,
): THREE.BufferGeometry {
  const halfRoot = d.slotHalfAngleRad * 0.78;
  const halfTop = d.slotHalfAngleRad * 0.58;
  const layers: THREE.BufferGeometry[] = [];
  for (let layer = 0; layer < 4; layer += 1) {
    const innerRadius = THREE.MathUtils.lerp(
      d.statorInnerRadiusMm,
      d.yokeInnerRadiusMm,
      layer / 4,
    );
    const outerRadius = THREE.MathUtils.lerp(
      d.statorInnerRadiusMm,
      d.yokeInnerRadiusMm,
      (layer + 1) / 4,
    );
    const innerHalfAngle = THREE.MathUtils.lerp(halfRoot, halfTop, layer / 4);
    const outerHalfAngle = THREE.MathUtils.lerp(
      halfRoot,
      halfTop,
      (layer + 1) / 4,
    );
    const shape = new THREE.Shape();
    shape.moveTo(
      innerRadius * Math.cos(angle - innerHalfAngle),
      innerRadius * Math.sin(angle - innerHalfAngle),
    );
    shape.lineTo(
      outerRadius * Math.cos(angle - outerHalfAngle),
      outerRadius * Math.sin(angle - outerHalfAngle),
    );
    shape.lineTo(
      outerRadius * Math.cos(angle + outerHalfAngle),
      outerRadius * Math.sin(angle + outerHalfAngle),
    );
    shape.lineTo(
      innerRadius * Math.cos(angle + innerHalfAngle),
      innerRadius * Math.sin(angle + innerHalfAngle),
    );
    shape.closePath();
    layers.push(extrudeCentered(shape, depth));
  }
  const merged = mergeGeometries(layers, false);
  layers.forEach((layer) => layer.dispose());
  if (!merged) throw new Error("Unable to merge radial stator-tooth layers.");
  return merged;
}

function slotLinerGeometry(
  d: DerivedGeometry,
  angle: number,
  depth: number,
  slotInnerR: number,
  slotOuterR: number,
): THREE.BufferGeometry {
  const outerInnerRadius = d.statorInnerRadiusMm + 1.35;
  const outerOuterRadius = Math.max(
    d.statorInnerRadiusMm + 3.8,
    d.yokeInnerRadiusMm - 0.1,
  );
  const outerHalfAngle = d.slotHalfAngleRad * 0.9;
  const shape = new THREE.Shape();
  shape.moveTo(
    outerOuterRadius * Math.cos(angle - outerHalfAngle),
    outerOuterRadius * Math.sin(angle - outerHalfAngle),
  );
  shape.absarc(
    0,
    0,
    outerOuterRadius,
    angle - outerHalfAngle,
    angle + outerHalfAngle,
    false,
  );
  shape.lineTo(
    outerInnerRadius * Math.cos(angle + outerHalfAngle),
    outerInnerRadius * Math.sin(angle + outerHalfAngle),
  );
  shape.absarc(
    0,
    0,
    outerInnerRadius,
    angle + outerHalfAngle,
    angle - outerHalfAngle,
    true,
  );
  shape.closePath();

  const copperInnerRadius = slotInnerR;
  const copperOuterRadius = slotOuterR;
  const copperHalfAngle = d.slotHalfAngleRad * 0.78;
  const copperStart = angle - copperHalfAngle;
  const copperEnd = angle + copperHalfAngle;
  const hole = new THREE.Path();
  hole.moveTo(
    copperOuterRadius * Math.cos(copperEnd),
    copperOuterRadius * Math.sin(copperEnd),
  );
  hole.absarc(0, 0, copperOuterRadius, copperEnd, copperStart, true);
  hole.lineTo(
    copperInnerRadius * Math.cos(copperStart),
    copperInnerRadius * Math.sin(copperStart),
  );
  hole.absarc(0, 0, copperInnerRadius, copperStart, copperEnd, false);
  hole.closePath();
  shape.holes.push(hole);
  return extrudeCentered(shape, Math.max(1, depth - 0.8));
}

function cylinderAlongZ(
  radius: number,
  depth: number,
  segments = 80,
): THREE.CylinderGeometry {
  const geometry = new THREE.CylinderGeometry(radius, radius, depth, segments);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

function labelObject(text: string, className = ""): CSS2DObject {
  const element = document.createElement("div");
  element.className = `viewer-label ${className}`;
  element.textContent = text;
  return new CSS2DObject(element);
}

function cameraFitScale(aspect: number): number {
  return 1 / Math.min(1, Math.max(0.35, aspect) * 0.85);
}

function normalizeAngle(angle: number): number {
  return ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
}

function keptInHalfSection(angle: number): boolean {
  const normalized = normalizeAngle(angle);
  return normalized < Math.PI / 6 || normalized > (Math.PI * 5) / 6;
}

function clockLabel(angle: number): string {
  const normalized = normalizeAngle(angle);
  const hours = (Math.round(normalized / (Math.PI / 6)) + 3) % 12;
  return `${hours === 0 ? 12 : hours} 点钟方向`;
}

function intersectPathWithRay(
  path: THREE.Vector3[],
  angle: number,
): THREE.Vector3 | null {
  const direction = new THREE.Vector2(Math.cos(angle), Math.sin(angle));
  for (let index = 1; index < path.length; index += 1) {
    const a = path[index - 1];
    const b = path[index];
    const segment = new THREE.Vector2(b.x - a.x, b.y - a.y);
    const denominator = direction.x * segment.y - direction.y * segment.x;
    if (Math.abs(denominator) < 1e-8) continue;
    const offset = new THREE.Vector2(a.x, a.y);
    const rayDistance =
      (offset.x * segment.y - offset.y * segment.x) / denominator;
    const segmentDistance =
      (offset.x * direction.y - offset.y * direction.x) / denominator;
    if (rayDistance >= 0 && segmentDistance >= 0 && segmentDistance <= 1) {
      return new THREE.Vector3(
        direction.x * rayDistance,
        direction.y * rayDistance,
        a.z + (b.z - a.z) * segmentDistance,
      );
    }
  }
  return null;
}

function samplePath(
  path: THREE.Vector3[],
  t: number,
): { position: THREE.Vector3; tangent: THREE.Vector3 } {
  if (path.length < 2)
    return {
      position: new THREE.Vector3(),
      tangent: new THREE.Vector3(0, 0, 1),
    };
  const lengths: number[] = [0];
  for (let index = 1; index < path.length; index += 1)
    lengths.push(lengths[index - 1] + path[index].distanceTo(path[index - 1]));
  const total = lengths[lengths.length - 1];
  const distance = Math.max(0, Math.min(1, t)) * total;
  let segment = 1;
  while (segment < lengths.length - 1 && lengths[segment] < distance)
    segment += 1;
  const span = lengths[segment] - lengths[segment - 1];
  const fraction = span > 0 ? (distance - lengths[segment - 1]) / span : 0;
  return {
    position: path[segment - 1].clone().lerp(path[segment], fraction),
    tangent: path[segment]
      .clone()
      .sub(path[segment - 1])
      .normalize(),
  };
}

function disposeGroup(group: THREE.Group): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  group.traverse((object) => {
    if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
      geometries.add(object.geometry);
      const list = Array.isArray(object.material)
        ? object.material
        : [object.material];
      list.forEach((material) => materials.add(material));
    }
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
}

export default function MotorViewer({
  geometry,
  materials,
  waterway,
  flowLMin,
  result,
  thermalAvailable,
  statusLabel,
  modelLabel = "baseline",
  colorMaxC = 125,
  insulationLimitC,
  magnetLimitC,
  selectedPart,
  resetToken,
  viewRequest,
  pathRevealToken,
  bottleneckHighlightToken = 0,
  rotorTopology = "spm",
  coolingArchitecture = "water_jacket",
  lang = "zh",
  onSelectPart,
}: MotorViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SceneHandle | null>(null);
  const selectableRef = useRef<THREE.Mesh[]>([]);
  const flowMarkersRef = useRef<FlowMarker[]>([]);
  const heatPulsesRef = useRef<HeatPulseMarker[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    new URLSearchParams(window.location.search).get("view") === "half"
      ? "half"
      : new URLSearchParams(window.location.search).get("view") === "section"
        ? "section"
        : "assembled",
  );
  const [cameraMode, setCameraMode] = useState<CameraMode>(() =>
    new URLSearchParams(window.location.search).get("view") === "section"
      ? "front"
      : "iso",
  );
  const [cameraRevision, setCameraRevision] = useState(0);
  const [exploded, setExploded] = useState(false);
  const [isolateMode, setIsolateMode] = useState<IsolateMode>("all");
  const [showPath, setShowPath] = useState(false);
  const [renderMode, setRenderMode] = useState<RenderMode>("thermal");
  const [flowPaused, setFlowPaused] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [webglError, setWebglError] = useState<string>();
  const [hoverProbe, setHoverProbe] = useState<HoverProbe>();
  const [showBottleneckHint, setShowBottleneckHint] = useState(false);
  const bottleneckHighlightUntilRef = useRef(0);
  const isCalculating = Boolean(statusLabel?.includes("正在计算"));

  useEffect(() => {
    if (resetToken === 0) return;
    setViewMode("assembled");
    setCameraMode("iso");
    setExploded(false);
    setIsolateMode("all");
    setShowPath(false);
    setRenderMode("thermal");
    setCameraRevision((value) => value + 1);
  }, [resetToken]);

  useEffect(() => {
    if (!viewRequest || viewRequest.token === 0) return;
    setViewMode(viewRequest.mode);
    setCameraMode(viewRequest.mode === "section" ? "front" : "iso");
    setExploded(false);
    setIsolateMode("all");
    setShowPath(false);
    setCameraRevision((value) => value + 1);
  }, [viewRequest]);

  useEffect(() => {
    if (pathRevealToken > 0) setShowPath(true);
  }, [pathRevealToken]);

  useEffect(() => {
    if (bottleneckHighlightToken <= 0) return;
    bottleneckHighlightUntilRef.current = performance.now() + 2500;
    setShowBottleneckHint(true);
    sceneRef.current?.requestRender();
    const timer = window.setTimeout(() => setShowBottleneckHint(false), 2500);
    return () => window.clearTimeout(timer);
  }, [bottleneckHighlightToken]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglError(
        "当前浏览器无法创建 WebGL 三维场景。参数与温度读数仍可使用。",
      );
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.localClippingEnabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.domElement.setAttribute(
      "aria-label",
      "可旋转、缩放和平移的 PMSM 水套冷却三维模型",
    );
    renderer.domElement.setAttribute("role", "img");
    host.prepend(renderer.domElement);
    const labelRenderer = new CSS2DRenderer();
    labelRenderer.domElement.className = "viewer-label-layer";
    host.appendChild(labelRenderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 2000);
    camera.position.set(245, 165, 260);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 150;
    controls.maxDistance = 700;
    controls.maxPolarAngle = Math.PI * 0.92;
    scene.add(new THREE.HemisphereLight(0xe7f4ff, 0x172432, 2.2));
    const keyLight = new THREE.DirectionalLight(0xffffff, 3.3);
    keyLight.position.set(140, 220, 180);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x57d6cf, 1.7);
    rimLight.position.set(-180, 70, -130);
    scene.add(rimLight);
    const modelRoot = new THREE.Group();
    scene.add(modelRoot);
    let needsRender = true;
    let appliedFitScale = 1;
    const requestRender = () => {
      needsRender = true;
    };
    controls.addEventListener("change", requestRender);
    sceneRef.current = {
      scene,
      camera,
      renderer,
      labelRenderer,
      controls,
      modelRoot,
      requestRender,
    };

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (width < 2 || height < 2) {
        requestRender();
        return;
      }
      const aspect = width / height;
      const nextFitScale = cameraFitScale(aspect);
      if (Math.abs(nextFitScale - appliedFitScale) > 1e-6) {
        const offset = camera.position
          .clone()
          .sub(controls.target)
          .multiplyScalar(nextFitScale / appliedFitScale);
        camera.position.copy(controls.target).add(offset);
        appliedFitScale = nextFitScale;
      }
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      renderer.setSize(Math.max(320, width), Math.max(240, height), false);
      labelRenderer.setSize(width, height);
      requestRender();
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerStart = { x: 0, y: 0 };
    let pointerDragging = false;
    const updatePointer = (event: PointerEvent) => {
      const bounds = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      return bounds;
    };
    const onPointerDown = (event: PointerEvent) => {
      pointerDragging = true;
      pointerStart = { x: event.clientX, y: event.clientY };
    };
    const onPointerUp = (event: PointerEvent) => {
      pointerDragging = false;
      if (
        Math.hypot(
          event.clientX - pointerStart.x,
          event.clientY - pointerStart.y,
        ) > 5
      )
        return;
      updatePointer(event);
      const hits = raycaster.intersectObjects(selectableRef.current, false);
      const live = livePropsRef.current;
      const hit = pickHit(hits, live.viewMode, live.exploded);
      if (hit?.object.userData.partId)
        livePropsRef.current.onSelectPart(
          hit.object.userData.partId as MotorPartId,
        );
    };
    const onPointerMove = (event: PointerEvent) => {
      if (pointerDragging) {
        if (
          Math.hypot(
            event.clientX - pointerStart.x,
            event.clientY - pointerStart.y,
          ) > 5
        ) {
          setHoverProbe(undefined);
        }
        return;
      }
      const bounds = updatePointer(event);
      const hits = raycaster.intersectObjects(selectableRef.current, false);
      const live = livePropsRef.current;
      const hit = pickHit(hits, live.viewMode, live.exploded);
      if (!hit) {
        setHoverProbe(undefined);
        return;
      }
      const part = hit.object.userData.partId as MotorPartId;
      const localTemperature = hit.object.userData.localTemperatureC as
        number | undefined;
      let temperatureC = localTemperature;
      if (temperatureC === undefined && live.result) {
        temperatureC =
          part === "coolant"
            ? (live.result.inletC + live.result.outletC) / 2
            : part === "shaft"
              ? undefined
              : live.result.nodeTemperatures[part];
      }
      const lossW =
        live.result && part !== "coolant" && part !== "shaft"
          ? live.result.heatSources[part]
          : undefined;
      const marginK =
        temperatureC === undefined
          ? undefined
          : part === "winding"
            ? live.insulationLimitC - temperatureC
            : part === "magnet" || part === "rotorIron"
              ? live.magnetLimitC - temperatureC
              : undefined;
      setHoverProbe({
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
        part,
        temperatureC,
        lossW,
        marginK,
        hotspot: Boolean(hit.object.userData.hotspot),
      });
    };
    const onPointerLeave = () => setHoverProbe(undefined);
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);

    let animationFrame = 0;
    let flowTime = 0;
    let previousTime = performance.now();
    let previousRender = 0;
    let bottleneckWasActive = false;
    const animate = (now: number) => {
      animationFrame = requestAnimationFrame(animate);
      if (now - previousRender < 1000 / 30) return;
      previousRender = now;
      if (document.hidden || host.offsetParent === null) return;
      const delta = Math.min(0.08, (now - previousTime) / 1000);
      previousTime = now;
      const live = livePropsRef.current;
      if (!live.flowPaused) flowTime += delta;
      const particleSpeed = 0.012 + live.flowLMin * 0.006;
      for (const marker of flowMarkersRef.current) {
        const sample = samplePath(
          marker.path,
          (flowTime * particleSpeed + marker.offset) % 1,
        );
        marker.mesh.position.copy(sample.position);
        marker.mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          sample.tangent,
        );
      }
      for (const pulse of heatPulsesRef.current) {
        const sample = samplePath(
          pulse.path,
          (flowTime * 0.24 + pulse.offset) % 1,
        );
        pulse.mesh.position.copy(sample.position);
      }
      controls.update();
      const bottleneckActive = now < bottleneckHighlightUntilRef.current;
      if (bottleneckActive || bottleneckWasActive) {
        modelRoot.traverse((object) => {
          if (
            !object.userData.bottleneckTarget ||
            !(object instanceof THREE.Mesh)
          )
            return;
          const list = Array.isArray(object.material)
            ? object.material
            : [object.material];
          for (const material of list) {
            if (!(material instanceof THREE.MeshStandardMaterial)) continue;
            if (material.userData.bottleneckBaseEmissive === undefined) {
              material.userData.bottleneckBaseEmissive =
                material.emissive.clone();
              material.userData.bottleneckBaseIntensity =
                material.emissiveIntensity;
            }
            if (bottleneckActive) {
              material.emissive.set(0xf0a326);
              material.emissiveIntensity = live.flowPaused
                ? 1.1
                : 0.75 + (Math.sin(now / 130) + 1) * 0.55;
            } else {
              material.emissive.copy(material.userData.bottleneckBaseEmissive);
              material.emissiveIntensity =
                material.userData.bottleneckBaseIntensity;
            }
          }
        });
        needsRender = true;
      }
      bottleneckWasActive = bottleneckActive;
      if (live.flowPaused && !needsRender) return;
      renderer.render(scene, camera);
      labelRenderer.render(scene, camera);
      needsRender = false;
    };
    animationFrame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      controls.removeEventListener("change", requestRender);
      controls.dispose();
      disposeGroup(modelRoot);
      renderer.dispose();
      renderer.domElement.remove();
      labelRenderer.domElement.remove();
      sceneRef.current = null;
    };
  }, []);

  const livePropsRef = useRef({
    geometry,
    viewMode,
    exploded,
    flowLMin,
    flowPaused,
    result,
    insulationLimitC,
    magnetLimitC,
    onSelectPart,
  });
  livePropsRef.current = {
    geometry,
    viewMode,
    exploded,
    flowLMin,
    flowPaused,
    result,
    insulationLimitC,
    magnetLimitC,
    onSelectPart,
  };

  useEffect(() => {
    const handle = sceneRef.current;
    if (!handle) return;
    setHoverProbe(undefined);
    const { modelRoot, labelRenderer } = handle;
    disposeGroup(modelRoot);
    modelRoot.clear();
    labelRenderer.domElement.replaceChildren();
    selectableRef.current = [];
    flowMarkersRef.current = [];
    heatPulsesRef.current = [];
    const d = deriveGeometry(geometry);
    const isSection = viewMode === "section";
    const isHalf = viewMode === "half";
    const isAssembled = viewMode === "assembled";
    const xrayWaterway = isAssembled && selectedPart === "coolant";
    const radialThermalColors =
      renderMode === "thermal" && thermalAvailable && Boolean(result);
    const halfCore = geometry.coreLengthMm / 2;
    const depth = isSection ? halfCore : geometry.coreLengthMm;
    const alignSectionGeometry = <T extends THREE.BufferGeometry>(
      meshGeometry: T,
      offsetZ = 0,
    ): T => {
      if (isSection) meshGeometry.translate(0, 0, -halfCore / 2 + offsetZ);
      return meshGeometry;
    };
    const partGroups = new Map<MotorPartId, THREE.Group>();
    const selectableMeshes: THREE.Mesh[] = [];
    const flowMarkers: FlowMarker[] = [];
    const heatPulses: HeatPulseMarker[] = [];
    const coverGroups: THREE.Group[] = [];
    const partGroup = (part: MotorPartId) => {
      let group = partGroups.get(part);
      if (!group) {
        group = new THREE.Group();
        group.name = part;
        partGroups.set(part, group);
        modelRoot.add(group);
      }
      return group;
    };
    const colorFor = (part: MotorPartId) => {
      if (renderMode === "metal") return new THREE.Color(METAL_COLORS[part]);
      if (!thermalAvailable || !result)
        return new THREE.Color(PREVIEW_COLORS[part]);
      if (part === "coolant")
        return temperatureToThreeColor(
          (result.inletC + result.outletC) / 2,
          colorMaxC,
        );
      if (part === "shaft") return new THREE.Color(0x536674);
      return temperatureToThreeColor(result.nodeTemperatures[part], colorMaxC);
    };
    const materialFor = (
      part: MotorPartId,
      options: {
        opacity?: number;
        depthWrite?: boolean;
        wireframe?: boolean;
        vertexColors?: boolean;
        renderOrder?: number;
        metalness?: number;
        roughness?: number;
        clipHalf?: boolean;
      } = {},
    ) =>
      new THREE.MeshStandardMaterial({
        color: options.vertexColors
          ? new THREE.Color(0xffffff)
          : colorFor(part),
        vertexColors: options.vertexColors ?? false,
        metalness:
          renderMode === "metal"
            ? (options.metalness ?? 0.82)
            : (options.metalness ?? 0.35),
        roughness:
          renderMode === "metal"
            ? (options.roughness ?? 0.28)
            : (options.roughness ?? 0.46),
        transparent: (options.opacity ?? 1) < 1,
        opacity: options.opacity ?? 1,
        depthWrite: options.depthWrite ?? (options.opacity ?? 1) >= 0.7,
        wireframe: options.wireframe ?? false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        userData: { renderOrder: options.renderOrder ?? 0 },
        emissive: selectedPart === part ? 0x174d59 : 0x000000,
        emissiveIntensity: selectedPart === part ? 0.65 : 0,
        clippingPlanes: options.clipHalf ? HALF_CLIP_PLANES : [],
        clipIntersection: Boolean(options.clipHalf),
      });
    const xrayMaterialFor = (part: MotorPartId, vertexColors = false) =>
      new THREE.MeshBasicMaterial({
        color: vertexColors ? new THREE.Color(0xffffff) : colorFor(part),
        vertexColors,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        side: THREE.FrontSide,
        userData: { renderOrder: 2 },
      });
    const internalMaterialFor = (
      part: MotorPartId,
      options: Parameters<typeof materialFor>[1],
    ) =>
      xrayWaterway
        ? xrayMaterialFor(part, options?.vertexColors ?? false)
        : materialFor(part, options);
    const addMesh = (
      part: MotorPartId,
      meshGeometry: THREE.BufferGeometry,
      material: THREE.Material,
      parent?: THREE.Group,
    ) => {
      const mesh = new THREE.Mesh(meshGeometry, material);
      mesh.renderOrder = material.userData.renderOrder ?? 0;
      mesh.userData.partId = part;
      mesh.name = PART_LABELS[part];
      (parent ?? partGroup(part)).add(mesh);
      selectableMeshes.push(mesh);
      return mesh;
    };
    const addMergedMesh = (
      part: MotorPartId,
      geometries: THREE.BufferGeometry[],
      material: THREE.Material,
      parent?: THREE.Group,
    ) => {
      const merged = mergeGeometries(geometries, false);
      geometries.forEach((item) => item.dispose());
      if (!merged) throw new Error(`Unable to merge geometry for ${part}.`);
      return addMesh(part, merged, material, parent);
    };
    const glassOptions = {
      depthWrite: false,
      renderOrder: 3,
    };
    const housingMaterial = materialFor("housing", {
      ...glassOptions,
      opacity: exploded ? 0.38 : isSection ? 0.88 : isHalf ? 0.32 : 0.16,
      metalness: 0.72,
    });
    const coverMaterial = materialFor("housing", {
      ...glassOptions,
      opacity: exploded ? 0.42 : isHalf ? 0.2 : isAssembled ? 0.16 : 0.62,
      metalness: 0.78,
      roughness: 0.3,
      clipHalf: isHalf,
    });
    const jacketMaterial = materialFor("jacketWall", {
      ...glassOptions,
      opacity: exploded ? 0.35 : isSection ? 0.55 : isHalf ? 0.3 : 0.16,
      metalness: 0.66,
    });
    const statorYokeMaterial = internalMaterialFor("statorYoke", {
      opacity: 1,
      vertexColors: radialThermalColors,
      metalness: 0.68,
    });
    const statorTeethMaterial = internalMaterialFor("statorTeeth", {
      vertexColors: radialThermalColors,
      metalness: 0.62,
    });
    const slotLinerTemperatureC = result
      ? 0.62 * result.nodeTemperatures.winding +
        0.38 * result.nodeTemperatures.statorTeeth
      : undefined;
    const slotLinerColor =
      renderMode === "metal" || !thermalAvailable || !result
        ? new THREE.Color(0xd8ccb8)
        : temperatureToThreeColor(slotLinerTemperatureC!, colorMaxC);
    const slotLinerMaterial = xrayWaterway
      ? new THREE.MeshBasicMaterial({
          color: slotLinerColor,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
          side: THREE.FrontSide,
          clippingPlanes: isHalf ? HALF_CLIP_PLANES : [],
          clipIntersection: isHalf,
          userData: { renderOrder: 2 },
        })
      : new THREE.MeshStandardMaterial({
          color: slotLinerColor,
          metalness: 0.03,
          roughness: 0.78,
          side: THREE.DoubleSide,
          clippingPlanes: isHalf ? HALF_CLIP_PLANES : [],
          clipIntersection: isHalf,
        });
    const windingMaterial = internalMaterialFor("winding", {
      metalness: 0.72,
      roughness: 0.28,
    });
    const rotorMaterial = internalMaterialFor("rotorIron", {
      vertexColors: radialThermalColors,
      metalness: 0.78,
      roughness: 0.3,
    });
    const magnetMaterial = internalMaterialFor("magnet", {
      metalness: 0.68,
      roughness: 0.3,
    });
    const shaftMaterial = internalMaterialFor("shaft", {
      metalness: 0.88,
      roughness: 0.22,
    });
    const segmentTemperatures =
      result?.waterSegments.map((segment) => segment.temperatureC) ??
      Array.from({ length: 8 }, (_, index) => 35 + index * 4);
    const coolantMaterials = segmentTemperatures.map(
      (temperature, index) =>
        new THREE.MeshStandardMaterial({
          color:
            renderMode === "metal"
              ? new THREE.Color(0x55c9c2)
              : thermalAvailable
                ? temperatureToThreeColor(temperature, colorMaxC)
                : new THREE.Color(PREVIEW_COLORS.coolant),
          metalness: renderMode === "metal" ? 0.18 : 0.05,
          roughness: 0.24,
          transparent: false,
          opacity: 1,
          depthWrite: true,
          side: THREE.DoubleSide,
          emissive: selectedPart === "coolant" ? 0x174d59 : 0x000000,
          emissiveIntensity: selectedPart === "coolant" ? 0.6 : 0,
          userData: {
            temperatureC: temperature,
            segmentIndex: index,
            renderOrder: 1,
          },
          clippingPlanes: isSection
            ? [SECTION_CLIP_PLANE]
            : isHalf
              ? HALF_CLIP_PLANES
              : [],
          clipIntersection: isHalf,
        }),
    );

    if (isSection) {
      const shaftLength = halfCore + 21;
      const shaftGeometry = cylinderAlongZ(d.shaftRadiusMm, shaftLength);
      shaftGeometry.translate(0, 0, -shaftLength / 2);
      addMesh("shaft", shaftGeometry, shaftMaterial);
      const rearShoulder = cylinderAlongZ(d.shaftRadiusMm + 3, 7);
      rearShoulder.translate(0, 0, -(halfCore + 8));
      addMesh("shaft", rearShoulder, shaftMaterial);
    } else {
      addMesh(
        "shaft",
        cylinderAlongZ(d.shaftRadiusMm, geometry.coreLengthMm + 42),
        shaftMaterial,
      );
      const shaftDetails = buildShaftDetails(geometry);
      addMesh("shaft", shaftDetails.shoulders, shaftMaterial);
      addMesh("shaft", shaftDetails.key, shaftMaterial);
    }
    const rotorGeometry = buildRotorCore(
      geometry,
      isHalf,
      isSection ? halfCore : undefined,
      rotorTopology,
    );
    if (isSection) rotorGeometry.translate(0, 0, -halfCore / 2);
    if (radialThermalColors && result) {
      applyRadialThermalColors(rotorGeometry, {
        part: "rotorIron",
        geometry,
        temperatures: result.nodeTemperatures,
        colorMaxC,
      });
    }
    addMesh("rotorIron", rotorGeometry, rotorMaterial);

    const polePitch = (Math.PI * 2) / geometry.poles;
    const magnetGeometries: THREE.BufferGeometry[] =
      rotorTopology === "ipm_v"
        ? buildIpmVMagnets(
            geometry,
            isHalf,
            isSection ? depth : geometry.coreLengthMm - 1,
          ).map((slab) => alignSectionGeometry(slab, 0.05))
        : [];
    if (rotorTopology !== "ipm_v") {
      for (let pole = 0; pole < geometry.poles; pole += 1) {
        const angle = pole * polePitch;
        if (isHalf && !keptInHalfSection(angle)) continue;
        magnetGeometries.push(
          alignSectionGeometry(
            annularSector(
              d.rotorOuterRadiusMm - 3.1,
              d.rotorOuterRadiusMm - 0.45,
              angle - polePitch * 0.37,
              angle + polePitch * 0.37,
              isSection ? depth : geometry.coreLengthMm - 1,
            ),
            0.05,
          ),
        );
      }
    }
    addMergedMesh("magnet", magnetGeometries, magnetMaterial);

    const statorYokeLayers = Array.from({ length: 4 }, (_, layer) => {
      const innerRadius = THREE.MathUtils.lerp(
        d.yokeInnerRadiusMm,
        d.statorOuterRadiusMm,
        layer / 4,
      );
      const outerRadius = THREE.MathUtils.lerp(
        d.yokeInnerRadiusMm,
        d.statorOuterRadiusMm,
        (layer + 1) / 4,
      );
      const layerGeometry = isHalf
        ? annularSector(
            innerRadius,
            outerRadius,
            (Math.PI * 5) / 6,
            (Math.PI * 13) / 6,
            depth,
          )
        : extrudeCentered(ringShape(outerRadius, innerRadius), depth);
      return alignSectionGeometry(layerGeometry);
    });
    const statorYokeMesh = addMergedMesh(
      "statorYoke",
      statorYokeLayers,
      statorYokeMaterial,
    );
    if (radialThermalColors && result) {
      applyRadialThermalColors(statorYokeMesh.geometry, {
        part: "statorYoke",
        geometry,
        temperatures: result.nodeTemperatures,
        colorMaxC,
      });
    }
    const toothGeometries: THREE.BufferGeometry[] = [];
    const windingGeometries: THREE.BufferGeometry[] = [];
    const slotLinerGeometries: THREE.BufferGeometry[] = [];
    const { slotInnerR, slotOuterR, slotSpanR, rLayer0, rLayer1 } =
      slotRadialBounds(geometry);
    const barDepth = slotSpanR * 0.36;
    for (let slot = 0; slot < geometry.slots; slot += 1) {
      const angle = slot * d.slotPitchRad;
      const windingAngle = angle + d.slotPitchRad / 2;
      if (!isHalf || keptInHalfSection(angle)) {
        toothGeometries.push(
          alignSectionGeometry(toothGeometry(d, angle, depth)),
        );
      }
      if (!isHalf || keptInHalfSection(windingAngle)) {
        const windingDepth = isSection ? depth : geometry.coreLengthMm - 2;
        const conductorLayers =
          materials.wireType === "hairpin_flat"
            ? [
                annularSector(
                  rLayer0 - barDepth / 2,
                  rLayer0 + barDepth / 2,
                  windingAngle - d.slotHalfAngleRad * 0.72,
                  windingAngle + d.slotHalfAngleRad * 0.72,
                  windingDepth,
                ),
                annularSector(
                  rLayer1 - barDepth / 2,
                  rLayer1 + barDepth / 2,
                  windingAngle - d.slotHalfAngleRad * 0.72,
                  windingAngle + d.slotHalfAngleRad * 0.72,
                  windingDepth,
                ),
              ]
            : [
                annularSector(
                  slotInnerR + 0.25,
                  slotOuterR - 0.25,
                  windingAngle - d.slotHalfAngleRad * 0.74,
                  windingAngle + d.slotHalfAngleRad * 0.74,
                  windingDepth,
                ),
              ];
        conductorLayers.forEach((layer) => {
          windingGeometries.push(alignSectionGeometry(layer, 0.08));
        });
        slotLinerGeometries.push(
          alignSectionGeometry(
            slotLinerGeometry(
              d,
              windingAngle,
              isSection ? depth + 0.8 : geometry.coreLengthMm,
              slotInnerR,
              slotOuterR,
            ),
            0.03,
          ),
        );
      }
    }
    const statorTeethMesh = addMergedMesh(
      "statorTeeth",
      toothGeometries,
      statorTeethMaterial,
    );
    if (radialThermalColors && result) {
      applyRadialThermalColors(statorTeethMesh.geometry, {
        part: "statorTeeth",
        geometry,
        temperatures: result.nodeTemperatures,
        colorMaxC,
      });
    }
    const windingSlotMesh = addMergedMesh(
      "winding",
      windingGeometries,
      windingMaterial,
    );
    windingSlotMesh.userData.bottleneckTarget = true;
    const slotLinerMesh = addMergedMesh(
      "statorTeeth",
      slotLinerGeometries,
      slotLinerMaterial,
    );
    slotLinerMesh.userData.bottleneckTarget = true;
    slotLinerMesh.userData.localTemperatureC = slotLinerTemperatureC;

    const waterwayBuild = buildWaterwaySweeps({
      geometry,
      waterway,
      segmentTemperatures,
    });
    if (isHalf) {
      addMesh(
        "jacketWall",
        annularSector(
          d.statorOuterRadiusMm,
          d.jacketOuterRadiusMm,
          (Math.PI * 5) / 6,
          (Math.PI * 13) / 6,
          depth,
        ),
        jacketMaterial,
      );
      addMesh(
        "housing",
        annularSector(
          d.jacketOuterRadiusMm,
          d.housingOuterRadiusMm,
          (Math.PI * 5) / 6,
          (Math.PI * 13) / 6,
          geometry.coreLengthMm + 12,
        ),
        housingMaterial,
      );
    } else if (isSection) {
      const jacketShape = ringShape(
        d.jacketOuterRadiusMm,
        d.statorOuterRadiusMm,
      );
      waterwayBuild.sectionHoles.forEach((hole) =>
        addSectionHole(jacketShape, hole),
      );
      const jacketGeometry = extrudeCentered(jacketShape, halfCore);
      jacketGeometry.translate(0, 0, -halfCore / 2);
      addMesh("jacketWall", jacketGeometry, jacketMaterial);
      const housingDepth = halfCore + 6;
      const housingGeometry = extrudeCentered(
        ringShape(d.housingOuterRadiusMm, d.jacketOuterRadiusMm),
        housingDepth,
      );
      housingGeometry.translate(0, 0, -housingDepth / 2);
      addMesh("housing", housingGeometry, housingMaterial);
    } else {
      addMesh(
        "jacketWall",
        extrudeCentered(
          ringShape(d.jacketOuterRadiusMm, d.statorOuterRadiusMm),
          geometry.coreLengthMm,
        ),
        jacketMaterial,
      );
      addMesh(
        "housing",
        extrudeCentered(
          ringShape(d.housingOuterRadiusMm, d.jacketOuterRadiusMm),
          geometry.coreLengthMm + 12,
        ),
        housingMaterial,
      );
    }

    {
      const coreTemperature = result?.nodeTemperatures.winding ?? 35;
      const hotspotTemperature =
        (result as { endWindingHotspotC?: number } | undefined)
          ?.endWindingHotspotC ?? coreTemperature + 17.7;
      const axialProfile = (
        result as {
          axialProfile?: {
            driveEndHotspotC: number;
            nonDriveEndHotspotC: number;
          };
        } | undefined
      )?.axialProfile;
      const endWindings = buildEndWindings({
        geometry,
        wireType: materials.wireType,
        slotFillFactor: materials.slotFillFactor,
        coreTemperatureC: coreTemperature,
        hotspotTemperatureC: hotspotTemperature,
        driveEndHotspotC: axialProfile?.driveEndHotspotC,
        nonDriveEndHotspotC: axialProfile?.nonDriveEndHotspotC,
        colorMaxC,
        thermalAvailable,
      });
      const endColor =
        renderMode === "metal"
          ? new THREE.Color(0xb87333)
          : new THREE.Color(0xffffff);
      const endMaterial = xrayWaterway
        ? new THREE.MeshBasicMaterial({
            color: endColor,
            vertexColors: renderMode === "thermal",
            transparent: true,
            opacity: 0.18,
            depthWrite: false,
            side: THREE.FrontSide,
            userData: { renderOrder: 2 },
          })
        : new THREE.MeshStandardMaterial({
            color: endColor,
            vertexColors: renderMode === "thermal",
            metalness: 0.72,
            roughness: 0.27,
            side: THREE.DoubleSide,
            clippingPlanes: isSection
              ? [SECTION_CLIP_PLANE]
              : isHalf
                ? HALF_CLIP_PLANES
                : [],
            clipIntersection: isHalf,
          });
      const endMesh = addMesh("winding", endWindings.geometry, endMaterial);
      endMesh.userData.hotspot = true;
      endMesh.userData.bottleneckTarget = true;
      endMesh.userData.localTemperatureC = hotspotTemperature;
      const bindingMaterial = xrayWaterway
        ? new THREE.MeshBasicMaterial({
            color: 0xd7c8a6,
            transparent: true,
            opacity: 0.18,
            depthWrite: false,
            side: THREE.FrontSide,
            userData: { renderOrder: 2 },
          })
        : new THREE.MeshStandardMaterial({
            color: 0xd7c8a6,
            roughness: 0.72,
            metalness: 0.05,
            clippingPlanes: isSection
              ? [SECTION_CLIP_PLANE]
              : isHalf
                ? HALF_CLIP_PLANES
                : [],
            clipIntersection: isHalf,
          });
      const weldMaterial = xrayWaterway
        ? new THREE.MeshBasicMaterial({
            color: renderMode === "metal" ? 0xc7d0d5 : 0xffc568,
            transparent: true,
            opacity: 0.18,
            depthWrite: false,
            side: THREE.FrontSide,
            userData: { renderOrder: 2 },
          })
        : new THREE.MeshStandardMaterial({
            color: renderMode === "metal" ? 0xc7d0d5 : 0xffc568,
            metalness: 0.85,
            roughness: 0.22,
            clippingPlanes: isSection
              ? [SECTION_CLIP_PLANE]
              : isHalf
                ? HALF_CLIP_PLANES
                : [],
            clipIntersection: isHalf,
          });
      addMesh("winding", endWindings.bindings, bindingMaterial);
      addMesh("winding", endWindings.welds, weldMaterial);

      if (coolingArchitecture !== "water_jacket") {
        const sprayRingMaterial = new THREE.MeshStandardMaterial({
          color: renderMode === "metal" ? 0xd9a85b : 0xf0a843,
          metalness: 0.78,
          roughness: 0.25,
          clippingPlanes: isSection
            ? [SECTION_CLIP_PLANE]
            : isHalf
              ? HALF_CLIP_PLANES
              : [],
          clipIntersection: isHalf,
        });
        const sprayManifold = addMesh(
          "coolant",
          buildOilSprayRings(geometry, isHalf, isSection),
          sprayRingMaterial,
        );
        sprayManifold.userData.localTemperatureC = result?.inletC ?? 35;

        const jetDropGeo = new THREE.SphereGeometry(1.25, 8, 8);
        const jetDropMat = new THREE.MeshBasicMaterial({
          color: 0xffb94a,
          clippingPlanes: isSection
            ? [SECTION_CLIP_PLANE]
            : isHalf
              ? HALF_CLIP_PLANES
              : [],
          clipIntersection: isHalf,
        });
        const ringR = d.statorInnerRadiusMm + geometry.slotDepthMm * 0.72;
        const targetR = d.statorInnerRadiusMm + geometry.slotDepthMm * 0.36;
        const spraySides: Array<-1 | 1> = isSection ? [-1] : [-1, 1];
        for (const side of spraySides) {
          const zNoz = side * (halfCore + 14.5);
          const zCrown = side * (halfCore + 7.5);
          for (let j = 0; j < 8; j += 1) {
            const ang = (j * Math.PI * 2) / 8 + Math.PI / 8;
            if (isHalf && !keptInHalfSection(ang)) continue;
            const jetPath = [
              new THREE.Vector3(
                ringR * Math.cos(ang),
                ringR * Math.sin(ang),
                zNoz,
              ),
              new THREE.Vector3(
                targetR * Math.cos(ang),
                targetR * Math.sin(ang),
                zCrown,
              ),
            ];
            const drop = new THREE.Mesh(jetDropGeo, jetDropMat);
            drop.userData.isFlowMarker = true;
            partGroup("coolant").add(drop);
            flowMarkers.push({
              mesh: drop,
              path: jetPath,
              offset: (j / 8 + (side > 0 ? 0.5 : 0)) % 1,
            });
          }
        }
      }

      if (coolingArchitecture !== "oil_spray") {
        waterwayBuild.segments.forEach((segment, index) => {
          const mesh = addMesh("coolant", segment, coolantMaterials[index]);
          mesh.userData.segmentIndex = index;
          mesh.userData.localTemperatureC = segmentTemperatures[index];
        });
      }
      if (isHalf) {
        const capMaterial = coolantMaterials[4];
        const capHole = waterwayBuild.sectionHoles[0];
        for (const path of waterwayBuild.paths) {
          for (const angle of [Math.PI / 6, (Math.PI * 5) / 6]) {
            const intersection = intersectPathWithRay(path.points, angle);
            if (!intersection) continue;
            const cap = addMesh(
              "coolant",
              new THREE.BoxGeometry(capHole.depthMm, capHole.widthMm, 2.2),
              capMaterial,
            );
            cap.position.copy(intersection);
            cap.rotation.z = angle;
            cap.userData.localTemperatureC = segmentTemperatures[4];
          }
        }
      }
      if (xrayWaterway) {
        const framePoints: THREE.Vector3[] = [];
        const frameRadii = [
          d.rotorOuterRadiusMm,
          d.yokeInnerRadiusMm,
          d.statorOuterRadiusMm,
        ];
        for (const z of [
          -geometry.coreLengthMm / 2,
          geometry.coreLengthMm / 2,
        ]) {
          for (const radius of frameRadii) {
            for (let index = 0; index < 96; index += 1) {
              const angle = (index / 96) * Math.PI * 2;
              const nextAngle = ((index + 1) / 96) * Math.PI * 2;
              framePoints.push(
                new THREE.Vector3(
                  radius * Math.cos(angle),
                  radius * Math.sin(angle),
                  z,
                ),
                new THREE.Vector3(
                  radius * Math.cos(nextAngle),
                  radius * Math.sin(nextAngle),
                  z,
                ),
              );
            }
          }
          for (let index = 0; index < 8; index += 1) {
            const angle = (index / 8) * Math.PI * 2;
            framePoints.push(
              new THREE.Vector3(
                d.rotorOuterRadiusMm * Math.cos(angle),
                d.rotorOuterRadiusMm * Math.sin(angle),
                z,
              ),
              new THREE.Vector3(
                d.statorOuterRadiusMm * Math.cos(angle),
                d.statorOuterRadiusMm * Math.sin(angle),
                z,
              ),
            );
          }
        }
        const frame = new THREE.LineSegments(
          new THREE.BufferGeometry().setFromPoints(framePoints),
          new THREE.LineBasicMaterial({
            color: 0x8de4db,
            transparent: true,
            opacity: 0.32,
            depthWrite: false,
          }),
        );
        frame.renderOrder = 2;
        modelRoot.add(frame);
      }
      const markerGeometry = new THREE.ConeGeometry(2.2, 6.5, 8);
      const markerMaterial = new THREE.MeshBasicMaterial({
        color: 0xffc568,
        clippingPlanes: isSection
          ? [SECTION_CLIP_PLANE]
          : isHalf
            ? HALF_CLIP_PLANES
            : [],
        clipIntersection: isHalf,
      });
      if (coolingArchitecture !== "oil_spray") {
        waterwayBuild.paths.forEach((path, branch) => {
          for (let index = 0; index < 7; index += 1) {
            const marker = new THREE.Mesh(markerGeometry, markerMaterial);
            marker.userData.isFlowMarker = true;
            partGroup("coolant").add(marker);
            flowMarkers.push({
              mesh: marker,
              path: path.points,
              offset: index / 7 + branch * 0.035,
            });
          }
        });
      }
      const first = waterwayBuild.paths[0].points[0];
      const last = waterwayBuild.paths[0].points.at(-1)!;
      const hole = waterwayBuild.sectionHoles[0];
      const inlet = addMesh(
        "coolant",
        new THREE.BoxGeometry(hole.depthMm, hole.widthMm, 20),
        coolantMaterials[0],
      );
      inlet.position.set(first.x, first.y, first.z - 10);
      inlet.rotation.z = Math.atan2(first.y, first.x);
      if (!isSection) {
        const outlet = addMesh(
          "coolant",
          new THREE.BoxGeometry(hole.depthMm, hole.widthMm, 20),
          coolantMaterials[7],
        );
        outlet.position.set(last.x, last.y, last.z + 10);
        outlet.rotation.z = Math.atan2(last.y, last.x);
      }
      const inletLabel = labelObject(
        thermalAvailable && result
          ? `入口 ${result.inletC.toFixed(1)} ℃`
          : "水路入口",
        "water-label",
      );
      inletLabel.position.set(first.x * 0.86, first.y + 8, first.z - 18);
      partGroup("coolant").add(inletLabel);
      if (!isSection) {
        const outletLabel = labelObject(
          thermalAvailable && result
            ? `出口 ${result.outletC.toFixed(1)} ℃`
            : "水路出口",
          "water-label outlet",
        );
        outletLabel.position.set(last.x * 0.86, last.y - 8, last.z + 18);
        partGroup("coolant").add(outletLabel);
      }
    }
    if (isSection) {
      waterwayBuild.sectionHoles.forEach((hole) => {
        const cap = addMesh(
          "coolant",
          new THREE.BoxGeometry(hole.depthMm, hole.widthMm, 1.2),
          coolantMaterials[hole.segmentIndex],
        );
        cap.position.set(hole.x, hole.y, 0);
        cap.rotation.z = hole.angleRad;
        cap.userData.localTemperatureC = segmentTemperatures[hole.segmentIndex];
      });
      const firstHole = waterwayBuild.sectionHoles[0];
      const waterLabel = labelObject(
        `可见水路 ×${waterwayBuild.sectionHoles.length}`,
        "water-label",
      );
      waterLabel.position.set(
        firstHole.x * 0.86,
        firstHole.y + (firstHole.y >= 0 ? 10 : -10),
        3,
      );
      partGroup("coolant").add(waterLabel);
    }

    const covers = buildEndCovers(geometry);
    const coverEntries = isSection
      ? ([[-1, covers.back]] as const)
      : ([
          [-1, covers.back],
          [1, covers.front],
        ] as const);
    for (const [side, coverGeometry] of coverEntries) {
      const group = new THREE.Group();
      group.name = side < 0 ? "backEndCover" : "frontEndCover";
      modelRoot.add(group);
      coverGroups.push(group);
      addMesh("housing", coverGeometry, coverMaterial, group);
      group.position.z = side * (halfCore + 6);
      if (isHalf) {
        const hubRadius = d.shaftRadiusMm * 1.95;
        const radialLength = d.housingOuterRadiusMm - hubRadius - 1;
        for (const angle of [Math.PI / 6, (Math.PI * 5) / 6]) {
          const cut = addMesh(
            "housing",
            new THREE.BoxGeometry(radialLength, 1.2, 5.5),
            coverMaterial,
            group,
          );
          cut.rotation.z = angle;
          cut.position.set(
            (hubRadius + radialLength / 2) * Math.cos(angle),
            (hubRadius + radialLength / 2) * Math.sin(angle),
            0,
          );
        }
      }
    }
    const footDepth = isSection ? Math.min(38, halfCore * 0.7) : 76;
    for (const x of [
      -d.housingOuterRadiusMm * 0.52,
      d.housingOuterRadiusMm * 0.52,
    ]) {
      const foot = addMesh(
        "housing",
        new THREE.BoxGeometry(36, 11, footDepth),
        housingMaterial,
      );
      foot.position.set(
        x,
        -d.housingOuterRadiusMm - 3,
        isSection ? -footDepth / 2 : 0,
      );
    }

    const chassis = new THREE.LineSegments(
      buildReferenceChassis(d.housingOuterRadiusMm * 1.25),
      new THREE.LineBasicMaterial({
        color: 0x35566b,
        transparent: true,
        opacity: 0.38,
      }),
    );
    chassis.rotation.x = Math.PI / 2;
    chassis.position.y = -d.housingOuterRadiusMm - 22;
    chassis.userData.isolateVisibility = "all";
    modelRoot.add(chassis);

    if (isSection) {
      const gapPoints = Array.from({ length: 129 }, (_, index) => {
        const angle = (index / 128) * Math.PI * 2;
        const radius = (d.rotorOuterRadiusMm + d.statorInnerRadiusMm) / 2;
        return new THREE.Vector3(
          radius * Math.cos(angle),
          radius * Math.sin(angle),
          0.6,
        );
      });
      const gapLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(gapPoints),
        new THREE.LineDashedMaterial({
          color: 0xffd27a,
          dashSize: 1.8,
          gapSize: 1.4,
          transparent: true,
          opacity: 0.9,
        }),
      );
      gapLine.computeLineDistances();
      gapLine.userData.isolateVisibility = "all";
      partGroup("rotorIron").add(gapLine);
      const gapLabel = labelObject(
        `气隙 ${geometry.airGapMm.toFixed(2)} mm`,
        "gap-label",
      );
      gapLabel.position.set(
        0,
        (d.rotorOuterRadiusMm + d.statorInnerRadiusMm) / 2,
        3,
      );
      gapLabel.userData.isolateVisibility = "all";
      partGroup("rotorIron").add(gapLabel);
    }

    if (showPath && selectedPart === "winding") {
      const angle = isHalf ? Math.PI * 1.1 : Math.PI * 0.28;
      const points = buildThermalPathPoints(
        geometry,
        angle,
        isSection ? -2 : 8,
      );
      if (isSection)
        points.forEach((point) => {
          point.z = 4;
        });
      const path = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineDashedMaterial({
          color: 0xffc568,
          dashSize: 4,
          gapSize: 2.5,
        }),
      );
      path.computeLineDistances();
      path.userData.isolateVisibility = "winding";
      modelRoot.add(path);
      const pulseGeometry = new THREE.SphereGeometry(2.25, 12, 8);
      const pulseMaterial = new THREE.MeshBasicMaterial({
        color: 0xffe2a3,
        clippingPlanes: isHalf ? HALF_CLIP_PLANES : [],
        clipIntersection: isHalf,
      });
      for (let index = 0; index < 4; index += 1) {
        const pulse = new THREE.Mesh(pulseGeometry, pulseMaterial);
        pulse.userData.isolateVisibility = "winding";
        modelRoot.add(pulse);
        heatPulses.push({ mesh: pulse, path: points, offset: index / 4 });
      }
      const pathLabel = labelObject("主散热路径 · 几何联动", "path-label");
      pathLabel.userData.isolateVisibility = "winding";
      const labelPoint = points.at(-1)!;
      pathLabel.position
        .copy(labelPoint)
        .add(new THREE.Vector3(7 * Math.cos(angle), 7 * Math.sin(angle), 3));
      modelRoot.add(pathLabel);
    }

    const windingHotspotC = result
      ? (result as { endWindingHotspotC?: number }).endWindingHotspotC
      : undefined;
    let selectedTemperature: number | undefined;
    if (thermalAvailable && result) {
      if (selectedPart === "coolant")
        selectedTemperature = (result.inletC + result.outletC) / 2;
      else if (selectedPart === "winding")
        selectedTemperature =
          windingHotspotC ?? result.nodeTemperatures.winding;
      else if (selectedPart !== "shaft")
        selectedTemperature = result.nodeTemperatures[selectedPart];
    }
    let selectedSuffix = " · 预览";
    if (isCalculating) {
      selectedSuffix = " · 计算中";
    } else if (selectedTemperature !== undefined) {
      selectedSuffix = ` · ${selectedTemperature.toFixed(1)} ℃`;
    } else if (thermalAvailable) {
      selectedSuffix = " · 结构件";
    }
    const hasWindingThermalLabel =
      selectedPart === "winding" &&
      !isCalculating &&
      thermalAvailable &&
      result &&
      windingHotspotC !== undefined;
    const selectedLabelText = hasWindingThermalLabel
      ? `端部热点 ${windingHotspotC.toFixed(1)} ℃（槽温 ${result.nodeTemperatures.winding.toFixed(1)} ℃）`
      : `${PART_LABELS[selectedPart]}${selectedSuffix}`;
    const selectedLabel = labelObject(selectedLabelText, "selected-label");
    if (hasWindingThermalLabel) {
      const full = document.createElement("span");
      full.className = "label-full";
      full.textContent = selectedLabelText;
      const short = document.createElement("span");
      short.className = "label-short";
      short.textContent = `热点 ${windingHotspotC.toFixed(1)}℃`;
      selectedLabel.element.replaceChildren(full, short);
    }
    const selectedAngle = isSection
      ? Math.PI * 1.22
      : selectedPart === "magnet"
        ? 0
        : Math.PI * 0.62;
    const selectedRadius =
      selectedPart === "winding"
        ? (d.statorInnerRadiusMm + d.toothRootRadiusMm) / 2
        : selectedPart === "shaft"
          ? d.shaftRadiusMm
          : selectedPart === "rotorIron" || selectedPart === "magnet"
            ? d.rotorOuterRadiusMm * 0.78
            : selectedPart === "coolant"
              ? waterwayCenterRadiusMm(geometry)
              : d.statorOuterRadiusMm * 0.96;
    selectedLabel.position.set(
      selectedRadius * Math.cos(selectedAngle),
      selectedRadius * Math.sin(selectedAngle),
      isSection ? 4 : geometry.coreLengthMm / 2 + 12,
    );
    selectedLabel.userData.isolateVisibility = "selected";
    modelRoot.add(selectedLabel);

    if (isolateMode === "winding") {
      const referenceGroup = new THREE.Group();
      referenceGroup.name = "windingStatorReference";
      const referencePoints: THREE.Vector3[] = [];
      const referenceHalfLength = isSection
        ? halfCore
        : geometry.coreLengthMm / 2;
      const referenceZ = isSection
        ? [-halfCore, 0]
        : [-referenceHalfLength, referenceHalfLength];
      for (const radius of [d.statorInnerRadiusMm, d.statorOuterRadiusMm]) {
        for (const z of referenceZ) {
          for (let index = 0; index < 96; index += 1) {
            const angle = (index / 96) * Math.PI * 2;
            const nextAngle = ((index + 1) / 96) * Math.PI * 2;
            referencePoints.push(
              new THREE.Vector3(
                radius * Math.cos(angle),
                radius * Math.sin(angle),
                z,
              ),
              new THREE.Vector3(
                radius * Math.cos(nextAngle),
                radius * Math.sin(nextAngle),
                z,
              ),
            );
          }
        }
        for (let index = 0; index < 8; index += 1) {
          const angle = (index / 8) * Math.PI * 2;
          referencePoints.push(
            new THREE.Vector3(
              radius * Math.cos(angle),
              radius * Math.sin(angle),
              referenceZ[0],
            ),
            new THREE.Vector3(
              radius * Math.cos(angle),
              radius * Math.sin(angle),
              referenceZ[1],
            ),
          );
        }
      }
      const referenceLines = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(referencePoints),
        new THREE.LineBasicMaterial({
          color: 0x67d7d0,
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        }),
      );
      referenceGroup.add(referenceLines);
      modelRoot.add(referenceGroup);
    }

    if (exploded) {
      const offsets: Partial<Record<MotorPartId, number>> = {
        shaft: -92,
        rotorIron: -42,
        magnet: -42,
        winding: 0,
        statorTeeth: 0,
        statorYoke: 0,
        jacketWall: 48,
        coolant: 48,
        housing: 92,
      };
      partGroups.forEach((group, part) => {
        group.position.z = offsets[part] ?? 0;
      });
      coverGroups.forEach((group, index) => {
        group.position.z += index === 0 ? -75 : 75;
      });
    }
    partGroups.forEach((group, part) => {
      group.visible = isPartVisibleInIsolate(isolateMode, part);
    });
    coverGroups.forEach((group) => {
      group.visible = isolateMode === "all";
    });
    modelRoot.traverse((object) => {
      const visibility = object.userData.isolateVisibility;
      if (visibility === "all") object.visible = isolateMode === "all";
      if (visibility === "winding") {
        object.visible = isolateMode === "all" || isolateMode === "winding";
      }
      if (visibility === "selected") {
        object.visible =
          isolateMode === "all" ||
          isPartVisibleInIsolate(isolateMode, selectedPart);
      }
    });
    selectableRef.current = selectableMeshes.filter((mesh) => {
      let current: THREE.Object3D | null = mesh;
      while (current) {
        if (!current.visible) return false;
        current = current.parent;
      }
      return true;
    });
    flowMarkersRef.current = flowMarkers;
    heatPulsesRef.current = heatPulses;
    handle.requestRender();
  }, [
    geometry,
    materials,
    waterway,
    result,
    thermalAvailable,
    viewMode,
    exploded,
    isolateMode,
    selectedPart,
    showPath,
    isCalculating,
    colorMaxC,
    renderMode,
    rotorTopology,
    coolingArchitecture,
  ]);

  useEffect(() => {
    const handle = sceneRef.current;
    if (!handle) return;
    const { camera, controls } = handle;
    const distanceScale = (exploded ? 1.38 : 1) * cameraFitScale(camera.aspect);
    if (cameraMode === "front")
      camera.position.set(0, 0, (exploded ? 350 : 295) * distanceScale);
    else
      camera.position.set(
        245 * distanceScale,
        165 * distanceScale,
        260 * distanceScale,
      );
    controls.target.set(
      exploded && viewMode !== "section" ? 10 : 0,
      0,
      exploded && viewMode === "assembled" ? 20 : 0,
    );
    controls.update();
  }, [cameraMode, cameraRevision, viewMode, exploded]);

  const selectViewMode = (mode: ViewMode) => {
    setExploded(false);
    setViewMode(mode);
    setCameraMode(mode === "section" ? "front" : "iso");
    setCameraRevision((value) => value + 1);
  };
  const selectIsolateMode = (mode: IsolateMode) => {
    setIsolateMode(mode);
    setHoverProbe(undefined);
    const part = isolateSelection(mode);
    if (part) onSelectPart(part);
  };
  const d = deriveGeometry(geometry);
  const helixMidAngle =
    waterway.parallelPaths === 2 ? Math.PI : waterway.turns * Math.PI;
  const axialPasses = Math.max(
    1,
    Math.round(
      (Math.PI * 2 * waterwayCenterRadiusMm(geometry)) /
        (geometry.coreLengthMm / waterway.turns),
    ),
  );

  return (
    <section
      className="viewer-panel"
      aria-label="三维模型"
      data-view-mode={viewMode}
      data-isolate-mode={isolateMode}
      data-selected-part={selectedPart}
      data-xray-waterway={
        viewMode === "assembled" && selectedPart === "coolant"
      }
      data-radial-thermal={
        renderMode === "thermal" && thermalAvailable && Boolean(result)
      }
      data-render-mode={renderMode}
      data-waterway-topology={waterway.topology}
      data-waterway-branches={waterway.parallelPaths}
      data-wire-type={materials.wireType}
      data-rotor-topology={rotorTopology}
      data-cooling-architecture={coolingArchitecture}
    >
      <div className="viewer-topbar">
        <div>
          <span className="eyebrow">PARAMETRIC THERMAL LAB</span>
          <h2>
            {lang === "en"
              ? `${rotorTopology === "ipm_v" ? "IPM V-Rotor" : "SPM"} ${
                  coolingArchitecture === "oil_spray"
                    ? "Oil-Spray"
                    : coolingArchitecture === "hybrid_jacket_spray"
                      ? "Hybrid Jacket+Spray"
                      : "Water-Jacket"
                } PMSM`
              : `内转子${rotorTopology === "ipm_v" ? " V型内置永磁 (IPM)" : "水冷"} PMSM${
                  coolingArchitecture === "oil_spray"
                    ? " · 端部喷油直冷"
                    : coolingArchitecture === "hybrid_jacket_spray"
                      ? " · 油水复合直冷"
                      : ""
                }`}
          </h2>
        </div>
        <div className="segmented" aria-label="模型显示模式">
          <button
            className={viewMode === "assembled" ? "active" : ""}
            onClick={() => selectViewMode("assembled")}
          >
            {lang === "en" ? "Assembled" : "整机"}
          </button>
          <button
            className={viewMode === "section" ? "active" : ""}
            onClick={() => selectViewMode("section")}
          >
            {lang === "en" ? "Mid-Cut" : "中段横剖"}
          </button>
          <button
            className={viewMode === "half" ? "active" : ""}
            onClick={() => selectViewMode("half")}
          >
            {lang === "en" ? "120° Half-Cut" : "轴向半剖"}
          </button>
        </div>
      </div>
      <div className="viewport-meta">
        <span className={`status-dot ${thermalAvailable ? "ok" : "preview"}`} />
        {statusLabel ??
          (thermalAvailable
            ? "稳态 · 固定绝对温标"
            : "几何预览 · 温度着色已停用")}
        {thermalAvailable && (
          <span className={`model-badge ${modelLabel}`}>
            {modelLabel === "engineering" ? "一阶物理缩放推演" : "基准直通"}
          </span>
        )}
      </div>
      <div className="isolate-bar" aria-label="部件独立显示">
        {(
          [
            ["all", lang === "en" ? "All Assemblies" : "全部总成"],
            ["winding", lang === "en" ? "Winding Only" : "仅看绕组"],
            [
              "waterway",
              lang === "en"
                ? "Cooling Loop"
                : coolingArchitecture === "oil_spray"
                  ? "仅看喷油环路"
                  : "仅看水套水路",
            ],
            ["stator", lang === "en" ? "Stator Core" : "仅看定子铁芯"],
            ["rotor", lang === "en" ? "Rotor & Magnets" : "仅看转子总成"],
          ] as const
        ).map(([mode, label]) => (
          <button
            type="button"
            key={mode}
            className={isolateMode === mode ? "active" : ""}
            aria-pressed={isolateMode === mode}
            onClick={() => selectIsolateMode(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      {showBottleneckHint && (
        <div className="bottleneck-highlight-hint" role="status">
          🔍 卡脖子位置：定子槽绝缘层（0.3mm 厚占总温升 &gt;60%）
        </div>
      )}
      {viewMode === "section" && (
        <button
          type="button"
          className="section-route-note half-return-note"
          onClick={() => selectViewMode("assembled")}
        >
          中段横剖（保留后半机） ·{" "}
          {waterway.topology === "helix"
            ? `${waterway.parallelPaths} 支路 · ${clockLabel(helixMidAngle)}`
            : `全周 ${axialPasses} 个轴向槽`}{" "}
          · 点击切回整机
        </button>
      )}
      {viewMode === "half" && (
        <button
          type="button"
          className="section-route-note half-return-note"
          onClick={() => selectViewMode("assembled")}
        >
          当前为 120° 剖切视图 · 点击切回完整整机
        </button>
      )}
      <div className="three-host" ref={hostRef}>
        {webglError && <div className="webgl-error">{webglError}</div>}
        <div className="axis-gizmo" aria-hidden="true">
          <span>Z</span>
          <span>Y</span>
          <span>X</span>
        </div>
        {hoverProbe && (
          <div
            className="hover-probe"
            style={{
              left: Math.min(
                hoverProbe.x + 14,
                (hostRef.current?.clientWidth ?? 300) - 190,
              ),
              top: Math.min(
                hoverProbe.y + 14,
                (hostRef.current?.clientHeight ?? 300) - 100,
              ),
            }}
          >
            <strong>
              {hoverProbe.part === "winding" && hoverProbe.hotspot
                ? "端部热点"
                : PART_LABELS[hoverProbe.part]}
            </strong>
            <span>
              {hoverProbe.temperatureC !== undefined
                ? hoverProbe.part === "winding" && hoverProbe.hotspot && result
                  ? `${hoverProbe.temperatureC.toFixed(1)} ℃（槽温 ${result.nodeTemperatures.winding.toFixed(1)} ℃）`
                  : `${hoverProbe.temperatureC.toFixed(1)} ℃`
                : "结构件"}
            </span>
            <small>
              {hoverProbe.lossW !== undefined
                ? `发热 ${hoverProbe.lossW.toFixed(1)} W`
                : "水路 / 结构件"}
              {hoverProbe.marginK !== undefined
                ? ` · 裕度 ${hoverProbe.marginK.toFixed(1)} K`
                : ""}
            </small>
          </div>
        )}
      </div>
      <div
        className={`viewport-legend ${thermalAvailable && renderMode === "thermal" ? "" : "disabled"}`}
      >
        <div>
          <span>
            {renderMode === "metal"
              ? "工业金属材质 · 读数保留"
              : thermalAvailable
                ? "部件节点温度着色（径向插值示意）"
                : isCalculating
                  ? "计算中 · 温度着色暂隐藏"
                  : "预览态 · 无温度着色"}
          </span>
          <b>℃</b>
        </div>
        {thermalAvailable && renderMode === "thermal" && (
          <>
            <i style={{ background: colorScaleGradientCss(colorMaxC) }} />
            <span className="viewport-legend-ticks">
              <b>25</b>
              <b>55</b>
              <b>85</b>
              <b>{colorMaxC}</b>
            </span>
          </>
        )}
      </div>
      <div className="viewer-toolbar">
        <div className="tool-group">
          <button
            className={cameraMode === "iso" ? "active" : ""}
            onClick={() => {
              setCameraMode("iso");
              setCameraRevision((value) => value + 1);
            }}
          >
            轴测
          </button>
          <button
            className={cameraMode === "front" ? "active" : ""}
            onClick={() => {
              setCameraMode("front");
              setCameraRevision((value) => value + 1);
            }}
          >
            正视
          </button>
          <button
            onClick={() => setCameraRevision((value) => value + 1)}
            title="复位视角"
          >
            复位
          </button>
        </div>
        <div className="tool-group">
          <button
            className={renderMode === "thermal" ? "active" : ""}
            title="部件节点温度着色（径向插值示意）：用七个热节点温度在部件径向上连续过渡，仅用于可视化。"
            onClick={() => setRenderMode("thermal")}
          >
            部件节点温度着色
          </button>
          <button
            className={renderMode === "metal" ? "active" : ""}
            onClick={() => setRenderMode("metal")}
          >
            金属态
          </button>
          <button
            className={exploded ? "active" : ""}
            onClick={() => setExploded((value) => !value)}
          >
            {exploded ? "装配" : "爆炸"}
          </button>
          {selectedPart === "winding" && (
            <button
              className={showPath ? "active" : ""}
              onClick={() => setShowPath((value) => !value)}
            >
              散热路径
            </button>
          )}
          <button
            className={flowPaused ? "active" : ""}
            onClick={() => setFlowPaused((value) => !value)}
          >
            {flowPaused ? "继续流向" : "暂停流向"}
          </button>
        </div>
      </div>
      <div className="viewer-footer">
        <span>拖动旋转 · 滚轮缩放 · 右键平移 · 悬停探针</span>
        <span>
          {waterway.topology === "helix"
            ? `${waterway.turns} 圈矩形螺旋 · ${waterway.parallelPaths} 支路`
            : "轴向折返矩形槽"}{" "}
          · 流向示意
        </span>
      </div>
    </section>
  );
}
