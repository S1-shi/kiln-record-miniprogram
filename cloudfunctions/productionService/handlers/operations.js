const { COLLECTIONS: C } = require("../shared/constants");
const { query, execute, check } = require("../shared/operations");
const { getAccess }=require("../lib/access");
const { notify,template }=require("../lib/reminders");
const { requireManager }=require("../shared/operations");
const { stableId }=require("../lib/mutation");
const { db,cloud, _, createServerContext, findOne, fetchAll, readDoc } = require("../lib/db");
const { runMutation } = require("../lib/mutation");

function queryBook(payload, actor) {
  return query({ list: fetchAll,
    range:(col,start,end)=>fetchAll(col,_.and([{bizDate:_.gte(start)},{bizDate:_.lte(end)}])),
  }, payload, actor, createServerContext(actor.openId));
}

const delivery={
  list:templateId=>fetchAll(C.WORK,{kind:"notice",active:true,templateId}),
  async allowed(id) {
    const actor=await getAccess(id);
    return Boolean(actor.canManageBusiness);
  },
  claim(row,event) {
    return db.runTransaction(async tx=>{
      const current=await readDoc(tx,C.WORK,row._id);
      if (!current?.active || current.templateId!==row.templateId ||
          current.createdAtMs>=event.createdAtMs || current.owner!==row.owner) return false;
      await tx.collection(C.WORK).doc(row._id).update({data:{active:false,eventId:event._id}});
      return true;
    });
  },
  send:message=>cloud.openapi.subscribeMessage.send(message),
};

async function operate(payload, actor) {
  const result=await runMutation("operate", payload, actor, async (tx, ctx) => {
    const store = {
      async master(col,code) {
        const ref = await findOne(col,{code});
        const row = ref && await readDoc(tx,col,ref._id);
        check(row && row.code===code && row.active!==false,"基础资料不可用");
      },
      isBootstrap: id => (process.env.KILN_ADMIN_OPENIDS || "").split(/[\s,]+/).includes(id),
      hasBootstrapAdmins: () => (process.env.KILN_ADMIN_OPENIDS || "")
        .split(/[\s,]+/).filter(Boolean).length > 0,
      list: (col, filter) => fetchAll(col, filter || {}),
      get: (col, id) => readDoc(tx, col, id),
      async put(col, id, data) {
        await tx.collection(col).doc(id).set({ data });
        return { ...data, _id: id };
      },
      async add(col, data) {
        const { _id } = await tx.collection(col).add({ data });
        return { ...data, _id };
      },
    };
    if (payload.op==="notice") {
      requireManager(actor);
      const templateId=template(process.env);
      check(templateId && templateId===payload.templateId,"尚未配置订阅模板");
      return store.put(C.WORK,stableId("notice",actor.openId),{kind:"notice",owner:actor.openId,
        active:payload.active===true,templateId,createdAtMs:ctx.nowMs});
    }
    return execute(store, payload, actor, ctx);
  });
  if (["issue","handover"].includes(payload.op)) {
    try { await notify(result,process.env,delivery); }
    catch(e) { console.warn("提醒处理失败",e.code); }
  }
  return result;
}

module.exports = { queryBook, operate };
