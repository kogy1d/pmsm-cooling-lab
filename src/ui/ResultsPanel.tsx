import { useEffect, useRef, useState } from "react";
import { temperatureToCss, colorScaleGradientCss } from "../thermal/colorScale";
import type { EngineeringEnvelopeResult } from "../thermal/envelope";
import type { InsulationLedger } from "../thermal/insulationLedger";
import { InsulationLedgerCard } from "./InsulationLedgerCard";
import type { ThermalConductances } from "../thermal/types";
import type {
  BoundaryConditions,
  ElectricalConfig,
  MotorGeometry,
} from "../viewer/geometry";
import ThermalNetworkDiagram from "./ThermalNetworkDiagram";
import { resolveEffectiveUaWK } from "./effectiveUa";
import { AnimatedNumber } from "./AnimatedNumber";
import {
  computeEndWindingDynamics,
  estimateEndWindingHotspotC,
  type EngineeringConfig,
} from "../thermal/engineeringModel";
import type { HydraulicResult } from "../thermal/hydraulics";
import { INSULATIONS, MAGNETS } from "../thermal/materials";
import {
  PART_LABELS,
  SOLID_PART_IDS,
  type MotorPartId,
} from "../viewer/geometry";
import {
  formatSimulationTime,
  snapshotTotalLoss,
  type CaseId,
  type ExperimentMode,
  type ResultMode,
  type ThermalSnapshot,
} from "./experiment";
import {
  canSuggestInsulationUpgrade,
  getHealthVerdict,
  microwaveAnalogy,
} from "./health";
import {
  computeThermalBreakdown,
  coolantLossMechanismLabel,
} from "./thermalBreakdown";

interface ResultsPanelProps {
  snapshotA?: ThermalSnapshot;
  snapshotB?: ThermalSnapshot;
  thermalAvailable: boolean;
  hydraulics?: HydraulicResult;
  engineering: EngineeringConfig;
  modelLabel: "baseline" | "engineering";
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  boundaries: BoundaryConditions;
  colorMaxC: 125 | 180;
  onColorMaxChange: (value: 125 | 180) => void;
  envelope?: EngineeringEnvelopeResult;
  conductances?: ThermalConductances;
  effectiveUaWK?: number;
  insulationLimitC?: number;
  insulationLedger?: InsulationLedger;
  lockFClassLimit?: boolean;
  resultView: "guide" | "engineering";
  onResultViewChange: (view: "guide" | "engineering") => void;
  pendingA: boolean;
  pendingB: boolean;
  errorMessage?: string;
  previewReason?: string;
  experimentMode: ExperimentMode;
  resultMode: ResultMode;
  activeCase: CaseId;
  flowA: number;
  flowB: number;
  frameIndex: number;
  selectedPart: MotorPartId;
  onSelectPart: (part: MotorPartId) => void;
  onActiveCase: (caseId: CaseId) => void;
  onMaxFlow: () => void;
  onUpgradeEpoxy: () => void;
  onInspectBottleneck: () => void;
  onShowQSweep: () => void;
  onOpenValidation: () => void;
  onRestore: () => void;
}

const PART_NOTES: Record<string, string> = {
  winding: "铜耗热源",
  statorTeeth: "槽绝缘上游节点",
  statorYoke: "定子导热节点",
  rotorIron: "气隙热路节点",
  magnet: "永磁体代表温度",
  housing: "向环境散热",
  jacketWall: "冷却液边界节点",
};

const TERM_HELP = {
  reynolds: "Re 雷诺数：比较水流惯性力与黏性力，用来判断层流、过渡流或湍流。",
  effectiveUa:
    "有效 UA：水路每秒每 1 K 温差能搬走的热功率，数值越大表示外部散热越强。",
  hcj: "Hcj 保留比：高温后磁钢抵抗不可逆退磁能力相对 20 ℃ 时的剩余比例。",
  boiling:
    "过冷沸腾裕度：当前液体温度距离开始沸腾还差多少 K；越接近 0 越容易产生气泡。",
  sigma:
    "3σ 敏感度：把材料、配合和电阻波动按统计学 Worst-case 放大后，热点可能增加多少 K。",
  s1: "S1 持续电流：电机可以长时间连续运行而不触发绝缘或磁钢温度红线的相电流上限。",
  loc: "LOC 断水生存：冷却液完全失效后，模型预测还能维持安全运行的时间，仅用于风险初筛。",
} as const;

export function TemperatureLegend({
  available,
  maximumC = 125,
}: {
  available: boolean;
  maximumC?: 125 | 180;
}) {
  return (
    <div className={`temperature-legend ${available ? "" : "disabled"}`}>
      <div className="legend-heading">
        <span>热网络部件温度估算</span>
        <span>℃</span>
      </div>
      <div
        className="legend-gradient"
        style={{ background: colorScaleGradientCss(maximumC) }}
      />
      <div className="legend-ticks">
        <span>25</span>
        <span>55</span>
        <span>85</span>
        <span>{maximumC}</span>
      </div>
      {!available && <p>预览态不使用温度色标；恢复默认配对后可重新计算。</p>}
    </div>
  );
}

function CaseCard({
  caseId,
  label,
  flow,
  snapshot,
  pending,
  active,
  onSelect,
}: {
  caseId: "A" | "B";
  label: string;
  flow: number;
  snapshot?: ThermalSnapshot;
  pending: boolean;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      className={`ab-result-card ${active ? "active" : ""} ${caseId.toLowerCase()}`}
      onClick={onSelect}
    >
      <span className="ab-card-title">
        <b>{caseId}</b>
        {label}
        <i>{pending ? "计算中" : active ? "着色中" : ""}</i>
      </span>
      <span className="ab-card-flow">
        {flow.toFixed(1)} <small>L/min</small>
      </span>
      {snapshot ? (
        <>
          <strong className="ab-winding">
            {snapshot.nodeTemperatures.winding.toFixed(1)}
            <small> ℃</small>
          </strong>
          <span className="ab-rise">
            较入口 {snapshot.inletC.toFixed(1)} ℃ +
            {(snapshot.nodeTemperatures.winding - snapshot.inletC).toFixed(1)} K
          </span>
          <span className="ab-card-metrics">
            <span>
              出口 <b>{snapshot.outletC.toFixed(1)} ℃</b>
            </span>
            <span>
              ΔT <b>{snapshot.deltaTK.toFixed(1)} K</b>
            </span>
            <span>
              取热 <b>{snapshot.waterHeatW.toFixed(2)} W</b>
            </span>
          </span>
        </>
      ) : (
        <span className="ab-calculating">
          {pending ? "正在求解当前流量…" : "等待有效结果"}
        </span>
      )}
    </button>
  );
}

function EnvelopeCards({ envelope }: { envelope?: EngineeringEnvelopeResult }) {
  if (!envelope)
    return <div className="envelope-loading">工程初筛包络正在计算…</div>;
  return (
    <div className="envelope-cards">
      <div className="envelope-basis">
        评估基准：1.0× 额定连续（S1 稳态）工况
      </div>
      <div className="envelope-card">
        <span>达标最小流量</span>
        <strong
          className={
            envelope.flow.status === "unsolvableByFlow" ? "danger-text" : ""
          }
        >
          {envelope.flow.status === "unsolvableByFlow"
            ? "水路无解 (>25 L/min)"
            : `${envelope.flow.minimumLMin.toFixed(2)} L/min`}
        </strong>
        <small
          className={
            envelope.flow.status === "unsolvableByFlow" ? "danger-text" : ""
          }
        >
          {envelope.flow.status === "unsolvableByFlow"
            ? `卡在内部槽绝缘/接触热阻 · 超温 ${envelope.flow.overTemperatureK.toFixed(1)} K`
            : "热点与磁钢双判据通过"}
        </small>
      </div>
      <div className="envelope-card">
        <span>最高允许入口</span>
        <strong>{envelope.maximumInletC.toFixed(1)} ℃</strong>
        <small>当前流量下进水安全上限</small>
      </div>
      <div className="envelope-card">
        <span className="term-help" title={TERM_HELP.s1} tabIndex={0}>
          S1 持续电流
        </span>
        <strong>{envelope.maximumS1CurrentA.toFixed(1)} A</strong>
        <small>长时热平衡不超红线极值</small>
      </div>
      <div className="envelope-card">
        <span className="term-help" title={TERM_HELP.loc} tabIndex={0}>
          LOC 断水生存
        </span>
        <strong>{envelope.coolantLoss.survivalSeconds.toFixed(0)} s</strong>
        <small>
          100% 负载 ·{" "}
          {coolantLossMechanismLabel(envelope.coolantLoss.mechanism)} · 保命{" "}
          {envelope.coolantLoss.limpCurrentFor180SA.toFixed(1)} A
        </small>
      </div>
      <div className="envelope-card">
        <span className="term-help" title={TERM_HELP.boiling} tabIndex={0}>
          过冷沸腾裕度
        </span>
        <strong>{envelope.boiling.subcoolingK.toFixed(1)} K</strong>
        <small>
          饱和 {envelope.boiling.saturationC.toFixed(1)} ℃ · 壁温{" "}
          {envelope.boiling.peakWallC.toFixed(1)} ℃
        </small>
      </div>
      <div className="envelope-card">
        <span>3σ 最坏热点</span>
        <strong>{envelope.tolerance.worstHotspotC.toFixed(1)} ℃</strong>
        <small>
          不可逆去磁裕度{" "}
          {envelope.tolerance.irreversibleDemagnetizationMarginC.toFixed(1)} K
        </small>
      </div>
      <div className="envelope-wide">
        <span>峰值过载冷态 / 热态</span>
        <div>
          {envelope.overload.map((item) => (
            <b key={item.multiplier}>
              {item.multiplier.toFixed(1)}× · {item.coldSeconds.toFixed(0)} /{" "}
              {item.hotSeconds.toFixed(0)} s
            </b>
          ))}
        </div>
      </div>
      <div className="envelope-wide">
        <span>改善手段热点收益</span>
        <div>
          {envelope.improvements.map((item) => (
            <b key={item.action}>
              {item.action} · {item.hotspotReductionK.toFixed(1)} K
            </b>
          ))}
        </div>
      </div>
      <div className="envelope-wide">
        <span className="term-help" title={TERM_HELP.sigma} tabIndex={0}>
          3σ 敏感度排序
        </span>
        <div>
          {envelope.tolerance.sensitivities.map((item) => (
            <b key={item.factor}>
              {item.factor} · +{item.hotspotIncreaseK.toFixed(1)} K
            </b>
          ))}
        </div>
      </div>
    </div>
  );
}

function HealthBanner({
  minMargin,
  insulationMargin,
  magnetMargin,
  flowLMin,
  conventionalInsulation,
  insulationLedger,
  lockFClassLimit,
  onMaxFlow,
  onUpgradeEpoxy,
}: {
  minMargin: number;
  insulationMargin: number;
  magnetMargin: number;
  flowLMin: number;
  conventionalInsulation: boolean;
  insulationLedger?: InsulationLedger;
  lockFClassLimit?: boolean;
  onMaxFlow: () => void;
  onUpgradeEpoxy: () => void;
}) {
  const verdict = getHealthVerdict({
    minMargin,
    insulationMargin,
    magnetMargin,
    flowLMin,
  });
  const previousLevelRef = useRef(verdict.level);
  const [shimmering, setShimmering] = useState(false);

  useEffect(() => {
    const recovered =
      previousLevelRef.current !== "healthy" && verdict.level === "healthy";

    previousLevelRef.current = verdict.level;
    if (!recovered) return;

    setShimmering(true);
    const timeout = window.setTimeout(() => setShimmering(false), 760);
    return () => window.clearTimeout(timeout);
  }, [verdict.level]);

  return (
    <div
      className={`health-verdict ${verdict.level}${shimmering ? " just-healed" : ""}`}
      data-testid="health-verdict-banner"
      data-level={verdict.level}
    >
      <strong>{verdict.title}</strong>
      <p>{verdict.detail}</p>
      {verdict.level === "danger" && flowLMin < 20 && (
        <div className="rescue-actions">
          <button onClick={onMaxFlow}>试着把水开到最大 (25 L/min)？</button>
          {conventionalInsulation && (
            <button className="rescue-primary" onClick={onUpgradeEpoxy}>
              槽内环氧真空灌封（排空气隙）
            </button>
          )}
        </div>
      )}
      {verdict.level === "danger" &&
        flowLMin >= 20 &&
        conventionalInsulation && (
          <div className="rescue-actions">
            <button className="rescue-primary" onClick={onUpgradeEpoxy}>
              槽内环氧真空灌封（排空气隙）
            </button>
          </div>
        )}
      {verdict.level === "warning" && conventionalInsulation && (
        <div className="rescue-actions">
          <button className="rescue-primary" onClick={onUpgradeEpoxy}>
            升级环氧导热灌封
          </button>
        </div>
      )}
      {insulationLedger && (
        <InsulationLedgerCard
          ledger={insulationLedger}
          locked={lockFClassLimit}
          compact
        />
      )}
    </div>
  );
}

export default function ResultsPanel({
  snapshotA,
  snapshotB,
  thermalAvailable,
  hydraulics,
  engineering,
  modelLabel,
  geometry,
  electrical,
  boundaries,
  colorMaxC,
  onColorMaxChange,
  envelope,
  conductances,
  effectiveUaWK,
  insulationLimitC,
  insulationLedger,
  lockFClassLimit = false,
  resultView,
  onResultViewChange,
  pendingA,
  pendingB,
  errorMessage,
  previewReason,
  experimentMode,
  resultMode,
  activeCase,
  flowA,
  flowB,
  frameIndex,
  selectedPart,
  onSelectPart,
  onActiveCase,
  onMaxFlow,
  onUpgradeEpoxy,
  onInspectBottleneck,
  onShowQSweep,
  onOpenValidation,
  onRestore,
}: ResultsPanelProps) {
  const [showSources, setShowSources] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => {
    if (resultView === "engineering") setDetailsOpen(true);
  }, [resultView]);
  const snapshot =
    experimentMode === "ab"
      ? activeCase === "A"
        ? snapshotA
        : snapshotB
      : snapshotA;
  const pending =
    experimentMode === "ab"
      ? activeCase === "A"
        ? pendingA
        : pendingB
      : pendingA;
  const selectedTemperature = snapshot
    ? selectedPart === "coolant"
      ? (snapshot.inletC + snapshot.outletC) / 2
      : selectedPart === "shaft"
        ? undefined
        : snapshot.nodeTemperatures[selectedPart]
    : undefined;

  if (!thermalAvailable) {
    return (
      <aside className="results-panel panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">THERMAL RESULT</span>
            <h2>温度结果</h2>
          </div>
          <span className="pill preview-pill">仅预览</span>
        </div>
        <div className="preview-result">
          <div className="preview-symbol" aria-hidden="true">
            ◇
          </div>
          <h3>当前输入没有有效结果</h3>
          <p>{previewReason ?? "请检查流量、材料、水道和损耗输入。"}</p>
          <p>非法输入不会覆盖上一次有效工程结果。</p>
          <button className="primary-button full-width" onClick={onRestore}>
            恢复默认教学算例
          </button>
        </div>
        <TemperatureLegend available={false} />
        <div className="model-note">
          <strong>当前保留的能力</strong>
          <p>
            仍可旋转、缩放、平移、正视、切换中段横剖和爆炸图；部件标识与几何预览保持可用。
          </p>
        </div>
      </aside>
    );
  }

  if (!snapshot) {
    return (
      <aside className="results-panel panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">THERMAL RESULT</span>
            <h2>{experimentMode === "ab" ? "A/B 结果" : "热结果"}</h2>
          </div>
          <span className="pill calculating-pill">
            <i />
            {pending ? "计算中" : "无有效结果"}
          </span>
        </div>
        <div className="calculating-state">
          <div className="loading-ring" />
          <h3>{pending ? "正在计算当前流量" : "当前输入没有有效结果"}</h3>
          <p>
            {errorMessage ??
              "稳态与 3601 帧瞬态正在 Web Worker 中求解；过期响应会被拒绝。"}
          </p>
        </div>
        <TemperatureLegend available={false} />
      </aside>
    );
  }

  const totalLossW = snapshotTotalLoss(snapshot);
  const storageW = "storageW" in snapshot ? snapshot.storageW : 0;
  const resultTitle =
    resultMode === "steady"
      ? "独立额定稳态"
      : `${experimentMode === "ab" ? activeCase : "单工况"} · ${formatSimulationTime(frameIndex)}`;
  const engineeringFields = snapshot as {
    windingLossW?: number;
    endWindingHotspotC?: number;
    shaftHeatW?: number;
    axialProfile?: import("../thermal/types").AxialThermalProfile;
  };
  const windingLossW =
    engineeringFields.windingLossW ?? snapshot.heatSources.winding;
  const hotspotC =
    engineeringFields.endWindingHotspotC ??
    estimateEndWindingHotspotC(
      snapshot.nodeTemperatures.winding,
      windingLossW,
      engineering.materials,
    );
  const insulationLimit =
    insulationLimitC ??
    INSULATIONS[engineering.materials.insulationId].ratedTempC;
  const magnetDefinition = MAGNETS[engineering.materials.magnetId];
  const insulationMargin = insulationLimit - hotspotC;
  const magnetMargin =
    magnetDefinition.ratedTempC - snapshot.nodeTemperatures.magnet;
  const hcjMargin =
    1 + magnetDefinition.alphaHcjPerK * (snapshot.nodeTemperatures.magnet - 20);
  const endDynamics = computeEndWindingDynamics(engineering.materials);
  const thermalBreakdown =
    resultMode === "steady"
      ? computeThermalBreakdown(snapshot, hotspotC)
      : undefined;

  return (
    <aside className="results-panel panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">THERMAL RESULT</span>
          <h2>
            {experimentMode === "ab"
              ? "A/B 对比结果"
              : resultMode === "steady"
                ? "稳态结果"
                : "瞬态结果"}
          </h2>
        </div>
        <span
          className={`pill ${pending ? "calculating-pill" : "success-pill"}`}
        >
          {pending ? (
            <>
              <i />
              计算中
            </>
          ) : (
            <>
              <span className="status-dot ok" />
              {resultMode === "steady"
                ? "方程已收敛（残差 < 1e-12 W）"
                : "帧已同步"}
            </>
          )}
        </span>
      </div>
      <button
        type="button"
        className="validation-entry"
        onClick={onOpenValidation}
      >
        📐 模型验证与误差边界
        <span>5 项实时复算 →</span>
      </button>

      <HealthBanner
        minMargin={Math.min(insulationMargin, magnetMargin)}
        insulationMargin={insulationMargin}
        magnetMargin={magnetMargin}
        flowLMin={hydraulics?.flowLMin ?? flowB}
        conventionalInsulation={canSuggestInsulationUpgrade(
          engineering.materials.insulationId,
        )}
        insulationLedger={insulationLedger}
        lockFClassLimit={lockFClassLimit}
        onMaxFlow={onMaxFlow}
        onUpgradeEpoxy={onUpgradeEpoxy}
      />
      <div className="result-view-bar">
        <div
          className="result-view-toggle"
          role="tablist"
          aria-label="结果视图"
        >
          <button
            role="tab"
            aria-selected={resultView === "guide"}
            className={resultView === "guide" ? "active" : ""}
            onClick={() => onResultViewChange("guide")}
          >
            教学导览
          </button>
          <button
            role="tab"
            aria-selected={resultView === "engineering"}
            className={resultView === "engineering" ? "active" : ""}
            onClick={() => onResultViewChange("engineering")}
          >
            工程初筛
          </button>
        </div>
        <div className="color-range-toggle" aria-label="温度色标量程">
          <button
            className={colorMaxC === 125 ? "active" : ""}
            onClick={() => onColorMaxChange(125)}
          >
            25–125 ℃
          </button>
          <button
            className={colorMaxC === 180 ? "active" : ""}
            onClick={() => onColorMaxChange(180)}
          >
            25–180 ℃
          </button>
        </div>
      </div>
      {resultView === "engineering" && <EnvelopeCards envelope={envelope} />}
      {errorMessage && <div className="inline-warning">{errorMessage}</div>}
      <div className={`engineering-status ${modelLabel}`}>
        <span>
          {modelLabel === "engineering"
            ? "一阶物理缩放推演"
            : "教学基准直通 · 零漂移"}
        </span>
        <small>
          {engineering.lossMode === "inferred"
            ? "电气推算损耗"
            : engineering.lossMode === "fem_map"
              ? "Maxwell 电磁损耗表插值"
              : "手动五节点损耗"}{" "}
          · {engineering.pumpId === "manual" ? "恒流" : "P–Q 工作点"}
        </small>
      </div>

      {experimentMode === "ab" ? (
        <div className="ab-results-grid">
          <CaseCard
            caseId="A"
            label="低流量"
            flow={flowA}
            snapshot={snapshotA}
            pending={pendingA}
            active={activeCase === "A"}
            onSelect={() => onActiveCase("A")}
          />
          <CaseCard
            caseId="B"
            label="可调流量"
            flow={flowB}
            snapshot={snapshotB}
            pending={pendingB}
            active={activeCase === "B"}
            onSelect={() => onActiveCase("B")}
          />
        </div>
      ) : (
        <div className="hero-result">
          <div className="hero-label">
            <span>绕组代表温度</span>
            <button onClick={() => onSelectPart("winding")}>查看部件</button>
          </div>
          <AnimatedNumber value={snapshot.nodeTemperatures.winding}>
            {(animatedWinding) => (
              <div className="hero-value">
                {animatedWinding.toFixed(1)}
                <span>℃</span>
              </div>
            )}
          </AnimatedNumber>
          <div className="hero-caption">
            较入口水温高{" "}
            <strong>
              {(snapshot.nodeTemperatures.winding - snapshot.inletC).toFixed(1)}{" "}
              K
            </strong>
          </div>
        </div>
      )}

      <div className="active-result-label">
        <span>当前着色 / 部件读数</span>
        <strong>{resultTitle}</strong>
      </div>

      <div className="engineering-metrics">
        <div className="hotspot-card">
          <span>端部绕组热点峰值</span>
          <AnimatedNumber value={hotspotC}>
            {(animatedHotspot) => (
              <strong>
                {animatedHotspot.toFixed(1)}
                <small> ℃</small>
              </strong>
            )}
          </AnimatedNumber>
          <small>
            槽内均温 {snapshot.nodeTemperatures.winding.toFixed(1)} ℃ · 铜耗{" "}
            {windingLossW.toFixed(1)} W · τ{" "}
            {endDynamics.timeConstantS.toFixed(1)} s
          </small>
        </div>
        <div className={`margin-card ${insulationMargin < 0 ? "danger" : ""}`}>
          <span>绝缘耐温裕度</span>
          <strong>
            {insulationMargin.toFixed(1)}
            <small> K</small>
          </strong>
          <small>
            {INSULATIONS[engineering.materials.insulationId].label} ·{" "}
            {insulationLimit} ℃
          </small>
          <i className="safety-bar">
            <b
              style={{
                width: `${Math.max(0, Math.min(100, (insulationMargin / insulationLimit) * 100))}%`,
              }}
            />
          </i>
        </div>
        <div className={`margin-card ${magnetMargin < 0 ? "danger" : ""}`}>
          <span>磁钢退磁裕度</span>
          <strong>
            {magnetMargin.toFixed(1)}
            <small> K</small>
          </strong>
          <small className="term-help" title={TERM_HELP.hcj} tabIndex={0}>
            Hcj 保留比 {(hcjMargin * 100).toFixed(1)}%
          </small>
          <i className="safety-bar">
            <b
              style={{
                width: `${Math.max(0, Math.min(100, (magnetMargin / magnetDefinition.ratedTempC) * 100))}%`,
              }}
            />
          </i>
        </div>
      </div>

      {engineeringFields.axialProfile && (
        <div className="axial-skew-card" data-testid="axial-skew-card">
          <div className="axial-skew-header">
            <strong>前后端轴向偏温 & 轴承生热</strong>
            <span className="axial-skew-badge">
              轴向温差 +{engineeringFields.axialProfile.axialSkewK.toFixed(1)} K
            </span>
          </div>
          <div className="axial-skew-ends">
            <div className="axial-end cool">
              <span>非驱动端 NDE（进液侧）</span>
              <strong>
                {engineeringFields.axialProfile.nonDriveEndHotspotC.toFixed(1)}{" "}
                ℃
              </strong>
            </div>
            <div className="axial-arrow" aria-hidden="true">
              →
            </div>
            <div
              className={`axial-end warm ${
                engineeringFields.axialProfile.driveEndHotspotC >
                insulationLimit
                  ? "danger"
                  : ""
              }`}
            >
              <span>驱动端 DE（出液+负载侧）</span>
              <strong>
                {engineeringFields.axialProfile.driveEndHotspotC.toFixed(1)} ℃
              </strong>
            </div>
          </div>
          <div className="axial-skew-footer">
            <span>
              高速轴承摩擦生热{" "}
              <b>
                {engineeringFields.axialProfile.bearingFrictionW.toFixed(1)} W
              </b>
            </span>
            {(engineeringFields.shaftHeatW ?? 0) > 0.1 && (
              <span className="shaft-cooling-tag">
                ❄ 空心轴直抽转子{" "}
                <b>{(engineeringFields.shaftHeatW ?? 0).toFixed(1)} W</b>
              </span>
            )}
          </div>
          {engineeringFields.axialProfile.driveEndHotspotC > insulationLimit &&
            hotspotC <= insulationLimit && (
              <p className="axial-skew-warning">
                ⚠️ 平均热点仍在红线内，但驱动端局部已达{" "}
                {engineeringFields.axialProfile.driveEndHotspotC.toFixed(1)} ℃
                超过 {insulationLimit} ℃！
              </p>
            )}
        </div>
      )}

      {thermalBreakdown && (
        <div className="thermal-breakdown">
          <div className="section-heading">
            <h3>温升瓶颈瀑布拆解</h3>
            <span>
              进水 → 端部热点 · {thermalBreakdown.totalRiseK.toFixed(1)} K
            </span>
          </div>
          <div className="thermal-drop-bar">
            {thermalBreakdown.segments.map((segment) => {
              const internal =
                segment.id === "insulation" || segment.id === "end";
              return (
                <button
                  type="button"
                  key={segment.id}
                  className="thermal-drop-segment"
                  disabled={!internal}
                  onClick={internal ? onInspectBottleneck : undefined}
                  aria-label={
                    internal
                      ? `查看内部导热瓶颈：${segment.label}`
                      : segment.label
                  }
                  style={{
                    width: `${segment.share * 100}%`,
                    background: segment.color,
                  }}
                  title={`${internal ? "内部导热 · " : ""}${segment.label}：${segment.temperatureDropK.toFixed(1)} K · ${(segment.share * 100).toFixed(1)}%`}
                />
              );
            })}
          </div>
          <div className="thermal-drop-legend">
            {thermalBreakdown.segments.map((segment) => (
              <span key={segment.id}>
                <i style={{ background: segment.color }} />
                {segment.label}
              </span>
            ))}
          </div>
          <p
            className={
              thermalBreakdown.internalShare >= 0.5
                ? "bottleneck-note danger-text"
                : "bottleneck-note"
            }
          >
            最大短板：{thermalBreakdown.bottleneckLabel}占总温升{" "}
            {(thermalBreakdown.internalShare >= 0.5
              ? thermalBreakdown.internalShare * 100
              : Math.max(
                  ...thermalBreakdown.segments.map((segment) => segment.share),
                ) * 100
            ).toFixed(0)}
            %
            {thermalBreakdown.internalShare >= 0.5
              ? " — 这就是单靠加大水流降不下温的原因"
              : ""}
          </p>
          <button
            type="button"
            className="q-sweep-shortcut"
            onClick={onShowQSweep}
          >
            📈 查看流量–压降拐点曲线 →
          </button>
        </div>
      )}

      <div className="energy-check">
        <div>
          <span>热源</span>
          <strong>{totalLossW.toFixed(1)} W</strong>
        </div>
        <div>
          <span>固体储热</span>
          <strong>{storageW.toFixed(1)} W</strong>
        </div>
        <div>
          <span>点功率残差</span>
          <strong>{Math.abs(snapshot.residualW).toExponential(1)} W</strong>
        </div>
      </div>
      <p className="power-analogy">{microwaveAnalogy(snapshot.waterHeatW)}</p>

      <button
        type="button"
        className="engineering-details-toggle"
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((value) => !value)}
      >
        {detailsOpen
          ? "▴ 收起水力与七节点工程明细"
          : "▾ 展开水力与七节点工程明细"}
      </button>
      {detailsOpen && (
        <div className="engineering-details">
          {hydraulics && (
            <div className="hydraulic-grid">
              <div>
                <span>流速</span>
                <strong>{hydraulics.velocityMs.toFixed(2)} m/s</strong>
              </div>
              <div>
                <span
                  className="term-help"
                  title={TERM_HELP.reynolds}
                  tabIndex={0}
                >
                  Re
                </span>
                <strong>{hydraulics.reynolds.toFixed(0)}</strong>
              </div>
              <div>
                <span>压降</span>
                <strong>{hydraulics.pressureDropKPa.toFixed(2)} kPa</strong>
              </div>
              <div>
                <span>水泵功</span>
                <strong>{hydraulics.pumpPowerW.toFixed(1)} W</strong>
              </div>
              <div title={TERM_HELP.effectiveUa}>
                <span className="term-help" tabIndex={0}>
                  有效 UA
                </span>
                <strong>
                  {resolveEffectiveUaWK(
                    effectiveUaWK,
                    snapshot,
                    hydraulics,
                  ).toFixed(1)}{" "}
                  W/K
                </strong>
              </div>
              <div>
                <span>液容</span>
                <strong>{hydraulics.residenceVolumeL.toFixed(3)} L</strong>
              </div>
            </div>
          )}

          <div className="metric-grid">
            <div className="metric-card cyan">
              <span>出口水温</span>
              <strong>
                {snapshot.outletC.toFixed(1)}
                <small> ℃</small>
              </strong>
            </div>
            <div className="metric-card blue">
              <span>水温升</span>
              <strong>
                {snapshot.deltaTK.toFixed(1)}
                <small> K</small>
              </strong>
            </div>
            <div className="metric-card warm">
              <span>冷却液取热</span>
              <strong>
                {snapshot.waterHeatW.toFixed(2)}
                <small> W</small>
              </strong>
            </div>
            <div className="metric-card neutral">
              <span>空气散热</span>
              <strong>
                {snapshot.airHeatW.toFixed(2)}
                <small> W</small>
              </strong>
            </div>
          </div>

          <div className="section-heading">
            <h3>七节点部件温度</h3>
            <span>点击联动三维</span>
          </div>
          <div className="part-list">
            {SOLID_PART_IDS.map((part) => {
              const temperature = snapshot.nodeTemperatures[part];
              const position = Math.max(
                0,
                Math.min(100, ((temperature - 25) / 100) * 100),
              );
              return (
                <button
                  key={part}
                  className={`part-row ${selectedPart === part ? "selected" : ""}`}
                  onClick={() => onSelectPart(part)}
                >
                  <span className="part-name">{PART_LABELS[part]}</span>
                  <span className="part-bar">
                    <i
                      style={{
                        left: `${position}%`,
                        background: temperatureToCss(temperature, colorMaxC),
                      }}
                    />
                  </span>
                  <strong>{temperature.toFixed(1)} ℃</strong>
                </button>
              );
            })}
            <button
              className={`part-row ${selectedPart === "coolant" ? "selected" : ""}`}
              onClick={() => onSelectPart("coolant")}
            >
              <span className="part-name">冷却液平均</span>
              <span className="part-note">可见水路代表值</span>
              <strong>
                {((snapshot.inletC + snapshot.outletC) / 2).toFixed(1)} ℃
              </strong>
            </button>
          </div>

          <div className="selected-detail">
            <span>当前选中</span>
            <strong>
              {PART_LABELS[selectedPart]}
              {selectedTemperature !== undefined
                ? ` · ${selectedTemperature.toFixed(1)} ℃`
                : ""}
            </strong>
            <small>
              {PART_NOTES[selectedPart] ??
                (selectedPart === "coolant"
                  ? engineering.waterway.topology === "axial_serpentine"
                    ? `沿轴向折返水道（${engineering.waterway.parallelPaths} 支路）分段估算`
                    : `沿螺旋水道（${engineering.waterway.parallelPaths} 支路）分段估算`
                  : "结构部件，不单独赋热节点")}
            </small>
          </div>

          {selectedPart === "winding" && (
            <div className="heat-path">
              <span>主散热路径</span>
              <div>
                <b>绕组</b>
                <i>→</i>
                <b>定子齿</b>
                <i>→</i>
                <b>定子轭</b>
                <i>→</i>
                <b>水套壁</b>
                <i>→</i>
                <b>冷却液</b>
              </div>
            </div>
          )}

          <TemperatureLegend available maximumC={colorMaxC} />

          <div className="water-segments">
            <div className="section-heading">
              <h3>可见水路分段</h3>
              <span>入口 → 出口</span>
            </div>
            <div className="segment-row">
              {snapshot.waterSegments.map((segment) => (
                <button
                  key={segment.id}
                  className={selectedPart === "coolant" ? "active" : ""}
                  onClick={() => onSelectPart("coolant")}
                  title={`累计 UA ${(segment.fractionUA * 100).toFixed(0)}%`}
                >
                  <span>{Math.round(segment.fractionUA * 100)}%</span>
                  <strong>{segment.temperatureC.toFixed(1)}°</strong>
                </button>
              ))}
            </div>
          </div>

          <button
            className="source-toggle"
            onClick={() => setShowSources((value) => !value)}
            aria-expanded={showSources}
          >
            {showSources ? "收起物性与模型依据" : "查看物性来源与适用边界"}
          </button>
          {showSources && (
            <div className="source-content">
              <p>
                七节点热阻—热容网络；0.5 s 显式前向欧拉，0–600 s 为 60%
                热源，600 s 起为额定热源。额定稳态独立求解，1800 s
                帧仍标为瞬态。
              </p>
              <p>
                水物性参考 35 ℃：ρ = 994 kg/m³，cₚ = 4180 J/(kg·K)。来源：
                <a
                  href="https://iapws.org/technical-guidance/release/LiquidWater"
                  target="_blank"
                  rel="noreferrer"
                >
                  IAPWS 液态水物性
                </a>
                。工程入口 5–85 ℃ 使用变物性线性插值。
              </p>
              <p>
                默认教学桥接使用 UA = 190 × (Q/4)^0.6 W/K；进阶配置以默认水力 UA
                归一化，并统一使用沿程指数水侧导纳。
              </p>
              <p>
                纯水与 DOWTHERM SR-1 50% 乙二醇使用 5–95 ℃
                变物性表；螺旋/轴向折返槽按 Re、Nu、UA 与局部阻力计算，水泵按
                P–Q 曲线联立工作点。
              </p>
              <p>
                直通、蛇形、并联等额外通道模板仍未标定，不参与压降排名。色标支持
                25–125 / 25–180 ℃；结果属于一阶工程推演，不用于实机安全判断。
              </p>
              <ThermalNetworkDiagram
                snapshot={snapshot}
                conductances={conductances}
                effectiveUaWK={effectiveUaWK}
                colorMaxC={colorMaxC}
              />
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
