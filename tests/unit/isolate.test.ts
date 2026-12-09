import { describe, expect, it } from "vitest";
import {
  isPartVisibleInIsolate,
  isolateSelection,
  type IsolateMode,
} from "../../src/viewer/isolate";

describe("assembly isolate mode", () => {
  it("shows only the requested assembly parts", () => {
    expect(isPartVisibleInIsolate("all", "housing")).toBe(true);
    expect(isPartVisibleInIsolate("winding", "winding")).toBe(true);
    expect(isPartVisibleInIsolate("winding", "statorTeeth")).toBe(false);
    expect(isPartVisibleInIsolate("waterway", "coolant")).toBe(true);
    expect(isPartVisibleInIsolate("waterway", "jacketWall")).toBe(true);
    expect(isPartVisibleInIsolate("waterway", "housing")).toBe(false);
    expect(isPartVisibleInIsolate("stator", "statorYoke")).toBe(true);
    expect(isPartVisibleInIsolate("stator", "winding")).toBe(false);
    expect(isPartVisibleInIsolate("rotor", "magnet")).toBe(true);
    expect(isPartVisibleInIsolate("rotor", "shaft")).toBe(true);
    expect(isPartVisibleInIsolate("rotor", "statorYoke")).toBe(false);
  });

  it("selects the matching 3D part for every isolate shortcut", () => {
    const expected: Record<IsolateMode, string | undefined> = {
      all: undefined,
      winding: "winding",
      waterway: "coolant",
      stator: "statorTeeth",
      rotor: "rotorIron",
    };
    for (const mode of Object.keys(expected) as IsolateMode[]) {
      expect(isolateSelection(mode)).toBe(expected[mode]);
    }
  });
});
