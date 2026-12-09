import { useState } from "react";
import {
  recommendCoolingSchemes,
  type CoolingScheme,
  type SchemeOptimizationResult,
} from "../thermal/optimizer";
import type { EngineeringConfig } from "../thermal/engineeringModel";
import type {
  BoundaryConditions,
  ElectricalConfig,
  MotorGeometry,
} from "../viewer/geometry";

interface SchemeOptimizerProps {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  engineering: EngineeringConfig;
  boundaries: BoundaryConditions;
  insulationLimitC?: number;
  onApply: (config: EngineeringConfig) => void;
}

function CostStars({ value }: { value: number }) {
  return (
    <span className="cost-stars" aria-label={`相对成本 ${value} 星`}>
      {"★".repeat(value)}
      {"☆".repeat(5 - value)}
    </span>
  );
}

function SchemeCard({
  scheme,
  index,
  onApply,
}: {
  scheme: CoolingScheme;
  index: number;
  onApply: () => void;
}) {
  return (
    <article className={`scheme-card ${scheme.safe ? "safe" : "rescue"}`}>
      <div className="scheme-card-heading">
        <span className="scheme-rank">0{index + 1}</span>
        <div>
          <strong>{scheme.label}</strong>
          <span>
            {scheme.category === "rescue"
              ? "最接近达标"
              : scheme.category === "lowest-cost"
                ? "最低成本达标"
                : scheme.category === "balanced"
                  ? "均衡车规方案"
                  : "最大热安全裕度"}
          </span>
        </div>
        <CostStars value={scheme.costStars} />
      </div>
      <div className="scheme-metrics">
        <span>
          工作流量<b>{scheme.flowLMin.toFixed(2)} L/min</b>
        </span>
        <span>
          预测热点<b>{scheme.hotspotC.toFixed(1)} ℃</b>
        </span>
        <span>
          最小安全余量
          <b>
            {Math.min(scheme.insulationMarginK, scheme.magnetMarginK).toFixed(
              1,
            )}{" "}
            K
          </b>
          <small className="scheme-safety-note">
            {scheme.safe
              ? "已留 ≥8K 裕度"
              : `距 ≥8K 准入线差 ${scheme.violationK.toFixed(1)} K`}
          </small>
        </span>
        <span>
          水泵功<b>{scheme.pumpPowerW.toFixed(1)} W</b>
        </span>
      </div>
      <button className="primary-button full-width" onClick={onApply}>
        一键应用
      </button>
    </article>
  );
}

export default function SchemeOptimizer({
  geometry,
  electrical,
  engineering,
  boundaries,
  insulationLimitC,
  onApply,
}: SchemeOptimizerProps) {
  const [result, setResult] = useState<SchemeOptimizationResult>();
  const [error, setError] = useState<string>();

  const runOptimization = () => {
    try {
      setError(undefined);
      setResult(
        recommendCoolingSchemes({
          geometry,
          electrical,
          baseConfig: engineering,
          coolantId: engineering.coolantId,
          inletC: boundaries.inletC,
          ambientC: boundaries.ambientC,
          insulationLimitC,
        }),
      );
    } catch (optimizationError) {
      setError(
        optimizationError instanceof Error
          ? optimizationError.message
          : "自动寻优失败。",
      );
    }
  };

  return (
    <section className="scheme-optimizer" aria-label="自动寻优推荐">
      <button className="optimizer-button" onClick={runOptimization}>
        ⚡ 自动寻优配出达标方案
      </button>
      <p className="optimizer-caption">遍历 48 种线型、灌封、水道与水泵组合</p>
      {error && <p className="field-error">{error}</p>}
      {result && (
        <div className="scheme-results">
          <div className="scheme-results-heading">
            <strong>
              {result.allFailed ? "全部超限 · 抢救组合" : "Top-3 量产方案"}
            </strong>
            <span>{result.elapsedMs.toFixed(1)} ms</span>
          </div>
          {result.recommendations.map((scheme, index) => (
            <SchemeCard
              key={scheme.id}
              scheme={scheme}
              index={index}
              onApply={() => onApply(scheme.config)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
