import { describe, expect, it } from "vitest";
import {
  solveEngineeringSteady,
  solveEngineeringTransient,
} from "../../src/thermal/engineeringModel";
import {
  clipSegmentToNode,
  computeEdgeHeatFlowW,
  NETWORK_NODE_HEIGHT,
  NETWORK_NODE_WIDTH,
  thermalEdgeStrokeWidth,
} from "../../src/ui/ThermalNetworkDiagram";

describe("thermal network diagram geometry and power", () => {
  it("clips both line ends four pixels outside the 124 by 64 node rectangles", () => {
    const source = clipSegmentToNode([70, 55], [250, 55], [70, 55]);
    const target = clipSegmentToNode([250, 55], [70, 55], [250, 55]);
    expect(source.start[0]).toBeCloseTo(70 + NETWORK_NODE_WIDTH / 2 + 4, 8);
    expect(target.start[0]).toBeCloseTo(250 - NETWORK_NODE_WIDTH / 2 - 4, 8);

    const diagonal = clipSegmentToNode([250, 205], [610, 55], [250, 205]);
    const offsetX = Math.abs(diagonal.start[0] - 250);
    const offsetY = Math.abs(diagonal.start[1] - 205);
    expect(offsetX).toBeLessThanOrEqual(NETWORK_NODE_WIDTH / 2 + 4 + 1e-8);
    expect(offsetY).toBeLessThanOrEqual(NETWORK_NODE_HEIGHT / 2 + 4 + 1e-8);
    expect(Math.max(offsetX, offsetY)).toBeCloseTo(
      offsetX > offsetY
        ? NETWORK_NODE_WIDTH / 2 + 4
        : NETWORK_NODE_HEIGHT / 2 + 4,
      8,
    );
  });

  it("uses real water and air heat rejection for boundary edges", () => {
    const steady = solveEngineeringSteady();
    const meanCoolantC = (steady.inletC + steady.outletC) / 2;
    expect(
      computeEdgeHeatFlowW(
        "jacketWall-water",
        steady.nodeTemperatures.jacketWall,
        meanCoolantC,
        steady,
        steady.conductances,
        steady.effectiveUaWK,
      ),
    ).toBe(steady.waterHeatW);
    expect(
      computeEdgeHeatFlowW(
        "housing-ambient",
        steady.nodeTemperatures.housing,
        undefined,
        steady,
        steady.conductances,
        steady.effectiveUaWK,
      ),
    ).toBe(steady.airHeatW);
  });

  it("exposes seven per-node transient storage powers that sum to total storage", () => {
    const transient = solveEngineeringTransient();
    for (const frame of [
      transient.frames[0],
      transient.frames[1200],
      transient.frames.at(-1)!,
    ]) {
      expect(Object.keys(frame.nodeStorageW ?? {})).toHaveLength(7);
      const total = Object.values(frame.nodeStorageW ?? {}).reduce(
        (sum, value) => sum + value,
        0,
      );
      expect(total).toBeCloseTo(frame.storageW, 10);
      expect(
        Object.values(frame.nodeStorageW ?? {}).every(Number.isFinite),
      ).toBe(true);
    }
  });

  it("scales edge width from two to eight pixels without exceeding the cap", () => {
    expect(thermalEdgeStrokeWidth(0)).toBe(2);
    expect(thermalEdgeStrokeWidth(180)).toBe(3);
    expect(thermalEdgeStrokeWidth(1080)).toBe(8);
    expect(thermalEdgeStrokeWidth(100_000)).toBe(8);
  });
});
