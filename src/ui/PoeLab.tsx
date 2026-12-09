import { useState } from "react";
import type { ThermalSnapshot } from "../thermal/types";
import type { InsulationLedger } from "../thermal/insulationLedger";
import { InsulationLedgerCard } from "./InsulationLedgerCard";
import {
  POE_PREDICTION_LABELS,
  poePredictionIsCorrect,
  type PoePrediction,
} from "./poe";

interface PoeLabProps {
  flowSnapshotA: ThermalSnapshot;
  flowSnapshotB: ThermalSnapshot;
  prediction?: PoePrediction;
  onPredict: (prediction: PoePrediction) => void;
  onThermalStep: (step: 1 | 2 | 3) => void;
  thermalStep: number;
  ledger?: InsulationLedger;
  lockFClassLimit: boolean;
  onLockFClassLimitChange: (locked: boolean) => void;
  onClose: () => void;
}

function FlowMetric({
  label,
  unit,
  valueA,
  valueB,
}: {
  label: string;
  unit: string;
  valueA?: number;
  valueB?: number;
}) {
  return (
    <div className="poe-metric">
      <span>{label}</span>
      <strong>
        {valueA === undefined ? "—" : valueA.toFixed(1)}
        <i>→</i>
        {valueB === undefined ? "—" : valueB.toFixed(1)}
        <small>{unit}</small>
      </strong>
    </div>
  );
}

export default function PoeLab({
  flowSnapshotA,
  flowSnapshotB,
  prediction,
  onPredict,
  onThermalStep,
  thermalStep,
  ledger,
  lockFClassLimit,
  onLockFClassLimitChange,
  onClose,
}: PoeLabProps) {
  const [experiment, setExperiment] = useState<"flow" | "thermal">("flow");
  const correct = prediction ? poePredictionIsCorrect(prediction) : false;

  return (
    <div className="poe-lab">
      <div className="poe-heading">
        <div className="poe-tabs" role="tablist" aria-label="先预测后验证实验">
          <button
            type="button"
            role="tab"
            aria-selected={experiment === "flow"}
            className={experiment === "flow" ? "active" : ""}
            onClick={() => setExperiment("flow")}
          >
            实验① · 出水变凉，取热变少吗？
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={experiment === "thermal"}
            className={experiment === "thermal" ? "active" : ""}
            onClick={() => setExperiment("thermal")}
          >
            实验② · 散热咽喉控制变量
          </button>
        </div>
        <button
          type="button"
          className="poe-close"
          onClick={onClose}
          aria-label="关闭互动实验"
        >
          ×
        </button>
      </div>

      {experiment === "flow" ? (
        <div className="poe-flow">
          <p className="poe-question">
            流量从 2 提至 8 L/min，出口水变凉了，水流带走的热功率变多还是变少？
          </p>
          <div className="poe-predictions">
            {(Object.keys(POE_PREDICTION_LABELS) as PoePrediction[]).map(
              (option) => (
                <button
                  type="button"
                  key={option}
                  className={prediction === option ? "selected" : ""}
                  onClick={() => onPredict(option)}
                >
                  {POE_PREDICTION_LABELS[option]}
                </button>
              ),
            )}
          </div>
          {prediction && (
            <div className="poe-verification">
              <div className="poe-result-heading">
                <strong>{correct ? "预测正确" : "预测被实验推翻"}</strong>
                <span>默认电机 · A/B 流量稳态对比（2.0 vs 8.0 L/min）</span>
              </div>
              <div className="poe-metrics">
                <FlowMetric
                  label="绕组"
                  unit="℃"
                  valueA={flowSnapshotA.nodeTemperatures.winding}
                  valueB={flowSnapshotB.nodeTemperatures.winding}
                />
                <FlowMetric
                  label="出水"
                  unit="℃"
                  valueA={flowSnapshotA.outletC}
                  valueB={flowSnapshotB.outletC}
                />
                <FlowMetric
                  label="温差"
                  unit="K"
                  valueA={flowSnapshotA.deltaTK}
                  valueB={flowSnapshotB.deltaTK}
                />
                <FlowMetric
                  label="水取热功率"
                  unit="W"
                  valueA={flowSnapshotA.waterHeatW}
                  valueB={flowSnapshotB.waterHeatW}
                />
              </div>
              <p className="poe-explanation">
                出口水温下降说明进出口焓差缩小，但“流量 × 比热 ×
                温差”的乘积反而增大，因此水取热功率增加。这就是“出水更凉”与“带走更多热”可以同时发生的原因。
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="poe-thermal">
          <div className="poe-steps">
            {[
              "1 酷暑爬坡过热 (4 L/min)",
              "2 水流量拉满 (25 L/min)",
              "3 槽内环氧真空灌封（排空气隙）",
            ].map((label, index) => (
              <button
                type="button"
                key={label}
                className={thermalStep > index ? "complete" : ""}
                onClick={() => onThermalStep((index + 1) as 1 | 2 | 3)}
              >
                {label}
              </button>
            ))}
          </div>
          {ledger ? (
            <InsulationLedgerCard ledger={ledger} locked={lockFClassLimit} />
          ) : (
            <p className="poe-hint">
              完成第 3 步后，这里会分离“真降温”与“红线上移”两笔账。
            </p>
          )}
          <label className="poe-lock">
            <input
              type="checkbox"
              checked={lockFClassLimit}
              onChange={(event) =>
                onLockFClassLimitChange(event.target.checked)
              }
            />
            锁定原 F 级 155℃ 红线做单变量对照
          </label>
        </div>
      )}
    </div>
  );
}
