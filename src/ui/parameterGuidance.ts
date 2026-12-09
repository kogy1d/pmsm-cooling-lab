import type { CoolantId } from "../thermal/coolantProps";
import { DEFAULT_GEOMETRY, type MotorGeometry } from "../viewer/geometry";

export const MODEL_BASIS_LABEL = "内转子表贴式永磁（SPM）基准构型";

export function coolantShortLabel(coolantId: CoolantId): string {
  return coolantId === "dowtherm_sr1_50" ? "50%乙二醇" : "纯水";
}

export function outerDiameterPhysicsNotice(
  geometry: MotorGeometry,
): string | undefined {
  const onlyOuterDiameterChanged =
    geometry.statorOuterDiameterMm > DEFAULT_GEOMETRY.statorOuterDiameterMm &&
    geometry.statorInnerDiameterMm === DEFAULT_GEOMETRY.statorInnerDiameterMm &&
    geometry.slotDepthMm === DEFAULT_GEOMETRY.slotDepthMm;
  return onlyOuterDiameterChanged
    ? "定子外径增大使轭部增厚：轭部铁耗增加且径向导热路径变长，故绕组温度略升"
    : undefined;
}
