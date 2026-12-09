import { describe, expect, it } from "vitest";
import {
  coolantShortLabel,
  MODEL_BASIS_LABEL,
  outerDiameterPhysicsNotice,
} from "../../src/ui/parameterGuidance";
import { DEFAULT_GEOMETRY } from "../../src/viewer/geometry";

describe("parameter guidance", () => {
  it("keeps coolant state visible in the collapsed waterway summary", () => {
    expect(coolantShortLabel("water")).toBe("纯水");
    expect(coolantShortLabel("dowtherm_sr1_50")).toBe("50%乙二醇");
  });

  it("explains outer-diameter growth only when inner diameter and slot depth stay fixed", () => {
    expect(outerDiameterPhysicsNotice(DEFAULT_GEOMETRY)).toBeUndefined();
    expect(
      outerDiameterPhysicsNotice({
        ...DEFAULT_GEOMETRY,
        statorOuterDiameterMm: 200,
      }),
    ).toBe(
      "定子外径增大使轭部增厚：轭部铁耗增加且径向导热路径变长，故绕组温度略升",
    );
    expect(
      outerDiameterPhysicsNotice({
        ...DEFAULT_GEOMETRY,
        statorOuterDiameterMm: 200,
        statorInnerDiameterMm: 120,
      }),
    ).toBeUndefined();
    expect(MODEL_BASIS_LABEL).toContain("SPM");
  });
});
