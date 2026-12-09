import { temperatureToCss } from "../thermal/colorScale";
import type { ThermalConductances, ThermalSnapshot } from "../thermal/types";
import {
  PART_LABELS,
  SOLID_PART_IDS,
  type MotorPartId,
} from "../viewer/geometry";

interface ThermalNetworkDiagramProps {
  snapshot: ThermalSnapshot;
  conductances?: ThermalConductances;
  effectiveUaWK?: number;
  colorMaxC: 125 | 180;
  selectedPart?: MotorPartId;
  onSelectPart?: (part: MotorPartId) => void;
}

export const NETWORK_NODE_WIDTH = 124;
export const NETWORK_NODE_HEIGHT = 64;
const NODE_CLEARANCE_PX = 4;

const POSITIONS: Record<MotorPartId, [number, number]> = {
  winding: [85, 86],
  statorTeeth: [295, 86],
  statorYoke: [505, 86],
  rotorIron: [295, 250],
  magnet: [85, 250],
  housing: [715, 250],
  jacketWall: [715, 86],
  coolant: [905, 86],
  shaft: [295, 382],
};

const EDGES: Array<{
  a: MotorPartId;
  b: MotorPartId;
  id: keyof ThermalConductances;
}> = [
  { a: "winding", b: "statorTeeth", id: "winding-statorTeeth" },
  { a: "statorTeeth", b: "statorYoke", id: "statorTeeth-statorYoke" },
  { a: "statorYoke", b: "jacketWall", id: "statorYoke-jacketWall" },
  { a: "statorTeeth", b: "rotorIron", id: "statorTeeth-rotorIron" },
  { a: "rotorIron", b: "magnet", id: "rotorIron-magnet" },
  { a: "statorYoke", b: "housing", id: "statorYoke-housing" },
  { a: "housing", b: "jacketWall", id: "housing-jacketWall" },
  { a: "housing", b: "shaft", id: "housing-ambient" },
  { a: "jacketWall", b: "coolant", id: "jacketWall-water" },
];

const LABEL_OFFSETS: Record<keyof ThermalConductances, [number, number]> = {
  "winding-statorTeeth": [0, -44],
  "statorTeeth-statorYoke": [0, -38],
  "statorYoke-jacketWall": [0, -38],
  "statorTeeth-rotorIron": [0, 0],
  "statorYoke-housing": [-48, 12],
  "housing-jacketWall": [58, 0],
  "rotorIron-magnet": [0, 42],
  "housing-ambient": [0, 0],
  "jacketWall-water": [0, -38],
};

function temperatureFor(
  snapshot: ThermalSnapshot,
  part: MotorPartId,
): number | undefined {
  if (part === "coolant") return (snapshot.inletC + snapshot.outletC) / 2;
  if (part === "shaft") return undefined;
  return snapshot.nodeTemperatures[part];
}

export function clipSegmentToNode(
  start: readonly [number, number],
  end: readonly [number, number],
  nodeCenter: readonly [number, number],
  clearance = NODE_CLEARANCE_PX,
): { start: [number, number]; end: [number, number] } {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return { start: [...start], end: [...end] };
  const halfWidth = NETWORK_NODE_WIDTH / 2 + clearance;
  const halfHeight = NETWORK_NODE_HEIGHT / 2 + clearance;
  const unitX = dx / length;
  const unitY = dy / length;
  const edgeDistance = Math.min(
    halfWidth / Math.max(Math.abs(unitX), 1e-9),
    halfHeight / Math.max(Math.abs(unitY), 1e-9),
  );
  return {
    start: [
      nodeCenter[0] + unitX * edgeDistance,
      nodeCenter[1] + unitY * edgeDistance,
    ],
    end: [
      nodeCenter[0] - unitX * edgeDistance,
      nodeCenter[1] - unitY * edgeDistance,
    ],
  };
}

export function computeEdgeHeatFlowW(
  id: keyof ThermalConductances,
  tempA: number | undefined,
  tempB: number | undefined,
  snapshot: ThermalSnapshot,
  conductances?: ThermalConductances,
  _effectiveUaWK?: number,
): number {
  if (id === "housing-ambient") return snapshot.airHeatW;
  if (id === "jacketWall-water") {
    return "jacketHeatW" in snapshot && snapshot.jacketHeatW !== undefined
      ? snapshot.jacketHeatW
      : snapshot.waterHeatW;
  }
  const conductance = conductances?.[id];
  if (!conductance || tempA === undefined || tempB === undefined) return 0;
  return conductance * (tempA - tempB);
}

export function thermalEdgeStrokeWidth(heatFlowW: number): number {
  return 2 + Math.min(6, Math.abs(heatFlowW) / 180);
}

function resistanceLabel(
  id: keyof ThermalConductances,
  conductances?: ThermalConductances,
  effectiveUaWK?: number,
): string {
  if (id === "jacketWall-water") {
    return `R ${effectiveUaWK ? (1 / effectiveUaWK).toFixed(4) : "—"} K/W`;
  }
  const conductance = conductances?.[id];
  return conductance ? `R ${(1 / conductance).toFixed(4)} K/W` : "R —";
}

export default function ThermalNetworkDiagram({
  snapshot,
  conductances,
  effectiveUaWK,
  colorMaxC,
  selectedPart,
  onSelectPart,
}: ThermalNetworkDiagramProps) {
  const totalStorageW = "storageW" in snapshot ? snapshot.storageW : 0;
  const sprayHeatW =
    "sprayHeatW" in snapshot && snapshot.sprayHeatW !== undefined
      ? snapshot.sprayHeatW
      : 0;
  const sprayConductanceWK =
    "sprayConductanceWK" in snapshot &&
    snapshot.sprayConductanceWK !== undefined
      ? snapshot.sprayConductanceWK
      : 0;
  const nodeStorageW =
    "nodeStorageW" in snapshot ? snapshot.nodeStorageW : undefined;
  const edgeModels = EDGES.map((edge) => {
    const tempA = temperatureFor(snapshot, edge.a);
    const tempB = temperatureFor(snapshot, edge.b);
    const heatFlowW = computeEdgeHeatFlowW(
      edge.id,
      tempA,
      tempB,
      snapshot,
      conductances,
      effectiveUaWK,
    );
    const deltaT =
      tempA !== undefined && tempB !== undefined ? Math.abs(tempA - tempB) : 0;
    const from =
      tempA !== undefined && tempB !== undefined && tempB > tempA
        ? POSITIONS[edge.b]
        : POSITIONS[edge.a];
    const to =
      from === POSITIONS[edge.a] ? POSITIONS[edge.b] : POSITIONS[edge.a];
    const sourceClip = clipSegmentToNode(from, to, from);
    const targetClip = clipSegmentToNode(to, from, to);
    const [midX, midY] = [
      (POSITIONS[edge.a][0] + POSITIONS[edge.b][0]) / 2,
      (POSITIONS[edge.a][1] + POSITIONS[edge.b][1]) / 2,
    ];
    const [offsetX, offsetY] = LABEL_OFFSETS[edge.id];
    return {
      ...edge,
      heatFlowW,
      deltaT,
      from: sourceClip.start,
      to: targetClip.start,
      labelX: midX + offsetX,
      labelY: midY + offsetY,
      resistance: resistanceLabel(edge.id, conductances, effectiveUaWK),
      strokeWidth: thermalEdgeStrokeWidth(heatFlowW),
    };
  });
  const bottleneck = edgeModels
    .filter(
      (edge) => edge.id !== "housing-ambient" && edge.id !== "jacketWall-water",
    )
    .reduce<(typeof edgeModels)[number] | undefined>(
      (largest, edge) =>
        !largest || edge.deltaT > largest.deltaT ? edge : largest,
      undefined,
    );

  const renderNode = (
    part: MotorPartId,
    label: string,
    temperatureText: string,
    fill: string,
    stroke: string,
    storageText?: string,
    dashed = false,
  ) => {
    const [x, y] = POSITIONS[part];
    const selected = selectedPart === part;
    return (
      <g
        key={part}
        className={`network-node${onSelectPart ? " clickable" : ""}`}
        role={onSelectPart ? "button" : undefined}
        tabIndex={onSelectPart ? 0 : undefined}
        aria-label={onSelectPart ? `选择${label}` : undefined}
        onClick={() => onSelectPart?.(part)}
        onKeyDown={(event) => {
          if (onSelectPart && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            onSelectPart(part);
          }
        }}
      >
        {selected && (
          <rect
            x={x - NETWORK_NODE_WIDTH / 2 - 5}
            y={y - NETWORK_NODE_HEIGHT / 2 - 5}
            width={NETWORK_NODE_WIDTH + 10}
            height={NETWORK_NODE_HEIGHT + 10}
            rx="14"
            fill="none"
            stroke="#16a69b"
            strokeWidth="3.5"
          />
        )}
        <rect
          x={x - NETWORK_NODE_WIDTH / 2}
          y={y - NETWORK_NODE_HEIGHT / 2}
          width={NETWORK_NODE_WIDTH}
          height={NETWORK_NODE_HEIGHT}
          rx="10"
          fill={fill}
          fillOpacity="0.2"
          stroke={stroke}
          strokeWidth="2"
          strokeDasharray={dashed ? "4 3" : undefined}
        />
        <text
          x={x}
          y={y - 9}
          textAnchor="middle"
          className="network-node-label"
        >
          {label}
        </text>
        <text
          x={x}
          y={y + 10}
          textAnchor="middle"
          className="network-node-temp"
        >
          {temperatureText}
        </text>
        {storageText && (
          <text
            x={x}
            y={y + 27}
            textAnchor="middle"
            className="network-node-storage"
          >
            {storageText}
          </text>
        )}
      </g>
    );
  };

  const hasSprayBypass = Math.abs(sprayHeatW) > 0.5;
  return (
    <div className="thermal-network">
      <svg
        viewBox={hasSprayBypass ? "0 -58 980 488" : "0 0 980 430"}
        role="img"
        aria-label="七节点 RC 热阻网络拓扑图，线宽表示实时热流功率"
      >
        <defs>
          <marker
            id="network-arrow-direct-spray"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M0 0L10 5L0 10z" fill="#0d9488" />
          </marker>
          {EDGES.map((edge) => (
            <marker
              key={edge.id}
              id={`network-arrow-${edge.id}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path
                d="M0 0L10 5L0 10z"
                fill={bottleneck?.id === edge.id ? "#e05a47" : "#5f8490"}
              />
            </marker>
          ))}
        </defs>
        <text
          x={490}
          y={hasSprayBypass ? -36 : 20}
          textAnchor="middle"
          className="network-conservation"
        >
          发热 + 流入 = 流出 + 固体储热 · Σ储热 {totalStorageW.toFixed(1)} W
        </text>
        {hasSprayBypass && (
          <g className="network-spray-bypass" data-testid="spray-bypass-arc">
            <path
              d="M 85 50 C 175 -20, 815 -20, 905 50"
              fill="none"
              stroke="#0d9488"
              strokeWidth={thermalEdgeStrokeWidth(sprayHeatW)}
              strokeDasharray="8 5"
              markerEnd="url(#network-arrow-direct-spray)"
            />
            <rect
              x={315}
              y={-22}
              width={360}
              height={24}
              rx="8"
              fill="#ecfdf5"
              stroke="rgba(13,148,136,0.55)"
            />
            <text
              x={495}
              y={-6}
              textAnchor="middle"
              className="network-edge-label"
              fill="#0f766e"
            >
              {`⚡ 端部喷油直冷 ${Math.abs(sprayHeatW).toFixed(0)} W · R ${sprayConductanceWK > 0 ? (1 / sprayConductanceWK).toFixed(4) : "—"} K/W（绕过槽绝缘）`}
            </text>
          </g>
        )}
        {edgeModels.map((edge) => {
          const isBottleneck = bottleneck?.id === edge.id;
          return (
            <line
              key={edge.id}
              x1={edge.from[0]}
              y1={edge.from[1]}
              x2={edge.to[0]}
              y2={edge.to[1]}
              className={`network-edge${isBottleneck ? " bottleneck" : ""}`}
              stroke={isBottleneck ? "#e05a47" : "#5f8490"}
              strokeWidth={edge.strokeWidth}
              markerEnd={`url(#network-arrow-${edge.id})`}
            />
          );
        })}
        {edgeModels.map((edge) => {
          const isBottleneck = bottleneck?.id === edge.id;
          const label = `${Math.abs(edge.heatFlowW).toFixed(0)} W · ${edge.resistance}`;
          const bottleneckLabel = `瓶颈 ΔT ${edge.deltaT.toFixed(1)} K`;
          const labelWidth =
            Math.max(label.length, bottleneckLabel.length) * 6.2 + 18;
          const labelHeight = isBottleneck ? 36 : 22;
          return (
            <g key={edge.id} className="network-edge-label-group">
              <rect
                x={edge.labelX - labelWidth / 2}
                y={edge.labelY - labelHeight / 2}
                width={labelWidth}
                height={labelHeight}
                rx="8"
                fill="rgba(255,255,255,0.9)"
                stroke={
                  isBottleneck
                    ? "rgba(224,90,71,0.45)"
                    : "rgba(120,144,154,0.22)"
                }
              />
              <text
                x={edge.labelX}
                y={edge.labelY - (isBottleneck ? 5 : 4)}
                textAnchor="middle"
                className="network-edge-label"
              >
                {label}
              </text>
              {isBottleneck && (
                <text
                  x={edge.labelX}
                  y={edge.labelY + 11}
                  textAnchor="middle"
                  className="network-bottleneck-label"
                >
                  {bottleneckLabel}
                </text>
              )}
            </g>
          );
        })}
        {SOLID_PART_IDS.map((part) => {
          const temperature = temperatureFor(snapshot, part);
          const color =
            temperature !== undefined
              ? temperatureToCss(temperature, colorMaxC)
              : "#9aabb2";
          return renderNode(
            part,
            PART_LABELS[part],
            temperature !== undefined
              ? `${temperature.toFixed(1)} ℃`
              : "结构件",
            color,
            color,
            nodeStorageW?.[part] !== undefined
              ? `储热 ${nodeStorageW[part] >= 0 ? "+" : ""}${nodeStorageW[part].toFixed(1)} W`
              : "稳态 · 储热 0 W",
          );
        })}
        {renderNode(
          "coolant",
          "冷却液",
          `${snapshot.inletC.toFixed(1)} → ${snapshot.outletC.toFixed(1)} ℃`,
          "#dff4f1",
          "#54b7ad",
        )}
        {renderNode(
          "shaft",
          "环境 / 空气",
          "自然对流边界",
          "#eef2f3",
          "#9aabb2",
          undefined,
          true,
        )}
      </svg>
    </div>
  );
}
