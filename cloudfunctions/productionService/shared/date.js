// AUTO-SYNCED SHARED MODULE — 请仅修改仓库根目录 shared/date.js，并运行 pwsh ./scripts/sync-shared.ps1

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function shiftDate(dateStr, offsetDays) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function isBizDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isTime(value) {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
}

/**
 * 拼接生产日与 HH:mm 时间字符串为标准 YYYY-MM-DD HH:mm:ss
 */
function composeBizDateTime(bizDate, timeStr, fallbackNow = new Date()) {
  const productionDate = bizDate || todayEast8BizDate(fallbackNow.getTime());
  const rawTime = (timeStr || "").trim() || nowEast8Str(fallbackNow.getTime()).slice(11, 16);
  const datePart = rawTime < "08:00" ? shiftDate(productionDate, 1) : productionDate;
  const timePart = rawTime.length === 5 ? `${rawTime}:00` : rawTime;
  return `${datePart} ${timePart}`;
}

// 旧客户端曾把夜班时间拼到生产日当天。读取时统一转换，原始记录可保留。
function normalizeBizDateTime(bizDate, value) {
  if (!isBizDate(bizDate) || typeof value !== "string" || value.slice(0, 10) !== bizDate) {
    return value;
  }
  const time = value.slice(11);
  return isTime(time) ? composeBizDateTime(bizDate, time) : value;
}

function daysBetweenInclusive(startDateStr, endDateStr) {
  if (!startDateStr || !endDateStr) return 1;
  const s = String(startDateStr).split("-").map(Number);
  const e = String(endDateStr).split("-").map(Number);
  const startMs = Date.UTC(s[0], s[1] - 1, s[2]);
  const endMs = Date.UTC(e[0], e[1] - 1, e[2]);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 1;
  return Math.max(1, Math.floor((endMs - startMs) / 86400000) + 1);
}

/**
 * 东八区当前时间字符串 YYYY-MM-DD HH:mm:ss（兼容云函数 UTC 容器环境）
 */
function nowEast8Str(nowMs = Date.now()) {
  const east8 = new Date(nowMs + 8 * 3600 * 1000);
  return east8.toISOString().replace("T", " ").slice(0, 19);
}

/**
 * 东八区归属生产日与班次（兼容云函数 UTC 容器环境）
 */
function inferEast8BizDateAndShift(nowMs = Date.now()) {
  const east8 = new Date(nowMs + 8 * 3600 * 1000);
  const hour = east8.getUTCHours();
  if (hour >= 8 && hour < 16) {
    return { bizDate: east8.toISOString().slice(0, 10), shift: "day" };
  }
  if (hour >= 16) {
    return { bizDate: east8.toISOString().slice(0, 10), shift: "mid" };
  }
  east8.setUTCDate(east8.getUTCDate() - 1);
  return { bizDate: east8.toISOString().slice(0, 10), shift: "night" };
}

function todayEast8BizDate(nowMs = Date.now()) {
  return inferEast8BizDateAndShift(nowMs).bizDate;
}

module.exports = {
  pad2,
  shiftDate,
  isBizDate,
  isTime,
  composeBizDateTime,
  normalizeBizDateTime,
  daysBetweenInclusive,
  nowEast8Str,
  inferEast8BizDateAndShift,
  todayEast8BizDate,
};
