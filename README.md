<div align="center">

# PMSM Water-Jacket Cooling Lab
### 纯前端永磁同步电机水套冷却三维交互与热流初筛实验室

[![Live Demo](https://img.shields.io/badge/Live_Demo-GitHub_Pages-0b8c87?style=for-the-badge)](https://kogy1d.github.io/pmsm-cooling-lab/)
[![CI & Pages](https://img.shields.io/github/actions/workflow/status/kogy1d/pmsm-cooling-lab/deploy.yml?branch=main&style=for-the-badge&label=CI_%26_Deploy)](https://github.com/kogy1d/pmsm-cooling-lab/actions)
[![Unit Tests](https://img.shields.io/badge/Tests-294_Passing-176855?style=for-the-badge)](./tests)
[![Benchmarks](https://img.shields.io/badge/Analytical_Benchmarks-5%2F5_Verified-d97757?style=for-the-badge)](./src/thermal)
[![License](https://img.shields.io/badge/License-Apache_2.0-1e1b18?style=for-the-badge)](./LICENSE)

**Zero-install, browser-native 3D thermal workbench** combining a strictly energy-conserving **7-node Lumped Parameter Thermal Network (LPTN)**, parametric **Three.js Hairpin & round-wire stator cutaways**, **centrifugal pump $P\text{–}Q$ coupling**, and **live analytical benchmark verification**—all solving asynchronously in a Web Worker in milliseconds.

[**🚀 Launch Interactive Lab**](https://kogy1d.github.io/pmsm-cooling-lab/) · [**简体中文说明**](#-中文介绍与工程说明) · [**Physics & Verification**](#-mathematical-formulation--analytical-verification)

<br/>

![Concept Motion Overview](./docs/assets/motion-overview.gif)

</div>

---

## ✨ Why This Exists: The `0.3 mm` Slot-Liner Paradox

When an electric traction motor overheats under steep-grade climb load, a common intuition is to **crank the coolant pump flow rate to maximum**.

Yet under a peak climb load, forcing external water-jacket flow up by **6.25×** (`4.0 → 25.0 L/min`) drops the end-winding hotspot by **only `2.5 °C`** (`205.6 → 203.1 °C`) while hydraulic pressure drop skyrockets. Over **60%** of the internal temperature rise is choked across a **`0.30 mm` Nomex slot liner** ($\lambda \approx 0.14\text{ W/(m}\cdot\text{K)}$)—like wearing a down jacket inside an air-conditioned room.

Commercial conjugate-heat-transfer CFD / FEA suites require tens of gigabytes and hours of meshing, whereas static textbook slides cannot build spatial or parametric intuition. **PMSM Water-Jacket Cooling Lab** bridges that gap directly in the browser:

- **University & Engineering Education**: Predict-Observe-Explain (POE) interactive micro-labs, dual-ledger variable isolation (separating true conduction cooling `−76.8 K` from insulation thermal-class shift `+25.0 K`), and one-click structured lab reports.
- **Early-Stage E-Drive & FSAE / eVTOL Pre-Screening**: Sweep 48 winding, potting, channel, and pump combinations in `~30 ms`, map 24-point continuous **S1 torque/power envelopes**, and evaluate coolant-loss limp-home survival time before committing to full 3D CFD.

---

## 🖼️ Workbench Gallery

| **120° Axial Cutaway & Full Workbench** | **POE Micro-Lab & `0.3 mm` Throat Locator** |
| :---: | :---: |
| ![Hero Axial Cutaway](./docs/assets/hero-axial-cutaway.png) | ![POE Dual Ledger](./docs/assets/poe-slot-liner-ledger.png) |
| **Automotive Double-Layer Hairpin Crown** | **Top-3 Auto-Optimizer & 7-Node Power Closure** |
| ![Hairpin Crown](./docs/assets/hairpin-crown-isolation.png) | ![7-Node Thermal Net](./docs/assets/auto-opt-7node-network.png) |

<div align="center">
  <img src="./docs/assets/analytical-validation-modal.png" width="84%" alt="5 Live-Recomputed Analytical Benchmarks" />
  <br/>
  <sub><i>Every session invokes the Web Worker solver live to recompute 5 analytical heat-transfer & hydraulic benchmarks.</i></sub>
</div>

---

## 🔬 Mathematical Formulation & Analytical Verification

1. **7-Node Energy-Conserving LPTN**: Models winding, stator tooth, stator yoke, rotor core, permanent magnet, jacket wall, and housing nodes in both independent steady-state matrix inversion and `0.5 s`-step transient integration (`0–1800 s`), achieving machine-precision power closure ($\left|\Delta E\right| < 10^{-12}\text{ W}$).
2. **Differential Log-Mean Coolant Admittance**: Eliminates second-law violations at low flow rates via exact streamwise exponential integration:
   $$K_{\text{coolant}} = -G \cdot \operatorname{expm1}\!\left(-\frac{UA}{G}\right), \quad G = \dot{m} c_p$$
3. **Multi-Physics Fixed-Point Coupling**: Iteratively couples copper resistivity drift $\alpha_{\text{Cu}}(T)$, Hairpin high-frequency AC eddy-current scaling, constant-torque permanent-magnet demagnetization current compensation $1/B_r(T)$, temperature-dependent water / 50% ethylene-glycol properties, Gnielinski turbulent Nusselt correlations, Darcy–Weisbach + bend loss hydraulics, and `40 / 80 / 150 W` pump $P\text{–}Q$ curve bisection.
4. **294 Automated Unit & Geometry Tests**: `32` Vitest suites verify energy balance, transient storage closure, NTU exactness, 3D U-bend non-intersection bounds, Hairpin coaxial slot-fill alignment, and `?cfg=` state serialization.

---

## 🇨🇳 中文介绍与工程说明

**PMSM 水套冷却交互实验室** 是一款纯前端、零后端、免登录的永磁同步电机（PMSM）水冷热管理三维数字孪生与一阶工程初筛工作台。打开浏览器即可在 1 秒内剖开三维电机，亲手验证「外部水冷对流」与「内部 `0.3 mm` 槽绝缘导热」谁才是真正的散热咽喉。

### 核心能力一览
- **7 节点严格能量守恒热网络 + 水泵 $P\text{–}Q$ 联立**：涵盖绕组、定子齿、定子轭、转子铁芯、永磁体、水套壁、机壳 7 个节点，支持独立稳态与 `0–1800 s` 瞬态回放（稳态/瞬态功率闭合残差 `< 1e-12 W`），耦合铜阻温漂、发卡扁线交流涡流、永磁体退磁补流及 `40 / 80 / 150 W` 电子水泵工作点二分求解。
- **参数化三维电机与五大总成独立拆解**：支持 `整机透视 / z≤0 中段实心横剖 / 120° 轴向半剖` 以及 `全部总成 / 仅看绕组 / 仅看水套水路 / 仅看定子铁芯 / 仅看转子总成`，内置双层圆线叠绕与车规双层反向斜交发卡扁线（Hairpin）皇冠几何。
- **「先预测、后验证」探究实验与双账本控制变量拆解**：严格分离环氧真空灌封带来的「纯导热真实降温（`−76.8 K`）」与「绝缘耐温红线上移（`+25.0 K`）」两笔独立收益，点击瓶颈色条可一键三维横剖定位定子槽绝缘层。
- **工程反向初筛工具箱**：`~30 ms` 遍历 48 种工艺组合自动推荐 Top-3 方案、24 工况点 S1 持续转矩/功率双轴外特性包络、断水跛行生存时间、过冷沸腾裕度、`3σ` 制造公差敏感度与台架双温点反演标定。
- **现场复算的 5 项解析基准验证表**：每次打开实时调用求解内核现场复算 NTU 对数平均温差、全系统能量闭合、Gnielinski 湍流换热、Darcy–Weisbach 沿程流阻与 15 kW 车用牵引电机文献量级基准。

### 诚实的工程适用边界（Scope & Limitations）
本项目定位为 **高校《电机学》《传热学》《新能源汽车电驱动》直观教学实验** 与 **电驱研发早期 / 大学生方程式（FSAE）车队方案快速初筛**（将数十种水泵、流道与灌封组合快速收敛至 2–3 个候选方案）。一阶集总参数网络不能替代工程定型阶段的三维瞬态电磁有限元（如 Maxwell）与三维流固共轭传热 CFD（如 Fluent）对周向死水区、局部核态沸腾、过盈配合热应力及局部非均匀热点的精细校核。

---

## 🛠️ Quick Start / 本地运行与测试

Requires **Node.js >= 20** (Node.js 24 LTS recommended).

```bash
# Install dependencies
npm ci

# Start local dev server
npm run dev

# Run all 32 test suites (294 unit & physics conservation tests)
npm test

# Typecheck, baseline physics audit & production build
npm run lint
npm run typecheck
npm run baseline
npm run build
```

---

## 📄 License

Licensed under the [**Apache License 2.0**](./LICENSE) © 2026 [kogy1d](https://github.com/kogy1d).
