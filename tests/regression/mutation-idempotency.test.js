"use strict";

/**
 * 回归测试：写入幂等与并发保护。
 *
 * 微信云函数的响应可能超时但请求已落库，客户端重试必须安全。
 * 这套机制（clientRequestId + 回执表）是历史事故的防线，改动时务必让这里保持绿色。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { bootService } = require("../helpers/cloud-harness");

const BIZ_DATE = "2026-12-14";

async function bootSeeded() {
  const svc = bootService({ openid: "u-admin" });
  await svc.db.collection("users").doc("u-admin").set({ data: { role: "admin", active: true } });
  svc.setClock("2026-12-14T01:30:00Z");
  const init = await svc.call("initCollections", {});
  assert.equal(init.success, true, init.errMsg);
  svc.setClock("2026-12-14T02:00:00Z");
  return svc;
}

const basePayload = {
  furnaceCode: "F2",
  productCode: "H-106",
  weightKg: 500,
  timeStr: "09:50",
  clientRequestId: "req-1",
};

describe("请求编号幂等", () => {
  test("同一请求编号重放只落一条记录，且返回同一结果", async () => {
    const svc = await bootSeeded();

    const first = await svc.call("addOutputRecord", basePayload);
    assert.equal(first.success, true, first.errMsg);

    const second = await svc.call("addOutputRecord", basePayload);
    assert.equal(second.success, true, second.errMsg);
    assert.deepEqual(second.data, first.data);

    const rows = await svc.db.collection("output_records").get();
    assert.equal(rows.data.length, 1, "重放不应产生第二条记录");
  });

  test("请求编号被复用到不同内容时拒绝", async () => {
    const svc = await bootSeeded();
    await svc.call("addOutputRecord", basePayload);

    const res = await svc.call("addOutputRecord", { ...basePayload, weightKg: 600 });
    assert.equal(res.success, false);
    assert.match(res.errMsg, /请求编号/);
  });

  test("非法请求编号在写库前被拒绝", async () => {
    const svc = await bootSeeded();

    for (const clientRequestId of ["x".repeat(81), "has space", "包含中文"]) {
      const res = await svc.call("addOutputRecord", { ...basePayload, clientRequestId });
      assert.equal(res.success, false, `应拒绝: ${clientRequestId}`);
      assert.match(res.errMsg, /无效的请求编号/);
    }

    const rows = await svc.db.collection("output_records").get();
    assert.equal(rows.data.length, 0);
  });
});

describe("版本号并发保护", () => {
  test("窑炉状态版本不匹配时拒绝写入", async () => {
    const svc = await bootSeeded();

    // F1 当前产品是"奶黄"，改录"H-106"会触发自动转料，因此必须校验状态版本。
    const res = await svc.call("addOutputRecord", {
      furnaceCode: "F1",
      productCode: "H-106",
      weightKg: 10,
      timeStr: "09:50",
      expectedStateVersion: 99,
    });

    assert.equal(res.success, false);
    assert.equal(res.code, "STALE_FURNACE");
  });

  test("燃气记录版本不匹配时拒绝覆盖", async () => {
    const svc = await bootSeeded();

    const first = await svc.call("saveEnergyRecord", { bizDate: BIZ_DATE, shift: "day", gasM3: 100 });
    assert.equal(first.success, true, first.errMsg);

    const stale = await svc.call("saveEnergyRecord", {
      bizDate: BIZ_DATE,
      shift: "day",
      gasM3: 200,
      expectedEnergyRevision: "不存在的版本",
    });
    assert.equal(stale.success, false);
    assert.equal(stale.code, "STALE_ENERGY");
  });

  test("携带正确版本号可以覆盖燃气记录", async () => {
    const svc = await bootSeeded();

    const first = await svc.call("saveEnergyRecord", { bizDate: BIZ_DATE, shift: "day", gasM3: 100 });
    const updated = await svc.call("saveEnergyRecord", {
      bizDate: BIZ_DATE,
      shift: "day",
      gasM3: 250,
      expectedEnergyRevision: `${first.data._id}:${first.data.revision}`,
    });

    assert.equal(updated.success, true, updated.errMsg);
    assert.equal(updated.data.gasM3, 250);
    assert.equal(updated.data.revision, first.data.revision + 1);
  });
});

describe("软删除", () => {
  test("重复删除同一记录不报错且保持已删除标记", async () => {
    const svc = await bootSeeded();
    await svc.db.collection("output_records").doc("out_x").set({
      data: { bizDate: BIZ_DATE, shift: "day", operatorOpenId: "u-admin", weightKg: 5, deleted: false },
    });

    const first = await svc.call("deleteRecord", { collection: "output_records", id: "out_x" });
    assert.equal(first.success, true, first.errMsg);

    const second = await svc.call("deleteRecord", { collection: "output_records", id: "out_x" });
    assert.equal(second.success, true, second.errMsg);

    const row = await svc.db.collection("output_records").doc("out_x").get();
    assert.equal(row.data.deleted, true);
  });

  test("已删除记录不出现在日报合计里", async () => {
    const svc = await bootSeeded();
    await svc.call("addOutputRecord", { ...basePayload, clientRequestId: "keep" });

    const before = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
    assert.equal(before.data.grandTotalWeightKg, 500);

    const inserted = await svc.db.collection("output_records").get();
    const id = inserted.data[0]._id;
    await svc.call("deleteRecord", { collection: "output_records", id });

    const after = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
    assert.equal(after.data.grandTotalWeightKg, 0);
  });
});
