"use strict";

/**
 * 回归测试：生产日与班次的边界。
 *
 * 这套规则决定了"一条产量算到哪一天、哪个班"，历史上最容易出错的地方。
 * 所有用例都不依赖跑测试时的真实时区或当前时间。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const date = require("../../shared/date");

/** 用本地时间构造 Date，避免测试服务器时区影响 getHours()。 */
function localDate(hours, minutes = 0, day = 14, month = 11) {
  return new Date(2026, month, day, hours, minutes, 0, 0);
}

describe("inferBizDateAndShift（本地时区）", () => {
  test("08:00 起算白班", () => {
    assert.deepEqual(date.inferBizDateAndShift(localDate(8, 0)), { bizDate: "2026-12-14", shift: "day" });
  });

  test("07:59 仍属前一日夜班", () => {
    assert.deepEqual(date.inferBizDateAndShift(localDate(7, 59)), { bizDate: "2026-12-13", shift: "night" });
  });

  test("15:59 仍属白班", () => {
    assert.deepEqual(date.inferBizDateAndShift(localDate(15, 59)), { bizDate: "2026-12-14", shift: "day" });
  });

  test("16:00 起算中班", () => {
    assert.deepEqual(date.inferBizDateAndShift(localDate(16, 0)), { bizDate: "2026-12-14", shift: "mid" });
  });

  test("23:59 仍属中班", () => {
    assert.deepEqual(date.inferBizDateAndShift(localDate(23, 59)), { bizDate: "2026-12-14", shift: "mid" });
  });

  test("00:00 归前一生产日夜班（跨年）", () => {
    const newYear = new Date(2026, 0, 1, 0, 0, 0, 0);
    assert.deepEqual(date.inferBizDateAndShift(newYear), { bizDate: "2025-12-31", shift: "night" });
  });
});

describe("inferEast8BizDateAndShift（云函数 UTC 容器）", () => {
  const cases = [
    ["2026-12-14T00:00:00Z", "2026-12-14", "day", "东八区 08:00 整"],
    ["2026-12-13T23:59:00Z", "2026-12-13", "night", "东八区 07:59"],
    ["2026-12-14T07:59:00Z", "2026-12-14", "day", "东八区 15:59"],
    ["2026-12-14T08:00:00Z", "2026-12-14", "mid", "东八区 16:00"],
    ["2026-12-14T15:59:00Z", "2026-12-14", "mid", "东八区 23:59"],
    ["2026-12-14T16:00:00Z", "2026-12-14", "night", "东八区次日 00:00，仍归前一日夜班"],
  ];

  for (const [iso, bizDate, shift, label] of cases) {
    test(`${label} → ${bizDate} ${shift}`, () => {
      assert.deepEqual(date.inferEast8BizDateAndShift(Date.parse(iso)), { bizDate, shift });
    });
  }

  test("UTC 日期与生产日不一致时以生产日为准", () => {
    // UTC 还是 12-14，东八区已是 12-15 凌晨，夜班归属 12-14。
    const at = Date.parse("2026-12-14T17:30:00Z");
    const result = date.inferEast8BizDateAndShift(at);
    assert.equal(result.bizDate, "2026-12-14");
    assert.equal(result.shift, "night");
  });
});

describe("nowEast8Str", () => {
  test("按东八区输出秒级字符串", () => {
    assert.equal(date.nowEast8Str(Date.parse("2026-12-14T01:30:00Z")), "2026-12-14 09:30:00");
  });

  test("跨日时日期跟随东八区", () => {
    assert.equal(date.nowEast8Str(Date.parse("2026-12-14T16:00:00Z")), "2026-12-15 00:00:00");
  });
});

describe("composeBizDateTime", () => {
  test("08:00 及之后留在生产日当天", () => {
    assert.equal(date.composeBizDateTime("2026-12-14", "08:00"), "2026-12-14 08:00:00");
    assert.equal(date.composeBizDateTime("2026-12-14", "23:59"), "2026-12-14 23:59:00");
  });

  test("08:00 之前顺延到次日（夜班跨日）", () => {
    assert.equal(date.composeBizDateTime("2026-12-14", "07:59"), "2026-12-15 07:59:00");
    assert.equal(date.composeBizDateTime("2026-12-14", "00:00"), "2026-12-15 00:00:00");
  });

  test("缺省参数回落到东八区当前时刻", () => {
    const now = new Date(Date.parse("2026-12-14T01:30:00Z"));
    assert.equal(date.composeBizDateTime("", "", now), "2026-12-14 09:30:00");
  });
});

describe("normalizeBizDateTime", () => {
  test("旧客户端把夜班时间写在生产日当天，读取时顺延", () => {
    assert.equal(
      date.normalizeBizDateTime("2026-12-14", "2026-12-14 02:00:00"),
      "2026-12-15 02:00:00"
    );
  });

  test("白班与中班时间保持不变", () => {
    assert.equal(
      date.normalizeBizDateTime("2026-12-14", "2026-12-14 08:00:00"),
      "2026-12-14 08:00:00"
    );
    assert.equal(
      date.normalizeBizDateTime("2026-12-14", "2026-12-14 23:30:00"),
      "2026-12-14 23:30:00"
    );
  });

  test("日期前缀不符或时间非法时原样返回", () => {
    assert.equal(
      date.normalizeBizDateTime("2026-12-14", "2026-12-15 02:00:00"),
      "2026-12-15 02:00:00"
    );
    assert.equal(date.normalizeBizDateTime("2026-12-14", "2026-12-14 25:00:00"),
      "2026-12-14 25:00:00");
  });

  test("生产日非法时不做转换", () => {
    assert.equal(date.normalizeBizDateTime("", "2026-12-14 02:00:00"), "2026-12-14 02:00:00");
  });
});

describe("daysBetweenInclusive", () => {
  test("同一天算 1 天", () => {
    assert.equal(date.daysBetweenInclusive("2026-12-14", "2026-12-14"), 1);
  });

  test("含首尾", () => {
    assert.equal(date.daysBetweenInclusive("2026-12-12", "2026-12-14"), 3);
  });

  test("跨月", () => {
    assert.equal(date.daysBetweenInclusive("2026-11-30", "2026-12-02"), 3);
  });

  test("闰年 2 月", () => {
    assert.equal(date.daysBetweenInclusive("2024-02-28", "2024-03-01"), 3);
  });

  test("结束早于开始或参数缺失时回落为 1", () => {
    assert.equal(date.daysBetweenInclusive("2026-12-16", "2026-12-14"), 1);
    assert.equal(date.daysBetweenInclusive("", "2026-12-14"), 1);
    assert.equal(date.daysBetweenInclusive("bad", "2026-12-14"), 1);
  });
});

describe("shiftDate", () => {
  test("跨年与跨月", () => {
    assert.equal(date.shiftDate("2026-12-31", 1), "2027-01-01");
    assert.equal(date.shiftDate("2026-03-01", -1), "2026-02-28");
    assert.equal(date.shiftDate("2024-03-01", -1), "2024-02-29");
  });
});

describe("格式校验", () => {
  test("isBizDate 拒绝不存在的日期与错误格式", () => {
    assert.equal(date.isBizDate("2026-12-14"), true);
    assert.equal(date.isBizDate("2024-02-29"), true);
    assert.equal(date.isBizDate("2026-02-30"), false);
    assert.equal(date.isBizDate("2026-2-14"), false);
    assert.equal(date.isBizDate(20261214), false);
  });

  test("isTime 只接受 24 小时制合法时间", () => {
    assert.equal(date.isTime("08:00"), true);
    assert.equal(date.isTime("23:59"), true);
    assert.equal(date.isTime("23:59:59"), true);
    assert.equal(date.isTime("24:00"), false);
    assert.equal(date.isTime("08:60"), false);
    assert.equal(date.isTime("8:00"), false);
    assert.equal(date.isTime(null), false);
  });
});

describe("本地格式化", () => {
  test("pad2 补零", () => {
    assert.equal(date.pad2(0), "00");
    assert.equal(date.pad2(9), "09");
    assert.equal(date.pad2(10), "10");
  });

  test("formatDate / formatTime / formatDateTime", () => {
    const sample = new Date(2026, 11, 14, 9, 5, 7);
    assert.equal(date.formatDate(sample), "2026-12-14");
    assert.equal(date.formatTime(sample), "09:05");
    assert.equal(date.formatDateTime(sample), "2026-12-14 09:05:07");
  });
});
