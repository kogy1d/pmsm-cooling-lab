import type { MotorPartId } from "./geometry";

export type IsolateMode = "all" | "winding" | "waterway" | "stator" | "rotor";

export const ISOLATE_PARTS = Object.freeze({
  all: [
    "winding",
    "statorTeeth",
    "statorYoke",
    "rotorIron",
    "magnet",
    "shaft",
    "housing",
    "jacketWall",
    "coolant",
  ],
  winding: ["winding"],
  waterway: ["coolant", "jacketWall"],
  stator: ["statorTeeth", "statorYoke"],
  rotor: ["rotorIron", "magnet", "shaft"],
} as const satisfies Readonly<Record<IsolateMode, readonly MotorPartId[]>>);

export function isPartVisibleInIsolate(
  mode: IsolateMode,
  part: MotorPartId,
): boolean {
  const visibleParts: readonly MotorPartId[] = ISOLATE_PARTS[mode];
  return visibleParts.includes(part);
}

export function isolateSelection(mode: IsolateMode): MotorPartId | undefined {
  if (mode === "winding") return "winding";
  if (mode === "waterway") return "coolant";
  if (mode === "stator") return "statorTeeth";
  if (mode === "rotor") return "rotorIron";
  return undefined;
}
