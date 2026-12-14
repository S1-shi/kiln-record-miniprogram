// 订阅一次仅消费一次，避免云函数重试导致重复通知。
function template(env) {
  return env.KILN_NOTICE_ENABLED==="1" && /^thing\d+$/.test(env.KILN_NOTICE_FIELD || "")
    ? env.KILN_NOTICE_TEMPLATE || "" : "";
}

async function notify(event,env,api) {
  const templateId=template(env);
  const title=event.kind==="issue" && event.level==="紧急" ? "紧急生产异常待处理" :
    event.kind==="handover" && event.status==="待接班" ? "生产交接等待确认" : "";
  if (!templateId || !title) return;
  const rows=await api.list(templateId);
  for (const row of rows) {
    if (!await api.allowed(row.owner) || !await api.claim(row,event)) continue;
    try {
      const result=await api.send({touser:row.owner,templateId,page:"pages/book/index?kind=tasks",
        data:{[env.KILN_NOTICE_FIELD]:{value:title}}});
      if (result?.errCode) console.warn("订阅消息未送达",result.errCode);
    } catch(e) { console.warn("订阅消息发送失败",e.errCode); }
  }
}
module.exports={notify,template};
