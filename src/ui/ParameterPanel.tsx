import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  geometryMatchesBaseline,
  type BoundaryConditions,
  type ElectricalConfig,
  type MotorGeometry,
} from "../viewer/geometry";
import type {
  CoolingArchitecture,
  EngineeringConfig,
  RotorTopology,
} from "../thermal/engineeringModel";
import {
  CONDUCTORS,
  HOUSINGS,
  INSULATIONS,
  MAGNETS,
  STEELS,
  WIRE_DEFINITIONS,
  type ConductorId,
  type HousingId,
  type InsulationId,
  type MagnetId,
  type MaterialSelection,
  type SteelId,
  type WireType,
} from "../thermal/materials";
import {
  type PumpId,
  type Topology as WaterwayTopology,
} from "../thermal/hydraulics";
import type { CoolantId } from "../thermal/coolantProps";
import { solveThermalCalibration } from "../thermal/calibration";
import {
  FEM_LOSS_MAP_TEMPLATE_CSV,
  parseFemLossMapCsv,
  SAMPLE_MAXWELL_LOSS_MAP_CSV,
  summarizeFemLossMap,
} from "../thermal/femLossMap";
import {
  DUTY_CYCLE_TEMPLATE_CSV,
  MISSION_PROFILES,
  parseDutyCycleCsv,
  SAMPLE_DUTY_CYCLE_CSV,
  type MissionProfileId,
} from "../thermal/mission";
import PumpOperatingChart from "./PumpOperatingChart";
import { calibrationDraftForReset } from "./calibrationState";
import {
  coolantShortLabel,
  outerDiameterPhysicsNotice,
  rotorBasisLabel,
} from "./parameterGuidance";
import SchemeOptimizer from "./SchemeOptimizer";
import type { ExperimentMode, ResultMode } from "./experiment";

interface ParameterPanelProps {
  geometryDraft: MotorGeometry;
  electricalDraft: ElectricalConfig;
  boundaryDraft: BoundaryConditions;
  appliedGeometry: MotorGeometry;
  appliedElectrical: ElectricalConfig;
  appliedBoundaries: BoundaryConditions;
  geometryErrors: Record<string, string>;
  electricalErrors: Record<string, string>;
  engineering: EngineeringConfig;
  engineeringErrors: Record<string, string>;
  engineeringMessage?: string;
  onEngineeringChange: (patch: Partial<EngineeringConfig>) => void;
  onApplyCalibration: (slotScale: number, contactScale: number) => void;
  abMode: "flow" | "engineering";
  onAbModeChange: (mode: "flow" | "engineering") => void;
  onLockBaselineA: () => void;
  onComparisonPreset: (preset: "potting" | "coolant" | "topology") => void;
  experimentMode: ExperimentMode;
  resultMode: ResultMode;
  flowA: number;
  flowB: number;
  flowBInput: string;
  flowBError?: string;
  flowLMin: number;
  flowDraft: string;
  flowError?: string;
  effectiveFlowLMin?: number;
  activeHeatSources?: Record<string, number>;
  boundaryMessage?: string;
  onExperimentModeChange: (mode: ExperimentMode) => void;
  onResultModeChange: (mode: ResultMode) => void;
  onFlowBTextChange: (value: string) => void;
  onFlowBCommit: () => void;
  onFlowBRangeChange: (value: number) => void;
  onGeometryChange: (field: keyof MotorGeometry, value: number) => void;
  onElectricalChange: (field: keyof ElectricalConfig, value: number) => void;
  onBoundaryChange: (field: keyof BoundaryConditions, value: number) => void;
  onPreviewGeometry: () => void;
  onApplyElectrical: () => void;
  onFlowTextChange: (value: string) => void;
  onFlowCommit: () => void;
  onFlowRangeChange: (value: number) => void;
  onApplyBoundaries: () => void;
  onRestore: () => void;
  resetToken: number;
  insulationLimitC?: number;
  lang?: "zh" | "en";
}

interface NumberFieldProps {
  id: string;
  label: string;
  unit: string;
  value: number;
  onChange: (value: number) => void;
  error?: string;
  step?: number;
  hint?: string;
}

function NumberField({
  id,
  label,
  unit,
  value,
  onChange,
  error,
  step = 1,
  hint,
}: NumberFieldProps) {
  return (
    <label className={`number-field ${error ? "has-error" : ""}`} htmlFor={id}>
      <span className="field-label">
        {label}
        <small>{unit}</small>
      </span>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        value={Number.isFinite(value) ? value : ""}
        onChange={(event) =>
          onChange(
            event.target.value === "" ? Number.NaN : Number(event.target.value),
          )
        }
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error ? (
        <span className="field-error" id={`${id}-error`}>
          {error}
        </span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </label>
  );
}

function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="select-field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function AccordionSection({
  title,
  summary,
  forceOpen = false,
  testId,
  resetToken,
  children,
}: {
  title: string;
  summary: string;
  forceOpen?: boolean;
  testId?: string;
  resetToken: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (forceOpen && detailsRef.current && !detailsRef.current.open) {
      detailsRef.current.open = true;
      setOpen(true);
    }
  }, [forceOpen]);

  useEffect(() => {
    if (forceOpen) return;
    setOpen(false);
    if (detailsRef.current) detailsRef.current.open = false;
  }, [resetToken]);

  return (
    <details
      ref={detailsRef}
      className={`parameter-accordion ${open ? "open" : ""}`}
      data-testid={testId}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="accordion-trigger" aria-expanded={open}>
        <span className="accordion-mark" aria-hidden="true">
          {open ? "−" : "+"}
        </span>
        <strong>{title}</strong>
        <small>{summary}</small>
      </summary>
      {open && <div className="accordion-content">{children}</div>}
    </details>
  );
}

export default function ParameterPanel({
  geometryDraft,
  electricalDraft,
  boundaryDraft,
  appliedGeometry,
  appliedElectrical,
  appliedBoundaries,
  geometryErrors,
  electricalErrors,
  engineering,
  engineeringErrors,
  engineeringMessage,
  onEngineeringChange,
  onApplyCalibration,
  abMode,
  onAbModeChange,
  onLockBaselineA,
  onComparisonPreset,
  experimentMode,
  resultMode,
  flowA,
  flowB,
  flowBInput,
  flowBError,
  flowLMin,
  flowDraft,
  flowError,
  effectiveFlowLMin,
  activeHeatSources,
  boundaryMessage,
  onExperimentModeChange,
  onResultModeChange,
  onFlowBTextChange,
  onFlowBCommit,
  onFlowBRangeChange,
  onGeometryChange,
  onElectricalChange,
  onBoundaryChange,
  onPreviewGeometry,
  onApplyElectrical,
  onFlowTextChange,
  onFlowCommit,
  onFlowRangeChange,
  onApplyBoundaries,
  onRestore,
  resetToken,
  insulationLimitC,
  lang = "zh",
}: ParameterPanelProps) {
  const [tab, setTab] = useState<"geometry" | "electrical">("geometry");
  const [measuredWinding, setMeasuredWinding] = useState("111.87");
  const [measuredYoke, setMeasuredYoke] = useState("55.62");
  const [calibrationMessage, setCalibrationMessage] = useState<string>();
  const [femUploadMessage, setFemUploadMessage] = useState<string>();
  const [dutyUploadMessage, setDutyUploadMessage] = useState<string>();
  const femFileInputRef = useRef<HTMLInputElement>(null);
  const dutyFileInputRef = useRef<HTMLInputElement>(null);
  const previousResetTokenRef = useRef(resetToken);

  useEffect(() => {
    const next = calibrationDraftForReset(
      previousResetTokenRef.current,
      resetToken,
      {
        measuredWinding,
        measuredYoke,
        message: calibrationMessage,
      },
    );
    previousResetTokenRef.current = resetToken;
    setMeasuredWinding(next.measuredWinding);
    setMeasuredYoke(next.measuredYoke);
    setCalibrationMessage(next.message);
    setTab("geometry");
  }, [resetToken]);

  const updateMaterials = (patch: Partial<MaterialSelection>) =>
    onEngineeringChange({ materials: { ...engineering.materials, ...patch } });
  const updateWaterway = (patch: Partial<EngineeringConfig["waterway"]>) =>
    onEngineeringChange({ waterway: { ...engineering.waterway, ...patch } });
  const updateManualLoss = (
    node: keyof EngineeringConfig["manualLossesW"],
    value: number,
  ) =>
    onEngineeringChange({
      manualLossesW: { ...engineering.manualLossesW, [node]: value },
    });
  const geometryValid = Object.keys(geometryErrors).length === 0;
  const electricalValid = Object.keys(electricalErrors).length === 0;
  const geometryChanged = !geometryMatchesBaseline(geometryDraft);
  const electricalChanged = (
    Object.keys(DEFAULT_ELECTRICAL) as Array<keyof ElectricalConfig>
  ).some(
    (key) => Math.abs(electricalDraft[key] - DEFAULT_ELECTRICAL[key]) > 1e-9,
  );
  const wireSummary =
    engineering.materials.wireType === "round_wire" ? "圆线" : "扁线";
  const insulationSummary: Record<InsulationId, string> = {
    nomex_varnish: "浸漆 F 级",
    pi_drip: "PI 滴浸 H 级",
    epoxy_potted: "环氧灌封",
    silicone_potted: "硅胶灌封",
  };
  const topologySummary =
    engineering.waterway.topology === "helix" ? "螺旋" : "轴向折返";
  const coolantSummary = coolantShortLabel(engineering.coolantId);
  const outerDiameterNotice = outerDiameterPhysicsNotice(geometryDraft);
  const pumpSummary: Record<PumpId, string> = {
    manual: "恒流",
    pump_40w: "40W 水泵",
    pump_80w: "80W 水泵",
    pump_150w: "150W 水泵",
  };
  const calibrationSummary =
    engineering.slotResistanceScale === 1 &&
    engineering.contactResistanceScale === 1
      ? "未标定"
      : `槽 ${engineering.slotResistanceScale.toFixed(2)} · 接触 ${engineering.contactResistanceScale.toFixed(2)}`;
  const activeLossTotalW = activeHeatSources
    ? ["winding", "statorTeeth", "statorYoke", "rotorIron", "magnet"].reduce(
        (total, node) => total + (activeHeatSources[node] ?? 0),
        0,
      )
    : undefined;

  const activeRotorTopology: RotorTopology =
    engineering.rotorTopology ?? "spm";
  const activeCoolingArchitecture: CoolingArchitecture =
    engineering.coolingArchitecture ?? "water_jacket";
  const activeShaftCooling = Boolean(engineering.rotorShaftOilCooling);

  const femSummary = (() => {
    if (!engineering.femLossMap || engineering.femLossMap.length < 4) {
      return undefined;
    }
    try {
      return summarizeFemLossMap(engineering.femLossMap);
    } catch {
      return undefined;
    }
  })();

  const activeDutyPoints = engineering.customDutyCycle;
  const downloadTextCsv = (filename: string, content: string) => {
    const blob = new Blob(["\uFEFF" + content], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleFemCsvText = (text: string, sourceLabel: string) => {
    try {
      const points = parseFemLossMapCsv(text);
      const summary = summarizeFemLossMap(points);
      onEngineeringChange({
        lossMode: "fem_map",
        femLossMap: points,
      });
      setFemUploadMessage(
        `已载入 ${sourceLabel}：${summary.pointCount} 点${summary.isRegularGrid ? "结构网格" : "散点"}（${summary.minSpeedRpm}–${summary.maxSpeedRpm} rpm，${summary.minTorqueNm}–${summary.maxTorqueNm} N·m）`,
      );
    } catch (error) {
      setFemUploadMessage(
        error instanceof Error ? error.message : "电磁损耗表解析失败。",
      );
    }
  };

  const handleDutyCsvText = (text: string, sourceLabel: string) => {
    try {
      const points = parseDutyCycleCsv(text);
      const peakRpm = Math.max(...points.map((p) => p.speedRpm));
      const peakNm = Math.max(...points.map((p) => p.torqueNm));
      onEngineeringChange({
        missionProfileId: "custom_csv",
        customDutyCycle: points,
      });
      onResultModeChange("transient");
      setDutyUploadMessage(
        `已载入 ${sourceLabel}：${points.length} 个时刻点（峰值 ${peakRpm.toFixed(0)} rpm / ${peakNm.toFixed(1)} N·m）`,
      );
    } catch (error) {
      setDutyUploadMessage(
        error instanceof Error ? error.message : "动态路谱 CSV 解析失败。",
      );
    }
  };

  return (
    <aside className="parameters-panel panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">EXPERIMENT SETUP</span>
          <h2>{lang === "en" ? "Engineering Parameters" : "工程与教学参数"}</h2>
        </div>
        <button
          className="icon-text-button"
          onClick={onRestore}
          title="恢复默认示例"
        >
          {lang === "en" ? "Reset" : "恢复"}
        </button>
      </div>

      <section
        className="architecture-quick-card"
        data-testid="industrial-architecture-card"
      >
        <div className="section-title-row">
          <div>
            <span className="section-index">00</span>
            <h3>
              {lang === "en"
                ? "Rotor & Cooling Topology"
                : "转子磁路与冷却架构"}
            </h3>
          </div>
          <span className="subtle-tag">
            {activeRotorTopology === "ipm_v" ? "IPM V-Rotor" : "SPM"}
          </span>
        </div>
        <div
          className="mode-buttons"
          role="group"
          aria-label="转子磁路构型切换"
        >
          <button
            type="button"
            data-testid="rotor-spm"
            className={activeRotorTopology === "spm" ? "active" : ""}
            onClick={() => onEngineeringChange({ rotorTopology: "spm" })}
          >
            {lang === "en" ? "SPM Surface" : "SPM 表贴永磁"}{" "}
            <small>{lang === "en" ? "Arc Magnet" : "气隙表贴"}</small>
          </button>
          <button
            type="button"
            data-testid="rotor-ipm-v"
            className={activeRotorTopology === "ipm_v" ? "active" : ""}
            onClick={() => onEngineeringChange({ rotorTopology: "ipm_v" })}
          >
            {lang === "en" ? "IPM V-Shape" : "IPM 内置 V 型"}{" "}
            <small>{lang === "en" ? "−62% PM Eddy" : "车规主流"}</small>
          </button>
        </div>
        <div
          className=" cooling-arch-buttons"
          role="group"
          aria-label="冷却架构切换"
        >
          {(
            [
              [
                "water_jacket",
                lang === "en" ? "Water Jacket" : "机壳水套",
                lang === "en" ? "Indirect" : "隔槽纸导热",
              ],
              [
                "oil_spray",
                lang === "en" ? "Oil Spray" : "端部喷油直冷",
                lang === "en" ? "Direct Jet" : "绕过槽绝缘",
              ],
              [
                "hybrid_jacket_spray",
                lang === "en" ? "Hybrid Dual" : "油水复合直冷",
                lang === "en" ? "Jacket+Spray" : "高密双通道",
              ],
            ] as const
          ).map(([archId, title, sub]) => (
            <button
              key={archId}
              type="button"
              data-testid={`cooling-${archId}`}
              className={activeCoolingArchitecture === archId ? "active" : ""}
              onClick={() =>
                onEngineeringChange({
                  coolingArchitecture: archId,
                  ...(archId === "oil_spray" &&
                  engineering.coolantId === "water"
                    ? { coolantId: "atf_oil" }
                    : {}),
                })
              }
            >
              <strong>{title}</strong>
              <small>{sub}</small>
            </button>
          ))}
        </div>
        <label
          className="switch-row shaft-oil-switch"
          data-testid="shaft-oil-cooling-toggle"
        >
          <span>
            <strong>
              {lang === "en"
                ? "Hollow-Shaft Rotor Oil Cooling"
                : "空心转轴内冷通道"}
            </strong>
            <small>
              {lang === "en"
                ? "Direct rotor/PM heat extraction for high-RPM"
                : "直抽转子铁芯与磁钢热量 · 专治高速退磁"}
            </small>
          </span>
          <input
            type="checkbox"
            checked={activeShaftCooling}
            onChange={(event) =>
              onEngineeringChange({
                rotorShaftOilCooling: event.target.checked,
              })
            }
          />
        </label>
      </section>

      <section
        className="cae-productivity-card"
        data-testid="cae-productivity-card"
      >
        <div className="section-title-row">
          <div>
            <span className="section-index">CAE</span>
            <h3>
              {lang === "en"
                ? "Duty-Cycle & FEM Loss Map"
                : "动态路谱 & Maxwell 电磁损耗表"}
            </h3>
          </div>
          <span className="subtle-tag">
            {engineering.lossMode === "fem_map" ? "FEM Map" : "S2 / WLTC"}
          </span>
        </div>

        <div
          className="duty-quick-pills"
          role="group"
          aria-label="动态路谱与峰值过载切换"
        >
          {(
            [
              [
                "standard_step",
                lang === "en" ? "Step" : "标准阶跃",
                lang === "en" ? "Base" : "教学基准",
              ],
              [
                "s2_peak_overload",
                lang === "en" ? "S2 60s Peak" : "60s 陡坡峰值",
                lang === "en" ? "2.35× Torque" : "2.35× 过载冲刺",
              ],
              [
                "wltc_drive_cycle",
                lang === "en" ? "WLTC Cycle" : "WLTC 综合路谱",
                lang === "en" ? "1800s Drive" : "城市—高速循环",
              ],
              [
                "custom_csv",
                lang === "en" ? "CSV Cycle" : "导入 CSV 路谱",
                lang === "en" ? "Time-RPM-Nm" : "实车采集序列",
              ],
            ] as const
          ).map(([profileId, title, sub]) => (
            <button
              key={profileId}
              type="button"
              data-testid={`mission-${profileId}`}
              className={
                engineering.missionProfileId === profileId ? "active" : ""
              }
              onClick={() => {
                if (
                  profileId === "custom_csv" &&
                  (!activeDutyPoints || activeDutyPoints.length < 2)
                ) {
                  handleDutyCsvText(SAMPLE_DUTY_CYCLE_CSV, "内置实测爬坡路谱");
                  return;
                }
                onEngineeringChange({ missionProfileId: profileId });
                if (profileId !== "standard_step") {
                  onResultModeChange("transient");
                }
              }}
            >
              <strong>{title}</strong>
              <small>{sub}</small>
            </button>
          ))}
        </div>

        {engineering.missionProfileId === "custom_csv" && (
          <div className="csv-import-box" data-testid="duty-csv-box">
            <input
              ref={dutyFileInputRef}
              type="file"
              accept=".csv,.txt,.tsv"
              style={{ display: "none" }}
              data-testid="duty-csv-input"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const text = await file.text();
                handleDutyCsvText(text, file.name);
                event.target.value = "";
              }}
            />
            <div className="csv-import-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => dutyFileInputRef.current?.click()}
              >
                📂 {lang === "en" ? "Upload Duty CSV" : "上传路谱 CSV"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  handleDutyCsvText(SAMPLE_DUTY_CYCLE_CSV, "内置实测爬坡路谱")
                }
              >
                ⚡ {lang === "en" ? "Sample Cycle" : "实测爬坡样本"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  downloadTextCsv(
                    "pmsm-duty-cycle-template.csv",
                    DUTY_CYCLE_TEMPLATE_CSV,
                  )
                }
              >
                ⬇ {lang === "en" ? "Template" : "模板"}
              </button>
            </div>
            <p className="csv-import-status">
              {dutyUploadMessage ??
                (activeDutyPoints
                  ? `当前路谱：${activeDutyPoints.length} 个采样点（0–1800 s 线性插值）`
                  : "列格式：time_s, speed_rpm, torque_nm")}
            </p>
          </div>
        )}

        <div
          className="fem-mode-bar"
          role="group"
          aria-label="电磁损耗数据源切换"
        >
          <button
            type="button"
            data-testid="loss-mode-inferred"
            className={engineering.lossMode === "inferred" ? "active" : ""}
            onClick={() => onEngineeringChange({ lossMode: "inferred" })}
          >
            {lang === "en" ? "Analytical" : "解析公式推算"}
          </button>
          <button
            type="button"
            data-testid="loss-mode-fem"
            className={engineering.lossMode === "fem_map" ? "active" : ""}
            onClick={() => {
              if (!engineering.femLossMap || engineering.femLossMap.length < 4) {
                handleFemCsvText(
                  SAMPLE_MAXWELL_LOSS_MAP_CSV,
                  "Maxwell 800V 25点样本",
                );
              } else {
                onEngineeringChange({ lossMode: "fem_map" });
              }
            }}
          >
            {lang === "en" ? "Maxwell FEM CSV" : "导入 Maxwell 损耗表"}
          </button>
        </div>

        {engineering.lossMode === "fem_map" && (
          <div className="csv-import-box" data-testid="fem-csv-box">
            <input
              ref={femFileInputRef}
              type="file"
              accept=".csv,.txt,.tsv"
              style={{ display: "none" }}
              data-testid="fem-csv-input"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const text = await file.text();
                handleFemCsvText(text, file.name);
                event.target.value = "";
              }}
            />
            <div className="csv-import-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => femFileInputRef.current?.click()}
              >
                📂 {lang === "en" ? "Upload FEM CSV" : "上传 Maxwell CSV"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  handleFemCsvText(
                    SAMPLE_MAXWELL_LOSS_MAP_CSV,
                    "Maxwell 800V 25点样本",
                  )
                }
              >
                ⚡ {lang === "en" ? "800V Sample" : "800V 25点样本"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  downloadTextCsv(
                    "maxwell-loss-map-template.csv",
                    FEM_LOSS_MAP_TEMPLATE_CSV,
                  )
                }
              >
                ⬇ {lang === "en" ? "Template" : "模板"}
              </button>
            </div>
            <p className="csv-import-status">
              {femUploadMessage ??
                (femSummary
                  ? `已启用 ${femSummary.pointCount} 点${femSummary.isRegularGrid ? "双线性网格" : "散点"}（${femSummary.minSpeedRpm}–${femSummary.maxSpeedRpm} rpm，${femSummary.minTorqueNm}–${femSummary.maxTorqueNm} N·m）`
                  : "支持 4–7 列转速×转矩电磁损耗 CSV")}
            </p>
          </div>
        )}
      </section>

      <SchemeOptimizer
        geometry={appliedGeometry}
        electrical={appliedElectrical}
        engineering={engineering}
        boundaries={appliedBoundaries}
        insulationLimitC={insulationLimitC}
        onApply={(config) => onEngineeringChange(config)}
      />

      <section className="experiment-mode-control">
        <div className="section-title-row">
          <div>
            <span className="section-index">01</span>
            <h3>实验模式</h3>
          </div>
          <span className="subtle-tag">共享电机与边界</span>
        </div>
        <div className="mode-buttons">
          <button
            className={experimentMode === "single" ? "active" : ""}
            onClick={() => onExperimentModeChange("single")}
          >
            单工况 <small>默认 4.0</small>
          </button>
          <button
            className={experimentMode === "ab" ? "active" : ""}
            onClick={() => onExperimentModeChange("ab")}
          >
            低 / 高流量 A/B <small>2.0 / 8.0</small>
          </button>
        </div>
        <div className="result-mode-buttons">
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
      </section>

      {experimentMode === "ab" && (
        <section className="ab-mode-control">
          <div className="mode-buttons">
            <button
              className={abMode === "flow" ? "active" : ""}
              onClick={() => onAbModeChange("flow")}
            >
              只比流量
            </button>
            <button
              className={abMode === "engineering" ? "active" : ""}
              onClick={() => onAbModeChange("engineering")}
            >
              跨方案 A/B
            </button>
          </div>
          <button
            className="secondary-button full-width"
            onClick={onLockBaselineA}
          >
            锁定当前配置为 A 组基准
          </button>
          <div className="preset-buttons comparison-presets">
            <button onClick={() => onComparisonPreset("potting")}>
              浸漆 vs 环氧
            </button>
            <button onClick={() => onComparisonPreset("coolant")}>
              纯水 vs 乙二醇
            </button>
            <button onClick={() => onComparisonPreset("topology")}>
              螺旋 vs 折返
            </button>
          </div>
        </section>
      )}

      {experimentMode === "single" ? (
        <section className="flow-control">
          <div className="section-title-row">
            <div>
              <span className="section-index">02</span>
              <h3>水流量</h3>
            </div>
            <span className="live-pill">
              {engineering.pumpId !== "manual"
                ? "水泵 P–Q 联立工作点（拖动滑杆切回手动）"
                : "Worker 实时求解"}
            </span>
          </div>
          <div className="flow-value-row">
            <strong>
              {engineering.pumpId !== "manual"
                ? (effectiveFlowLMin ?? flowLMin).toFixed(2)
                : Number.isFinite(Number(flowDraft))
                  ? Number(flowDraft).toFixed(1)
                  : "—"}
            </strong>
            <span>L/min</span>
            <label>
              <span className="sr-only">单工况水流量数值</span>
              <input
                type="number"
                min="1"
                max="25"
                step="0.1"
                value={
                  engineering.pumpId !== "manual"
                    ? (effectiveFlowLMin ?? flowLMin).toFixed(2)
                    : flowDraft
                }
                readOnly={engineering.pumpId !== "manual"}
                onChange={(event) => onFlowTextChange(event.target.value)}
                onBlur={
                  engineering.pumpId !== "manual" ? undefined : onFlowCommit
                }
                onKeyDown={(event) => {
                  if (engineering.pumpId !== "manual" || event.key !== "Enter")
                    return;
                  onFlowCommit();
                }}
                aria-invalid={Boolean(flowError)}
              />
            </label>
          </div>
          <input
            className="flow-slider"
            type="range"
            min="1"
            max="25"
            step="0.1"
            value={flowLMin}
            onChange={(event) => onFlowRangeChange(Number(event.target.value))}
            aria-label="单工况水流量滑杆"
            style={
              {
                "--range-progress": `${((flowLMin - 1) / 24) * 100}%`,
              } as CSSProperties
            }
          />
          <div className="range-labels">
            <span>1.0</span>
            <span>13.0</span>
            <span>25.0 L/min</span>
          </div>
          {flowError && <p className="field-error flow-error">{flowError}</p>}
          <div className="preset-buttons">
            <button onClick={() => onFlowRangeChange(2)}>
              低流量 <b>2</b>
            </button>
            <button
              className={Math.abs(flowLMin - 4) < 0.01 ? "active" : ""}
              onClick={() => onFlowRangeChange(4)}
            >
              基准 <b>4</b>
            </button>
            <button onClick={() => onFlowRangeChange(8)}>
              高流量 <b>8</b>
            </button>
          </div>
        </section>
      ) : (
        <section className="flow-control ab-flow-control">
          <div className="section-title-row">
            <div>
              <span className="section-index">02</span>
              <h3>只改变 B 组流量</h3>
            </div>
            <span className="live-pill">A 组保持</span>
          </div>
          <div className="ab-flow-row">
            <div className="fixed-case">
              <span>A 组 · 低流量</span>
              <strong>
                2.0 <small>L/min</small>
              </strong>
            </div>
            <div className="editable-case">
              <span>B 组 · 连续调节</span>
              <div>
                <strong>
                  {Number.isFinite(Number(flowBInput))
                    ? Number(flowBInput).toFixed(1)
                    : "—"}
                </strong>
                <small>L/min</small>
                <label>
                  <span className="sr-only">B 组水流量数值</span>
                  <input
                    type="number"
                    min="1"
                    max="25"
                    step="0.1"
                    value={flowBInput}
                    onChange={(event) => onFlowBTextChange(event.target.value)}
                    onBlur={onFlowBCommit}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") onFlowBCommit();
                    }}
                    aria-invalid={Boolean(flowBError)}
                  />
                </label>
              </div>
            </div>
          </div>
          <input
            className="flow-slider"
            type="range"
            min="1"
            max="25"
            step="0.1"
            value={flowB}
            onChange={(event) => onFlowBRangeChange(Number(event.target.value))}
            aria-label="B 组水流量滑杆"
            style={
              {
                "--range-progress": `${((flowB - 1) / 24) * 100}%`,
              } as CSSProperties
            }
          />
          <div className="range-labels">
            <span>1.0</span>
            <span>13.0</span>
            <span>25.0 L/min</span>
          </div>
          {flowBError && <p className="field-error flow-error">{flowBError}</p>}
          <div className="preset-buttons four">
            <button onClick={() => onFlowBRangeChange(2)}>
              低 <b>2</b>
            </button>
            <button onClick={() => onFlowBRangeChange(5.5)}>
              中间 <b>5.5</b>
            </button>
            <button
              className={Math.abs(flowB - 8) < 0.01 ? "active" : ""}
              onClick={() => onFlowBRangeChange(8)}
            >
              高 <b>8</b>
            </button>
            <button onClick={() => onFlowBRangeChange(12)}>
              上限 <b>12</b>
            </button>
          </div>
        </section>
      )}

      <section className="boundary-control">
        <div className="section-title-row">
          <div>
            <span className="section-index">03</span>
            <h3>共享边界条件</h3>
          </div>
          <span className="subtle-tag">变物性 · 5–95 ℃ 表</span>
        </div>
        <div className="boundary-grid">
          <NumberField
            id="inlet-temperature"
            label="入口水温"
            unit="℃"
            value={boundaryDraft.inletC}
            onChange={(value) => onBoundaryChange("inletC", value)}
            hint="5–85 ℃"
          />
          <NumberField
            id="ambient-temperature"
            label="环境温度"
            unit="℃"
            value={boundaryDraft.ambientC}
            onChange={(value) => onBoundaryChange("ambientC", value)}
            hint="-20–60 ℃"
          />
        </div>
        <button
          className="secondary-button full-width"
          onClick={onApplyBoundaries}
        >
          应用共享边界
        </button>
        {boundaryMessage && (
          <p
            className={`boundary-message ${boundaryMessage.startsWith("已") ? "" : "error"}`}
          >
            {boundaryMessage}
          </p>
        )}
      </section>

      <AccordionSection
        resetToken={resetToken}
        title="几何 / 电气参数"
        summary={`Ø${geometryDraft.statorOuterDiameterMm}/${geometryDraft.statorInnerDiameterMm} · ${electricalDraft.ratedPowerKw} kW`}
        testId="geometry-electrical-accordion"
      >
        <div className="parameter-tabs" role="tablist" aria-label="参数分组">
          <button
            role="tab"
            aria-selected={tab === "geometry"}
            className={tab === "geometry" ? "active" : ""}
            onClick={() => setTab("geometry")}
          >
            几何参数
          </button>
          <button
            role="tab"
            aria-selected={tab === "electrical"}
            className={tab === "electrical" ? "active" : ""}
            onClick={() => setTab("electrical")}
          >
            电气 / 工况
          </button>
        </div>

        {tab === "geometry" ? (
          <section className="parameter-fields" role="tabpanel">
            <div className="field-grid">
              <NumberField
                id="stator-outer"
                label="定子外径"
                unit="mm"
                value={geometryDraft.statorOuterDiameterMm}
                onChange={(value) =>
                  onGeometryChange("statorOuterDiameterMm", value)
                }
                error={geometryErrors.statorOuterDiameterMm}
              />
              <NumberField
                id="stator-inner"
                label="定子内径"
                unit="mm"
                value={geometryDraft.statorInnerDiameterMm}
                onChange={(value) =>
                  onGeometryChange("statorInnerDiameterMm", value)
                }
                error={geometryErrors.statorInnerDiameterMm}
              />
              <NumberField
                id="slot-depth"
                label="槽深"
                unit="mm"
                value={geometryDraft.slotDepthMm}
                onChange={(value) => onGeometryChange("slotDepthMm", value)}
                error={geometryErrors.slotDepthMm}
              />
              <NumberField
                id="core-length"
                label="铁芯长度"
                unit="mm"
                value={geometryDraft.coreLengthMm}
                onChange={(value) => onGeometryChange("coreLengthMm", value)}
                error={geometryErrors.coreLengthMm}
              />
              <NumberField
                id="pole-count"
                label="极数"
                unit="P"
                value={geometryDraft.poles}
                onChange={(value) => onGeometryChange("poles", value)}
                error={geometryErrors.poles}
              />
              <NumberField
                id="slot-count"
                label="槽数"
                unit="Q"
                value={geometryDraft.slots}
                onChange={(value) => onGeometryChange("slots", value)}
                error={geometryErrors.slots}
              />
              <NumberField
                id="air-gap"
                label="径向气隙"
                unit="mm"
                value={geometryDraft.airGapMm}
                step={0.1}
                onChange={(value) => onGeometryChange("airGapMm", value)}
                error={geometryErrors.airGapMm}
              />
              <NumberField
                id="jacket-thickness"
                label="水套总厚"
                unit="mm"
                value={geometryDraft.jacketThicknessMm}
                onChange={(value) =>
                  onGeometryChange("jacketThicknessMm", value)
                }
                error={geometryErrors.jacketThicknessMm}
              />
              <NumberField
                id="shaft-diameter"
                label="轴径"
                unit="mm"
                value={geometryDraft.shaftDiameterMm}
                onChange={(value) => onGeometryChange("shaftDiameterMm", value)}
                error={geometryErrors.shaftDiameterMm}
              />
              <NumberField
                id="housing-thickness"
                label="外壳厚度"
                unit="mm"
                value={geometryDraft.housingThicknessMm}
                onChange={(value) =>
                  onGeometryChange("housingThicknessMm", value)
                }
                error={geometryErrors.housingThicknessMm}
              />
            </div>
            <div className={`pairing-note ${geometryChanged ? "warning" : ""}`}>
              <strong>
                {geometryChanged
                  ? "自定义几何将启用一阶物理缩放"
                  : "默认几何 · 教学基准直通"}
              </strong>
              <p>
                {geometryChanged
                  ? "体积、导热面积、气隙与热容将参与真实温度求解。"
                  : "180 / 110 / 16 / 130 mm，8 极 48 槽，气隙 0.8 mm。"}
              </p>
            </div>
            {outerDiameterNotice && (
              <p className="boundary-message">{outerDiameterNotice}</p>
            )}
            <button
              className="primary-button full-width"
              disabled={!geometryValid}
              onClick={onPreviewGeometry}
            >
              应用几何缩放
            </button>
          </section>
        ) : (
          <section className="parameter-fields" role="tabpanel">
            <div className="field-grid">
              <NumberField
                id="rated-power"
                label="额定轴端功率"
                unit="kW"
                value={electricalDraft.ratedPowerKw}
                onChange={(value) => onElectricalChange("ratedPowerKw", value)}
                error={electricalErrors.ratedPowerKw}
              />
              <NumberField
                id="speed"
                label="转速"
                unit="r/min"
                value={electricalDraft.speedRpm}
                onChange={(value) => onElectricalChange("speedRpm", value)}
                error={electricalErrors.speedRpm}
              />
              <NumberField
                id="ac-voltage"
                label="交流相电压"
                unit="V RMS"
                value={electricalDraft.acVoltageV}
                onChange={(value) => onElectricalChange("acVoltageV", value)}
                error={electricalErrors.acVoltageV}
              />
              <NumberField
                id="bus-voltage"
                label="直流母线"
                unit="V DC"
                value={electricalDraft.dcBusVoltageV}
                onChange={(value) => onElectricalChange("dcBusVoltageV", value)}
                error={electricalErrors.dcBusVoltageV}
              />
              <NumberField
                id="phase-current"
                label="每相电流"
                unit="A RMS"
                value={electricalDraft.phaseCurrentA}
                onChange={(value) => onElectricalChange("phaseCurrentA", value)}
                error={electricalErrors.phaseCurrentA}
              />
              <NumberField
                id="phase-resistance"
                label="每相电阻"
                unit="Ω"
                value={electricalDraft.phaseResistanceOhm}
                step={0.005}
                onChange={(value) =>
                  onElectricalChange("phaseResistanceOhm", value)
                }
                error={electricalErrors.phaseResistanceOhm}
              />
            </div>
            <div className="loss-table">
              <div>
                <span>0–600 s · 60% 热源</span>
                <strong>
                  {activeLossTotalW !== undefined
                    ? `${(activeLossTotalW * 0.6).toFixed(0)} W`
                    : "600 W"}
                </strong>
              </div>
              <div>
                <span>600–1800 s · 额定热源</span>
                <strong>
                  {activeLossTotalW !== undefined
                    ? `${activeLossTotalW.toFixed(0)} W`
                    : "1000 W"}
                </strong>
              </div>
              <div>
                <span>绕组 / 定子齿 / 轭</span>
                <strong>
                  {activeHeatSources
                    ? `${(activeHeatSources.winding ?? 0).toFixed(0)}/${(activeHeatSources.statorTeeth ?? 0).toFixed(0)}/${(activeHeatSources.statorYoke ?? 0).toFixed(0)} W`
                    : "600 / 200 / 130 W"}
                </strong>
              </div>
              <div>
                <span>转子 / 磁钢</span>
                <strong>
                  {activeHeatSources
                    ? `${(activeHeatSources.rotorIron ?? 0).toFixed(0)} / ${(activeHeatSources.magnet ?? 0).toFixed(0)} W`
                    : "40 / 30 W"}
                </strong>
              </div>
            </div>
            <div
              className={`pairing-note ${electricalChanged ? "warning" : ""}`}
            >
              <strong>
                {electricalChanged
                  ? "电气参数将联动推算损耗"
                  : "默认电气参数 · 基准损耗"}
              </strong>
              <p>
                {electricalChanged
                  ? "铜耗、铁耗和磁钢涡流损耗按一阶关系缩放，几何保持不变。"
                  : "可切换推算/手动损耗；600 s 阶跃不造成温度突跳。"}
              </p>
            </div>
            <button
              className="primary-button full-width"
              disabled={!electricalValid}
              onClick={onApplyElectrical}
            >
              应用电气设定
            </button>
          </section>
        )}
      </AccordionSection>

      <AccordionSection
        resetToken={resetToken}
        title="工程材料与工艺"
        summary={`${wireSummary} · ${insulationSummary[engineering.materials.insulationId]}`}
        testId="materials-accordion"
      >
        <div className="engineering-section">
          <div className="select-grid">
            <SelectField
              label="导体"
              value={engineering.materials.conductorId}
              onChange={(value) =>
                updateMaterials({ conductorId: value as ConductorId })
              }
              options={Object.values(CONDUCTORS).map((item) => ({
                value: item.id,
                label: item.label,
              }))}
            />
            <SelectField
              label="绕组线型"
              value={engineering.materials.wireType}
              onChange={(value) =>
                updateMaterials({ wireType: value as WireType })
              }
              options={Object.values(WIRE_DEFINITIONS).map((item) => ({
                value: item.id,
                label: item.label,
              }))}
            />
            <SelectField
              label="槽绝缘 / 灌封"
              value={engineering.materials.insulationId}
              onChange={(value) =>
                updateMaterials({ insulationId: value as InsulationId })
              }
              options={Object.values(INSULATIONS).map((item) => ({
                value: item.id,
                label: `${item.label} · ${item.ratedTempC}℃`,
              }))}
            />
            <SelectField
              label="硅钢片"
              value={engineering.materials.steelId}
              onChange={(value) =>
                updateMaterials({ steelId: value as SteelId })
              }
              options={Object.values(STEELS).map((item) => ({
                value: item.id,
                label: item.label,
              }))}
            />
            <SelectField
              label="永磁体"
              value={engineering.materials.magnetId}
              onChange={(value) =>
                updateMaterials({ magnetId: value as MagnetId })
              }
              options={Object.values(MAGNETS).map((item) => ({
                value: item.id,
                label: `${item.label} · ${item.ratedTempC}℃`,
              }))}
            />
            <SelectField
              label="机壳 / 水套"
              value={engineering.materials.housingId}
              onChange={(value) =>
                updateMaterials({ housingId: value as HousingId })
              }
              options={Object.values(HOUSINGS).map((item) => ({
                value: item.id,
                label: item.label,
              }))}
            />
          </div>
          <div className="field-grid">
            <NumberField
              id="slot-fill"
              label="槽满率"
              unit="—"
              value={engineering.materials.slotFillFactor}
              step={0.01}
              onChange={(value) => updateMaterials({ slotFillFactor: value })}
              error={engineeringErrors.slotFillFactor}
              hint="0.30–0.75"
            />
            <NumberField
              id="interference-gap"
              label="装配间隙"
              unit="mm"
              value={engineering.materials.interferenceGapMm}
              step={0.005}
              onChange={(value) =>
                updateMaterials({ interferenceGapMm: value })
              }
              error={engineeringErrors.interferenceGapMm}
              hint="0.005–0.12"
            />
          </div>
        </div>
      </AccordionSection>

      <AccordionSection
        resetToken={resetToken}
        title="水道、冷却液与水泵"
        summary={`${topologySummary} ${engineering.waterway.turns} 圈 · ${coolantSummary} · ${pumpSummary[engineering.pumpId]}`}
        forceOpen={engineering.pumpId !== "manual"}
        testId="waterway-accordion"
      >
        <div className="engineering-section">
          <div className="select-grid">
            <SelectField
              label="冷却液"
              value={engineering.coolantId}
              onChange={(value) =>
                onEngineeringChange({ coolantId: value as CoolantId })
              }
              options={[
                { value: "water", label: "纯水 · IAPWS" },
                {
                  value: "dowtherm_sr1_50",
                  label: "DOWTHERM SR-1 · 50% 乙二醇",
                },
                {
                  value: "atf_oil",
                  label: "车规 ATF 电驱导热油 · DEXRON-VI",
                },
              ]}
            />
            <SelectField
              label="回路绝对压力"
              value={String(engineering.absolutePressureBar)}
              onChange={(value) =>
                onEngineeringChange({
                  absolutePressureBar: Number(value) as 1 | 1.5 | 2.2,
                })
              }
              options={[
                { value: "1", label: "1.0 bar" },
                { value: "1.5", label: "1.5 bar · 默认" },
                { value: "2.2", label: "2.2 bar" },
              ]}
            />
            <SelectField
              label="水道拓扑"
              value={engineering.waterway.topology}
              onChange={(value) =>
                updateWaterway({ topology: value as WaterwayTopology })
              }
              options={[
                { value: "helix", label: "连续螺旋槽" },
                { value: "axial_serpentine", label: "轴向 180° 折返槽" },
              ]}
            />
          </div>
          <div className="select-grid">
            <SelectField
              label="恒流 / 水泵"
              value={engineering.pumpId}
              onChange={(value) =>
                onEngineeringChange({ pumpId: value as PumpId })
              }
              options={[
                { value: "manual", label: "manual · 理想恒流" },
                { value: "pump_40w", label: "40W 紧凑水泵" },
                { value: "pump_80w", label: "80W 车规水泵" },
                { value: "pump_150w", label: "150W 大功率水泵" },
              ]}
            />
            <SelectField
              label="并联支路"
              value={String(engineering.waterway.parallelPaths)}
              onChange={(value) =>
                updateWaterway({ parallelPaths: Number(value) as 1 | 2 })
              }
              options={[
                { value: "1", label: "1 支路" },
                { value: "2", label: "2 支路" },
              ]}
            />
          </div>
          <div className="field-grid">
            <NumberField
              id="waterway-turns"
              label="圈数 / 档数"
              unit="turns"
              value={engineering.waterway.turns}
              onChange={(value) => updateWaterway({ turns: value })}
              error={engineeringErrors.turns}
              hint="4–12"
            />
            <NumberField
              id="waterway-width"
              label="槽宽占空比"
              unit="—"
              value={engineering.waterway.widthRatio}
              step={0.01}
              onChange={(value) => updateWaterway({ widthRatio: value })}
              error={engineeringErrors.widthRatio}
              hint="0.40–0.85"
            />
          </div>
          <p className="advanced-note">
            手动拖动流量会自动切回 manual；水泵模式由 P–Q
            曲线与管路压降二分联立工作点。
          </p>
          <PumpOperatingChart
            geometry={appliedGeometry}
            engineering={engineering}
            inletC={appliedBoundaries.inletC}
            flowLMin={flowLMin}
          />
        </div>
      </AccordionSection>

      <AccordionSection
        resetToken={resetToken}
        title="损耗与正反馈耦合"
        summary={`${engineering.lossMode === "inferred" ? "电气推算" : engineering.lossMode === "fem_map" ? "Maxwell 损耗表" : "手动损耗"} · ${MISSION_PROFILES[engineering.missionProfileId].label}`}
        testId="loss-accordion"
      >
        <div className="engineering-section">
          <SelectField
            label="1800 s 任务剖面"
            value={engineering.missionProfileId}
            onChange={(value) => {
              const nextProfile = value as MissionProfileId;
              if (
                nextProfile === "custom_csv" &&
                (!activeDutyPoints || activeDutyPoints.length < 2)
              ) {
                handleDutyCsvText(SAMPLE_DUTY_CYCLE_CSV, "内置实测爬坡路谱");
                return;
              }
              onEngineeringChange({
                missionProfileId: nextProfile,
              });
            }}
            options={Object.entries(MISSION_PROFILES).map(([id, profile]) => ({
              value: id,
              label: profile.label,
            }))}
          />
          <div className="mode-buttons">
            <button
              className={engineering.lossMode === "inferred" ? "active" : ""}
              onClick={() => onEngineeringChange({ lossMode: "inferred" })}
            >
              按电气参数推算
            </button>
            <button
              className={engineering.lossMode === "manual" ? "active" : ""}
              onClick={() => onEngineeringChange({ lossMode: "manual" })}
            >
              手填 5 节点损耗
            </button>
            <button
              className={engineering.lossMode === "fem_map" ? "active" : ""}
              onClick={() => {
                if (!engineering.femLossMap || engineering.femLossMap.length < 4) {
                  handleFemCsvText(
                    SAMPLE_MAXWELL_LOSS_MAP_CSV,
                    "Maxwell 800V 25点样本",
                  );
                } else {
                  onEngineeringChange({ lossMode: "fem_map" });
                }
              }}
            >
              Maxwell 损耗表
            </button>
          </div>
          {engineering.lossMode === "manual" && (
            <div className="field-grid">
              <NumberField
                id="manual-winding"
                label="绕组"
                unit="W"
                value={engineering.manualLossesW.winding}
                onChange={(value) => updateManualLoss("winding", value)}
              />
              <NumberField
                id="manual-teeth"
                label="定子齿"
                unit="W"
                value={engineering.manualLossesW.statorTeeth}
                onChange={(value) => updateManualLoss("statorTeeth", value)}
              />
              <NumberField
                id="manual-yoke"
                label="定子轭"
                unit="W"
                value={engineering.manualLossesW.statorYoke}
                onChange={(value) => updateManualLoss("statorYoke", value)}
              />
              <NumberField
                id="manual-rotor"
                label="转子铁芯"
                unit="W"
                value={engineering.manualLossesW.rotorIron}
                onChange={(value) => updateManualLoss("rotorIron", value)}
              />
              <NumberField
                id="manual-magnet"
                label="永磁体"
                unit="W"
                value={engineering.manualLossesW.magnet}
                onChange={(value) => updateManualLoss("magnet", value)}
              />
            </div>
          )}
          <label className="switch-row">
            <span>
              <strong>导体电阻温漂</strong>
              <small>DC 铜耗随温度上升</small>
            </span>
            <input
              type="checkbox"
              checked={engineering.resistanceTemperatureFeedback}
              onChange={(event) =>
                onEngineeringChange({
                  resistanceTemperatureFeedback: event.target.checked,
                })
              }
            />
          </label>
          <label className="switch-row">
            <span>
              <strong>恒转矩退磁补流</strong>
              <small>按磁钢剩磁温度系数抬升电流</small>
            </span>
            <input
              type="checkbox"
              checked={engineering.constantTorqueDemagnetizationCompensation}
              onChange={(event) =>
                onEngineeringChange({
                  constantTorqueDemagnetizationCompensation:
                    event.target.checked,
                })
              }
            />
          </label>
          {engineering.materials.wireType === "hairpin_flat" && (
            <p className="advanced-note">
              Hairpin：槽内热阻 ×0.82，并计入基频趋肤/邻近 AC 损耗；AC
              分量随电阻温漂反比下降。
            </p>
          )}
        </div>
      </AccordionSection>

      <AccordionSection
        resetToken={resetToken}
        title="台架实测温升反向标定"
        summary={calibrationSummary}
        testId="calibration-accordion"
      >
        <div className="engineering-section">
          <div className="field-grid">
            <NumberField
              id="measured-winding"
              label="实测绕组均温"
              unit="℃"
              value={Number(measuredWinding)}
              onChange={(value) => setMeasuredWinding(String(value))}
            />
            <NumberField
              id="measured-yoke"
              label="实测定子轭"
              unit="℃"
              value={Number(measuredYoke)}
              onChange={(value) => setMeasuredYoke(String(value))}
            />
          </div>
          <button
            className="primary-button full-width"
            onClick={() => {
              try {
                const result = solveThermalCalibration({
                  geometry: appliedGeometry,
                  electrical: appliedElectrical,
                  config: engineering,
                  inletC: appliedBoundaries.inletC,
                  ambientC: appliedBoundaries.ambientC,
                  flowLMin,
                  measuredWindingC: Number(measuredWinding),
                  measuredYokeC: Number(measuredYoke),
                });
                onApplyCalibration(result.slotScale, result.contactScale);
                setCalibrationMessage(
                  `反标定收敛：槽 ${result.slotScale.toFixed(3)}，接触 ${result.contactScale.toFixed(3)}，误差 ${result.maxErrorC.toFixed(4)} ℃。`,
                );
              } catch (error) {
                setCalibrationMessage(
                  error instanceof Error ? error.message : "反标定失败。",
                );
              }
            }}
          >
            一键反标定并应用
          </button>
          <button
            className="secondary-button full-width"
            onClick={() => {
              onApplyCalibration(1, 1);
              setCalibrationMessage("标定已清除，热阻倍率恢复 1.000。");
            }}
          >
            清除标定
          </button>
          {calibrationMessage && (
            <p className="advanced-note">{calibrationMessage}</p>
          )}
        </div>
      </AccordionSection>

      <div className="engineering-apply">
        {Object.keys(engineeringErrors).length > 0 && (
          <p className="field-error">{Object.values(engineeringErrors)[0]}</p>
        )}
        {engineeringMessage && (
          <p className="boundary-message">{engineeringMessage}</p>
        )}
        <p className="live-apply-note">
          <span className="status-dot ok" />
          工程配置即选即生效 · 三维与 Worker 同步更新
        </p>
      </div>

      <p className="panel-footnote">
        {rotorBasisLabel(engineering.rotorTopology)} ·
        默认教学配置保持零漂移；偏离默认后进入一阶物理缩放推演
      </p>
    </aside>
  );
}
