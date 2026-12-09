import { useMemo, useRef, useState } from "react";
import { solveEngineeringSteady } from "../thermal/engineeringModel";
import type { PumpId } from "../thermal/hydraulics";
import type {
  EngineeringFrame,
  EngineeringTransientResult,
  ThermalConductances,
  ThermalFrame,
  ThermalSnapshot,
} from "../thermal/types";
import type { S1MapInput } from "../thermal/s1Map";
import { MISSION_PROFILES, type MissionProfileId } from "../thermal/mission";
import { PART_LABELS, type MotorPartId } from "../viewer/geometry";
import {
  formatSimulationTime,
  type CaseId,
  type ExperimentMode,
  type ResultMode,
} from "./experiment";
import S1MapChart from "./S1MapChart";
import ThermalNetworkDiagram from "./ThermalNetworkDiagram";

interface TimelinePanelProps {
  experimentMode: ExperimentMode;
  activeCase: CaseId;
  resultMode: ResultMode;
  transientA?: EngineeringTransientResult;
  transientB?: EngineeringTransientResult;
  flowA: number;
  flowB: number;
  frameIndex: number;
  playing: boolean;
  speed: 1 | 10 | 60;
  pending: boolean;
  selectedPart: MotorPartId;
  insulationLimitC: number;
  magnetLimitC: number;
  missionProfileId: MissionProfileId;
  s1InputA: S1MapInput;
  s1InputB?: S1MapInput;
  snapshot?: ThermalSnapshot;
  conductances?: ThermalConductances;
  effectiveUaWK?: number;
  colorMaxC: 125 | 180;
  tab: "timeline" | "s1" | "network";
  onTabChange: (tab: "timeline" | "s1" | "network") => void;
  onSelectPart: (part: MotorPartId) => void;
  onFlowSelect: (flowLMin: number) => void;
  onFrameChange: (frameIndex: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onSpeedChange: (speed: 1 | 10 | 60) => void;
  onResultModeChange: (mode: ResultMode) => void;
}

const WIDTH = 1000;
const HEIGHT = 250;
const MARGIN = { left: 52, right: 58, top: 24, bottom: 38 };
const PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right;
const PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom;
export const Q_SWEEP_MIN_FLOW = 1;
export const Q_SWEEP_MAX_FLOW = 25;

export function qSweepSubtitle(
  pumpId: PumpId,
  missionProfileId: MissionProfileId,
): string {
  const scanLabel =
    pumpId === "manual"
      ? "手动恒流扫描 · 1–25 L/min"
      : "流量特性扫描（圆点为当前水泵平衡工作点）";
  return `${scanLabel} · ${MISSION_PROFILES[missionProfileId].label}`;
}

export interface QSweepPoint {
  readonly flowLMin: number;
  readonly slotMeanC: number;
  readonly hotspotC: number;
  readonly pressureDropKPa: number;
}

type TemperatureMode = "rise" | "absolute";

function xForTime(seconds: number): number {
  return MARGIN.left + (seconds / 1800) * PLOT_WIDTH;
}

function initialValue(frame: ThermalFrame, part: MotorPartId): number {
  if (part === "coolant") return (frame.inletC + frame.outletC) / 2;
  if (part === "shaft") return frame.nodeTemperatures.winding;
  return frame.nodeTemperatures[part];
}

function frameRise(
  frame: ThermalFrame,
  part: MotorPartId,
  initial: number,
): number {
  return initialValue(frame, part) - initial;
}

/** Manual-pump Q sweep: every sample uses the current geometry, losses and boundaries. */
export function buildQSweep(input: S1MapInput, pointCount = 25): QSweepPoint[] {
  if (!Number.isInteger(pointCount) || pointCount < 2 || pointCount > 49) {
    throw new RangeError("Q-Sweep 采样点数须为 2–49 的整数。");
  }
  const config = { ...input.config, pumpId: "manual" as const };
  const points: QSweepPoint[] = [];
  for (let index = 0; index < pointCount; index += 1) {
    const flowLMin =
      Q_SWEEP_MIN_FLOW +
      ((Q_SWEEP_MAX_FLOW - Q_SWEEP_MIN_FLOW) * index) / (pointCount - 1);
    const result = solveEngineeringSteady({
      geometry: input.geometry,
      electrical: input.electrical,
      config,
      inletC: input.inletC,
      ambientC: input.ambientC,
      flowLMin,
    });
    const point = {
      flowLMin,
      slotMeanC: result.nodeTemperatures.winding,
      hotspotC: result.endWindingHotspotC,
      pressureDropKPa: result.hydraulics.pressureDropKPa,
    };
    if (Object.values(point).every((value) => Number.isFinite(value)))
      points.push(point);
  }
  return points;
}

/** Clamp out-of-range pump commands and snap them to the sampled sweep. */
export function currentQSweepPoint(
  points: readonly QSweepPoint[],
  flowLMin: number,
): QSweepPoint | undefined {
  if (!points.length) return undefined;
  const flow = Number.isFinite(flowLMin)
    ? Math.max(Q_SWEEP_MIN_FLOW, Math.min(Q_SWEEP_MAX_FLOW, flowLMin))
    : Q_SWEEP_MIN_FLOW;
  return points.reduce((nearest, point) =>
    Math.abs(point.flowLMin - flow) < Math.abs(nearest.flowLMin - flow)
      ? point
      : nearest,
  );
}

function safeQSweep(input: S1MapInput): {
  points: QSweepPoint[];
  error: string;
} {
  try {
    return { points: buildQSweep(input), error: "" };
  } catch (error) {
    return {
      points: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function transientValue(
  frame: ThermalFrame,
  part: MotorPartId,
  mode: TemperatureMode,
  initial: number,
): number {
  return mode === "rise"
    ? frameRise(frame, part, initial)
    : initialValue(frame, part);
}

function curvePath<T extends ThermalFrame>(
  result: { readonly frames: readonly T[] },
  valueFor: (frame: T) => number,
  yFor: (value: number) => number,
): string {
  const points: string[] = [];
  const stride = Math.max(1, Math.floor(result.frames.length / 360));
  for (let index = 0; index < result.frames.length; index += stride) {
    const frame = result.frames[index];
    points.push(
      `${index === 0 ? "M" : "L"}${xForTime(frame.timeSeconds).toFixed(2)},${yFor(valueFor(frame)).toFixed(2)}`,
    );
  }
  const last = result.frames.at(-1);
  if (last)
    points.push(
      `L${xForTime(last.timeSeconds).toFixed(2)},${yFor(valueFor(last)).toFixed(2)}`,
    );
  return points.join(" ");
}

function curveAreaPath(
  result: EngineeringTransientResult,
  valueFor: (frame: ThermalFrame) => number,
  yFor: (value: number) => number,
): string {
  const lastX = xForTime(result.durationSeconds).toFixed(2);
  const baselineY = yFor(0).toFixed(2);
  return `${curvePath(result, valueFor, yFor)} L${lastX},${baselineY} L${MARGIN.left},${baselineY} Z`;
}

function niceMaximum(value: number): number {
  return Math.max(1, Math.ceil((value * 1.12) / 5) * 5);
}

/** Tight, data-driven transient domain with 12% padding on both sides. */
export function focusedTemperatureDomain(values: readonly number[]): {
  minimum: number;
  maximum: number;
} {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return { minimum: 0, maximum: 1 };
  const observedMinimum = Math.min(...finite);
  const observedMaximum = Math.max(...finite);
  const span = observedMaximum - observedMinimum;
  const padding = span > 1e-9 ? span * 0.12 : 1;
  return {
    minimum: observedMinimum - padding,
    maximum: observedMaximum + padding,
  };
}

function QSweepChart({
  sweepA,
  sweepB,
  compare,
  flowA,
  flowB,
  activeCase,
  insulationLimitC,
  onFlowSelect,
}: {
  sweepA: { points: QSweepPoint[]; error: string };
  sweepB: { points: QSweepPoint[]; error: string };
  compare: boolean;
  flowA: number;
  flowB: number;
  activeCase: CaseId;
  insulationLimitC: number;
  onFlowSelect: (flowLMin: number) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);
  const allPoints = [...sweepA.points, ...(compare ? sweepB.points : [])];
  const temperatureValues = allPoints.flatMap((point) => [
    point.slotMeanC,
    point.hotspotC,
    insulationLimitC,
  ]);
  const minimumC = Math.floor(
    Math.min(...temperatureValues, insulationLimitC) - 5,
  );
  const maximumC = Math.ceil(
    Math.max(...temperatureValues, insulationLimitC) + 5,
  );
  const maximumPressure = niceMaximum(
    Math.max(0, ...allPoints.map((point) => point.pressureDropKPa)),
  );
  const xForFlow = (flow: number) =>
    MARGIN.left +
    ((flow - Q_SWEEP_MIN_FLOW) / (Q_SWEEP_MAX_FLOW - Q_SWEEP_MIN_FLOW)) *
      PLOT_WIDTH;
  const yForTemperature = (temperature: number) =>
    MARGIN.top +
    (1 - (temperature - minimumC) / (maximumC - minimumC)) * PLOT_HEIGHT;
  const yForPressure = (pressure: number) =>
    MARGIN.top + (1 - pressure / maximumPressure) * PLOT_HEIGHT;
  const pathFor = (
    points: readonly QSweepPoint[],
    field: "slotMeanC" | "hotspotC" | "pressureDropKPa",
  ) =>
    points
      .map((point, index) => {
        const y =
          field === "pressureDropKPa"
            ? yForPressure(point.pressureDropKPa)
            : yForTemperature(point[field]);
        return `${index === 0 ? "M" : "L"}${xForFlow(point.flowLMin).toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  const selectFromPointer = (clientX: number) => {
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return;
    const x = new DOMPoint(clientX, 0).matrixTransform(matrix.inverse()).x;
    const flow =
      Q_SWEEP_MIN_FLOW +
      ((x - MARGIN.left) / PLOT_WIDTH) * (Q_SWEEP_MAX_FLOW - Q_SWEEP_MIN_FLOW);
    const sources =
      compare && activeCase === "B" ? [sweepB, sweepA] : [sweepA, sweepB];
    const point = sources
      .map((sweep) => currentQSweepPoint(sweep.points, flow))
      .find(Boolean);
    if (point) onFlowSelect(point.flowLMin);
  };
  const marker = (
    points: readonly QSweepPoint[],
    flow: number,
    active: boolean,
  ) => {
    const point = currentQSweepPoint(points, flow);
    if (!point) return null;
    const x = xForFlow(point.flowLMin);
    return (
      <g
        key={`${flow}-${active}`}
        data-flow-l-min={point.flowLMin}
        opacity={active ? 1 : 0.55}
      >
        <line
          x1={x}
          x2={x}
          y1={MARGIN.top}
          y2={HEIGHT - MARGIN.bottom}
          stroke="#718991"
          strokeWidth="1"
          strokeDasharray="3 4"
        />
        <circle
          cx={x}
          cy={yForTemperature(point.slotMeanC)}
          r={active ? 5.5 : 4}
          fill="white"
          stroke="#284b58"
          strokeWidth={active ? 2.4 : 1.5}
        />
        <circle
          cx={x}
          cy={yForTemperature(point.hotspotC)}
          r={active ? 5.5 : 4}
          fill="white"
          stroke="#284b58"
          strokeWidth={active ? 2.4 : 1.5}
        />
        <circle
          cx={x}
          cy={yForPressure(point.pressureDropKPa)}
          r={active ? 5 : 3.5}
          fill="white"
          stroke="#467fa3"
          strokeWidth={active ? 2.2 : 1.4}
        />
      </g>
    );
  };

  return (
    <>
      <div className="curve-legend">
        <span>
          <i className="curve-key a" />
          {compare
            ? `A 方案 · 当前 ${flowA.toFixed(1)} L/min`
            : `当前工况 · ${flowA.toFixed(1)} L/min`}
        </span>
        {compare && (
          <span>
            <i className="curve-key b" style={{ opacity: 0.65 }} />B 方案 · 当前{" "}
            {flowB.toFixed(1)} L/min
          </span>
        )}
        <span
          style={{
            marginLeft: "auto",
            color: "#718991",
            fontSize: "var(--fs-xs)",
          }}
        >
          实线：槽均温 / 端部热点　虚线：水套压降（右轴）
        </span>
      </div>
      <div className="chart-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          data-testid="q-sweep-chart"
          aria-label="流量—温升与水套压降曲线，可点击或拖动选择流量"
          onPointerDown={(event) => {
            draggingRef.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            selectFromPointer(event.clientX);
          }}
          onPointerMove={(event) => {
            if (draggingRef.current) selectFromPointer(event.clientX);
          }}
          onPointerUp={(event) => {
            draggingRef.current = false;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
        >
          <text x={MARGIN.left} y={13} className="chart-axis-unit">
            温度 ℃
          </text>
          <text x={WIDTH - MARGIN.right + 8} y={13} className="chart-axis-unit">
            压降 kPa
          </text>
          {Array.from({ length: 6 }, (_, index) => {
            const tick = minimumC + ((maximumC - minimumC) * index) / 5;
            const y = yForTemperature(tick);
            return (
              <g key={tick}>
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
                  {tick.toFixed(0)}
                </text>
                <text
                  x={WIDTH - MARGIN.right + 9}
                  y={y + 4}
                  className="chart-tick"
                >
                  {((maximumPressure * index) / 5).toFixed(0)}
                </text>
              </g>
            );
          })}
          {[1, 5, 10, 15, 20, 25].map((tick) => {
            const x = xForFlow(tick);
            return (
              <g key={tick}>
                <line
                  x1={x}
                  x2={x}
                  y1={MARGIN.top}
                  y2={HEIGHT - MARGIN.bottom}
                  className="chart-grid-line vertical"
                />
                <text
                  x={x}
                  y={HEIGHT - 14}
                  textAnchor="middle"
                  className="chart-tick"
                >
                  {tick}
                </text>
              </g>
            );
          })}
          <text
            x={MARGIN.left + PLOT_WIDTH / 2}
            y={HEIGHT - 2}
            textAnchor="middle"
            className="chart-axis-unit"
          >
            流量 Q / L·min⁻¹
          </text>
          <line
            x1={MARGIN.left}
            x2={WIDTH - MARGIN.right}
            y1={yForTemperature(insulationLimitC)}
            y2={yForTemperature(insulationLimitC)}
            className="warning-line"
          />
          <text
            x={WIDTH - MARGIN.right - 4}
            y={yForTemperature(insulationLimitC) - 5}
            textAnchor="end"
            className="warning-label"
          >
            绝缘红线 {insulationLimitC} ℃
          </text>
          {[
            { sweep: sweepA, color: "#1b9f95", opacity: 1 },
            { sweep: sweepB, color: "#e58c48", opacity: compare ? 0.62 : 0 },
          ].map(({ sweep, color, opacity }) => (
            <g key={color} opacity={opacity}>
              <path
                d={pathFor(sweep.points, "slotMeanC")}
                fill="none"
                stroke={color}
                strokeWidth="2.8"
                strokeLinejoin="round"
              />
              <path
                d={pathFor(sweep.points, "hotspotC")}
                fill="none"
                stroke={color}
                strokeWidth="2.8"
                strokeLinejoin="round"
              />
              <path
                d={pathFor(sweep.points, "pressureDropKPa")}
                fill="none"
                stroke="#467fa3"
                strokeWidth="2"
                strokeDasharray="6 4"
              />
            </g>
          ))}
          {compare && marker(sweepA.points, flowA, activeCase === "A")}
          {marker(
            compare ? sweepB.points : sweepA.points,
            compare ? flowB : flowA,
            !compare || activeCase === "B",
          )}
        </svg>
        {(sweepA.error || (compare && sweepB.error)) && (
          <div
            role="alert"
            style={{ color: "#b45c48", fontSize: "var(--fs-xs)" }}
          >
            部分流量点求解失败：{sweepA.error || sweepB.error}
          </div>
        )}
      </div>
    </>
  );
}

export default function TimelinePanel({
  experimentMode,
  activeCase,
  resultMode,
  transientA,
  transientB,
  flowA,
  flowB,
  frameIndex,
  playing,
  speed,
  pending,
  selectedPart,
  insulationLimitC,
  magnetLimitC,
  missionProfileId,
  s1InputA,
  s1InputB,
  snapshot,
  conductances,
  effectiveUaWK,
  colorMaxC,
  tab,
  onTabChange,
  onSelectPart,
  onFlowSelect,
  onFrameChange,
  onPlayingChange,
  onSpeedChange,
  onResultModeChange,
}: TimelinePanelProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);
  const [temperatureMode, setTemperatureMode] =
    useState<TemperatureMode>("rise");
  const [axisFocus, setAxisFocus] = useState(true);
  const compare = experimentMode === "ab";
  const steadyTimeline = resultMode === "steady" && tab === "timeline";
  const activeTransient = compare
    ? activeCase === "A"
      ? transientA
      : transientB
    : transientA;
  const activeFlow = compare ? (activeCase === "A" ? flowA : flowB) : flowA;
  const activeCaseLabel = compare ? activeCase : "单工况";
  const frame =
    activeTransient?.frames[
      Math.min(frameIndex, activeTransient.frameCount - 1)
    ];
  const initialA = transientA
    ? initialValue(transientA.frames[0], selectedPart)
    : 35;
  const initialB = transientB
    ? initialValue(transientB.frames[0], selectedPart)
    : 35;
  const initial = compare
    ? activeCase === "A"
      ? initialA
      : initialB
    : initialA;
  const warningC =
    selectedPart === "magnet" || selectedPart === "rotorIron"
      ? magnetLimitC
      : insulationLimitC;
  const warningRise = warningC - initial;
  const hotspotRiseA =
    selectedPart === "winding" && transientA
      ? Math.max(
          ...transientA.frames.map((timeFrame) => timeFrame.endWindingHotspotC),
        ) - transientA.frames[0].endWindingHotspotC
      : 0;
  const hotspotRiseB =
    selectedPart === "winding" && transientB
      ? Math.max(
          ...transientB.frames.map((timeFrame) => timeFrame.endWindingHotspotC),
        ) - transientB.frames[0].endWindingHotspotC
      : 0;
  const riseMaximum = Math.max(
    90,
    Math.ceil((warningRise + Math.max(hotspotRiseA, hotspotRiseB) + 10) / 10) *
      10,
  );
  const absoluteMinimum = Math.floor(
    Math.min(initialA, initialB, warningC) - 5,
  );
  const absoluteMaximum = Math.ceil(
    Math.max(
      initialA + warningRise,
      initialB + warningRise,
      warningC,
      initialA + hotspotRiseA,
      initialB + hotspotRiseB,
    ) + 5,
  );
  const fullRangeMinimum = temperatureMode === "rise" ? 0 : absoluteMinimum;
  const fullRangeMaximum =
    temperatureMode === "rise" ? riseMaximum : absoluteMaximum;
  const focusedDomain = useMemo(() => {
    const values: number[] = [];
    for (const result of [transientA, transientB]) {
      if (!result || (result === transientB && !compare)) continue;
      for (const timeFrame of result.frames) {
        values.push(
          transientValue(
            timeFrame,
            selectedPart,
            temperatureMode,
            initialValue(result.frames[0], selectedPart),
          ),
        );
        if (selectedPart === "winding") {
          values.push(
            temperatureMode === "rise"
              ? timeFrame.endWindingHotspotC -
                  result.frames[0].endWindingHotspotC
              : timeFrame.endWindingHotspotC,
          );
        }
      }
    }
    return focusedTemperatureDomain(values);
  }, [transientA, transientB, compare, selectedPart, temperatureMode]);
  const yMinimum = axisFocus ? focusedDomain.minimum : fullRangeMinimum;
  const yMaximum = axisFocus ? focusedDomain.maximum : fullRangeMaximum;
  const yForValue = (value: number) =>
    MARGIN.top +
    PLOT_HEIGHT -
    ((Math.max(yMinimum, Math.min(yMaximum, value)) - yMinimum) /
      (yMaximum - yMinimum)) *
      PLOT_HEIGHT;
  const valueFor =
    (result: EngineeringTransientResult) => (timeFrame: ThermalFrame) =>
      transientValue(
        timeFrame,
        selectedPart,
        temperatureMode,
        initialValue(result.frames[0], selectedPart),
      );
  const pathA = useMemo(
    () =>
      transientA ? curvePath(transientA, valueFor(transientA), yForValue) : "",
    [transientA, selectedPart, temperatureMode, yMinimum, yMaximum],
  );
  const pathB = useMemo(
    () =>
      transientB ? curvePath(transientB, valueFor(transientB), yForValue) : "",
    [transientB, selectedPart, temperatureMode, yMinimum, yMaximum],
  );
  const hotspotPath = (result: EngineeringTransientResult) =>
    curvePath(
      result,
      (timeFrame: EngineeringFrame) =>
        temperatureMode === "rise"
          ? timeFrame.endWindingHotspotC - result.frames[0].endWindingHotspotC
          : timeFrame.endWindingHotspotC,
      yForValue,
    );
  const hotspotPathA = useMemo(
    () =>
      selectedPart === "winding" && transientA ? hotspotPath(transientA) : "",
    [transientA, selectedPart, temperatureMode, yMinimum, yMaximum],
  );
  const hotspotPathB = useMemo(
    () =>
      selectedPart === "winding" && transientB ? hotspotPath(transientB) : "",
    [transientB, selectedPart, temperatureMode, yMinimum, yMaximum],
  );
  const areaA = useMemo(
    () =>
      transientA
        ? curveAreaPath(transientA, valueFor(transientA), yForValue)
        : "",
    [transientA, selectedPart, temperatureMode, yMinimum, yMaximum],
  );
  const areaB = useMemo(
    () =>
      transientB
        ? curveAreaPath(transientB, valueFor(transientB), yForValue)
        : "",
    [transientB, selectedPart, temperatureMode, yMinimum, yMaximum],
  );
  const sweep = useMemo(
    () => ({
      a: steadyTimeline ? safeQSweep(s1InputA) : { points: [], error: "" },
      b:
        steadyTimeline && compare && s1InputB
          ? safeQSweep(s1InputB)
          : { points: [], error: "" },
    }),
    [steadyTimeline, compare, s1InputA, s1InputB],
  );
  const timeSeconds = frameIndex * 0.5;
  const cursorX = xForTime(timeSeconds);
  const cursorValue = frame
    ? transientValue(frame, selectedPart, temperatureMode, initial)
    : 0;
  const warningValue =
    temperatureMode === "rise" ? warningC - initial : warningC;
  const warningVisible = warningValue >= yMinimum && warningValue <= yMaximum;
  const energy = activeTransient?.energy;
  const aging = activeTransient?.insulationAging;
  const peakSummary = activeTransient?.peakSummary;
  const peakPassWithActiveLimit = peakSummary
    ? peakSummary.peakHotspotC <= insulationLimitC &&
      peakSummary.peakMagnetC <= magnetLimitC
    : true;
  const peakHotspotChartValue =
    peakSummary && activeTransient
      ? temperatureMode === "rise"
        ? peakSummary.peakHotspotC -
          activeTransient.frames[0].endWindingHotspotC
        : peakSummary.peakHotspotC
      : undefined;
  const missionSegments = MISSION_PROFILES[missionProfileId]?.segments ?? [];
  const partLabel = PART_LABELS[selectedPart];
  const unit = temperatureMode === "rise" ? "K" : "℃";

  const selectFromPointer = (clientX: number) => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return;
    const point = new DOMPoint(clientX, 0).matrixTransform(matrix.inverse());
    const seconds = ((point.x - MARGIN.left) / PLOT_WIDTH) * 1800;
    onFrameChange(Math.max(0, Math.min(3600, Math.round(seconds / 0.5))));
  };

  return (
    <section
      className={`timeline-panel panel ${selectedPart === "winding" ? "winding-selected" : ""}`}
      aria-label="热结果时间轴、流量扫描、S1 外特性与七节点热流网"
    >
      <div className="timeline-heading">
        <div>
          <span className="eyebrow">ENGINEERING WORKBENCH</span>
          <h2>
            {tab === "network"
              ? "7 节点热流网"
              : tab === "s1"
                ? "S1 外特性 Map"
                : steadyTimeline
                  ? "流量–温升 Q–Sweep"
                  : `${partLabel}${temperatureMode === "rise" ? "温升曲线" : "温度曲线"}`}
            <small>
              {tab === "network"
                ? "线宽正比于实时传递热功率 (W) · 点击任意节点可同步高亮上方三维电机部件"
                : tab === "s1"
                  ? "连续安全转矩 / 功率包络"
                  : steadyTimeline
                    ? qSweepSubtitle(s1InputA.config.pumpId, missionProfileId)
                    : `${temperatureMode === "rise" ? "相对各自初温" : "绝对温度"} · ${axisFocus ? "聚焦实际温差 · 12% 留白" : "含安全红线全量程"} · ${MISSION_PROFILES[missionProfileId].label}`}
            </small>
          </h2>
        </div>
        <div className="timeline-heading-actions">
          {pending && (
            <span className="calculating-pill">
              <i />
              正在计算当前方案
            </span>
          )}
          {steadyTimeline && (
            <button
              onClick={() => onResultModeChange("transient")}
              style={{
                padding: "6px 9px",
                border: "1px solid #a8cfc9",
                borderRadius: 6,
                background: "#eff9f7",
                color: "#087b75",
                fontSize: "var(--fs-xs)",
              }}
            >
              返回瞬态回放
            </button>
          )}
          <div className="chart-tabs" role="tablist" aria-label="图表页签">
            <button
              role="tab"
              aria-selected={tab === "timeline"}
              className={tab === "timeline" ? "active" : ""}
              onClick={() => onTabChange("timeline")}
            >
              {resultMode === "steady" ? "流量–温升 Q–Sweep" : "瞬态曲线"}
            </button>
            <button
              role="tab"
              aria-selected={tab === "s1"}
              className={tab === "s1" ? "active" : ""}
              onClick={() => onTabChange("s1")}
            >
              S1 外特性 Map
            </button>
            <button
              role="tab"
              aria-selected={tab === "network"}
              className={tab === "network" ? "active" : ""}
              onClick={() => onTabChange("network")}
            >
              7 节点热流网
            </button>
          </div>
          <div className="segmented light" aria-label="热结果模式">
            <button
              className={resultMode === "steady" ? "active" : ""}
              onClick={() => onResultModeChange("steady")}
            >
              独立额定稳态
            </button>
            <button
              className={resultMode === "transient" ? "active" : ""}
              onClick={() => onResultModeChange("transient")}
            >
              0–1800 s 瞬态
            </button>
          </div>
        </div>
      </div>

      {tab === "network" ? (
        snapshot ? (
          <div className="thermal-network-panel">
            <ThermalNetworkDiagram
              snapshot={snapshot}
              conductances={conductances}
              effectiveUaWK={effectiveUaWK}
              colorMaxC={colorMaxC}
              selectedPart={selectedPart}
              onSelectPart={onSelectPart}
            />
          </div>
        ) : (
          <div className="chart-empty">当前没有可显示的有效热流网络。</div>
        )
      ) : tab === "s1" ? (
        <S1MapChart inputA={s1InputA} inputB={s1InputB} compare={compare} />
      ) : steadyTimeline ? (
        <QSweepChart
          sweepA={sweep.a}
          sweepB={sweep.b}
          compare={compare}
          flowA={flowA}
          flowB={flowB}
          activeCase={activeCase}
          insulationLimitC={insulationLimitC}
          onFlowSelect={onFlowSelect}
        />
      ) : (
        <>
          {peakSummary && resultMode === "transient" && (
            <div
              className={`transient-peak-banner ${peakPassWithActiveLimit ? "pass" : "warn"}`}
              data-testid="transient-peak-banner"
            >
              <span className="peak-verdict-pill">
                {peakPassWithActiveLimit
                  ? "✅ S2 / 路谱峰值通过"
                  : "⚠️ 路谱瞬态峰值超红线"}
              </span>
              <span>
                全程最高热点{" "}
                <b>
                  {peakSummary.peakHotspotC.toFixed(1)} ℃ @{" "}
                  {peakSummary.peakHotspotTimeS.toFixed(1)} s
                </b>{" "}
                <small>
                  (余量{" "}
                  {(insulationLimitC - peakSummary.peakHotspotC >= 0
                    ? "+"
                    : "") +
                    (insulationLimitC - peakSummary.peakHotspotC).toFixed(1)}{" "}
                  K)
                </small>
              </span>
              <span>
                最高磁钢 <b>{peakSummary.peakMagnetC.toFixed(1)} ℃</b>
              </span>
              <span>
                峰值总热源{" "}
                <b>{(peakSummary.peakTotalLossW / 1000).toFixed(2)} kW</b>
              </span>
              <button
                type="button"
                className="jump-peak-btn"
                data-testid="jump-to-peak-btn"
                onClick={() => {
                  onPlayingChange(false);
                  onFrameChange(
                    Math.max(
                      0,
                      Math.min(
                        3600,
                        Math.round(peakSummary.peakHotspotTimeS / 0.5),
                      ),
                    ),
                  );
                }}
              >
                🎯 跳至尖峰时刻 ({peakSummary.peakHotspotTimeS.toFixed(0)} s)
              </button>
            </div>
          )}
          <div className="curve-legend">
            {compare ? (
              <>
                <span>
                  <i className="curve-key a" />A 组 · {flowA.toFixed(1)} L/min
                </span>
                <span>
                  <i className="curve-key b" />B 组 · {flowB.toFixed(1)} L/min
                </span>
                {Math.abs(flowA - flowB) < 1e-9 && <em>同流量曲线重合</em>}
              </>
            ) : (
              <span>
                <i className="curve-key a" />
                单工况 · {flowA.toFixed(1)} L/min
              </span>
            )}
            {selectedPart === "winding" && (
              <span>
                <i style={{ width: 16, borderTop: "2px dashed #e58c48" }} />
                端部热点峰值
              </span>
            )}
            <div
              className="segmented light"
              aria-label="温度显示模式"
              style={{ marginLeft: "auto" }}
            >
              <button
                className={temperatureMode === "rise" ? "active" : ""}
                onClick={() => setTemperatureMode("rise")}
              >
                温升 K
              </button>
              <button
                className={temperatureMode === "absolute" ? "active" : ""}
                onClick={() => setTemperatureMode("absolute")}
              >
                绝对温度 ℃
              </button>
            </div>
            <div
              className="segmented light axis-focus-toggle"
              aria-label="瞬态纵轴范围"
            >
              <button
                className={axisFocus ? "active" : ""}
                onClick={() => setAxisFocus(true)}
              >
                聚焦温差细节
              </button>
              <button
                className={axisFocus ? "" : "active"}
                onClick={() => setAxisFocus(false)}
              >
                显示红线全量程
              </button>
            </div>
          </div>
          <div className="chart-wrap">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              role="img"
              aria-label={`A/B ${partLabel}${temperatureMode === "rise" ? "温升" : "温度"}曲线，可点击或拖动选择时间`}
              onPointerDown={(event) => {
                draggingRef.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                selectFromPointer(event.clientX);
              }}
              onPointerMove={(event) => {
                if (draggingRef.current) selectFromPointer(event.clientX);
              }}
              onPointerUp={(event) => {
                draggingRef.current = false;
                event.currentTarget.releasePointerCapture(event.pointerId);
              }}
              onPointerCancel={() => {
                draggingRef.current = false;
              }}
            >
              <defs>
                <linearGradient id="curve-fill-a" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#22a99e" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#22a99e" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="curve-fill-b" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#e58c48" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#e58c48" stopOpacity="0" />
                </linearGradient>
              </defs>
              <text x={MARGIN.left} y={13} className="chart-axis-unit">
                {temperatureMode === "rise" ? "温升 K" : "绝对温度 ℃"}
              </text>
              {Array.from(
                { length: 7 },
                (_, index) => yMinimum + ((yMaximum - yMinimum) / 6) * index,
              ).map((tick) => (
                <g key={tick}>
                  <line
                    x1={MARGIN.left}
                    x2={WIDTH - MARGIN.right}
                    y1={yForValue(tick)}
                    y2={yForValue(tick)}
                    className="chart-grid-line"
                  />
                  <text
                    x={MARGIN.left - 10}
                    y={yForValue(tick) + 4}
                    textAnchor="end"
                    className="chart-tick"
                  >
                    {tick.toFixed(0)}
                  </text>
                </g>
              ))}
              {[0, 300, 600, 900, 1200, 1500, 1800].map((tick) => (
                <g key={tick}>
                  <line
                    x1={xForTime(tick)}
                    x2={xForTime(tick)}
                    y1={MARGIN.top}
                    y2={HEIGHT - MARGIN.bottom}
                    className="chart-grid-line vertical"
                  />
                  <text
                    x={xForTime(tick)}
                    y={HEIGHT - 14}
                    textAnchor="middle"
                    className="chart-tick"
                  >
                    {tick}
                  </text>
                </g>
              ))}
              {missionProfileId === "standard_step" ? (
                <>
                  <line
                    x1={xForTime(600)}
                    x2={xForTime(600)}
                    y1={MARGIN.top}
                    y2={HEIGHT - MARGIN.bottom}
                    className="step-line"
                  />
                  <text
                    x={xForTime(600) + 7}
                    y={MARGIN.top + 12}
                    className="step-label"
                  >
                    600 s 标准阶跃标记
                  </text>
                </>
              ) : (
                missionSegments
                  .filter((segment) => segment.startS > 0)
                  .map((segment) => (
                    <g key={`${segment.startS}-${segment.label}`}>
                      <line
                        x1={xForTime(segment.startS)}
                        x2={xForTime(segment.startS)}
                        y1={MARGIN.top}
                        y2={HEIGHT - MARGIN.bottom}
                        className="step-line"
                      />
                      {segment.currentMultiplier >= 1.4 && (
                        <text
                          x={xForTime(segment.startS) + 5}
                          y={MARGIN.top + 12}
                          className="step-label"
                        >
                          {segment.label}
                        </text>
                      )}
                    </g>
                  ))
              )}
              {warningVisible && (
                <>
                  <line
                    x1={MARGIN.left}
                    x2={WIDTH - MARGIN.right}
                    y1={yForValue(warningValue)}
                    y2={yForValue(warningValue)}
                    className="warning-line"
                  />
                  <text
                    x={WIDTH - MARGIN.right - 4}
                    y={yForValue(warningValue) - 5}
                    textAnchor="end"
                    className="warning-label"
                  >
                    {selectedPart === "magnet" || selectedPart === "rotorIron"
                      ? `退磁红线 ${warningC} ℃`
                      : `绝缘红线 ${warningC} ℃`}
                  </text>
                </>
              )}
              {!warningVisible && axisFocus && (
                <text
                  x={WIDTH - MARGIN.right - 4}
                  y={MARGIN.top + 12}
                  textAnchor="end"
                  className="warning-label"
                >
                  红线 {warningC} ℃ 在聚焦范围外
                </text>
              )}
              {transientA && (
                <path
                  d={areaA}
                  fill="url(#curve-fill-a)"
                  className="curve-area"
                />
              )}
              {transientB && compare && (
                <path
                  d={areaB}
                  fill="url(#curve-fill-b)"
                  className="curve-area"
                />
              )}
              {transientA && <path d={pathA} className="curve-path curve-a" />}
              {transientB && compare && (
                <path d={pathB} className="curve-path curve-b" />
              )}
              {selectedPart === "winding" && transientA && (
                <path
                  d={hotspotPathA}
                  fill="none"
                  stroke="#e58c48"
                  strokeWidth="2.3"
                  strokeDasharray="7 5"
                  className="hotspot-curve"
                />
              )}
              {selectedPart === "winding" && transientB && compare && (
                <path
                  d={hotspotPathB}
                  fill="none"
                  stroke="#e58c48"
                  strokeWidth="2.3"
                  strokeDasharray="7 5"
                  opacity="0.62"
                  className="hotspot-curve"
                />
              )}
              {selectedPart === "winding" &&
                peakSummary &&
                peakHotspotChartValue !== undefined && (
                  <g className="peak-hotspot-pin">
                    <circle
                      cx={xForTime(peakSummary.peakHotspotTimeS)}
                      cy={yForValue(peakHotspotChartValue)}
                      r="5.5"
                      fill="#d95338"
                      stroke="#ffffff"
                      strokeWidth="1.8"
                    />
                  </g>
                )}
              {activeTransient && frame && (
                <g className="chart-cursor">
                  <line
                    x1={cursorX}
                    x2={cursorX}
                    y1={MARGIN.top}
                    y2={HEIGHT - MARGIN.bottom}
                  />
                  <circle cx={cursorX} cy={yForValue(cursorValue)} r="5" />
                  <g
                    transform={`translate(${Math.min(WIDTH - 184, Math.max(MARGIN.left, cursorX + 10))}, ${MARGIN.top + 26})`}
                  >
                    <rect
                      width="174"
                      height={
                        missionProfileId !== "standard_step" &&
                        frame.instantSpeedRpm !== undefined &&
                        frame.instantTorqueNm !== undefined
                          ? "56"
                          : "42"
                      }
                      rx="6"
                    />
                    <text x="9" y="16">
                      {formatSimulationTime(frameIndex)} · {activeCaseLabel}{" "}
                      {activeFlow.toFixed(1)} L/min
                    </text>
                    <text x="9" y="32">
                      {partLabel} {cursorValue.toFixed(1)} {unit}
                    </text>
                    {missionProfileId !== "standard_step" &&
                      frame.instantSpeedRpm !== undefined &&
                      frame.instantTorqueNm !== undefined && (
                        <text x="9" y="47" fill="#c7e8e4">
                          {frame.instantSpeedRpm.toFixed(0)} rpm ·{" "}
                          {frame.instantTorqueNm.toFixed(1)} N·m
                        </text>
                      )}
                  </g>
                </g>
              )}
            </svg>
          </div>
          <div className="playback-bar">
            <button
              className="play-button"
              disabled={resultMode === "steady"}
              onClick={() => onPlayingChange(!playing)}
            >
              {playing ? "暂停" : "播放"}
            </button>
            <div className="speed-buttons" aria-label="播放倍速">
              {([1, 10, 60] as const).map((value) => (
                <button
                  key={value}
                  disabled={resultMode === "steady"}
                  className={speed === value ? "active" : ""}
                  onClick={() => onSpeedChange(value)}
                >
                  ×{value}
                </button>
              ))}
            </div>
            <strong className="time-readout">
              {formatSimulationTime(frameIndex)} <small>/ 30:00.0</small>
            </strong>
            <input
              type="range"
              min="0"
              max="3600"
              step="1"
              value={frameIndex}
              disabled={resultMode === "steady"}
              onChange={(event) => onFrameChange(Number(event.target.value))}
              aria-label="瞬态时间轴"
              style={
                {
                  "--range-progress": `${(frameIndex / 3600) * 100}%`,
                } as React.CSSProperties
              }
            />
            <div className="time-jumps">
              {[
                { label: "0 s", frame: 0 },
                { label: "600 s", frame: 1200 },
                { label: "720 s", frame: 1440 },
                { label: "1800 s", frame: 3600 },
              ].map((jump) => (
                <button
                  key={jump.frame}
                  disabled={resultMode === "steady"}
                  onClick={() => onFrameChange(jump.frame)}
                >
                  {jump.label}
                </button>
              ))}
            </div>
          </div>
          {energy && resultMode === "transient" && (
            <div className="energy-summary">
              <span>
                累计输入 <b>{(energy.inputJ / 1000).toFixed(2)} kJ</b>
              </span>
              <span>
                水带走 <b>{(energy.waterJ / 1000).toFixed(2)} kJ</b>
              </span>
              <span>
                空气 <b>{(energy.airJ / 1000).toFixed(2)} kJ</b>
              </span>
              <span>
                固体储热 <b>{(energy.storageJ / 1000).toFixed(2)} kJ</b>
              </span>
              <span>
                相对残差{" "}
                <b>{(energy.relativeResidual * 100).toExponential(1)}%</b>
              </span>
              {aging && (
                <>
                  <span>
                    寿命消耗 <b>{aging.equivalentRatedHours.toFixed(3)} h</b>
                  </span>
                  <span>
                    平均 AF <b>{aging.meanAcceleration.toFixed(2)}×</b>
                  </span>
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
