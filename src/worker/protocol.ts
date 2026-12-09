import type { EngineeringConfig, EngineeringExperimentResult } from '../thermal/engineeringModel';
import type { ElectricalConfig, MotorGeometry } from '../viewer/geometry';

export interface ThermalCaseRequest {
  readonly caseId: string;
  readonly flowLMin: number;
  readonly inletC: number;
  readonly ambientC: number;
  readonly inputKey: string;
  readonly geometry: MotorGeometry;
  readonly electrical: ElectricalConfig;
  readonly engineering: EngineeringConfig;
}

export interface ThermalCaseResult extends EngineeringExperimentResult {
  readonly requestId: number;
  readonly caseId: string;
  readonly inputKey: string;
  readonly flowLMin: number;
}

export interface ThermalWorkerRequest extends ThermalCaseRequest {
  readonly requestId: number;
  readonly mode: 'engineering';
}

export type ThermalWorkerResponse =
  | ({ readonly kind: 'success' } & ThermalCaseResult)
  | {
      readonly kind: 'error';
      readonly requestId: number;
      readonly caseId: string;
      readonly inputKey: string;
      readonly message: string;
    };
