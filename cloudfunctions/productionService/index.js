const { cloud } = require("./lib/db");
const { getAccess, requireAccess } = require("./lib/access");
const { BusinessError } = require("./shared/domainRules");
const platformAuth = require("./lib/platformAuth");
const { ROLES } = require("./shared/constants");
const operations = require("./handlers/operations");
const master = require("./handlers/master");
const furnace = require("./handlers/furnace");
const records = require("./handlers/records");
const report = require("./handlers/report");

/**
 * Action 路由表（插件式扩展：新增能力只需在此注册 handler）
 */
const ACTION_HANDLERS = new Map([
  ["queryBook", ["read", operations.queryBook]],
  ["operate", ["write", operations.operate]],
  ["getAccess", ["identity", (_, actor) => ({...actor,
    noticeTemplate:actor.canManageBusiness ? require("./lib/reminders").template(process.env) : "",
  })]],
  ["initCollections", ["admin", master.initCollections]],
  ["getMasterData", ["read", master.getMasterData]],
  ["manageMasterData", ["admin", master.manageMasterData]],
  ["setPluginEnabled", ["admin", master.setPluginEnabled]],
  ["migrateAccounts", ["admin", master.migrateAccounts]],
  ["switchFurnaceState", ["write", furnace.switchFurnaceState]],
  ["addOutputRecord", ["write", records.addOutputRecord]],
  ["addTempRecord", ["write", records.addTempRecord]],
  ["addProcessEvent", ["write", records.addProcessEvent]],
  ["saveEnergyRecord", ["write", records.saveEnergyRecord]],
  ["deleteRecord", ["write", records.deleteRecord]],
  ["getDashboard", ["read", report.getDashboard]],
  ["getDailyReport", ["read", report.getDailyReport]],
  ["getRecordContext", ["read", report.getRecordContext]],
  ["getRecordHints", ["read", report.getRecordHints]],
  ["exportDailyCsv", ["read", report.exportDailyCsv]],
]);

exports.main = async (event) => {
  const action = event && (event.action || event.type);

  const route = ACTION_HANDLERS.get(action);
  if (!route && action !== "accountLogin" && action !== "accountLogout") {
    return { success: false, code: "UNKNOWN_ACTION", errMsg: "未知操作" };
  }

  try {
    const payload = event.payload === undefined ? event : event.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new BusinessError("无效的请求参数");
    }
    const { OPENID, ENV } = cloud.getWXContext();
    if (!OPENID) throw new BusinessError("请从微信小程序打开", "UNAUTHENTICATED");
    const env = process.env.KILN_AUTH_ENV || ENV || process.env.TCB_ENV;
    const requireAccountAuth = process.env.KILN_ACCOUNT_AUTH_REQUIRED === "1";
    if (action === "accountLogin") {
      if (!requireAccountAuth) throw new BusinessError("账号登录尚未启用", "AUTH_UNAVAILABLE");
      if (!Object.values(ROLES).includes(payload.role)) throw new BusinessError("请选择有效的登录身份");
      const session = await platformAuth.signIn(env, payload.username, payload.password);
      try {
        const actor = await getAccess(OPENID, session.uid);
        if (actor.role !== payload.role) throw new BusinessError("此账号与选择的身份不符", "FORBIDDEN");
        return { success: true, data: { role: actor.role, accessToken: session.accessToken, expiresAt: session.expiresAt } };
      } catch (error) {
        await platformAuth.signOut(env, session.accessToken).catch(() => {});
        if (error instanceof BusinessError && error.code === "ACCESS_PENDING") {
          return { success: false, code: error.code, errMsg: error.message, data: { openId: OPENID } };
        }
        throw error;
      }
    }
    if (action === "accountLogout") {
      await platformAuth.signOut(env, event.accessToken);
      return { success: true, data: null };
    }
    const uid = requireAccountAuth ? await platformAuth.verify(env, event.accessToken) : undefined;
    const actor = await getAccess(OPENID, uid);
    const [permission, handler] = route;
    if (permission !== "identity") requireAccess(actor, permission);
    const data = await handler(payload, actor);
    return { success: true, data };
  } catch (error) {
    if (error instanceof BusinessError) {
      return { success: false, code: error.code, errMsg: error.message };
    }
    console.error("[productionService]", {
      action,
      code: error.code || error.errCode,
      requestId: error.requestId,
      stack: error.stack || String(error),
    });
    return { success: false, code: "SERVICE_ERROR", errMsg: "云服务暂时不可用，请稍后重试" };
  }
};
