import {
  AMBIENT_RESISTANCE_K_PER_W,
  DEFAULT_BOUNDARY_CONDITIONS,
  DEFAULT_THERMAL_CONFIG,
  NODE_DEFINITIONS,
  THERMAL_LINKS,
  THERMAL_RESISTANCES_K_PER_W,
  TRANSIENT_DEFAULT_DT_SECONDS,
  TRANSIENT_DEFAULT_INITIAL_SOLID_C,
  TRANSIENT_DURATION_SECONDS,
  TRANSIENT_LOAD_STEP_SECONDS,
  TRANSIENT_PRE_STEP_LOSS_FRACTION,
  TRANSIENT_SUPPORTED_DT_SECONDS,
  WATER_SEGMENT_COUNT,
} from "./baseline";
import type {
  NodeHeatSources,
  NodeId,
  NodeTemperatures,
  SolveSteadyDirectOptions,
  SolveTransientDirectOptions,
  SteadyResult,
  ThermalBoundaryConditions,
  ThermalConfig,
  ThermalConductanceId,
  ThermalFrame,
  ThermalRequest,
  ThermalResponse,
  TransientResult,
  WaterSegment,
} from "./types";
export type * from "./types";
const NODE_COUNT = 7; const NODE_INDEX = Object.freeze(Object.fromEntries(NODE_DEFINITIONS.map((n, i) => [n.id, i])) as Record<NodeId, number>);
const RESIDUAL_RELATIVE_TOLERANCE = 1e-9;
function compensatedSum(values: readonly number[]): number {
  let sum = 0, c = 0; for (let i = 0; i < values.length; i += 1) { const y = values[i] - c; const t = sum + y; c = t - sum - y; sum = t; } return sum;
}
function assertFinite(v: unknown, name: string): asserts v is number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError(`${name} must be a finite number.`);
}
function assertPositive(v: unknown, name: string): asserts v is number { assertFinite(v, name); if (v <= 0) throw new RangeError(`${name} must be greater than zero.`); }
function assertNonEmpty(v: unknown, name: string): asserts v is string {
  if (typeof v !== "string" || v.trim().length === 0) throw new TypeError(`${name} must be a non-empty string.`);
}
function validateConfig(config: ThermalConfig): void {
  if (typeof config !== "object" || config === null) throw new TypeError("sharedConfig must be an object.");
  if (config.networkVersion !== DEFAULT_THERMAL_CONFIG.networkVersion) { throw new Error(`Unsupported thermal network version: ${String(config.networkVersion)}.`); }
  if (config.fluidId !== "water") throw new Error(`Unsupported fluid: ${String(config.fluidId)}. Only water is available in this round.`);
  for (const [k, v] of [["geometryVersion", config.geometryVersion], ["fluidVersion", config.fluidVersion], ["waterPathVersion", config.waterPathVersion], ["operatingPointVersion", config.operatingPointVersion]] as const) {
    assertNonEmpty(v, k);
  }
  for (const [k, v] of [["densityKgPerM3", config.densityKgPerM3], ["specificHeatJPerKgK", config.specificHeatJPerKgK], ["uaReferenceWPerK", config.uaReferenceWPerK], ["referenceFlowLMin", config.referenceFlowLMin], ["uaFlowExponent", config.uaFlowExponent]] as const) {
    assertPositive(v, k);
  }
}
function validateBoundary(b: ThermalBoundaryConditions): void {
  if (typeof b !== "object" || b === null) throw new TypeError("boundary must be an object."); assertFinite(b.inletC, "inletC"); assertFinite(b.ambientC, "ambientC");
  assertPositive(b.defaultFlowLMin, "defaultFlowLMin");
}
export function buildThermalInputKey(config: ThermalConfig, boundary: ThermalBoundaryConditions, flowLMin: number): string {
  validateConfig(config); validateBoundary(boundary); assertPositive(flowLMin, "flowLMin");
  return JSON.stringify({
    schema: "thermal-input-v1",
    mode: "steady",
    networkVersion: config.networkVersion,
    geometryVersion: config.geometryVersion,
    operatingPointVersion: config.operatingPointVersion,
    nodes: NODE_DEFINITIONS.map((n) => ({ id: n.id, heatSourceW: n.heatSourceW, heatCapacityJPerK: n.heatCapacityJPerK })),
    resistancesKPerW: THERMAL_RESISTANCES_K_PER_W,
    fluid: { id: config.fluidId, version: config.fluidVersion, densityKgPerM3: config.densityKgPerM3, specificHeatJPerKgK: config.specificHeatJPerKgK },
    waterPath: { version: config.waterPathVersion, uaReferenceWPerK: config.uaReferenceWPerK, referenceFlowLMin: config.referenceFlowLMin, uaFlowExponent: config.uaFlowExponent },
    boundary: { inletC: boundary.inletC, ambientC: boundary.ambientC },
    flowLMin,
  });
}
export function solveLinearSystemPartialPivot(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
  const n = rhs.length;
  if (!Array.isArray(matrix) || matrix.length !== n || n === 0) { throw new Error("The linear system must be square, non-empty, and match the RHS length."); }
  const a = new Float64Array(n * n); const b = new Float64Array(n); let scale = 0;
  for (let r = 0; r < n; r += 1) {
    const row = matrix[r]; if (!Array.isArray(row) || row.length !== n) throw new Error(`Matrix row ${r} must have ${n} columns.`); assertFinite(rhs[r], `rhs[${r}]`);
    b[r] = rhs[r];
    for (let c = 0; c < n; c += 1) { const v = row[c]; assertFinite(v, `matrix[${r}][${c}]`); a[r * n + c] = v; const av = Math.abs(v); if (av > scale) scale = av; }
  }
  const tol = Number.EPSILON * n * scale;
  for (let col = 0; col < n; col += 1) {
    let pivRow = col; let pivAbs = Math.abs(a[col * n + col]);
    for (let r = col + 1; r < n; r += 1) { const av = Math.abs(a[r * n + col]); if (av > pivAbs) { pivAbs = av; pivRow = r; } }
    if (!(pivAbs > tol)) throw new Error(`Singular thermal matrix at column ${col}.`);
    if (pivRow !== col) {
      for (let c = col; c < n; c += 1) { const tmp = a[col * n + c]; a[col * n + c] = a[pivRow * n + c]; a[pivRow * n + c] = tmp; }
      const tb = b[col]; b[col] = b[pivRow]; b[pivRow] = tb;
    }
    const diag = a[col * n + col];
    for (let r = col + 1; r < n; r += 1) {
      const f = a[r * n + col] / diag; a[r * n + col] = 0; for (let c = col + 1; c < n; c += 1) a[r * n + c] -= f * a[col * n + c]; b[r] -= f * b[col];
    }
  }
  const out = new Array<number>(n);
  for (let r = n - 1; r >= 0; r -= 1) {
    let v = b[r]; for (let c = r + 1; c < n; c += 1) v -= a[r * n + c] * out[c]; const x = v / a[r * n + r]; assertFinite(x, `solution[${r}]`); out[r] = x;
  }
  return out;
}
const RATED_HEAT_SOURCES: NodeHeatSources = Object.freeze(Object.fromEntries(NODE_DEFINITIONS.map((n) => [n.id, n.heatSourceW])) as NodeHeatSources);
const PRE_STEP_HEAT_SOURCES: NodeHeatSources = Object.freeze(
  Object.fromEntries(NODE_DEFINITIONS.map((n) => [n.id, n.heatSourceW * TRANSIENT_PRE_STEP_LOSS_FRACTION])) as NodeHeatSources,
);
function buildSegments(inletC: number, wallDelta: number, ua: number, capFlow: number): readonly WaterSegment[] {
  const segs = new Array<WaterSegment>(WATER_SEGMENT_COUNT);
  for (let i = 0; i < WATER_SEGMENT_COUNT; i += 1) {
    const fractionUA = (i + 1) / WATER_SEGMENT_COUNT; const kSeg = -capFlow * Math.expm1((-ua * fractionUA) / capFlow);
    segs[i] = Object.freeze({ id: `water-segment-${i + 1}`, fractionUA, temperatureC: inletC + (kSeg * wallDelta) / capFlow });
  }
  return Object.freeze(segs);
}
export function solveSteady(request: ThermalRequest): ThermalResponse {
  if (typeof request !== "object" || request === null) throw new TypeError("request must be an object."); assertNonEmpty(request.requestId, "requestId");
  assertNonEmpty(request.caseId, "caseId"); assertNonEmpty(request.inputKey, "inputKey");
  if (request.mode !== "steady") throw new Error(`Unsupported request mode: ${String(request.mode)}.`); const config = request.sharedConfig; validateConfig(config);
  const boundary = request.boundary ?? DEFAULT_BOUNDARY_CONDITIONS; validateBoundary(boundary); assertPositive(request.flowLMin, "flowLMin");
  const conductances = {} as Record<ThermalConductanceId, number>; const matrix = Array.from({ length: NODE_COUNT }, () => new Array<number>(NODE_COUNT).fill(0));
  const rhs = NODE_DEFINITIONS.map((n) => n.heatSourceW);
  for (const link of THERMAL_LINKS) {
    const g = 1 / link.resistanceKPerW; conductances[link.id] = g; const a = NODE_INDEX[link.nodeA], b = NODE_INDEX[link.nodeB];
    matrix[a][a] += g; matrix[b][b] += g; matrix[a][b] -= g; matrix[b][a] -= g;
  }
  const gAmb = 1 / AMBIENT_RESISTANCE_K_PER_W; conductances["housing-ambient"] = gAmb;
  const capFlow = (config.densityKgPerM3 * config.specificHeatJPerKgK * request.flowLMin) / 60000;
  const ua = config.uaReferenceWPerK * (request.flowLMin / config.referenceFlowLMin) ** config.uaFlowExponent; const gWater = -capFlow * Math.expm1(-ua / capFlow);
  conductances["jacketWall-water"] = gWater; matrix[NODE_INDEX.housing][NODE_INDEX.housing] += gAmb; rhs[NODE_INDEX.housing] += gAmb * boundary.ambientC;
  matrix[NODE_INDEX.jacketWall][NODE_INDEX.jacketWall] += gWater; rhs[NODE_INDEX.jacketWall] += gWater * boundary.inletC; let sol = solveLinearSystemPartialPivot(matrix, rhs);
  const evalAlgRes = (cand: readonly number[]) => matrix.map((row, r) => compensatedSum([-rhs[r], ...row.map((c, j) => c * cand[j])]));
  let bestRes = Math.max(...evalAlgRes(sol).map(Math.abs));
  for (let pass = 0; pass < 3 && bestRes > 1e-13; pass += 1) {
    const corr = solveLinearSystemPartialPivot(matrix, evalAlgRes(sol).map((v) => -v)); const cand = sol.map((v, i) => v + corr[i]);
    const candRes = Math.max(...evalAlgRes(cand).map(Math.abs)); if (candRes >= bestRes) break; sol = cand; bestRes = candRes;
  }
  const nodeTemperatures = Object.freeze({ winding: sol[0], statorTeeth: sol[1], statorYoke: sol[2], rotorIron: sol[3], magnet: sol[4], housing: sol[5], jacketWall: sol[6] });
  const nodalRes = NODE_DEFINITIONS.map((n) => n.heatSourceW);
  for (const link of THERMAL_LINKS) {
    const flux = conductances[link.id] * (nodeTemperatures[link.nodeA] - nodeTemperatures[link.nodeB]); nodalRes[NODE_INDEX[link.nodeA]] -= flux;
    nodalRes[NODE_INDEX[link.nodeB]] += flux;
  }
  const airHeatW = gAmb * (nodeTemperatures.housing - boundary.ambientC); const waterHeatW = gWater * (nodeTemperatures.jacketWall - boundary.inletC);
  nodalRes[NODE_INDEX.housing] -= airHeatW; nodalRes[NODE_INDEX.jacketWall] -= waterHeatW; const residualW = Math.max(...nodalRes.map(Math.abs)); const totalLossW = 1000;
  const outletC = boundary.inletC + waterHeatW / capFlow; const deltaTK = outletC - boundary.inletC; const energyResidualW = totalLossW - waterHeatW - airHeatW;
  if (residualW > RESIDUAL_RELATIVE_TOLERANCE * totalLossW || Math.abs(energyResidualW) > RESIDUAL_RELATIVE_TOLERANCE * totalLossW) {
    throw new Error(`Steady-state solve failed conservation checks (residual ${residualW} W).`);
  }
  const steady: SteadyResult = Object.freeze({
    nodeTemperatures,
    heatSources: RATED_HEAT_SOURCES,
    conductances: Object.freeze(conductances),
    inletC: boundary.inletC,
    outletC,
    deltaTK,
    waterHeatW,
    airHeatW,
    waterSegments: buildSegments(boundary.inletC, nodeTemperatures.jacketWall - boundary.inletC, ua, capFlow),
    residualW,
    totalLossW,
  });
  return Object.freeze({
    requestId: request.requestId,
    caseId: request.caseId,
    inputKey: request.inputKey,
    steady,
    diagnostics: Object.freeze({ converged: true, residualW, totalLossW, waterHeatW, airHeatW, storageW: 0, energyResidualW }),
  });
}
export function solveSteadyDirect(options: SolveSteadyDirectOptions = {}): SteadyResult {
  const boundary: ThermalBoundaryConditions = Object.freeze({
    inletC: options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC,
    ambientC: options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC,
    defaultFlowLMin: DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin,
  }); const flowLMin = options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  return solveSteady({
    requestId: "direct-steady",
    caseId: "default",
    inputKey: buildThermalInputKey(DEFAULT_THERMAL_CONFIG, boundary, flowLMin),
    sharedConfig: DEFAULT_THERMAL_CONFIG,
    boundary,
    flowLMin,
    mode: "steady",
  }).steady;
}
export function solveTransientDirect(options: SolveTransientDirectOptions = {}): TransientResult {
  if (typeof options !== "object" || options === null) throw new TypeError("options must be an object.");
  const flowLMin = options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin; const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC;
  const ambientC = options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC; const dtSeconds = options.dtSeconds ?? TRANSIENT_DEFAULT_DT_SECONDS;
  const initialSolidC = options.initialSolidC ?? TRANSIENT_DEFAULT_INITIAL_SOLID_C; assertPositive(flowLMin, "flowLMin"); assertFinite(inletC, "inletC");
  assertFinite(ambientC, "ambientC"); assertFinite(dtSeconds, "dtSeconds");
  if (!TRANSIENT_SUPPORTED_DT_SECONDS.includes(dtSeconds)) throw new RangeError("dtSeconds must be either 0.25 or 0.5."); assertFinite(initialSolidC, "initialSolidC");
  const stepCount = TRANSIENT_DURATION_SECONDS / dtSeconds;
  const capFlow = (DEFAULT_THERMAL_CONFIG.densityKgPerM3 * DEFAULT_THERMAL_CONFIG.specificHeatJPerKgK * flowLMin) / 60000;
  const ua = DEFAULT_THERMAL_CONFIG.uaReferenceWPerK * (flowLMin / DEFAULT_THERMAL_CONFIG.referenceFlowLMin) ** DEFAULT_THERMAL_CONFIG.uaFlowExponent;
  const gWater = -capFlow * Math.expm1(-ua / capFlow);
  const segRatios = Array.from({ length: WATER_SEGMENT_COUNT }, (_, i) => (-capFlow * Math.expm1((-ua * ((i + 1) / WATER_SEGMENT_COUNT)) / capFlow)) / capFlow);
  const makeSegs = (wallDelta: number) =>
    Object.freeze(segRatios.map((ratio, i) => Object.freeze({ id: `water-segment-${i + 1}`, fractionUA: (i + 1) / WATER_SEGMENT_COUNT, temperatureC: inletC + ratio * wallDelta })));
  const nodalNet = (t: NodeTemperatures, hs: NodeHeatSources, airW: number, waterW: number): number[] => {
    const f = THERMAL_LINKS.map((l) => (t[l.nodeA] - t[l.nodeB]) / l.resistanceKPerW);
    return NODE_DEFINITIONS.map((n) => {
      const terms = [hs[n.id]]; THERMAL_LINKS.forEach((l, i) => { if (l.nodeA === n.id) terms.push(-f[i]); if (l.nodeB === n.id) terms.push(f[i]); });
      if (n.id === "housing") terms.push(-airW); if (n.id === "jacketWall") terms.push(-waterW); return compensatedSum(terms);
    });
  };
  let temperatures: NodeTemperatures = Object.freeze({
    winding: initialSolidC, statorTeeth: initialSolidC, statorYoke: initialSolidC,
    rotorIron: initialSolidC, magnet: initialSolidC, housing: initialSolidC, jacketWall: initialSolidC,
  }); const initWaterW = gWater * (initialSolidC - inletC); const initAirW = (initialSolidC - ambientC) / AMBIENT_RESISTANCE_K_PER_W;
  const initNet = nodalNet(temperatures, PRE_STEP_HEAT_SOURCES, initAirW, initWaterW); const frames = new Array<ThermalFrame>(stepCount + 1);
  frames[0] = Object.freeze({
    timeSeconds: 0,
    nodeTemperatures: temperatures,
    heatSources: PRE_STEP_HEAT_SOURCES,
    inletC,
    outletC: inletC + initWaterW / capFlow,
    deltaTK: initWaterW / capFlow,
    waterHeatW: initWaterW,
    airHeatW: initAirW,
    storageW: compensatedSum(initNet),
    nodeStorageW: Object.freeze({
      winding: initNet[0], statorTeeth: initNet[1], statorYoke: initNet[2],
      rotorIron: initNet[3], magnet: initNet[4], housing: initNet[5], jacketWall: initNet[6],
    }),
    residualW: 0,
    waterSegments: makeSegs(initialSolidC - inletC),
  }); let inputJ = 0, waterJ = 0, airJ = 0; const caps = NODE_DEFINITIONS.map((n) => n.heatCapacityJPerK);
  for (let step = 1; step <= stepCount; step += 1) {
    const timeSeconds = step * dtSeconds; const pre = timeSeconds - dtSeconds < TRANSIENT_LOAD_STEP_SECONDS; const hs = pre ? PRE_STEP_HEAT_SOURCES : RATED_HEAT_SOURCES;
    const totalLossW = pre ? 600 : 1000; const wallDelta = temperatures.jacketWall - inletC; const waterHeatW = gWater * wallDelta; const deltaTK = waterHeatW / capFlow;
    const airHeatW = (temperatures.housing - ambientC) / AMBIENT_RESISTANCE_K_PER_W; const net = nodalNet(temperatures, hs, airHeatW, waterHeatW);
    const nextT: NodeTemperatures = Object.freeze({
      winding: temperatures.winding + (dtSeconds * net[0]) / caps[0],
      statorTeeth: temperatures.statorTeeth + (dtSeconds * net[1]) / caps[1],
      statorYoke: temperatures.statorYoke + (dtSeconds * net[2]) / caps[2],
      rotorIron: temperatures.rotorIron + (dtSeconds * net[3]) / caps[3],
      magnet: temperatures.magnet + (dtSeconds * net[4]) / caps[4],
      housing: temperatures.housing + (dtSeconds * net[5]) / caps[5],
      jacketWall: temperatures.jacketWall + (dtSeconds * net[6]) / caps[6],
    }); const ns0 = (caps[0] * (nextT.winding - temperatures.winding)) / dtSeconds; const ns1 = (caps[1] * (nextT.statorTeeth - temperatures.statorTeeth)) / dtSeconds;
    const ns2 = (caps[2] * (nextT.statorYoke - temperatures.statorYoke)) / dtSeconds; const ns3 = (caps[3] * (nextT.rotorIron - temperatures.rotorIron)) / dtSeconds;
    const ns4 = (caps[4] * (nextT.magnet - temperatures.magnet)) / dtSeconds; const ns5 = (caps[5] * (nextT.housing - temperatures.housing)) / dtSeconds;
    const ns6 = (caps[6] * (nextT.jacketWall - temperatures.jacketWall)) / dtSeconds; const storageW = compensatedSum([ns0, ns1, ns2, ns3, ns4, ns5, ns6]);
    const maxRes = Math.max(
      Math.abs(net[0] - ns0), Math.abs(net[1] - ns1), Math.abs(net[2] - ns2),
      Math.abs(net[3] - ns3), Math.abs(net[4] - ns4), Math.abs(net[5] - ns5), Math.abs(net[6] - ns6),
    ); inputJ += totalLossW * dtSeconds; waterJ += waterHeatW * dtSeconds; airJ += airHeatW * dtSeconds;
    frames[step] = Object.freeze({
      timeSeconds,
      nodeTemperatures: nextT,
      heatSources: hs,
      inletC,
      outletC: inletC + deltaTK,
      deltaTK,
      waterHeatW,
      airHeatW,
      storageW,
      nodeStorageW: Object.freeze({ winding: ns0, statorTeeth: ns1, statorYoke: ns2, rotorIron: ns3, magnet: ns4, housing: ns5, jacketWall: ns6 }),
      residualW: maxRes,
      waterSegments: makeSegs(wallDelta),
    }); temperatures = nextT;
  }
  const storageJ = NODE_DEFINITIONS.reduce((s, n, i) => s + caps[i] * (temperatures[n.id] - initialSolidC), 0); const residualJ = inputJ - waterJ - airJ - storageJ;
  return Object.freeze({
    dtSeconds,
    durationSeconds: TRANSIENT_DURATION_SECONDS,
    frameCount: frames.length,
    frames: Object.freeze(frames),
    energy: Object.freeze({ inputJ, waterJ, airJ, storageJ, residualJ, relativeResidual: Math.abs(residualJ) / inputJ }),
  });
}
