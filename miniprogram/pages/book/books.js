function field(key, label, type, options, value) {
  return { key, label, type, options, value };
}

const books = {
  audit: {
    name: "操作日志", manager: true, dated: true,
    view: (row) => ({
      title: row.createdAt + " · " + row.action,
      detail: [row.operator, row.target, row.reason, row.before && "原值 " + JSON.stringify(row.before),
        "结果 " + JSON.stringify(row.after)].filter(Boolean).join("\n"),
    }),
  },
};
module.exports = { books, field };
