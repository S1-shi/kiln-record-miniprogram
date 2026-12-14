"use strict";

/**
 * 安全测试：CSV 公式注入。
 *
 * 报表导出会被同事用 Excel 打开。若单元格内容以 = + - @ 开头，Excel 会把它
 * 当作公式执行；产量备注、产品型号这些字段是用户可控的，因此必须在导出时中和。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const {
  escapeCsvCell,
  buildDailyReport,
  generateDailyCsv,
} = require("../../shared/reportCalc");
const { BIZ_DATE, furnace, run, output } = require("../helpers/fixtures");

describe("单元格中和", () => {
  test("以 = + - @ 开头的文本被加上单引号前缀", () => {
    assert.equal(escapeCsvCell("=1+1"), "'=1+1");
    assert.equal(escapeCsvCell("+1"), "'+1");
    assert.equal(escapeCsvCell("-1"), "'-1");
    assert.equal(escapeCsvCell("@SUM(A1)"), "'@SUM(A1)");
  });

  test("数字保持数值形态", () => {
    assert.equal(escapeCsvCell(-12.5), "-12.5");
    assert.equal(escapeCsvCell(0), "0");
  });

  test("普通文本与型号不受影响", () => {
    assert.equal(escapeCsvCell("奶黄"), "奶黄");
    assert.equal(escapeCsvCell("H-106"), "H-106");
  });
});

describe("导出链路", () => {
  test("恶意产品型号在日报 CSV 中不会成为公式", () => {
    const payload = '=HYPERLINK("http://evil.example","点我")';
    const report = buildDailyReport({
      bizDate: BIZ_DATE,
      currentBizDate: BIZ_DATE,
      furnaces: [furnace({ _id: "F1", code: "F1", currentRunId: "run1", currentProduct: payload })],
      runs: [run({
        _id: "run1", furnaceCode: "F1", productCode: payload,
        startDate: BIZ_DATE, startTime: `${BIZ_DATE} 08:00:00`,
      })],
      outputs: [output({ _id: "o1", runId: "run1", productCode: payload, weightKg: 10 })],
    });

    const csv = generateDailyCsv(report);
    assert.equal(csv.includes('"=HYPERLINK'), false, "不得出现以公式开头的单元格");
    assert.ok(csv.includes("'=HYPERLINK"), "应以单引号前缀中和公式");
  });

  test("恶意备注不会破坏 CSV 结构", () => {
    const report = buildDailyReport({
      bizDate: BIZ_DATE,
      currentBizDate: BIZ_DATE,
      furnaces: [furnace({ _id: "F1", code: "F1", currentRunId: "run1" })],
      runs: [run({ _id: "run1", furnaceCode: "F1", startDate: BIZ_DATE, startTime: `${BIZ_DATE} 08:00:00` })],
      outputs: [output({
        _id: "o1",
        runId: "run1",
        note: "正常\n全厂总计,,,999999,0",
        weightKg: 10,
      })],
    });

    const lines = generateDailyCsv(report).replace(/^\uFEFF/, "").split("\r\n");
    const totals = lines.filter((line) => line.startsWith("全厂总计"));
    assert.equal(totals.length, 1, "备注里的换行不得伪造出第二行合计");
    assert.equal(totals[0], "全厂总计,,,10,0");
  });
});
