const dataService = require("../../core/dataService");
const { navigateToRecord } = require("../../core/navigationIntent");
const { registry } = require("../../plugins/index");
const { todayEast8BizDate } = require("../../shared/date");
const { buildDailyActivities } = require("../../utils/activityFeed");
const ui = require("../../utils/ui");

Page({
  data: {
    bizDate: "",
    ready: false,
    canWrite: false,
    canSwitch: false,
    submitting: false,
    loadError: "",
    modeInfo: { mode: "local", label: "" },
    showEnergyKpi: true,
    quickActions: [],
    feedAction: null,
    activityCategories: [],
    runningCount: 0,
    products: [],
    switchVisible: false,
    switchTarget: {},
    drawerVisible: false,
    pageStyle: "",
    activities: [],
    report: {
      grandTotalWeightKg: 0,
      grandTotalGasM3: 0,
      shiftSummaries: [],
      furnaceReports: [],
    },
  },

  onLoad() {
    this.setData({ bizDate: todayEast8BizDate() });
  },

  onShow() {
    if (!this._submitting && this.data.switchVisible) {
      this.syncOverlayState(false, this.data.drawerVisible);
    }
    if (!this._datePinned) this.setData({ bizDate: todayEast8BizDate() });
    return this.loadData();
  },

  onPullDownRefresh() {
    this.onShow().finally(() => wx.stopPullDownRefresh());
  },

  async loadData() {
    const seq = this._loadSeq = (this._loadSeq || 0) + 1;
    const bizDate = this.data.bizDate;
    this.setData({ modeInfo: dataService.getModeInfo(), ready: false, loadError: "" });

    try {
      const { report, products, canWrite, pluginOverrides } = await dataService.getDashboard(bizDate);
      if (seq !== this._loadSeq || bizDate !== this.data.bizDate) return;
      registry.applyCloudOverrides(pluginOverrides);

      const furnaceReports = report.furnaceReports || [];
      const activities = buildDailyActivities(report, registry.listEnabled());

      this.setData({
        ready: true,
        canWrite,
        canSwitch: canWrite && bizDate === todayEast8BizDate(),
        showEnergyKpi: registry.isEnabled("energy"),
        quickActions: canWrite ? registry.listFurnaceQuickActions() : [],
        feedAction: canWrite ? registry.getPrimaryFeedAction() : null,
        activityCategories: registry.listActivityCategories(),
        runningCount: furnaceReports.filter((f) => f.status === "running").length,
        products: products || [],
        activities,
        report: {
          grandTotalWeightKg: report.grandTotalWeightKg || 0,
          gasCount: report.gasCount || 0,
          grandTotalGasM3: report.grandTotalGasM3 || 0,
          shiftSummaries: report.shiftSummaries || [],
          furnaceReports,
        },
      });
    } catch (err) {
      if (seq === this._loadSeq && bizDate === this.data.bizDate) {
        this.setData({ loadError: err.message || "加载数据失败" });
      }
    }
  },

  onDateChange(e) {
    if (this._submitting) return;
    this._datePinned = e.detail.value !== todayEast8BizDate();
    this.syncOverlayState(false, false);
    this.setData({ bizDate: e.detail.value });
    return this.loadData();
  },

  goSettings() {
    wx.switchTab({ url: "/pages/settings/index" });
  },

  onQuickRecord(e) {
    if (!this.data.ready || !this.data.canWrite) return;
    const { furnaceCode, pluginId } = e.detail;
    const target = (this.data.report.furnaceReports || []).find((f) => f.furnaceCode === furnaceCode);
    if (target && target.active === false) {
      ui.toast("该窑炉已移除，不可录入新记录");
      return;
    }
    navigateToRecord({ pluginId, furnaceCode, bizDate: this.data.bizDate });
  },

  onQuickFeedAction() {
    if (!this.data.ready || !this.data.canWrite) return;
    const action = this.data.feedAction;
    if (!action) return;
    this.syncOverlayState(this.data.switchVisible, false);
    navigateToRecord({ pluginId: action.pluginId, bizDate: this.data.bizDate });
  },

  syncOverlayState(switchVisible, drawerVisible) {
    const locked = Boolean(switchVisible || drawerVisible);
    this.setData({
      switchVisible,
      drawerVisible,
      pageStyle: locked ? "overflow: hidden;" : "",
    });
  },

  onOpenActivityDrawer() {
    this.syncOverlayState(this.data.switchVisible, true);
  },

  onCloseActivityDrawer() {
    this.syncOverlayState(this.data.switchVisible, false);
  },

  onOpenSwitch(e) {
    if (this._submitting || !this.data.ready || !this.data.canSwitch) return;
    const furnace = e.detail.furnace || {};
    if (furnace.active === false) {
      ui.toast("该窑炉已移除，不可调整炉况");
      return;
    }
    if (this.data.bizDate !== todayEast8BizDate()) {
      this.onShow();
      ui.toast("已进入新生产日，请核对炉况");
      return;
    }
    this.setData({ switchTarget: furnace });
    this.syncOverlayState(true, this.data.drawerVisible);
  },

  onCloseSwitch() {
    if (this._submitting) return;
    this.syncOverlayState(false, this.data.drawerVisible);
  },

  async onConfirmSwitch(e) {
    if (!this.data.ready || !this.data.canSwitch || !this.data.switchVisible) return;
    const { furnaceCode, actionType, newProduct, detail } = e.detail;
    return ui.withSubmission(this, async () => {
      try {
        await ui.withLoading("正在更新...", () =>
          dataService.switchFurnaceState({
            furnaceCode, actionType, newProduct, detail,
            bizDate: this.data.bizDate,
            expectedStateVersion: this.data.switchTarget.stateVersion || 0,
          })
        );
        ui.success(actionType === "stop" ? "已停炉" : actionType === "start" ? "已开炉" : "状态已切换");
        this.syncOverlayState(false, this.data.drawerVisible);
        await this.loadData();
      } catch (err) {
        if (err.code === "STALE_FURNACE" || err.code === "FURNACE_INACTIVE") {
          this.syncOverlayState(false, this.data.drawerVisible);
          await this.loadData();
        }
        ui.toast(err.message || "操作失败");
      }
    });
  },
});
