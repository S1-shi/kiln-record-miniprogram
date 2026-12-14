"use strict";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { prepareMasterMutation } = require("../../shared/domainRules");
const { buildDailyReport } = require("../../shared/reportCalc");
const { bootService } = require("../helpers/cloud-harness");
const { BIZ_DATE, furnace, output } = require("../helpers/fixtures");

describe("窑炉基础资料移除规则", () => {
  test("停炉窑炉采用软删除", () => {
    const plan = prepareMasterMutation(
      { entity: "furnace", op: "remove", id: "f_2" },
      { existingFurnaces: [{ _id: "f_2", code: "F2", name: "2号炉", active: true, status: "stopped", currentRunId: "" }] }
    );
    assert.equal(plan.kind, "softRemove");
    assert.equal(plan.targetId, "f_2");
    assert.deepEqual(plan.patch, { active: false });
  });

  test("运行中的窑炉不能移除", () => {
    assert.throws(
      () => prepareMasterMutation(
        { entity: "furnace", op: "remove", id: "F1" },
        { existingFurnaces: [{ _id: "F1", code: "F1", name: "1号炉", active: true, status: "running", currentRunId: "run1" }] }
      ),
      /运行中的窑炉不能移除/
    );
  });

  test("重新添加同名隐藏窑炉应原位激活", () => {
    const plan = prepareMasterMutation(
      { entity: "furnace", op: "add", item: { name: "2号炉" } },
      { existingFurnaces: [{ _id: "f_2", code: "F2", name: "2号炉", active: false, status: "stopped", currentRunId: "" }] }
    );
    assert.equal(plan.kind, "reactivate");
    assert.equal(plan.targetId, "f_2");
    assert.deepEqual(plan.patch, { active: true });
  });
});

describe("隐藏窑炉的日报可见性", () => {
  test("隐藏且当天没有数据的窑炉不再出现在日报", () => {
    const report = buildDailyReport({
      bizDate: BIZ_DATE,
      currentBizDate: BIZ_DATE,
      furnaces: [
        furnace({ _id: "F1", code: "F1", active: true }),
        furnace({ _id: "F2", code: "F2", name: "2号炉", sortOrder: 2, active: false, status: "stopped", currentProduct: "", currentRunId: "" }),
      ],
      outputs: [],
      temperatures: [],
      events: [],
      energies: [],
      runs: [],
    });
    assert.deepEqual(report.furnaceReports.map((row) => row.furnaceCode), ["F1"]);
  });

  test("隐藏但当天仍有数据的历史窑炉继续保留产量", () => {
    const report = buildDailyReport({
      bizDate: BIZ_DATE,
      currentBizDate: BIZ_DATE,
      furnaces: [
        furnace({ _id: "F1", code: "F1", active: true, currentRunId: "" }),
        furnace({ _id: "F2", code: "F2", name: "2号炉", sortOrder: 2, active: false, status: "stopped", currentProduct: "", currentRunId: "" }),
      ],
      outputs: [
        output({
          _id: "out_f2",
          furnaceCode: "F2",
          furnaceName: "2号炉",
          runId: "",
          productCode: "H-106",
          weightKg: 80,
          recordedAt: `${BIZ_DATE} 09:00:00`,
        }),
      ],
      temperatures: [],
      events: [],
      energies: [],
      runs: [],
    });
    assert.deepEqual(report.furnaceReports.map((row) => row.furnaceCode), ["F1", "F2"]);
    assert.equal(report.grandTotalWeightKg, 80);
  });
});

async function bootSeededService() {
  const svc = bootService({ openid: "u-admin" });
  await svc.db.collection("users").doc("u-admin").set({ data: { role: "admin", active: true } });
  svc.setClock("2026-12-14T01:30:00Z");
  const init = await svc.call("initCollections", {});
  assert.equal(init.success, true, init.errMsg);
  return svc;
}

describe("云端基础资料中的窑炉移除", () => {
  test("移除后不再出现在配置列表，但历史日报保留当天数据", async () => {
    const svc = await bootSeededService();
    await svc.db.collection("output_records").doc("out_f2_history").set({
      data: {
        bizDate: BIZ_DATE,
        shift: "day",
        leaderName: "阳长发",
        furnaceCode: "F2",
        furnaceName: "2号炉",
        runId: "",
        productCode: "H-106",
        weightKg: 80,
        recordedAt: `${BIZ_DATE} 09:00:00`,
        createdAtMs: 1,
        operatorOpenId: "u-admin",
        deleted: false,
        note: "",
      },
    });

    const before = await svc.call("getMasterData", {});
    assert(before.data.furnaces.some((row) => row.code === "F2"));

    const removed = await svc.call("manageMasterData", { entity: "furnace", op: "remove", id: "F2" });
    assert.equal(removed.success, true, removed.errMsg);

    const master = await svc.call("getMasterData", {});
    assert.equal(master.success, true, master.errMsg);
    assert(!master.data.furnaces.some((row) => row.code === "F2"), "移除后的窑炉不应出现在基础资料里");

    const report = await svc.call("getDailyReport", { bizDate: BIZ_DATE });
    assert.equal(report.success, true, report.errMsg);
    assert(report.data.furnaceReports.some((row) => row.furnaceCode === "F2"), "有当天数据的窑炉仍需保留在日报");
    assert.equal(report.data.grandTotalWeightKg, 80);

    const readded = await svc.call("manageMasterData", { entity: "furnace", op: "add", item: { name: "2号炉" } });
    assert.equal(readded.success, true, readded.errMsg);
    assert.equal(readded.data._id, "F2");

    const restored = await svc.call("getMasterData", {});
    assert(restored.data.furnaces.some((row) => row.code === "F2" && row.active === true));
  });

  test("运行中的窑炉不能通过管理接口移除", async () => {
    const svc = await bootSeededService();
    const res = await svc.call("manageMasterData", { entity: "furnace", op: "remove", id: "F1" });
    assert.equal(res.success, false);
    assert.match(res.errMsg, /运行中的窑炉不能移除/);
    const master = await svc.call("getMasterData", {});
    assert(master.data.furnaces.some((row) => row.code === "F1"));
  });
});
