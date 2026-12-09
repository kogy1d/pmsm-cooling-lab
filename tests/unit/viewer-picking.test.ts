import { describe, expect, it } from "vitest";
import { pickHit } from "../../src/viewer/picking";
import type { MotorPartId } from "../../src/viewer/geometry";

function hit(partId: MotorPartId, distance: number) {
  return { object: { userData: { partId } }, distance };
}

describe("assembled motor ray picking", () => {
  it("passes through translucent housing and jacket walls to the nearest internal part", () => {
    const housing = hit("housing", 1);
    const jacket = hit("jacketWall", 2);
    const winding = hit("winding", 3);
    const coolant = hit("coolant", 4);
    expect(
      pickHit([housing, jacket, winding, coolant], "assembled", false),
    ).toBe(winding);
    expect(pickHit([jacket, coolant, winding], "assembled", false)).toBe(
      coolant,
    );
  });

  it("falls back to the nearest outer shell only when no internal part is hit", () => {
    const housing = hit("housing", 1);
    const jacket = hit("jacketWall", 2);
    expect(pickHit([housing, jacket], "assembled", false)).toBe(housing);
    expect(pickHit([jacket, housing], "assembled", false)).toBe(jacket);
    expect(pickHit([], "assembled", false)).toBeUndefined();
  });

  it("uses ordinary ordered picking in exploded and section views", () => {
    const housing = hit("housing", 1);
    const jacket = hit("jacketWall", 2);
    const winding = hit("winding", 3);
    expect(pickHit([housing, jacket, winding], "assembled", true)).toBe(jacket);
    expect(pickHit([housing, jacket, winding], "section", false)).toBe(jacket);
    expect(pickHit([housing, jacket, winding], "half", false)).toBe(jacket);
  });
});
