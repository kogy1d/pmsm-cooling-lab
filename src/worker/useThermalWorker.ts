import { useEffect, useRef, useState } from 'react';
import { solveEngineeringExperiment } from '../thermal/engineeringModel';
import { isCurrentWorkerResponse, LatestRequestTracker } from './requestState';
import type {
  ThermalCaseRequest,
  ThermalCaseResult,
  ThermalWorkerRequest,
  ThermalWorkerResponse,
} from './protocol';

interface UseThermalWorkerResult {
  results: Readonly<Record<string, ThermalCaseResult>>;
  pending: Readonly<Record<string, boolean>>;
  errors: Readonly<Record<string, string>>;
  engine: 'worker' | 'fallback';
}

export function useThermalWorker(requests: readonly ThermalCaseRequest[]): UseThermalWorkerResult {
  const [results, setResults] = useState<Record<string, ThermalCaseResult>>({});
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [engine, setEngine] = useState<'worker' | 'fallback'>('worker');
  const workerRef = useRef<Worker | null>(null);
  const trackerRef = useRef(new LatestRequestTracker());
  const expectedKeysRef = useRef(new Map<string, string>());
  const timersRef = useRef(new Map<string, number>());
  const requestCounterRef = useRef(0);
  const disposedRef = useRef(false);

  useEffect(() => {
    disposedRef.current = false;
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('./thermal.worker.ts', import.meta.url), { type: 'module' });
      workerRef.current = worker;
      setEngine('worker');
    } catch {
      workerRef.current = null;
      setEngine('fallback');
    }

    if (worker) {
      worker.onmessage = (event: MessageEvent<ThermalWorkerResponse>) => {
        if (disposedRef.current) return;
        const response = event.data;
        if (!isCurrentWorkerResponse(response, trackerRef.current, expectedKeysRef.current)) return;
        setPending((current) => ({ ...current, [response.caseId]: false }));
        if (response.kind === 'error') {
          setErrors((current) => ({ ...current, [response.caseId]: response.message }));
          return;
        }
        setErrors((current) => {
          const next = { ...current };
          delete next[response.caseId];
          return next;
        });
        setResults((current) => ({
          ...current,
          [response.caseId]: {
            requestId: response.requestId,
            caseId: response.caseId,
            inputKey: response.inputKey,
            flowLMin: response.flowLMin,
            steady: response.steady,
            transient: response.transient,
          },
        }));
      };
      worker.onerror = () => {
        if (disposedRef.current) return;
        setErrors((current) => ({ ...current, worker: 'Web Worker 运行失败，请恢复默认后重试。' }));
        setPending({});
      };
    }

    return () => {
      disposedRef.current = true;
      worker?.terminate();
      workerRef.current = null;
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const activeIds = new Set(requests.map((request) => request.caseId));
    for (const caseId of trackerRef.current.activeCaseIds()) {
      if (!activeIds.has(caseId)) trackerRef.current.invalidate(caseId);
    }

    for (const request of requests) {
      const requestId = ++requestCounterRef.current;
      trackerRef.current.begin(request.caseId, requestId);
      expectedKeysRef.current.set(request.caseId, request.inputKey);
      setPending((current) => ({ ...current, [request.caseId]: true }));
      setErrors((current) => {
        const next = { ...current };
        delete next[request.caseId];
        return next;
      });

      const timer = window.setTimeout(() => {
        timersRef.current.delete(request.caseId);
        if (disposedRef.current) return;
        if (!trackerRef.current.accepts(request.caseId, requestId, request.inputKey, expectedKeysRef.current)) return;
        const workerRequest: ThermalWorkerRequest = { ...request, requestId, mode: 'engineering' };
        if (workerRef.current) {
          workerRef.current.postMessage(workerRequest);
          return;
        }

        try {
          const options = {
            flowLMin: request.flowLMin,
            inletC: request.inletC,
            ambientC: request.ambientC,
            geometry: request.geometry,
            electrical: request.electrical,
            config: request.engineering,
          };
          const solved = solveEngineeringExperiment(options);
          const response: ThermalWorkerResponse = {
            kind: 'success',
            requestId,
            caseId: request.caseId,
            inputKey: request.inputKey,
            flowLMin: solved.steady.hydraulics.flowLMin,
            ...solved,
          };
          if (!isCurrentWorkerResponse(response, trackerRef.current, expectedKeysRef.current)) return;
          setResults((current) => ({
            ...current,
            [response.caseId]: {
              requestId: response.requestId,
              caseId: response.caseId,
              inputKey: response.inputKey,
              flowLMin: response.flowLMin,
              steady: response.steady,
              transient: response.transient,
            },
          }));
          setPending((current) => ({ ...current, [response.caseId]: false }));
        } catch (error) {
          setErrors((current) => ({
            ...current,
            [request.caseId]: error instanceof Error ? error.message : '同步回退计算失败。',
          }));
          setPending((current) => ({ ...current, [request.caseId]: false }));
        }
      }, 35);
      timersRef.current.set(request.caseId, timer);
    }

    return () => {
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current.clear();
    };
  }, [requests]);

  return { results, pending, errors, engine };
}
