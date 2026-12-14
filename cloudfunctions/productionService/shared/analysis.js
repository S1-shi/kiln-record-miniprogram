const { COLLECTIONS:C, SHIFTS }=require("./constants");
const { shiftDate,daysBetweenInclusive }=require("./date");
const { BusinessError,readBizDate }=require("./domainRules");
const { roundNumber:round }=require("./reportCalc");

async function analyze(store,p,actor,ctx) {
  const start=readBizDate(p.start), end=readBizDate(p.end);
  if (end<start || end>ctx.bizDate || daysBetweenInclusive(start,end)>92)
    throw new BusinessError("日期范围须在最近生产日及以前，最多 92 天");
  const raw=(await store.range(C.OUTPUTS,start,end)).filter(r=>!r.deleted);
  const options=[["furnaceCode","炉号"],["productCode","产品"],["shift","班次"],["leaderName","班组长"]].map(([key,title])=>{
    const values=["",...new Set(raw.map(r=>r[key]).filter(Boolean))];
    if (p[key] && !values.includes(p[key])) values.push(p[key]);
    const labels=values.map(v=>!v ? "全部"+title : key==="shift" ? SHIFTS.find(s=>s.code===v)?.name || v : v);
    return {key,values,labels,label:labels[values.indexOf(p[key] || "")]};
  });
  const outputs=raw.filter(r=>options.every(o=>!p[o.key] || p[o.key]===r[o.key]));
  const days=[];
  for (let date=start;date<=end;date=shiftDate(date,1)) {
    const rows=outputs.filter(r=>r.bizDate===date);
    days.push({date,kg:round(rows.reduce((sum,r)=>sum+Number(r.weightKg),0)),count:rows.length});
  }
  const total=round(days.reduce((sum,r)=>sum+r.kg,0));
  return [{start,end,total,count:outputs.length,options,days}];
}

module.exports={analyze};
