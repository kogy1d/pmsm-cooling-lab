import { resolveOperatingHydraulics, solveEngineeringSteadySummary, type EngineeringConfig } from "./engineeringModel";
import type { CoolantId } from "./coolantProps";
import { ThermalInputError } from "./errors";
import type { HydraulicResult, PumpId } from "./hydraulics";
import { INSULATIONS, WIRE_DEFINITIONS, type InsulationId, type WireType } from "./materials";
import { computeGeometryElectricalScaling } from "./scaling";
import type { ElectricalConfig, MotorGeometry } from "../viewer/geometry";
export type SchemeCategory = "lowest-cost" | "balanced" | "max-margin" | "rescue";
export interface SchemeOptimizationInput {
  geometry: MotorGeometry; electrical: ElectricalConfig; baseConfig: EngineeringConfig; coolantId: CoolantId; inletC: number; ambientC: number; insulationLimitC?: number;
}
export interface CoolingScheme {
  id: string; category: SchemeCategory; label: string; config: EngineeringConfig; flowLMin: number; hotspotC: number; magnetC: number; insulationMarginK: number;
  magnetMarginK: number; pumpPowerW: number; processCostScore: number; engineeringCost: number; costStars: number; safe: boolean; violationK: number;
}
export interface SchemeOptimizationResult { candidates: CoolingScheme[]; recommendations: CoolingScheme[]; allFailed: boolean; elapsedMs: number; }
const WIRE_TYPES: readonly WireType[] = ["round_wire", "hairpin_flat"];
const INSULATION_IDS: readonly InsulationId[] = ["nomex_varnish", "pi_drip", "epoxy_potted", "silicone_potted"];
const PUMPS: readonly Exclude<PumpId, "manual">[] = ["pump_40w", "pump_80w", "pump_150w"];
const WATERWAYS: ReadonlyArray<{ topology: "helix" | "axial_serpentine"; parallelPaths: 1 | 2 }> = [
  { topology: "helix", parallelPaths: 1 },
  { topology: "axial_serpentine", parallelPaths: 2 },
];
const PROCESS_COSTS: Readonly<Record<InsulationId, number>> = {
  nomex_varnish: 1, pi_drip: 1.2, epoxy_potted: 1.8, silicone_potted: 2.1,
}; const SAFETY_MARGIN_K = 8; const compareCost = (a: CoolingScheme, b: CoolingScheme) => a.engineeringCost - b.engineeringCost || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function nearestMedian(candidates: CoolingScheme[], selected: Set<string>): CoolingScheme | undefined {
  const ordered = [...candidates].sort(compareCost); const available = ordered.filter((c) => !selected.has(c.id)); if (available.length === 0) return undefined;
  const mid = Math.floor(ordered.length / 2);
  const median = ordered.length % 2 === 0 ? (ordered[mid - 1].engineeringCost + ordered[mid].engineeringCost) * 0.5 : ordered[mid].engineeringCost;
  return available.reduce((best, cand) => {
    const d = Math.abs(cand.engineeringCost - median), bd = Math.abs(best.engineeringCost - median); return d < bd || (d === bd && compareCost(cand, best) < 0) ? cand : best;
  });
}
export function recommendCoolingSchemes(input: SchemeOptimizationInput): SchemeOptimizationResult {
  const startedAt = performance.now();
  if (input.insulationLimitC !== undefined && (!Number.isFinite(input.insulationLimitC) || input.insulationLimitC <= 0)) {
    throw new ThermalInputError("insulationLimitC 必须为有限正温度。");
  }
  const hydCache = new Map<string, { flowLMin: number; hydraulics: HydraulicResult }>();
  for (const ww of WATERWAYS) {
    for (const pumpId of PUMPS) {
      const cfg: EngineeringConfig = {
        ...input.baseConfig,
        waterway: { ...input.baseConfig.waterway, topology: ww.topology, parallelPaths: ww.parallelPaths },
        coolantId: input.coolantId,
        pumpId,
      }; hydCache.set(`${ww.topology}-${pumpId}`, resolveOperatingHydraulics(input.geometry, cfg, input.inletC, 4));
    }
  }
  const candidates: CoolingScheme[] = []; let validatedOnce = false;
  for (const wireType of WIRE_TYPES) {
    for (const insulationId of INSULATION_IDS) {
      const materials = { ...input.baseConfig.materials, wireType, insulationId };
      const precomputedScaling = computeGeometryElectricalScaling({ geometry: input.geometry, electrical: input.electrical, materials });
      const processCostScore = PROCESS_COSTS[insulationId] + (WIRE_DEFINITIONS[wireType].hairpin ? 0.8 : 0);
      for (const ww of WATERWAYS) {
        const pathLabel = ww.topology === "helix" ? "螺旋单路" : "轴向双路"; const waterway = { ...input.baseConfig.waterway, topology: ww.topology, parallelPaths: ww.parallelPaths };
        for (const pumpId of PUMPS) {
          const config: EngineeringConfig = {
            ...input.baseConfig,
            materials,
            waterway,
            coolantId: input.coolantId,
            pumpId,
          }; const precomputedHydraulics = hydCache.get(`${ww.topology}-${pumpId}`)!;
          const result = solveEngineeringSteadySummary({
            geometry: input.geometry,
            electrical: input.electrical,
            config,
            inletC: input.inletC,
            ambientC: input.ambientC,
            precomputedHydraulics,
            precomputedScaling,
            skipValidation: validatedOnce,
          }); validatedOnce = true; const hotspotC = result.endWindingHotspotC;
          const insulationMarginK = (input.insulationLimitC ?? INSULATIONS[insulationId].ratedTempC) - hotspotC; const magnetMarginK = result.magnetMarginC;
          const pumpPowerW = result.hydraulics.pumpPowerW;
          candidates.push({
            id: `${wireType}-${insulationId}-${ww.topology}-p${ww.parallelPaths}-${pumpId}`,
            category: "balanced",
            label: `${WIRE_DEFINITIONS[wireType].label} · ${INSULATIONS[insulationId].label} · ${pathLabel} · ${pumpId.replace("pump_", "").replace("w", " W")}`,
            config,
            flowLMin: result.hydraulics.flowLMin,
            hotspotC,
            magnetC: result.magnetC,
            insulationMarginK,
            magnetMarginK,
            pumpPowerW,
            processCostScore,
            engineeringCost: processCostScore * 100 + pumpPowerW,
            costStars: 1,
            safe: insulationMarginK >= SAFETY_MARGIN_K && magnetMarginK >= SAFETY_MARGIN_K,
            violationK: Math.max(0, SAFETY_MARGIN_K - insulationMarginK, SAFETY_MARGIN_K - magnetMarginK),
          });
        }
      }
    }
  }
  const safe = candidates.filter((c) => c.safe).sort(compareCost); const ref = safe.length > 0 ? safe : candidates;
  const minCost = Math.min(...ref.map((c) => c.engineeringCost)); const maxCost = Math.max(...ref.map((c) => c.engineeringCost));
  for (const c of candidates) { c.costStars = maxCost === minCost ? 3 : Math.max(1, Math.min(5, 1 + Math.round((4 * (c.engineeringCost - minCost)) / (maxCost - minCost)))); }
  let recommendations: CoolingScheme[];
  if (safe.length === 0) {
    recommendations = candidates.filter((c) => !c.safe).sort((a, b) => a.violationK - b.violationK || compareCost(a, b)).slice(0, 3)
      .map((c) => ({ ...c, category: "rescue", label: "抢救组合" }));
  } else {
    const selected = new Set<string>(); recommendations = [];
    const add = (cand: CoolingScheme | undefined, category: SchemeCategory, label: string) => {
      if (!cand || selected.has(cand.id)) return; selected.add(cand.id); recommendations.push({ ...cand, category, label });
    }; add(safe[0], "lowest-cost", "最低成本");
    const pref = safe.find((c) => !selected.has(c.id) && c.config.materials.wireType === "hairpin_flat" && c.config.materials.insulationId === "epoxy_potted" && c.config.pumpId === "pump_80w" && c.config.waterway.topology === "axial_serpentine");
    add(pref ?? nearestMedian(safe, selected), "balanced", "均衡推荐");
    const maxM = safe.filter((c) => !selected.has(c.id)).sort((a, b) => Math.min(b.insulationMarginK, b.magnetMarginK) - Math.min(a.insulationMarginK, a.magnetMarginK) || compareCost(a, b))[0];
    add(maxM, "max-margin", "最大安全余量");
  }
  return { candidates, recommendations, allFailed: safe.length === 0, elapsedMs: performance.now() - startedAt };
}
