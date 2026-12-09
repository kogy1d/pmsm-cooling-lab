import { describe, expect, it } from "vitest";
import {
  TOUR_DURATION_S,
  TOUR_STEP_DURATION_S,
  TOUR_STEPS,
  tourStepIndexAt,
} from "../../src/ui/tour";

describe("four-act automatic tour", () => {
  it("defines four 7.5 second acts with the required viewer interactions", () => {
    expect(TOUR_DURATION_S).toBe(30);
    expect(TOUR_STEP_DURATION_S).toBe(7.5);
    expect(TOUR_STEPS).toHaveLength(4);
    expect(TOUR_STEPS.map((step) => step.story)).toEqual([
      "daily",
      "heat",
      undefined,
      undefined,
    ]);
    expect(TOUR_STEPS.map((step) => step.viewerMode)).toEqual([
      "assembled",
      "half",
      "assembled",
      "half",
    ]);
    expect(TOUR_STEPS.map((step) => step.selectedPart)).toEqual([
      "winding",
      "winding",
      "coolant",
      "winding",
    ]);
    expect(TOUR_STEPS[1].inletC).toBe(60);
    expect(TOUR_STEPS[2]).toMatchObject({
      flowLMin: 25,
      manualPump: true,
    });
    expect(TOUR_STEPS[3].epoxyInsulation).toBe(true);
  });

  it("switches acts on the exact 7.5 second boundaries", () => {
    expect(tourStepIndexAt(0)).toBe(0);
    expect(tourStepIndexAt(7.49)).toBe(0);
    expect(tourStepIndexAt(7.5)).toBe(1);
    expect(tourStepIndexAt(15)).toBe(2);
    expect(tourStepIndexAt(22.5)).toBe(3);
    expect(tourStepIndexAt(30)).toBe(3);
  });
});
