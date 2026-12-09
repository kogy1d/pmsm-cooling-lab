import { solveSteadyDirect, solveTransientDirect } from '../src/thermal/solver';
import { solveEngineeringExperiment } from '../src/thermal/engineeringModel';

const expected = [
  { flowLMin: 2, windingC: 116.29, outletC: 41.78, waterHeatW: 939.29 },
  { flowLMin: 4, windingC: 111.87, outletC: 38.43, waterHeatW: 949.10 },
  { flowLMin: 8, windingC: 109.26, outletC: 36.72, waterHeatW: 954.89 },
  { flowLMin: 12, windingC: 108.24, outletC: 36.15, waterHeatW: 957.14 },
] as const;

let failed = false;
console.log('flow(L/min)  winding(°C)  outlet(°C)  water(W)  air(W)  residual(W)');
for (const anchor of expected) {
  const result = solveSteadyDirect({ flowLMin: anchor.flowLMin, inletC: 35, ambientC: 25 });
  console.log(
    `${anchor.flowLMin.toFixed(1).padStart(11)}  ${result.nodeTemperatures.winding.toFixed(6).padStart(12)}  ${result.outletC.toFixed(6).padStart(10)}  ${result.waterHeatW.toFixed(6).padStart(9)}  ${result.airHeatW.toFixed(6).padStart(7)}  ${result.residualW.toExponential(3)}`,
  );
  if (
    Math.abs(result.nodeTemperatures.winding - anchor.windingC) > 0.1
    || Math.abs(result.outletC - anchor.outletC) > 0.1
    || Math.abs(result.waterHeatW - anchor.waterHeatW) > 2
    || Math.abs(result.totalLossW - result.waterHeatW - result.airHeatW) > 1e-8
  ) {
    failed = true;
  }
}

const nominal = solveSteadyDirect({ flowLMin: 4, inletC: 35, ambientC: 25 });
console.log('\n4 L/min node temperatures (°C):');
for (const [node, temperature] of Object.entries(nominal.nodeTemperatures)) {
  console.log(`${node.padEnd(12)} ${temperature.toFixed(6)}`);
}
console.log(`conservation residual: ${(nominal.totalLossW - nominal.waterHeatW - nominal.airHeatW).toExponential(3)} W`);
const transient = solveTransientDirect({ flowLMin: 4, inletC: 35, ambientC: 25 });
const finalFrame = transient.frames.at(-1);
console.log('\n4 L/min transient energy (kJ):');
console.log(JSON.stringify({
  input: transient.energy.inputJ / 1000,
  water: transient.energy.waterJ / 1000,
  air: transient.energy.airJ / 1000,
  storage: transient.energy.storageJ / 1000,
  relativeResidual: transient.energy.relativeResidual,
  finalWindingC: finalFrame?.nodeTemperatures.winding,
  finalOutletC: finalFrame?.outletC,
  finalWaterW: finalFrame?.waterHeatW,
}));
if (
  Math.abs(transient.energy.waterJ - 1_140_880) / 1_140_880 > 0.01
  || Math.abs(transient.energy.airJ - 71_900) / 71_900 > 0.01
  || Math.abs(transient.energy.storageJ - 347_220) / 347_220 > 0.01
  || transient.energy.relativeResidual > 0.01
  || Math.abs((finalFrame?.nodeTemperatures.winding ?? 0) - 110.67) > 0.1
  || Math.abs((finalFrame?.outletC ?? 0) - 38.32) > 0.1
  || Math.abs((finalFrame?.waterHeatW ?? 0) - 918.83) > 2
) {
  failed = true;
}
const engineering = solveEngineeringExperiment({ flowLMin: 4, inletC: 35, ambientC: 25 });
const zeroDrift = engineering.steady.modelLabel === 'baseline'
  && engineering.steady.nodeTemperatures.winding === nominal.nodeTemperatures.winding
  && engineering.steady.outletC === nominal.outletC
  && engineering.steady.waterHeatW === nominal.waterHeatW
  && engineering.transient.energy.inputJ === transient.energy.inputJ
  && engineering.transient.energy.waterJ === transient.energy.waterJ
  && engineering.transient.energy.airJ === transient.energy.airJ
  && engineering.transient.energy.storageJ === transient.energy.storageJ;
console.log(`engineering default bridge zero-drift: ${zeroDrift ? 'PASS' : 'FAIL'}`);
if (!zeroDrift) failed = true;
if (failed) {
  console.error('Baseline check failed.');
  process.exitCode = 1;
} else {
  console.log('Baseline check passed.');
}
