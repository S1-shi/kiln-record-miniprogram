const service=require("../../core/dataService");
const { todayEast8BizDate }=require("../../shared/date");
const ui=require("../../utils/ui");

Page({
  data:{periods:["日","周","月"],filters:{},result:null,error:"",loading:false},
  onLoad({date}) {
    this.month(date || todayEast8BizDate());
  },
  month(date) {
    const today=todayEast8BizDate();
    const base=date && date<=today ? date : today;
    const last=new Date(Date.UTC(Number(base.slice(0,4)),Number(base.slice(5,7)),0)).toISOString().slice(0,10);
    this.setData({start:base.slice(0,7)+"-01",end:last<today?last:today,today});
    return this.refresh();
  },
  changeMonth(e) { return this.month(e.detail.value); },
  date(e) {
    this.setData({[e.currentTarget.dataset.key]:e.detail.value});
    return this.refresh();
  },
  select(e) {
    const option=this.data.result.options[e.currentTarget.dataset.i];
    this.setData({filters:{...this.data.filters,[option.key]:option.values[e.detail.value]}});
    return this.refresh();
  },
  period(e) {
    this.setData({filters:{...this.data.filters,period:this.data.periods[e.detail.value]}});
    return this.refresh();
  },
  price(e) { this.setData({price:e.detail.value}); },
  calculate() { this.setData({filters:{...this.data.filters,price:this.data.price || ""}}); return this.refresh(); },
  clear() { this.setData({filters:{},price:""}); return this.refresh(); },
  async desktop() {
    const { result, end } = this.data;
    if (!result) return;
    if (!await ui.confirm("导出只读数据","文件包含所选范围的生产汇总，请仅转发给有权限的管理人员。")) return;
    try {
      const {snapshot}=require("../../utils/snapshot");
      require("../../utils/xlsx").share("生产看板_"+end,snapshot(result),"json");
    } catch(e) { ui.toast(e.message); }
  },
  excel() {
    const { result, start, end } = this.data;
    if (!result) return;
    const x=require("../../utils/xlsx");
    try { x.share("生产分析_"+start+"_"+end,x.monthly(result)); }
    catch(e) { ui.toast(e.message); }
  },
  async refresh() {
    const seq=this.seq=(this.seq||0)+1;
    const {start,end,filters}=this.data;
    this.setData({loading:true,result:null,error:""});
    try {
      const [result]=await service.queryBook({kind:"analysis",start,end,...filters});
      if (seq===this.seq) this.setData({result,loading:false});
    } catch(e) {
      if (seq===this.seq) this.setData({loading:false,error:e.message});
    }
  },
});
