function field(key, label, type, options, value) {
  return { key, label, type, options, value };
}

const books = {
  employees: {
    name: "员工及权限", admin: true,
    hint: "填写员工配置页中的 OpenID。停用后下次请求即失效。演示模式仅模拟名单。",
    view: r => ({ title: (r.name || r._id) + " · " + r.role, detail: [r.team, r.active ? "启用" : "停用", r._id].join("  ") }),
    actions: r => [{ label:r ? "调整授权" : "添加员工", op:"employee", extra:r ? {openId:r._id} : {},
      fields:[...(!r ? [field("openId","员工 OpenID")] : []),field("name","姓名"),field("team","班组（选填）","text",[],r?.team || ""),
        field("role","角色 · 查看 / 录入 / 班长 / 管理",null,["viewer","operator","leader","admin"]),
        field("active","账号状态",null,["启用","停用"],r?.active === false ? "停用" : "启用")] }],
  },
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
