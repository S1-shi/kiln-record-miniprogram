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
  let energy=null;
  if (!p.furnaceCode && !p.productCode && !p.leaderName) {
    const {selectEnergyRecord}=require("./recordData");
    const prices=String(p.price || "0");
    if (!/^\d{1,5}(\.\d{1,4})?$/.test(prices)) throw new BusinessError("请核对燃气单价");
    const energies=await store.range(C.ENERGIES,start,end);
    const shifts=SHIFTS.filter(s=>!p.shift || p.shift===s.code);
    let gas=0,missing=0;
    for (const day of days) {
      let amount=0;
      day.missing=0;
      for (const s of shifts) {
        const row=selectEnergyRecord(energies.filter(r=>r.bizDate===day.date && r.shift===s.code));
        if (!row || row.deleted) day.missing++;
        else amount+=Number(row.gasM3);
      }
      day.gas=round(amount);
      gas+=amount;
      missing+=day.missing;
    }
    const kg=days.reduce((sum,d)=>sum+d.kg,0);
    energy={gas:round(gas),missing,intensity:!missing && kg ? round(gas*1000/kg) : null,
      cost:p.price!==undefined && p.price!=="" ? round(gas*Number(prices)) : null};
  }
  const groups=new Map();
  for (const day of days) {
    const monday=shiftDate(day.date,-((new Date(day.date+"T00:00:00Z").getUTCDay()+6)%7));
    const key=p.period==="周" ? monday : p.period==="月" ? day.date.slice(0,7) : day.date;
    groups.set(key,round((groups.get(key)||0)+day.kg));
  }
  const max=Math.max(1,...groups.values());
  const trend=[...groups].map(([date,kg],i,items)=>({date,kg,width:round(100*kg/max),
    delta:i ? round(kg-items[i-1][1]) : null}));
  const total=round(days.reduce((sum,r)=>sum+r.kg,0));
  return [{start,end,total,count:outputs.length,options,days,trend,energy}];
}

module.exports={analyze};
