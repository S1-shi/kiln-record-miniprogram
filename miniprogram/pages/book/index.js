const service = require("../../core/dataService");
const ui = require("../../utils/ui");
const { todayEast8BizDate } = require("../../shared/date");
const { books, permitted } = require("./books");

Page({
  data: { rows: [], fields: [], actions: [], search: "", submitting: false, loading: true },
  onLoad({ kind, date }) {
    if (!Object.prototype.hasOwnProperty.call(books,kind)) kind="tasks";
    this.spec = books[kind];
    this.setData({ kind, date: date || todayEast8BizDate(), dated: !!this.spec.dated });
    wx.setNavigationBarTitle({ title: this.spec.name });
  },
  onShow() { if (!this.data.editing) return this.load(); },
  async load() {
    const seq = this.seq = (this.seq || 0) + 1;
    const { kind, date } = this.data;
    this.items = [];
    this.setData({ loading: true, error: "",more:false, rows: [], actions: [], fields: [], editing: false });
    try {
      const access = await service.getAccess();
      if (!permitted(access, this.spec)) throw new Error("账号权限不足");
      const [rows, master, daily] = await Promise.all([
        service.queryBook({ kind, bizDate: date }), service.getMasterData(),
        kind==="quality" ? service.getDailyReport(date) : null,
      ]);
      if (seq !== this.seq) return;
      this.access = access;
      this.master = master;
      this.runs = daily?.runSummaries || [];
      this.items = rows;
      this.setData({ loading: false, actions: this.actions(null), hint: this.spec.hint || "" });
      this.filter();
    } catch (e) {
      if (seq === this.seq) this.setData({ loading: false, error: e.message });
    }
  },
  actions(row) {
    if (!this.access.canWrite) return [];
    return (this.spec.actions?.(row, this.access) || []).map(({ label }) => label);
  },
  filter() {
    const word = this.data.search.trim().toLowerCase();
    const rows = this.items.map((row, index) => ({
      ...this.spec.view(row, this.access), index, actions: this.actions(row),
    })).filter((item) => (item.title + " " + item.detail).toLowerCase().includes(word));
    this.matches=rows;
    this.setData({rows:rows.slice(0,30),more:rows.length>30});
  },
  more() {
    const rows=this.matches.slice(0,this.data.rows.length+30);
    this.setData({rows,more:rows.length<this.matches.length});
  },
  search(e) { this.setData({ search: e.detail.value }); this.filter(); },
  date(e) { this.setData({ date: e.detail.value }); return this.load(); },
  cancel() { this.setData({ editing: false }); },
  edit(e) {
    const { row, action } = e.currentTarget.dataset;
    this.savedPhoto=null;
    this.selected = this.items[row] || null;
    this.action = this.spec.actions(this.selected, this.access)[action];
    const fields = this.action.fields.map((field) => {
      const options = field.type==="run" ? this.runs.map(r=>[r.furnaceCode,r.productCode,r.runId].join(" · "))
        : field.type==="furnace" ? this.master.furnaces.map(f=>f.code)
        : field.type==="product" ? this.master.products.map(p=>p.code) : field.options || [];
      const optionLabels = field.optionLabels || options;
      const value = field.value ?? this.selected?.[field.key] ?? (field.type==="date" ? this.data.date : "");
      const displayValue = options.includes(value) ? optionLabels[options.indexOf(value)] : value;
      return { ...field, options, optionLabels, value, displayValue };
    });
    if (fields.some(f=>["furnace","product","run"].includes(f.type) && !f.options.length)) {
      return ui.toast("当日没有可选资料，请核对日期或基础数据");
    }
    this.setData({ fields, editing: true, label: this.action.label,
      target: this.selected ? this.spec.view(this.selected, this.access).title : "" });
    wx.pageScrollTo({ scrollTop: 0 });
  },
  input(e) {
    const i = e.currentTarget.dataset.i;
    const field = this.data.fields[i];
    const value = field.options.length ? field.options[e.detail.value] : e.detail.value;
    const displayValue = field.options.length
      ? (field.optionLabels?.[e.detail.value] ?? value) : value;
    this.setData({ ["fields[" + i + "].value"]: value, ["fields[" + i + "].displayValue"]: displayValue });
  },
  preview(e) { wx.previewImage({urls:[e.currentTarget.dataset.url]}); },
  photo(e) {
    const i=e.currentTarget.dataset.i;
    wx.chooseMedia({count:1,mediaType:["image"],sizeType:["compressed"],success:res=>{
      if (res.tempFiles[0].size>5*1024*1024) return ui.toast("请选择 5 MB 以内的照片");
      this.setData({["fields["+i+"].value"]:res.tempFiles[0].tempFilePath});
    },fail:e=>{if (!/cancel/i.test(e.errMsg || "")) ui.toast("选择照片失败，请检查授权");}});
  },
  save() {
    return ui.withSubmission(this, async () => {
      const row = this.selected;
      const body = Object.fromEntries(this.data.fields.map((f) => [f.key, f.value]));
      if (body.runId) body.runId=body.runId.split(" · ").pop();
      if (this.action.op === "grantWrite") {
        const days = Number(body.days);
        if (!Number.isInteger(days) || days < 0) { ui.toast("请输入有效天数"); return; }
        body.untilMs = days === 0 ? null : Date.now() + days * 24 * 60 * 60 * 1000;
        delete body.days;
      }
      const payload = { op: this.action.op, id: row?._id || "", revision: row?.revision || 0,
        bizDate: this.data.date, ...this.action.extra, ...body };
      if (!await ui.confirm(this.action.label, this.data.target || "确认保存本次填写的内容？")) return;
      try {
        if (payload.photo) {
          const source=payload.photo;
          if (source===this.savedPhoto?.source) payload.photo=this.savedPhoto.id;
          else if (this.access.demo) {
            const fs=wx.getFileSystemManager();
            payload.photo=fs.saveFileSync(payload.photo);
          } else {
            const cloudPath="incidents/"+Date.now()+"-"+Math.random().toString(36).slice(2)+".jpg";
            payload.photo=(await wx.cloud.uploadFile({filePath:payload.photo,cloudPath})).fileID;
          }
          this.savedPhoto={source,id:payload.photo};
        }
        await service.operate(payload);
        ui.success("已保存");
        await this.load();
      } catch (e) { ui.toast(e.message); }
    });
  },
});
