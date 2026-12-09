import { describe, expect, it } from "vitest";
import {
  calibrationDraftForReset,
  DEFAULT_CALIBRATION_DRAFT,
} from "../../src/ui/calibrationState";

describe("calibration draft reset", () => {
  it("clears edited temperatures and messages only when resetToken changes", () => {
    const edited = {
      measuredWinding: "180",
      measuredYoke: "90",
      message: "反标定失败",
    };
    expect(calibrationDraftForReset(2, 2, edited)).toBe(edited);
    expect(calibrationDraftForReset(2, 3, edited)).toEqual(
      DEFAULT_CALIBRATION_DRAFT,
    );
  });
});
