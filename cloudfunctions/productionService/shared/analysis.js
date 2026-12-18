const { COLLECTIONS:C, SHIFTS, isBusinessManager }=require("./constants");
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
      cost:p.price!=null && p.price!=="" ? round(gas*Number(prices)) : null};
  }
  const utilization=[];
  if (!p.productCode && !p.leaderName && !p.shift) {
    const {normalizeBizDateTime}=require("./date");
    const {uniqueBy}=require("./recordData");
    const time=value=>typeof value==="string" ? Date.parse(value.replace(" ","T")+"+08:00") : Number.NaN;
    const from=time(start+" 08:00:00"), to=Math.min(ctx.nowMs,time(shiftDate(end,1)+" 08:00:00"));
    const [rawFurnaces,runs,events,temperatures]=await Promise.all([
      store.list(C.FURNACES,{}),store.list(C.RUNS,{}),
      store.range(C.EVENTS,start,end),store.range(C.TEMPERATURES,start,end)
    ]);
    const furnaces=uniqueBy(rawFurnaces,"code").sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));
    for (const f of furnaces.filter(f=>!p.furnaceCode || f.code===p.furnaceCode)) {
      const spans=runs
        .filter(r=>r.furnaceCode===f.code && (r.status!=="active" || r._id===f.currentRunId) &&
          (r.endTime || r._id===f.currentRunId))
        .map(r=>[time(normalizeBizDateTime(r.startDate,r.startTime) || (r.startDate ? r.startDate+" 08:00:00" : "")),
          r.endTime ? time(normalizeBizDateTime(r.endDate,r.endTime)) : to])
        .filter(([a,b])=>Number.isFinite(a) && Number.isFinite(b))
        .sort((a,b)=>a[0]-b[0]);
      let cursor=from,ms=0;
      for (const [a,b] of spans) {
        if (!Number.isFinite(a+b)) continue;
        ms+=Math.max(0,Math.min(to,b)-Math.max(cursor,a));
        cursor=Math.max(cursor,b);
      }
      const switches=events.filter(r=>r.furnaceCode===f.code && !r.deleted && r.eventType==="转料" &&
        time(normalizeBizDateTime(r.bizDate,r.eventTime))<=to).length;
      const hasRecords=raw.some(r=>r.furnaceCode===f.code) ||
        temperatures.some(r=>!r.deleted && r.furnaceCode===f.code) ||
        events.some(r=>!r.deleted && r.furnaceCode===f.code);
      if (f.active===false && ms===0 && switches===0 && !hasRecords) continue;
      utilization.push({code:f.code,hours:round(ms/3600000),stopped:round((to-from-ms)/3600000),
        percent:to>from ? round(ms*100/(to-from)) : 0,switches});
    }
  }
  let costs=null;
  if (energy && !p.shift && isBusinessManager(actor)) {
    const records=await store.range(C.WORK,start,end);
    const materials=records.filter(r=>r.kind==="raw" && r.direction==="领用");
    const material=round(materials.reduce((s,r)=>s+r.price*r.kg,0));
    const fees=records.filter(r=>r.kind==="cost");
    const items=["电费","人工","包装","其他"].map(name=>({name,amount:round(fees.filter(r=>r.category===name).reduce((s,r)=>s+r.amount,0))}));
    const sum=round(items.reduce((s,r)=>s+r.amount,material+(energy.cost||0)));
    costs={items,material,sum,missingPrice:materials.filter(r=>!r.price).length};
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
  if (costs) costs.perKg=total ? round(costs.sum/total,4) : null;
  const summary=new Map();
  for (const r of outputs) {
    const key=JSON.stringify([r.furnaceCode,r.productCode,r.shift]);
    const entry=summary.get(key) || {code:r.furnaceCode,product:r.productCode,shift:r.shift,kg:0};
    entry.kg=round(entry.kg+Number(r.weightKg));
    summary.set(key,entry);
  }
  return [{start,end,total,breakdown:[...summary.values()],costs,count:outputs.length,options,days,trend,energy,utilization}];
}

module.exports={analyze};
