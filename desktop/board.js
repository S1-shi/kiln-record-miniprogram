"use strict";
const el=id=>document.getElementById(id);
const number=value=>value.toLocaleString("zh-CN",{maximumFractionDigits:2});
const sum=(rows,key)=>rows.reduce((s,r)=>s+r[key],0);
const valid=n=>Number.isFinite(n) && n>=0;
const shifts={day:"白班",mid:"中班",night:"夜班"};
let current=[];
function append(parent,tag,value) {
  const child=document.createElement(tag);
  child.textContent=value;
  parent.appendChild(child);
  return child;
}
function filter() {
  const query=el("search").value.trim().toLowerCase();
  const rows=current.filter(r=>[r.code,r.product,shifts[r.shift]].join(" ").toLowerCase().includes(query));
  el("rows").replaceChildren();
  for (const r of rows) {
    const tr=append(el("rows"),"tr","");
    for(const cell of [r.code,r.product,shifts[r.shift],number(r.kg)]) append(tr,"td",cell);
  }
  el("subtotal").textContent=rows.length+" 项 · 小计 "+number(sum(rows,"kg"))+" kg";
}
function render(data,demo=false) {
  const {days,rows,utilization,start,end,scope}=data;
  if(data.format!=="kiln-v1" || !Array.isArray(days) || !days.length || days.length>92 ||
    !Array.isArray(rows) || rows.length>10000 || !Array.isArray(utilization) ||
    days.some(d=>!valid(d.kg) || (d.gas!=null && (!valid(d.gas) || !valid(d.missing)))) ||
    rows.some(r=>!valid(r.kg) || !Object.hasOwn(shifts,r.shift)) ||
    utilization.some(r=>!valid(r.percent) || !valid(r.switches)) ||
    Math.abs(sum(rows,"kg")-sum(days,"kg"))>0.01) throw Error("invalid");
  const total=sum(days,"kg"), hasGas=days.every(d=>valid(d.gas));
  el("scope").textContent=start+" — "+end+"　"+scope;
  el("weight").textContent=number(total);
  el("average").textContent=number(total/days.length);
  el("gas").textContent=hasGas?number(sum(days,"gas")):"—";
  el("gaps").textContent=hasGas?number(sum(days,"missing")):"—";
  const max=Math.max(1,...days.map(d=>d.kg));
  el("bars").replaceChildren();
  for (const day of days) {
    const bar=append(el("bars"),"div","");
    bar.style.height=100*day.kg/max+"%";
    bar.title=day.date+" · "+number(day.kg)+" kg";
    bar.setAttribute("aria-label",bar.title);
  }
  el("dates").replaceChildren();
  for(const label of [start,"峰值 "+number(max)+" kg",end]) append(el("dates"),"span",label);
  el("util").textContent=utilization.length?"":"当前筛选范围不计算利用率";
  for(const f of utilization) {
    const line=append(el("util"),"div","");
    line.className="machine";
    append(line,"strong",f.code);
    append(line,"small","转料 "+f.switches+" 次");
    append(line,"span",number(f.percent)+"%");
  }
  current=rows;
  el("search").value="";
  filter();
  el("status").textContent=demo?"示例数据 · 仅用于预览，导入文件后替换。":"本地文件 · 只读汇总，数据不会自动更新。";
  el("board").hidden=false;
}
el("search").oninput=filter;
el("file").onchange=async e=>{
  const file=e.target.files[0];
  if (!file) return;
  try {
    if (file.size>3000000) throw Error("size");
    render(JSON.parse(await file.text()));
  } catch {
    el("board").hidden=true;
    el("scope").textContent="";
    el("status").textContent="导入失败，请选择小程序导出的 3 MB 以内的完整 JSON 文件。";
  } finally { e.target.value=""; }
};
el("example").onclick=()=>{
  const days=[1820,2150,1600,2280,2400,1760,2200].map((kg,i)=>({date:"2026-12-0"+(i+1),kg,gas:310+i*5,missing:0}));
  render({format:"kiln-v1",days,start:days[0].date,end:days[6].date,scope:"示例 · 全厂",
    utilization:[{code:"F1",percent:88,switches:2},{code:"F2",percent:71,switches:1}],
    rows:[{code:"F1",product:"A",shift:"day",kg:7500},{code:"F2",product:"B",shift:"mid",kg:sum(days,"kg")-7500}]},true);
};
