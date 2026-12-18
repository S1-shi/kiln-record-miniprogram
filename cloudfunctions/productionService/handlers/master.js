const { COLLECTIONS, ROLES, DEFAULT_FURNACES, DEFAULT_PRODUCTS, DEFAULT_STAFF } = require("../shared/constants");
const { BusinessError, assertFurnaceIdle, prepareMasterMutation } = require("../shared/domainRules");
const { uniqueBy } = require("../shared/recordData");
const { db, fetchAll, readDoc } = require("../lib/db");
const { runMutation, stableId } = require("../lib/mutation");

const MASTER_COLLECTIONS = new Map([
  ["furnace", COLLECTIONS.FURNACES],
  ["product", COLLECTIONS.PRODUCTS],
  ["staff", COLLECTIONS.STAFF],
]);

async function ensureCollections() {
  for (const name of Object.values(COLLECTIONS)) {
    try {
      await db.createCollection(name);
    } catch (error) {
      // 只有确认集合可读取时才把创建失败视为重复初始化。
      try {
        await db.collection(name).limit(1).get();
      } catch (_) {
        throw error;
      }
    }
  }
}

async function catalogMutation(action, payload, actor, load, apply) {
  // 事务只支持按文档 ID 访问。配置列表在事务外读取，再在事务内对照版本。
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = await readDoc(db, COLLECTIONS.SETTINGS, "catalog");
    const revision = state?.revision || 0;
    const rows = await load();
    try {
      return await runMutation(action, payload, actor, async (transaction, ctx) => {
        const current = await readDoc(transaction, COLLECTIONS.SETTINGS, "catalog");
        if ((current?.revision || 0) !== revision) {
          throw new BusinessError("配置正在更新，请稍后重试", "CATALOG_CHANGED");
        }
        await transaction.collection(COLLECTIONS.SETTINGS).doc("catalog").set({
          data: { revision: revision + 1 },
        });
        return apply(transaction, rows, ctx);
      });
    } catch (error) {
      if (error.code !== "CATALOG_CHANGED" || attempt === 4) throw error;
    }
  }
}

async function seedFurnaces(transaction, { nowStr, bizDate }) {
  for (const furnace of DEFAULT_FURNACES) {
    let currentRunId = "";
    if (furnace.status === "running" && furnace.currentProduct) {
      const run = await transaction.collection(COLLECTIONS.RUNS).add({
        data: {
          furnaceCode: furnace.code,
          productCode: furnace.currentProduct,
          startDate: bizDate,
          startTime: nowStr,
          endDate: "",
          endTime: "",
          status: "active",
          initialWeightKg: 0,
          createdAt: nowStr,
        },
      });
      currentRunId = run._id;
    }
    await transaction.collection(COLLECTIONS.FURNACES).doc(furnace.code).set({
      data: { ...furnace, currentRunId, updatedAt: nowStr, stateVersion: 0, stateChangedAt: nowStr },
    });
  }
}

async function initCollections(payload, actor) {
  await ensureCollections();
  const tables = Array.from(MASTER_COLLECTIONS.values());
  return catalogMutation("initCollections", payload, actor,
    () => Promise.all(tables.map((name) => db.collection(name).limit(1).get())),
    async (transaction, [furnaces, products, staff], ctx) => {
      if (!furnaces.data.length) await seedFurnaces(transaction, ctx);

      if (!products.data.length) {
        for (const [i, code] of DEFAULT_PRODUCTS.entries()) {
          await transaction.collection(COLLECTIONS.PRODUCTS).doc(stableId(code)).set({
            data: { code, active: true, sortOrder: i + 1, createdAt: ctx.nowStr },
          });
        }
      }

      if (!staff.data.length) {
        for (const person of DEFAULT_STAFF) {
          await transaction.collection(COLLECTIONS.STAFF).doc(stableId(person.name)).set({
            data: { ...person, createdAt: ctx.nowStr },
          });
        }
      }
      return { collections: Object.values(COLLECTIONS) };
    });
}

function bySortOrder(a, b) {
  return (a.sortOrder || 0) - (b.sortOrder || 0);
}

async function getFurnaces({ includeInactive = false } = {}) {
  const furnaces = uniqueBy(await fetchAll(COLLECTIONS.FURNACES), "code").sort(bySortOrder);
  return includeInactive ? furnaces : furnaces.filter((furnace) => furnace.active !== false);
}

async function getProducts() {
  return uniqueBy(await fetchAll(COLLECTIONS.PRODUCTS), "code").filter((p) => p.active !== false).sort(bySortOrder);
}

async function getPluginOverrides() {
  const settings = await readDoc(db, COLLECTIONS.SETTINGS, "plugins");
  return settings?.overrides || {};
}

async function getMasterData() {
  const [furnaces, products, staffRows, pluginOverrides] = await Promise.all([
    getFurnaces(), getProducts(), fetchAll(COLLECTIONS.STAFF), getPluginOverrides(),
  ]);
  const staff = uniqueBy(staffRows, "name").filter((person) => person.active !== false);
  return { furnaces, products, staff, pluginOverrides };
}

async function manageMasterData(payload, actor) {
  const colName = MASTER_COLLECTIONS.get(payload.entity);
  if (!colName) throw new BusinessError("不支持的配置操作");
  return catalogMutation("manageMasterData", payload, actor,
    () => (payload.op === "add" || payload.entity === "furnace") ? fetchAll(colName) : [],
    async (transaction, rows, ctx) => {
      const plan = prepareMasterMutation(payload, {
        nowStr: ctx.nowStr,
        existingProducts: uniqueBy(rows, "code"),
        existingStaff: uniqueBy(rows, "name"),
        existingFurnaces: uniqueBy(rows, "code"),
      });
      if (plan.kind === "reactivate" || plan.kind === "softRemove") {
        ctx.before = await readDoc(transaction, colName, plan.targetId);
        if (!ctx.before) {
          throw new BusinessError(payload.entity === "furnace" ? "未找到对应窑炉" : "未找到对应配置项");
        }
        if (payload.entity === "furnace") {
          if (plan.kind === "softRemove") {
            assertFurnaceIdle(ctx.before, "运行中的窑炉不能移除，请先停炉");
          } else {
            assertFurnaceIdle(ctx.before, "该窑炉存在未结束的运行状态，请先核对后再恢复");
            if (ctx.before.active !== false) {
              throw new BusinessError("窑炉编号或名称已存在");
            }
          }
        }
        ctx.auditResult = { ...ctx.before, ...plan.patch };
        await transaction.collection(colName).doc(plan.targetId).update({ data: plan.patch });
        return plan.result;
      }
      const id = plan.doc.code && payload.entity === "furnace" ? plan.doc.code : stableId(plan.doc.code || plan.doc.name);
      await transaction.collection(colName).doc(id).set({ data: plan.doc });
      return plan.buildResult(id);
    });
}

async function setPluginEnabled(payload, actor) {
  const { id, enabled } = payload;
  if (typeof id !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(id) ||
      ["output", "constructor", "prototype"].includes(id) || typeof enabled !== "boolean") {
    throw new BusinessError("无效的模块设置");
  }
  return runMutation("setPluginEnabled", payload, actor, async (transaction,ctx) => {
    const settings = await readDoc(transaction, COLLECTIONS.SETTINGS, "plugins");
    ctx.before = settings?.overrides || {};
    const overrides = { ...settings?.overrides, [id]: enabled };
    await transaction.collection(COLLECTIONS.SETTINGS).doc("plugins").set({ data: { overrides } });
    return overrides;
  });
}

async function migrateAccounts(payload, actor) {
  const rows = await fetchAll(COLLECTIONS.USERS);
  return runMutation("migrateAccounts", payload, actor, async (transaction, ctx) => {
    let migrated = 0;
    let granted = 0;
    for (const row of rows) {
      const legacyRole = row.role;
      if (!["viewer", "operator", "leader"].includes(legacyRole)) continue;
      const current = await readDoc(transaction, COLLECTIONS.USERS, row._id);
      if (!current || !["viewer", "operator", "leader"].includes(current.role)) continue;
      const role = current.role === "leader" ? ROLES.MANAGER : ROLES.WORKER;
      const patch = {
        role,
        revision: (current.revision || 0) + 1,
        updatedAt: ctx.nowStr,
      };
      if (current.role === "operator" && !current.writeGrant) {
        patch.writeGrant = {
          untilMs: null,
          grantedBy: "migration",
          grantedAt: ctx.nowStr,
          reason: "存量 operator 角色迁移",
        };
        granted++;
      } else if (role !== ROLES.WORKER) {
        patch.writeGrant = null;
      }
      if (legacyRole === "viewer") patch.writeGrant = current.writeGrant || null;
      await transaction.collection(COLLECTIONS.USERS).doc(current._id).update({ data: patch });
      migrated++;
    }
    return { migrated, granted, total: rows.length };
  });
}

module.exports = {
  initCollections,
  getMasterData,
  getFurnaces,
  getProducts,
  getPluginOverrides,
  manageMasterData,
  setPluginEnabled,
  migrateAccounts,
};
