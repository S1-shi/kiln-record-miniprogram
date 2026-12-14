"use strict";

/**
 * 回归测试：报表与记录的纯逻辑规则。
 * 这些函数不碰数据库，但决定了报表数字是否正确、CSV 是否可被 Excel 正确打开。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const {
  roundNumber,
  escapeCsvCell,
  buildShiftTimeline,
  displayRecord,
} = require("../../shared/reportCalc");
const {
  uniqueBy,
  selectEnergyRecord,
  energyRevision,
  runOverlapsDate,
  findRunAt,
} = require("../../shared/recordData");

describe("roundNumber", () => {
  test("消除浮点累加误差", () => {
    assert.equal(roundNumber(0.1 + 0.2, 2), 0.3);
  });

  test("按位数四舍五入", () => {
    assert.equal(roundNumber(1234.5678, 1), 1234.6);
    assert.equal(roundNumber(2.5, 0), 3);
  });

  test("非法输入回落为 0 而不是 NaN", () => {
    assert.equal(roundNumber("abc"), 0);
    assert.equal(roundNumber(null), 0);
    assert.equal(roundNumber(undefined), 0);
  });
});

describe("escapeCsvCell", () => {
  test("普通文本原样输出", () => {
    assert.equal(escapeCsvCell("奶黄"), "奶黄");
    assert.equal(escapeCsvCell(0), "0");
  });

  test("空值输出空字符串", () => {
    assert.equal(escapeCsvCell(null), "");
    assert.equal(escapeCsvCell(undefined), "");
  });

  test("逗号、引号、换行触发加引号", () => {
    assert.equal(escapeCsvCell("a,b"), '"a,b"');
    assert.equal(escapeCsvCell('a"b'), '"a""b"');
    assert.equal(escapeCsvCell("a\nb"), '"a\nb"');
    assert.equal(escapeCsvCell("a\r\nb"), '"a\r\nb"');
  });
});

describe("buildShiftTimeline", () => {
  test("产品切换插入转料节点，来回切换各插一次", () => {
    const timeline = buildShiftTimeline([
      { _id: "a", productCode: "A", weightKg: 10, recordedAt: "2026-12-14 09:00:00" },
      { _id: "b", productCode: "B", weightKg: 20, recordedAt: "2026-12-14 10:00:00" },
      { _id: "c", productCode: "A", weightKg: 30, recordedAt: "2026-12-14 11:00:00" },
    ]);

    assert.deepEqual(timeline.map((item) => item.kind), ["weight", "switch", "weight", "switch", "weight"]);
    assert.equal(timeline[1].label, "转料 B");
    assert.equal(timeline[3].label, "转料 A");
  });

  test("产品未变化时不插入转料", () => {
    const timeline = buildShiftTimeline([
      { _id: "a", productCode: "A", weightKg: 10 },
      { _id: "b", productCode: "A", weightKg: 20 },
    ]);
    assert.deepEqual(timeline.map((item) => item.kind), ["weight", "weight"]);
  });

  test("空产品不参与比较，避免误插转料", () => {
    const timeline = buildShiftTimeline([
      { _id: "a", productCode: "", weightKg: 10 },
      { _id: "b", productCode: "A", weightKg: 20 },
    ]);
    assert.deepEqual(timeline.map((item) => item.kind), ["weight", "weight"]);
  });
});

describe("selectEnergyRecord", () => {
  const day = "2026-12-14";

  test("规范主键优先于旧随机主键", () => {
    const legacy = { _id: "eng_legacy", bizDate: day, shift: "day", gasM3: 100, updatedAt: "2026-12-14 12:00:00" };
    const canonical = { _id: `${day}_day`, bizDate: day, shift: "day", gasM3: 200, updatedAt: "2026-12-14 09:00:00" };
    assert.equal(selectEnergyRecord([legacy, canonical]).gasM3, 200);
  });

  test("没有规范主键时取最近更新", () => {
    const older = { _id: "eng_1", bizDate: day, shift: "day", gasM3: 100, updatedAt: "2026-12-14 09:00:00" };
    const newer = { _id: "eng_2", bizDate: day, shift: "day", gasM3: 300, updatedAt: "2026-12-14 18:00:00" };
    assert.equal(selectEnergyRecord([older, newer]).gasM3, 300);
  });

  test("空集合返回 null", () => {
    assert.equal(selectEnergyRecord([]), null);
  });
});

describe("energyRevision", () => {
  test("带版本号", () => {
    assert.equal(energyRevision({ _id: "x", revision: 3 }), "x:3");
  });

  test("缺少版本号按 0 处理", () => {
    assert.equal(energyRevision({ _id: "x" }), "x:0");
  });

  test("空记录返回 null", () => {
    assert.equal(energyRevision(null), null);
  });
});

describe("runOverlapsDate", () => {
  test("未结束的进行中批次覆盖其后所有日期", () => {
    const run = { startDate: "2026-12-12", endDate: "", status: "active" };
    assert.equal(runOverlapsDate(run, "2026-12-20"), true);
  });

  test("已结束批次只覆盖首尾闭区间", () => {
    const run = { startDate: "2026-12-12", endDate: "2026-12-14", status: "finished" };
    assert.equal(runOverlapsDate(run, "2026-12-14"), true);
    assert.equal(runOverlapsDate(run, "2026-12-15"), false);
    assert.equal(runOverlapsDate(run, "2026-12-11"), false);
  });

  test("缺少起始日或状态异常时不匹配", () => {
    assert.equal(runOverlapsDate({ startDate: "", endDate: "", status: "active" }, "2026-12-14"), false);
    assert.equal(runOverlapsDate({ startDate: "2026-12-12", endDate: "", status: "finished" }, "2026-12-14"), false);
  });
});

describe("findRunAt", () => {
  const runs = [
    {
      _id: "r1", furnaceCode: "F1", productCode: "A",
      startDate: "2026-12-14", startTime: "2026-12-14 08:00:00",
      endDate: "2026-12-14", endTime: "2026-12-14 16:00:00", status: "finished",
    },
    {
      _id: "r2", furnaceCode: "F1", productCode: "B",
      startDate: "2026-12-14", startTime: "2026-12-14 16:00:00",
      endDate: "", endTime: "", status: "active",
    },
  ];
  const furnace = { code: "F1", currentRunId: "r2" };

  test("按发生时间命中所在批次", () => {
    assert.equal(findRunAt(runs, furnace, "2026-12-14", "2026-12-14 10:00:00", "")._id, "r1");
    assert.equal(findRunAt(runs, furnace, "2026-12-14", "2026-12-14 20:00:00", "")._id, "r2");
  });

  test("指定产品时只在该产品批次中查找", () => {
    assert.equal(findRunAt(runs, furnace, "2026-12-14", "2026-12-14 10:00:00", "B"), null);
  });

  test("进行中批次必须是窑炉当前批次，避免回填到过期批次", () => {
    const stale = { code: "F1", currentRunId: "r_other" };
    assert.equal(findRunAt(runs, stale, "2026-12-14", "2026-12-14 20:00:00", ""), null);
  });
});

describe("uniqueBy", () => {
  test("同一业务键只保留主键最小的一条", () => {
    const rows = [
      { _id: "b", code: "F1", name: "后插入" },
      { _id: "a", code: "F1", name: "先插入" },
      { _id: "c", code: "F2", name: "2号炉" },
    ];
    const unique = uniqueBy(rows, "code");
    assert.equal(unique.length, 2);
    assert.equal(unique.find((row) => row.code === "F1").name, "先插入");
  });
});

describe("displayRecord", () => {
  const record = {
    _id: "o1",
    bizDate: "2026-12-14",
    recordedAt: "2026-12-15 02:00:00",
    operatorOpenId: "u1",
    weightKg: 10,
  };

  test("剥离录入人 OpenID，避免下发到前端", () => {
    const shown = displayRecord(record, "recordedAt", { role: "admin" });
    assert.equal("operatorOpenId" in shown, false);
    assert.equal(shown._id, "o1");
    assert.equal(shown.weightKg, 10);
  });

  test("旧夜班时间在展示时被归一化", () => {
    const legacy = { ...record, recordedAt: "2026-12-14 02:00:00" };
    assert.equal(displayRecord(legacy, "recordedAt", { role: "admin" }).recordedAt, "2026-12-15 02:00:00");
  });
});
