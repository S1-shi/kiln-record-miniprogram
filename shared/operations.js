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

const readers = {
  async audit(store, p, actor, ctx) {
    requireManager(actor);
    return store.list(C.AUDIT, { bizDate: readBizDate(p.bizDate, ctx.bizDate) });
  },
};

const commands = {};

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
