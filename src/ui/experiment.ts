import type { ThermalSnapshot } from '../thermal/solver';

export type { ThermalSnapshot } from '../thermal/solver';
export type ExperimentMode = 'single' | 'ab';
export type ResultMode = 'steady' | 'transient';
export type CaseId = 'single' | 'A' | 'B';

export function snapshotTotalLoss(snapshot: ThermalSnapshot): number {
  return 'totalLossW' in snapshot
    ? snapshot.totalLossW
    : Object.values(snapshot.heatSources).reduce((sum, value) => sum + value, 0);
}

export function formatSimulationTime(frameIndex: number, dtSeconds = 0.5): string {
  const seconds = frameIndex * dtSeconds;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${remainder.toFixed(1).padStart(4, '0')}`;
}
