import type { ThermalSnapshot } from "../thermal/types";
import type { HydraulicResult } from "../thermal/hydraulics";

export function resolveEffectiveUaWK(
  calibratedValue: number | undefined,
  snapshot: ThermalSnapshot,
  hydraulics: HydraulicResult,
): number {
  const frameValue = (snapshot as { effectiveUaWK?: number }).effectiveUaWK;
  return calibratedValue ?? frameValue ?? hydraulics.uaWK;
}
