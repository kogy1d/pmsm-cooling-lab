import type { MotorPartId } from "../viewer/geometry";
import type { StoryId, StoryViewerMode } from "./stories";

export const TOUR_DURATION_S = 30;
export const TOUR_STEP_DURATION_S = 7.5;

export interface TourStep {
  readonly title: string;
  readonly body: string;
  readonly story?: StoryId;
  readonly viewerMode: StoryViewerMode;
  readonly selectedPart: MotorPartId;
  readonly flowLMin?: number;
  readonly inletC?: number;
  readonly manualPump?: boolean;
  readonly epoxyInsulation?: boolean;
}

export const TOUR_STEPS: readonly TourStep[] = Object.freeze([
  Object.freeze({
    title: "① 基准工况：4.0 L/min 冷却水带走 95% 发热",
    body: "日常高速巡航下端部绕组热点 129.6 ℃，距 F 级绝缘红线仍有 25.4 K 安全余量。",
    story: "daily",
    viewerMode: "assembled",
    selectedPart: "winding",
  }),
  Object.freeze({
    title: "② 故障爆发：酷暑爬坡大电流，绕组飙上红线超温报警！",
    body: "进水升至 60 ℃ 且铜耗激增，常规槽绝缘纸阻碍传热，端部绕组突破安全红线。",
    story: "heat",
    inletC: 60,
    viewerMode: "half",
    selectedPart: "winding",
  }),
  Object.freeze({
    title: "③ 反直觉真相：水流猛增 6 倍拉到 25 L/min，电机依然超温！",
    body: "水套压降暴涨数十倍，但 70% 以上温升卡在定子槽内绝缘层，光靠加大外部水量无解。",
    viewerMode: "assembled",
    selectedPart: "coolant",
    flowLMin: 25,
    manualPump: true,
  }),
  Object.freeze({
    title: "④ 破局处方：换用环氧导热灌封打通内部热阻，热点骤降重回绿灯！",
    body: "打通「铜线→定子齿」导热瓶颈后无需盲目换大水泵即可安全达标——点击左侧「自动寻优」可遍历 48 种量产组合。",
    viewerMode: "half",
    selectedPart: "winding",
    epoxyInsulation: true,
  }),
]);

export function tourStepIndexAt(elapsedSeconds: number): number {
  const elapsed = Math.max(0, Math.min(TOUR_DURATION_S, elapsedSeconds));
  return Math.min(
    TOUR_STEPS.length - 1,
    Math.floor(elapsed / TOUR_STEP_DURATION_S),
  );
}
