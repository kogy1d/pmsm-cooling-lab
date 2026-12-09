import type {
  NodeDefinition,
  ThermalBoundaryConditions,
  ThermalConfig,
  ThermalLink,
  ThermalResistanceId,
} from './types';

/** Values transcribed from thermal-baseline.md; do not reorder the nodes. */
export const NODE_DEFINITIONS: readonly NodeDefinition[] = Object.freeze([
  Object.freeze({ id: 'winding', label: '绕组', heatSourceW: 600, heatCapacityJPerK: 1200 }),
  Object.freeze({ id: 'statorTeeth', label: '定子齿', heatSourceW: 200, heatCapacityJPerK: 1800 }),
  Object.freeze({ id: 'statorYoke', label: '定子轭', heatSourceW: 130, heatCapacityJPerK: 3000 }),
  Object.freeze({ id: 'rotorIron', label: '转子铁芯', heatSourceW: 40, heatCapacityJPerK: 2000 }),
  Object.freeze({ id: 'magnet', label: '永磁体', heatSourceW: 30, heatCapacityJPerK: 450 }),
  Object.freeze({ id: 'housing', label: '机壳', heatSourceW: 0, heatCapacityJPerK: 2400 }),
  Object.freeze({ id: 'jacketWall', label: '水套壁', heatSourceW: 0, heatCapacityJPerK: 1500 }),
]);

export const THERMAL_LINKS: readonly ThermalLink[] = Object.freeze([
  Object.freeze({ id: 'winding-statorTeeth', nodeA: 'winding', nodeB: 'statorTeeth', resistanceKPerW: 0.072 }),
  Object.freeze({ id: 'statorTeeth-statorYoke', nodeA: 'statorTeeth', nodeB: 'statorYoke', resistanceKPerW: 0.015 }),
  Object.freeze({ id: 'statorYoke-jacketWall', nodeA: 'statorYoke', nodeB: 'jacketWall', resistanceKPerW: 0.015 }),
  Object.freeze({ id: 'statorTeeth-rotorIron', nodeA: 'statorTeeth', nodeB: 'rotorIron', resistanceKPerW: 0.180 }),
  Object.freeze({ id: 'rotorIron-magnet', nodeA: 'rotorIron', nodeB: 'magnet', resistanceKPerW: 0.140 }),
  Object.freeze({ id: 'statorYoke-housing', nodeA: 'statorYoke', nodeB: 'housing', resistanceKPerW: 0.120 }),
  Object.freeze({ id: 'housing-jacketWall', nodeA: 'housing', nodeB: 'jacketWall', resistanceKPerW: 0.100 }),
]);

export const AMBIENT_RESISTANCE_K_PER_W = 0.4;

export const THERMAL_RESISTANCES_K_PER_W: Readonly<Record<ThermalResistanceId, number>> = Object.freeze({
  'winding-statorTeeth': 0.072,
  'statorTeeth-statorYoke': 0.015,
  'statorYoke-jacketWall': 0.015,
  'statorTeeth-rotorIron': 0.180,
  'rotorIron-magnet': 0.140,
  'statorYoke-housing': 0.120,
  'housing-jacketWall': 0.100,
  'housing-ambient': AMBIENT_RESISTANCE_K_PER_W,
});

export const WATER_SEGMENT_COUNT = 8;

/** The transient teaching case is 60% loss until 600 s, then 100% loss. */
export const TRANSIENT_DURATION_SECONDS = 1800;
export const TRANSIENT_LOAD_STEP_SECONDS = 600;
export const TRANSIENT_PRE_STEP_LOSS_FRACTION = 0.6;
export const TRANSIENT_DEFAULT_DT_SECONDS = 0.5;
export const TRANSIENT_DEFAULT_INITIAL_SOLID_C = 35;
export const TRANSIENT_SUPPORTED_DT_SECONDS: readonly number[] = Object.freeze([0.25, 0.5]);

export const DEFAULT_THERMAL_CONFIG: ThermalConfig = Object.freeze({
  networkVersion: 'teaching-7-node-v1',
  geometryVersion: 'teaching-geometry-v1',
  fluidId: 'water',
  fluidVersion: 'water-35c-default-v1',
  waterPathVersion: 'default-ua-single-path-v1',
  operatingPointVersion: 'rated-1000w-v1',
  densityKgPerM3: 994,
  specificHeatJPerKgK: 4180,
  uaReferenceWPerK: 190,
  referenceFlowLMin: 4,
  uaFlowExponent: 0.6,
});

export const DEFAULT_BOUNDARY_CONDITIONS: ThermalBoundaryConditions = Object.freeze({
  inletC: 35,
  ambientC: 25,
  defaultFlowLMin: 4,
});
