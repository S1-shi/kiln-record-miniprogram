const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const MINIPROGRAM_DIR = path.join(ROOT, "miniprogram");
const CLOUD_DIR = path.join(ROOT, "cloudfunctions", "productionService");
const SHARED_DIR = path.join(ROOT, "shared");

function walkFiles(dir, predicate = () => true) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function verifySharedSync() {
  const srcFiles = fs.readdirSync(SHARED_DIR).filter((f) => f.endsWith(".js")).sort();
  assert(srcFiles.length >= 4, "shared/ 至少应包含 4 个核心模块");

  for (const targetBase of [
    path.join(MINIPROGRAM_DIR, "shared"),
    path.join(CLOUD_DIR, "shared"),
  ]) {
    const targetFiles = fs.readdirSync(targetBase).filter((f) => f.endsWith(".js")).sort();
    assert.deepStrictEqual(
      targetFiles,
      srcFiles,
      `共享目录文件列表不一致: ${path.relative(ROOT, targetBase)}`
    );
    for (const file of srcFiles) {
      const a = fs.readFileSync(path.join(SHARED_DIR, file), "utf8");
      const b = fs.readFileSync(path.join(targetBase, file), "utf8");
      assert.strictEqual(
        a,
        b,
        `共享模块内容未同步: ${path.relative(ROOT, path.join(targetBase, file))}`
      );
    }
  }
  console.log(`[PASS] shared/ 单一真相源三端字节级一致 (${srcFiles.length} 个模块)`);
}

function verifyRequireBoundaries() {
  const scopes = [
    { name: "shared", root: SHARED_DIR },
    { name: "miniprogram", root: MINIPROGRAM_DIR },
    { name: "cloudfunctions/productionService", root: CLOUD_DIR },
  ];

  const reqRegex = /\brequire\(\s*["']([^"']+)["']\s*\)/g;
  let checkedCount = 0;

  for (const scope of scopes) {
    const jsFiles = walkFiles(scope.root, (f) => f.endsWith(".js"));
    for (const file of jsFiles) {
      const code = fs.readFileSync(file, "utf8");
      let match;
      while ((match = reqRegex.exec(code)) !== null) {
        const spec = match[1];
        if (!spec.startsWith(".")) continue;
        checkedCount++;
        const resolvedBase = path.resolve(path.dirname(file), spec);
        const relToScope = path.relative(scope.root, resolvedBase);
        assert(
          !relToScope.startsWith("..") && !path.isAbsolute(relToScope),
          `越界引用 (${scope.name}): ${path.relative(ROOT, file)} -> ${spec}`
        );

        const candidates = [
          resolvedBase,
          `${resolvedBase}.js`,
          path.join(resolvedBase, "index.js"),
        ];
        assert(
          candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile()),
          `无法解析模块引用: ${path.relative(ROOT, file)} -> ${spec}`
        );
      }
    }
  }
  console.log(`[PASS] 模块导入路径与打包边界校验通过 (${checkedCount} 处相对引用)`);
}

function verifyMiniProgramConfigsAndTemplates() {
  const jsonFiles = walkFiles(ROOT, (f) => f.endsWith(".json"));
  for (const jf of jsonFiles) {
    JSON.parse(fs.readFileSync(jf, "utf8"));
  }

  const appJson = JSON.parse(fs.readFileSync(path.join(MINIPROGRAM_DIR, "app.json"), "utf8"));
  for (const page of appJson.pages) {
    for (const ext of [".js", ".json", ".wxml", ".wxss"]) {
      const p = path.join(MINIPROGRAM_DIR, `${page}${ext}`);
      assert(fs.existsSync(p), `页面文件缺失: ${path.relative(ROOT, p)}`);
    }
  }
  for (const tab of appJson.tabBar.list) {
    assert(fs.existsSync(path.join(MINIPROGRAM_DIR, tab.iconPath)), `图标缺失: ${tab.iconPath}`);
    assert(fs.existsSync(path.join(MINIPROGRAM_DIR, tab.selectedIconPath)), `图标缺失: ${tab.selectedIconPath}`);
  }

  const builtinTags = new Set([
    "view", "text", "button", "input", "textarea", "picker", "scroll-view",
    "switch", "block", "image", "page-meta", "navigator", "icon", "label", "form",
  ]);

  const unitJsonFiles = walkFiles(
    MINIPROGRAM_DIR,
    (f) => f.endsWith("index.json") && (f.includes(`${path.sep}pages${path.sep}`) || f.includes(`${path.sep}components${path.sep}`))
  );

  for (const jf of unitJsonFiles) {
    const dir = path.dirname(jf);
    const cfg = JSON.parse(fs.readFileSync(jf, "utf8"));
    const using = cfg.usingComponents || {};

    for (const [tag, compRel] of Object.entries(using)) {
      const compBase = path.resolve(dir, compRel);
      for (const ext of [".js", ".json", ".wxml", ".wxss"]) {
        assert(
          fs.existsSync(`${compBase}${ext}`),
          `${path.relative(ROOT, jf)} 引用的组件 ${tag} 缺少文件: ${compRel}${ext}`
        );
      }
    }

    const wxml = fs.readFileSync(path.join(dir, "index.wxml"), "utf8");
    const tagRegex = /<([a-z][a-z0-9-]*)\b/g;
    const usedCustomTags = new Set();
    let m;
    while ((m = tagRegex.exec(wxml)) !== null) {
      const tag = m[1];
      if (!builtinTags.has(tag)) usedCustomTags.add(tag);
    }

    for (const tag of usedCustomTags) {
      assert(
        Object.prototype.hasOwnProperty.call(using, tag),
        `${path.relative(ROOT, path.join(dir, "index.wxml"))} 使用了未注册组件 <${tag}>`
      );
    }
    for (const declaredTag of Object.keys(using)) {
      assert(
        usedCustomTags.has(declaredTag),
        `${path.relative(ROOT, jf)} 声明了未使用的组件 "${declaredTag}"`
      );
    }
  }
  console.log(`[PASS] 小程序 JSON 配置与 WXML 组件双向绑定校验通过 (${unitJsonFiles.length} 个单元)`);
}

async function verifyDomainAndPluginBehavior() {
  const storageMap = new Map();
  let lastSwitchedUrl = "";
  const appInstance = { globalData: { env: "", mode: "local", pendingRecordIntent: null } };

  global.getApp = () => appInstance;
  global.wx = {
    getStorageSync: (k) => (storageMap.has(k) ? JSON.parse(JSON.stringify(storageMap.get(k))) : ""),
    setStorageSync: (k, v) => storageMap.set(k, JSON.parse(JSON.stringify(v))),
    switchTab: ({ url }) => {
      lastSwitchedUrl = url;
    },
  };

  const { COLLECTIONS } = require("../miniprogram/shared/constants");
  const { inferEast8BizDateAndShift, composeBizDateTime } = require("../miniprogram/shared/date");
  const { buildReportCsv } = require("../miniprogram/shared/reportCalc");
  const localAdapter = require("../miniprogram/core/storage/localAdapter");
  const { registerBuiltinPlugins, registry } = require("../miniprogram/plugins/index");
  const { buildDailyActivities } = require("../miniprogram/utils/activityFeed");
  const { navigateToRecord, consumeRecordIntent } = require("../miniprogram/core/navigationIntent");

  // 1. 日期工具验证
  assert.strictEqual(composeBizDateTime("2026-12-05", "09:30"), "2026-12-05 09:30:00");
  assert.strictEqual(composeBizDateTime("2026-12-31", "00:00"), "2027-01-01 00:00:00");
  assert.strictEqual(composeBizDateTime("2026-12-05", "07:59"), "2026-12-06 07:59:00");
  const nightCheck = inferEast8BizDateAndShift(Date.parse("2026-12-05T03:00:00+08:00"));
  assert.deepStrictEqual(nightCheck, { bizDate: "2026-12-04", shift: "night" });

  // 2. 本地驱动与领域规则端到端验证
  const seed = localAdapter.resetDemoData();
  const bizDate = seed.outputs[0].bizDate;
  const initialReport = await localAdapter.getDailyReport(bizDate);
  assert(initialReport.grandTotalWeightKg > 0, "种子数据总产量应大于 0");
  assert.strictEqual(initialReport.grandTotalGasM3, 7389);

  // 停炉窑炉录产量自动开炉 + 写入标准事件文案
  const outDoc = await localAdapter.addOutputRecord({
    bizDate,
    shift: "day",
    leaderName: "阳长发",
    furnaceCode: "F2",
    productCode: "KO-7",
    weightKg: 680,
    recordedAt: `${bizDate} 10:00:00`,
  });
  assert(outDoc.runId, "停炉窑炉录产量后应自动创建批次 runId");
  const afterOutReport = await localAdapter.getDailyReport(bizDate);
  const f2 = afterOutReport.furnaceReports.find((f) => f.furnaceCode === "F2");
  assert.strictEqual(f2.status, "running");
  assert.strictEqual(f2.currentProduct, "KO-7");
  assert(
    f2.events.some((e) => e.detail === "录入产量自动切换至 KO-7"),
    "本地驱动应与云端保持完全一致的自动开炉事件文案"
  );

  // 基础字典软删除与重新激活验证
  const masterBefore = await localAdapter.getMasterData();
  const targetProd = masterBefore.products[0];
  await localAdapter.manageMasterData({ entity: "product", op: "remove", id: targetProd._id });
  const masterAfterRemove = await localAdapter.getMasterData();
  assert(
    !masterAfterRemove.products.some((p) => p._id === targetProd._id),
    "软删除后产品不应出现在有效字典列表中"
  );
  const rawDb = global.wx.getStorageSync("kiln_tracker_local_db_v1");
  const rawProd = rawDb.products.find((p) => p._id === targetProd._id);
  assert(rawProd && rawProd.active === false, "本地移除产品应与云端一致采用 active: false 软删除");

  const reactivated = await localAdapter.manageMasterData({
    entity: "product",
    op: "add",
    item: { code: targetProd.code },
  });
  assert.strictEqual(reactivated._id, targetProd._id, "重新添加同名已隐藏产品应原位激活");

  // 窑炉同样支持软删除，并保留历史报表
  const createdFurnace = await localAdapter.manageMasterData({ entity: "furnace", op: "add", item: { name: "6号炉" } });
  assert((await localAdapter.getMasterData()).furnaces.some((f) => f.name === "6号炉"));
  await localAdapter.manageMasterData({ entity: "furnace", op: "remove", id: createdFurnace._id });
  const masterAfterFurnaceRemove = await localAdapter.getMasterData();
  assert(!masterAfterFurnaceRemove.furnaces.some((f) => f._id === createdFurnace._id));
  assert(
    !(await localAdapter.getDailyReport(bizDate)).furnaceReports.some((f) => f.furnaceCode === createdFurnace.code),
    "移除且没有当天数据的窑炉不应出现在日报中"
  );
  const rawFurnaceDb = global.wx.getStorageSync("kiln_tracker_local_db_v1");
  const rawFurnace = rawFurnaceDb.furnaces.find((f) => f._id === createdFurnace._id);
  assert(rawFurnace && rawFurnace.active === false, "移除窑炉应与产品一致采用 active: false 软删除");
  const reactivatedFurnace = await localAdapter.manageMasterData({
    entity: "furnace",
    op: "add",
    item: { name: createdFurnace.name },
  });
  assert.strictEqual(reactivatedFurnace._id, createdFurnace._id, "重新添加同名窑炉应原位激活");
  const runningFurnace = (await localAdapter.getMasterData()).furnaces.find((f) => f.code === "F1");
  await assert.rejects(
    () => localAdapter.manageMasterData({ entity: "furnace", op: "remove", id: runningFurnace._id }),
    /运行中的窑炉不能移除/
  );

  // 非法删除集合拦截
  await assert.rejects(
    () => localAdapter.deleteRecord(COLLECTIONS.FURNACES, "f_1"),
    /无效的删除目标/
  );

  // CSV 导出校验
  const dailyCsv = buildReportCsv(afterOutReport, "daily");
  assert(dailyCsv.csvContent.includes("白班合计(kg)") && dailyCsv.csvContent.includes("工艺事件与备注"));

  // 3. 插件注册中心热插拔与扩展钩子验证
  registerBuiltinPlugins();
  assert.strictEqual(registry.listEnabled().length, 4);
  assert.strictEqual(registry.listReportTabs().length, 4);
  assert.strictEqual(registry.listFurnaceQuickActions().length, 2);

  const allActivities = buildDailyActivities(afterOutReport, registry.listEnabled());
  assert(allActivities.some((a) => a.category === "temp"), "启用状态下应包含炉温动态");

  registry.setEnabled("temp", false);
  assert.strictEqual(registry.listFurnaceQuickActions().length, 1);
  assert.strictEqual(registry.listReportTabs().length, 3);
  const withoutTempActivities = buildDailyActivities(afterOutReport, registry.listEnabled());
  assert(!withoutTempActivities.some((a) => a.category === "temp"), "关闭炉温插件后动态流应自动排除炉温项");
  registry.setEnabled("temp", true);

  // 4. 跨页导航意图收口验证
  navigateToRecord({ pluginId: "temp", furnaceCode: "F3", bizDate });
  assert.strictEqual(lastSwitchedUrl, "/pages/record/index");
  const consumed = consumeRecordIntent();
  assert.deepStrictEqual(consumed, { pluginId: "temp", furnaceCode: "F3", bizDate });
  assert.strictEqual(consumeRecordIntent(), null, "意图消费后应立即清空");

  console.log("[PASS] 领域规则、双端一致性语义、插件热插拔与导航意图单测全部通过");
}

(async () => {
  verifySharedSync();
  verifyRequireBoundaries();
  verifyMiniProgramConfigsAndTemplates();
  const actualNow = Date.now;
  Date.now = () => Date.parse("2026-12-07T10:30:00+08:00");
  try {
    await verifyDomainAndPluginBehavior();
    await require("./verify-features")();
    await require("./verify-cloud").verifyProductionService();
    await require("./verify-ui").verifyMiniProgramRuntime();
  } finally {
    Date.now = actualNow;
  }
  console.log("\nALL CHECKS PASSED.");
})().catch((err) => {
  console.error("\n[FAIL]", err && err.stack ? err.stack : err);
  process.exit(1);
});
