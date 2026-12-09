import type { CoolantId } from "../thermal/coolantProps";
import type { RotorTopology } from "../thermal/engineeringModel";
import { DEFAULT_GEOMETRY, type MotorGeometry } from "../viewer/geometry";

export const MODEL_BASIS_LABEL = "内转子表贴式永磁（SPM）基准构型";

export function rotorBasisLabel(rotorTopology: RotorTopology = "spm"): string {
  return rotorTopology === "ipm_v"
    ? "内转子车规内置 V 型永磁（IPM）磁路构型"
    : MODEL_BASIS_LABEL;
}

export function coolantShortLabel(coolantId: CoolantId): string {
  if (coolantId === "atf_oil") return "ATF导热油";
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
