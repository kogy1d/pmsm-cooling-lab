import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
  solveEngineeringTransient,
} from "../../src/thermal/engineeringModel";
import { resolveEffectiveUaWK } from "../../src/ui/effectiveUa";

describe("effective UA display consistency", () => {
  it("carries the same calibrated UA on every engineering transient frame", () => {
    const config = {
      ...DEFAULT_ENGINEERING_CONFIG,
      coolantId: "dowtherm_sr1_50" as const,
      materials: {
        ...DEFAULT_ENGINEERING_CONFIG.materials,
        insulationId: "epoxy_potted" as const,
      },
    };
    const steady = solveEngineeringSteady({ config });
    const transient = solveEngineeringTransient({ config });
    expect(transient.effectiveUaWK).toBe(steady.effectiveUaWK);
    for (const frame of transient.frames) {
      expect(frame.effectiveUaWK).toBe(steady.effectiveUaWK);
    }
  });

  it("prefers the calibrated prop, then the frame value, then theoretical UA", () => {
    const steady = solveEngineeringSteady({
      config: { ...DEFAULT_ENGINEERING_CONFIG, coolantId: "dowtherm_sr1_50" },
    });
    expect(resolveEffectiveUaWK(123.4, steady, steady.hydraulics)).toBe(123.4);
    expect(resolveEffectiveUaWK(undefined, steady, steady.hydraulics)).toBe(
      steady.effectiveUaWK,
    );
    expect(
      resolveEffectiveUaWK(
        undefined,
        { ...steady, effectiveUaWK: undefined },
        steady.hydraulics,
      ),
    ).toBe(steady.hydraulics.uaWK);
  });
});
