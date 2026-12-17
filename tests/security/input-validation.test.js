"use strict";

/**
 * 安全测试：入参校验。
 *
 * 云函数是公开入口，任何客户端都能直接调用，因此所有输入都必须当作不可信。
 * 这里覆盖日期、班次、数值、文本类型与未来时间的拦截。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const rules = require("../../shared/domainRules");

const FURNACE = {
  _id: "F1",
  code: "F1",
  name: "1号炉",
  status: "running",
  currentProduct: "奶黄",
  currentRunId: "run1",
  stateVersion: 2,
  stateChangedAt: "2026-12-14 08:00:00",
};

function ctx(overrides = {}) {
  return {
    bizDate: "2026-12-14",
    shift: "day",
    nowStr: "2026-12-14 10:00:00",
    nowMs: Date.parse("2026-12-14T02:00:00Z"),
    operatorOpenId: "u-op",
    ...overrides,
  };
}

describe("生产日期校验", () => {
  test("拒绝不存在的日期", () => {
    assert.throws(() => rules.readBizDate("2026-02-30", "2026-12-14"), /请选择有效的生产日期/);
  });

  test("拒绝错误格式", () => {
    assert.throws(() => rules.readBizDate("2026/12/14", "2026-12-14"), /请选择有效的生产日期/);
    assert.throws(() => rules.readBizDate(1214, "2026-12-14"), /请选择有效的生产日期/);
  });

  test("缺省时回落到默认生产日", () => {
    assert.equal(rules.readBizDate(undefined, "2026-12-14"), "2026-12-14");
    assert.equal(rules.readBizDate("", "2026-12-14"), "2026-12-14");
  });

  test("不允许写入未来的生产日", () => {
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, bizDate: "2026-12-15" }, ctx()),
      /生产日期不能晚于今天/
    );
  });
});

describe("发生时间校验", () => {
  test("拒绝晚于当前时间", () => {
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, timeStr: "23:00" }, ctx()),
      /发生时间不能晚于当前时间/
    );
  });

  test("拒绝非法时间格式", () => {
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, timeStr: "25:00" }, ctx()),
      /请选择有效的发生时间/
    );
  });

  test("生产班次已变化时要求刷新", () => {
    assert.throws(
      () => rules.prepareOutputCreation(
        FURNACE,
        { furnaceCode: "F1", weightKg: 10, expectedClockShift: "mid" },
        ctx()
      ),
      (error) => error.code === "STALE_SHIFT"
    );
  });
});

describe("产量入参", () => {
  test("拒绝 0、负数与非数字重量", () => {
    for (const weightKg of [0, -1, "abc", null, {}]) {
      assert.throws(
        () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg }, ctx()),
        /请选择窑炉并填写大于 0 的重量/,
        `应拒绝重量: ${String(weightKg)}`
      );
    }
  });

  test("拒绝缺少窑炉编号", () => {
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { weightKg: 10 }, ctx()),
      /请选择窑炉并填写大于 0 的重量/
    );
  });

  test("窑炉不存在时给出明确错误", () => {
    assert.throws(
      () => rules.prepareOutputCreation(null, { furnaceCode: "F9", weightKg: 10 }, ctx()),
      /未找到对应窑炉/
    );
  });

  test("回填历史日期时必须显式指定产品", () => {
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, bizDate: "2026-12-10" }, ctx()),
      /请先指定产品型号/
    );
  });
});

describe("班次校验", () => {
  test("仅省略班次时推断发生时段，非法值不能绕过校验", () => {
    assert.equal(rules.shiftAt("2026-12-07 07:59:59"), "night");
    assert.equal(rules.shiftAt("2026-12-07 08:00:00"), "day");
    assert.equal(rules.shiftAt("2026-12-07 16:00:00"), "mid");
    assert.throws(() => rules.shiftAt("2026-12-07 16:00:00", false), /请选择有效的班次/);
    assert.throws(() => rules.shiftAt("2026-12-07 16:00:00", "day"), /发生时间与班次不符/);
  });

  test("拒绝不存在的班次", () => {
    assert.throws(
      () => rules.prepareEventCreation(FURNACE, { furnaceCode: "F1", eventType: "开火", shift: "morning" }, ctx()),
      /请选择有效的班次/
    );
  });
});

describe("温度入参", () => {
  test("三项温度全空时拒绝", () => {
    assert.throws(
      () => rules.prepareTempCreation(FURNACE, { furnaceCode: "F1" }, ctx()),
      /请至少填写一项温度数值/
    );
  });

  test("窑炉缺失时拒绝", () => {
    assert.throws(
      () => rules.prepareTempCreation(null, { furnaceCode: "F1", actualTemp: 1000 }, ctx()),
      /请选择有效的窑炉/
    );
  });

  test("温度按 1 位小数取整", () => {
    const doc = rules.prepareTempCreation(
      FURNACE,
      { furnaceCode: "F1", actualTemp: "1059.46", furnaceTemp: "" },
      ctx()
    );
    assert.equal(doc.actualTemp, 1059.5);
    assert.equal(doc.furnaceTemp, null);
    assert.equal(doc.furnaceCode, "F1");
  });

  test("extraParam 拒绝对象、数组、无原型对象与超长文本，允许字符串与有限数字", () => {
    for (const bad of [{ a: 1 }, ["x"], true, Object.create(null), Number.NaN, Number.POSITIVE_INFINITY, "x".repeat(61)]) {
      assert.throws(
        () => rules.prepareTempCreation(FURNACE, { furnaceCode: "F1", actualTemp: 1000, extraParam: bad }, ctx()),
        (err) => err instanceof rules.BusinessError,
        `应拒绝非法 extraParam: ${Object.prototype.toString.call(bad)}`
      );
    }
    assert.equal(
      rules.prepareTempCreation(FURNACE, { furnaceCode: "F1", actualTemp: 1000, extraParam: 12.5 }, ctx()).extraParam,
      "12.5"
    );
    assert.equal(
      rules.prepareTempCreation(FURNACE, { furnaceCode: "F1", actualTemp: 1000, extraParam: "  压力0.5  " }, ctx()).extraParam,
      "压力0.5"
    );
  });

  test("statusTag 按白名单校验，纯空白回落为正常", () => {
    assert.equal(
      rules.prepareTempCreation(FURNACE, { furnaceCode: "F1", actualTemp: 1000, statusTag: "   " }, ctx()).statusTag,
      "正常"
    );
    assert.throws(
      () => rules.prepareTempCreation(FURNACE, { furnaceCode: "F1", actualTemp: 1000, statusTag: "非法状态" }, ctx()),
      /炉况标签/
    );
  });

  test("缺少 payload.furnaceCode 时仍写入 furnace.code", () => {
    const doc = rules.prepareTempCreation(FURNACE, { actualTemp: 1000 }, ctx());
    assert.equal(doc.furnaceCode, "F1");
  });
});

describe("工艺事件入参", () => {
  test("缺少事件类型时拒绝", () => {
    assert.throws(
      () => rules.prepareEventCreation(FURNACE, { furnaceCode: "F1" }, ctx()),
      /请选择窑炉和事件类型/
    );
  });

  test("拒绝白名单之外的事件类型，允许标准事件及历史开炉补录", () => {
    assert.throws(
      () => rules.prepareEventCreation(FURNACE, { furnaceCode: "F1", eventType: "自定义恶意类型" }, ctx()),
      /事件类型/
    );
    const backfilled = rules.prepareEventCreation(
      FURNACE,
      { eventType: "开炉", bizDate: "2026-12-13", timeStr: "09:00", detail: "补记" },
      ctx()
    );
    assert.equal(backfilled.furnaceCode, "F1");
    assert.equal(backfilled.historyOnly, true);
  });
});

describe("文本长度上限校验", () => {
  test("拒绝超长备注、说明、产品型号、班组长与配置名称", () => {
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, note: "a".repeat(201) }, ctx()),
      /长度/
    );
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, productCode: "p".repeat(41) }, ctx()),
      /长度/
    );
    assert.throws(
      () => rules.prepareOutputCreation(FURNACE, { furnaceCode: "F1", weightKg: 10, leaderName: "n".repeat(41) }, ctx()),
      /长度/
    );
    assert.throws(
      () => rules.prepareEventCreation(FURNACE, { furnaceCode: "F1", eventType: "加料", detail: "d".repeat(201) }, ctx()),
      /长度/
    );
    assert.throws(
      () => rules.prepareEnergyUpsert({ bizDate: "2026-12-14", shift: "day", gasM3: 10, note: "n".repeat(201) }, ctx()),
      /长度/
    );
    assert.throws(
      () => rules.prepareMasterMutation({ entity: "product", op: "add", item: { code: "c".repeat(41) } }, {}),
      /长度/
    );
    assert.throws(
      () => rules.prepareMasterMutation({ entity: "furnace", op: "add", item: { name: "9号炉", category: { bad: 1 } } }, {}),
      /文本/
    );
  });
});

describe("燃气入参", () => {
  test("拒绝负数与非数字", () => {
    for (const gasM3 of [-1, "abc", null]) {
      assert.throws(
        () => rules.prepareEnergyUpsert({ bizDate: "2026-12-14", shift: "day", gasM3 }, ctx()),
        /请填写有效的非负天然气消耗量/,
        `应拒绝燃气量: ${String(gasM3)}`
      );
    }
  });

  test("0 是合法值", () => {
    const result = rules.prepareEnergyUpsert({ bizDate: "2026-12-14", shift: "day", gasM3: 0 }, ctx());
    assert.equal(result.data.gasM3, 0);
  });
});

describe("窑炉状态切换入参", () => {
  test("缺少窑炉编号", () => {
    assert.throws(() => rules.buildSwitchPlan(FURNACE, {}, ctx()), /缺少窑炉编号/);
  });

  test("窑炉不存在", () => {
    assert.throws(
      () => rules.buildSwitchPlan(null, { furnaceCode: "F1", actionType: "stop" }, ctx()),
      /未找到对应窑炉/
    );
  });

  test("拒绝未知操作类型", () => {
    assert.throws(
      () => rules.buildSwitchPlan(FURNACE, { furnaceCode: "F1", actionType: "explode" }, ctx()),
      /无效的窑炉状态操作/
    );
  });

  test("只能在当前生产日调整炉况", () => {
    assert.throws(
      () => rules.buildSwitchPlan(FURNACE, { furnaceCode: "F1", actionType: "stop", bizDate: "2026-12-13" }, ctx()),
      /请切换到当前生产日后调整炉况/
    );
  });

  test("状态版本不匹配时要求刷新", () => {
    assert.throws(
      () => rules.buildSwitchPlan(
        FURNACE,
        { furnaceCode: "F1", actionType: "stop", expectedStateVersion: 1 },
        ctx()
      ),
      (error) => error.code === "STALE_FURNACE"
    );
  });
});

describe("配置变更入参", () => {
  test("不支持的实体与操作", () => {
    assert.throws(() => rules.prepareMasterMutation({ entity: "widget", op: "add", item: {} }, {}), /不支持的配置操作/);
    assert.throws(() => rules.prepareMasterMutation({ entity: "product", op: "rename", item: {} }, {}), /不支持的配置操作/);
  });

  test("配置内容必须是对象", () => {
    assert.throws(
      () => rules.prepareMasterMutation({ entity: "product", op: "add", item: [] }, {}),
      /无效的配置内容/
    );
  });

  test("产品与姓名不能为空", () => {
    assert.throws(() => rules.prepareMasterMutation({ entity: "product", op: "add", item: {} }, {}), /产品型号不能为空/);
    assert.throws(() => rules.prepareMasterMutation({ entity: "staff", op: "add", item: {} }, {}), /姓名不能为空/);
    assert.throws(() => rules.prepareMasterMutation({ entity: "furnace", op: "add", item: {} }, {}), /窑炉名称不能为空/);
  });

  test("已存在的产品与班组长老配置重新启用而不是重复插入", () => {
    const plan = rules.prepareMasterMutation(
      { entity: "product", op: "add", item: { code: "奶黄" } },
      { existingProducts: [{ _id: "p1", code: "奶黄", sortOrder: 1 }] }
    );
    assert.equal(plan.kind, "reactivate");
    assert.equal(plan.targetId, "p1");
  });

  test("窑炉编号必须是 F 加正整数", () => {
    assert.throws(
      () => rules.prepareMasterMutation({ entity: "furnace", op: "add", item: { name: "9号炉", code: "X9" } }, {}),
      /窑炉编号应为 F 加正整数/
    );
  });

  test("窑炉编号按已有最大值递增", () => {
    const plan = rules.prepareMasterMutation(
      { entity: "furnace", op: "add", item: { name: "3号炉" } },
      { existingFurnaces: [{ code: "F1", name: "1号炉", sortOrder: 1 }, { code: "F2", name: "2号炉", sortOrder: 2 }] }
    );
    assert.equal(plan.doc.code, "F3");
  });

  test("重复的窑炉编号或名称被拒绝", () => {
    const existing = [{ code: "F1", name: "1号炉", sortOrder: 1 }];
    assert.throws(
      () => rules.prepareMasterMutation({ entity: "furnace", op: "add", item: { name: "1号炉", code: "F2" } }, { existingFurnaces: existing }),
      /窑炉编号或名称已存在/
    );
    assert.throws(
      () => rules.prepareMasterMutation({ entity: "furnace", op: "add", item: { name: "2号炉", code: "F1" } }, { existingFurnaces: existing }),
      /窑炉编号或名称已存在/
    );
  });
});

describe("版本校验工具", () => {
  test("燃气版本一致时不报错", () => {
    assert.doesNotThrow(() => rules.verifyEnergyRevision({ _id: "x", revision: 1 }, "x:1"));
  });

  test("燃气版本不一致时报 STALE_ENERGY", () => {
    assert.throws(
      () => rules.verifyEnergyRevision({ _id: "x", revision: 1 }, "x:2"),
      (error) => error.code === "STALE_ENERGY"
    );
  });

  test("未传期望版本时不做校验", () => {
    assert.doesNotThrow(() => rules.verifyEnergyRevision({ _id: "x", revision: 1 }, undefined));
  });
});

describe("数值解析工具", () => {
  test("parseOptionalNumber 归一化非法输入", () => {
    assert.equal(rules.parseOptionalNumber("abc"), null);
    assert.equal(rules.parseOptionalNumber(undefined), null);
    assert.equal(rules.parseOptionalNumber("12.36", 1), 12.4);
    assert.equal(rules.parseOptionalNumber(0), 0);
  });
});

describe("回填判定", () => {
  test("早于当前生产日算回填", () => {
    assert.equal(rules.isBackfill(FURNACE, "2026-12-13", "2026-12-13 10:00:00", ctx()), true);
  });

  test("早于窑炉当前状态时间算回填", () => {
    assert.equal(rules.isBackfill(FURNACE, "2026-12-14", "2026-12-14 07:00:00", ctx()), true);
  });

  test("当前时间之后的正常录入不算回填", () => {
    assert.equal(rules.isBackfill(FURNACE, "2026-12-14", "2026-12-14 09:00:00", ctx()), false);
  });
});
