const dataService = require("../../core/dataService");
const { registry } = require("../../plugins/index");
const { todayEast8BizDate } = require("../../shared/date");
const { exportAndShareCsv } = require("../../utils/csvExport");
const ui = require("../../utils/ui");

Page({
  data: {
    bizDate: "",
    ready: false,
    submitting: false,
    loadError: "",
    reportTabs: [],
    series:["实际温度","炉温","平均炉温"],metric:0,
    activeTab: "daily",
    showEnergy: true,
    report: {
      grandTotalWeightKg: 0,
      grandTotalGasM3: 0,
      shiftSummaries: [],
      furnaceReports: [],
      runSummaries: [],
      temperatures: [],
      events: [],
    },
  },

  onLoad() {
    this.setData({ bizDate: todayEast8BizDate() });
  },

  onShow() {
    if (!this._datePinned) this.setData({ bizDate: todayEast8BizDate() });
    return this.loadReport();
  },

  onPullDownRefresh() {
    this.onShow().finally(() => wx.stopPullDownRefresh());
  },

  syncReportTabs() {
    const tabs = registry.listReportTabs();
    let activeTab = this.data.activeTab;
    if (!tabs.some((t) => t.id === activeTab)) {
      activeTab = (tabs[0] && tabs[0].id) || "daily";
    }
    this.setData({
      reportTabs: tabs,
      activeTab,
      showEnergy: registry.isEnabled("energy"),
    });
  },

  async loadReport() {
    const seq = this._loadSeq = (this._loadSeq || 0) + 1;
    const bizDate = this.data.bizDate;
    this.setData({ ready: false, loadError: "" });
    try {
      const report = await dataService.getDailyReport(bizDate);
      if (seq !== this._loadSeq || bizDate !== this.data.bizDate) return;
      registry.applyCloudOverrides(report.pluginOverrides);
      this.syncReportTabs();
      const codes=(report.furnaceReports || []).map(f=>f.furnaceCode);
      this.setData({ report, ready: true,codes,code:report.temperatures?.[0]?.furnaceCode || codes[0] || "" });
      if (codes.length) this.draw();
    } catch (err) {
      if (seq === this._loadSeq && bizDate === this.data.bizDate) {
        this.setData({ loadError: err.message || "加载报表失败" });
      }
    }
  },

  onDateChange(e) {
    if (this._submitting) return;
    this._datePinned = e.detail.value !== todayEast8BizDate();
    this.setData({ bizDate: e.detail.value });
    return this.loadReport();
  },

  draw(e) {
    if (e) {
      const index=Number(e.detail.value);
      this.setData(e.currentTarget.dataset.code ? {code:this.data.codes[index]} : {metric:index});
    }
    const {report,code,metric}=this.data;
    this.setData({chart:require("../../utils/curve").curve(report,code,["actualTemp","furnaceTemp","avgFurnaceTemp"][metric])});
  },
  onTabChange(e) {
    this.setData({ activeTab: e.detail.id });
  },

  async onDeleteRecord(e) {
    const { pluginId, id } = e.detail;
    const plugin = registry.get(pluginId);
    if (!this.data.ready || !plugin?.collection) return;

    return ui.withSubmission(this, async () => {
      const ok = await ui.confirm("确认撤销", "撤销后，这条记录将从报表中移除。");
      if (!ok) return;
      try {
        await dataService.deleteRecord(plugin.collection, id);
        ui.success("已撤销");
        await this.loadReport();
      } catch (err) {
        ui.toast(err.message || "撤销失败");
      }
    });
  },

  excel() {
    if (!this.data.ready || this.data.report.bizDate !== this.data.bizDate) return;
    const x=require("../../utils/xlsx");
    try { x.share("生产日报_"+this.data.bizDate,x.daily(this.data.report)); }
    catch(e) { ui.toast(e.message); }
  },
  async onExportCsv(e) {
    const exportType = (e.detail && e.detail.type) || "daily";
    if (!this.data.ready || this.data.report.bizDate !== this.data.bizDate) return;
    return ui.withSubmission(this, async () => {
      try {
        await exportAndShareCsv(this.data.report, exportType);
      } catch (err) {
        ui.toast(err.message || "导出失败");
      }
    });
  },
});
