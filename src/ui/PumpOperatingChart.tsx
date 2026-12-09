import { useMemo } from "react";
import type { EngineeringConfig } from "../thermal/engineeringModel";
import {
  computeHydraulics,
  PUMP_CURVES,
  solvePumpOperatingPoint,
  type HydraulicGeometry,
  type PumpCurve,
  type PumpId,
  type PumpOperatingPoint,
  type WaterwayConfig,
} from "../thermal/hydraulics";
import type { CoolantId } from "../thermal/coolantProps";
import { deriveGeometry, type MotorGeometry } from "../viewer/geometry";

export interface SystemPressureInput {
  geometry: HydraulicGeometry;
  coolantId: CoolantId;
  inletC: number;
  waterway: WaterwayConfig;
  pumpId: PumpId;
}

interface CurveSample {
  flowLMin: number;
  pumpHeadKPa: number;
  systemDropKPa: number;
}

type ChartModel =
  | { kind: "manual"; flowLMin: number; systemDropKPa: number }
  | {
      kind: "powered";
      operating: PumpOperatingPoint;
      pump: PumpCurve;
      samples: CurveSample[];
    }
  | { kind: "error"; message: string };

const WIDTH = 420;
const HEIGHT = 250;
const MARGIN = { left: 49, right: 17, top: 22, bottom: 43 };
const PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right;
const PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom;
const SAMPLE_COUNT = 56;
const PUMP_COLOR = "#0b8c87";
const SYSTEM_COLOR = "#e98b45";
const PUMP_LABELS: Record<Exclude<PumpId, "manual">, string> = {
  pump_40w: "40W 紧凑水泵",
  pump_80w: "80W 车规水泵",
  pump_150w: "150W 大功率水泵",
};

function requireCurveFlow(flowLMin: number): void {
  if (!Number.isFinite(flowLMin))
    throw new TypeError("Q must be a finite number.");
  if (flowLMin < 0)
    throw new RangeError("Q must be greater than or equal to zero.");
}

/** Pump head in kPa on the selected manufacturer curve. */
export function pumpHeadAt(pumpId: PumpId, flowLMin: number): number {
  if (!Object.hasOwn(PUMP_CURVES, pumpId))
    throw new TypeError(`Unsupported pumpId: ${String(pumpId)}.`);
  if (pumpId === "manual")
    throw new RangeError(
      "manual is ideal constant-flow operation and has no pump curve.",
    );
  requireCurveFlow(flowLMin);
  const pump = PUMP_CURVES[pumpId];
  if (flowLMin > pump.maxFlowLMin)
    throw new RangeError("Q must not exceed the pump maximum flow.");
  return pump.shutoffKPa * (1 - (flowLMin / pump.maxFlowLMin) ** 1.75);
}

/** Waterway pressure drop plus the selected pump's external circuit loss, in kPa. */
export function systemPressureAt(
  input: SystemPressureInput,
  flowLMin: number,
): number {
  if (!Object.hasOwn(PUMP_CURVES, input.pumpId))
    throw new TypeError(`Unsupported pumpId: ${String(input.pumpId)}.`);
  requireCurveFlow(flowLMin);
  if (flowLMin === 0) return 0;
  const hydraulics = computeHydraulics({
    ...input.geometry,
    flowLMin,
    coolantId: input.coolantId,
    inletC: input.inletC,
    waterway: input.waterway,
  });
  return (
    hydraulics.pressureDropKPa +
    PUMP_CURVES[input.pumpId].externalKPaAt10 * (flowLMin / 10) ** 2
  );
}

function hydraulicInput(
  geometry: MotorGeometry,
  engineering: EngineeringConfig,
  inletC: number,
): SystemPressureInput {
  const derived = deriveGeometry(geometry);
  return {
    geometry: {
      channelRadiusM: derived.channelCenterRadiusMm / 1000,
      coreLengthM: geometry.coreLengthMm / 1000,
      jacketThicknessM: geometry.jacketThicknessMm / 1000,
    },
    coolantId: engineering.coolantId,
    inletC,
    waterway: engineering.waterway,
    pumpId: engineering.pumpId,
  };
}

function buildChartModel(
  geometry: MotorGeometry,
  engineering: EngineeringConfig,
  inletC: number,
  flowLMin: number,
): ChartModel {
  const input = hydraulicInput(geometry, engineering, inletC);
  if (engineering.pumpId === "manual") {
    return {
      kind: "manual",
      flowLMin,
      systemDropKPa: systemPressureAt(input, flowLMin),
    };
  }

  const operating = solvePumpOperatingPoint({
    pumpId: engineering.pumpId,
    geometry: input.geometry,
    coolantId: input.coolantId,
    inletC,
    waterway: input.waterway,
  });
  const pump = PUMP_CURVES[engineering.pumpId];
  const samples = Array.from(
    { length: SAMPLE_COUNT },
    (_, index): CurveSample => {
      const sampleFlow = (pump.maxFlowLMin * index) / (SAMPLE_COUNT - 1);
      return {
        flowLMin: sampleFlow,
        pumpHeadKPa: pumpHeadAt(engineering.pumpId, sampleFlow),
        systemDropKPa: systemPressureAt(input, sampleFlow),
      };
    },
  );
  return { kind: "powered", operating, pump, samples };
}

function pathFor(
  samples: CurveSample[],
  field: "pumpHeadKPa" | "systemDropKPa",
  maxPressure: number,
  maxFlow: number,
): string {
  return samples
    .map((sample, index) => {
      const x = MARGIN.left + (sample.flowLMin / maxFlow) * PLOT_WIDTH;
      const y = MARGIN.top + (1 - sample[field] / maxPressure) * PLOT_HEIGHT;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

export default function PumpOperatingChart({
  geometry,
  engineering,
  inletC,
  flowLMin,
}: {
  geometry: MotorGeometry;
  engineering: EngineeringConfig;
  inletC: number;
  flowLMin: number;
}) {
  const chart = useMemo(() => {
    try {
      return buildChartModel(geometry, engineering, inletC, flowLMin);
    } catch (error) {
      return {
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      } as const;
    }
  }, [geometry, engineering, inletC, flowLMin]);

  const pumpLabel =
    engineering.pumpId === "manual"
      ? "manual · 理想恒流"
      : PUMP_LABELS[engineering.pumpId];

  return (
    <section
      className="pump-chart"
      aria-label="P–Q 水泵工作点"
      style={{ marginTop: 12, minWidth: 0 }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          gap: 8,
          marginBottom: 7,
        }}
      >
        <strong style={{ color: "#304d58", fontSize: 11 }}>P–Q 工作点</strong>
        <span style={{ color: "#829198", fontSize: "var(--fs-xs)" }}>
          {pumpLabel}
        </span>
      </div>

      {chart.kind === "manual" && (
        <div
          className="pump-chart-readout"
          data-testid="pump-manual"
          data-flow-l-min={chart.flowLMin}
          style={{
            padding: "10px 11px",
            border: "1px solid #dbe8e7",
            borderRadius: 7,
            background: "#f3f9f8",
          }}
        >
          <div
            style={{
              color: "#087b75",
              fontSize: 15,
              fontWeight: 700,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            当前流量 {chart.flowLMin.toFixed(1)} L/min
          </div>
          <p
            style={{
              margin: "5px 0 0",
              color: "#647b84",
              fontSize: "var(--fs-xs)",
              lineHeight: 1.6,
            }}
          >
            manual 理想恒流：流量由设定值固定，不求解 P–Q 交点。当前水路压降{" "}
            {chart.systemDropKPa.toFixed(2)} kPa。
          </p>
        </div>
      )}

      {chart.kind === "error" && (
        <div
          className="pump-chart-readout"
          role="alert"
          style={{
            color: "#b45c48",
            fontSize: "var(--fs-xs)",
            lineHeight: 1.6,
          }}
        >
          当前配置无法绘制工作点：{chart.message}
        </div>
      )}

      {chart.kind === "powered" &&
        (() => {
          const { operating, pump, samples } = chart;
          const maxFlow = pump.maxFlowLMin;
          const maxPressure =
            Math.max(
              pump.shutoffKPa,
              ...samples.map((sample) => sample.systemDropKPa),
            ) * 1.08;
          const pointX =
            MARGIN.left + (operating.flowLMin / maxFlow) * PLOT_WIDTH;
          const pointY =
            MARGIN.top +
            (1 - operating.systemDropKPa / maxPressure) * PLOT_HEIGHT;
          const labelOnLeft = pointX > WIDTH - MARGIN.right - 145;
          const pressureTick = (value: number) =>
            value >= 10 ? value.toFixed(0) : value.toFixed(1);

          return (
            <>
              <svg
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                role="img"
                aria-label={`${pumpLabel}与系统管路的压力流量曲线及交点`}
                style={{ display: "block", width: "100%", height: "auto" }}
              >
                {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
                  const y = MARGIN.top + (1 - fraction) * PLOT_HEIGHT;
                  return (
                    <g key={fraction}>
                      <line
                        x1={MARGIN.left}
                        x2={WIDTH - MARGIN.right}
                        y1={y}
                        y2={y}
                        stroke="#e6edef"
                        strokeWidth="1"
                      />
                      <text
                        x={MARGIN.left - 7}
                        y={y + 3}
                        textAnchor="end"
                        fill="#8b9aa1"
                        fontSize="11"
                      >
                        {pressureTick(maxPressure * fraction)}
                      </text>
                    </g>
                  );
                })}
                {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
                  const x = MARGIN.left + fraction * PLOT_WIDTH;
                  return (
                    <g key={fraction}>
                      <line
                        x1={x}
                        x2={x}
                        y1={MARGIN.top}
                        y2={HEIGHT - MARGIN.bottom}
                        stroke="#edf2f3"
                        strokeWidth="1"
                        strokeDasharray="3 4"
                      />
                      <text
                        x={x}
                        y={HEIGHT - MARGIN.bottom + 15}
                        textAnchor="middle"
                        fill="#8b9aa1"
                        fontSize="11"
                      >
                        {(maxFlow * fraction).toFixed(maxFlow <= 14 ? 1 : 0)}
                      </text>
                    </g>
                  );
                })}
                <line
                  x1={MARGIN.left}
                  x2={WIDTH - MARGIN.right}
                  y1={HEIGHT - MARGIN.bottom}
                  y2={HEIGHT - MARGIN.bottom}
                  stroke="#aebfc5"
                />
                <line
                  x1={MARGIN.left}
                  x2={MARGIN.left}
                  y1={MARGIN.top}
                  y2={HEIGHT - MARGIN.bottom}
                  stroke="#aebfc5"
                />
                <text
                  x="12"
                  y={MARGIN.top + PLOT_HEIGHT / 2}
                  textAnchor="middle"
                  fill="#647b84"
                  fontSize="12"
                  transform={`rotate(-90 12 ${MARGIN.top + PLOT_HEIGHT / 2})`}
                >
                  Δp (kPa)
                </text>
                <text
                  x={MARGIN.left + PLOT_WIDTH / 2}
                  y={HEIGHT - 4}
                  textAnchor="middle"
                  fill="#647b84"
                  fontSize="12"
                >
                  Q (L/min)
                </text>
                <path
                  className="pump-curve"
                  d={pathFor(samples, "pumpHeadKPa", maxPressure, maxFlow)}
                  fill="none"
                  stroke={PUMP_COLOR}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  className="pump-system"
                  d={pathFor(samples, "systemDropKPa", maxPressure, maxFlow)}
                  fill="none"
                  stroke={SYSTEM_COLOR}
                  strokeWidth="2.2"
                  strokeDasharray="5 3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                <g
                  className="pump-operating-point"
                  data-flow-l-min={operating.flowLMin}
                  data-pressure-kpa={operating.systemDropKPa}
                  data-residual-kpa={operating.residualKPa}
                >
                  <line
                    x1={pointX}
                    x2={pointX}
                    y1={pointY}
                    y2={HEIGHT - MARGIN.bottom}
                    stroke="#71858d"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={MARGIN.left}
                    x2={pointX}
                    y1={pointY}
                    y2={pointY}
                    stroke="#71858d"
                    strokeDasharray="3 3"
                  />
                  <circle
                    cx={pointX}
                    cy={pointY}
                    r="5"
                    fill="#ffffff"
                    stroke="#284b58"
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle cx={pointX} cy={pointY} r="1.8" fill="#284b58" />
                  <text
                    x={labelOnLeft ? pointX - 8 : pointX + 8}
                    y={Math.max(MARGIN.top + 10, pointY - 12)}
                    textAnchor={labelOnLeft ? "end" : "start"}
                    fill="#284b58"
                    fontSize="11"
                    fontWeight="700"
                  >
                    Q* {operating.flowLMin.toFixed(2)} L/min
                  </text>
                  <text
                    x={labelOnLeft ? pointX - 8 : pointX + 8}
                    y={Math.max(MARGIN.top + 22, pointY)}
                    textAnchor={labelOnLeft ? "end" : "start"}
                    fill="#526c77"
                    fontSize="11"
                  >
                    Δp* {operating.systemDropKPa.toFixed(2)} kPa
                  </text>
                </g>
              </svg>
              <div
                style={{
                  display: "flex",
                  gap: 13,
                  color: "#71858d",
                  fontSize: "var(--fs-xs)",
                }}
              >
                <span>
                  <i
                    style={{
                      display: "inline-block",
                      width: 13,
                      borderTop: `2px solid ${PUMP_COLOR}`,
                      marginRight: 4,
                      verticalAlign: "middle",
                    }}
                  />
                  水泵曲线
                </span>
                <span>
                  <i
                    style={{
                      display: "inline-block",
                      width: 13,
                      borderTop: `2px dashed ${SYSTEM_COLOR}`,
                      marginRight: 4,
                      verticalAlign: "middle",
                    }}
                  />
                  系统压降
                </span>
              </div>
              <div
                className="pump-chart-readout"
                aria-live="polite"
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr 1fr",
                  gap: 6,
                  marginTop: 8,
                  padding: "8px 9px",
                  border: "1px solid #e1eaec",
                  borderRadius: 7,
                  background: "#fafcfc",
                }}
              >
                <div>
                  <span
                    style={{
                      display: "block",
                      color: "#8b9aa1",
                      fontSize: "var(--fs-xs)",
                    }}
                  >
                    交点流量 Q*
                  </span>
                  <strong
                    style={{
                      color: "#304d58",
                      fontSize: 11,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {operating.flowLMin.toFixed(2)} L/min
                  </strong>
                </div>
                <div>
                  <span
                    style={{
                      display: "block",
                      color: "#8b9aa1",
                      fontSize: "var(--fs-xs)",
                    }}
                  >
                    交点压降 Δp*
                  </span>
                  <strong
                    style={{
                      color: "#304d58",
                      fontSize: 11,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {operating.systemDropKPa.toFixed(2)} kPa
                  </strong>
                </div>
                <div>
                  <span
                    style={{
                      display: "block",
                      color: "#8b9aa1",
                      fontSize: "var(--fs-xs)",
                    }}
                  >
                    残差
                  </span>
                  <strong
                    style={{
                      color: "#087b75",
                      fontSize: "var(--fs-xs)",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {operating.residualKPa.toExponential(1)} kPa
                  </strong>
                </div>
              </div>
              <p
                style={{
                  margin: "6px 0 0",
                  color: "#93a1a7",
                  fontSize: "var(--fs-xs)",
                  lineHeight: 1.5,
                }}
              >
                系统 = 水路压降 + {pump.externalKPaAt10}×(Q/10)² kPa；56
                点采样，二分交点残差 &lt; 1e-8 kPa。
              </p>
            </>
          );
        })()}
    </section>
  );
}
