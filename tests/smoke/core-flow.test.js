"use strict";

/**
 * 冒烟测试：只验证"主流程还能跑通"，不追求覆盖面。
 * 任何一条失败都说明系统整体不可用，应优先于其它测试修复。
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");

const { bootService } = require("../helpers/cloud-harness");

const BIZ_DATE = "2026-12-14";

async function bootSeededService() {
  const svc = bootService({ openid: "u-admin" });
  await svc.db.collection("users").doc("u-admin").set({ data: { role: "admin", active: true } });
  svc.setClock("2026-12-14T01:30:00Z");
  const init = await svc.call("initCollections", {});
  assert.equal(init.success, true, init.errMsg);
  return svc;
}

test("未知 action 返回 UNKNOWN_ACTION 而不是抛异常", async () => {
  const svc = bootService();
  const res = await svc.call("noSuchAction", {});
  assert.equal(res.success, false);
  assert.equal(res.code, "UNKNOWN_ACTION");
});

test("初始化 → 录入产量 → 日报合计同步更新", async () => {
  const svc = await bootSeededService();

  const before = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
  assert.equal(before.success, true, before.errMsg);
  assert.equal(before.data.grandTotalWeightKg, 0);

  // 10:00 时录入 09:50 发生的产量，晚于 09:30 的开炉时间，走"自动开炉"分支。
  svc.setClock("2026-12-14T02:00:00Z");
  const write = await svc.call("addOutputRecord", {
    furnaceCode: "F2",
    productCode: "H-106",
    weightKg: 500,
    timeStr: "09:50",
  });
  assert.equal(write.success, true, write.errMsg);

  const after = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
  assert.equal(after.success, true, after.errMsg);
  assert.equal(after.data.grandTotalWeightKg, 500);

  const f2 = after.data.furnaceReports.find((row) => row.furnaceCode === "F2");
  assert.equal(f2.status, "running", "自动开炉后窑炉应处于运行状态");
  assert.equal(f2.currentProduct, "H-106");
  assert.equal(f2.totalWeightKg, 500);
});

test("查看角色可以读日报", async () => {
  const svc = await bootSeededService();
  await svc.db.collection("users").doc("u-viewer").set({ data: { role: "viewer", active: true } });
  svc.setOpenId("u-viewer");

  const res = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
  assert.equal(res.success, true, res.errMsg);
});

test("查看角色写入被拒绝", async () => {
  const svc = await bootSeededService();
  await svc.db.collection("users").doc("u-viewer").set({ data: { role: "viewer", active: true } });
  svc.setOpenId("u-viewer");

  const res = await svc.call("addOutputRecord", { furnaceCode: "F1", weightKg: 10 });
  assert.equal(res.success, false);
  assert.equal(res.code, "FORBIDDEN");
});

test("未开通权限的用户被拒绝", async () => {
  const svc = await bootSeededService();
  svc.setOpenId("u-stranger");

  const res = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
  assert.equal(res.success, false);
  assert.equal(res.code, "ACCESS_PENDING");
});
