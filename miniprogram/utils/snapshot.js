// 只导出聚合字段，排除人员、备注、照片、业务单号及身份标识。
function snapshot(report) {
  if (report.options.some(o=>o.key==="leaderName" && o.label!=="全部班组长"))
    throw new Error("请先清除班组长筛选");
  return JSON.stringify({format:"kiln-v1",start:report.start,end:report.end,
    scope:report.options.filter(o=>o.key!=="leaderName").map(o=>o.label).join(" · "),
    days:report.days.map(({date,kg,gas,missing})=>({date,kg,gas,missing})),
    rows:report.breakdown.map(({code,product,shift,kg})=>({code,product,shift,kg})),
    utilization:report.utilization.map(({code,hours,percent,switches})=>({code,hours,percent,switches}))});
}
module.exports={snapshot};
