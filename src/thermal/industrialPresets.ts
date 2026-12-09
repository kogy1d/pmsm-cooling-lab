import {
  COOLING_ARCHITECTURE_LABELS,
  DEFAULT_ENGINEERING_CONFIG,
  resolveCoolingArchitecture,
  resolveRotorTopology,
  ROTOR_TOPOLOGY_LABELS,
  type EngineeringConfig,
  type EngineeringSteadyResult,
} from "./engineeringModel";
import { COOLANT_LABELS } from "./coolantProps";
import { INSULATIONS, MAGNETS, WIRE_DEFINITIONS } from "./materials";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
  PART_LABELS,
  SOLID_PART_IDS,
  type BoundaryConditions,
  type ElectricalConfig,
  type MotorGeometry,
} from "../viewer/geometry";

export type IndustrialPresetId =
  | "teaching_15kw"
  | "ev_800v_150kw"
  | "fsae_45kw_highrpm"
  | "evtol_95kw_hybrid";

export interface IndustrialMotorPreset {
  readonly id: IndustrialPresetId;
  readonly badge: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly summaryZh: string;
  readonly summaryEn: string;
  readonly geometry: MotorGeometry;
  readonly electrical: ElectricalConfig;
  readonly boundaries: BoundaryConditions;
  readonly engineering: EngineeringConfig;
  readonly flowLMin: number;
  readonly colorMaxC: 125 | 180;
}

export const INDUSTRIAL_PRESET_ORDER: readonly IndustrialPresetId[] = [
  "teaching_15kw",
  "ev_800v_150kw",
  "fsae_45kw_highrpm",
  "evtol_95kw_hybrid",
];

export const INDUSTRIAL_PRESETS: Readonly<
  Record<IndustrialPresetId, IndustrialMotorPreset>
> = Object.freeze({
  teaching_15kw: {
    id: "teaching_15kw",
    badge: "15 kW · SPM",
    labelZh: "15 kW 基准样机（SPM · 水套）",
    labelEn: "15 kW Baseline (SPM · Jacket)",
    summaryZh: "48槽8极表贴永磁 · 圆漆包线 · 单路螺旋水套",
    summaryEn: "48S/8P SPM · Round Wire · Helical Water Jacket",
    geometry: { ...DEFAULT_GEOMETRY },
    electrical: { ...DEFAULT_ELECTRICAL },
    boundaries: { ...DEFAULT_BOUNDARIES },
    engineering: {
      ...DEFAULT_ENGINEERING_CONFIG,
      materials: { ...DEFAULT_ENGINEERING_CONFIG.materials },
      waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway },
      manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW },
    },
    flowLMin: 4.0,
    colorMaxC: 125,
  },
  ev_800v_150kw: {
    id: "ev_800v_150kw",
    badge: "150 kW · 800V",
    labelZh: "150 kW 乘用车 800V 主驱（IPM · 喷油直冷）",
    labelEn: "150 kW 800V EV Traction (IPM · Oil Spray)",
    summaryZh: "V型内置永磁 · 发卡扁线 · ATF 端部喷油直冷",
    summaryEn: "Buried V-Magnet · Hairpin · ATF Direct End-Winding Spray",
    geometry: {
      statorOuterDiameterMm: 216,
      statorInnerDiameterMm: 142,
      slotDepthMm: 19,
      coreLengthMm: 155,
      poles: 8,
      slots: 48,
      airGapMm: 0.75,
      jacketThicknessMm: 12,
      shaftDiameterMm: 48,
      housingThicknessMm: 6,
    },
    electrical: {
      ratedPowerKw: 150,
      speedRpm: 4800,
      acVoltageV: 325,
      dcBusVoltageV: 800,
      phaseCurrentA: 155,
      phaseResistanceOhm: 0.0105,
    },
    boundaries: { inletC: 50, ambientC: 38 },
    engineering: {
      ...DEFAULT_ENGINEERING_CONFIG,
      materials: {
        ...DEFAULT_ENGINEERING_CONFIG.materials,
        wireType: "hairpin_flat",
        insulationId: "pi_drip",
        steelId: "20jneh1200",
        magnetId: "n38eh",
        slotFillFactor: 0.68,
        interferenceGapMm: 0.025,
      },
      waterway: {
        topology: "helix",
        turns: 4,
        widthRatio: 0.8,
        parallelPaths: 2,
      },
      coolantId: "atf_oil",
      pumpId: "pump_150w",
      lossModel: "s1_map",
      resistanceTemperatureFeedback: true,
      constantTorqueDemagnetizationCompensation: true,
      rotorTopology: "ipm_v",
      coolingArchitecture: "oil_spray",
    },
    flowLMin: 12.0,
    colorMaxC: 180,
  },
  fsae_45kw_highrpm: {
    id: "fsae_45kw_highrpm",
    badge: "45 kW · FSAE",
    labelZh: "45 kW 方程式赛车高转电机（IPM · 折返水套）",
    labelEn: "45 kW FSAE Racing Motor (IPM · Serpentine)",
    summaryZh: "7500 rpm 多股圆线防涡流 · 环氧灌封 · 轴向双路水套",
    summaryEn: "7500 rpm Multi-Strand · Epoxy Potted · Dual Serpentine",
    geometry: {
      statorOuterDiameterMm: 162,
      statorInnerDiameterMm: 102,
      slotDepthMm: 15,
      coreLengthMm: 112,
      poles: 8,
      slots: 48,
      airGapMm: 0.7,
      jacketThicknessMm: 9,
      shaftDiameterMm: 32,
      housingThicknessMm: 4.5,
    },
    electrical: {
      ratedPowerKw: 45,
      speedRpm: 7500,
      acVoltageV: 250,
      dcBusVoltageV: 540,
      phaseCurrentA: 96,
      phaseResistanceOhm: 0.021,
    },
    boundaries: { inletC: 35, ambientC: 30 },
    engineering: {
      ...DEFAULT_ENGINEERING_CONFIG,
      materials: {
        ...DEFAULT_ENGINEERING_CONFIG.materials,
        wireType: "round_wire",
        insulationId: "epoxy_potted",
        steelId: "20jneh1200",
        magnetId: "n38eh",
        slotFillFactor: 0.56,
        interferenceGapMm: 0.02,
      },
      waterway: {
        topology: "axial_serpentine",
        turns: 6,
        widthRatio: 0.68,
        parallelPaths: 2,
      },
      coolantId: "water",
      pumpId: "pump_80w",
      lossModel: "s1_map",
      resistanceTemperatureFeedback: true,
      constantTorqueDemagnetizationCompensation: true,
      rotorTopology: "ipm_v",
      coolingArchitecture: "water_jacket",
    },
    flowLMin: 9.0,
    colorMaxC: 180,
  },
  evtol_95kw_hybrid: {
    id: "evtol_95kw_hybrid",
    badge: "95 kW · eVTOL",
    labelZh: "95 kW eVTOL 航空推进电机（油水复合直冷）",
    labelEn: "95 kW eVTOL Propulsion (Hybrid Jacket+Spray)",
    summaryZh: "10极30槽高推重比 · N38EH 耐高温磁钢 · 水套+端部喷淋双通道",
    summaryEn: "10P/30S High Specific Torque · N38EH · Dual Jacket+Spray",
    geometry: {
      statorOuterDiameterMm: 224,
      statorInnerDiameterMm: 152,
      slotDepthMm: 18,
      coreLengthMm: 120,
      poles: 10,
      slots: 30,
      airGapMm: 0.85,
      jacketThicknessMm: 10,
      shaftDiameterMm: 52,
      housingThicknessMm: 4,
    },
    electrical: {
      ratedPowerKw: 95,
      speedRpm: 3800,
      acVoltageV: 310,
      dcBusVoltageV: 720,
      phaseCurrentA: 132,
      phaseResistanceOhm: 0.016,
    },
    boundaries: { inletC: 42, ambientC: 32 },
    engineering: {
      ...DEFAULT_ENGINEERING_CONFIG,
      materials: {
        ...DEFAULT_ENGINEERING_CONFIG.materials,
        wireType: "hairpin_flat",
        insulationId: "silicone_potted",
        steelId: "20jneh1200",
        magnetId: "n38eh",
        slotFillFactor: 0.66,
        interferenceGapMm: 0.02,
      },
      waterway: {
        topology: "axial_serpentine",
        turns: 6,
        widthRatio: 0.7,
        parallelPaths: 2,
      },
      coolantId: "dowtherm_sr1_50",
      pumpId: "pump_150w",
      lossModel: "s1_map",
      missionProfileId: "evtol_mission",
      resistanceTemperatureFeedback: true,
      constantTorqueDemagnetizationCompensation: true,
      rotorTopology: "ipm_v",
      coolingArchitecture: "hybrid_jacket_spray",
    },
    flowLMin: 12.0,
    colorMaxC: 180,
  },
});

export interface ThermalCsvDatasheetInput {
  geometry: MotorGeometry;
  electrical: ElectricalConfig;
  boundaries: BoundaryConditions;
  engineering: EngineeringConfig;
  steady: EngineeringSteadyResult;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Export UTF-8 BOM CSV datasheet ready for Excel / MATLAB / Python post-processing. */
export function generateThermalCsvDatasheet(
  input: ThermalCsvDatasheetInput,
): string {
  const { geometry, electrical, boundaries, engineering, steady } = input;
  const rotor = resolveRotorTopology(engineering);
  const arch = resolveCoolingArchitecture(engineering);
  const rows: Array<[string, string, string | number, string]> = [
    ["Section", "Parameter", "Value", "Unit"],
    ["Architecture", "Rotor Topology", ROTOR_TOPOLOGY_LABELS[rotor], "-"],
    ["Architecture", "Cooling Architecture", COOLING_ARCHITECTURE_LABELS[arch], "-"],
    ["Architecture", "Winding Wire Type", WIRE_DEFINITIONS[engineering.materials.wireType].label, "-"],
    ["Architecture", "Slot Insulation Process", INSULATIONS[engineering.materials.insulationId].label, "-"],
    ["Architecture", "Permanent Magnet Grade", MAGNETS[engineering.materials.magnetId].label, "-"],
    ["Architecture", "Coolant Medium", COOLANT_LABELS[engineering.coolantId], "-"],
    ["Geometry", "Stator Outer Diameter", geometry.statorOuterDiameterMm, "mm"],
    ["Geometry", "Stator Inner Diameter", geometry.statorInnerDiameterMm, "mm"],
    ["Geometry", "Core Stack Length", geometry.coreLengthMm, "mm"],
    ["Geometry", "Poles / Slots", `${geometry.poles}P / ${geometry.slots}S`, "-"],
    ["Electrical", "Rated Shaft Power", electrical.ratedPowerKw, "kW"],
    ["Electrical", "Speed", electrical.speedRpm, "r/min"],
    ["Electrical", "DC Bus Voltage", electrical.dcBusVoltageV, "V"],
    ["Electrical", "Phase RMS Current", electrical.phaseCurrentA, "A"],
    ["Operating", "Coolant Flow Rate", Number(steady.hydraulics.flowLMin.toFixed(3)), "L/min"],
    ["Operating", "Coolant Inlet Temperature", Number(boundaries.inletC.toFixed(2)), "degC"],
    ["Operating", "Coolant Outlet Temperature", Number(steady.outletC.toFixed(3)), "degC"],
    ["Operating", "Ambient Temperature", Number(boundaries.ambientC.toFixed(2)), "degC"],
    ["Hydraulics", "Pressure Drop", Number(steady.hydraulics.pressureDropKPa.toFixed(3)), "kPa"],
    ["Hydraulics", "Reynolds Number", Number(steady.hydraulics.reynolds.toFixed(1)), "-"],
    ["Hydraulics", "Effective UA", Number(steady.effectiveUaWK.toFixed(2)), "W/K"],
    ["ThermalKPI", "End-Winding Hotspot", Number(steady.endWindingHotspotC.toFixed(2)), "degC"],
    ...(steady.axialProfile
      ? ([
          ["ThermalKPI", "Drive-End (DE) Hotspot", Number(steady.axialProfile.driveEndHotspotC.toFixed(2)), "degC"],
          ["ThermalKPI", "Non-Drive-End (NDE) Hotspot", Number(steady.axialProfile.nonDriveEndHotspotC.toFixed(2)), "degC"],
          ["ThermalKPI", "Axial DE-NDE Skew", Number(steady.axialProfile.axialSkewK.toFixed(2)), "K"],
          ["ThermalKPI", "High-Speed Bearing Friction", Number(steady.axialProfile.bearingFrictionW.toFixed(2)), "W"],
        ] as Array<[string, string, string | number, string]>)
      : []),
    ["ThermalKPI", "Insulation Safety Margin", Number(steady.insulationMarginC.toFixed(2)), "K"],
    ["ThermalKPI", "Magnet Safety Margin", Number(steady.magnetMarginC.toFixed(2)), "K"],
    ["HeatBalance", "Total Electromagnetic Loss", Number(steady.totalLossW.toFixed(2)), "W"],
    ["HeatBalance", "Coolant Total Extracted Heat", Number(steady.waterHeatW.toFixed(2)), "W"],
    ["HeatBalance", "Outer Jacket Heat Extraction", Number((steady.jacketHeatW ?? steady.waterHeatW).toFixed(2)), "W"],
    ["HeatBalance", "Direct End-Spray Heat Extraction", Number((steady.sprayHeatW ?? 0).toFixed(2)), "W"],
    ["HeatBalance", "Hollow-Shaft Rotor Cooling Extraction", Number((steady.shaftHeatW ?? 0).toFixed(2)), "W"],
    ["HeatBalance", "Ambient Air Natural Convection", Number(steady.airHeatW.toFixed(2)), "W"],
    ["HeatBalance", "Nodal Conservation Max Residual", steady.residualW.toExponential(3), "W"],
  ];

  for (const part of SOLID_PART_IDS) {
    rows.push([
      "NodeTemperature",
      `${PART_LABELS[part]} (${part})`,
      Number(steady.nodeTemperatures[part].toFixed(3)),
      "degC",
    ]);
    rows.push([
      "NodeHeatSource",
      `${PART_LABELS[part]} (${part})`,
      Number(steady.heatSources[part].toFixed(3)),
      "W",
    ]);
  }

  return "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
