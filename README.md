<div align="center">

# 🔥 电动车爬长坡电机快烧了，把水泵开到最大有用吗？
### EV Motor Overheat Lab — 一个点开浏览器就能玩的 3D 电机散热反直觉实验室

[![👉 10秒在线试玩](https://img.shields.io/badge/🎮_点此直接在线试玩-免安装_3D_交互实验室-0b8c87?style=for-the-badge)](https://kogy1d.github.io/pmsm-cooling-lab/)
[![CI & Pages](https://img.shields.io/github/actions/workflow/status/kogy1d/pmsm-cooling-lab/deploy.yml?branch=main&style=for-the-badge&label=自动构建部署)](https://github.com/kogy1d/pmsm-cooling-lab/actions)
[![322 Tests](https://img.shields.io/badge/物理与几何验证-322_项全通过-176855?style=for-the-badge)](./tests)
[![Speed](https://img.shields.io/badge/全链路求解速度-4.3_毫秒_(127x)-d97757?style=for-the-badge)](./src/thermal)
[![License](https://img.shields.io/badge/开源协议-Apache_2.0-1e1b18?style=for-the-badge)](./LICENSE)

**不用装几十 GB 的工业仿真软件，手机或电脑点开网页就能像拆乐高一样 120° 剖开一台新能源车驱动电机。**  
用 30 秒亲手试出一个让 90% 的人踩坑的物理真相——同时内置完整的**「工程师专业台」**供车辆/电机研发做毫秒级热初筛。

[**🚀 立即开始 30 秒爬坡抢救挑战**](https://kogy1d.github.io/pmsm-cooling-lab/) · [**🔧 直接进工程师专业台**](https://kogy1d.github.io/pmsm-cooling-lab/?mode=pro) · [**English Overview**](#-english-overview)

<br/>

![3D Interactive Motor Cutaway Overview](./docs/assets/motion-overview.gif)

</div>

---

## 🎮 30 秒直觉测试：如果只能出一张牌救电机，你选哪张？

想象你正开着满载的电动车在盛夏爬一条长陡坡，电机内部的铜线圈已经烧到 **`215.0 ℃`**（一旦超过 **`155 ℃`** 安全红线，绝缘层就会老化烧毁）。

网页首屏给你 **3 张抢救牌**，实时调用底层的物理守恒方程算出结果：

| 你出的牌 | 真实物理算出来的结果 | 为什么会这样？（大白话版） |
| :--- | :---: | :--- |
| **🌊 卡牌 A：把外部水泵开到最大**<br>（水流猛增 6 倍：`4 → 25 L/min`） | `215.0 → 203.1 ℃`<br>**只降了 `11.9 ℃`，仍超红线 48℃ 烧毁 ❌** | **就像穿着厚羽绒服吹空调！** 铜线圈外面裹着一层仅 `0.3 毫米` 厚的绝缘纸，它死死堵住了 60% 以上的热量。里面热不出来，外面水流再猛也是白费电。 |
| **🧪 卡牌 B：给线圈缝隙灌导热胶**<br>（水泵一档都不调大，仍为 `4 L/min`） | `215.0 → 137.0 ℃`<br>**狂降 `78.0 ℃`，安全通关 ✅** | **相当于脱掉了羽绒服！** 把线圈和铁芯缝隙里隔热的空气排空、换成导热胶，热量自己就顺畅流向了外壳水道。 |
| **💦 卡牌 C：换车规扁线 + 直接滋冷油**<br>（800V 新能源车主流方案） | `215.0 → ~118 ℃`<br>**狂降 `97 ℃`，降维通关 ✅** | **彻底甩开中间商！** 既然绝缘纸挡路，特斯拉 / 比亚迪 / 华为等主流电驱干脆把绝缘冷却油直接喷到两侧裸露的铜线头上。 |

> 💡 **生活中到处都是同一个物理陷阱**：手机戴着厚硅胶壳打游戏配半导体散热背夹、游戏本 CPU 硅脂干裂却把风扇转速拉满——**只要内部“接触导热”卡了脖子，外部风冷/水冷开得再猛都没用。**

---

## 👥 一套网页，两种打开方式

顶栏自带 **`🎮 30秒闯关体验` / `🔧 工程师专业台`** 一键切换，各取所需、互不打扰：

### 1. 给好奇路人、数码/汽车爱好者、课堂演示（默认 `🎮 闯关模式`）
- **零术语门槛**：没有满屏公式和缩写，点卡牌直接看温度计暴跌与大白话原理解密。
- **三维透视拆解**：鼠标拖动旋转，一键切换 **整机透视 / 中段横剖 / 120° 轴向半剖 / 爆炸拆解图**，还能单独拎出**发卡扁铜线皇冠、螺旋水路、内置 V 型磁钢转子、双端喷油环**细看内部机械结构。

### 2. 给电驱工程师、FSAE 大学生方程式车队、《电机学 / 传热学》教学（`🔧 工程师专业台`）
切到专业台（或直接访问 [`?mode=pro`](https://kogy1d.github.io/pmsm-cooling-lab/?mode=pro)），解锁完整的一阶工程 CAE 初筛工具箱：
- **四大车规/航空机型库**：一键加载 `15 kW 教学基准`、`150 kW 乘用车 800V 扁线主驱`、`45 kW FSAE 高转赛车电机`、`95 kW eVTOL 飞行汽车电机`。
- **动态路谱与 Ansys Maxwell 电磁损耗表直连**：内置 `WLTC 1800s 综合路谱`、`60s 陡坡 2.35× 峰值冲刺`，支持直接拖入实车 `时间-转速-转矩` CSV 以及 Maxwell / Motor-CAD 导出的 `转速×转矩→分项损耗` CSV 数据表。
- **4.3 毫秒全链路极速反推**：`0.67 ms` 扫完 48 种“线型×灌封×流道×水泵”组合推荐 Top-3 方案、`0.66 ms` 绘出 24 工况点 S1 持续外特性曲线、评估断水跛行生存时间、台架双温点反演标定热阻，并一键导出带 UTF-8 BOM 的 Excel / MATLAB 热平衡报表。

---

## 🖼️ 界面实拍

| **120° 轴向半剖与三维总成拆解** | **0.3 mm 绝缘纸“咽喉”定位与双账本拆解** |
| :---: | :---: |
| ![Hero Axial Cutaway](./docs/assets/hero-axial-cutaway.png) | ![POE Dual Ledger](./docs/assets/poe-slot-liner-ledger.png) |
| **车规双层发卡扁线（Hairpin）皇冠** | **48 方案自动寻优与 7 节点功率闭合网** |
| ![Hairpin Crown](./docs/assets/hairpin-crown-isolation.png) | ![7-Node Thermal Net](./docs/assets/auto-opt-7node-network.png) |

---

<details>
<summary><b>🔬 展开查看硬核工程内核：物理方程、127× 极速架构、形式化验证与适用边界（点击展开）</b></summary>

<br/>

### 1. 物理与数值内核
1. **7 节点严格能量守恒集总参数热网络（LPTN）**：覆盖绕组、定子齿、定子轭、转子铁芯、永磁体、机壳、水套内壁 7 个节点，稳态与 `0.5 s` 步长瞬态（含刚性微电机**自适应 CFL 离散极值子步长**）能量闭合相对残差 `< 1e-12`。
2. **精确对数平均温差（$\varepsilon\text{-NTU}$）与多支路单位分解分流**：采用 $K_k = -\phi_k \dot{m}c_p \operatorname{expm1}(-UA_k / (\phi_k \dot{m}c_p))$ 且 $\phi_{\text{jacket}} + \phi_{\text{spray}} + \phi_{\text{shaft}} \equiv 1$，从数学上杜绝低流量下出口液温高于固体最高温的第二定律违背。
3. **精确秩-1 热电磁耦合降维（Rank-1 1D Newton）**：将 7 维非线性温度反馈（铜阻正温漂、扁线高频涡流负温漂、永磁体恒转矩退磁补流 $1/B_r(T)$）无近似代数降维为一维标量牛顿迭代，叠加 `Float64Array` 连续内存惰性帧视图与单槽三维旋转克隆缓存，全工作台 8 大计算+建模负载总耗时仅 **`4.30 ms`**（较重构前提速 **`127×`**，扁线三维网格提速 **`6,900×`**）。
4. **322 项自动化单测与随机属性测试（PBT）**：`36` 组 Vitest 测试套件（含针对 15 类历史物理/数值边缘缺陷的 `2,100+` 次确定性随机种子试验）与在线实时复算的 5 项传热/流体力学解析基准（NTU、能量闭合、Gnielinski 湍流换热、Darcy–Weisbach 压降、15 kW 牵引电机文献基准）。

### 2. 诚实的工程适用边界
本工具定位为**直观物理科普 / 高校教学实验**与**电驱研发早期多方案快速初筛**（几毫秒内从几十种水泵、流道与灌封组合中筛出 2–3 个方向），不能替代工程定型阶段的三维瞬态电磁有限元（Maxwell）与三维流固共轭传热 CFD（Fluent）对局部死水区、核态沸腾及过盈热应力的终审校核。

</details>

---

## 🛠️ 本地运行（Local Setup）

环境要求：**Node.js >= 20**（纯前端静态工程，无任何后端或数据库依赖）。

```bash
npm ci
npm run dev      # 启动本地开发服务器
npm test         # 运行全部 36 组测试套件（322 项物理守恒、几何与随机属性测试）
npm run build    # 生成静态生产包 dist/
```

---

## 🌍 English Overview

**EV Motor Overheat Lab (`pmsm-cooling-lab`)** is a zero-install, browser-native 3D interactive physics & e-drive thermal workbench (switchable to full English UI via the top-right **`EN / 中文`** toggle):

- **🎮 30-Second Interactive Rescue Mode (Default)**: Experience the counter-intuitive **"0.3 mm Slot-Liner Paradox"** first-hand—discover why cranking an EV's water pump **6×** (`4 → 25 L/min`) cools an overheating `215.0 °C` climb motor by **only `11.9 °C`** (still burning at `203.1 °C`), whereas unblocking internal slot conduction (epoxy potting) or spraying ATF oil directly onto bare Hairpin copper ends drops **`78–97 °C`** instantly.
- **🔧 Full Engineer CAE Workbench (`?mode=pro`)**: Switch with one click to unlock SPM vs. buried V-shape IPM rotors, water-jacket / ATF oil-spray / hollow-shaft cooling, WLTC & S2 duty-cycle CSV import, Ansys Maxwell / Motor-CAD FEM loss-map bilinear interpolation, 48-scheme auto-optimization, 24-point S1 torque/power envelopes, and Excel-ready CSV thermal balance export—powered by a formally verified **`4.3 ms`** (`127×` faster) Rank-1 coupled 7-node LPTN kernel with **`322`** automated tests.

## 📄 License

Licensed under the [**Apache License 2.0**](./LICENSE) © 2026 [kogy1d](https://github.com/kogy1d).
