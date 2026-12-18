const cloudAdapter = require("./storage/cloudAdapter");
const session = require("./loginSession");
const { registry } = require("../plugins/index");
const { getPanel } = require("./workbenches");

// 测试凭据仅用于微信开发者工具里的本地数据模式。
const demoPassword = "kiln-demo-123";
const demoAccounts = new Map([
  ["demo-operator", "worker"],
  ["demo-leader", "manager"],
  ["demo-admin", "admin"],
]);

function canPreview() {
  const wxAccount = wx.getAccountInfoSync?.();
  return wxAccount?.miniProgram?.envVersion === "develop" &&
    wx.getSystemInfoSync?.().platform === "devtools";
}

function demoExample(role) {
  const username = [...demoAccounts].find(([, value]) => value === role)?.[0];
  return { username, password: demoPassword };
}

async function login(input, preview, isActive = () => true) {
  if (preview) {
    if (!canPreview()) throw new Error("本地角色演示仅在开发者工具中可用");
    const role = demoAccounts.get(input.username);
    if (!role || input.password !== demoPassword) throw new Error("演示账号或密码不正确");
    if (role !== input.role) throw new Error("演示账号与选择的身份不符");
    const appData = getApp().globalData;
    const active = session.get();
    const previousMode = active?.preview ? active.previousMode : appData.mode;
    session.save({ role, preview: true, previousMode, expiresAt: Infinity });
    appData.mode = "local";
    registry.configureForCloud(false);
    return role;
  }

  const result = await cloudAdapter.login(input);
  if (!isActive()) {
    if (result?.accessToken) await cloudAdapter.logout(result.accessToken).catch(() => {});
    return null;
  }
  if (!getPanel(result?.role) || result.role !== input.role || !result.accessToken ||
      !Number.isFinite(result.expiresAt) || result.expiresAt <= Date.now()) {
    if (result?.accessToken) await cloudAdapter.logout(result.accessToken).catch(() => {});
    throw new Error("账号与当前身份不符，请重新登录");
  }
  session.save(result);
  return result.role;
}

async function logout() {
  const active = session.get();
  session.clear();
  if (active?.preview) {
    getApp().globalData.mode = active.previousMode;
    registry.configureForCloud(active.previousMode !== "local");
  }
  if (active?.accessToken) await cloudAdapter.logout(active.accessToken);
}

module.exports = { login, logout, canPreview, demoExample };
