"use strict";

/**
 * 回归测试：窑炉状态机合法性校验与看板开炉/转料语义一致。
 *
 * 覆盖：
 * 1. 停炉窑炉开炉（含旧客户端传 actionType: "switch" 兼容）必须记为「开炉」而非「转料」，不虚增分析页转料次数；
 * 2. 禁止已停炉重复停炉、运行中重复 start、运行中 switch 到相同产品；
 * 3. switch-modal 弹窗按窑炉当前状态展示对应选项并派发正确 actionType。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { buildSwitchPlan, prepareOutputCreation } = require("../../shared/domainRules");
const { bootService } = require("../helpers/cloud-harness");
const { BIZ_DATE, furnace } = require("../helpers/fixtures");

const NOW_STR = `${BIZ_DATE} 10:00:00`;
const RULE_CTX = {
  bizDate: BIZ_DATE,
  shift: "day",
  nowStr: NOW_STR,
  nowMs: Date.parse("2026-12-14T02:00:00Z"),
  operatorOpenId: "u-op",
};

const RUNNING_F1 = furnace({
  _id: "F1",
  code: "F1",
  name: "1号炉",
  status: "running",
  currentProduct: "奶黄",
  currentRunId: "run1",
  stateVersion: 2,
  stateChangedAt: `${BIZ_DATE} 08:00:00`,
});

const STOPPED_F2 = furnace({
  _id: "F2",
  code: "F2",
  name: "2号炉",
  status: "stopped",
  currentProduct: "",
  currentRunId: "",
  stateVersion: 1,
  stateChangedAt: `${BIZ_DATE} 08:00:00`,
});

async function bootSeeded() {
  const svc = bootService({ openid: "u-admin" });
  await svc.db.collection("users").doc("u-admin").set({ data: { role: "admin", active: true } });
  svc.setClock("2026-12-14T01:30:00Z");
  const init = await svc.call("initCollections", {});
  assert.equal(init.success, true, init.errMsg);
  svc.setClock("2026-12-14T02:00:00Z");
  return svc;
}

describe("buildSwitchPlan 状态机合法性与事件推导", () => {
  test("停炉窑炉开炉记录为开炉事件", () => {
    const plan = buildSwitchPlan(
      STOPPED_F2,
      { furnaceCode: "F2", actionType: "start", newProduct: "KO-7" },
      RULE_CTX
    );
    assert.equal(plan.mode, "start");
    const event = plan.buildEventDoc("run_new");
    assert.equal(event.eventType, "开炉");
    assert.equal(event.detail, "开产 KO-7");
  });

  test("停炉窑炉收到旧客户端 actionType=switch 时仍推导为开炉而非转料", () => {
    const plan = buildSwitchPlan(
      STOPPED_F2,
      { furnaceCode: "F2", actionType: "switch", newProduct: "KO-7" },
      RULE_CTX
    );
    assert.equal(plan.mode, "start");
    const event = plan.buildEventDoc("run_new");
    assert.equal(event.eventType, "开炉");
    assert.equal(event.detail, "开产 KO-7");
  });

  test("已停炉窑炉拒绝重复停炉", () => {
    assert.throws(
      () => buildSwitchPlan(STOPPED_F2, { furnaceCode: "F2", actionType: "stop" }, RULE_CTX),
      /已处于停炉状态/
    );
  });

  test("运行中窑炉拒绝 start 操作", () => {
    assert.throws(
      () => buildSwitchPlan(RUNNING_F1, { furnaceCode: "F1", actionType: "start", newProduct: "H-106" }, RULE_CTX),
      /运行中/
    );
  });

  test("运行中窑炉拒绝转料到相同产品", () => {
    assert.throws(
      () => buildSwitchPlan(RUNNING_F1, { furnaceCode: "F1", actionType: "switch", newProduct: "奶黄" }, RULE_CTX),
      /已在生产 奶黄/
    );
  });

  test("运行中窑炉转料到不同产品记录为转料事件", () => {
    const plan = buildSwitchPlan(
      RUNNING_F1,
      { furnaceCode: "F1", actionType: "switch", newProduct: "H-106" },
      RULE_CTX
    );
    assert.equal(plan.mode, "switch");
    const event = plan.buildEventDoc("run_next");
    assert.equal(event.eventType, "转料");
    assert.equal(event.detail, "奶黄 -> H-106");
  });

  test("班次与发生时间不一致时拒绝切换", () => {
    assert.throws(
      () => buildSwitchPlan(
        RUNNING_F1,
        { furnaceCode: "F1", actionType: "stop", shift: "mid" },
        RULE_CTX
      ),
      /发生时间与班次不符/
    );
  });

  test("历史缺少 currentRunId 的运行中窑炉在录产量自动补建批次时仍可执行 start", () => {
    const legacyRunning = furnace({
      _id: "F1",
      code: "F1",
      status: "running",
      currentProduct: "奶黄",
      currentRunId: "",
      stateVersion: 0,
      stateChangedAt: `${BIZ_DATE} 08:00:00`,
    });
    const outPlan = prepareOutputCreation(
      legacyRunning,
      { furnaceCode: "F1", productCode: "奶黄", weightKg: 100 },
      RULE_CTX
    );
    assert.equal(outPlan.needsAutoSwitch, true);
    assert.equal(outPlan.autoSwitchPayload.actionType, "start");
    const switchPlan = buildSwitchPlan(legacyRunning, outPlan.autoSwitchPayload, RULE_CTX);
    assert.equal(switchPlan.mode, "start");
    assert.equal(switchPlan.buildEventDoc("run_repaired").eventType, "开炉");
  });

  test("运行中且已绑定批次但缺少 currentProduct 的历史脏数据，产量自动切态应按 switch 修复", () => {
    const dirtyRunning = furnace({
      _id: "F1",
      code: "F1",
      status: "running",
      currentProduct: "",
      currentRunId: "run1",
      stateVersion: 2,
      stateChangedAt: `${BIZ_DATE} 08:00:00`,
    });
    const outPlan = prepareOutputCreation(
      dirtyRunning,
      { furnaceCode: "F1", productCode: "H-106", weightKg: 100 },
      RULE_CTX
    );
    assert.equal(outPlan.needsAutoSwitch, true);
    assert.equal(outPlan.autoSwitchPayload.actionType, "switch");

    const switchPlan = buildSwitchPlan(dirtyRunning, outPlan.autoSwitchPayload, RULE_CTX);
    assert.equal(switchPlan.mode, "start", "旧产品缺失时不应虚增为转料");
    assert.equal(switchPlan.finishRunPatch.runId, "run1");
    const event = switchPlan.buildEventDoc("run_repaired");
    assert.equal(event.eventType, "开炉");
    assert.equal(event.runId, "run_repaired");
  });
});

describe("云端开炉与转料统计联动", () => {
  test("停炉开炉不计入转料次数，真正转料才计入转料次数，非法状态迁移不落库", async () => {
    const svc = await bootSeeded();

    // 1. 停炉的 F5 重复停炉应被拒绝，不产生事件、不递增版本
    const badStop = await svc.call("switchFurnaceState", {
      furnaceCode: "F5",
      actionType: "stop",
      expectedStateVersion: 0,
    });
    assert.equal(badStop.success, false);
    assert.match(badStop.errMsg, /停炉/);
    assert.equal((await svc.db.collection("furnaces").doc("F5").get()).data.stateVersion, 0);

    // 2. 运行中的 F1 重复 start 或 switch 同产品应被拒绝
    const badStart = await svc.call("switchFurnaceState", {
      furnaceCode: "F1",
      actionType: "start",
      newProduct: "H-106",
      expectedStateVersion: 0,
    });
    assert.equal(badStart.success, false);
    const badSameSwitch = await svc.call("switchFurnaceState", {
      furnaceCode: "F1",
      actionType: "switch",
      newProduct: "奶黄",
      expectedStateVersion: 0,
    });
    assert.equal(badSameSwitch.success, false);
    assert.equal((await svc.db.collection("process_events").get()).data.length, 0);

    // 3. 停炉的 F2 即使收到旧客户端 actionType="switch"，也应记为「开炉」且分析转料次数为 0
    const startF2 = await svc.call("switchFurnaceState", {
      furnaceCode: "F2",
      actionType: "switch",
      newProduct: "KO-7",
      expectedStateVersion: 0,
    });
    assert.equal(startF2.success, true, startF2.errMsg);

    const eventsAfterStart = (await svc.db.collection("process_events").get()).data;
    assert.equal(eventsAfterStart.length, 1);
    assert.equal(eventsAfterStart[0].eventType, "开炉");

    const analysisAfterStart = await svc.call("queryBook", {
      kind: "analysis",
      start: BIZ_DATE,
      end: BIZ_DATE,
      furnaceCode: "F2",
    });
    assert.equal(analysisAfterStart.success, true, analysisAfterStart.errMsg);
    assert.equal(analysisAfterStart.data[0].utilization[0].switches, 0);

    // 4. 运行中的 F2 转料到 H-106 才记为「转料」，转料次数变为 1
    svc.setClock("2026-12-14T02:10:00Z");
    const switchF2 = await svc.call("switchFurnaceState", {
      furnaceCode: "F2",
      actionType: "switch",
      newProduct: "H-106",
      expectedStateVersion: 1,
    });
    assert.equal(switchF2.success, true, switchF2.errMsg);

    const analysisAfterSwitch = await svc.call("queryBook", {
      kind: "analysis",
      start: BIZ_DATE,
      end: BIZ_DATE,
      furnaceCode: "F2",
    });
    assert.equal(analysisAfterSwitch.data[0].utilization[0].switches, 1);
  });

  test("运行中窑炉缺少 currentProduct 时，录入产量可结束旧批次、开启新批次并恢复炉况", async () => {
    const svc = await bootSeeded();
    const before = (await svc.db.collection("furnaces").doc("F1").get()).data;
    assert.equal(before.status, "running");
    assert(before.currentRunId, "种子数据中 F1 应已绑定当前批次");
    const oldRunId = before.currentRunId;
    await svc.db.collection("furnaces").doc("F1").update({ data: { currentProduct: "" } });

    const out = await svc.call("addOutputRecord", {
      furnaceCode: "F1", productCode: "H-106", weightKg: 100, timeStr: "09:50",
    });
    assert.equal(out.success, true, out.errMsg);
    assert.notEqual(out.data.runId, oldRunId, "应创建新批次承接本次产量");
    assert.equal(out.data.productCode, "H-106");

    const furnaceAfter = (await svc.db.collection("furnaces").doc("F1").get()).data;
    assert.equal(furnaceAfter.status, "running");
    assert.equal(furnaceAfter.currentProduct, "H-106");
    assert.equal(furnaceAfter.currentRunId, out.data.runId);

    const oldRun = (await svc.db.collection("production_runs").doc(oldRunId).get()).data;
    assert.equal(oldRun.status, "finished");
    assert.equal(oldRun.endTime, `${BIZ_DATE} 09:50:00`);

    const events = (await svc.db.collection("process_events").get()).data;
    assert.equal(events.length, 1);
    assert.equal(events[0].eventType, "开炉", "旧产品缺失时修复应记开炉而非转料");
    assert.equal(events[0].runId, out.data.runId);

    const analysis = await svc.call("queryBook", {
      kind: "analysis", start: BIZ_DATE, end: BIZ_DATE, furnaceCode: "F1",
    });
    assert.equal(analysis.success, true, analysis.errMsg);
    assert.equal(analysis.data[0].utilization[0].switches, 0);
  });
});

describe("switch-modal 弹窗选项与派发动作", () => {
  function mountSwitchModal() {
    let definition;
    const prevComponent = global.Component;
    const prevWx = global.wx;
    global.Component = (def) => { definition = def; };
    global.wx = { showToast() {} };
    const modPath = require.resolve("../../miniprogram/components/switch-modal/index");
    delete require.cache[modPath];
    try {
      require(modPath);
    } finally {
      global.Component = prevComponent;
      global.wx = prevWx;
    }
    const emitted = [];
    const instance = {
      ...definition.methods,
      data: structuredClone(definition.data),
      properties: { visible: false, furnace: {}, products: [], disabled: false },
      setData(patch) { Object.assign(this.data, patch); },
      triggerEvent(name, detail) { emitted.push({ name, detail }); },
      emitted,
      openWith(furnaceObj) {
        this.properties.furnace = furnaceObj;
        this.properties.visible = true;
        const observer = definition.observers["visible, furnace"] || definition.observers.visible;
        observer.call(this, true, furnaceObj);
      },
    };
    return instance;
  }

  test("停炉窑炉仅提供开炉选项，默认 actionType 为 start", () => {
    const modal = mountSwitchModal();
    modal.openWith({ furnaceCode: "F2", furnaceName: "2号炉", status: "stopped" });
    assert.equal(modal.data.actionType, "start");
    assert.deepEqual(modal.data.actionOptions.map((o) => o.value), ["start"]);

    modal.onPickProduct({ detail: { value: "KO-7" } });
    modal.onConfirm();
    assert.equal(modal.emitted.length, 1);
    assert.equal(modal.emitted[0].detail.actionType, "start");
    assert.equal(modal.emitted[0].detail.newProduct, "KO-7");
  });

  test("运行中窑炉提供转料和停炉选项，默认 actionType 为 switch", () => {
    const modal = mountSwitchModal();
    modal.openWith({ furnaceCode: "F1", furnaceName: "1号炉", status: "running", currentProduct: "奶黄" });
    assert.equal(modal.data.actionType, "switch");
    assert.deepEqual(modal.data.actionOptions.map((o) => o.value), ["switch", "stop"]);

    modal.onActionChange({ detail: { value: "stop" } });
    modal.onConfirm();
    assert.equal(modal.emitted.length, 1);
    assert.equal(modal.emitted[0].detail.actionType, "stop");
  });
});
