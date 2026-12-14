const assert = require("node:assert/strict");
const rules = require("../shared/domainRules");
const calc = require("../shared/reportCalc");
const local = require("../miniprogram/core/storage/localAdapter");

module.exports = async function verifyFeatures() {
  const bizDate = "2026-12-07";
  const ctx = { bizDate, nowStr: bizDate + " 10:30:00", shift: "day", nowMs: Date.now(), operatorOpenId: "alice" };
  const furnace = { code: "F1", status: "running", currentProduct: "A", currentRunId: "batch", stateVersion: 2 };
  const sample = { furnaceCode: "F1", productCode: "A", weightKg: 20 };
  {
    const payload = { ...sample, timeStr: "18:30", bizDate: "2026-12-06" };
    assert.throws(() => rules.prepareOutputCreation(furnace, { ...payload, shift: "day" }, ctx), /班次/);
    assert.equal(rules.prepareOutputCreation(furnace, payload, ctx).buildDoc("r").shift, "mid");
    assert.equal(rules.prepareEventCreation(furnace,{ ...payload, eventType: "加料", timeStr: "07:59" }, ctx).shift, "night");
  }
  console.log("[PASS] 扩展业务规则及操作回归");
};
