const dataService = require("../../core/dataService");
const accountService = require("../../core/accountService");
const session = require("../../core/loginSession");
const { registry } = require("../../plugins/index");
const ui = require("../../utils/ui");

const { books, permitted } = require("../book/books");

const GROUPS = [
  { title: "班组日常", tab: "production", quick: true, kinds: ["tasks", "handover", "gaps", "history"] },
  { title: "生产与质量", tab: "production", kinds: ["plans", "trace", "quality", "issues"] },
  { title: "设备与库存", tab: "production", kinds: ["service", "raw", "finished", "costs"] },
  { title: "人员与日志", tab: "system", kinds: ["employees", "workers", "audit"] },
];

const SHORT_NAMES = {
  handover: "交接班", history: "历史纠错", issues: "异常处理", quality: "质检复检",
  service: "设备维保", employees: "员工权限", workers: "写入授权",
};

function menuFor(access) {
  if (!access.role) return [];
  return GROUPS.map(({ kinds, ...group }) => ({
    ...group,
    links: kinds.filter(kind => permitted(access, books[kind]))
      .map(kind => ({ kind, label: SHORT_NAMES[kind] || books[kind].name })),
  })).filter(group => group.links.length);
}

const MASTER_ITEM_BUILDERS = {
  furnace: (value) => ({ name: value, category: "production" }),
  product: (value) => ({ code: value }),
  staff: (value) => ({ name: value, role: "班组长" }),
};

Page({
  data: {
    modeInfo: { mode: "local", env: "", label: "" },
    access: {},
    tabs: [
      { id: "production", title: "生产管理" },
      { id: "master", title: "基础资料" },
      { id: "system", title: "系统设置" },
    ],
    tab: "production",
    groups: [],
    submitting: false,
    plugins: [],
    furnaces: [],
    products: [],
    staff: [],
    resetTokens: {
      furnace: 0,
      product: 0,
      staff: 0,
    },
  },

  onShow() {
    this.setData({ hasAccountSession: Boolean(session.get()) });
    this.loadData();
  },

  switchIdentity() {
    const preview = session.get()?.preview;
    void accountService.logout().catch(() => ui.toast("平台退出请求暂未完成"));
    wx.reLaunch({ url: preview ? "/pages/login/index?preview=1" : "/pages/login/index" });
  },

  onTabChange(e) {
    if (!this._submitting) this.setData({ tab: e.detail.id });
  },

  async loadData() {
    const seq = this._loadSeq = (this._loadSeq || 0) + 1;
    this.setData({ modeInfo: dataService.getModeInfo() });
    try {
      const access = await dataService.getAccess();
      if (seq !== this._loadSeq) return;
      this.setData({ access, groups: menuFor(access) });
      if (!access.role) return;
      const master = await dataService.getMasterData();
      if (seq !== this._loadSeq) return;
      registry.applyCloudOverrides(master.pluginOverrides);
      this.setData({
        plugins: registry.listAll(),
        furnaces: master.furnaces || [],
        products: master.products || [],
        staff: master.staff || [],
      });
    } catch (err) {
      if (seq === this._loadSeq) ui.toast(err.message || "加载配置失败");
    }
  },

  subscribe(e) {
    const templateId=this.data.access.noticeTemplate;
    if (!templateId || this._submitting) return;
    const change=active=>ui.withSubmission(this,async()=>{
      try {
        await dataService.operate({op:"notice",templateId,active});
        ui.success(active?"已订阅一次":"已停止提醒");
      } catch(error) { ui.toast(error.message); }
    });
    if (e.currentTarget.dataset.stop) return change(false);
    wx.requestSubscribeMessage({tmplIds:[templateId],success:r=>{
      if (r[templateId]==="accept") change(true);
      else ui.toast("未获得订阅授权");
    },fail:()=>ui.toast("请检查订阅权限及模板")});
  },

  async onTogglePlugin(e) {
    if (!this.data.access.canManage) return;
    const id = e.currentTarget.dataset.id;
    const enabled = Boolean(e.detail.value);
    return ui.withSubmission(this, async () => {
      try {
        if (this.data.modeInfo.mode === "cloud") {
          registry.applyCloudOverrides(await dataService.setPluginEnabled(id, enabled));
        } else {
          registry.setEnabled(id, enabled);
        }
        ui.toast(enabled ? "已启用模块" : "已关闭模块");
      } catch (err) {
        ui.toast(err.message || "更新模块设置失败");
      } finally {
        this.setData({ plugins: registry.listAll() });
      }
    });
  },

  async onInitCloud() {
    if (!this.data.access.canManage || this.data.modeInfo.mode !== "cloud") return;
    return ui.withSubmission(this, async () => {
      try {
        const res = await ui.withLoading("正在初始化...", () => dataService.initCloudCollections());
        await ui.alert("初始化完成", `已确认 ${res.collections.length} 个云数据库集合。`);
        await this.loadData();
      } catch (err) {
        await ui.alert("初始化失败", err.message || "请检查云函数部署状态");
      }
    });
  },

  async onResetDemo() {
    if (this.data.modeInfo.mode !== "local") return;
    return ui.withSubmission(this, async () => {
      const ok = await ui.confirm("重置演示数据", "本机演示记录和台账将被示例数据替换，确定重置？");
      if (!ok) return;
      try {
        dataService.resetLocalDemoData();
        ui.success("已重置");
        await this.loadData();
      } catch (err) {
        ui.toast(err.message || "重置失败");
      }
    });
  },

  async onAddMasterItem(e) {
    const { entity, value } = e.detail;
    const buildItem = MASTER_ITEM_BUILDERS[entity];
    if (!this.data.access.canManage || typeof buildItem !== "function") return;

    return ui.withSubmission(this, async () => {
      try {
        await dataService.manageMasterData({ entity, op: "add", item: buildItem(value) });
        this.setData({ [`resetTokens.${entity}`]: (this.data.resetTokens[entity] || 0) + 1 });
        ui.success("已添加");
        await this.loadData();
      } catch (err) {
        ui.toast(err.message || "添加失败");
      }
    });
  },

  async onRemoveMasterItem(e) {
    if (!this.data.access.canManage) return;
    const { entity, id, label } = e.detail;
    const message = entity === "furnace"
      ? `确定移除「${label}」吗？历史报表将保留，后续重新添加同名窑炉可恢复。`
      : `确定移除「${label}」吗？`;
    return ui.withSubmission(this, async () => {
      const ok = await ui.confirm("确认移除", message);
      if (!ok) return;
      try {
        await dataService.manageMasterData({ entity, op: "remove", id });
        ui.success("已移除");
        await this.loadData();
      } catch (err) {
        ui.toast(err.message || "移除失败");
      }
    });
  },
});
