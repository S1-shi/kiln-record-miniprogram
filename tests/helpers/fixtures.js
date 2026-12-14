"use strict";

/** 测试数据工厂：字段形状与真实记录保持一致，缺省值取最典型的一天。 */

const BIZ_DATE = "2026-12-14";
const PREV_BIZ_DATE = "2026-12-13";

function furnace(overrides = {}) {
  return {
    _id: "F1",
    code: "F1",
    name: "1号炉",
    category: "production",
    sortOrder: 1,
    status: "running",
    currentProduct: "奶黄",
    currentRunId: "run1",
    stateVersion: 0,
    ...overrides,
  };
}

function run(overrides = {}) {
  return {
    _id: "run1",
    furnaceCode: "F1",
    productCode: "奶黄",
    startDate: "2026-12-12",
    startTime: "2026-12-12 08:00:00",
    endDate: "",
    endTime: "",
    status: "active",
    initialWeightKg: 1000,
    ...overrides,
  };
}

function output(overrides = {}) {
  return {
    _id: "out1",
    bizDate: BIZ_DATE,
    shift: "day",
    leaderName: "阳长发",
    furnaceCode: "F1",
    furnaceName: "1号炉",
    runId: "run1",
    productCode: "奶黄",
    weightKg: 100,
    recordedAt: `${BIZ_DATE} 09:00:00`,
    createdAtMs: 1,
    operatorOpenId: "u-operator",
    deleted: false,
    note: "",
    ...overrides,
  };
}

function energy(overrides = {}) {
  return {
    _id: `${BIZ_DATE}_day`,
    bizDate: BIZ_DATE,
    shift: "day",
    leaderName: "阳长发",
    gasM3: 2435,
    deleted: false,
    revision: 1,
    ...overrides,
  };
}

function actor(overrides = {}) {
  return {
    openId: "u-operator",
    role: "operator",
    canManage: false,
    canWrite: true,
    ...overrides,
  };
}

/** 生成 n 条产量记录，用于性能与规模测试。 */
function manyOutputs(count, overrides = {}) {
  const shifts = ["day", "mid", "night"];
  return Array.from({ length: count }, (_, index) => output({
    _id: `out_${index}`,
    furnaceCode: `F${(index % 5) + 1}`,
    furnaceName: `${(index % 5) + 1}号炉`,
    runId: `run_${(index % 5) + 1}`,
    shift: shifts[index % 3],
    weightKg: 100 + (index % 50),
    recordedAt: `${BIZ_DATE} ${String(8 + (index % 12)).padStart(2, "0")}:00:00`,
    createdAtMs: index,
    ...overrides,
  }));
}

module.exports = { BIZ_DATE, PREV_BIZ_DATE, furnace, run, output, energy, actor, manyOutputs };
