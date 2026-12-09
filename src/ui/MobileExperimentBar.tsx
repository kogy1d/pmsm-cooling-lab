import type { ExperimentMode, ThermalSnapshot } from "./experiment";
import type { CaseId } from "./experiment";

interface MobileExperimentBarProps {
  snapshot?: ThermalSnapshot;
  hotspotC?: number;
  experimentMode: ExperimentMode;
  activeCase: CaseId;
  flowA: number;
  flowB: number;
  activeFlow: number;
  onExperimentModeChange: (mode: ExperimentMode) => void;
  onActiveCase: (caseId: CaseId) => void;
  onFlowChange: (flowLMin: number) => void;
}

export default function MobileExperimentBar({
  snapshot,
  hotspotC,
  experimentMode,
  activeCase,
  flowA,
  flowB,
  activeFlow,
  onExperimentModeChange,
  onActiveCase,
  onFlowChange,
}: MobileExperimentBarProps) {
  const compare = experimentMode === "ab";
  return (
    <section className="mobile-experiment-bar" aria-label="三维页内嵌快速实验">
      <div className="mobile-experiment-metrics">
        <span>
          热点温度
          <b>{hotspotC === undefined ? "—" : `${hotspotC.toFixed(1)} ℃`}</b>
        </span>
        <span>
          出水 (ΔT)
          <b>
            {snapshot
              ? `${snapshot.outletC.toFixed(1)} ℃ (${snapshot.deltaTK.toFixed(1)} K)`
              : "—"}
          </b>
        </span>
        <span>
          带走功率
          <b>{snapshot ? `${snapshot.waterHeatW.toFixed(1)} W` : "—"}</b>
        </span>
      </div>
      <div className="mobile-experiment-controls">
        <div className="mobile-case-toggle" aria-label="实验模式">
          <button
            className={!compare ? "active" : ""}
            onClick={() => onExperimentModeChange("single")}
          >
            单工况
          </button>
          <button
            className={compare ? "active" : ""}
            onClick={() => onExperimentModeChange("ab")}
          >
            A·B 对比
          </button>
        </div>
        {compare && (
          <div className="mobile-case-toggle" aria-label="A/B 当前组">
            <button
              className={activeCase === "A" ? "active" : ""}
              onClick={() => onActiveCase("A")}
            >
              A · {flowA.toFixed(1)}
            </button>
            <button
              className={activeCase === "B" ? "active" : ""}
              onClick={() => onActiveCase("B")}
            >
              B · {flowB.toFixed(1)}
            </button>
          </div>
        )}
      </div>
      <label className="mobile-flow-control">
        <span>
          {compare ? "B 组流量" : "水流量"}
          <b>{activeFlow.toFixed(1)} L/min</b>
        </span>
        <input
          type="range"
          min="1"
          max="25"
          step="0.5"
          value={Math.max(1, Math.min(25, activeFlow))}
          onChange={(event) => onFlowChange(Number(event.target.value))}
          aria-label={compare ? "B 组迷你流量滑杆" : "迷你流量滑杆"}
        />
      </label>
    </section>
  );
}
