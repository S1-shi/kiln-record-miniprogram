"use strict";

/**
 * 验收测试：把业务方会核对的东西写成断言。
 *
 * 这里不关心实现怎么走，只关心"报表上的数字对不对、导出的文件能不能直接用"。
 * 每条用例对应一条可以写进验收单的规则。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const {
  buildDailyReport,
  generateDailyCsv,
  buildRecordHints,
  buildReportCsv,
} = require("../../shared/reportCalc");
const { BIZ_DATE, furnace, run, output, energy } = require("../helpers/fixtures");

const ACTOR = { role: "admin", canManage: true, canWrite: true, openId: "u-admin" };

function buildScenario() {
  const furnaces = [
    furnace({ _id: "F1", code: "F1", name: "1号炉", sortOrder: 1, status: "running", currentProduct: "奶黄", currentRunId: "run1" }),
    furnace({ _id: "F2", code: "F2", name: "2号炉", sortOrder: 2, status: "running", currentProduct: "H-106", currentRunId: "run2" }),
    furnace({ _id: "F3", code: "F3", name: "3号炉", sortOrder: 3, status: "stopped", currentProduct: "", currentRunId: "" }),
  ];
  const runs = [
    run({ _id: "run1", furnaceCode: "F1", productCode: "奶黄", startDate: "2026-12-10", startTime: "2026-12-10 08:00:00", initialWeightKg: 500 }),
    run({ _id: "run2", furnaceCode: "F2", productCode: "H-106", startDate: BIZ_DATE, startTime: `${BIZ_DATE} 08:00:00`, initialWeightKg: 0 }),
  ];
  const outputs = [
    output({ _id: "o1", runId: "run1", furnaceCode: "F1", furnaceName: "1号炉", shift: "day", weightKg: 100, recordedAt: `${BIZ_DATE} 09:00:00`, createdAtMs: 1 }),
    output({ _id: "o2", runId: "run1", furnaceCode: "F1", furnaceName: "1号炉", shift: "day", weightKg: 200, recordedAt: `${BIZ_DATE} 10:00:00`, createdAtMs: 2 }),
    output({ _id: "o3", runId: "run1", furnaceCode: "F1", furnaceName: "1号炉", shift: "mid", weightKg: 300, recordedAt: `${BIZ_DATE} 17:00:00`, createdAtMs: 3 }),
    output({ _id: "o4", runId: "run2", furnaceCode: "F2", furnaceName: "2号炉", shift: "night", weightKg: 400, recordedAt: `${BIZ_DATE} 23:30:00`, createdAtMs: 4 }),
  ];
  const energies = [
    energy({ _id: `${BIZ_DATE}_day`, shift: "day", gasM3: 2435 }),
    energy({ _id: `${BIZ_DATE}_mid`, shift: "mid", gasM3: 2580 }),
    energy({ _id: `${BIZ_DATE}_night`, shift: "night", gasM3: 2374 }),
  ];
  return { furnaces, runs, outputs, energies };
}

function makeReport(overrides = {}) {
  const { furnaces, runs, outputs, energies } = buildScenario();
  return buildDailyReport({
    bizDate: BIZ_DATE,
    currentBizDate: BIZ_DATE,
    actor: ACTOR,
    furnaces,
    runs,
    outputs,
    energies,
    temperatures: [],
    events: [],
    ...overrides,
  });
}

describe("产量恒等式", () => {
  test("班次合计、窑炉合计、全厂总计三者相等", () => {
    const report = makeReport();
    const byShift = report.shiftSummaries.reduce((sum, row) => sum + row.totalWeightKg, 0);
    const byFurnace = report.furnaceReports.reduce((sum, row) => sum + row.totalWeightKg, 0);

    assert.equal(report.grandTotalWeightKg, 1000);
    assert.equal(byShift, report.grandTotalWeightKg);
    assert.equal(byFurnace, report.grandTotalWeightKg);
  });

  test("各班次产量按班次归集", () => {
    const report = makeReport();
    const gas = Object.fromEntries(report.shiftSummaries.map((row) => [row.code, row.totalWeightKg]));
    assert.deepEqual(gas, { day: 300, mid: 300, night: 400 });
  });

  test("天然气合计等于各班次之和", () => {
    const report = makeReport();
    assert.equal(report.grandTotalGasM3, 2435 + 2580 + 2374);
    assert.deepEqual(report.shiftSummaries.map((row) => row.gasM3), [2435, 2580, 2374]);
  });

  test("停炉窑炉出现在报表中但不计产量", () => {
    const report = makeReport();
    const f3 = report.furnaceReports.find((row) => row.furnaceCode === "F3");

    assert.equal(f3.status, "stopped");
    assert.equal(f3.totalWeightKg, 0);
    assert.deepEqual(f3.shifts.map((row) => row.totalWeightKg), [0, 0, 0]);
    assert.deepEqual(f3.productsToday, []);
  });
});

describe("跨天批次统计", () => {
  test("累计产量包含初始重量，天数含首尾", () => {
    const report = makeReport();
    const summary = report.runSummaries.find((row) => row.runId === "run1");

    assert.equal(summary.days, 5);
    assert.equal(summary.totalWeightKg, 1100, "500 初始 + 600 本批产量");
    assert.equal(summary.status, "active");
    assert.equal(summary.summaryText, "奶黄 12-10～12-14 共计5天 1100 kg");
  });

  test("当天开的批次天数为 1", () => {
    const report = makeReport();
    const summary = report.runSummaries.find((row) => row.runId === "run2");
    assert.equal(summary.days, 1);
    assert.equal(summary.summaryText, "H-106 12-14～12-14 共计1天 400 kg");
  });

  test("历史日期的炉况按当天批次回算，而不是用今天的炉况", () => {
    const report = buildDailyReport({
      bizDate: "2026-12-13",
      currentBizDate: "2026-12-14",
      actor: ACTOR,
      furnaces: [furnace({ _id: "F1", code: "F1", status: "running", currentProduct: "H-106", currentRunId: "run2" })],
      runs: [run({
        _id: "run1", furnaceCode: "F1", productCode: "奶黄", status: "finished",
        startDate: "2026-12-12", startTime: "2026-12-12 08:00:00",
        endDate: "2026-12-13", endTime: "2026-12-13 18:00:00",
      })],
      outputs: [],
    });

    const row = report.furnaceReports[0];
    assert.equal(row.status, "stopped");
    assert.equal(row.currentProduct, "");
    assert.equal(row.currentRunId, "");
    assert.equal(row.stateVersion, 0);
  });
});

describe("CSV 导出", () => {
  test("燃气缺报与零用量分开标记，并保留全厂总计行的列名", () => {
    const report = buildDailyReport({
      ...buildScenario(), bizDate: BIZ_DATE, energies: [energy({ shift: "day", gasM3: 0 })],
    });
    const lines = generateDailyCsv(report).split("\r\n");
    assert.equal(lines.filter(line => line.endsWith(",未录入")).length, 2);
    assert.ok(lines.some(line => line.includes("气耗未齐")));
    assert.ok(lines.includes("全厂总计,,,1000,0"));
  });

  test("日报 CSV 的合计与报表一致", () => {
    const report = makeReport();
    const lines = generateDailyCsv(report).replace(/^\uFEFF/, "").split("\r\n");

    assert.equal(lines[0], `产量统计表 ${BIZ_DATE}`);
    assert.ok(lines.includes("全厂总计,,,1000,7389"), "全厂总计行应为 1000 kg / 7389 m³");
  });

  test("日报 CSV 保留班次明细与窑炉合计", () => {
    const report = makeReport();
    const lines = generateDailyCsv(report).replace(/^\uFEFF/, "").split("\r\n");
    const furnaceRow = lines.find((line) => line.startsWith("1号炉,"));

    assert.ok(furnaceRow.startsWith("1号炉,运行中,奶黄,"));
    assert.ok(furnaceRow.includes("100 / 200"), "白班明细应按录入顺序拼接");
    assert.ok(furnaceRow.endsWith("600,"), "窑炉日合计应为 600");
  });

  test("CSV 带 BOM 且使用 CRLF，便于 Excel 直接打开", () => {
    const csv = generateDailyCsv(makeReport());
    assert.equal(csv.charCodeAt(0), 0xfeff);
    assert.ok(csv.includes("\r\n"));
  });

  test("导出文件名包含生产日期", () => {
    const daily = buildReportCsv(makeReport(), "daily");
    assert.equal(daily.fileName, `产量统计表_${BIZ_DATE}.csv`);

    const temp = buildReportCsv({ ...makeReport(), temperatures: [] }, "temperature");
    assert.equal(temp.fileName, `炉温巡检记录_${BIZ_DATE}.csv`);
  });
});

describe("录入提示", () => {
  test("同一窑炉的班次明细按时间排序，并保留删除权限标记", () => {
    const outputs = [
      output({ _id: "b", recordedAt: `${BIZ_DATE} 10:00:00`, createdAtMs: 2 }),
      output({ _id: "a", recordedAt: `${BIZ_DATE} 09:00:00`, createdAtMs: 1 }),
    ];
    const hints = buildRecordHints({ outputs, energies: [energy()], actor: ACTOR });

    const f1 = hints.furnaceReports.find((row) => row.furnaceCode === "F1");
    const dayShift = f1.shifts.find((row) => row.shortName === "白");

    assert.deepEqual(dayShift.items.map((item) => item._id), ["a", "b"]);
    assert.equal(dayShift.items[0].canDelete, true);
  });

  test("已填写燃气的班次标记 hasEnergy 并带上版本号", () => {
    const hints = buildRecordHints({ outputs: [], energies: [energy()], actor: ACTOR });
    const daySummary = hints.shiftSummaries.find((row) => row.code === "day");

    assert.equal(daySummary.hasEnergy, true);
    assert.equal(daySummary.gasM3, 2435);
    assert.equal(daySummary.energyRevision, `${BIZ_DATE}_day:1`);
  });

  test("未填写燃气的班次标记为未录入", () => {
    const hints = buildRecordHints({ outputs: [], energies: [], actor: ACTOR });
    for (const row of hints.shiftSummaries) {
      assert.equal(row.hasEnergy, false);
      assert.equal(row.gasM3, 0);
      assert.equal(row.energyRevision, null);
    }
  });
});
