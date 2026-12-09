import {
  DEFAULT_ENGINEERING_CONFIG,
  solveEngineeringSteady,
} from "./engineeringModel";
import {
  blasiusFrictionFactor,
  darcyPressureDropPa,
  gnielinskiNusselt,
} from "./hydraulics";
import { solveSteadyDirect, solveTransientDirect } from "./solver";
import { DEFAULT_ELECTRICAL, DEFAULT_GEOMETRY } from "../viewer/geometry";

export interface ValidationBenchmark {
  id: string;
  title: string;
  inputs: string;
  referenceLabel: string;
  referenceValue: number;
  toolValue: number;
  unit: string;
  relativeDeviation: number;
  tolerance: number;
  passed: boolean;
  boundary: string;
}

export interface ValidationBenchmarkResult {
  benchmarks: ValidationBenchmark[];
  boundaries: string[];
}

function relativeDeviation(reference: number, tool: number): number {
  return Math.abs(tool - reference) / Math.max(Math.abs(reference), 1e-12);
}

function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const adjusted = value - correction;
    const next = sum + adjusted;
    correction = next - sum - adjusted;
    sum = next;
  }
  return sum;
}

export function computeValidationBenchmarks(): ValidationBenchmarkResult {
  const steady = solveEngineeringSteady({
    geometry: DEFAULT_GEOMETRY,
    electrical: DEFAULT_ELECTRICAL,
    config: DEFAULT_ENGINEERING_CONFIG,
  });
  const capacityFlowWPerK =
    (steady.hydraulics.coolant.densityKgM3 *
      steady.hydraulics.coolant.specificHeatJKgK *
      steady.hydraulics.flowLMin) /
    60000;
  const wallC = steady.nodeTemperatures.jacketWall;
  const inletC = steady.inletC;
  const ntuOutletC =
    wallC -
    (wallC - inletC) * Math.exp(-steady.effectiveUaWK / capacityFlowWPerK);
  const ntuDeviation = relativeDeviation(ntuOutletC, steady.outletC);

  const directSteady = solveSteadyDirect();
  const directTransient = solveTransientDirect();
  const finalFrame = directTransient.frames.at(-1)!;
  const asymptoticDeltaC = Math.max(
    ...Object.keys(directSteady.nodeTemperatures).map((node) =>
      Math.abs(
        directSteady.nodeTemperatures[
          node as keyof typeof directSteady.nodeTemperatures
        ] -
          finalFrame.nodeTemperatures[
            node as keyof typeof finalFrame.nodeTemperatures
          ],
      ),
    ),
  );
  const steadyWholeSystemResidualW = compensatedSum([
    directSteady.totalLossW,
    -directSteady.waterHeatW,
    -directSteady.airHeatW,
  ]);
  const transientWholeSystemResidualW =
    Math.abs(directTransient.energy.residualJ) /
    directTransient.durationSeconds;
  const closureResidualW = Math.max(
    Math.abs(steadyWholeSystemResidualW),
    Math.abs(transientWholeSystemResidualW),
  );

  const reynolds = 10000;
  const prandtl = 4.3;
  const friction = blasiusFrictionFactor(reynolds);
  const referenceNusselt =
    ((friction / 8) * (reynolds - 1000) * prandtl) /
    (1 + 12.7 * Math.sqrt(friction / 8) * (prandtl ** (2 / 3) - 1));
  const toolNusselt = gnielinskiNusselt(reynolds, prandtl);
  const nusseltDeviation = relativeDeviation(referenceNusselt, toolNusselt);

  const darcyInput = {
    reynolds,
    lengthM: 1,
    diameterM: 0.02,
    densityKgM3: 1000,
    velocityMs: 1,
  };
  const referencePressurePa =
    friction *
    (darcyInput.lengthM / darcyInput.diameterM) *
    0.5 *
    darcyInput.densityKgM3 *
    darcyInput.velocityMs ** 2;
  const toolPressurePa = darcyPressureDropPa(darcyInput);
  const pressureDeviation = relativeDeviation(
    referencePressurePa,
    toolPressurePa,
  );

  const literatureMinimumC = 100;
  const literatureMaximumC = 130;
  const literatureMidpointC = (literatureMinimumC + literatureMaximumC) / 2;
  const literatureDeviation = relativeDeviation(
    literatureMidpointC,
    steady.nodeTemperatures.winding,
  );

  const benchmarks: ValidationBenchmark[] = [
    {
      id: "ntu",
      title: "水套微元换热 NTU 解析解",
      inputs: `UA=${steady.effectiveUaWK.toFixed(4)} W/K，G=${capacityFlowWPerK.toFixed(4)} W/K，T_wall=${wallC.toFixed(3)} ℃，T_in=${inletC.toFixed(2)} ℃`,
      referenceLabel: "T_out = T_wall − (T_wall − T_in)·exp(−UA/G)",
      referenceValue: ntuOutletC,
      toolValue: steady.outletC,
      unit: "℃",
      relativeDeviation: ntuDeviation,
      tolerance: 1e-12,
      passed: ntuDeviation < 1e-12,
      boundary: "固定壁温、单相、逆流稳态微元；不包含周向死水与局部沸腾。",
    },
    {
      id: "closure",
      title: "稳态直接解 vs 瞬态渐近态与功率闭合",
      inputs: `1800 s 末帧；最大节点温差 ${asymptoticDeltaC.toFixed(3)} ℃；稳态全系统残差 ${steadyWholeSystemResidualW.toExponential(2)} W；瞬态全程平均闭合残差 ${transientWholeSystemResidualW.toExponential(2)} W`,
      referenceLabel: "全系统点功率残差 = 0 W",
      referenceValue: 0,
      toolValue: closureResidualW,
      unit: "W",
      relativeDeviation: closureResidualW,
      tolerance: 1e-12,
      passed: closureResidualW < 1e-12,
      boundary:
        "验证能量闭合与渐近趋势；1800 s 末帧不宣称与无限时间稳态完全等温。",
    },
    {
      id: "gnielinski",
      title: "圆管湍流 Gnielinski Nu 教科书算例",
      inputs: "Re = 10000，Pr = 4.3，Blasius f = 0.3164·Re^−0.25",
      referenceLabel: "Nu = (f/8·(Re−1000)·Pr) / [1+12.7·√(f/8)·(Pr^(2/3)−1)]",
      referenceValue: referenceNusselt,
      toolValue: toolNusselt,
      unit: "",
      relativeDeviation: nusseltDeviation,
      tolerance: 0.005,
      passed: nusseltDeviation < 0.005,
      boundary:
        "光滑圆管、充分发展湍流、粘度比近似为 1；不覆盖过渡流与粗糙管。",
    },
    {
      id: "darcy",
      title: "Darcy–Weisbach 直管沿程压降",
      inputs: "Re = 10000，L = 1 m，D = 0.02 m，ρ = 1000 kg/m³，v = 1 m/s",
      referenceLabel: "Δp = f·(L/D)·ρv²/2",
      referenceValue: referencePressurePa,
      toolValue: toolPressurePa,
      unit: "Pa",
      relativeDeviation: pressureDeviation,
      tolerance: 0.005,
      passed: pressureDeviation < 0.005,
      boundary: "仅直管沿程阻力；不含 U 弯、三通、阀门与泵外部管路局部损失。",
    },
    {
      id: "pmsm",
      title: "15 kW 水冷 PMSM 集总热阻文献量级",
      inputs: "15 kW · 3000 r/min · 4 L/min · 35 ℃ 纯水",
      referenceLabel: "典型绕组均温区间 100–130 ℃",
      referenceValue: literatureMidpointC,
      toolValue: steady.nodeTemperatures.winding,
      unit: "℃",
      relativeDeviation: literatureDeviation,
      tolerance: 0.15,
      passed:
        steady.nodeTemperatures.winding >= literatureMinimumC &&
        steady.nodeTemperatures.winding <= literatureMaximumC,
      boundary: "仅作数量级交叉检查，不是特定机型设计点或合规认证依据。",
    },
  ];

  return {
    benchmarks,
    boundaries: [
      "不适用于周向死水区、两相流、沸腾临界热流与局部干涸。",
      "不替代过盈配合热应力 FEA、绝缘老化寿命与台架温升认证。",
      "不适用于瞬态电枢退磁、转子涡流三维分布与量产公差最坏工况。",
    ],
  };
}
