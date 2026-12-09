import { useEffect, useState } from "react";
import {
  computeValidationBenchmarks,
  type ValidationBenchmark,
  type ValidationBenchmarkResult,
} from "../thermal/validationBenchmarks";

export function formatValidationValue(
  id: ValidationBenchmark["id"],
  value: number,
  unit: string,
): string {
  const suffix = unit ? ` ${unit}` : "";
  if (id === "closure") return `${value.toExponential(2)}${suffix}`;
  if (id === "pmsm") return `${value.toFixed(1)}${suffix}`;
  if (id === "gnielinski") return `${value.toFixed(2)}${suffix}`;
  if (id === "darcy") return `${value.toFixed(1)}${suffix}`;
  return `${value.toFixed(4)}${suffix}`;
}

export function formatValidationReference(item: ValidationBenchmark): string {
  return item.id === "pmsm"
    ? "100–130 ℃"
    : formatValidationValue(item.id, item.referenceValue, item.unit);
}

export default function ValidationModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [result, setResult] = useState<ValidationBenchmarkResult>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    try {
      setResult(computeValidationBenchmarks());
      setError(undefined);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "模型验证复算失败。");
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open, onClose]);

  if (!open) return null;
  const formatDeviation = (value: number, tolerance: number) =>
    tolerance < 1e-6 ? value.toExponential(2) : `${(value * 100).toFixed(3)}%`;

  return (
    <div
      className="validation-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="validation-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="validation-title"
      >
        <header className="validation-header">
          <div>
            <span className="eyebrow">MODEL VERIFICATION</span>
            <h2 id="validation-title">📐 模型验证与误差边界</h2>
            <p>每次打开都调用真实求解函数现场复算，不读取缓存结论。</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭模型验证">
            ×
          </button>
        </header>
        <div className="validation-body">
          {error && <p className="report-empty-state">{error}</p>}
          {!error && result && (
            <>
              <div className="validation-summary">
                <strong>
                  {result.benchmarks.filter((item) => item.passed).length} /{" "}
                  {result.benchmarks.length} 项通过
                </strong>
                <span>解析解、关联式与文献量级分层核验</span>
              </div>
              <div className="validation-table-wrap">
                <table className="validation-table">
                  <thead>
                    <tr>
                      <th>核验项</th>
                      <th>输入条件</th>
                      <th>解析解 / 参考</th>
                      <th>本工具实算</th>
                      <th>相对偏差</th>
                      <th>判定</th>
                      <th>适用边界</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.benchmarks.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <strong>{item.title}</strong>
                        </td>
                        <td>{item.inputs}</td>
                        <td>
                          {item.referenceLabel}
                          <b>{formatValidationReference(item)}</b>
                        </td>
                        <td>
                          <b>
                            {formatValidationValue(
                              item.id,
                              item.toolValue,
                              item.unit,
                            )}
                          </b>
                        </td>
                        <td>
                          {formatDeviation(
                            item.relativeDeviation,
                            item.tolerance,
                          )}
                        </td>
                        <td className={item.passed ? "pass" : "fail"}>
                          {item.passed ? "通过" : "超差"}
                        </td>
                        <td>{item.boundary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="validation-boundaries">
                <h3>明确不适用边界</h3>
                <ul>
                  {result.boundaries.map((boundary) => (
                    <li key={boundary}>{boundary}</li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
