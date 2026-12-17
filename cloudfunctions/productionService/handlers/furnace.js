const { COLLECTIONS } = require("../shared/constants");
const { BusinessError, buildSwitchPlan, ensureFurnaceActive, readBizDate } = require("../shared/domainRules");
const { normalizeBizDateTime } = require("../shared/date");
const { findOne, readDoc } = require("../lib/db");
const { runMutation } = require("../lib/mutation");

async function findFurnace(code) {
  if (typeof code !== "string" || !code) throw new BusinessError("请选择窑炉");
  const furnace = await findOne(COLLECTIONS.FURNACES, { code });
  if (!furnace) throw new BusinessError("未找到对应窑炉");
  ensureFurnaceActive(furnace);
  return furnace;
}

async function readCurrentRun(transaction, furnace, { allowMissingProduct = false } = {}) {
  const run = await readDoc(transaction, COLLECTIONS.RUNS, furnace.currentRunId);
  const productMatches = run?.productCode === furnace.currentProduct ||
    (allowMissingProduct && !furnace.currentProduct);
  if (!run || run.status !== "active" || run.furnaceCode !== furnace.code || !productMatches) {
    throw new BusinessError("当前批次与炉况不一致，请联系管理员核对", "INCONSISTENT_RUN");
  }
  return run;
}

async function applySwitch(transaction, furnace, payload, ctx) {
  const plan = buildSwitchPlan(furnace, payload, ctx);
  ctx.before = { ...furnace };
  if (plan.finishRunPatch) {
    // 关闭旧批次时，允许修复炉况缺少 currentProduct 的历史脏数据；批次本身仍须在产且归属本炉。
    const run = await readCurrentRun(transaction, furnace, { allowMissingProduct: true });
    const { patch } = plan.finishRunPatch;
    if (run.startDate > patch.endDate || normalizeBizDateTime(run.startDate, run.startTime) > patch.endTime) {
      throw new BusinessError("切换时间早于当前批次开始时间", "STALE_FURNACE");
    }
    await transaction.collection(COLLECTIONS.RUNS).doc(run._id).update({ data: patch });
  }

  const runId = plan.newRunDoc
    ? (await transaction.collection(COLLECTIONS.RUNS).add({ data: plan.newRunDoc }))._id
    : "";

  await transaction.collection(COLLECTIONS.FURNACES).doc(furnace._id).update({
    data: plan.buildFurnacePatch(runId),
  });
  await transaction.collection(COLLECTIONS.EVENTS).add({ data: plan.buildEventDoc(runId) });
  return plan.buildResult(runId);
}

async function switchFurnaceState(payload, actor) {
  const initial = await findFurnace(payload.furnaceCode);
  return runMutation("switchFurnaceState", payload, actor, async (transaction, ctx) => {
    const furnace = await readDoc(transaction, COLLECTIONS.FURNACES, initial._id);
    return applySwitch(transaction, furnace, {
      furnaceCode: payload.furnaceCode,
      actionType: payload.actionType,
      newProduct: payload.newProduct,
      detail: payload.detail,
      bizDate: readBizDate(payload.bizDate, ctx.bizDate),
      expectedStateVersion: payload.expectedStateVersion ?? (initial.stateVersion || 0),
    }, ctx);
  });
}

module.exports = { applySwitch, findFurnace, readCurrentRun, switchFurnaceState };
