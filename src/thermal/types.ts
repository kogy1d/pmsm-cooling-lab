export type NodeId = "winding" | "statorTeeth" | "statorYoke" | "rotorIron" | "magnet" | "housing" | "jacketWall";
export interface NodeDefinition { readonly id: NodeId; readonly label: string; readonly heatSourceW: number; readonly heatCapacityJPerK: number; }
export interface ThermalLink { readonly id: ThermalResistanceId; readonly nodeA: NodeId; readonly nodeB: NodeId; readonly resistanceKPerW: number; }
export type ThermalResistanceId =
  | "winding-statorTeeth"
  | "statorTeeth-statorYoke"
  | "statorYoke-jacketWall"
  | "statorTeeth-rotorIron"
  | "rotorIron-magnet"
  | "statorYoke-housing"
  | "housing-jacketWall"
  | "housing-ambient";
export type ThermalConductanceId = ThermalResistanceId | "jacketWall-water";
export type ThermalConductances = Readonly<Record<ThermalConductanceId, number>>;
export type NodeTemperatures = Readonly<Record<NodeId, number>>;
export type NodeHeatSources = Readonly<Record<NodeId, number>>;
export interface ThermalConfig {
  readonly networkVersion: string; readonly geometryVersion: string; readonly fluidId: "water"; readonly fluidVersion: string; readonly waterPathVersion: string;
  readonly operatingPointVersion: string; readonly densityKgPerM3: number; readonly specificHeatJPerKgK: number; readonly uaReferenceWPerK: number;
  readonly referenceFlowLMin: number; readonly uaFlowExponent: number;
}
export interface ThermalBoundaryConditions { readonly inletC: number; readonly ambientC: number; readonly defaultFlowLMin: number; }
export interface ThermalRequest {
  readonly requestId: string; readonly caseId: string; readonly inputKey: string; readonly sharedConfig: ThermalConfig; readonly boundary?: ThermalBoundaryConditions;
  readonly flowLMin: number; readonly mode: "steady";
}
export interface WaterSegment { readonly id: string; readonly fractionUA: number; readonly temperatureC: number; }
export interface SteadyResult {
  readonly nodeTemperatures: NodeTemperatures; readonly heatSources: NodeHeatSources; readonly conductances: ThermalConductances; readonly inletC: number;
  readonly outletC: number; readonly deltaTK: number; readonly waterHeatW: number; readonly airHeatW: number; readonly waterSegments: readonly WaterSegment[];
  readonly residualW: number; readonly totalLossW: number;
}
export interface ThermalDiagnostics {
  readonly converged: boolean; readonly residualW: number; readonly totalLossW: number; readonly waterHeatW: number; readonly airHeatW: number; readonly storageW: number;
  readonly energyResidualW: number;
}
export interface ThermalResponse {
  readonly requestId: string; readonly caseId: string; readonly inputKey: string; readonly steady: SteadyResult; readonly diagnostics: ThermalDiagnostics;
}
export interface SolveSteadyDirectOptions { readonly flowLMin?: number; readonly inletC?: number; readonly ambientC?: number; }
export interface SolveTransientDirectOptions {
  readonly flowLMin?: number; readonly inletC?: number; readonly ambientC?: number; readonly dtSeconds?: number; readonly initialSolidC?: number;
}
export interface ThermalFrame {
  readonly timeSeconds: number; readonly nodeTemperatures: NodeTemperatures; readonly heatSources: NodeHeatSources; readonly inletC: number; readonly outletC: number;
  readonly deltaTK: number; readonly waterHeatW: number; readonly airHeatW: number; readonly storageW: number; readonly nodeStorageW?: NodeHeatSources;
  readonly residualW: number; readonly waterSegments: readonly WaterSegment[];
}
export interface TransientEnergy {
  readonly inputJ: number; readonly waterJ: number; readonly airJ: number; readonly storageJ: number; readonly residualJ: number; readonly relativeResidual: number;
}
export interface TransientResult {
  readonly dtSeconds: number; readonly durationSeconds: number; readonly frameCount: number; readonly frames: readonly ThermalFrame[]; readonly energy: TransientEnergy;
}
export type ThermalSnapshot = SteadyResult | ThermalFrame | EngineeringSteadyResult | EngineeringFrame;
export interface AxialThermalProfile {
  readonly driveEndHotspotC: number; readonly nonDriveEndHotspotC: number; readonly axialSkewK: number; readonly bearingFrictionW: number; readonly hottestEnd: "DE" | "NDE";
}
export interface TransientPeakSummary {
  readonly peakHotspotC: number; readonly peakHotspotTimeS: number; readonly peakMagnetC: number; readonly peakMagnetTimeS: number; readonly peakTotalLossW: number;
  readonly minInsulationMarginC: number; readonly minMagnetMarginC: number; readonly s2Pass: boolean;
}
export interface EngineeringFrame extends ThermalFrame {
  readonly windingLossW: number; readonly endWindingHotspotC: number; readonly endWindingRiseK: number; readonly effectiveUaWK: number; readonly jacketHeatW?: number;
  readonly sprayHeatW?: number; readonly shaftHeatW?: number; readonly sprayConductanceWK?: number; readonly shaftConductanceWK?: number; readonly instantSpeedRpm?: number;
  readonly instantTorqueNm?: number; readonly loadMultiplier?: number; readonly axialProfile?: AxialThermalProfile; readonly modelLabel: "baseline" | "engineering";
}
export interface EngineeringSteadyResult extends SteadyResult {
  readonly windingLossW: number; readonly endWindingHotspotC: number; readonly endWindingRiseK: number; readonly insulationMarginC: number; readonly magnetMarginC: number;
  readonly magnetHcjMarginRatio: number; readonly hydraulics: import("./hydraulics").HydraulicResult; readonly effectiveUaWK: number; readonly jacketHeatW?: number;
  readonly sprayHeatW?: number; readonly shaftHeatW?: number; readonly sprayConductanceWK?: number; readonly shaftConductanceWK?: number;
  readonly axialProfile?: AxialThermalProfile; readonly modelLabel: "baseline" | "engineering";
}
export interface EngineeringTransientResult {
  readonly dtSeconds: number; readonly durationSeconds: number; readonly frameCount: number; readonly frames: readonly EngineeringFrame[]; readonly energy: TransientEnergy;
  readonly hydraulics: import("./hydraulics").HydraulicResult; readonly effectiveUaWK: number; readonly missionProfileId: import("./mission").MissionProfileId;
  readonly insulationAging: import("./mission").InsulationAgingResult; readonly peakSummary?: TransientPeakSummary; readonly modelLabel: "baseline" | "engineering";
}
export interface EngineeringExperimentResult { readonly steady: EngineeringSteadyResult; readonly transient: EngineeringTransientResult; }
