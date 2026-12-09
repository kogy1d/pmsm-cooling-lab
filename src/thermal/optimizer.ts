import {
  solveEngineeringSteady,
  type EngineeringConfig,
} from "./engineeringModel";
import type { CoolantId } from "./coolantProps";
import { ThermalInputError } from "./errors";
import type { PumpId } from "./hydraulics";
import {
  INSULATIONS,
  WIRE_DEFINITIONS,
  type InsulationId,
  type WireType,
} from "./materials";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";

export type SchemeCategory =
  "lowest-cost" | "balanced" | "max-margin" | "rescue";

export interface SchemeOptimizationInput {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  baseConfig: EngineeringConfig;
  coolantId: CoolantId;
  inletC: number;
  ambientC: number;
  /** Override every candidate's insulation margin limit without changing its material. */
  insulationLimitC?: number;
}

export interface CoolingScheme {
  id: string;
  category: SchemeCategory;
  label: string;
  config: EngineeringConfig;
  flowLMin: number;
  hotspotC: number;
  magnetC: number;
  insulationMarginK: number;
  magnetMarginK: number;
  pumpPowerW: number;
  processCostScore: number;
  engineeringCost: number;
  costStars: number;
  safe: boolean;
  violationK: number;
}

export interface SchemeOptimizationResult {
  candidates: CoolingScheme[];
  recommendations: CoolingScheme[];
  allFailed: boolean;
  elapsedMs: number;
}

const WIRE_TYPES: readonly WireType[] = ["round_wire", "hairpin_flat"];
const INSULATION_IDS: readonly InsulationId[] = [
  "nomex_varnish",
  "pi_drip",
  "epoxy_potted",
  "silicone_potted",
];
const PUMPS: readonly Exclude<PumpId, "manual">[] = [
  "pump_40w",
  "pump_80w",
  "pump_150w",
];
const WATERWAYS: ReadonlyArray<{
  topology: "helix" | "axial_serpentine";
  parallelPaths: 1 | 2;
}> = [
  { topology: "helix", parallelPaths: 1 },
  { topology: "axial_serpentine", parallelPaths: 2 },
];
const PROCESS_COSTS: Readonly<Record<InsulationId, number>> = {
  nomex_varnish: 1,
  pi_drip: 1.2,
  epoxy_potted: 1.8,
  silicone_potted: 2.1,
};
const SAFETY_MARGIN_K = 8;

function compareCost(a: CoolingScheme, b: CoolingScheme): number {
  return (
    a.engineeringCost - b.engineeringCost ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function normalizeCostStars(
  candidates: CoolingScheme[],
  safe: CoolingScheme[],
): void {
  const reference = safe.length > 0 ? safe : candidates;
  const costs = reference.map((candidate) => candidate.engineeringCost);
  const minimum = Math.min(...costs);
  const maximum = Math.max(...costs);
  for (const candidate of candidates) {
    const normalized =
      maximum === minimum
        ? 3
        : 1 +
          Math.round(
            (4 * (candidate.engineeringCost - minimum)) / (maximum - minimum),
          );
    candidate.costStars = Math.max(1, Math.min(5, normalized));
  }
}

function recommendation(
  candidate: CoolingScheme,
  category: SchemeCategory,
  label: string,
): CoolingScheme {
  return { ...candidate, category, label };
}

function nearestMedian(
  candidates: CoolingScheme[],
  selected: Set<string>,
): CoolingScheme | undefined {
  const ordered = [...candidates].sort(compareCost);
  const available = ordered.filter((candidate) => !selected.has(candidate.id));
  if (available.length === 0) return undefined;
  const middle = Math.floor(ordered.length / 2);
  const median =
    ordered.length % 2 === 0
      ? (ordered[middle - 1].engineeringCost +
          ordered[middle].engineeringCost) /
        2
      : ordered[middle].engineeringCost;
  return available.reduce((closest, candidate) => {
    const distance = Math.abs(candidate.engineeringCost - median);
    const closestDistance = Math.abs(closest.engineeringCost - median);
    return distance < closestDistance ||
      (distance === closestDistance && compareCost(candidate, closest) < 0)
      ? candidate
      : closest;
  });
}

function recommendSafe(safe: CoolingScheme[]): CoolingScheme[] {
  const selected = new Set<string>();
  const recommendations: CoolingScheme[] = [];
  const add = (
    candidate: CoolingScheme | undefined,
    category: SchemeCategory,
    label: string,
  ): void => {
    if (!candidate || selected.has(candidate.id)) return;
    selected.add(candidate.id);
    recommendations.push(recommendation(candidate, category, label));
  };

  add(safe[0], "lowest-cost", "最低成本");

  const preferredBalanced = safe.find(
    (candidate) =>
      !selected.has(candidate.id) &&
      candidate.config.materials.wireType === "hairpin_flat" &&
      candidate.config.materials.insulationId === "epoxy_potted" &&
      candidate.config.pumpId === "pump_80w" &&
      candidate.config.waterway.topology === "axial_serpentine",
  );
  add(
    preferredBalanced ?? nearestMedian(safe, selected),
    "balanced",
    "均衡推荐",
  );

  const maxMargin = safe
    .filter((candidate) => !selected.has(candidate.id))
    .sort(
      (a, b) =>
        Math.min(b.insulationMarginK, b.magnetMarginK) -
          Math.min(a.insulationMarginK, a.magnetMarginK) || compareCost(a, b),
    )[0];
  add(maxMargin, "max-margin", "最大安全余量");

  return recommendations;
}

function recommendRescue(candidates: CoolingScheme[]): CoolingScheme[] {
  return candidates
    .filter((candidate) => !candidate.safe)
    .sort((a, b) => a.violationK - b.violationK || compareCost(a, b))
    .slice(0, 3)
    .map((candidate) => recommendation(candidate, "rescue", "抢救组合"));
}

/** Enumerate the fixed 2 × 4 × 2 × 3 cooling search space without mutating the input. */
export function recommendCoolingSchemes(
  input: SchemeOptimizationInput,
): SchemeOptimizationResult {
  const startedAt = performance.now();
  if (
    input.insulationLimitC !== undefined &&
    (!Number.isFinite(input.insulationLimitC) || input.insulationLimitC <= 0)
  ) {
    throw new ThermalInputError("insulationLimitC 必须为有限正温度。");
  }
  const candidates: CoolingScheme[] = [];

  for (const wireType of WIRE_TYPES) {
    for (const insulationId of INSULATION_IDS) {
      const processCostScore =
        PROCESS_COSTS[insulationId] +
        (WIRE_DEFINITIONS[wireType].hairpin ? 0.8 : 0);
      for (const waterway of WATERWAYS) {
        for (const pumpId of PUMPS) {
          const config: EngineeringConfig = {
            ...input.baseConfig,
            materials: {
              ...input.baseConfig.materials,
              wireType,
              insulationId,
            },
            waterway: {
              ...input.baseConfig.waterway,
              topology: waterway.topology,
              parallelPaths: waterway.parallelPaths,
            },
            coolantId: input.coolantId,
            pumpId,
          };
          const result = solveEngineeringSteady({
            geometry: input.geometry,
            electrical: input.electrical,
            config,
            inletC: input.inletC,
            ambientC: input.ambientC,
          });
          const hotspotC = result.endWindingHotspotC;
          const magnetC = result.nodeTemperatures.magnet;
          const insulationMarginK =
            (input.insulationLimitC ?? INSULATIONS[insulationId].ratedTempC) -
            hotspotC;
          const magnetMarginK = result.magnetMarginC;
          const pumpPowerW = result.hydraulics.pumpPowerW;
          const pathLabel =
            waterway.topology === "helix" ? "螺旋单路" : "轴向双路";
          candidates.push({
            id: `${wireType}-${insulationId}-${waterway.topology}-p${waterway.parallelPaths}-${pumpId}`,
            category: "balanced",
            label: `${WIRE_DEFINITIONS[wireType].label} · ${INSULATIONS[insulationId].label} · ${pathLabel} · ${pumpId.replace("pump_", "").replace("w", " W")}`,
            config,
            flowLMin: result.hydraulics.flowLMin,
            hotspotC,
            magnetC,
            insulationMarginK,
            magnetMarginK,
            pumpPowerW,
            processCostScore,
            engineeringCost: processCostScore * 100 + pumpPowerW,
            costStars: 1,
            safe:
              insulationMarginK >= SAFETY_MARGIN_K &&
              magnetMarginK >= SAFETY_MARGIN_K,
            violationK: Math.max(
              0,
              SAFETY_MARGIN_K - insulationMarginK,
              SAFETY_MARGIN_K - magnetMarginK,
            ),
          });
        }
      }
    }
  }

  const safe = candidates
    .filter((candidate) => candidate.safe)
    .sort(compareCost);
  normalizeCostStars(candidates, safe);
  const allFailed = safe.length === 0;
  if (allFailed) {
    for (const candidate of candidates) candidate.category = "rescue";
  }
  const recommendations = allFailed
    ? recommendRescue(candidates)
    : recommendSafe(safe);

  return {
    candidates,
    recommendations,
    allFailed,
    elapsedMs: Math.max(0, performance.now() - startedAt),
  };
}
