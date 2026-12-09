import { describe, expect, it } from "vitest";
import { computeRescueScenarios } from "../../src/ui/RescueChallenge";

describe("arcade EV steep-climb rescue challenge physics", () => {
  const outcomes = computeRescueScenarios();

  it("starts in a genuine >200 °C overheat crisis above the 155 °C F-class redline", () => {
    expect(outcomes.crisis.hotspotC).toBeGreaterThan(200);
    expect(outcomes.crisis.safe).toBe(false);
  });

  it("proves cranking external water flow 6.25x (4 -> 25 L/min) drops <15 °C and still burns >45 °C over limit", () => {
    expect(outcomes.max_flow.flowLMin).toBe(25);
    expect(outcomes.max_flow.dropK).toBeGreaterThan(1);
    expect(outcomes.max_flow.dropK).toBeLessThan(15);
    expect(outcomes.max_flow.hotspotC).toBeGreaterThan(200);
    expect(outcomes.max_flow.safe).toBe(false);
  });

  it("proves unblocking internal slot conduction (potting) or direct oil-spray drops >65 °C to safety", () => {
    expect(outcomes.potting.dropK).toBeGreaterThan(65);
    expect(outcomes.potting.hotspotC).toBeLessThan(155);
    expect(outcomes.potting.safe).toBe(true);

    expect(outcomes.oil_spray.dropK).toBeGreaterThan(65);
    expect(outcomes.oil_spray.hotspotC).toBeLessThan(155);
    expect(outcomes.oil_spray.safe).toBe(true);
  });
});
