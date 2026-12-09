import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildEngineeringInputKey,
  DEFAULT_ENGINEERING_CONFIG,
  DEFAULT_MANUAL_LOSSES,
  estimateEndWindingHotspotC,
  resolveCoolingArchitecture,
  resolveRotorTopology,
  solveEngineeringSteady,
  type EngineeringConfig,
} from "./thermal/engineeringModel";
import {
  generateThermalCsvDatasheet,
  INDUSTRIAL_PRESET_ORDER,
  INDUSTRIAL_PRESETS,
  type IndustrialPresetId,
} from "./thermal/industrialPresets";
import { computeEngineeringEnvelope } from "./thermal/envelope";
import { INSULATIONS, MAGNETS, validateMaterials } from "./thermal/materials";
import { validateWaterway } from "./thermal/hydraulics";
import { MISSION_PROFILES, type MissionProfileId } from "./thermal/mission";
import {
  computeInsulationLedger,
  effectiveInsulationLimitC as resolveInsulationLimitC,
  insulationLedgerReportLines,
} from "./thermal/insulationLedger";
import {
  buildShareUrl,
  generateMarkdownReport,
  parseLabState,
  parseShareUrl,
  serializeLabState,
  type LabStateV2,
} from "./thermal/share";
import type { ThermalCaseResult } from "./worker/protocol";
import { useThermalWorker } from "./worker/useThermalWorker";
import MotorViewer from "./viewer/MotorViewer";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  validateBoundaries,
  validateElectrical,
  validateFlow,
  validateGeometry,
  type BoundaryConditions,
  type ElectricalConfig,
  type MotorGeometry,
  type MotorPartId,
} from "./viewer/geometry";
import ParameterPanel from "./ui/ParameterPanel";
import ResultsPanel from "./ui/ResultsPanel";
import PoeLab from "./ui/PoeLab";
import MobileExperimentBar from "./ui/MobileExperimentBar";
import ValidationModal from "./ui/ValidationModal";
import { buildPoeReportLines, type PoePrediction } from "./ui/poe";
import {
  buildEngineeringReportSummary,
  parseReportSummaryLine,
} from "./ui/report";
import { buildReportVerdict } from "./ui/reportVerdict";
import TimelinePanel from "./ui/TimelinePanel";
import { TOUR_DURATION_S, TOUR_STEPS, tourStepIndexAt } from "./ui/tour";
import {
  flowAForSharedState,
  comparisonFlowState,
  engineeringForSingleMode,
  frameForPlayback,
  heatGuideEngineering,
  restoreSingleFlow,
  withEpoxyInsulation,
  withManualPump,
} from "./ui/labState";
import {
  STORY_ORDER,
  STORY_PRESETS,
  type StoryId,
  type StoryViewerMode,
} from "./ui/stories";
import {
  formatSimulationTime,
  type CaseId,
  type ExperimentMode,
  type ResultMode,
  type ThermalSnapshot,
} from "./ui/experiment";
import "./styles.css";

type MobilePanel = "parameters" | "viewer" | "results" | "timeline";
type AbMode = "flow" | "engineering";
const REPORT_TITLE = "PMSM 水套热管理工程初筛与教学实验报告";

function cloneEngineering(
  config: EngineeringConfig = DEFAULT_ENGINEERING_CONFIG,
): EngineeringConfig {
  return {
    ...config,
    materials: { ...config.materials },
    waterway: { ...config.waterway },
    manualLossesW: { ...config.manualLossesW },
    ...(config.femLossMap
      ? { femLossMap: config.femLossMap.map((point) => ({ ...point })) }
      : {}),
    ...(config.customDutyCycle
      ? { customDutyCycle: config.customDutyCycle.map((point) => ({ ...point })) }
      : {}),
  };
}

function validateEngineeringConfig(
  config: EngineeringConfig,
): Record<string, string> {
  const errors: Record<string, string> = {
    ...validateMaterials(config.materials),
    ...validateWaterway(config.waterway),
  };
  if (
    !Number.isFinite(config.slotResistanceScale) ||
    config.slotResistanceScale <= 0
  )
    errors.slotResistanceScale = "槽热阻倍率必须为正数";
  if (
    !Number.isFinite(config.contactResistanceScale) ||
    config.contactResistanceScale <= 0
  )
    errors.contactResistanceScale = "接触热阻倍率必须为正数";
  if (![1, 1.5, 2.2].includes(config.absolutePressureBar))
    errors.absolutePressureBar = "回路压力必须为 1.0 / 1.5 / 2.2 bar";
  if (
    !Object.prototype.hasOwnProperty.call(
      MISSION_PROFILES,
      config.missionProfileId,
    )
  )
    errors.missionProfileId = "任务剖面不合法";
  if (
    config.lossMode === "fem_map" &&
    (!config.femLossMap || config.femLossMap.length < 4)
  ) {
    errors.femLossMap = "电磁损耗表至少需要 4 个工况点";
  }
  if (config.lossMode === "manual") {
    for (const node of Object.keys(DEFAULT_MANUAL_LOSSES) as Array<
      keyof typeof DEFAULT_MANUAL_LOSSES
    >) {
      if (
        !Number.isFinite(config.manualLossesW[node]) ||
        config.manualLossesW[node] < 0
      )
        errors[node] = "手动损耗必须是非负有限数";
    }
  }
  return errors;
}

function currentResult(
  result: ThermalCaseResult | undefined,
  inputKey: string | undefined,
): ThermalCaseResult | undefined {
  return result && inputKey && result.inputKey === inputKey
    ? result
    : undefined;
}

function snapshotFor(
  result: ThermalCaseResult | undefined,
  mode: ResultMode,
  frameIndex: number,
): ThermalSnapshot | undefined {
  if (!result) return undefined;
  return mode === "steady"
    ? result.steady
    : result.transient.frames[
        Math.min(frameIndex, result.transient.frameCount - 1)
      ];
}

function BrandMark() {
  return (
    <svg viewBox="0 0 42 42" aria-hidden="true">
      <circle cx="21" cy="21" r="15" />
      <circle cx="21" cy="21" r="7" />
      <path d="M21 3v7M21 32v7M3 21h7M32 21h7M8.5 8.5l5 5M28.5 28.5l5 5M33.5 8.5l-5 5M13.5 28.5l-5 5" />
      <path className="brand-water" d="M6 28c5-4 8 4 13 0s8 4 13 0" />
    </svg>
  );
}

export default function App() {
  const [initialState] = useState(() => {
    try {
      return parseShareUrl(window.location.href);
    } catch {
      return undefined;
    }
  });
  const [geometryDraft, setGeometryDraft] = useState<MotorGeometry>(() => ({
    ...(initialState?.geometry ?? DEFAULT_GEOMETRY),
  }));
  const [geometry, setGeometry] = useState<MotorGeometry>(() => ({
    ...(initialState?.geometry ?? DEFAULT_GEOMETRY),
  }));
  const [electricalDraft, setElectricalDraft] = useState<ElectricalConfig>(
    () => ({ ...(initialState?.electrical ?? DEFAULT_ELECTRICAL) }),
  );
  const [electrical, setElectrical] = useState<ElectricalConfig>(() => ({
    ...(initialState?.electrical ?? DEFAULT_ELECTRICAL),
  }));
  const [boundaryDraft, setBoundaryDraft] = useState<BoundaryConditions>(
    () => ({ ...(initialState?.boundaries ?? DEFAULT_BOUNDARIES) }),
  );
  const [boundaries, setBoundaries] = useState<BoundaryConditions>(() => ({
    ...(initialState?.boundaries ?? DEFAULT_BOUNDARIES),
  }));
  const [engineeringDraft, setEngineeringDraft] = useState<EngineeringConfig>(
    () => cloneEngineering(initialState?.engineeringB),
  );
  const [engineering, setEngineering] = useState<EngineeringConfig>(() =>
    cloneEngineering(initialState?.engineeringB),
  );
  const engineeringRef = useRef(engineering);
  engineeringRef.current = engineering;
  const [engineeringA, setEngineeringA] = useState<EngineeringConfig>(() =>
    cloneEngineering(initialState?.engineeringA),
  );
  const [engineeringMessage, setEngineeringMessage] = useState<string>();
  const [experimentMode, setExperimentMode] = useState<ExperimentMode>(
    initialState?.experimentMode ?? "single",
  );
  const [abMode, setAbMode] = useState<AbMode>(() =>
    JSON.stringify(initialState?.engineeringA) !==
    JSON.stringify(initialState?.engineeringB)
      ? "engineering"
      : "flow",
  );
  const [resultMode, setResultMode] = useState<ResultMode>(
    initialState?.resultMode ?? "steady",
  );
  const [resultView, setResultView] = useState<"guide" | "engineering">(
    "guide",
  );
  const [colorMaxC, setColorMaxC] = useState<125 | 180>(
    initialState?.colorMaxC ?? 125,
  );
  const [activeCase, setActiveCase] = useState<"A" | "B">("B");
  const restoredInitialFlow = initialState
    ? restoreSingleFlow(initialState)
    : { flowLMin: 4, flowDraft: "4.0" };
  const [flowLMin, setFlowLMin] = useState(restoredInitialFlow.flowLMin);
  const [flowDraft, setFlowDraft] = useState(restoredInitialFlow.flowDraft);
  const [flowError, setFlowError] = useState<string>();
  const [flowA, setFlowA] = useState(initialState?.flowA ?? 2);
  const [flowB, setFlowB] = useState(initialState?.flowB ?? 8);
  const [flowBInput, setFlowBInput] = useState(
    (initialState?.flowB ?? 8).toFixed(1),
  );
  const [flowBError, setFlowBError] = useState<string>();
  const [frameIndex, setFrameIndex] = useState(
    initialState?.frameIndex ?? 3600,
  );
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 10 | 60>(1);
  const [boundaryMessage, setBoundaryMessage] = useState<string>();
  const [shareMessage, setShareMessage] = useState<string>();
  const [selectedPart, setSelectedPart] = useState<MotorPartId>(
    initialState?.selectedPart ?? "winding",
  );
  const [viewerResetToken, setViewerResetToken] = useState(0);
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("viewer");
  const [activeStory, setActiveStory] = useState<StoryId>("daily");
  const [guideOpen, setGuideOpen] = useState(true);
  const [viewerCommand, setViewerCommand] = useState<{
    mode: StoryViewerMode;
    token: number;
  }>({ mode: "assembled", token: 0 });
  const [pathRevealToken, setPathRevealToken] = useState(0);
  const [tourRunning, setTourRunning] = useState(false);
  const [tourElapsed, setTourElapsed] = useState(0);
  const [tourStep, setTourStep] = useState(0);
  const [timelineTab, setTimelineTab] = useState<"timeline" | "s1" | "network">(
    "timeline",
  );
  const [bottleneckHighlightToken, setBottleneckHighlightToken] = useState(0);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [validationModalOpen, setValidationModalOpen] = useState(false);
  const [poePrediction, setPoePrediction] = useState<PoePrediction>();
  const [lockFClassLimit, setLockFClassLimit] = useState(false);
  const [lang, setLang] = useState<"zh" | "en">("zh");
  const [activeIndustrialPreset, setActiveIndustrialPreset] =
    useState<IndustrialPresetId>("teaching_15kw");
  const importInputRef = useRef<HTMLInputElement>(null);
  const poeFlowSnapshots = useMemo(() => {
    const shared = {
      geometry: DEFAULT_GEOMETRY,
      electrical: DEFAULT_ELECTRICAL,
      config: DEFAULT_ENGINEERING_CONFIG,
      inletC: DEFAULT_BOUNDARIES.inletC,
      ambientC: DEFAULT_BOUNDARIES.ambientC,
    };
    return {
      a: solveEngineeringSteady({ ...shared, flowLMin: 2 }),
      b: solveEngineeringSteady({ ...shared, flowLMin: 8 }),
    };
  }, []);

  const geometryErrors = useMemo(
    () => validateGeometry(geometryDraft),
    [geometryDraft],
  );
  const electricalErrors = useMemo(
    () => validateElectrical(electricalDraft),
    [electricalDraft],
  );
  const engineeringErrors = useMemo(
    () => validateEngineeringConfig(engineeringDraft),
    [engineeringDraft],
  );
  const inputError = experimentMode === "single" ? flowError : flowBError;
  const singleInputKey = useMemo(
    () =>
      buildEngineeringInputKey(
        geometry,
        electrical,
        engineering,
        boundaries,
        flowLMin,
      ),
    [geometry, electrical, engineering, boundaries, flowLMin],
  );
  const inputKeyA = useMemo(
    () =>
      buildEngineeringInputKey(
        geometry,
        electrical,
        engineeringA,
        boundaries,
        flowA,
      ),
    [geometry, electrical, engineeringA, boundaries, flowA],
  );
  const inputKeyB = useMemo(
    () =>
      buildEngineeringInputKey(
        geometry,
        electrical,
        engineering,
        boundaries,
        flowB,
      ),
    [geometry, electrical, engineering, boundaries, flowB],
  );

  const requests = useMemo(() => {
    if (inputError) return [];
    const shared = {
      geometry,
      electrical,
      inletC: boundaries.inletC,
      ambientC: boundaries.ambientC,
    };
    if (experimentMode === "single")
      return [
        {
          caseId: "single",
          flowLMin,
          inputKey: singleInputKey,
          engineering,
          ...shared,
        },
      ];
    return [
      {
        caseId: "A",
        flowLMin: flowA,
        inputKey: inputKeyA,
        engineering: engineeringA,
        ...shared,
      },
      {
        caseId: "B",
        flowLMin: flowB,
        inputKey: inputKeyB,
        engineering,
        ...shared,
      },
    ];
  }, [
    inputError,
    experimentMode,
    flowLMin,
    singleInputKey,
    flowA,
    inputKeyA,
    flowB,
    inputKeyB,
    geometry,
    electrical,
    engineering,
    engineeringA,
    boundaries.inletC,
    boundaries.ambientC,
  ]);

  const { results, pending, errors, engine } = useThermalWorker(requests);
  const singleResult = currentResult(results.single, singleInputKey);
  const resultA = currentResult(results.A, inputKeyA);
  const resultB = currentResult(results.B, inputKeyB);
  const activeCaseId: CaseId =
    experimentMode === "single" ? "single" : activeCase;
  const activeResult =
    experimentMode === "single"
      ? singleResult
      : activeCase === "A"
        ? resultA
        : resultB;
  const activeEngineering =
    experimentMode === "single"
      ? engineering
      : activeCase === "A"
        ? engineeringA
        : engineering;
  const snapshotA = inputError
    ? undefined
    : experimentMode === "single"
      ? snapshotFor(singleResult, resultMode, frameIndex)
      : snapshotFor(resultA, resultMode, frameIndex);
  const snapshotB =
    !inputError && experimentMode === "ab"
      ? snapshotFor(resultB, resultMode, frameIndex)
      : undefined;
  const activeSnapshot =
    experimentMode === "single"
      ? snapshotA
      : activeCase === "A"
        ? snapshotA
        : snapshotB;
  const pendingA =
    experimentMode === "single" ? Boolean(pending.single) : Boolean(pending.A);
  const pendingB = experimentMode === "ab" && Boolean(pending.B);
  const activePending =
    activeCaseId === "single"
      ? pendingA
      : activeCase === "A"
        ? pendingA
        : pendingB;
  const activeFlow =
    activeResult?.steady.hydraulics.flowLMin ??
    (experimentMode === "single"
      ? flowLMin
      : activeCase === "A"
        ? flowA
        : flowB);
  const displayFlowA = resultA?.steady.hydraulics.flowLMin ?? flowA;
  const displayFlowB = resultB?.steady.hydraulics.flowLMin ?? flowB;
  const activeHotspotC = activeSnapshot
    ? ((activeSnapshot as { endWindingHotspotC?: number }).endWindingHotspotC ??
      activeResult?.steady.endWindingHotspotC ??
      estimateEndWindingHotspotC(
        activeSnapshot.nodeTemperatures.winding,
        activeSnapshot.heatSources.winding,
        activeEngineering.materials,
      ))
    : undefined;
  const modelLabel =
    (activeSnapshot as { modelLabel?: "baseline" | "engineering" } | undefined)
      ?.modelLabel ?? "baseline";
  const insulationLimitC = resolveInsulationLimitC(
    INSULATIONS[activeEngineering.materials.insulationId].ratedTempC,
    lockFClassLimit,
  );
  const magnetLimitC = MAGNETS[activeEngineering.materials.magnetId].ratedTempC;

  const envelope = useMemo(() => {
    if (resultView !== "engineering" || !activeResult) return undefined;
    try {
      return computeEngineeringEnvelope({
        geometry,
        electrical,
        config: activeEngineering,
        inletC: boundaries.inletC,
        ambientC: boundaries.ambientC,
        flowLMin: activeResult.steady.hydraulics.flowLMin,
        currentSteady: activeResult.steady,
        insulationLimitC: lockFClassLimit ? insulationLimitC : undefined,
      });
    } catch {
      return undefined;
    }
  }, [
    resultView,
    activeResult,
    geometry,
    electrical,
    activeEngineering,
    boundaries.inletC,
    boundaries.ambientC,
    lockFClassLimit,
    insulationLimitC,
  ]);

  const insulationLedger = useMemo(() => {
    if (!activeResult) return undefined;
    try {
      return computeInsulationLedger({
        geometry,
        electrical,
        config: activeEngineering,
        inletC: boundaries.inletC,
        ambientC: boundaries.ambientC,
        flowLMin: activeResult.steady.hydraulics.flowLMin,
        selectedSteady: activeResult.steady,
      });
    } catch {
      return undefined;
    }
  }, [
    activeResult,
    geometry,
    electrical,
    activeEngineering,
    boundaries.inletC,
    boundaries.ambientC,
  ]);

  const s1InputA = useMemo(
    () => ({
      geometry,
      electrical,
      config: experimentMode === "single" ? engineering : engineeringA,
      inletC: boundaries.inletC,
      ambientC: boundaries.ambientC,
      flowLMin: experimentMode === "single" ? flowLMin : flowA,
      insulationLimitC: lockFClassLimit ? insulationLimitC : undefined,
    }),
    [
      geometry,
      electrical,
      engineering,
      engineeringA,
      experimentMode,
      flowLMin,
      flowA,
      boundaries.inletC,
      boundaries.ambientC,
      lockFClassLimit,
      insulationLimitC,
    ],
  );
  const s1InputB = useMemo(
    () => ({
      geometry,
      electrical,
      config: engineering,
      inletC: boundaries.inletC,
      ambientC: boundaries.ambientC,
      flowLMin: flowB,
      insulationLimitC: lockFClassLimit ? insulationLimitC : undefined,
    }),
    [
      geometry,
      electrical,
      engineering,
      flowB,
      boundaries.inletC,
      boundaries.ambientC,
      lockFClassLimit,
      insulationLimitC,
    ],
  );

  const labState = useMemo<LabStateV2>(
    () => ({
      version: 2,
      geometry,
      electrical,
      engineeringA,
      engineeringB: engineering,
      boundaries,
      flowA: flowAForSharedState(experimentMode, flowA, flowLMin),
      flowB,
      experimentMode,
      resultMode,
      frameIndex,
      selectedPart,
      colorMaxC,
      missionProfileId: engineering.missionProfileId,
    }),
    [
      geometry,
      electrical,
      engineeringA,
      engineering,
      boundaries,
      flowA,
      flowLMin,
      flowB,
      experimentMode,
      resultMode,
      frameIndex,
      selectedPart,
      colorMaxC,
    ],
  );

  useEffect(() => {
    if (!playing || resultMode !== "transient") return;
    let animationFrame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const elapsedSeconds = Math.min(0.1, (now - previous) / 1000);
      previous = now;
      setFrameIndex((current) =>
        Math.min(
          3600,
          current + Math.max(1, Math.round((elapsedSeconds * speed) / 0.5)),
        ),
      );
      animationFrame = requestAnimationFrame(tick);
    };
    animationFrame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animationFrame);
  }, [playing, resultMode, speed]);

  useEffect(() => {
    if (frameIndex >= 3600 && playing) setPlaying(false);
  }, [frameIndex, playing]);

  const restoreDefaults = () => {
    const defaults = cloneEngineering();
    setGeometryDraft({ ...DEFAULT_GEOMETRY });
    setGeometry({ ...DEFAULT_GEOMETRY });
    setElectricalDraft({ ...DEFAULT_ELECTRICAL });
    setElectrical({ ...DEFAULT_ELECTRICAL });
    setBoundaryDraft({ ...DEFAULT_BOUNDARIES });
    setBoundaries({ ...DEFAULT_BOUNDARIES });
    setEngineeringDraft(defaults);
    setEngineering(defaults);
    setEngineeringA(cloneEngineering());
    setEngineeringMessage(undefined);
    setExperimentMode("single");
    setAbMode("flow");
    setResultMode("steady");
    setResultView("guide");
    setColorMaxC(125);
    setActiveCase("B");
    setFlowLMin(4);
    setFlowDraft("4.0");
    setFlowError(undefined);
    setFlowA(2);
    setFlowB(8);
    setFlowBInput("8.0");
    setFlowBError(undefined);
    setFrameIndex(3600);
    setPlaying(false);
    setSpeed(1);
    setBoundaryMessage(undefined);
    setShareMessage(undefined);
    setSelectedPart("winding");
    setViewerResetToken((value) => value + 1);
    setActiveStory("daily");
    setViewerCommand((current) => ({
      mode: "assembled",
      token: current.token + 1,
    }));
    setPathRevealToken(0);
    setTourRunning(false);
    setTourElapsed(0);
    setTourStep(0);
    setTimelineTab("timeline");
    setPoePrediction(undefined);
    setLockFClassLimit(false);
    setValidationModalOpen(false);
    setGuideOpen(true);
  };

  const runFlowPoe = () => {
    const defaults = cloneEngineering();
    setGeometryDraft({ ...DEFAULT_GEOMETRY });
    setGeometry({ ...DEFAULT_GEOMETRY });
    setElectricalDraft({ ...DEFAULT_ELECTRICAL });
    setElectrical({ ...DEFAULT_ELECTRICAL });
    setBoundaryDraft({ ...DEFAULT_BOUNDARIES });
    setBoundaries({ ...DEFAULT_BOUNDARIES });
    setEngineeringDraft(defaults);
    setEngineering(defaults);
    setEngineeringA(cloneEngineering());
    setEngineeringMessage(undefined);
    setExperimentMode("ab");
    setAbMode("flow");
    setResultMode("steady");
    setResultView("guide");
    setColorMaxC(125);
    setActiveCase("B");
    setFlowA(2);
    setFlowB(8);
    setFlowBInput("8.0");
    setFlowBError(undefined);
    setFlowError(undefined);
    setFrameIndex(3600);
    setPlaying(false);
    setSelectedPart("winding");
    setActiveStory("daily");
    setActiveIndustrialPreset("teaching_15kw");
    setLockFClassLimit(false);
    setTourRunning(false);
    setViewerCommand((current) => ({
      mode: "assembled",
      token: current.token + 1,
    }));
  };

  const activateStory = (id: StoryId, automatic = false): EngineeringConfig => {
    if (!automatic) setTourRunning(false);
    setActiveIndustrialPreset("teaching_15kw");
    const preset = STORY_PRESETS[id];
    const nextEngineering = cloneEngineering(preset.engineering);
    setGeometryDraft({ ...DEFAULT_GEOMETRY });
    setGeometry({ ...DEFAULT_GEOMETRY });
    setElectricalDraft({ ...preset.electrical });
    setElectrical({ ...preset.electrical });
    setBoundaryDraft({ ...preset.boundaries });
    setBoundaries({ ...preset.boundaries });
    setEngineeringDraft(nextEngineering);
    setEngineering(nextEngineering);
    setEngineeringA(cloneEngineering());
    setEngineeringMessage(undefined);
    setExperimentMode("single");
    setAbMode("flow");
    setResultMode(preset.resultMode);
    setResultView(preset.resultView);
    setColorMaxC(preset.colorMaxC);
    setFlowLMin(preset.flowLMin);
    setFlowDraft(preset.flowLMin.toFixed(1));
    setFlowError(undefined);
    setFlowA(2);
    setFlowB(8);
    setFlowBInput("8.0");
    setFlowBError(undefined);
    setFrameIndex(preset.frameIndex);
    setPlaying(false);
    setSpeed(1);
    setSelectedPart("winding");
    setActiveStory(id);
    setViewerCommand((current) => ({
      mode: preset.viewerMode,
      token: current.token + 1,
    }));
    setPathRevealToken(0);
    return nextEngineering;
  };

  const upgradeEpoxy = () => {
    applyEngineeringConfig(withEpoxyInsulation(engineeringDraft));
  };

  const showQSweep = () => {
    setResultMode("steady");
    setTimelineTab("timeline");
  };

  const inspectBottleneck = () => {
    setSelectedPart("winding");
    setViewerCommand((current) => ({
      mode: "section",
      token: current.token + 1,
    }));
    setBottleneckHighlightToken((value) => value + 1);
  };

  const runGuideStep = (step: 1 | 2 | 3) => {
    if (step === 1) {
      activateStory("heat");
      return;
    }
    const baseEngineering =
      activeStory === "heat" ? engineeringDraft : activateStory("heat");
    const nextEngineering = heatGuideEngineering(
      activeStory,
      baseEngineering,
      STORY_PRESETS.heat.engineering,
      step,
    );
    applyEngineeringConfig(nextEngineering);
    if (step === 2) {
      setFlowLMin(25);
      setFlowDraft("25.0");
      setFlowError(undefined);
      setResultMode("steady");
      setTimelineTab("timeline");
      setSelectedPart("winding");
      setPathRevealToken((value) => value + 1);
    }
  };

  useEffect(() => {
    if (!tourRunning) return;
    const startedAt = performance.now();
    let previousStep = -1;
    const applyTourStep = (index: number) => {
      const step = TOUR_STEPS[index];
      if (step.story) activateStory(step.story, true);
      if (step.inletC !== undefined) {
        setBoundaryDraft((current) => ({ ...current, inletC: step.inletC! }));
        setBoundaries((current) => ({ ...current, inletC: step.inletC! }));
      }
      if (step.flowLMin !== undefined) {
        setFlowLMin(step.flowLMin);
        setFlowDraft(step.flowLMin.toFixed(1));
        setFlowError(undefined);
      }
      if (index === 1) {
        setResultMode("steady");
        setTimelineTab("timeline");
      }
      if (step.manualPump) {
        applyEngineeringConfig(
          withManualPump(engineeringRef.current),
          "导览已切换为手动恒流，水路按 25 L/min 独立扫描。",
        );
      }
      if (step.epoxyInsulation) {
        applyEngineeringConfig(
          withEpoxyInsulation(engineeringRef.current),
          "导览已切换为高导热环氧灌封，内部热阻已打通。",
        );
      }
      setSelectedPart(step.selectedPart);
      setViewerCommand((current) => ({
        mode: step.viewerMode,
        token: current.token + 1,
      }));
    };
    const timer = window.setInterval(() => {
      const elapsed = Math.min(
        TOUR_DURATION_S,
        (performance.now() - startedAt) / 1000,
      );
      const step = tourStepIndexAt(elapsed);
      setTourElapsed(elapsed);
      setTourStep(step);
      if (step !== previousStep) {
        applyTourStep(step);
        previousStep = step;
      }
      if (elapsed >= TOUR_DURATION_S) {
        window.clearInterval(timer);
        setTourRunning(false);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [tourRunning]);

  const startTour = () => {
    setTourElapsed(0);
    setTourStep(0);
    setTourRunning(true);
  };

  const applyGeometry = () => {
    if (Object.keys(geometryErrors).length > 0) return;
    setGeometry({ ...geometryDraft });
    setPlaying(false);
    setEngineeringMessage(
      "几何已应用，节点体积、导热面积、气隙与热容按一阶物理关系缩放。",
    );
  };
  const applyElectrical = () => {
    if (Object.keys(electricalErrors).length > 0) return;
    setElectrical({ ...electricalDraft });
    setPlaying(false);
    setEngineeringMessage(
      "电气参数已应用；推算损耗模式会联动铜耗、铁耗与磁钢涡流损耗。",
    );
  };
  const applyEngineeringConfig = (
    next: EngineeringConfig,
    message = "工程配置已实时应用，三维与 Worker 正在同步更新。",
  ) => {
    setEngineeringDraft(next);
    const errors = validateEngineeringConfig(next);
    if (Object.keys(errors).length === 0) {
      setEngineering(cloneEngineering(next));
      setPlaying(false);
      setEngineeringMessage(message);
    } else {
      setEngineeringMessage(`未应用非法输入：${Object.values(errors)[0]}`);
    }
  };

  const updateEngineeringDraft = (patch: Partial<EngineeringConfig>) => {
    applyEngineeringConfig({ ...engineeringDraft, ...patch });
  };
  const applyCalibration = (slotScale: number, contactScale: number) => {
    const next = {
      ...engineeringDraft,
      slotResistanceScale: slotScale,
      contactResistanceScale: contactScale,
    };
    setEngineeringDraft(next);
    setEngineering(cloneEngineering(next));
    setPlaying(false);
    setEngineeringMessage(
      `台架反标定已应用：slotScale=${slotScale.toFixed(3)}，contactScale=${contactScale.toFixed(3)}。`,
    );
  };

  const commitFlow = (raw: string) => {
    setFlowDraft(raw);
    const value = Number(raw);
    const error = validateFlow(value);
    setFlowError(error);
    if (!error) {
      setFlowLMin(value);
      const nextEngineering = withManualPump(engineering);
      if (nextEngineering !== engineering) {
        setEngineering(nextEngineering);
        setEngineeringDraft(nextEngineering);
        setEngineeringMessage("手动流量已应用，水泵模式自动切回 manual。");
      }
    }
  };
  const changeFlowRange = (value: number) => {
    const error = validateFlow(value);
    setFlowError(error);
    setFlowDraft(value.toFixed(1));
    if (!error) {
      setFlowLMin(value);
      if (engineering.pumpId !== "manual") {
        setEngineering((current) => ({ ...current, pumpId: "manual" }));
        setEngineeringDraft((current) => ({ ...current, pumpId: "manual" }));
        setEngineeringMessage("手动流量已应用，水泵模式自动切回 manual。");
      }
    }
  };
  const commitFlowB = (raw: string) => {
    setFlowBInput(raw);
    const value = Number(raw);
    const error = validateFlow(value);
    setFlowBError(error);
    if (!error) {
      setFlowB(value);
      const nextEngineering = withManualPump(engineering);
      if (nextEngineering !== engineering) {
        setEngineering(nextEngineering);
        setEngineeringDraft(nextEngineering);
        setEngineeringMessage("手动流量已应用，水泵模式自动切回 manual。");
      }
    }
  };
  const changeFlowBRange = (value: number) => {
    const error = validateFlow(value);
    setFlowBError(error);
    setFlowBInput(value.toFixed(1));
    if (!error) {
      setFlowB(value);
      if (engineering.pumpId !== "manual") {
        setEngineering((current) => ({ ...current, pumpId: "manual" }));
        setEngineeringDraft((current) => ({ ...current, pumpId: "manual" }));
        setEngineeringMessage("手动流量已应用，水泵模式自动切回 manual。");
      }
    }
  };
  const applyBoundaries = () => {
    const firstError = Object.values(validateBoundaries(boundaryDraft))[0];
    if (firstError) {
      setBoundaryMessage(firstError);
      return;
    }
    setBoundaries({ ...boundaryDraft });
    setBoundaryMessage(
      Math.abs(boundaryDraft.inletC - 35) < 1e-9
        ? "已应用共享边界，稳态与瞬态结果已更新。"
        : "已应用共享边界；冷却液物性按入口温度线性插值。",
    );
  };

  const changeExperimentMode = (mode: ExperimentMode) => {
    setPlaying(false);
    setExperimentMode(mode);
    if (mode === "ab") {
      if (abMode === "flow") setEngineeringA(cloneEngineering(engineering));
      setResultMode("transient");
      setFrameIndex(3600);
      setActiveCase("B");
    } else if (abMode === "engineering") {
      const restored = cloneEngineering(
        engineeringForSingleMode(abMode, engineering, engineeringA),
      );
      setEngineering(restored);
      setEngineeringDraft(restored);
      setEngineeringMessage("已退出跨方案对比，单工况恢复为 A 组锁定基准。");
    }
  };
  const changeAbMode = (mode: AbMode) => {
    if (mode === "flow") {
      if (abMode === "engineering") {
        const baseline = cloneEngineering(engineeringA);
        setEngineering(baseline);
        setEngineeringDraft(baseline);
      } else {
        setEngineeringA(cloneEngineering(engineering));
      }
      if (Math.abs(flowA - flowB) < 1e-6) {
        setFlowA(2);
        setFlowB(8);
        setFlowBInput("8.0");
        setFlowBError(undefined);
      }
    }
    setAbMode(mode);
    setExperimentMode("ab");
    setResultMode("transient");
    setFrameIndex(3600);
    setActiveCase("B");
    setPlaying(false);
  };
  const lockBaselineA = () => {
    setEngineeringA(cloneEngineering(engineering));
    setAbMode("engineering");
    setExperimentMode("ab");
    setResultMode("transient");
    setFrameIndex(3600);
    setActiveCase("B");
    setPlaying(false);
    setEngineeringMessage(
      "当前 B 配置已锁定为 A 组基准快照；现在可自由修改 B 组工程配置。",
    );
  };
  const applyComparisonPreset = (
    preset: "potting" | "coolant" | "topology",
  ) => {
    const patch: Partial<EngineeringConfig> =
      preset === "potting"
        ? {
            materials: {
              ...engineering.materials,
              insulationId: "epoxy_potted",
            },
          }
        : preset === "coolant"
          ? { coolantId: "dowtherm_sr1_50" }
          : {
              waterway: {
                ...engineering.waterway,
                topology: "axial_serpentine",
                parallelPaths: 1,
              },
            };
    const baseline = cloneEngineering(engineering);
    const next = { ...engineering, ...patch };
    const comparisonFlows = comparisonFlowState(flowLMin);
    setEngineeringDraft(next);
    setEngineering(next);
    setFlowA(comparisonFlows.flowA);
    setFlowB(comparisonFlows.flowB);
    setFlowBInput(comparisonFlows.flowBInput);
    setFlowBError(undefined);
    setAbMode("engineering");
    setEngineeringA(baseline);
    setExperimentMode("ab");
    setResultMode("transient");
    setFrameIndex(3600);
    setActiveCase("B");
    setPlaying(false);
    setEngineeringMessage(
      "跨方案 A/B 预设已应用；A 组保持基准，B 组使用所选工程方案。",
    );
  };
  const changeResultMode = (mode: ResultMode) => {
    setPlaying(false);
    setResultMode(mode);
  };
  const changePlaying = (playing: boolean) => {
    if (playing) setFrameIndex(frameForPlayback(frameIndex, true));
    setPlaying(playing);
  };
  const changeFrame = (frame: number) => {
    setPlaying(false);
    setFrameIndex(Math.max(0, Math.min(3600, Math.round(frame))));
  };

  const applySharedState = (state: LabStateV2) => {
    const restoredFlow = restoreSingleFlow(state);
    setGeometryDraft({ ...state.geometry });
    setGeometry({ ...state.geometry });
    setElectricalDraft({ ...state.electrical });
    setElectrical({ ...state.electrical });
    setBoundaryDraft({ ...state.boundaries });
    setBoundaries({ ...state.boundaries });
    setEngineeringDraft(cloneEngineering(state.engineeringB));
    setEngineering(cloneEngineering(state.engineeringB));
    setEngineeringA(cloneEngineering(state.engineeringA));
    setFlowA(state.flowA);
    setFlowB(state.flowB);
    setFlowBInput(state.flowB.toFixed(1));
    setFlowLMin(restoredFlow.flowLMin);
    setFlowDraft(restoredFlow.flowDraft);
    setFlowError(undefined);
    setFlowBError(undefined);
    setExperimentMode(state.experimentMode);
    setResultMode(state.resultMode);
    setFrameIndex(state.frameIndex);
    setSelectedPart(state.selectedPart);
    setColorMaxC(state.colorMaxC);
    setAbMode(
      JSON.stringify(state.engineeringA) === JSON.stringify(state.engineeringB)
        ? "flow"
        : "engineering",
    );
    setPlaying(false);
    setShareMessage("JSON v2 状态已导入。");
    setActiveStory("daily");
    setViewerCommand((current) => ({
      mode: "assembled",
      token: current.token + 1,
    }));
  };
  const copyShareUrl = async () => {
    try {
      await navigator.clipboard.writeText(
        buildShareUrl(labState, window.location.origin),
      );
      setShareMessage("?cfg= 复现链接已复制。");
    } catch {
      setShareMessage("浏览器未允许剪贴板，请使用 JSON 导出。");
    }
  };
  const downloadText = (filename: string, text: string, type: string) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const exportJson = () =>
    downloadText(
      "pmsm-cooling-lab-state-v2.json",
      serializeLabState(labState),
      "application/json",
    );
  const reportSummary = useMemo(() => {
    if (!reportModalOpen || !activeSnapshot || !activeResult) return [];
    const summary = buildEngineeringReportSummary({
      snapshot: activeSnapshot,
      steady: activeResult.steady,
      activeCaseId,
      resultMode,
      frameIndex,
      geometry,
      electrical,
      config: activeEngineering,
      inletC: boundaries.inletC,
      ambientC: boundaries.ambientC,
      envelope,
      insulationLimitC: lockFClassLimit ? insulationLimitC : undefined,
    });
    return [
      ...summary,
      ...insulationLedgerReportLines(insulationLedger, lockFClassLimit),
      ...buildPoeReportLines(
        poePrediction,
        poeFlowSnapshots.a,
        poeFlowSnapshots.b,
      ),
    ];
  }, [
    reportModalOpen,
    activeSnapshot,
    activeResult,
    activeCaseId,
    resultMode,
    frameIndex,
    geometry,
    electrical,
    activeEngineering,
    boundaries.inletC,
    boundaries.ambientC,
    envelope,
    insulationLedger,
    lockFClassLimit,
    insulationLimitC,
    poePrediction,
    poeFlowSnapshots,
  ]);
  const reportVerdict = useMemo(() => {
    if (!reportModalOpen || !activeSnapshot) return undefined;
    const hotspotC =
      (activeSnapshot as { endWindingHotspotC?: number }).endWindingHotspotC ??
      activeResult?.steady.endWindingHotspotC ??
      activeSnapshot.nodeTemperatures.winding;
    return buildReportVerdict({
      snapshot: activeSnapshot,
      hotspotC,
      insulationLimitC,
      magnetLimitC,
      improvements: envelope?.improvements,
    });
  }, [
    reportModalOpen,
    activeSnapshot,
    activeResult,
    insulationLimitC,
    magnetLimitC,
    envelope?.improvements,
  ]);
  const reportMarkdown = useMemo(
    () =>
      reportModalOpen
        ? generateMarkdownReport({
            title: REPORT_TITLE,
            state: labState,
            summaryLines: reportSummary,
          })
        : "",
    [reportModalOpen, labState, reportSummary],
  );
  const copyReport = async () => {
    if (!reportMarkdown) return;
    try {
      await navigator.clipboard.writeText(reportMarkdown);
      setShareMessage("Markdown 报告全文已复制。");
    } catch {
      setShareMessage("浏览器未允许剪贴板，请下载 .md 报告文件。");
    }
  };
  const downloadReport = () => {
    if (!reportMarkdown) return;
    downloadText(
      "pmsm-engineering-screening.md",
      reportMarkdown,
      "text/markdown",
    );
  };

  const applyIndustrialPreset = (presetId: IndustrialPresetId) => {
    setTourRunning(false);
    const preset = INDUSTRIAL_PRESETS[presetId];
    const nextEngineering = cloneEngineering(preset.engineering);
    setActiveIndustrialPreset(presetId);
    setGeometryDraft({ ...preset.geometry });
    setGeometry({ ...preset.geometry });
    setElectricalDraft({ ...preset.electrical });
    setElectrical({ ...preset.electrical });
    setBoundaryDraft({ ...preset.boundaries });
    setBoundaries({ ...preset.boundaries });
    setEngineeringDraft(nextEngineering);
    setEngineering(nextEngineering);
    setEngineeringA(cloneEngineering(preset.engineering));
    setEngineeringMessage(undefined);
    setExperimentMode("single");
    setAbMode("flow");
    setResultMode("steady");
    setResultView(presetId === "teaching_15kw" ? "guide" : "engineering");
    setColorMaxC(preset.colorMaxC);
    setFlowLMin(preset.flowLMin);
    setFlowDraft(preset.flowLMin.toFixed(1));
    setFlowError(undefined);
    setPlaying(false);
    setSelectedPart("winding");
    setLockFClassLimit(false);
    if (presetId !== "teaching_15kw") setGuideOpen(false);
    setViewerCommand((current) => ({
      mode: presetId === "teaching_15kw" ? "assembled" : "half",
      token: current.token + 1,
    }));
  };

  const exportCsvDatasheet = () => {
    const steadySnapshot = activeResult?.steady;
    if (!steadySnapshot) {
      setShareMessage(
        lang === "en"
          ? "Solver still computing; try exporting CSV in a moment."
          : "当前工况正在求解，请稍候再导出 CSV。",
      );
      return;
    }
    const csv = generateThermalCsvDatasheet({
      geometry,
      electrical,
      boundaries,
      engineering: activeEngineering,
      steady: steadySnapshot,
    });
    downloadText(
      `pmsm-thermal-datasheet-${electrical.ratedPowerKw}kW.csv`,
      csv,
      "text/csv;charset=utf-8",
    );
    setShareMessage(
      lang === "en"
        ? "CSV thermal balance datasheet downloaded (Excel/MATLAB ready)."
        : "已导出 CSV 节点热平衡数据单（可直接用 Excel / MATLAB 打开）。",
    );
  };

  useEffect(() => {
    if (!reportModalOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setReportModalOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [reportModalOpen]);

  const contextLabel = !inputError
    ? activePending
      ? `${activeCaseId === "single" ? "单工况" : activeCaseId} · ${activeFlow.toFixed(1)} L/min · 正在计算`
      : `${activeCaseId === "single" ? "单工况" : activeCaseId} · ${activeFlow.toFixed(1)} L/min · ${resultMode === "steady" ? "独立稳态" : formatSimulationTime(frameIndex)}`
    : undefined;
  const thermalStep =
    activeStory !== "heat"
      ? 0
      : flowLMin >= 25
        ? engineering.materials.insulationId === "epoxy_potted"
          ? 3
          : 2
        : 1;

  return (
    <div className="app-shell" data-mobile-panel={mobilePanel}>
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <BrandMark />
          </div>
          <div>
            <span>PMSM / COOLING LAB</span>
            <strong>
              {lang === "en"
                ? "E-Drive Thermal Workbench"
                : "水套与喷油冷却交互实验室"}
            </strong>
          </div>
        </div>
        <div className="header-center">
          <span className="round-badge">
            {lang === "en"
              ? "3D Parametric LPTN & Pre-Screening Workbench"
              : "参数化三维热网络教学与工业初筛工作台"}
          </span>
          <span className="header-divider" />
          <span>
            {lang === "en"
              ? "7-Node Conservation · SPM/IPM · Jacket & Oil-Spray"
              : "7 节点严格守恒 · SPM/IPM 双转子 · 水套与喷油直冷"}
          </span>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="lang-switch-btn"
            data-testid="lang-toggle"
            onClick={() =>
              setLang((current) => (current === "zh" ? "en" : "zh"))
            }
            title="切换中英文界面 / Toggle Chinese & English UI"
          >
            {lang === "zh" ? "EN / 中文" : "中文 / EN"}
          </button>
          <button
            className={`tour-button ${tourRunning ? "running" : ""}`}
            onClick={tourRunning ? () => setTourRunning(false) : startTour}
          >
            {tourRunning
              ? lang === "en"
                ? `■ Stop · ${Math.round((tourElapsed / TOUR_DURATION_S) * 100)}%`
                : `■ 停止导览 · ${Math.round((tourElapsed / TOUR_DURATION_S) * 100)}%`
              : lang === "en"
                ? "▶ 30s Auto Tour"
                : "▶ 30秒自动导览"}
          </button>
          <button onClick={() => setValidationModalOpen(true)}>
            {lang === "en" ? "📐 Benchmarks" : "📐 模型验证"}
          </button>
          <button onClick={() => setReportModalOpen(true)}>
            {lang === "en" ? "📄 Report" : "📄 实验报告"}
          </button>
          <button
            type="button"
            data-testid="export-csv-button"
            onClick={exportCsvDatasheet}
          >
            {lang === "en" ? "📊 CSV Data" : "📊 导出 CSV"}
          </button>
          <details className="more-tools">
            <summary>⋯ 更多工具</summary>
            <div className="more-tools-menu">
              <button onClick={copyShareUrl}>复制复现链接</button>
              <button onClick={exportJson}>导出 JSON</button>
              <button onClick={() => importInputRef.current?.click()}>
                导入 JSON
              </button>
              <button
                className="restore-button"
                onClick={() => {
                  restoreDefaults();
                  document
                    .querySelector<HTMLDetailsElement>(".more-tools")
                    ?.removeAttribute("open");
                }}
              >
                一键恢复默认
              </button>
            </div>
          </details>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              try {
                applySharedState(parseLabState(await file.text()));
              } catch (error) {
                setShareMessage(
                  error instanceof Error ? error.message : "JSON 导入失败。",
                );
              }
              event.target.value = "";
              document
                .querySelector<HTMLDetailsElement>(".more-tools")
                ?.removeAttribute("open");
            }}
          />
        </div>
      </header>
      {tourRunning && (
        <div
          className="tour-progress"
          aria-label={`自动导览进度 ${Math.round((tourElapsed / TOUR_DURATION_S) * 100)}%`}
        >
          <i style={{ width: `${(tourElapsed / 30) * 100}%` }} />
        </div>
      )}
      {shareMessage && (
        <div className="share-message">
          {shareMessage}
          <button onClick={() => setShareMessage(undefined)}>关闭</button>
        </div>
      )}

      <section className="intro-bar">
        <div>
          <span className="intro-kicker">
            {lang === "en"
              ? "INDUSTRIAL E-DRIVE THERMAL PRE-SCREENING & TEACHING LAB · ZERO-INSTALL 3D BROWSER CAE"
              : "工业电驱热管理初筛 & 高校《电机学》实验工作台 · 免装几十 GB 商业仿真，浏览器 1 秒剖开三维电机"}
          </span>
          <h1>
            {lang === "en"
              ? "When an e-motor overheats, is maxing out coolant flow enough?"
              : "电机发高烧时，光把水流量开到最大管用吗？"}
          </h1>
          <p className="intro-sub">
            {lang === "en"
              ? "Compare SPM vs. buried V-shape IPM rotors and indirect water jackets vs. direct ATF end-winding oil spray with a 7-node energy-conserving LPTN."
              : "支持 SPM/IPM V型双转子与机壳水套/端部喷油直冷跨代对比，用 7 节点严格能量守恒模型定量初筛真实散热咽喉"}
          </p>
        </div>
        <div className="intro-facts">
          <span>
            <b>{electrical.ratedPowerKw.toFixed(1)} kW</b>{" "}
            {lang === "en" ? "Shaft" : "轴端"}
          </span>
          <span>
            <b>{electrical.speedRpm.toFixed(0)}</b> r/min
          </span>
          <span>
            <b>{electrical.dcBusVoltageV.toFixed(0)} V</b> DC
          </span>
          <span className="teaching-tag">
            {resolveRotorTopology(activeEngineering) === "ipm_v"
              ? "IPM V-Rotor"
              : "SPM"}
            {" · "}
            {resolveCoolingArchitecture(activeEngineering) === "oil_spray"
              ? lang === "en"
                ? "Oil Spray"
                : "喷油直冷"
              : resolveCoolingArchitecture(activeEngineering) ===
                  "hybrid_jacket_spray"
                ? lang === "en"
                  ? "Hybrid"
                  : "油水复合"
                : lang === "en"
                  ? "Water Jacket"
                  : "水套冷却"}
          </span>
        </div>
      </section>

      <section
        className="industrial-preset-bar"
        aria-label="工业原型机基准库"
        data-testid="industrial-preset-bar"
      >
        <span className="industrial-preset-label">
          {lang === "en" ? "Industrial Archetypes" : "工业机型库"}
        </span>
        <div className="industrial-preset-list">
          {INDUSTRIAL_PRESET_ORDER.map((presetId) => {
            const preset = INDUSTRIAL_PRESETS[presetId];
            return (
              <button
                key={presetId}
                type="button"
                data-testid={`preset-${presetId}`}
                className={`industrial-preset-chip ${activeIndustrialPreset === presetId ? "active" : ""}`}
                onClick={() => applyIndustrialPreset(presetId)}
              >
                <span className="preset-badge">{preset.badge}</span>
                <strong>
                  {lang === "en" ? preset.labelEn : preset.labelZh}
                </strong>
                <small>
                  {lang === "en" ? preset.summaryEn : preset.summaryZh}
                </small>
              </button>
            );
          })}
        </div>
      </section>

      <section className="story-bar" aria-label="场景体验">
        <div className="story-capsules">
          <span className="story-label">场景体验</span>
          {STORY_ORDER.map((id) => (
            <button
              key={id}
              data-testid={`story-${id}`}
              className={`story-capsule ${id} ${activeStory === id ? "active" : ""}`}
              onClick={() => activateStory(id)}
            >
              <strong>{STORY_PRESETS[id].label}</strong>
              <small>{STORY_PRESETS[id].kicker}</small>
            </button>
          ))}
        </div>
        {guideOpen && (
          <PoeLab
            flowSnapshotA={poeFlowSnapshots.a}
            flowSnapshotB={poeFlowSnapshots.b}
            prediction={poePrediction}
            onPredict={(prediction) => {
              setPoePrediction(prediction);
              runFlowPoe();
            }}
            onThermalStep={runGuideStep}
            thermalStep={thermalStep}
            ledger={insulationLedger}
            lockFClassLimit={lockFClassLimit}
            onLockFClassLimitChange={setLockFClassLimit}
            onClose={() => setGuideOpen(false)}
          />
        )}
      </section>

      <nav className="mobile-tabs" aria-label="窄屏面板">
        <button
          className={mobilePanel === "parameters" ? "active" : ""}
          onClick={() => setMobilePanel("parameters")}
        >
          参数
        </button>
        <button
          className={mobilePanel === "viewer" ? "active" : ""}
          onClick={() => setMobilePanel("viewer")}
        >
          三维
        </button>
        <button
          className={mobilePanel === "results" ? "active" : ""}
          onClick={() => setMobilePanel("results")}
        >
          读数
        </button>
        <button
          className={mobilePanel === "timeline" ? "active" : ""}
          onClick={() => setMobilePanel("timeline")}
        >
          曲线
        </button>
      </nav>

      <main className="lab-grid" data-mobile-panel={mobilePanel}>
        <div className="mobile-panel parameters-panel-wrap">
          <ParameterPanel
            geometryDraft={geometryDraft}
            electricalDraft={electricalDraft}
            boundaryDraft={boundaryDraft}
            appliedGeometry={geometry}
            appliedElectrical={electrical}
            appliedBoundaries={boundaries}
            geometryErrors={geometryErrors}
            electricalErrors={electricalErrors}
            engineering={engineeringDraft}
            engineeringErrors={engineeringErrors}
            engineeringMessage={engineeringMessage}
            experimentMode={experimentMode}
            abMode={abMode}
            resultMode={resultMode}
            flowA={flowA}
            flowB={flowB}
            flowBInput={flowBInput}
            flowBError={flowBError}
            flowLMin={flowLMin}
            flowDraft={flowDraft}
            flowError={flowError}
            effectiveFlowLMin={activeFlow}
            activeHeatSources={activeSnapshot?.heatSources}
            boundaryMessage={boundaryMessage}
            onExperimentModeChange={changeExperimentMode}
            onAbModeChange={changeAbMode}
            onLockBaselineA={lockBaselineA}
            onComparisonPreset={applyComparisonPreset}
            onResultModeChange={changeResultMode}
            onFlowBTextChange={setFlowBInput}
            onFlowBCommit={() => commitFlowB(flowBInput)}
            onFlowBRangeChange={changeFlowBRange}
            onGeometryChange={(field, value) =>
              setGeometryDraft((current) => ({ ...current, [field]: value }))
            }
            onElectricalChange={(field, value) =>
              setElectricalDraft((current) => ({ ...current, [field]: value }))
            }
            onBoundaryChange={(field, value) =>
              setBoundaryDraft((current) => ({ ...current, [field]: value }))
            }
            onPreviewGeometry={applyGeometry}
            onApplyElectrical={applyElectrical}
            onEngineeringChange={updateEngineeringDraft}
            onApplyCalibration={applyCalibration}
            onFlowTextChange={setFlowDraft}
            onFlowCommit={() => commitFlow(flowDraft)}
            onFlowRangeChange={changeFlowRange}
            onApplyBoundaries={applyBoundaries}
            onRestore={restoreDefaults}
            resetToken={viewerResetToken}
            insulationLimitC={lockFClassLimit ? insulationLimitC : undefined}
            lang={lang}
          />
        </div>
        <div className="mobile-panel viewer-panel-wrap">
          {tourRunning && (
            <div className="tour-hud-card" aria-live="polite">
              <div className="tour-hud-heading">
                <span>第 {tourStep + 1}/4 幕</span>
                <button type="button" onClick={() => setTourRunning(false)}>
                  跳过导览
                </button>
              </div>
              <strong>{TOUR_STEPS[tourStep].title}</strong>
              <p>{TOUR_STEPS[tourStep].body}</p>
              <div className="tour-hud-progress" aria-hidden="true">
                <i
                  style={{
                    width: `${Math.min(100, (tourElapsed / TOUR_DURATION_S) * 100)}%`,
                  }}
                />
              </div>
            </div>
          )}
          <MotorViewer
            geometry={geometry}
            materials={activeEngineering.materials}
            waterway={activeEngineering.waterway}
            flowLMin={activeFlow}
            result={activeSnapshot}
            thermalAvailable={
              !inputError && !activePending && Boolean(activeSnapshot)
            }
            statusLabel={contextLabel}
            modelLabel={modelLabel}
            colorMaxC={colorMaxC}
            insulationLimitC={insulationLimitC}
            magnetLimitC={magnetLimitC}
            selectedPart={selectedPart}
            resetToken={viewerResetToken}
            viewRequest={viewerCommand}
            pathRevealToken={pathRevealToken}
            bottleneckHighlightToken={bottleneckHighlightToken}
            rotorTopology={resolveRotorTopology(activeEngineering)}
            coolingArchitecture={resolveCoolingArchitecture(activeEngineering)}
            lang={lang}
            onSelectPart={setSelectedPart}
          />
          <MobileExperimentBar
            snapshot={activeSnapshot}
            hotspotC={activeHotspotC}
            experimentMode={experimentMode}
            activeCase={activeCase}
            flowA={displayFlowA}
            flowB={displayFlowB}
            activeFlow={activeFlow}
            onExperimentModeChange={changeExperimentMode}
            onActiveCase={(caseId) => {
              if (caseId !== "single") setActiveCase(caseId);
            }}
            onFlowChange={
              experimentMode === "single" ? changeFlowRange : changeFlowBRange
            }
          />
          <div className="under-viewer-strip">
            <div>
              <span>模型口径</span>
              <strong>
                {modelLabel === "engineering"
                  ? "一阶物理缩放推演"
                  : "教学基准直通 · 零漂移"}
              </strong>
            </div>
            <div>
              <span>求解口径</span>
              <strong>
                {resultMode === "steady"
                  ? "独立稳态 · 非 1800 s 瞬态末帧"
                  : `瞬态帧 ${frameIndex} · ${formatSimulationTime(frameIndex)}`}
              </strong>
            </div>
            <div>
              <span>任务剖面</span>
              <strong>
                {MISSION_PROFILES[activeEngineering.missionProfileId].label} ·
                色标 25–{colorMaxC} ℃
              </strong>
            </div>
          </div>
        </div>
        <div className="mobile-panel results-panel-wrap">
          <ResultsPanel
            snapshotA={snapshotA}
            snapshotB={snapshotB}
            thermalAvailable={!inputError}
            hydraulics={activeResult?.steady.hydraulics}
            pendingA={pendingA}
            pendingB={pendingB}
            errorMessage={inputError ?? errors[activeCaseId] ?? errors.worker}
            experimentMode={experimentMode}
            engineering={activeEngineering}
            modelLabel={modelLabel}
            resultMode={resultMode}
            activeCase={activeCase}
            flowA={
              experimentMode === "single"
                ? (singleResult?.steady.hydraulics.flowLMin ?? flowLMin)
                : displayFlowA
            }
            flowB={displayFlowB}
            frameIndex={frameIndex}
            selectedPart={selectedPart}
            onSelectPart={setSelectedPart}
            onActiveCase={(caseId) => {
              if (caseId !== "single") setActiveCase(caseId);
            }}
            onRestore={restoreDefaults}
            geometry={geometry}
            electrical={electrical}
            boundaries={boundaries}
            colorMaxC={colorMaxC}
            onColorMaxChange={setColorMaxC}
            envelope={envelope}
            conductances={activeResult?.steady.conductances}
            effectiveUaWK={activeResult?.steady.effectiveUaWK}
            insulationLimitC={insulationLimitC}
            insulationLedger={insulationLedger}
            lockFClassLimit={lockFClassLimit}
            resultView={resultView}
            onResultViewChange={setResultView}
            onMaxFlow={() => runGuideStep(2)}
            onUpgradeEpoxy={upgradeEpoxy}
            onInspectBottleneck={inspectBottleneck}
            onShowQSweep={showQSweep}
            onOpenValidation={() => setValidationModalOpen(true)}
          />
        </div>
      </main>

      <div className="mobile-panel timeline-panel-wrap">
        <TimelinePanel
          experimentMode={experimentMode}
          activeCase={activeCase}
          resultMode={resultMode}
          transientA={
            experimentMode === "single"
              ? singleResult?.transient
              : resultA?.transient
          }
          transientB={resultB?.transient}
          flowA={
            experimentMode === "single"
              ? (singleResult?.steady.hydraulics.flowLMin ?? flowLMin)
              : displayFlowA
          }
          flowB={displayFlowB}
          frameIndex={frameIndex}
          playing={playing}
          speed={speed}
          pending={activePending}
          selectedPart={selectedPart}
          insulationLimitC={insulationLimitC}
          magnetLimitC={magnetLimitC}
          missionProfileId={activeEngineering.missionProfileId}
          s1InputA={s1InputA}
          s1InputB={experimentMode === "ab" ? s1InputB : undefined}
          snapshot={activeSnapshot}
          conductances={activeResult?.steady.conductances}
          effectiveUaWK={activeResult?.steady.effectiveUaWK}
          colorMaxC={colorMaxC}
          tab={timelineTab}
          onTabChange={setTimelineTab}
          onSelectPart={setSelectedPart}
          onFrameChange={changeFrame}
          onPlayingChange={changePlaying}
          onSpeedChange={setSpeed}
          onResultModeChange={changeResultMode}
          onFlowSelect={
            experimentMode === "single" ? changeFlowRange : changeFlowBRange
          }
        />
      </div>

      <ValidationModal
        open={validationModalOpen}
        onClose={() => setValidationModalOpen(false)}
      />

      {reportModalOpen && (
        <div
          className="report-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setReportModalOpen(false);
          }}
        >
          <section
            className="report-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="report-modal-title"
          >
            <header className="report-modal-header">
              <div>
                <span className="eyebrow">ONE-PAGE ENGINEERING REVIEW</span>
                <h2 id="report-modal-title">{REPORT_TITLE}</h2>
                <div className="report-modal-badges">
                  <span>
                    {experimentMode === "single" ? "单工况" : "A-B 对比"}
                  </span>
                  <span>
                    {modelLabel === "engineering"
                      ? "一阶物理缩放推演"
                      : "教学基准直通 · 零漂移"}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="report-modal-close"
                aria-label="关闭报告预览"
                onClick={() => setReportModalOpen(false)}
              >
                ×
              </button>
            </header>
            <div className="report-modal-body">
              {reportVerdict && (
                <div className={`report-verdict-banner ${reportVerdict.level}`}>
                  <strong>{reportVerdict.title}</strong>
                  <p>{reportVerdict.detail}</p>
                </div>
              )}
              {reportSummary.length > 0 ? (
                <div className="report-summary-grid">
                  {reportSummary.map((line) => {
                    const { label, value } = parseReportSummaryLine(line);
                    return (
                      <div className="report-summary-item" key={line}>
                        <span>{label}</span>
                        <strong>{value}</strong>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="report-empty-state">
                  当前没有可预览的有效热结果。
                </p>
              )}
              <div className="report-signoff">
                <h3>工程签字边界</h3>
                <p>
                  本报告来自教学用集总热网络与一阶工程缩放，仅用于方案初算、趋势比较和试验规划；未完成下列专项验证并完成工程复核签字前，不得作为量产设计、安全认证或最终温度合规结论。
                </p>
                <h3>CAE 专项复核交接清单</h3>
                <ul>
                  <li>周向死水区流固共轭 CFD</li>
                  <li>铝合金-定子过盈热应力 FEA</li>
                  <li>高温峰值电枢局部退磁瞬态电磁场</li>
                </ul>
              </div>
            </div>
            <footer className="report-modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={!reportMarkdown}
                onClick={copyReport}
              >
                复制 Markdown 全文
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={!reportMarkdown}
                onClick={downloadReport}
              >
                下载 .md 报告文件
              </button>
            </footer>
          </section>
        </div>
      )}

      <footer className="app-footer">
        <span>
          <i />
          静态本地运行 · 无需登录
        </span>
        <span>
          {engine === "worker"
            ? "Web Worker 异步求解 · 过期响应已隔离"
            : "同步回退求解 · Worker 不可用"}
        </span>
        <span>工程初筛不替代 CFD / FEA 与台架终审</span>
        <span>不用于实机安全判断</span>
      </footer>
    </div>
  );
}
