import { describe, expect, it } from 'vitest';
import type { SteadyResult, TransientResult } from '../../src/thermal/solver';
import { isCurrentWorkerResponse, LatestRequestTracker } from '../../src/worker/requestState';
import type { ThermalWorkerResponse } from '../../src/worker/protocol';

function success(requestId: number, caseId: string, inputKey: string): ThermalWorkerResponse {
  return {
    kind: 'success',
    requestId,
    caseId,
    inputKey,
    flowLMin: 5.5,
    // The tracker only reads identity fields; these are never evaluated.
    steady: {} as SteadyResult,
    transient: {} as TransientResult,
  } as ThermalWorkerResponse;
}

describe('worker response race protection', () => {
  it('accepts only the latest request for a case', () => {
    const tracker = new LatestRequestTracker();
    const keys = new Map([['B', 'flow-5.5']]);
    tracker.begin('B', 11);
    tracker.begin('B', 12);

    expect(isCurrentWorkerResponse(success(11, 'B', 'flow-5.5'), tracker, keys)).toBe(false);
    expect(isCurrentWorkerResponse(success(12, 'B', 'flow-5.5'), tracker, keys)).toBe(true);
  });

  it('rejects a response whose input key no longer matches the visible request', () => {
    const tracker = new LatestRequestTracker();
    tracker.begin('B', 20);
    const keys = new Map([['B', 'flow-8']]);

    expect(isCurrentWorkerResponse(success(20, 'B', 'flow-5.5'), tracker, keys)).toBe(false);
    expect(isCurrentWorkerResponse(success(20, 'B', 'flow-8'), tracker, keys)).toBe(true);
  });

  it('keeps A and B request versions independent', () => {
    const tracker = new LatestRequestTracker();
    tracker.begin('A', 1);
    tracker.begin('B', 2);
    const keys = new Map([['A', 'flow-2'], ['B', 'flow-8']]);

    expect(isCurrentWorkerResponse(success(1, 'A', 'flow-2'), tracker, keys)).toBe(true);
    expect(isCurrentWorkerResponse(success(2, 'B', 'flow-8'), tracker, keys)).toBe(true);
    tracker.begin('B', 3);
    keys.set('B', 'flow-5.5');
    expect(isCurrentWorkerResponse(success(1, 'A', 'flow-2'), tracker, keys)).toBe(true);
    expect(isCurrentWorkerResponse(success(2, 'B', 'flow-8'), tracker, keys)).toBe(false);
  });

  it('invalidates removed cases and error responses use the same identity gate', () => {
    const tracker = new LatestRequestTracker();
    tracker.begin('single', 4);
    tracker.invalidate('single');
    const keys = new Map([['single', 'flow-4']]);
    expect(isCurrentWorkerResponse(success(4, 'single', 'flow-4'), tracker, keys)).toBe(false);
    expect(isCurrentWorkerResponse({ kind: 'error', requestId: 4, caseId: 'single', inputKey: 'flow-4', message: 'failed' }, tracker, keys)).toBe(false);
  });
});
