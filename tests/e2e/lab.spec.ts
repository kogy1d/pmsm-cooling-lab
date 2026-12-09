import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { DEFAULT_ENGINEERING_CONFIG } from "../../src/thermal/engineeringModel";
import {
  buildShareUrl,
  serializeLabState,
  type LabStateV2,
} from "../../src/thermal/share";
import {
  DEFAULT_BOUNDARIES,
  DEFAULT_ELECTRICAL,
  DEFAULT_GEOMETRY,
} from "../../src/viewer/geometry";

test("default worker result, merged 3D, and corrected section water location", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const workerRequests: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("thermal.worker"))
      workerRequests.push(request.url());
  });
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  const initialViewerBounds = await page.locator(".viewer-panel").boundingBox();
  expect(
    (initialViewerBounds?.y ?? 0) + (initialViewerBounds?.height ?? 0),
  ).toBeLessThanOrEqual(900);
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-radial-thermal",
    "true",
  );
  await page.getByRole("button", { name: "📄 实验报告", exact: true }).click();
  const reportDialog = page.getByRole("dialog", {
    name: "PMSM 水套热管理工程初筛与教学实验报告",
  });
  await expect(reportDialog).toBeVisible();
  await expect(reportDialog.locator(".report-summary-item")).toHaveCount(10);
  await expect(reportDialog.locator(".report-verdict-banner")).toHaveClass(
    /healthy/,
  );
  await expect(reportDialog.locator(".report-verdict-banner")).toContainText(
    "最小安全余量 25.4 K",
  );
  await expect(reportDialog).toContainText("周向死水区流固共轭 CFD");
  const reportDownloadPromise = page.waitForEvent("download");
  await reportDialog
    .getByRole("button", { name: "下载 .md 报告文件", exact: true })
    .click();
  const reportDownload = await reportDownloadPromise;
  const reportPath = await reportDownload.path();
  if (!reportPath) throw new Error("Report download has no local path.");
  const report = await readFile(reportPath, "utf8");
  expect(report).toContain("端部绕组热点峰值：129.6 ℃");
  expect(report).toContain("Q_min：");
  expect(report).toContain("T_in,max：");
  expect(report).toContain("S1 最大持续电流：");
  expect(report).toContain("断水生存时间：");
  expect(report).toContain("3σ 最坏热点：");
  await page.keyboard.press("Escape");
  await expect(reportDialog).toBeHidden();
  await expect(
    page.getByText("高校《电机学》实验 & 电驱热管理初筛工作台", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "📄 实验报告", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByTestId("geometry-electrical-accordion")
      .locator(".accordion-trigger"),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByTestId("materials-accordion").locator(".accordion-trigger"),
  ).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => workerRequests.length).toBe(1);
  await expect(page.locator("canvas")).toBeVisible();
  const canvasBounds = await page.locator("canvas").boundingBox();
  if (canvasBounds)
    await page.mouse.move(
      canvasBounds.x + canvasBounds.width * 0.5,
      canvasBounds.y + canvasBounds.height * 0.5,
    );
  await expect(page.locator(".hover-probe")).toBeVisible();
  await expect(
    page.getByText("部件节点温度着色（径向插值示意）").first(),
  ).toBeVisible();
  await page.locator(".engineering-details-toggle").click();
  await page.locator(".part-row").filter({ hasText: "定子齿" }).click();
  await expect(page.locator(".timeline-panel")).not.toHaveClass(
    /winding-selected/,
  );
  await page.locator(".part-row").filter({ hasText: "绕组" }).click();
  await expect(page.locator(".timeline-panel")).toHaveClass(/winding-selected/);
  await page.locator(".results-panel").evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForTimeout(500);
  await page.screenshot({
    path: "screenshots/final-product.png",
    fullPage: true,
  });

  await expect(page.getByLabel("部件独立显示").getByRole("button")).toHaveCount(
    5,
  );
  await page.getByRole("button", { name: "仅看绕组", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-isolate-mode",
    "winding",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-selected-part",
    "winding",
  );
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/final-isolate-winding.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "仅看水套水路", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-isolate-mode",
    "waterway",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-selected-part",
    "coolant",
  );
  await page.getByRole("button", { name: "仅看定子铁芯", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-isolate-mode",
    "stator",
  );
  await page.getByRole("button", { name: "仅看转子总成", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-isolate-mode",
    "rotor",
  );
  await page.getByRole("button", { name: "全部总成", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-isolate-mode",
    "all",
  );
  await page.locator(".part-row").filter({ hasText: "绕组" }).click();

  await page.getByRole("button", { name: "中段横剖", exact: true }).click();
  await expect(page.locator(".gap-label")).toHaveText("气隙 0.80 mm");
  await expect(
    page.getByRole("button", {
      name: /中段横剖（保留后半机） · 1 支路 · 3 点钟方向 · 点击切回整机/,
    }),
  ).toBeVisible();
  await expect(
    page.locator(".water-label").filter({ hasText: "可见水路" }),
  ).toBeAttached();
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/final-mid-section.png",
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: /中段横剖（保留后半机） · 1 支路 · 3 点钟方向 · 点击切回整机/,
    })
    .click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-view-mode",
    "assembled",
  );
  await page.getByRole("button", { name: "轴向半剖", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-view-mode",
    "half",
  );
  await expect(
    page.getByRole("button", {
      name: "当前为 120° 剖切视图 · 点击切回完整整机",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "散热路径", exact: true }).click();
  await expect(
    page.getByText("主散热路径 · 几何联动", { exact: true }),
  ).toBeAttached();
  await expect(page.locator(".viewer-panel")).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "screenshots/final-half-section.png",
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: "当前为 120° 剖切视图 · 点击切回完整整机",
      exact: true,
    })
    .click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-view-mode",
    "assembled",
  );
  expect(pageErrors).toEqual([]);
});

test("POE prediction, insulation ledger, validation modal, and scientific charts stay live", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");

  await page.getByRole("button", { name: "反而变多了", exact: true }).click();
  await expect(page.locator(".poe-result-heading")).toContainText("预测正确");
  await expect(page.locator(".poe-result-heading")).toContainText(
    "默认电机 · A/B 流量稳态对比（2.0 vs 8.0 L/min）",
  );
  await expect(
    page.locator(".poe-metric").filter({ hasText: "水取热功率" }),
  ).not.toContainText("—");
  await page.getByRole("button", { name: "📄 实验报告", exact: true }).click();
  const reportDialog = page.getByRole("dialog", {
    name: "PMSM 水套热管理工程初筛与教学实验报告",
  });
  await expect(reportDialog).toContainText("POE 实验①预测");
  await expect(reportDialog).toContainText("反而变多了（正确）");
  await expect(reportDialog).toContainText("POE 实验①验证");
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: "实验② · 散热咽喉控制变量" }).click();
  await page.locator(".poe-steps button").nth(2).click();
  await expect(page.locator(".poe-lab .insulation-ledger")).toContainText(
    "① 纯导热改善",
  );
  await expect(page.locator(".poe-lab .insulation-ledger")).toContainText(
    "② 绝缘等级变更",
  );
  await page
    .getByRole("checkbox", { name: "锁定原 F 级 155℃ 红线做单变量对照" })
    .check();
  await expect(page.locator(".results-panel .insulation-ledger")).toContainText(
    "已锁定 F 级 155 ℃",
  );

  await page
    .locator(".timeline-panel")
    .getByRole("button", { name: "0–1800 s 瞬态", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "聚焦温差细节", exact: true }),
  ).toHaveClass(/active/);
  await page
    .getByRole("button", { name: "显示红线全量程", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "显示红线全量程", exact: true }),
  ).toHaveClass(/active/);
  await page.getByRole("tab", { name: "7 节点热流网", exact: true }).click();
  await expect(page.locator(".network-conservation")).toContainText(
    "发热 + 流入 = 流出 + 固体储热",
  );
  await expect(page.locator(".network-node-storage").first()).toContainText(
    "储热",
  );

  await page.locator(".results-panel .validation-entry").click();
  const validationDialog = page.getByRole("dialog", {
    name: "📐 模型验证与误差边界",
  });
  await expect(validationDialog).toBeVisible();
  await expect(validationDialog).toContainText("5 / 5 项通过");
  await expect(validationDialog.locator("tbody tr")).toHaveCount(5);
  await expect(validationDialog).toContainText("明确不适用边界");
  await page.screenshot({
    path: "screenshots/final-model-validation.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(validationDialog).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("third-round visual subtraction, independent POE snapshots, and bottleneck linkage stay coherent", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(page.locator(".hero-value")).toHaveCSS(
    "color",
    "rgb(255, 255, 255)",
  );
  await expect(page.locator(".header-actions > button")).toHaveCount(3);
  await expect(page.locator(".more-tools summary")).toHaveText("⋯ 更多工具");
  await expect(page.locator(".round-badge")).toHaveText(
    "参数化三维热网络教学与初筛实验室",
  );
  await expect(page.locator(".success-pill")).toContainText(
    "方程已收敛（残差 < 1e-12 W）",
  );
  await expect(page.locator(".engineering-details-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator(".engineering-details")).toHaveCount(0);
  await expect(page.locator(".thermal-breakdown")).toBeVisible();
  await expect(page.locator(".energy-check")).toBeVisible();

  await page.getByRole("button", { name: "反而变多了", exact: true }).click();
  await page.getByRole("tab", { name: "实验② · 散热咽喉控制变量" }).click();
  await page.getByTestId("story-heat").click();
  await page
    .getByRole("tab", { name: "实验① · 出水变凉，取热变少吗？" })
    .click();
  const waterMetric = page
    .locator(".poe-metric")
    .filter({ hasText: "水取热功率" });
  await expect(waterMetric).toContainText("939.3");
  await expect(waterMetric).toContainText("954.9");
  await expect(waterMetric).not.toContainText("—");
  await expect(
    page.locator(".poe-metric").filter({ hasText: "出水" }),
  ).toContainText("41.8");

  await page.getByRole("button", { name: "📐 模型验证", exact: true }).click();
  const validationDialog = page.getByRole("dialog", {
    name: "📐 模型验证与误差边界",
  });
  await expect(validationDialog).toContainText("38.4264 ℃");
  await expect(validationDialog).toContainText("66.16");
  await expect(validationDialog).toContainText("791.0 Pa");
  await expect(validationDialog).toContainText("100–130 ℃");
  await expect(validationDialog).toContainText("111.9 ℃");
  await page.keyboard.press("Escape");

  await page.locator(".thermal-drop-segment:not(:disabled)").first().click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-view-mode",
    "section",
  );
  const overlayBounds = await page.evaluate(() => {
    const isolate = document
      .querySelector(".isolate-bar")!
      .getBoundingClientRect();
    const hint = document
      .querySelector(".bottleneck-highlight-hint")!
      .getBoundingClientRect();
    const hintText = document.querySelector(
      ".bottleneck-highlight-hint",
    )!.textContent;
    const route = document
      .querySelector(".section-route-note")!
      .getBoundingClientRect();
    return {
      isolateBottom: isolate.bottom,
      hintTop: hint.top,
      hintText,
      routeTop: route.top,
    };
  });
  expect(overlayBounds.hintTop).toBeGreaterThanOrEqual(
    overlayBounds.isolateBottom,
  );
  expect(overlayBounds.routeTop).toBeGreaterThanOrEqual(
    overlayBounds.isolateBottom,
  );
  expect(overlayBounds.hintText).toContain("定子槽绝缘层");
  await expect(page.locator(".selected-label")).toContainText("端部热点");
  await expect(page.locator(".selected-label")).toContainText("槽温");
  await page
    .getByRole("button", { name: "📈 查看流量–压降拐点曲线 →", exact: true })
    .click();
  await expect(page.locator(".timeline-heading h2")).toContainText(
    "流量–温升 Q–Sweep",
  );
  await expect(page.getByTestId("q-sweep-chart")).toBeVisible();

  await page
    .getByRole("button", { name: "▶ 30秒自动导览", exact: true })
    .click();
  await expect(page.locator(".tour-hud-card")).toContainText("第 2/4 幕", {
    timeout: 12_000,
  });
  const runningTour = page.locator(".tour-button.running");
  await runningTour.hover();
  await expect(runningTour).toHaveCSS("color", "rgb(180, 92, 72)");
  await expect(runningTour).toHaveCSS("background-color", "rgb(255, 242, 236)");
  const hudBounds = await page.locator(".tour-hud-card").boundingBox();
  const toolbarBounds = await page.locator(".viewer-toolbar").boundingBox();
  expect((hudBounds?.y ?? 0) + (hudBounds?.height ?? 0)).toBeLessThanOrEqual(
    toolbarBounds?.y ?? 0,
  );
  await expect(page.getByTestId("q-sweep-chart")).toBeVisible();
  await page.getByRole("button", { name: "跳过导览", exact: true }).click();
  expect(pageErrors).toEqual([]);
});

test("390 px, 647 px, and 200% zoom layouts keep one-column controls without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(page.locator(".mobile-experiment-bar")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const slider = page.getByRole("slider", { name: "迷你流量滑杆" });
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("4.5");
  await page.getByRole("button", { name: "A·B 对比", exact: true }).click();
  await expect(
    page.getByRole("slider", { name: "B 组迷你流量滑杆" }),
  ).toBeVisible();
  await expect(page.locator(".mobile-experiment-metrics")).toContainText(
    "热点温度",
  );

  await page.getByRole("button", { name: "三维", exact: true }).click();
  const host = page.locator(".three-host");
  await host.evaluate((element) => {
    element.style.width = "20px";
    element.style.height = "20px";
  });
  await expect
    .poll(() =>
      page
        .locator(".three-host canvas")
        .evaluate((canvas) => (canvas as HTMLCanvasElement).width),
    )
    .toBeGreaterThanOrEqual(320);
  await host.evaluate((element) => {
    element.style.removeProperty("width");
    element.style.removeProperty("height");
  });
  await expect(page.locator(".three-host canvas")).toBeVisible();

  for (const width of [647, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      page.getByRole("navigation", { name: "窄屏面板" }),
    ).toBeVisible();
    const currentOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(currentOverflow).toBeLessThanOrEqual(0);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".app-footer")).toHaveCSS("padding-bottom", "56px");
  await expect(page.locator(".viewport-legend")).toHaveCSS("width", "120px");
  await expect(page.locator(".tool-group").first()).toHaveCSS(
    "flex-wrap",
    "wrap",
  );
  await page.getByRole("button", { name: "曲线", exact: true }).click();
  const safePadding = await page
    .locator(".timeline-panel-wrap")
    .evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).paddingBottom),
    );
  expect(safePadding).toBeGreaterThanOrEqual(156);
  const metadata = await page.evaluate(() => ({
    description: document
      .querySelector('meta[name="description"]')
      ?.getAttribute("content"),
    title: document
      .querySelector('meta[property="og:title"]')
      ?.getAttribute("content"),
    type: document
      .querySelector('meta[property="og:type"]')
      ?.getAttribute("content"),
  }));
  expect(metadata.description).toContain("参数化三维热网络教学与初筛实验室");
  expect(metadata.title).toContain("PMSM");
  expect(metadata.type).toBe("website");
});

test("coolant X-ray keeps helix and axial waterways continuous through 360-degree rotation", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");

  const rotateAndCapture = async (label: string) => {
    const canvas = page.locator(".three-host canvas");
    await canvas.scrollIntoViewIfNeeded();
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error("Viewer canvas has no bounding box.");
    await page.screenshot({
      path: `screenshots/waterway-${label}-0.png`,
      clip: {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
    });
    for (let quarter = 1; quarter <= 4; quarter += 1) {
      await page.mouse.move(
        bounds.x + bounds.width * 0.5,
        bounds.y + bounds.height * 0.5,
      );
      await page.mouse.down();
      await page.mouse.move(
        bounds.x + bounds.width * 0.82,
        bounds.y + bounds.height * 0.5,
        { steps: 4 },
      );
      await page.mouse.up();
      await page.waitForTimeout(250);
      await page.screenshot({
        path: `screenshots/waterway-${label}-${quarter * 90}.png`,
        clip: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        },
      });
    }
  };

  await page.locator(".engineering-details-toggle").click();
  await page.locator(".part-row").filter({ hasText: "冷却液平均" }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-xray-waterway",
    "true",
  );
  await rotateAndCapture("helix");

  await page.getByTestId("story-hairpin").click();
  await page.getByRole("button", { name: "整机", exact: true }).click();
  await page.locator(".part-row").filter({ hasText: "冷却液平均" }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-waterway-topology",
    "axial_serpentine",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-xray-waterway",
    "true",
  );
  await rotateAndCapture("axial");
  expect(pageErrors).toEqual([]);
});

test("Q-Sweep, dual-axis S1 hover, thermal breakdown and 30-second tour are interactive", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(page.locator(".thermal-breakdown")).toContainText(
    "内部槽绝缘+端部",
  );
  const sweep = page.getByTestId("q-sweep-chart");
  await expect(sweep).toBeVisible();
  await sweep.scrollIntoViewIfNeeded();
  const sweepBounds = await sweep.boundingBox();
  if (!sweepBounds) throw new Error("Q-Sweep chart has no bounding box.");
  await page.mouse.click(
    sweepBounds.x + sweepBounds.width * 0.79,
    sweepBounds.y + sweepBounds.height * 0.55,
  );
  await expect
    .poll(async () =>
      Number(
        await page
          .getByRole("spinbutton", { name: "单工况水流量数值" })
          .inputValue(),
      ),
    )
    .toBeGreaterThan(10);

  await page.getByRole("tab", { name: "S1 外特性 Map", exact: true }).click();
  const s1 = page.locator(".s1-map-wrap svg");
  await s1.scrollIntoViewIfNeeded();
  const s1Bounds = await s1.boundingBox();
  if (!s1Bounds) throw new Error("S1 chart has no bounding box.");
  await page.mouse.move(
    s1Bounds.x + s1Bounds.width * 0.62,
    s1Bounds.y + s1Bounds.height * 0.45,
  );
  await expect(page.locator(".s1-tooltip")).toContainText("瓶颈：");
  await expect(page.locator(".s1-tooltip")).not.toContainText("current");
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "screenshots/final-s1-map.png",
    fullPage: true,
  });

  await page.getByRole("tab", { name: "7 节点热流网" }).click();
  await expect(page.locator(".thermal-network")).toBeVisible();
  await expect(page.locator(".network-edge.bottleneck")).toHaveCount(1);
  await expect(page.locator(".network-edge.bottleneck")).toHaveAttribute(
    "stroke",
    "#e05a47",
  );
  await page.getByRole("button", { name: "选择定子轭" }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-selected-part",
    "statorYoke",
  );

  await page
    .getByRole("button", { name: "▶ 30秒自动导览", exact: true })
    .click();
  await expect(page.getByRole("button", { name: /停止导览/ })).toBeVisible();
  await expect(page.locator(".tour-progress")).toBeVisible();
  await expect(page.locator(".tour-hud-card")).toContainText("第 1/4 幕");
  await expect(page.locator(".tour-hud-card")).toContainText(
    "基准工况：4.0 L/min 冷却水带走 95% 发热",
  );
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "跳过导览", exact: true }).click();
  await expect(page.locator(".tour-hud-card")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "▶ 30秒自动导览", exact: true }),
  ).toBeVisible();
});

test("automatic Top-3 optimization applies a real scheme and keeps controls readable", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page
    .getByRole("button", { name: "⚡ 自动寻优配出达标方案", exact: true })
    .click();
  await expect(page.locator(".scheme-card")).toHaveCount(3);
  await expect(page.locator(".scheme-results-heading")).toContainText("Top-3");
  await expect(page.locator(".scheme-safety-note").first()).toContainText(
    "已留 ≥8K 裕度",
  );
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "screenshots/final-optimizer.png",
    fullPage: true,
  });
  await page
    .locator(".scheme-card")
    .first()
    .getByRole("button", { name: "一键应用", exact: true })
    .click();
  await expect(
    page.getByTestId("waterway-accordion").locator(".accordion-trigger"),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".pump-operating-point")).toBeVisible();
  await expect(page.locator(".engineering-status.engineering")).toBeVisible();

  const tourFontSize = await page
    .getByRole("button", { name: "▶ 30秒自动导览", exact: true })
    .evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).fontSize),
    );
  expect(tourFontSize).toBeGreaterThanOrEqual(12);
  await page
    .getByTestId("materials-accordion")
    .locator(".accordion-trigger")
    .click();
  const selectFontSize = await page
    .getByTestId("materials-accordion")
    .locator("select")
    .first()
    .evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).fontSize),
    );
  expect(selectFontSize).toBeGreaterThanOrEqual(12);
});

test("four stories and the 20-second overheat-to-rescue loop work end to end", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByTestId("story-heat").click();
  await expect(page.getByTestId("health-verdict-banner")).toHaveAttribute(
    "data-level",
    "danger",
  );
  await page.getByRole("tab", { name: "实验② · 散热咽喉控制变量" }).click();
  await expect(
    page.getByRole("spinbutton", { name: "单工况水流量数值" }),
  ).toHaveValue("4.0");
  await page.locator(".poe-steps button").nth(1).click();
  await expect(
    page.getByRole("spinbutton", { name: "单工况水流量数值" }),
  ).toHaveValue("25.0");
  await expect(page.getByTestId("health-verdict-banner")).toContainText(
    "水已开到最大仍超红线",
  );
  await expect(
    page.getByRole("button", { name: "散热路径", exact: true }),
  ).toHaveClass(/active/);
  await page.locator(".poe-steps button").nth(2).click();
  await expect(page.getByTestId("health-verdict-banner")).toHaveAttribute(
    "data-level",
    "healthy",
  );
  await expect(page.locator(".poe-steps button.complete")).toHaveCount(3);
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/round4-story-rescue.png",
    fullPage: true,
  });

  await page.getByTestId("story-hairpin").click();
  await expect(
    page.getByTestId("waterway-accordion").locator(".accordion-trigger"),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".pump-operating-point")).toBeVisible();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-wire-type",
    "hairpin_flat",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-waterway-topology",
    "axial_serpentine",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-waterway-branches",
    "2",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-view-mode",
    "half",
  );
  await page.getByTestId("story-evtol").click();
  await expect(page.locator(".time-readout")).toContainText("21:30.0");
  await expect(
    page.locator(".color-range-toggle button", { hasText: "25–180 ℃" }),
  ).toHaveClass(/active/);
  await expect(
    page.getByRole("tab", { name: "工程初筛", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByTestId("story-daily").click();
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(page.getByTestId("health-verdict-banner")).toHaveAttribute(
    "data-level",
    "healthy",
  );
});

test("single-case sharing, direct guide jumps and dynamic labels stay synchronized", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  const engineeringConfig = {
    ...DEFAULT_ENGINEERING_CONFIG,
    materials: { ...DEFAULT_ENGINEERING_CONFIG.materials },
    waterway: { ...DEFAULT_ENGINEERING_CONFIG.waterway },
    manualLossesW: { ...DEFAULT_ENGINEERING_CONFIG.manualLossesW },
    slotResistanceScale: 1,
    contactResistanceScale: 1,
  };
  const sharedState: LabStateV2 = {
    version: 2,
    geometry: { ...DEFAULT_GEOMETRY },
    electrical: { ...DEFAULT_ELECTRICAL },
    engineeringA: engineeringConfig,
    engineeringB: engineeringConfig,
    boundaries: { ...DEFAULT_BOUNDARIES },
    flowA: 16.5,
    flowB: 8,
    experimentMode: "single",
    resultMode: "steady",
    frameIndex: 3600,
    selectedPart: "winding",
    colorMaxC: 125,
    missionProfileId: "standard_step",
  };

  await page
    .getByTestId("geometry-electrical-accordion")
    .locator(".accordion-trigger")
    .click();
  await page.getByRole("tab", { name: "电气 / 工况" }).click();
  await page.locator("#rated-power").fill("22");
  await page.locator("#speed").fill("4000");
  await page.locator("#bus-voltage").fill("800");
  await page.getByRole("button", { name: "应用电气设定" }).click();
  await expect(page.locator(".intro-facts")).toContainText("22.0 kW");
  await expect(page.locator(".intro-facts")).toContainText("4000");
  await expect(page.locator(".intro-facts")).toContainText("800 V");
  await page.getByRole("tab", { name: "S1 外特性 Map", exact: true }).click();
  await expect(page.locator(".rated-envelope").first()).toContainText(
    "额定转矩 52.52 牛·米",
  );
  await expect(page.locator(".rated-envelope").first()).toContainText(
    "额定功率 22.0 千瓦",
  );

  await page.getByRole("tab", { name: "实验② · 散热咽喉控制变量" }).click();
  await page.locator(".poe-steps button").nth(2).click();
  await expect(page.locator("#inlet-temperature")).toHaveValue("48");
  await expect(page.locator("#phase-current")).toHaveValue("54");
  await page
    .getByTestId("materials-accordion")
    .locator(".accordion-trigger")
    .click();
  await expect(
    page.getByRole("combobox", { name: "槽绝缘 / 灌封", exact: true }),
  ).toHaveValue("epoxy_potted");
  await expect(page.locator(".under-viewer-strip")).toContainText(
    "标准阶跃任务",
  );

  await page.locator('input[type="file"]').setInputFiles({
    name: "single-16_5.json",
    mimeType: "application/json",
    buffer: Buffer.from(serializeLabState(sharedState)),
  });
  await expect(page.locator(".share-message")).toContainText(
    "JSON v2 状态已导入",
  );
  await expect(
    page.getByRole("spinbutton", { name: "单工况水流量数值" }),
  ).toHaveValue("16.5");

  await page.goto(buildShareUrl(sharedState, page.url()));
  await expect(
    page.getByRole("spinbutton", { name: "单工况水流量数值" }),
  ).toHaveValue("16.5");
  await expect(page.locator(".timeline-heading h2 small")).toContainText(
    "手动恒流扫描 · 1–25 L/min",
  );
  await page
    .getByTestId("waterway-accordion")
    .locator(".accordion-trigger")
    .click();
  await page
    .getByRole("combobox", { name: "恒流 / 水泵", exact: true })
    .selectOption("pump_80w");
  await expect(page.locator(".timeline-heading h2 small")).toContainText(
    "流量特性扫描（圆点为当前水泵平衡工作点）",
  );
});

test("transient timeline, playback speed, and independent steady state preserve the cursor", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page
    .locator(".result-mode-buttons button", { hasText: "0–1800 s 瞬态" })
    .click();
  await page.getByRole("button", { name: "720 s", exact: true }).click();
  await expect(page.locator(".time-readout")).toContainText("12:00.0");
  await expect(page.locator(".viewport-meta")).toContainText(
    "单工况 · 4.0 L/min · 12:00.0",
  );
  await expect(page.locator(".energy-summary")).toContainText("1560.00 kJ");
  await expect(page.locator(".energy-summary")).toContainText("1140.88 kJ");
  await expect(page.locator(".energy-summary")).toContainText("347.22 kJ");
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/round2-timeline.png",
    fullPage: true,
  });

  await page.getByRole("button", { name: "×60", exact: true }).click();
  await page.getByRole("button", { name: "播放", exact: true }).click();
  await page.waitForTimeout(450);
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(page.locator(".time-readout")).not.toContainText("12:00.0");
  const pausedTime = await page.locator(".time-readout").textContent();

  await page
    .locator(".result-mode-buttons button", { hasText: "独立额定稳态" })
    .click();
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(page.getByTestId("q-sweep-chart")).toBeVisible();
  await page.getByRole("button", { name: "返回瞬态回放", exact: true }).click();
  await expect(page.locator(".time-readout")).toHaveText(pausedTime ?? "");

  const chart = page.locator(".chart-wrap svg");
  await chart.scrollIntoViewIfNeeded();
  const bounds = await chart.boundingBox();
  if (!bounds) throw new Error("Chart has no bounding box.");
  await page.mouse.move(
    bounds.x + bounds.width * 0.3,
    bounds.y + bounds.height * 0.55,
  );
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + bounds.width * 0.68,
    bounds.y + bounds.height * 0.55,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(page.locator(".time-readout")).not.toHaveText(pausedTime ?? "");
  const draggedTime = await page.locator(".time-readout").textContent();
  await expect(page.locator(".viewport-meta")).toContainText(
    draggedTime?.split(" / ")[0] ?? "",
  );
});

test("A/B stays on one frame while rapid B changes resolve to the final 5.5 L/min result", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByRole("button", { name: /低 \/ 高流量 A\/B/ }).click();
  await expect(page.locator(".ab-result-card.a")).toContainText("114.6");
  await expect(page.locator(".ab-result-card.b")).toContainText("108.3");
  await expect(page.locator(".time-readout")).toContainText("30:00.0");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "screenshots/round2-ab.png", fullPage: true });

  await page.getByRole("button", { name: "中段横剖", exact: true }).click();
  await page.locator(".ab-flow-control .flow-slider").evaluate((element) => {
    const slider = element as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    for (const value of [2, 4, 6, 8, 10, 12, 5.5]) {
      setValue?.call(slider, String(value));
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await expect(page.locator(".ab-result-card.b")).toContainText("109.4");
  await expect(page.locator(".ab-result-card.a")).toContainText("114.6");
  await expect(page.locator(".time-readout")).toContainText("30:00.0");
  await expect(
    page.getByRole("button", { name: "中段横剖", exact: true }),
  ).toHaveClass(/active/);

  await page.getByRole("button", { name: "720 s", exact: true }).click();
  await expect(page.locator(".ab-result-card.a")).toContainText("94.8");
  await expect(page.locator(".ab-result-card.b")).toContainText("92.8");
  await page
    .locator(".result-mode-buttons button", { hasText: "独立额定稳态" })
    .click();
  await expect(page.locator(".ab-result-card.b")).toContainText("110.5");
  await page.getByRole("button", { name: "返回瞬态回放", exact: true }).click();
  await expect(page.locator(".ab-result-card.b")).toContainText("92.8");

  await page.getByRole("button", { name: "低 2", exact: true }).click();
  await expect(page.getByText("同流量曲线重合", { exact: true })).toBeVisible();
  await expect(page.locator(".ab-result-card.a")).toContainText("94.8");
  await expect(page.locator(".ab-result-card.b")).toContainText("94.8");
});

test("physical scaling, validation, restore, and narrow panels keep real results", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page
    .getByTestId("geometry-electrical-accordion")
    .locator(".accordion-trigger")
    .click();
  await page.locator("#stator-outer").fill("190");
  await page.getByRole("button", { name: "应用几何缩放", exact: true }).click();
  await expect(page.locator(".engineering-status.engineering")).toContainText(
    "一阶物理缩放推演",
  );
  await expect(page.locator(".hero-value")).not.toContainText("111.9");
  await expect(page.locator(".model-badge.engineering")).toHaveText(
    "一阶物理缩放推演",
  );
  await page.locator(".more-tools summary").click();
  await page.getByRole("button", { name: "一键恢复默认", exact: true }).click();
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(page.locator(".engineering-status.baseline")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "整机", exact: true }),
  ).toHaveClass(/active/);
  await expect(
    page
      .getByTestId("geometry-electrical-accordion")
      .locator(".accordion-trigger"),
  ).toHaveAttribute("aria-expanded", "false");
  await page
    .getByTestId("geometry-electrical-accordion")
    .locator(".accordion-trigger")
    .click();

  await page.locator("#stator-outer").fill("100");
  await expect(page.locator("#stator-outer-error")).toContainText(
    "外径必须大于内径",
  );
  await expect(
    page.getByRole("button", { name: "应用几何缩放", exact: true }),
  ).toBeDisabled();
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.locator("#stator-outer").fill("180");

  await page.getByRole("tab", { name: "电气 / 工况", exact: true }).click();
  await page.locator("#bus-voltage").fill("360");
  await page.getByRole("button", { name: "应用电气设定", exact: true }).click();
  await expect(page.locator(".engineering-status.engineering")).toBeVisible();
  await expect(page.locator(".hero-value")).not.toContainText("111.9");
  await page.locator(".more-tools summary").click();
  await page.getByRole("button", { name: "一键恢复默认", exact: true }).click();
  await expect(page.locator(".hero-value")).toContainText("111.9");

  await page.getByRole("button", { name: /低 \/ 高流量 A\/B/ }).click();
  await expect(page.locator(".ab-result-card.b")).toContainText("108.3");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("navigation", { name: "窄屏面板" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "读数", exact: true }).click();
  await expect(page.locator(".ab-result-card.a")).toContainText("114.6");
  await page.getByRole("button", { name: "曲线", exact: true }).click();
  await expect(page.locator(".timeline-panel")).toBeVisible();
  await expect(page.locator(".time-readout")).toContainText("30:00.0");
  await page.getByRole("button", { name: "三维", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toBeVisible();
  await expect(page.locator("canvas")).toBeAttached();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "screenshots/advanced-mobile-viewer.png",
    fullPage: true,
  });
});

test("engineering materials, coolant, waterway and pump controls drive the worker model", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByText("工程材料与工艺", { exact: false }).click();
  await page
    .getByRole("combobox", { name: "导体", exact: true })
    .selectOption("cu_t2");
  await page
    .getByRole("combobox", { name: "绕组线型", exact: true })
    .selectOption("hairpin_flat");
  await page
    .getByRole("combobox", { name: "槽绝缘 / 灌封", exact: true })
    .selectOption("epoxy_potted");
  await page.getByText("水道、冷却液与水泵", { exact: false }).click();
  await page
    .getByRole("combobox", { name: "冷却液", exact: true })
    .selectOption("dowtherm_sr1_50");
  await page
    .getByRole("combobox", { name: "水道拓扑", exact: true })
    .selectOption("axial_serpentine");
  await page
    .getByRole("combobox", { name: "恒流 / 水泵", exact: true })
    .selectOption("pump_80w");
  const operatingFlow = Number(
    await page.locator(".pump-operating-point").getAttribute("data-flow-l-min"),
  );
  await expect(page.locator(".flow-value-row > strong")).toHaveText(
    operatingFlow.toFixed(2),
  );
  await expect(
    page.locator(".flow-control .section-title-row .live-pill"),
  ).toContainText("水泵 P–Q 联立工作点");
  await page.getByText("损耗与正反馈耦合", { exact: false }).click();
  await page.getByRole("checkbox", { name: /导体电阻温漂/ }).check();
  await page.getByRole("checkbox", { name: /恒转矩退磁补流/ }).check();
  await expect(page.locator(".engineering-status.engineering")).toContainText(
    "P–Q 工作点",
  );
  await expect(page.locator(".hotspot-card")).toContainText("端部绕组热点峰值");
  await page.locator(".engineering-details-toggle").click();
  await expect(page.locator(".hydraulic-grid")).toContainText("压降");
  await expect(page.locator(".model-badge.engineering")).toBeVisible();
  const geometryAccordion = page.getByTestId("geometry-electrical-accordion");
  if (
    (await geometryAccordion
      .locator(".accordion-trigger")
      .getAttribute("aria-expanded")) !== "true"
  ) {
    await geometryAccordion.locator(".accordion-trigger").click();
  }
  await page.getByRole("tab", { name: "电气 / 工况" }).click();
  await expect(page.locator(".loss-table")).not.toContainText(
    "600 / 200 / 130 W",
  );
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/advanced-engineering.png",
    fullPage: true,
  });

  await page.locator(".flow-slider").evaluate((element) => {
    const slider = element as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setValue?.call(slider, "5.5");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(
    page.getByRole("combobox", { name: "恒流 / 水泵", exact: true }),
  ).toHaveValue("manual");
  await expect(page.locator(".viewport-meta")).toContainText("5.5 L/min");

  await page
    .getByRole("combobox", { name: "恒流 / 水泵", exact: true })
    .selectOption("pump_80w");
  const pumpFlowInput = page.getByRole("spinbutton", {
    name: "单工况水流量数值",
  });
  await expect(pumpFlowInput).toHaveAttribute("readonly", "");
  await expect(pumpFlowInput).toHaveValue(
    (await page.locator(".flow-value-row > strong").textContent())?.trim() ??
      "",
  );
  await page.locator(".flow-slider").evaluate((element) => {
    const slider = element as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setValue?.call(slider, "16.5");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(
    page.getByRole("combobox", { name: "恒流 / 水泵", exact: true }),
  ).toHaveValue("manual");
  await expect(page.locator(".viewport-meta")).toContainText("16.5 L/min");
  await expect(page.locator(".boundary-message")).toContainText(
    "水泵模式自动切回 manual",
  );
});

test("hairpin, dual axial waterways, half section, metal mode and P-Q chart stay linked", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByText("工程材料与工艺", { exact: false }).click();
  await page
    .getByRole("combobox", { name: "绕组线型", exact: true })
    .selectOption("hairpin_flat");
  await page.getByText("水道、冷却液与水泵", { exact: false }).click();
  await page
    .getByRole("combobox", { name: "水道拓扑", exact: true })
    .selectOption("axial_serpentine");
  await page
    .getByRole("combobox", { name: "并联支路", exact: true })
    .selectOption("2");
  await page
    .getByRole("combobox", { name: "恒流 / 水泵", exact: true })
    .selectOption("pump_80w");
  await expect(page.locator(".pump-operating-point")).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "screenshots/round3-pump-pq.png",
    fullPage: true,
  });
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-waterway-topology",
    "axial_serpentine",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-waterway-branches",
    "2",
  );
  await page.getByRole("button", { name: "轴向半剖", exact: true }).click();
  await expect(
    page.getByRole("button", {
      name: "当前为 120° 剖切视图 · 点击切回完整整机",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "金属态", exact: true }).click();
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-render-mode",
    "metal",
  );
  await expect(page.locator(".viewer-panel")).toHaveAttribute(
    "data-radial-thermal",
    "false",
  );
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "screenshots/round3-hairpin-axial.png",
    fullPage: true,
  });
});

test("mission aging, selected-node warnings, S1 map, envelope and dual color scale", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByText("损耗与正反馈耦合", { exact: false }).click();
  await page
    .getByRole("combobox", { name: "1800 s 任务剖面", exact: true })
    .selectOption("evtol_mission");
  await page
    .locator(".result-mode-buttons button", { hasText: "0–1800 s 瞬态" })
    .click();
  await expect(page.locator(".energy-summary")).toContainText("寿命消耗");
  await page.locator(".engineering-details-toggle").click();
  await page.locator(".part-row").filter({ hasText: "永磁体" }).click();
  await expect(page.locator(".timeline-panel h2")).toContainText(
    "永磁体温升曲线",
  );
  await expect(page.locator(".warning-label")).toContainText(
    "红线 150 ℃ 在聚焦范围外",
  );
  await page
    .getByRole("button", { name: "显示红线全量程", exact: true })
    .click();
  await expect(page.locator(".warning-label")).toContainText("退磁红线");
  await page.getByRole("tab", { name: "S1 外特性 Map", exact: true }).click();
  await expect(page.locator(".s1-map-wrap")).toBeVisible();
  await expect(page.locator(".s1-table")).toContainText("限制");
  await page.getByRole("tab", { name: "工程初筛", exact: true }).click();
  await expect(page.locator(".envelope-cards")).toContainText("达标最小流量");
  await expect(page.locator(".envelope-cards")).toContainText("LOC 断水生存");
  await page.locator(".results-panel").evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "screenshots/round3-envelope.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "25–180 ℃", exact: true }).click();
  await expect(page.locator(".viewport-legend-ticks")).toContainText("180");
  await page
    .getByRole("button", { name: "查看物性来源与适用边界", exact: true })
    .click();
  await expect(page.locator(".thermal-network")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/round3-engineering-workbench.png",
    fullPage: true,
  });
});

test("cross-scheme A/B presets, calibration and share URL work together", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByText("台架实测温升反向标定", { exact: false }).click();
  await page
    .getByRole("button", { name: "一键反标定并应用", exact: true })
    .click();
  await expect(page.getByTestId("calibration-accordion")).toContainText(
    "反标定收敛",
  );
  await page.getByRole("button", { name: "清除标定", exact: true }).click();
  await page.getByRole("button", { name: /低 \/ 高流量 A\/B/ }).click();
  await page.getByRole("button", { name: "跨方案 A/B", exact: true }).click();
  await page
    .getByRole("button", { name: "纯水 vs 乙二醇", exact: true })
    .click();
  await expect(page.locator(".ab-result-card.a")).toContainText("4.0 L/min");
  await expect(page.locator(".ab-result-card.a")).toContainText("110.7");
  await expect(page.locator(".ab-result-card.b .ab-card-flow")).toContainText(
    "4.0 L/min",
  );
  await expect(page.locator(".ab-result-card.b")).not.toContainText("108.3");
  await expect(page.locator(".model-badge.engineering")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "screenshots/round3-cross-scheme.png",
    fullPage: true,
  });
  await page.locator(".more-tools summary").click();
  await page.getByRole("button", { name: "复制复现链接", exact: true }).click();
  await expect(page.locator(".share-message")).toContainText("复现链接已复制");

  await page
    .locator(".experiment-mode-control button")
    .filter({ hasText: "单工况" })
    .click();
  await page.getByText("水道、冷却液与水泵", { exact: false }).click();
  await expect(
    page.getByRole("combobox", { name: "冷却液", exact: true }),
  ).toHaveValue("water");
});

test("synchronous fallback still produces valid results when Worker is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "Worker", {
      configurable: true,
      value: undefined,
    });
  });
  await page.goto("/");
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await expect(
    page.getByText("同步回退求解 · Worker 不可用", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /低 \/ 高流量 A\/B/ }).click();
  await expect(page.locator(".ab-result-card.a")).toContainText("114.6");
  await expect(page.locator(".ab-result-card.b")).toContainText("108.3");
});

test("numeric results remain usable when WebGL is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });
  });
  await page.goto("/");
  await expect(
    page.getByText(
      "当前浏览器无法创建 WebGL 三维场景。参数与温度读数仍可使用。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.locator(".hero-value")).toContainText("111.9");
  await page.getByRole("button", { name: /低 \/ 高流量 A\/B/ }).click();
  await expect(page.locator(".ab-result-card.a")).toContainText("114.6");
  await expect(page.locator(".ab-result-card.b")).toContainText("108.3");
});
