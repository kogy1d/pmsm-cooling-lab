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
  ThermalConductances,
  ThermalFrame,
  ThermalRequest,
  ThermalResponse,
  TransientResult,
  WaterSegment,
} from "./types";

// Keep the solver a convenient single import point for UI consumers.
export type * from "./types";

const NODE_COUNT = NODE_DEFINITIONS.length;
const NODE_INDEX = Object.freeze(
  Object.fromEntries(
    NODE_DEFINITIONS.map((node, index) => [node.id, index]),
  ) as Record<NodeId, number>,
);
const RESIDUAL_RELATIVE_TOLERANCE = 1e-9;

function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const adjusted = value - correction;
    const next = sum + adjusted;
    correction = next - sum - adjusted;
    sum = next;
  }
  return sum;
}

function assertFiniteNumber(
  value: unknown,
  name: string,
): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number.`);
  }
}

function assertPositiveNumber(
  value: unknown,
  name: string,
): asserts value is number {
  assertFiniteNumber(value, name);
  if (value <= 0) {
    throw new RangeError(`${name} must be greater than zero.`);
  }
}

function assertNonEmptyString(
  value: unknown,
  name: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
}

function validateConfig(config: ThermalConfig): void {
  if (typeof config !== "object" || config === null) {
    throw new TypeError("sharedConfig must be an object.");
  }
  if (config.networkVersion !== DEFAULT_THERMAL_CONFIG.networkVersion) {
    throw new Error(
      `Unsupported thermal network version: ${String(config.networkVersion)}.`,
    );
  }
  if (config.fluidId !== "water") {
    throw new Error(
      `Unsupported fluid: ${String(config.fluidId)}. Only water is available in this round.`,
    );
  }
  assertNonEmptyString(config.geometryVersion, "geometryVersion");
  assertNonEmptyString(config.fluidVersion, "fluidVersion");
  assertNonEmptyString(config.waterPathVersion, "waterPathVersion");
  assertNonEmptyString(config.operatingPointVersion, "operatingPointVersion");
  assertPositiveNumber(config.densityKgPerM3, "densityKgPerM3");
  assertPositiveNumber(config.specificHeatJPerKgK, "specificHeatJPerKgK");
  assertPositiveNumber(config.uaReferenceWPerK, "uaReferenceWPerK");
  assertPositiveNumber(config.referenceFlowLMin, "referenceFlowLMin");
  assertPositiveNumber(config.uaFlowExponent, "uaFlowExponent");
}

function validateBoundary(boundary: ThermalBoundaryConditions): void {
  if (typeof boundary !== "object" || boundary === null) {
    throw new TypeError("boundary must be an object.");
  }
  assertFiniteNumber(boundary.inletC, "inletC");
  assertFiniteNumber(boundary.ambientC, "ambientC");
  assertPositiveNumber(boundary.defaultFlowLMin, "defaultFlowLMin");
}

function validateBaseline(): void {
  if (
    NODE_COUNT !== 7 ||
    NODE_DEFINITIONS.some(
      (node, index) =>
        node.id !==
        (
          [
            "winding",
            "statorTeeth",
            "statorYoke",
            "rotorIron",
            "magnet",
            "housing",
            "jacketWall",
          ] as const
        )[index],
    )
  ) {
    throw new Error(
      "The thermal baseline must contain the seven documented nodes in stable order.",
    );
  }
  for (const node of NODE_DEFINITIONS) {
    assertFiniteNumber(node.heatSourceW, `${node.id}.heatSourceW`);
    if (node.heatSourceW < 0) {
      throw new RangeError(`${node.id}.heatSourceW cannot be negative.`);
    }
    assertPositiveNumber(
      node.heatCapacityJPerK,
      `${node.id}.heatCapacityJPerK`,
    );
  }
  for (const link of THERMAL_LINKS) {
    assertPositiveNumber(link.resistanceKPerW, `${link.id}.resistanceKPerW`);
    if (THERMAL_RESISTANCES_K_PER_W[link.id] !== link.resistanceKPerW) {
      throw new Error(`Inconsistent baseline resistance for ${link.id}.`);
    }
  }
  assertPositiveNumber(
    AMBIENT_RESISTANCE_K_PER_W,
    "housing-ambient resistance",
  );
}

/**
 * Deterministic key covering the actual network data, versions, boundaries,
 * and this request's flow. Equal inputs always serialize in the same order.
 */
export function buildThermalInputKey(
  config: ThermalConfig,
  boundary: ThermalBoundaryConditions,
  flowLMin: number,
): string {
  validateConfig(config);
  validateBoundary(boundary);
  assertPositiveNumber(flowLMin, "flowLMin");

  return JSON.stringify({
    schema: "thermal-input-v1",
    mode: "steady",
    networkVersion: config.networkVersion,
    geometryVersion: config.geometryVersion,
    operatingPointVersion: config.operatingPointVersion,
    nodes: NODE_DEFINITIONS.map((node) => ({
      id: node.id,
      heatSourceW: node.heatSourceW,
      heatCapacityJPerK: node.heatCapacityJPerK,
    })),
    resistancesKPerW: THERMAL_RESISTANCES_K_PER_W,
    fluid: {
      id: config.fluidId,
      version: config.fluidVersion,
      densityKgPerM3: config.densityKgPerM3,
      specificHeatJPerKgK: config.specificHeatJPerKgK,
    },
    waterPath: {
      version: config.waterPathVersion,
      uaReferenceWPerK: config.uaReferenceWPerK,
      referenceFlowLMin: config.referenceFlowLMin,
      uaFlowExponent: config.uaFlowExponent,
    },
    boundary: { inletC: boundary.inletC, ambientC: boundary.ambientC },
    flowLMin,
  });
}

/** Solve a dense square system with row partial pivoting; inputs are not mutated. */
export function solveLinearSystemPartialPivot(
  matrix: readonly (readonly number[])[],
  rhs: readonly number[],
): number[] {
  const n = rhs.length;
  if (!Array.isArray(matrix) || matrix.length !== n || n === 0) {
    throw new Error(
      "The linear system must be square, non-empty, and match the RHS length.",
    );
  }
  const a = matrix.map((row, rowIndex) => {
    if (!Array.isArray(row) || row.length !== n) {
      throw new Error(`Matrix row ${rowIndex} must have ${n} columns.`);
    }
    return row.map((value, columnIndex) => {
      assertFiniteNumber(value, `matrix[${rowIndex}][${columnIndex}]`);
      return value;
    });
  });
  const b = rhs.map((value, rowIndex) => {
    assertFiniteNumber(value, `rhs[${rowIndex}]`);
    return value;
  });

  let matrixScale = 0;
  for (const row of a) {
    for (const value of row)
      matrixScale = Math.max(matrixScale, Math.abs(value));
  }
  const pivotTolerance = Number.EPSILON * n * matrixScale;

  for (let column = 0; column < n; column += 1) {
    let pivotRow = column;
    for (let row = column + 1; row < n; row += 1) {
      if (Math.abs(a[row][column]) > Math.abs(a[pivotRow][column]))
        pivotRow = row;
    }
    const pivot = a[pivotRow][column];
    assertFiniteNumber(pivot, `pivot at column ${column}`);
    if (Math.abs(pivot) <= pivotTolerance) {
      throw new Error(`Singular thermal matrix at column ${column}.`);
    }
    if (pivotRow !== column) {
      [a[column], a[pivotRow]] = [a[pivotRow], a[column]];
      [b[column], b[pivotRow]] = [b[pivotRow], b[column]];
    }

    for (let row = column + 1; row < n; row += 1) {
      const factor = a[row][column] / a[column][column];
      a[row][column] = 0;
      for (let nextColumn = column + 1; nextColumn < n; nextColumn += 1) {
        a[row][nextColumn] -= factor * a[column][nextColumn];
        assertFiniteNumber(
          a[row][nextColumn],
          `eliminated matrix[${row}][${nextColumn}]`,
        );
      }
      b[row] -= factor * b[column];
      assertFiniteNumber(b[row], `eliminated rhs[${row}]`);
    }
  }

  const solution = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row -= 1) {
    let value = b[row];
    for (let column = row + 1; column < n; column += 1) {
      value -= a[row][column] * solution[column];
    }
    solution[row] = value / a[row][row];
    assertFiniteNumber(solution[row], `solution[${row}]`);
  }
  return solution;
}

function validateRequest(request: ThermalRequest): {
  config: ThermalConfig;
  boundary: ThermalBoundaryConditions;
} {
  if (typeof request !== "object" || request === null) {
    throw new TypeError("request must be an object.");
  }
  assertNonEmptyString(request.requestId, "requestId");
  assertNonEmptyString(request.caseId, "caseId");
  assertNonEmptyString(request.inputKey, "inputKey");
  if (request.mode !== "steady") {
    throw new Error(`Unsupported request mode: ${String(request.mode)}.`);
  }
  validateConfig(request.sharedConfig);
  const boundary = request.boundary ?? DEFAULT_BOUNDARY_CONDITIONS;
  validateBoundary(boundary);
  assertPositiveNumber(request.flowLMin, "flowLMin");
  return { config: request.sharedConfig, boundary };
}

/** Numerically solve the documented seven-node steady-state heat network. */
export function solveSteady(request: ThermalRequest): ThermalResponse {
  const { config, boundary } = validateRequest(request);
  validateBaseline();

  const heatSources = Object.fromEntries(
    NODE_DEFINITIONS.map((node) => [node.id, node.heatSourceW]),
  ) as NodeHeatSources;
  const conductances = {} as Record<ThermalConductanceId, number>;
  for (const link of THERMAL_LINKS) {
    conductances[link.id] = 1 / link.resistanceKPerW;
  }
  conductances["housing-ambient"] = 1 / AMBIENT_RESISTANCE_K_PER_W;

  const capacityFlowWPerK =
    (config.densityKgPerM3 * config.specificHeatJPerKgK * request.flowLMin) /
    60000;
  assertPositiveNumber(capacityFlowWPerK, "water capacity flow rate G");
  const ua =
    config.uaReferenceWPerK *
    (request.flowLMin / config.referenceFlowLMin) ** config.uaFlowExponent;
  assertPositiveNumber(ua, "water UA");
  const uaOverG = ua / capacityFlowWPerK;
  assertFiniteNumber(uaOverG, "UA/G");
  const waterConductance = -capacityFlowWPerK * Math.expm1(-uaOverG);
  assertPositiveNumber(waterConductance, "water conductance");
  conductances["jacketWall-water"] = waterConductance;

  const totalLossW = NODE_DEFINITIONS.reduce(
    (sum, node) => sum + node.heatSourceW,
    0,
  );
  assertFiniteNumber(totalLossW, "totalLossW");
  const matrix = Array.from({ length: NODE_COUNT }, () =>
    new Array<number>(NODE_COUNT).fill(0),
  );
  const rhs = NODE_DEFINITIONS.map((node) => node.heatSourceW);

  for (const link of THERMAL_LINKS) {
    const a = NODE_INDEX[link.nodeA];
    const b = NODE_INDEX[link.nodeB];
    const conductance = conductances[link.id];
    matrix[a][a] += conductance;
    matrix[b][b] += conductance;
    matrix[a][b] -= conductance;
    matrix[b][a] -= conductance;
  }

  const housingIndex = NODE_INDEX.housing;
  const ambientConductance = conductances["housing-ambient"];
  matrix[housingIndex][housingIndex] += ambientConductance;
  rhs[housingIndex] += ambientConductance * boundary.ambientC;

  const jacketIndex = NODE_INDEX.jacketWall;
  matrix[jacketIndex][jacketIndex] += waterConductance;
  rhs[jacketIndex] += waterConductance * boundary.inletC;

  for (const row of matrix) {
    for (const value of row)
      assertFiniteNumber(value, "thermal matrix coefficient");
  }
  for (const value of rhs) assertFiniteNumber(value, "thermal RHS");

  const initialSolution = solveLinearSystemPartialPivot(matrix, rhs);
  const algebraicResidual = (candidate: readonly number[]) =>
    matrix.map((row, rowIndex) =>
      compensatedSum([
        -rhs[rowIndex],
        ...row.map(
          (coefficient, columnIndex) => coefficient * candidate[columnIndex],
        ),
      ]),
    );
  let solution = initialSolution;
  let bestResidual = Math.max(
    ...algebraicResidual(solution).map((value) => Math.abs(value)),
  );
  // One or two residual-correction passes remove elimination round-off without
  // changing the network, baseline bridge, or engineering temperature readings.
  for (let pass = 0; pass < 3 && bestResidual > 1e-13; pass += 1) {
    const residual = algebraicResidual(solution).map((value) => -value);
    const correction = solveLinearSystemPartialPivot(matrix, residual);
    const candidate = solution.map((value, index) => value + correction[index]);
    const candidateResidual = Math.max(
      ...algebraicResidual(candidate).map((value) => Math.abs(value)),
    );
    if (candidateResidual >= bestResidual) break;
    solution = candidate;
    bestResidual = candidateResidual;
  }
  const nodeTemperatures = Object.fromEntries(
    NODE_DEFINITIONS.map((node, index) => [node.id, solution[index]]),
  ) as NodeTemperatures;
  for (const node of NODE_DEFINITIONS) {
    assertFiniteNumber(nodeTemperatures[node.id], `${node.id} temperature`);
  }

  // Evaluate signed branch powers directly from the solved temperatures.
  const nodalResidualW = NODE_DEFINITIONS.map((node) => node.heatSourceW);
  for (const link of THERMAL_LINKS) {
    const fluxW =
      conductances[link.id] *
      (nodeTemperatures[link.nodeA] - nodeTemperatures[link.nodeB]);
    nodalResidualW[NODE_INDEX[link.nodeA]] -= fluxW;
    nodalResidualW[NODE_INDEX[link.nodeB]] += fluxW;
  }
  const airHeatW =
    conductances["housing-ambient"] *
    (nodeTemperatures.housing - boundary.ambientC);
  const waterHeatW =
    waterConductance * (nodeTemperatures.jacketWall - boundary.inletC);
  nodalResidualW[housingIndex] -= airHeatW;
  nodalResidualW[jacketIndex] -= waterHeatW;

  const residualW = Math.max(...nodalResidualW.map((value) => Math.abs(value)));
  const outletC = boundary.inletC + waterHeatW / capacityFlowWPerK;
  const deltaTK = outletC - boundary.inletC;
  const energyResidualW = totalLossW - waterHeatW - airHeatW;
  const waterSegments = Array.from(
    { length: WATER_SEGMENT_COUNT },
    (_, index) => {
      const fractionUA = (index + 1) / WATER_SEGMENT_COUNT;
      const segmentConductance =
        -capacityFlowWPerK * Math.expm1((-ua * fractionUA) / capacityFlowWPerK);
      return Object.freeze({
        id: `water-segment-${index + 1}`,
        fractionUA,
        temperatureC:
          boundary.inletC +
          (segmentConductance *
            (nodeTemperatures.jacketWall - boundary.inletC)) /
            capacityFlowWPerK,
      });
    },
  );

  const scalars = [
    airHeatW,
    waterHeatW,
    outletC,
    deltaTK,
    residualW,
    energyResidualW,
    ...waterSegments.map((segment) => segment.temperatureC),
  ];
  for (const value of scalars) assertFiniteNumber(value, "steady result");
  const toleranceW =
    RESIDUAL_RELATIVE_TOLERANCE * Math.max(1, Math.abs(totalLossW));
  if (residualW > toleranceW || Math.abs(energyResidualW) > toleranceW) {
    throw new Error(
      `Steady-state solve failed conservation checks (residual ${residualW} W).`,
    );
  }

  const steady: SteadyResult = Object.freeze({
    nodeTemperatures: Object.freeze(nodeTemperatures),
    heatSources: Object.freeze(heatSources),
    conductances: Object.freeze(conductances),
    inletC: boundary.inletC,
    outletC,
    deltaTK,
    waterHeatW,
    airHeatW,
    waterSegments: Object.freeze(waterSegments),
    residualW,
    totalLossW,
  });

  return Object.freeze({
    requestId: request.requestId,
    caseId: request.caseId,
    inputKey: request.inputKey,
    steady,
    diagnostics: Object.freeze({
      converged: true,
      residualW,
      totalLossW,
      waterHeatW,
      airHeatW,
      storageW: 0,
      energyResidualW,
    }),
  });
}

/** Convenience API for default-network steady runs without request bookkeeping. */
export function solveSteadyDirect(
  options: SolveSteadyDirectOptions = {},
): SteadyResult {
  const boundary: ThermalBoundaryConditions = Object.freeze({
    inletC: options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC,
    ambientC: options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC,
    defaultFlowLMin: DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin,
  });
  const flowLMin =
    options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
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

const RATED_HEAT_SOURCES: NodeHeatSources = Object.freeze(
  Object.fromEntries(
    NODE_DEFINITIONS.map((node) => [node.id, node.heatSourceW]),
  ) as NodeHeatSources,
);
const PRE_STEP_HEAT_SOURCES: NodeHeatSources = Object.freeze(
  Object.fromEntries(
    NODE_DEFINITIONS.map((node) => [
      node.id,
      node.heatSourceW * TRANSIENT_PRE_STEP_LOSS_FRACTION,
    ]),
  ) as NodeHeatSources,
);

function heatSourcesAt(timeSeconds: number): NodeHeatSources {
  return timeSeconds < TRANSIENT_LOAD_STEP_SECONDS
    ? PRE_STEP_HEAT_SOURCES
    : RATED_HEAT_SOURCES;
}

function totalHeatSourceW(heatSources: NodeHeatSources): number {
  return NODE_DEFINITIONS.reduce((sum, node) => sum + heatSources[node.id], 0);
}

function evaluateWaterBoundary(
  config: ThermalConfig,
  flowLMin: number,
  inletC: number,
  jacketWallC: number,
): {
  readonly waterHeatW: number;
  readonly outletC: number;
  readonly deltaTK: number;
  readonly waterSegments: readonly WaterSegment[];
} {
  const capacityFlowWPerK =
    (config.densityKgPerM3 * config.specificHeatJPerKgK * flowLMin) / 60000;
  assertPositiveNumber(capacityFlowWPerK, "water capacity flow rate G");
  const ua =
    config.uaReferenceWPerK *
    (flowLMin / config.referenceFlowLMin) ** config.uaFlowExponent;
  assertPositiveNumber(ua, "water UA");
  const waterConductance =
    -capacityFlowWPerK * Math.expm1(-ua / capacityFlowWPerK);
  assertPositiveNumber(waterConductance, "water conductance");

  // Signed extraction: a wall below the inlet temperature gives negative water heat.
  const waterHeatW = waterConductance * (jacketWallC - inletC);
  const outletC = inletC + waterHeatW / capacityFlowWPerK;
  const deltaTK = outletC - inletC;
  const waterSegments = Array.from(
    { length: WATER_SEGMENT_COUNT },
    (_, index) => {
      const fractionUA = (index + 1) / WATER_SEGMENT_COUNT;
      const segmentConductance =
        -capacityFlowWPerK * Math.expm1((-ua * fractionUA) / capacityFlowWPerK);
      return Object.freeze({
        id: `water-segment-${index + 1}`,
        fractionUA,
        temperatureC:
          inletC +
          (segmentConductance * (jacketWallC - inletC)) / capacityFlowWPerK,
      });
    },
  );
  const values = [
    waterHeatW,
    outletC,
    deltaTK,
    ...waterSegments.map((segment) => segment.temperatureC),
  ];
  for (const value of values)
    assertFiniteNumber(value, "transient water result");
  return {
    waterHeatW,
    outletC,
    deltaTK,
    waterSegments: Object.freeze(waterSegments),
  };
}

function nodalResidualWithoutStorage(
  temperatures: NodeTemperatures,
  heatSources: NodeHeatSources,
  ambientC: number,
  waterHeatW: number,
): number[] {
  const linkFluxes = THERMAL_LINKS.map(
    (link) =>
      (temperatures[link.nodeA] - temperatures[link.nodeB]) /
      link.resistanceKPerW,
  );
  const airHeatW =
    (temperatures.housing - ambientC) / AMBIENT_RESISTANCE_K_PER_W;
  return NODE_DEFINITIONS.map((node) => {
    const terms = [heatSources[node.id]];
    THERMAL_LINKS.forEach((link, index) => {
      if (link.nodeA === node.id) terms.push(-linkFluxes[index]);
      if (link.nodeB === node.id) terms.push(linkFluxes[index]);
    });
    if (node.id === "housing") terms.push(-airHeatW);
    if (node.id === "jacketWall") terms.push(-waterHeatW);
    return compensatedSum(terms);
  });
}

/**
 * Integrate the seven solid nodes explicitly. Every step evaluates all signed
 * heat flows at the old state, then updates all nodes together. The coolant has
 * no storage. Frame zero has no preceding interval; it reports the initial
 * forward derivative as storage power so the initial point-power balance is
 * still explicit and conserved.
 */
export function solveTransientDirect(
  options: SolveTransientDirectOptions = {},
): TransientResult {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options must be an object.");
  }
  validateBaseline();

  const flowLMin =
    options.flowLMin ?? DEFAULT_BOUNDARY_CONDITIONS.defaultFlowLMin;
  const inletC = options.inletC ?? DEFAULT_BOUNDARY_CONDITIONS.inletC;
  const ambientC = options.ambientC ?? DEFAULT_BOUNDARY_CONDITIONS.ambientC;
  const dtSeconds = options.dtSeconds ?? TRANSIENT_DEFAULT_DT_SECONDS;
  const initialSolidC =
    options.initialSolidC ?? TRANSIENT_DEFAULT_INITIAL_SOLID_C;
  assertPositiveNumber(flowLMin, "flowLMin");
  assertFiniteNumber(inletC, "inletC");
  assertFiniteNumber(ambientC, "ambientC");
  assertFiniteNumber(dtSeconds, "dtSeconds");
  if (!TRANSIENT_SUPPORTED_DT_SECONDS.includes(dtSeconds)) {
    throw new RangeError("dtSeconds must be either 0.25 or 0.5.");
  }
  assertFiniteNumber(initialSolidC, "initialSolidC");

  const stepCount = TRANSIENT_DURATION_SECONDS / dtSeconds;
  if (!Number.isInteger(stepCount)) {
    throw new RangeError("dtSeconds must divide the 1800 s duration exactly.");
  }

  const initialTemperatures: NodeTemperatures = Object.freeze(
    Object.fromEntries(
      NODE_DEFINITIONS.map((node) => [node.id, initialSolidC]),
    ) as NodeTemperatures,
  );
  const initialHeatSources = heatSourcesAt(0);
  const initialWater = evaluateWaterBoundary(
    DEFAULT_THERMAL_CONFIG,
    flowLMin,
    inletC,
    initialSolidC,
  );
  const initialResidual = nodalResidualWithoutStorage(
    initialTemperatures,
    initialHeatSources,
    ambientC,
    initialWater.waterHeatW,
  );
  const frames: ThermalFrame[] = [
    Object.freeze({
      timeSeconds: 0,
      nodeTemperatures: initialTemperatures,
      heatSources: initialHeatSources,
      inletC,
      outletC: initialWater.outletC,
      deltaTK: initialWater.deltaTK,
      waterHeatW: initialWater.waterHeatW,
      airHeatW: (initialSolidC - ambientC) / AMBIENT_RESISTANCE_K_PER_W,
      storageW: compensatedSum(initialResidual),
      nodeStorageW: Object.freeze(
        Object.fromEntries(
          NODE_DEFINITIONS.map((node, index) => [
            node.id,
            initialResidual[index],
          ]),
        ) as NodeHeatSources,
      ),
      residualW: 0,
      waterSegments: initialWater.waterSegments,
    }),
  ];

  let temperatures = initialTemperatures;
  let inputJ = 0;
  let waterJ = 0;
  let airJ = 0;

  for (let step = 1; step <= stepCount; step += 1) {
    const oldTemperatures = temperatures;
    const timeSeconds = step * dtSeconds;
    // The frame at 600 s still reports the preceding 60% step. The 100% source
    // first acts on the interval from 600 s to 600 s + dt.
    const heatSources = heatSourcesAt(timeSeconds - dtSeconds);
    const totalLossW = totalHeatSourceW(heatSources);
    const water = evaluateWaterBoundary(
      DEFAULT_THERMAL_CONFIG,
      flowLMin,
      inletC,
      oldTemperatures.jacketWall,
    );
    const airHeatW =
      (oldTemperatures.housing - ambientC) / AMBIENT_RESISTANCE_K_PER_W;
    const netPowerW = nodalResidualWithoutStorage(
      oldTemperatures,
      heatSources,
      ambientC,
      water.waterHeatW,
    );
    const nextTemperatures = Object.fromEntries(
      NODE_DEFINITIONS.map((node, index) => {
        const temperatureC =
          oldTemperatures[node.id] +
          (dtSeconds * netPowerW[index]) / node.heatCapacityJPerK;
        assertFiniteNumber(temperatureC, `${node.id} transient temperature`);
        return [node.id, temperatureC];
      }),
    ) as NodeTemperatures;

    let storageW = 0;
    const nodalStorageW: number[] = [];
    const residualW = NODE_DEFINITIONS.map((node, index) => {
      const storageAtNodeW =
        (node.heatCapacityJPerK *
          (nextTemperatures[node.id] - oldTemperatures[node.id])) /
        dtSeconds;
      nodalStorageW.push(storageAtNodeW);
      return netPowerW[index] - storageAtNodeW;
    });
    storageW = compensatedSum(nodalStorageW);
    const nodeStorageW = Object.freeze(
      Object.fromEntries(
        NODE_DEFINITIONS.map((node, index) => [node.id, nodalStorageW[index]]),
      ) as NodeHeatSources,
    );
    const maxResidualW = Math.max(...residualW.map((value) => Math.abs(value)));
    const toleranceW =
      RESIDUAL_RELATIVE_TOLERANCE * Math.max(1, Math.abs(totalLossW));
    assertFiniteNumber(storageW, "transient storage power");
    assertFiniteNumber(maxResidualW, "transient nodal residual");
    if (maxResidualW > toleranceW) {
      throw new Error(
        `Transient step failed conservation checks at ${timeSeconds} s.`,
      );
    }

    const energyResidualW = totalLossW - water.waterHeatW - airHeatW - storageW;
    assertFiniteNumber(energyResidualW, "transient energy residual");
    if (Math.abs(energyResidualW) > toleranceW) {
      throw new Error(`Transient energy check failed at ${timeSeconds} s.`);
    }
    inputJ += totalLossW * dtSeconds;
    waterJ += water.waterHeatW * dtSeconds;
    airJ += airHeatW * dtSeconds;

    frames.push(
      Object.freeze({
        timeSeconds,
        nodeTemperatures: Object.freeze(nextTemperatures),
        heatSources,
        inletC,
        outletC: water.outletC,
        deltaTK: water.deltaTK,
        waterHeatW: water.waterHeatW,
        airHeatW,
        storageW,
        nodeStorageW,
        residualW: maxResidualW,
        waterSegments: water.waterSegments,
      }),
    );
    temperatures = nextTemperatures;
  }

  const storageJ = NODE_DEFINITIONS.reduce(
    (sum, node) =>
      sum + node.heatCapacityJPerK * (temperatures[node.id] - initialSolidC),
    0,
  );
  const residualJ = inputJ - waterJ - airJ - storageJ;
  const relativeResidual = Math.abs(residualJ) / inputJ;
  const energyValues = [
    inputJ,
    waterJ,
    airJ,
    storageJ,
    residualJ,
    relativeResidual,
  ];
  for (const value of energyValues)
    assertFiniteNumber(value, "transient energy result");

  return Object.freeze({
    dtSeconds,
    durationSeconds: TRANSIENT_DURATION_SECONDS,
    frameCount: frames.length,
    frames: Object.freeze(frames),
    energy: Object.freeze({
      inputJ,
      waterJ,
      airJ,
      storageJ,
      residualJ,
      relativeResidual,
    }),
  });
}
