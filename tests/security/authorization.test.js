"use strict";

/**
 * 安全测试：越权与权限边界。
 *
 * 这是本项目最实在的安全测试形态——不装扫描器，而是把"谁能对谁做什么"
 * 写成矩阵。真正的越权漏洞就藏在权限布尔表达式的漏判里。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { bootService } = require("../helpers/cloud-harness");
const { displayRecord } = require("../../shared/reportCalc");
const { validateDeleteTarget } = require("../../shared/domainRules");

// lib/access.js 依赖 lib/db.js，因此必须先装好假的 wx-server-sdk 再加载。
const access = (() => {
  bootService({ openid: "u-admin" });
  return require("../../cloudfunctions/productionService/lib/access");
})();

const BIZ_DATE = "2026-12-14";

async function seedUsers(svc, users) {
  for (const [openid, role] of Object.entries(users)) {
    await svc.db.collection("users").doc(openid).set({ data: { role, active: true } });
  }
}

async function bootSeeded(openid, users = { [openid]: "admin" }) {
  // initCollections 需要管理员，因此先用引导账号建库，再切到被测角色。
  const svc = bootService({ openid: "bootstrap-admin" });
  await seedUsers(svc, { "bootstrap-admin": "admin", ...users });
  svc.setClock("2026-12-14T01:30:00Z");
  const init = await svc.call("initCollections", {});
  assert.equal(init.success, true, init.errMsg);
  svc.setOpenId(openid);
  return svc;
}

describe("角色准入", () => {
  test("未开通角色时返回 ACCESS_PENDING 而不是静默放行", () => {
    assert.throws(
      () => access.requireAccess({ role: "" }, "read"),
      (error) => error.code === "ACCESS_PENDING"
    );
  });

  test("查看角色可以读", () => {
    assert.doesNotThrow(() => access.requireAccess({ role: "viewer", canWrite: false }, "read"));
  });

  test("查看角色不能写", () => {
    assert.throws(
      () => access.requireAccess({ role: "viewer", canWrite: false }, "write"),
      (error) => error.code === "FORBIDDEN"
    );
  });

  test("班组长不能执行管理操作", () => {
    assert.throws(
      () => access.requireAccess({ role: "leader", canManage: false, canWrite: true }, "admin"),
      (error) => error.code === "FORBIDDEN"
    );
  });

  test("管理员可以执行管理操作", () => {
    assert.doesNotThrow(() => access.requireAccess({ role: "admin", canManage: true, canWrite: true }, "admin"));
  });
});

describe("撤销权限矩阵", () => {
  const record = {
    _id: "o1",
    bizDate: BIZ_DATE,
    recordedAt: `${BIZ_DATE} 09:00:00`,
    operatorOpenId: "u-owner",
    weightKg: 1,
  };
  const canDelete = (actor, target = record) => displayRecord(target, "recordedAt", actor).canDelete;

  test("管理员可撤销他人记录", () => {
    assert.equal(canDelete({ role: "admin", canManage: true, openId: "u-admin" }), true);
  });

  test("录入人可撤销自己的记录", () => {
    assert.equal(canDelete({ role: "operator", canWrite: true, openId: "u-owner" }), true);
  });

  test("普通账号不能撤销他人记录", () => {
    assert.equal(canDelete({ role: "operator", canWrite: true, openId: "u-other" }), false);
  });

  test("记录缺少录入人时任何人（非管理员）都不得撤销", () => {
    const orphan = { ...record, operatorOpenId: "" };
    assert.equal(canDelete({ role: "operator", canWrite: true, openId: "u-owner" }, orphan), false);
    assert.equal(canDelete({ role: "leader", canWrite: true, openId: "" }, orphan), false);
  });

  test("只读账号即使 openId 相同也不能撤销", () => {
    assert.equal(canDelete({ role: "viewer", canWrite: false, openId: "u-owner" }), false);
  });
});

describe("删除目标白名单", () => {
  test("允许删除业务记录", () => {
    for (const collection of ["output_records", "temperature_records", "process_events", "energy_records"]) {
      assert.doesNotThrow(() => validateDeleteTarget(collection, "id-1"), collection);
    }
  });

  test("禁止删除主数据与用户", () => {
    for (const collection of ["furnaces", "products", "staff", "users", "service_settings", "mutation_requests"]) {
      assert.throws(() => validateDeleteTarget(collection, "id-1"), /无效的删除目标/, collection);
    }
  });

  test("空主键与非字符串主键被拒绝", () => {
    assert.throws(() => validateDeleteTarget("output_records", ""), /无效的删除目标/);
    assert.throws(() => validateDeleteTarget("output_records", 123), /无效的删除目标/);
  });
});

describe("删除接口的实际授权", () => {
  test("他人记录不能删，自己的可以删", async () => {
    const svc = await bootSeeded("u-op1", { "u-op1": "operator", "u-op2": "operator" });
    await svc.db.collection("output_records").doc("out_owned").set({
      data: { bizDate: BIZ_DATE, operatorOpenId: "u-op1", weightKg: 5, deleted: false },
    });

    svc.setOpenId("u-op2");
    const denied = await svc.call("deleteRecord", { collection: "output_records", id: "out_owned" });
    assert.equal(denied.success, false);
    assert.equal(denied.code, "FORBIDDEN");

    svc.setOpenId("u-op1");
    const allowed = await svc.call("deleteRecord", { collection: "output_records", id: "out_owned" });
    assert.equal(allowed.success, true, allowed.errMsg);
  });

  test("管理员可以撤销他人记录", async () => {
    const svc = await bootSeeded("u-admin", { "u-admin": "admin", "u-op1": "operator" });
    await svc.db.collection("output_records").doc("out_other").set({
      data: { bizDate: BIZ_DATE, operatorOpenId: "u-op1", weightKg: 5, deleted: false },
    });

    const res = await svc.call("deleteRecord", { collection: "output_records", id: "out_other" });
    assert.equal(res.success, true, res.errMsg);
  });

  test("删除主数据集合会被拒绝，不会波及配置", async () => {
    const svc = await bootSeeded("u-admin");
    const res = await svc.call("deleteRecord", { collection: "furnaces", id: "F1" });

    assert.equal(res.success, false);
    assert.match(res.errMsg, /无效的删除目标/);

    const furnaces = await svc.db.collection("furnaces").get();
    assert.equal(furnaces.data.length, 5, "窑炉配置应保持不变");
  });
});

describe("数据脱敏与模块设置", () => {
  test("录入人 OpenID 不会随报表下发给前端", async () => {
    const svc = await bootSeeded("u-admin");
    svc.setClock("2026-12-14T02:00:00Z");
    const write = await svc.call("addOutputRecord", {
      furnaceCode: "F2", productCode: "H-106", weightKg: 10, timeStr: "09:50",
    });
    assert.equal(write.success, true, write.errMsg);

    const report = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
    assert.equal(JSON.stringify(report.data).includes("u-admin"), false, "日报不应泄漏 OpenID");

    const hints = await svc.call("getRecordHints", { bizDate: BIZ_DATE });
    assert.equal(JSON.stringify(hints.data).includes("u-admin"), false, "录入提示不应泄漏 OpenID");
  });

  test("模块开关拒绝原型污染与非法标识", async () => {
    const svc = await bootSeeded("u-admin");

    const badIds = ["__proto__", "constructor", "prototype", "output", "9bad", "x".repeat(41), ""];
    for (const id of badIds) {
      const res = await svc.call("setPluginEnabled", { id, enabled: false });
      assert.equal(res.success, false, `应拒绝: ${id}`);
      assert.match(res.errMsg, /无效的模块设置/, `应拒绝: ${id}`);
    }

    const badValue = await svc.call("setPluginEnabled", { id: "temp", enabled: "yes" });
    assert.equal(badValue.success, false);

    const ok = await svc.call("setPluginEnabled", { id: "temp", enabled: false });
    assert.equal(ok.success, true, ok.errMsg);
    assert.equal(ok.data.temp, false);
  });

  test("非管理员不能修改模块开关", async () => {
    const svc = await bootSeeded("u-op1", { "u-op1": "operator" });
    const res = await svc.call("setPluginEnabled", { id: "temp", enabled: false });

    assert.equal(res.success, false);
    assert.equal(res.code, "FORBIDDEN");
  });

  test("停用模块后服务端拒绝对应记录写入，但不阻塞炉况切换与产量自动开炉", async () => {
    const svc = await bootSeeded("u-admin", { "u-admin": "admin", "u-op1": "operator" });
    svc.setClock("2026-12-14T02:00:00Z");

    assert.equal((await svc.call("setPluginEnabled", { id: "temp", enabled: false })).success, true);
    assert.equal((await svc.call("setPluginEnabled", { id: "event", enabled: false })).success, true);
    assert.equal((await svc.call("setPluginEnabled", { id: "energy", enabled: false })).success, true);

    svc.setOpenId("u-op1");
    const blockedTemp = await svc.call("addTempRecord", { furnaceCode: "F1", actualTemp: 1050 });
    assert.equal(blockedTemp.success, false);
    assert.equal(blockedTemp.code, "PLUGIN_DISABLED");

    const blockedEvent = await svc.call("addProcessEvent", { furnaceCode: "F1", eventType: "加料" });
    assert.equal(blockedEvent.success, false);
    assert.equal(blockedEvent.code, "PLUGIN_DISABLED");

    const blockedEnergy = await svc.call("saveEnergyRecord", { bizDate: BIZ_DATE, shift: "day", gasM3: 100 });
    assert.equal(blockedEnergy.success, false);
    assert.equal(blockedEnergy.code, "PLUGIN_DISABLED");

    // 停用工艺事件插件不应阻塞产量自动开炉与看板切态
    const outputOk = await svc.call("addOutputRecord", {
      furnaceCode: "F2", productCode: "H-106", weightKg: 100, timeStr: "09:50",
    });
    assert.equal(outputOk.success, true, outputOk.errMsg);

    const switchOk = await svc.call("switchFurnaceState", {
      furnaceCode: "F2", actionType: "stop", expectedStateVersion: 1,
    });
    assert.equal(switchOk.success, true, switchOk.errMsg);

    // 重新启用后恢复写入
    svc.setOpenId("u-admin");
    assert.equal((await svc.call("setPluginEnabled", { id: "temp", enabled: true })).success, true);
    svc.setOpenId("u-op1");
    const allowedTemp = await svc.call("addTempRecord", { furnaceCode: "F1", actualTemp: 1050 });
    assert.equal(allowedTemp.success, true, allowedTemp.errMsg);
  });

  test("台账操作拒绝未来业务日期，员工授权省略可选 team 正常通过", async () => {
    const svc = await bootSeeded("u-admin", { "u-admin": "admin", "u-op1": "operator" });
    svc.setClock("2026-12-14T02:00:00Z");

    const futureCost = await svc.call("operate", {
      op: "cost", bizDate: "2026-12-15", category: "电费", amount: 100, note: "测试",
    });
    assert.equal(futureCost.success, false);
    assert.match(futureCost.errMsg, /日期/);

    const empNoTeam = await svc.call("operate", {
      op: "employee", openId: "u-new-worker", name: "王五", role: "operator", active: "启用", revision: 0,
    });
    assert.equal(empNoTeam.success, true, empNoTeam.errMsg);
    assert.equal(empNoTeam.data.team, "");
  });
});
