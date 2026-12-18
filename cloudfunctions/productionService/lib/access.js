const { COLLECTIONS, ROLES, normalizeRole } = require("../shared/constants");
const { BusinessError } = require("../shared/domainRules");
const { db, readDoc } = require("./db");

function activeGrantFor(role, rawRole, user, nowMs) {
  if (role !== ROLES.WORKER || !user) return null;
  const grant = user.writeGrant;
  if (grant && typeof grant === "object") {
    const untilMs = grant.untilMs;
    if (untilMs === null || (typeof untilMs === "number" && Number.isFinite(untilMs) && untilMs > nowMs)) {
      return grant;
    }
    return null;
  }
  // 兼容迁移前的旧 operator；完成 migrateAccounts 后由显式长期授权接管。
  if (rawRole === "operator") {
    return { untilMs: null, grantedBy: "legacy", grantedAt: "", reason: "旧角色兼容" };
  }
  return null;
}

function grantSummary(grant) {
  if (!grant) return null;
  return {
    untilMs: grant.untilMs === null ? null : grant.untilMs,
    grantedAt: grant.grantedAt || "",
    reason: grant.reason || "",
  };
}

async function getAccess(openId, authUid) {
  if (!openId) throw new BusinessError("请通过微信小程序登录", "UNAUTHENTICATED");
  const bootstrapAdmins = (process.env.KILN_ADMIN_OPENIDS || "").split(/[\s,]+/);
  let user = null;
  let rawRole = "";
  if (authUid === undefined && bootstrapAdmins.includes(openId)) {
    rawRole = ROLES.ADMIN;
  } else {
    try {
      user = await readDoc(db, COLLECTIONS.USERS, openId);
    } catch (error) {
      const detail = String(error.errMsg || error.message || "");
      if ((error.code || error.errCode) !== "DATABASE_COLLECTION_NOT_EXIST" &&
          !/DATABASE_COLLECTION_NOT_EXIST|collection\s+(?:does\s+not|not)\s+exist/i.test(detail)) throw error;
    }
    if (authUid !== undefined && (!user || user.authUid !== authUid || user.active === false)) {
      throw new BusinessError("账号尚未绑定当前微信或已停用，请联系管理员", "ACCESS_PENDING");
    }
    if (user && user.active !== false && normalizeRole(user.role)) rawRole = user.role;
  }
  const role = normalizeRole(rawRole);
  const activeGrant = activeGrantFor(role, rawRole, user, Date.now());
  const canManage = role === ROLES.ADMIN;
  const canManageBusiness = role === ROLES.MANAGER || canManage;
  return {
    openId,
    role,
    canManage,
    canManageBusiness,
    canWrite: canManageBusiness || Boolean(activeGrant),
    writeGrant: grantSummary(activeGrant),
  };
}

function requireAccess(actor, permission) {
  if (!actor.role) throw new BusinessError("请在配置页查看 OpenID，联系系统管理员开通权限", "ACCESS_PENDING");
  if (permission === "admin" && !actor.canManage) {
    throw new BusinessError("此操作仅限管理员", "FORBIDDEN");
  }
  if (permission === "write" && !actor.canWrite) {
    throw new BusinessError("当前账号只有查看权限", "FORBIDDEN");
  }
}

module.exports = { getAccess, requireAccess };
