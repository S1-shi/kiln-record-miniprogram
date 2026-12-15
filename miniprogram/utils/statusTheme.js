/**
 * 窑炉状态视觉主题映射（红 / 琥珀橙 / 深灰 / 翠绿 / 钴蓝 / 紫 / 青 —— 色相完全拉开）
 */
const STATUS_STYLE_MAP = {
  堵: { text: "堵", styleKey: "danger", cardTone: "danger" },
  堵料: { text: "堵料", styleKey: "danger", cardTone: "danger" },
  异常: { text: "异常", styleKey: "danger", cardTone: "danger" },
  转料: { text: "转料", styleKey: "amber", cardTone: "amber" },
  停炉: { text: "停炉", styleKey: "stopped", cardTone: "stopped" },
  运行: { text: "运行", styleKey: "running", cardTone: "running" },
  加料: { text: "加料", styleKey: "blue", cardTone: "running" },
  升温: { text: "升温", styleKey: "purple", cardTone: "running" },
  降温: { text: "降温", styleKey: "cyan", cardTone: "running" },
};

function getStatusBadge(label) {
  const key = (label || "").trim();
  if (!key || key === "正常") return null;
  if (STATUS_STYLE_MAP[key]) {
    return { ...STATUS_STYLE_MAP[key] };
  }
  return { text: key, styleKey: "blue", cardTone: "running" };
}

/**
 * 综合窑炉开关状态与最新炉温标签，生成展示在「几号炉」后面的状态徽章列表与卡片底色基调
 */
function resolveFurnaceVisual(furnace = {}) {
  const badges = [];
  const isInactive = furnace.active === false;
  const isRunning = furnace.status === "running";
  const tempTag = (furnace.latestTemp && furnace.latestTemp.statusTag) || "";
  const tempBadge = getStatusBadge(tempTag);

  if (!isRunning) {
    badges.push(
      isInactive
        ? { text: "已移除", styleKey: "stopped", cardTone: "stopped" }
        : { ...STATUS_STYLE_MAP["停炉"] }
    );
    if (tempBadge && tempBadge.text !== "停炉") {
      badges.push(tempBadge);
    }
  } else if (tempBadge) {
    // 运行中若带有「堵 / 异常 / 转料 / 升温 / 降温 / 加料」等显式炉况，直接作为首要状态展示
    badges.push(tempBadge);
    if (isInactive) badges.push({ text: "已移除", styleKey: "stopped", cardTone: "stopped" });
  } else {
    badges.push({ ...STATUS_STYLE_MAP["运行"] });
    if (isInactive) badges.push({ text: "已移除", styleKey: "stopped", cardTone: "stopped" });
  }

  let cardTone = isRunning ? "running" : "stopped";
  if (badges.some((b) => b.cardTone === "danger")) {
    cardTone = "danger";
  } else if (badges.some((b) => b.cardTone === "amber")) {
    cardTone = "amber";
  }

  return { badges, cardTone };
}

module.exports = {
  STATUS_STYLE_MAP,
  getStatusBadge,
  resolveFurnaceVisual,
};
