"use strict";

/**
 * 回归测试：小程序客户端页面状态边界、插件载荷隔离与导出防呆。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

function withMiniProgramEnv(fn) {
  const prevPage = global.Page;
  const prevWx = global.wx;
  const prevGetApp = global.getApp;
  const prevNow = Date.now;
  const storage = new Map();
  const app = { globalData: { env: "test-env", mode: "cloud", pendingRecordIntent: null } };

  Date.now = () => Date.parse("2026-12-31T02:00:00Z"); // 东八区 2026-12-31 10:00:00
  global.getApp = () => app;
  global.wx = {
    getStorageSync: (k) => (storage.has(k) ? structuredClone(storage.get(k)) : ""),
    setStorageSync: (k, v) => { storage.set(k, structuredClone(v)); },
    showLoading() {},
    hideLoading() {},
    showToast() {},
    showModal: ({ success }) => success({ confirm: true }),
    shareFileMessage() {},
    getFileSystemManager: () => ({ writeFileSync() {} }),
    env: { USER_DATA_PATH: "/tmp" },
  };

  function mountPage(relPath) {
    let definition;
    global.Page = (def) => { definition = def; };
    const resolved = require.resolve(relPath);
    delete require.cache[resolved];
    require(resolved);
    return {
      ...definition,
      data: structuredClone(definition.data),
      setData(patch) { Object.assign(this.data, patch); },
    };
  }

  return Promise.resolve()
    .then(() => fn({ mountPage, app, storage }))
    .finally(() => {
      global.Page = prevPage;
      global.wx = prevWx;
      global.getApp = prevGetApp;
      Date.now = prevNow;
    });
}

describe("录入页插件载荷与待同步展示", () => {
  test("保存燃气不携带无关炉号与产品字段，测温不携带无关班次与班组长字段", async () => {
    await withMiniProgramEnv(async ({ mountPage }) => {
      const { registerBuiltinPlugins } = require("../../miniprogram/plugins/index");
      registerBuiltinPlugins();
      const dataService = require("../../miniprogram/core/dataService");
      const orig = {
        getRecordContext: dataService.getRecordContext,
        saveEnergyRecord: dataService.saveEnergyRecord,
        addTempRecord: dataService.addTempRecord,
      };
      const calls = [];
      try {
        dataService.getRecordContext = async () => ({
          openId: "u-op1",
          canWrite: true,
          furnaces: [{ code: "F1", name: "1号炉", status: "running", currentProduct: "奶黄", stateVersion: 1 }],
          products: [{ code: "奶黄" }],
          staff: [{ name: "阳长发", defaultShift: "day" }],
          hints: { furnaceReports: [], shiftSummaries: [] },
        });
        dataService.saveEnergyRecord = async (payload) => {
          calls.push({ action: "saveEnergyRecord", payload });
          return { _id: "2026-12-31_day" };
        };
        dataService.addTempRecord = async (payload) => {
          calls.push({ action: "addTempRecord", payload });
          return { _id: "tmp_1" };
        };

        const page = mountPage("../../miniprogram/pages/record/index");
        page.onLoad();
        await page.onShow();

        await page.onPluginSubmit({
          detail: { pluginId: "energy", payload: { gasM3: 100, expectedEnergyRevision: null, note: "" } },
        });
        await page.onPluginSubmit({
          detail: { pluginId: "temp", payload: { actualTemp: "1050", statusTag: "正常", note: "" } },
        });

        const energyCall = calls.find((c) => c.action === "saveEnergyRecord");
        assert(energyCall);
        assert.equal("furnaceCode" in energyCall.payload, false, "燃气记录不应携带 furnaceCode");
        assert.equal("productCode" in energyCall.payload, false, "燃气记录不应携带 productCode");
        assert.equal(energyCall.payload.shift, "day");
        assert.equal(energyCall.payload.leaderName, "阳长发");

        const tempCall = calls.find((c) => c.action === "addTempRecord");
        assert(tempCall);
        assert.equal("shift" in tempCall.payload, false, "测温记录不应携带 shift");
        assert.equal("leaderName" in tempCall.payload, false, "测温记录不应携带 leaderName");
        assert.equal(tempCall.payload.furnaceCode, "F1");
      } finally {
        Object.assign(dataService, orig);
      }
    });
  });
});

describe("分析页与报表页边界防护", () => {
  test("分析页收到未来月份参数时自动钳制到今日，不会产生 start > end", async () => {
    await withMiniProgramEnv(async ({ mountPage }) => {
      const dataService = require("../../miniprogram/core/dataService");
      const origQuery = dataService.queryBook;
      const queries = [];
      try {
        dataService.queryBook = async (p) => {
          queries.push(p);
          return [{ start: p.start, end: p.end, total: 0, count: 0, options: [], days: [], trend: [], breakdown: [], utilization: [] }];
        };
        const page = mountPage("../../miniprogram/pages/analysis/index");
        await page.onLoad({ date: "2027-01-01" });
        assert.equal(page.data.start, "2026-12-01");
        assert.equal(page.data.end, "2026-12-31");
        assert(page.data.start <= page.data.end);
        assert.equal(queries[0].start, "2026-12-01");
        assert.equal(queries[0].end, "2026-12-31");
      } finally {
        dataService.queryBook = origQuery;
      }
    });
  });

  test("报表页在未就绪或日期不匹配时拒绝导出 Excel，看板重现时关闭过期切态弹窗", async () => {
    await withMiniProgramEnv(async ({ mountPage }) => {
      let shared = 0;
      global.wx.shareFileMessage = () => { shared++; };
      const reportPage = mountPage("../../miniprogram/pages/report/index");
      reportPage.setData({ ready: false, bizDate: "2026-12-31", report: { bizDate: "2026-12-30", furnaceReports: [], shiftSummaries: [], temperatures: [], events: [] } });
      reportPage.excel();
      assert.equal(shared, 0, "未就绪时不应触发 Excel 导出");

      reportPage.setData({ ready: true, bizDate: "2026-12-31" });
      reportPage.excel();
      assert.equal(shared, 0, "report.bizDate 与当前 bizDate 不一致时不应导出过期日报");

      const dataService = require("../../miniprogram/core/dataService");
      const origDash = dataService.getDashboard;
      try {
        dataService.getDashboard = async () => ({
          report: { bizDate: "2026-12-31", furnaceReports: [], shiftSummaries: [] },
          products: [],
          canWrite: true,
        });
        const dashboard = mountPage("../../miniprogram/pages/dashboard/index");
        dashboard.onLoad();
        dashboard.setData({ switchVisible: true, switchTarget: { furnaceCode: "F1", stateVersion: 0 } });
        await dashboard.onShow();
        assert.equal(dashboard.data.switchVisible, false, "页面重新显示时应关闭残留切态弹窗避免过期炉况提交");
      } finally {
        dataService.getDashboard = origDash;
      }
    });
  });
});
