const accountService = require("../../core/accountService");
const dataService = require("../../core/dataService");
const { getPanel, identities } = require("../../core/workbenches");
const ui = require("../../utils/ui");

const ROLE_ACCENTS = { worker: "ember", manager: "teal", admin: "indigo" };

Page({
  data: {
    identities,
    mode: "blocked",
    canPreview: false,
    preview: false,
    role: "",
    roleName: "",
    roleAccent: "",
    username: "",
    password: "",
    passwordVisible: false,
    openId: "",
    error: "",
    submitting: false,
  },

  onLoad(options = {}) {
    const { mode, label } = dataService.getModeInfo();
    const canPreview = accountService.canPreview();
    this.setData({
      mode,
      canPreview,
      preview: canPreview && (mode === "local" || options.preview === "1"),
      error: mode === "blocked" ? label : options.retry === "1" ? "请重新登录" : "",
    });
  },

  onHide() {
    this._attempt = null;
    this.setData({ password: "", passwordVisible: false, submitting: false });
  },

  onUnload() {
    this._attempt = null;
  },

  chooseRole(event) {
    const role = event.currentTarget.dataset.role;
    const panel = getPanel(role);
    if (!panel || this.data.submitting || (!this.data.preview && this.data.mode !== "cloud")) return;
    this.setData({
      role, roleName: panel.label, roleAccent: ROLE_ACCENTS[role] || "",
      username: "", password: "", passwordVisible: false, error: "", openId: "",
    });
  },

  changeRole() {
    if (!this.data.submitting) {
      this.setData({ role: "", roleName: "", roleAccent: "", password: "", passwordVisible: false, error: "" });
    }
  },

  togglePreview() {
    if (!this.data.canPreview || this.data.submitting) return;
    const preview = !this.data.preview;
    this.setData({ preview, role: "", roleName: "", roleAccent: "", username: "", password: "", passwordVisible: false, error: "" });
  },

  useDemoAccount() {
    if (this.data.preview && this.data.role && !this.data.submitting) {
      this.setData(accountService.demoExample(this.data.role));
    }
  },

  inputUsername(event) { this.setData({ username: event.detail.value }); },
  inputPassword(event) { this.setData({ password: event.detail.value }); },
  togglePassword() { this.setData({ passwordVisible: !this.data.passwordVisible }); },

  copyOpenId() {
    if (this.data.openId) wx.setClipboardData({
      data: this.data.openId,
      fail: () => ui.toast("暂时无法复制，可长按选中 OpenID"),
    });
  },

  async onLogin() {
    if (this.data.submitting || !this.data.role) return;
    const { role, password, preview } = this.data;
    const username = this.data.username.trim();
    if (!username || !password) {
      this.setData({ error: "请输入账号和密码" });
      return;
    }
    const attempt = {};
    this._attempt = attempt;
    this.setData({ submitting: true, error: "", openId: "" });
    try {
      const grantedRole = await accountService.login({ role, username, password }, preview, () => this._attempt === attempt);
      if (this._attempt !== attempt || !grantedRole) return;
      const destination = getPanel(grantedRole).url;
      await new Promise((resolve, reject) => wx.reLaunch({
        url: destination,
        success: resolve,
        fail: () => reject(new Error("暂时无法打开工作台，请重试")),
      }));
    } catch (error) {
      if (this._attempt === attempt) this.setData({
        error: error.message || "登录失败，请重试",
        openId: typeof error.openId === "string" ? error.openId : "",
      });
    } finally {
      if (this._attempt === attempt) {
        this._attempt = null;
        this.setData({ password: "", passwordVisible: false, submitting: false });
      }
    }
  },
});
