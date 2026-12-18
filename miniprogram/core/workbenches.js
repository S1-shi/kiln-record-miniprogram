const panels = {
  worker: {
    label: "操作员",
    title: "操作员工作台",
    url: "/pages/dashboard/index",
    brief: "记录当班产量、炉温与现场异常。",
    actions: [
      { title: "生产录入", detail: "登记产量、炉温和工艺事件", tab: true, url: "/pages/record/index" },
      { title: "漏填检查", detail: "核对当班生产记录是否齐全", url: "/pages/book/index?kind=gaps" },
      { title: "生产异常", detail: "上报异常并查看处理进度", url: "/pages/book/index?kind=issues" },
    ],
  },
  manager: {
    label: "班组长",
    title: "班组长工作台",
    url: "/pages/dashboard/index",
    brief: "安排生产计划，核对班次并完成交接。",
    actions: [
      { title: "交接班", detail: "核对本班产量和耗气，提交交班说明", url: "/pages/book/index?kind=handover" },
      { title: "生产计划", detail: "安排炉号、品种和目标产量", url: "/pages/book/index?kind=plans" },
      { title: "生产费用", detail: "登记与查询工厂生产费用", url: "/pages/book/index?kind=costs" },
    ],
  },
  admin: {
    label: "管理员",
    title: "管理员工作台",
    url: "/pages/dashboard/index",
    brief: "管理员工权限、生产配置与操作日志。",
    actions: [
      { title: "员工及权限", detail: "开通账号、变更员工角色或停用授权", url: "/pages/book/index?kind=employees" },
      { title: "系统配置", detail: "维护基础资料和全厂模块设置", tab: true, url: "/pages/settings/index" },
      { title: "操作日志", detail: "回查生产记录与管理操作", url: "/pages/book/index?kind=audit" },
    ],
  },
};

function getPanel(role) {
  return Object.prototype.hasOwnProperty.call(panels, role) ? panels[role] : null;
}

const identities = Object.keys(panels).map((role) => ({ role, ...panels[role] }));
module.exports = { getPanel, identities };
