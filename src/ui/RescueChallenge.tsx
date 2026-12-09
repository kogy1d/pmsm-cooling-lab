import { DEFAULT_ENGINEERING_CONFIG, solveEngineeringSteady, type EngineeringConfig } from "../thermal/engineeringModel";
import { DEFAULT_GEOMETRY } from "../viewer/geometry";
import { STORY_PRESETS } from "./stories";

export type RescueCardId = "crisis" | "max_flow" | "potting" | "oil_spray";

export interface RescueScenarioOutcome {
  readonly id: RescueCardId;
  readonly flowLMin: number;
  readonly engineering: EngineeringConfig;
  readonly hotspotC: number;
  readonly dropK: number;
  readonly safe: boolean;
}

const REDLINE_C = 155;

export function buildRescueConfig(card: RescueCardId): { flowLMin: number; engineering: EngineeringConfig; viewerMode: "assembled" | "section" | "half" } {
  const base = STORY_PRESETS.heat.engineering;
  if (card === "max_flow") {
    return { flowLMin: 25, engineering: { ...base, pumpId: "manual" }, viewerMode: "section" };
  }
  if (card === "potting") {
    return {
      flowLMin: 4,
      engineering: { ...base, materials: { ...base.materials, insulationId: "epoxy_potted" } },
      viewerMode: "section",
    };
  }
  if (card === "oil_spray") {
    return {
      flowLMin: 8,
      engineering: {
        ...base,
        materials: { ...DEFAULT_ENGINEERING_CONFIG.materials, wireType: "hairpin_flat", slotFillFactor: 0.68 },
        rotorTopology: "ipm_v",
        coolingArchitecture: "hybrid_jacket_spray",
        coolantId: "atf_oil",
      },
      viewerMode: "half",
    };
  }
  return { flowLMin: 4, engineering: base, viewerMode: "assembled" };
}

export function computeRescueScenarios(): Readonly<Record<RescueCardId, RescueScenarioOutcome>> {
  const shared = { geometry: DEFAULT_GEOMETRY, electrical: STORY_PRESETS.heat.electrical, inletC: STORY_PRESETS.heat.boundaries.inletC, ambientC: STORY_PRESETS.heat.boundaries.ambientC };
  const crisisCfg = buildRescueConfig("crisis");
  const crisisHot = solveEngineeringSteady({ ...shared, config: crisisCfg.engineering, flowLMin: crisisCfg.flowLMin }).endWindingHotspotC;
  const out = {} as Record<RescueCardId, RescueScenarioOutcome>;
  for (const id of ["crisis", "max_flow", "potting", "oil_spray"] as const) {
    const spec = buildRescueConfig(id);
    const hot = id === "crisis" ? crisisHot : solveEngineeringSteady({ ...shared, config: spec.engineering, flowLMin: spec.flowLMin }).endWindingHotspotC;
    out[id] = { id, flowLMin: spec.flowLMin, engineering: spec.engineering, hotspotC: hot, dropK: crisisHot - hot, safe: hot <= REDLINE_C };
  }
  return out;
}

interface RescueChallengeProps {
  activeCard: RescueCardId;
  outcomes: Readonly<Record<RescueCardId, RescueScenarioOutcome>>;
  liveHotspotC?: number;
  lang: "zh" | "en";
  onSelectCard: (card: RescueCardId) => void;
  onHighlightThroat: () => void;
  onEnterProMode: () => void;
}

export default function RescueChallenge({ activeCard, outcomes, liveHotspotC, lang, onSelectCard, onHighlightThroat, onEnterProMode }: RescueChallengeProps) {
  const en = lang === "en";
  const crisisC = outcomes.crisis.hotspotC;
  const picked = outcomes[activeCard];
  const shownC = liveHotspotC ?? picked.hotspotC;
  const dropK = crisisC - shownC;
  const cards = [
    {
      id: "max_flow" as const,
      icon: "🌊",
      tag: en ? "90% Pick This First" : "90% 的人第一直觉选它",
      title: en ? "Card A · Max Out the Water Pump (×6 Flow)" : "卡牌 A · 把水泵开到最大（水流猛增 6 倍）",
      sub: en ? "Crank external coolant flow from 4 → 25 L/min" : "外部冷却水从 4 狂拉到 25 升/分钟，拼命冲刷外壳",
    },
    {
      id: "potting" as const,
      icon: "🧪",
      tag: en ? "Unblock Inside" : "打通内部隔热层",
      title: en ? "Card B · Fill Coil Gaps with Thermal Gel" : "卡牌 B · 给线圈缝隙灌导热胶（水泵保持原速）",
      sub: en ? "Replace trapped air inside the slot with epoxy potting" : "不动外部水泵，只把线圈和铁芯缝隙里的空气换成导热胶",
    },
    {
      id: "oil_spray" as const,
      icon: "💦",
      tag: en ? "Modern 800V EV Trick" : "特斯拉/比亚迪 800V 大招",
      title: en ? "Card C · Direct Oil Spray on Bare Coils" : "卡牌 C · 换车规扁线 + 直接往铜线上滋冷油",
      sub: en ? "Bypass the slot liner by spraying ATF oil onto coil ends" : "绕过中间隔热纸，用绝缘导热油直接喷淋滚烫的铜线头",
    },
  ];

  return (
    <section className="rescue-banner" data-testid="rescue-challenge">
      <div className="rescue-header">
        <div className="rescue-title-wrap">
          <span className="rescue-pill">{en ? "🎮 30-SECOND INTERACTIVE CHALLENGE" : "🎮 30 秒反直觉闯关 · 点一下立刻剖开 3D 电机"}</span>
          <h1>
            {en
              ? `Summer steep climb! Your EV motor coils just hit ${crisisC.toFixed(1)} °C (burnout limit: 155 °C). Pick ONE card to save it:`
              : `夏日满载爬长坡，你的电动车电机已烧到 ${crisisC.toFixed(1)} ℃！（超过 155 ℃ 就会烧毁）只能出一张牌救命，你选哪张？`}
          </h1>
        </div>
        <div className="rescue-header-actions">
          {activeCard !== "crisis" && (
            <button type="button" className="rescue-reset-btn" onClick={() => onSelectCard("crisis")}>
              {en ? "↺ Reset Overheat" : "↺ 回到过热危机"}
            </button>
          )}
        </div>
      </div>

      <div className="rescue-cards" role="group" aria-label="电机过热抢救卡牌">
        {cards.map((c) => {
          const isPicked = activeCard === c.id;
          const res = outcomes[c.id];
          return (
            <button
              key={c.id}
              type="button"
              data-testid={`rescue-card-${c.id}`}
              className={`rescue-card ${isPicked ? (res.safe ? "picked-pass" : "picked-fail") : ""}`}
              onClick={() => onSelectCard(c.id)}>
              <div className="rescue-card-top">
                <span className="rescue-icon">{c.icon}</span>
                <span className="rescue-tag">{c.tag}</span>
                {isPicked && <b className={`rescue-badge ${res.safe ? "ok" : "fail"}`}>{res.safe ? (en ? "✅ SAVED" : "✅ 抢救成功") : (en ? "❌ BURNED" : "❌ 依然烧毁")}</b>}
              </div>
              <strong>{c.title}</strong>
              <small>{c.sub}</small>
            </button>
          );
        })}
      </div>

      {activeCard !== "crisis" && (
        <div className={`rescue-verdict ${picked.safe ? "pass" : "fail"}`} data-testid="rescue-verdict">
          <div className="rescue-thermo">
            <span>{en ? "Coil Hotspot" : "线圈最高温"}</span>
            <strong>
              {crisisC.toFixed(1)} ℃ → <b>{shownC.toFixed(1)} ℃</b>
            </strong>
            <small>{en ? `Dropped ${dropK.toFixed(1)} °C (Redline 155 °C)` : `降温 ${dropK.toFixed(1)} ℃（安全红线 155 ℃）`}</small>
          </div>
          <p className="rescue-explain">
            {activeCard === "max_flow"
              ? en
                ? `Trap triggered! It's like wearing a thick down jacket inside an air-conditioned room: a 0.3 mm insulating paper sleeve wraps the copper coils and chokes >60% of heat flow. Cranking external water flow 6× only cools the inside by ${dropK.toFixed(1)} °C—still ${Math.max(0, shownC - 155).toFixed(0)} °C over the burnout line!`
                : `踩中最大误区！就像「穿着厚羽绒服吹空调」——铜线圈外面裹着一层 0.3 毫米厚的绝缘纸，它死死堵住了 60% 以上的热量。外面水管开大 6 倍，里面只降了 ${dropK.toFixed(1)} ℃，照样超温 ${Math.max(0, shownC - 155).toFixed(0)} ℃ 烧电机！`
              : activeCard === "potting"
                ? en
                  ? `Saved without even speeding up the pump! Replacing trapped air inside the slot with thermally conductive potting compound is like taking off that down jacket—heat flows smoothly out to the water jacket, dropping ${dropK.toFixed(1)} °C!`
                  : `救活了！水泵甚至一档都没调大，只是把线圈缝隙里隔热的空气换成导热胶，相当于「脱掉了那件羽绒服」，内部热量顺畅流向外壳水道，直接狂降 ${dropK.toFixed(1)} ℃！`
                : en
                  ? `Next-gen EV solution! Since the 0.3 mm slot liner blocks heat, modern 800V traction motors spray cooling oil directly onto the exposed flat-copper coil ends—bypassing the middleman and dropping ${dropK.toFixed(1)} °C!`
                  : `降维通关！既然中间那层 0.3 毫米绝缘纸挡路，现在主流 800V 新能源车干脆把绝缘冷却油直接滋到两侧裸露的扁铜线头上，彻底绕开“中间商”狂降 ${dropK.toFixed(1)} ℃！`}
          </p>
          <div className="rescue-cta-row">
            <button type="button" className="rescue-throat-btn" onClick={onHighlightThroat}>
              {en ? "🔍 Spot the 0.3mm 'Down Jacket' in 3D" : "🔍 在 3D 电机里标出这层 0.3mm“羽绒服”"}
            </button>
            <button type="button" className="rescue-pro-btn" onClick={onEnterProMode}>
              {en ? "🔧 Open Full Engineer Workbench →" : "🔧 想自己改尺寸 / 跑路谱？进工程师专业台 →"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
