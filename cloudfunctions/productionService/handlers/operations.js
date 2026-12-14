const { COLLECTIONS: C } = require("../shared/constants");
const { query, execute, check } = require("../shared/operations");
const { _, createServerContext, findOne, fetchAll, readDoc } = require("../lib/db");
const { runMutation } = require("../lib/mutation");

function queryBook(payload, actor) {
  return query({ list: fetchAll,
    range:(col,start,end)=>fetchAll(col,_.and([{bizDate:_.gte(start)},{bizDate:_.lte(end)}])),
  }, payload, actor, createServerContext(actor.openId));
}

function operate(payload, actor) {
  return runMutation("operate", payload, actor, async (tx, ctx) => {
    const store = {
      async master(col,code) {
        const ref = await findOne(col,{code});
        const row = ref && await readDoc(tx,col,ref._id);
        check(row && row.code===code && row.active!==false,"基础资料不可用");
      },
      isBootstrap: id => (process.env.KILN_ADMIN_OPENIDS || "").split(/[\s,]+/).includes(id),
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
    return execute(store, payload, actor, ctx);
  });
}

module.exports = { queryBook, operate };
