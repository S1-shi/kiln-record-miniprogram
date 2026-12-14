const { COLLECTIONS: C } = require("./constants");
const { BusinessError, readBizDate } = require("./domainRules");

function check(ok, message, code) {
  if (!ok) throw new BusinessError(message, code);
}

function text(value, max = 120, required = true) {
  check(typeof value === "string" && value.trim().length <= max && (!required || value.trim()), "请核对文本及长度");
  return value.trim();
}

function number(value, zero = false) {
  check(["number", "string"].includes(typeof value) && /^\d{1,9}(\.\d{1,2})?$/.test(String(value)) &&
    (zero || Number(value) > 0), "请输入有效数值，最多两位小数");
  return Number(value);
}

function key(id) {
  check(typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id), "无效记录编号");
  return id;
}

function requireManager(actor) {
  check(actor.canManage || actor.role === "leader", "需要班组长或管理员权限", "FORBIDDEN");
}

function version(row, payload) {
  check((row?.revision || 0) === payload.revision, "记录已变更，请刷新", "STALE_RECORD");
}

function auditEntry(ctx, action, target, before, after, reason) {
  return { bizDate: ctx.bizDate, createdAt: ctx.nowStr, createdAtMs: ctx.nowMs,
    operator: ctx.operatorOpenId || "demo", action, target: target || "",
    before: before || null, after: after || null, reason: reason || "" };
}

const recordFields = {
  [C.OUTPUTS]: ["weightKg","note"], [C.EVENTS]: ["detail"],
  [C.TEMPERATURES]: ["actualTemp","furnaceTemp","avgFurnaceTemp","note"], [C.ENERGIES]: ["gasM3","note"],
};

function stateEvent(r) {
  return !!r.stateChange || (!r.historyOnly && ["开炉","转料","停炉"].includes(r.eventType));
}

const readers = {
  async history(store, p, actor, ctx) {
    const bizDate = readBizDate(p.bizDate, ctx.bizDate);
    const results = await Promise.all(Object.keys(recordFields).map(async table => {
      const rows = await store.list(table, { bizDate });
      return rows.filter(r => !r.deleted).map(({operatorOpenId, deletedBy, ...r}) => ({
        ...r, table, mine: !!actor.openId && actor.openId === operatorOpenId,
        editable: !stateEvent(r) && (actor.canManage || (actor.canWrite && !!actor.openId && actor.openId === operatorOpenId)),
      }));
    }));
    return [].concat(...results);
  },
  async employees(store, p, actor) {
    check(actor.canManage, "仅管理员可查看", "FORBIDDEN");
    const rows = await store.list(C.USERS, {});
    return rows.map(({ _id, name, role, team, active, revision }) => ({
      _id, name: name || "", role, team: team || "", active: active !== false, revision: revision || 0,
    }));
  },
  async audit(store, p, actor, ctx) {
    requireManager(actor);
    const rows = await store.list(C.AUDIT, { bizDate: readBizDate(p.bizDate, ctx.bizDate) });
    return actor.canManage ? rows : rows.filter(r => r.action !== "employee");
  },
};

const commands = {
  async correct(store, p, actor, ctx) {
    check(typeof p.table === "string" && Object.prototype.hasOwnProperty.call(recordFields,p.table),"无效台账");
    const old = await store.get(p.table, key(p.id));
    check(old && !old.deleted && !stateEvent(old) && (actor.canManage || old.operatorOpenId === actor.openId),
      "仅本人或管理员可纠错，炉况变更除外","FORBIDDEN");
    version(old, p);
    text(p.reason);
    ctx.before = old;
    const { _id, ...data } = old;
    if (p.revoke === true) {
      Object.assign(data,{deleted:true,deletedBy:actor.openId || "demo",deletedAt:ctx.nowStr});
    } else {
      for (const field of recordFields[p.table]) {
        if (field === "note" || field === "detail") data[field] = text(p[field] ?? "",200,false);
        else if (field.endsWith("Temp")) {
          data[field] = p[field] == null || p[field] === "" ? null : number(p[field],true);
        } else data[field] = number(p[field],field === "gasM3");
      }
      if (p.table === C.TEMPERATURES) check([data.actualTemp,data.furnaceTemp,data.avgFurnaceTemp].some(v => v !== null),"请至少保留一项温度");
      if (p.table === C.ENERGIES && data.gasM3 !== old.gasM3) {
        data.meterStart = null;
        data.meterEnd = null;
      }
    }
    return store.put(p.table, _id, { ...data, revision:p.revision+1, updatedAt:ctx.nowStr,updatedAtMs:ctx.nowMs });
  },

  async employee(store, p, actor, ctx) {
    check(actor.canManage, "仅管理员可授权", "FORBIDDEN");
    const id = key(p.openId);
    check(id !== actor.openId && !store.isBootstrap?.(id), "不可更改本人或环境管理员");
    check(["admin","leader","operator","viewer"].includes(p.role) && ["启用","停用"].includes(p.active), "无效角色或状态");
    const old = await store.get(C.USERS, id);
    version(old, p);
    ctx.before = old;
    const { _id, ...previous } = old || {};
    return store.put(C.USERS, id, { ...previous, role:p.role, active:p.active === "启用",
      name:text(p.name,30), team:text(p.team,40,false), revision:p.revision+1, updatedAt:ctx.nowStr });
  },
};

async function query(store, p, actor, ctx) {
  check(typeof p.kind === "string" && Object.prototype.hasOwnProperty.call(readers, p.kind), "无效台账");
  const rows = await readers[p.kind](store, p, actor, ctx);
  return rows.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
}

async function execute(store, p, actor, ctx) {
  check(actor.canWrite, "只读账号", "FORBIDDEN");
  check(typeof p.op === "string" && Object.prototype.hasOwnProperty.call(commands, p.op), "无效操作");
  return commands[p.op](store, p, actor, ctx);
}

module.exports = { query, execute, auditEntry, check, text, key, version, number, requireManager };
