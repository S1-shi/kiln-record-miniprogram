const { COLLECTIONS: C } = require("../shared/constants");
const { query, execute } = require("../shared/operations");
const { createServerContext, fetchAll, readDoc } = require("../lib/db");
const { runMutation } = require("../lib/mutation");

function queryBook(payload, actor) {
  return query({ list: fetchAll }, payload, actor, createServerContext(actor.openId));
}

function operate(payload, actor) {
  return runMutation("operate", payload, actor, async (tx, ctx) => {
    const store = {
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
