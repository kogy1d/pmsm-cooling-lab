import type { MotorPartId } from "./geometry";

export interface PickHit {
  object: {
    userData: {
      partId?: MotorPartId;
    };
  };
}

export function pickHit<T extends PickHit>(
  hits: readonly T[],
  viewMode: "assembled" | "section" | "half",
  exploded: boolean,
): T | undefined {
  if (viewMode === "assembled" && !exploded) {
    const internal = hits.find((hit) => {
      const partId = hit.object.userData.partId;
      return (
        partId !== undefined && partId !== "housing" && partId !== "jacketWall"
      );
    });
    if (internal) return internal;
    return (
      hits.find((hit) => {
        const partId = hit.object.userData.partId;
        return partId === "jacketWall" || partId === "housing";
      }) ?? hits[0]
    );
  }

  return (
    hits.find((hit) => hit.object.userData.partId !== "housing") ?? hits[0]
  );
}
