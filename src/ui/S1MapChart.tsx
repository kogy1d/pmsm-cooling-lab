import { useMemo, useRef, useState, type PointerEvent } from "react";
import {
  computeS1Map,
  type S1MapInput,
  type S1MapPoint,
  type S1MapResult,
} from "../thermal/s1Map";

interface S1MapChartProps {
  inputA: S1MapInput;
  inputB?: S1MapInput;
  compare: boolean;
}

const WIDTH = 1000;
const HEIGHT = 310;
const MARGIN = { left: 58, right: 58, top: 28, bottom: 42 };
const COLORS = ["#1b9f95", "#e58c48"];

export const S1_LIMIT_LABELS: Readonly<
  Record<S1MapPoint["limitedBy"], string>
> = {
  current: "额定电流上限",
  voltage: "母线电压弱磁受限",
  magnet: "永磁高温退磁受限",
  insulation: "绕组绝缘超温受限",
  thermal: "热平衡受限",
};

export const S1_THERMAL_CLAMP_LABEL = "热限降额钳位（上限包络）";

export function s1LimitDisplayLabel(point: S1MapPoint): string {
  return point.limitedBy === "thermal" || point.limitedBy === "insulation"
    ? `${S1_THERMAL_CLAMP_LABEL} · ${S1_LIMIT_LABELS[point.limitedBy]}`
    : S1_LIMIT_LABELS[point.limitedBy];
}

export interface S1ChartPoint extends S1MapPoint {
  readonly caseIndex: number;
  readonly pointIndex: number;
  readonly x: number;
  readonly torqueY: number;
  readonly powerY: number;
}

export interface S1ChartData {
  readonly maps: readonly S1MapResult[];
  readonly points: readonly S1ChartPoint[];
  readonly maxTorqueNm: number;
  readonly maxPowerKw: number;
  readonly maxSpeedRpm: number;
  readonly ratedTorqueNm: number;
  readonly ratedPowerKw: number;
}

/** Project the 24-point maps onto independent torque and power ordinates. */
export function buildS1ChartData(
  inputA: S1MapInput,
  inputB?: S1MapInput,
  compare = false,
): S1ChartData {
  const maps =
    compare && inputB
      ? [computeS1Map(inputA), computeS1Map(inputB)]
      : [computeS1Map(inputA)];
  const ratedTorqueNm = Math.max(...maps.map((map) => map.baseTorqueNm));
  const ratedPowerKw = Math.max(
    ...maps.map(
      (map) => (map.baseTorqueNm * map.baseSpeedRpm * 2 * Math.PI) / 60000,
    ),
  );
  const maxTorqueNm =
    Math.max(
      ratedTorqueNm,
      ...maps.flatMap((map) => map.points.map((point) => point.torqueNm)),
    ) * 1.08;
  const maxPowerKw =
    Math.max(
      ratedPowerKw,
      ...maps.flatMap((map) => map.points.map((point) => point.powerKw)),
    ) * 1.08;
  const maxSpeedRpm = Math.max(
    ...maps.map((map) => map.points.at(-1)?.speedRpm ?? 1),
  );
  const xForSpeed = (speedRpm: number) =>
    MARGIN.left +
    ((speedRpm - 500) / (maxSpeedRpm - 500)) *
      (WIDTH - MARGIN.left - MARGIN.right);
  const torqueY = (torqueNm: number) =>
    MARGIN.top +
    (1 - torqueNm / maxTorqueNm) * (HEIGHT - MARGIN.top - MARGIN.bottom);
  const powerY = (powerKw: number) =>
    MARGIN.top +
    (1 - powerKw / maxPowerKw) * (HEIGHT - MARGIN.top - MARGIN.bottom);
  const points = maps.flatMap((map, caseIndex) =>
    map.points.map((point, pointIndex) => ({
      ...point,
      caseIndex,
      pointIndex,
      x: xForSpeed(point.speedRpm),
      torqueY: torqueY(point.torqueNm),
      powerY: powerY(point.powerKw),
    })),
  );
  return {
    maps,
    points,
    maxTorqueNm,
    maxPowerKw,
    maxSpeedRpm,
    ratedTorqueNm,
    ratedPowerKw,
  };
}

function pathFor(
  points: readonly S1ChartPoint[],
  field: "torqueY" | "powerY",
): string {
  return points
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point[field].toFixed(2)}`,
    )
    .join(" ");
}

function areaFor(points: readonly S1ChartPoint[]): string {
  const lastX = points.at(-1)?.x ?? MARGIN.left;
  return `${pathFor(points, "torqueY")} L${lastX.toFixed(2)},${(HEIGHT - MARGIN.bottom).toFixed(2)} L${MARGIN.left},${(HEIGHT - MARGIN.bottom).toFixed(2)} Z`;
}

export default function S1MapChart({
  inputA,
  inputB,
  compare,
}: S1MapChartProps) {
  const chart = useMemo(
    () => buildS1ChartData(inputA, inputB, compare),
    [inputA, inputB, compare],
  );
  const svgRef = useRef<SVGSVGElement>(null);
  const [hovered, setHovered] = useState<S1ChartPoint | null>(null);
  const { maps, points, maxTorqueNm, maxPowerKw, maxSpeedRpm } = chart;
  const torqueY = (torqueNm: number) =>
    MARGIN.top +
    (1 - torqueNm / maxTorqueNm) * (HEIGHT - MARGIN.top - MARGIN.bottom);
  const powerY = (powerKw: number) =>
    MARGIN.top +
    (1 - powerKw / maxPowerKw) * (HEIGHT - MARGIN.top - MARGIN.bottom);
  const series = maps.map((_, caseIndex) =>
    points.filter((point) => point.caseIndex === caseIndex),
  );
  const diagnostic = maps[0].diagnostic ?? maps[1]?.diagnostic;
  const hasThermalClamp = points.some(
    (point) =>
      point.limitedBy === "thermal" || point.limitedBy === "insulation",
  );

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return;
    const x = new DOMPoint(event.clientX, 0).matrixTransform(
      matrix.inverse(),
    ).x;
    if (x < MARGIN.left - 8 || x > WIDTH - MARGIN.right + 8) {
      setHovered(null);
      return;
    }
    const nearest = points.reduce<S1ChartPoint | null>(
      (best, point) =>
        !best || Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best,
      null,
    );
    setHovered(nearest);
  };
  const tooltipX = hovered
    ? hovered.x > WIDTH * 0.56
      ? Math.max(MARGIN.left + 8, hovered.x - 238)
      : hovered.x + 14
    : 0;
  const tooltipY = hovered
    ? Math.max(
        MARGIN.top + 4,
        Math.min(HEIGHT - MARGIN.bottom - 154, hovered.torqueY - 48),
      )
    : 0;

  return (
    <div className="s1-map-wrap">
      <div className="s1-map-heading">
        <div>
          <span className="eyebrow">连续安全运行包络</span>
          <h3>最大连续安全转矩 / 功率 Map</h3>
        </div>
        <span>
          500 转/分 → {maxSpeedRpm.toFixed(0)} 转/分 · 24 点 · 移动鼠标查看
        </span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="S1 外特性双轴曲线：实线为转矩，虚线为功率"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHovered(null)}
      >
        <defs>
          <linearGradient id="s1-fill-a" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1b9f95" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#1b9f95" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="s1-fill-b" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e58c48" stopOpacity="0.15" />
            <stop offset="100%" stopColor="#e58c48" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const y =
            MARGIN.top + (1 - fraction) * (HEIGHT - MARGIN.top - MARGIN.bottom);
          return (
            <g key={`torque-${fraction}`}>
              <line
                x1={MARGIN.left}
                x2={WIDTH - MARGIN.right}
                y1={y}
                y2={y}
                className="chart-grid-line"
              />
              <text
                x={MARGIN.left - 9}
                y={y + 4}
                textAnchor="end"
                className="chart-tick"
              >
                {(maxTorqueNm * fraction).toFixed(0)}
              </text>
              <text
                x={WIDTH - MARGIN.right + 9}
                y={y + 4}
                className="chart-tick"
              >
                {(maxPowerKw * fraction).toFixed(0)}
              </text>
            </g>
          );
        })}
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const speed = 500 + (maxSpeedRpm - 500) * fraction;
          const x =
            MARGIN.left + fraction * (WIDTH - MARGIN.left - MARGIN.right);
          return (
            <g key={`speed-${fraction}`}>
              <line
                x1={x}
                x2={x}
                y1={MARGIN.top}
                y2={HEIGHT - MARGIN.bottom}
                className="chart-grid-line vertical"
              />
              <text
                x={x}
                y={HEIGHT - 16}
                textAnchor="middle"
                className="chart-tick"
              >
                {speed.toFixed(0)}
              </text>
            </g>
          );
        })}
        <text x={MARGIN.left} y={15} className="chart-axis-unit">
          转矩 / 牛·米
        </text>
        <text
          x={WIDTH - MARGIN.right}
          y={15}
          textAnchor="end"
          className="chart-axis-unit"
        >
          功率 / 千瓦
        </text>
        <text
          x={MARGIN.left + (WIDTH - MARGIN.left - MARGIN.right) / 2}
          y={HEIGHT - 2}
          textAnchor="middle"
          className="chart-axis-unit"
        >
          转速 / 转·分⁻¹
        </text>
        {maps.map((map, caseIndex) => {
          const ratedPowerKw =
            (map.baseTorqueNm * map.baseSpeedRpm * 2 * Math.PI) / 60000;
          const caseLabel =
            maps.length > 1 ? `${caseIndex === 0 ? "A" : "B"} ` : "";
          return (
            <g key={caseIndex} className="rated-envelope" opacity="0.48">
              <line
                x1={MARGIN.left}
                x2={WIDTH - MARGIN.right}
                y1={torqueY(map.baseTorqueNm)}
                y2={torqueY(map.baseTorqueNm)}
                stroke={COLORS[caseIndex]}
                strokeDasharray="4 5"
              />
              <line
                x1={MARGIN.left}
                x2={WIDTH - MARGIN.right}
                y1={powerY(ratedPowerKw)}
                y2={powerY(ratedPowerKw)}
                stroke={COLORS[caseIndex]}
                strokeDasharray="4 5"
              />
              <text
                x={MARGIN.left + 6}
                y={torqueY(map.baseTorqueNm) - 5}
                fill={COLORS[caseIndex]}
                fontSize="11"
              >
                {caseLabel}额定转矩 {map.baseTorqueNm.toFixed(2)} 牛·米
              </text>
              <text
                x={WIDTH - MARGIN.right - 6}
                y={powerY(ratedPowerKw) - 5}
                textAnchor="end"
                fill={COLORS[caseIndex]}
                fontSize="11"
              >
                {caseLabel}额定功率 {ratedPowerKw.toFixed(1)} 千瓦
              </text>
            </g>
          );
        })}
        {series[0] && (
          <path
            d={areaFor(series[0])}
            fill="url(#s1-fill-a)"
            className="curve-area"
          />
        )}
        {series[1] && (
          <path
            d={areaFor(series[1])}
            fill="url(#s1-fill-b)"
            className="curve-area"
          />
        )}
        {series.map((curve, caseIndex) => (
          <g key={caseIndex}>
            <path
              d={pathFor(curve, "torqueY")}
              className={`curve-path curve-${caseIndex === 0 ? "a" : "b"}`}
            />
            <path
              d={pathFor(curve, "powerY")}
              className={`curve-path curve-${caseIndex === 0 ? "a" : "b"}`}
              strokeDasharray="7 5"
              opacity="0.82"
            />
          </g>
        ))}
        {hovered && (
          <g className="s1-crosshair" pointerEvents="none">
            <line
              x1={hovered.x}
              x2={hovered.x}
              y1={MARGIN.top}
              y2={HEIGHT - MARGIN.bottom}
              stroke="#284b58"
              strokeWidth="1.2"
              strokeDasharray="3 3"
            />
            <line
              x1={MARGIN.left}
              x2={WIDTH - MARGIN.right}
              y1={hovered.torqueY}
              y2={hovered.torqueY}
              stroke="#284b58"
              strokeWidth="0.8"
              strokeDasharray="2 4"
              opacity="0.6"
            />
            <line
              x1={MARGIN.left}
              x2={WIDTH - MARGIN.right}
              y1={hovered.powerY}
              y2={hovered.powerY}
              stroke="#284b58"
              strokeWidth="0.8"
              strokeDasharray="2 4"
              opacity="0.6"
            />
            <circle
              cx={hovered.x}
              cy={hovered.torqueY}
              r="4.5"
              fill="white"
              stroke={COLORS[hovered.caseIndex]}
              strokeWidth="2.2"
            />
            <circle
              cx={hovered.x}
              cy={hovered.powerY}
              r="4.5"
              fill="white"
              stroke={COLORS[hovered.caseIndex]}
              strokeWidth="2.2"
            />
            <g
              transform={`translate(${tooltipX},${tooltipY})`}
              className="s1-tooltip"
            >
              <rect
                width="224"
                height="150"
                rx="7"
                fill="rgba(12,35,46,.95)"
                stroke="rgba(255,255,255,.12)"
              />
              <text x="11" y="18" fill="#d8e9ed" fontSize="12" fontWeight="600">
                {hovered.caseIndex === 0 ? "A" : "B"} 方案 ·{" "}
                {hovered.speedRpm.toFixed(0)} 转/分
              </text>
              <text x="11" y="37" fill="#d8e9ed" fontSize="12">
                转矩 {hovered.torqueNm.toFixed(2)} 牛·米
              </text>
              <text x="119" y="37" fill="#9edbd3" fontSize="12">
                功率 {hovered.powerKw.toFixed(2)} 千瓦
              </text>
              <text x="11" y="56" fill="#d8e9ed" fontSize="12">
                电流 {hovered.currentA.toFixed(2)} 安培
              </text>
              <text x="119" y="56" fill="#d8e9ed" fontSize="12">
                端部热点 {hovered.hotspotC.toFixed(1)} ℃
              </text>
              <text x="11" y="75" fill="#d8e9ed" fontSize="12">
                永磁体 {hovered.magnetC.toFixed(1)} ℃
              </text>
              <text x="11" y="98" fill="#ffd090" fontSize="12">
                {hovered.limitedBy === "thermal" ||
                hovered.limitedBy === "insulation"
                  ? S1_THERMAL_CLAMP_LABEL
                  : `瓶颈：${S1_LIMIT_LABELS[hovered.limitedBy]}`}
              </text>
              <text x="11" y="116" fill="#8faab3" fontSize="11">
                {hovered.limitedBy === "thermal" ||
                hovered.limitedBy === "insulation"
                  ? `原因：${S1_LIMIT_LABELS[hovered.limitedBy]}`
                  : "已吸附至最近的 24 点包络"}
              </text>
              {(hovered.limitedBy === "thermal" ||
                hovered.limitedBy === "insulation") && (
                <text x="11" y="134" fill="#8faab3" fontSize="11">
                  已吸附至最近的 24 点包络
                </text>
              )}
            </g>
          </g>
        )}
      </svg>
      <div className="s1-legend">
        {maps.map((_, index) => (
          <span key={index}>
            <i className={`curve-key ${index === 0 ? "a" : "b"}`} />
            {index === 0 ? "A" : "B"} 方案
          </span>
        ))}
        <span>
          <i style={{ width: 16, borderTop: "2px solid #607b86" }} />
          实线：转矩（左轴）
        </span>
        <span>
          <i style={{ width: 16, borderTop: "2px dashed #607b86" }} />
          虚线：功率（右轴）
        </span>
        <em>浅色虚线：额定包络参考</em>
        {hasThermalClamp && (
          <span className="s1-clamp-legend">
            <i style={{ width: 16, borderTop: "2px solid #c58b35" }} />
            {S1_THERMAL_CLAMP_LABEL}
          </span>
        )}
      </div>
      {diagnostic && <div className="s1-diagnostic">{diagnostic}</div>}
      <div className="s1-table-wrap">
        <table className="s1-table">
          <thead>
            <tr>
              <th>方案</th>
              <th>转速</th>
              <th>电流</th>
              <th>转矩</th>
              <th>功率</th>
              <th>热点</th>
              <th>磁钢</th>
              <th>限制</th>
            </tr>
          </thead>
          <tbody>
            {maps.flatMap((map, mapIndex) =>
              [0, Math.floor(map.points.length / 2), map.points.length - 1].map(
                (pointIndex) => {
                  const point = map.points[pointIndex];
                  return (
                    <tr key={`${mapIndex}-${pointIndex}`}>
                      <td>{mapIndex === 0 ? "A" : "B"}</td>
                      <td>{point.speedRpm.toFixed(0)} 转/分</td>
                      <td>{point.currentA.toFixed(1)} 安培</td>
                      <td>{point.torqueNm.toFixed(1)} 牛·米</td>
                      <td>{point.powerKw.toFixed(1)} 千瓦</td>
                      <td>{point.hotspotC.toFixed(1)} ℃</td>
                      <td>{point.magnetC.toFixed(1)} ℃</td>
                      <td>{s1LimitDisplayLabel(point)}</td>
                    </tr>
                  );
                },
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
