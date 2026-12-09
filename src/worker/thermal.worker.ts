/// <reference lib="webworker" />
import { dehydrateEngineeringTransient, solveEngineeringExperiment } from "../thermal/engineeringModel";
import type { ThermalWorkerRequest, ThermalWorkerResponse } from "./protocol";
const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<ThermalWorkerRequest>) => {
  const request = event.data;
  const identity = {
    requestId: request.requestId,
    caseId: request.caseId,
    inputKey: request.inputKey
  };
  try {
    if (request.mode !== "engineering") throw new Error("Unsupported worker mode.");
    if (![request.flowLMin, request.inletC, request.ambientC].every(Number.isFinite)) { throw new TypeError("Worker inputs must be finite numbers."); }
    const solved = solveEngineeringExperiment({
      flowLMin: request.flowLMin,
      inletC: request.inletC,
      ambientC: request.ambientC,
      geometry: request.geometry,
      electrical: request.electrical,
      config: request.engineering
    });
    const response: ThermalWorkerResponse = {
      kind: "success",
      ...identity,
      flowLMin: solved.steady.hydraulics.flowLMin,
      steady: solved.steady,
      transient: dehydrateEngineeringTransient(solved.transient)
    }; scope.postMessage(response);
  } catch (error) {
    const response: ThermalWorkerResponse = { kind: "error",...identity, message: error instanceof Error ? error.message : "Engineering thermal worker failed." };
    scope.postMessage(response);
  }
};
export {};
