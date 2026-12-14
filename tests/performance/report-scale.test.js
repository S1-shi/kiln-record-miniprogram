"use strict";

/**
 * 性能测试：只测纯计算部分在真实数据量级下的耗时。
 *
 * 页面帧率、首屏时间不在这里测——那需要真机性能面板。
 * 阈值取得很宽松，目的是拦住"不小心写成 O(n²)"这类量级退化，而不是卡具体毫秒数。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");

const { buildDailyReport, generateDailyCsv } = require("../../shared/reportCalc");
const { findRunAt } = require("../../shared/recordData");
const { BIZ_DATE, furnace, run, manyOutputs } = require("../helpers/fixtures");

function measure(fn) {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

function assertWithin(ms, limit, label) {
  assert.ok(ms < limit, `${label} 耗时 ${ms.toFixed(1)}ms，超过上限 ${limit}ms`);
}

function buildScenario(outputCount) {
  const furnaces = Array.from({ length: 5 }, (_, index) => furnace({
    _id: `F${index + 1}`,
    code: `F${index + 1}`,
    name: `${index + 1}号炉`,
    sortOrder: index + 1,
    currentProduct: "奶黄",
    currentRunId: `run_${index + 1}`,
  }));
  const runs = Array.from({ length: 5 }, (_, index) => run({
    _id: `run_${index + 1}`,
    furnaceCode: `F${index + 1}`,
    startDate: "2026-12-01",
    startTime: "2026-12-01 08:00:00",
  }));
  return { furnaces, runs, outputs: manyOutputs(outputCount) };
}

describe("日报计算规模", () => {
  test("1000 条产量记录", () => {
    const { furnaces, runs, outputs } = buildScenario(1000);
    const { value, ms } = measure(() => buildDailyReport({
      bizDate: BIZ_DATE, currentBizDate: BIZ_DATE, furnaces, runs, outputs,
    }));

    assert.ok(value.grandTotalWeightKg > 0, "计时前应先确认结果有效");
    assertWithin(ms, 800, "1000 条");
  });

  test("5000 条产量记录（约一个月的量）", () => {
    const { furnaces, runs, outputs } = buildScenario(5000);
    const { value, ms } = measure(() => buildDailyReport({
      bizDate: BIZ_DATE, currentBizDate: BIZ_DATE, furnaces, runs, outputs,
    }));

    assert.ok(value.grandTotalWeightKg > 0);
    assertWithin(ms, 4000, "5000 条");
  });
});

describe("CSV 导出规模", () => {
  test("200 台窑炉的日报导出", () => {
    const furnaces = Array.from({ length: 200 }, (_, index) => furnace({
      _id: `F${index + 1}`,
      code: `F${index + 1}`,
      name: `${index + 1}号炉`,
      sortOrder: index + 1,
      status: "stopped",
      currentProduct: "",
      currentRunId: "",
    }));

    const report = buildDailyReport({ bizDate: BIZ_DATE, currentBizDate: BIZ_DATE, furnaces });
    const { value, ms } = measure(() => generateDailyCsv(report));

    assert.ok(value.includes("全厂总计"));
    assertWithin(ms, 800, "200 台窑炉 CSV");
  });
});

describe("批次回溯规模", () => {
  test("500 个历史批次中定位一次录入", () => {
    const runs = Array.from({ length: 500 }, (_, index) => ({
      _id: `r${index}`,
      furnaceCode: "F1",
      productCode: `P${index}`,
      startDate: "2026-12-01",
      startTime: "2026-12-01 08:00:00",
      endDate: "2026-12-31",
      endTime: "2026-12-31 08:00:00",
      status: "finished",
    }));

    const { value, ms } = measure(() => findRunAt(
      runs, { code: "F1", currentRunId: "" }, BIZ_DATE, `${BIZ_DATE} 10:00:00`, "P499"
    ));

    assert.equal(value.productCode, "P499");
    assertWithin(ms, 100, "500 个批次");
  });
});
