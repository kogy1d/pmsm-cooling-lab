import type { ThermalWorkerResponse } from './protocol';

export class LatestRequestTracker {
  private readonly latest = new Map<string, number>();

  begin(caseId: string, requestId: number): void {
    this.latest.set(caseId, requestId);
  }

  invalidate(caseId: string): void {
    this.latest.delete(caseId);
  }

  activeCaseIds(): string[] {
    return [...this.latest.keys()];
  }

  accepts(
    caseId: string,
    requestId: number,
    inputKey: string,
    expectedInputKeys: ReadonlyMap<string, string>,
  ): boolean {
    return this.latest.get(caseId) === requestId && expectedInputKeys.get(caseId) === inputKey;
  }
}

export function isCurrentWorkerResponse(
  response: ThermalWorkerResponse,
  tracker: LatestRequestTracker,
  expectedInputKeys: ReadonlyMap<string, string>,
): boolean {
  return tracker.accepts(response.caseId, response.requestId, response.inputKey, expectedInputKeys);
}
