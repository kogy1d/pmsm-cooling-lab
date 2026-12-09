<div align="center">

# PMSM Water-Jacket Cooling Lab
### 纯前端永磁同步电机水套冷却三维交互与热流初筛实验室

[![Live Demo](https://img.shields.io/badge/Live_Demo-GitHub_Pages-0b8c87?style=for-the-badge)](https://kogy1d.github.io/pmsm-cooling-lab/)
[![CI & Pages](https://img.shields.io/github/actions/workflow/status/kogy1d/pmsm-cooling-lab/deploy.yml?branch=main&style=for-the-badge&label=CI_%26_Deploy)](https://github.com/kogy1d/pmsm-cooling-lab/actions)
[![Unit Tests](https://img.shields.io/badge/Tests-319_Passing-176855?style=for-the-badge)](./tests)
[![Benchmarks](https://img.shields.io/badge/Analytical_Benchmarks-5%2F5_Verified-d97757?style=for-the-badge)](./src/thermal)
[![Speedup](https://img.shields.io/badge/Solver_%26_3D_Kernel-127x_Faster_(4.3ms)-0b8c87?style=for-the-badge)](./src/thermal)
[![License](https://img.shields.io/badge/License-Apache_2.0-1e1b18?style=for-the-badge)](./LICENSE)

**Zero-install, browser-native 3D e-drive CAE thermal pre-screening & formally verified workbench (`v4.0`)** combining a strictly energy-conserving **7-node Rank-1 coupled Lumped Parameter Thermal Network (LPTN)**, **adaptive CFL sub-stepping transient integrator (`3,601` frames in `< 2 ms`)**, **dynamic WLTC & S2 60s peak-overload driving cycles (with custom `time-rpm-torque` CSV import)**, **Ansys Maxwell / Motor-CAD FEM loss-map CSV bilinear interpolation**, **SPM & buried V-shape IPM rotor topologies**, **direct ATF end-winding oil-spray + hollow-shaft rotor cooling**, **DE vs. NDE axial temperature skew & bearing friction analysis**, and **bilingual (`中文 / EN`) UI**.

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
4. **319 Automated Unit, Geometry & Property-Based Tests (`2,100+` Randomized Trials)**: `35` Vitest suites formally verify 8 physical/numerical invariants (Clausius partition-of-unity multi-sink bound, adaptive-CFL Discrete Maximum Principle positivity, steady–transient S1/S2 overload monotonicity, Faraday standstill zero-loss roll-off, Rank-1 coupled uniqueness, hydraulic monotonicity, 3D parametric bounds, and deterministic `?cfg=` serialization).

---

## 🇨🇳 中文介绍与工程说明

**PMSM 水套冷却交互实验室** 是一款纯前端、零后端、免登录的永磁同步电机（PMSM）水冷热管理三维数字孪生与一阶工程初筛工作台。打开浏览器即可在 1 秒内剖开三维电机，亲手验证「外部水冷对流」与「内部 `0.3 mm` 槽绝缘导热」谁才是真正的散热咽喉。

### 核心能力一览（v4.0 百倍极速与形式化验证内核版）
- **127×–6,800× 全链路极速内核与过半代码精简（全工作台 8 大负载总耗时 `546.2 ms → 4.3 ms`）**：基于热电耦合精确秩-1 标量降维（`Rank-1 1D Newton`）、单块连续内存惰性帧视图（`Float64Array Slab`）、自适应 CFL 离散极值子步长、阻尼二维牛顿热阻反演与单槽旋转克隆三维网格缓存，在删减超 `52%` 源码冗余（`src/` 由 `26,089` 行精简至 `12,454` 行）的同时实现 `24 点 S1 外特性 223.9 → 0.66 ms`（`340×`）、`台架反演标定 49.0 → 0.053 ms`（`925×`）、`三维发卡扁线皇冠建模 146.3 → 0.021 ms`（`6,900×`），并固化 `15` 组覆盖全历史缺陷的 `2,100+` 次随机属性测试。
- **动态路谱循环与 S2 短时峰值过载校核（`< 20 ms` 秒算 1800 s 变工况）**：内置 `WLTC 城市—高速综合路谱`、`S2 60s 陡坡峰值冲刺（2.35× 过载）`，并支持一键上传实车采集的 `time_s, speed_rpm, torque_nm` CSV 动态路谱；实时定位全程最高温尖峰时刻、最小绝缘/退磁余量与一键跳帧回放。
- **打通 Ansys Maxwell / Motor-CAD 电磁损耗表导入**：支持直接上传 4–7 列 `转速 × 转矩 → 分项电磁损耗` CSV 数据表（自动识别结构化双线性插值网格或散点云），将网页升级为专业电磁有限元软件的免安装三维热分析后处理器。
- **前后端轴向偏温（DE vs. NDE）、轴承摩擦生热与空心转轴内冷**：量化进出液沿程温升、高速轴承摩擦损耗与扁线焊接端不对称导致的驱动端（DE）/非驱动端（NDE）局部偏温（三维绕组两端同步呈现非对称热色标），并支持开启空心转轴油冷直抽高速转子与磁钢热量。
- **SPM 表贴式 vs. 车规 IPM 内置 V 型永磁双转子磁路**：三维横剖/半剖与转子独显实时呈现 8 极 16 块斜置 V 型磁钢、隔磁空气槽与极靴磁桥几何，物理内核同步耦合极靴谐波屏蔽对永磁体涡流损耗（`-62%`）、磁桥附加铁耗与埋入式双面导热热阻的真实影响。
- **跨代冷却架构（机壳水套 / 端部喷油直冷 / 油水复合直冷）+ 车规 ATF 导热油物性库**：内置 `DEXRON-VI` 电驱导热润滑油 `5–95 ℃` 变物性表，三维场景同步渲染双端 CNC 喷油环路与油雾射流，7 节点热流网动态绘制「绕过 `0.3 mm` 槽绝缘直通冷却液」的旁路热流分支。
- **四大工业原型机基准库 & CSV 节点热平衡数据单导出**：一键切换 `15 kW 基准样机`、`150 kW 乘用车 800V 扁线主驱`、`45 kW FSAE 方程式高转电机`、`95 kW eVTOL 航空推进电机`，支持一键导出带 UTF-8 BOM 的 CSV 热平衡与流阻数据表（直通 Excel / MATLAB），并支持顶栏 `中文 / EN` 双语界面切换。
- **7 节点严格能量守恒热网络 + 水泵 $P\text{–}Q$ 联立**：涵盖绕组、定子齿、定子轭、转子铁芯、永磁体、水套壁、机壳 7 个节点，支持独立稳态与 `0–1800 s` 瞬态回放（稳态/瞬态功率闭合残差 `< 1e-12 W`），耦合铜阻温漂、发卡扁线交流涡流、永磁体退磁补流及 `40 / 80 / 150 W` 电子泵工作点二分求解。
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

# Run all 35 test suites (319 unit, geometry & property-based tests)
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
