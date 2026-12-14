const { normalizeBizDateTime } = require("./date");

function uniqueBy(rows, field) {
  const unique = new Map();
  for (const row of rows) {
    const key = row[field];
    const current = unique.get(key);
    if (!current || (row._id || "") < (current._id || "")) unique.set(key, row);
  }
  return Array.from(unique.values());
}

function selectEnergyRecord(rows) {
  return [...rows].sort((a, b) =>
    Number(b._id === `${b.bizDate}_${b.shift}`) - Number(a._id === `${a.bizDate}_${a.shift}`) ||
    (b.updatedAt || b.deletedAt || b.createdAt || "").localeCompare(a.updatedAt || a.deletedAt || a.createdAt || "") ||
    (b.updatedAtMs || 0) - (a.updatedAtMs || 0) ||
    (b._id || "").localeCompare(a._id || "")
  )[0] || null;
}

function energyRevision(record) {
  return record ? `${record._id}:${record.revision || 0}` : null;
}

function runOverlapsDate(run, bizDate) {
  return !!run.startDate && run.startDate <= bizDate &&
    (run.endDate ? run.endDate >= bizDate : run.status === "active");
}

function findRunAt(runs, furnace, bizDate, time, productCode) {
  return runs
    .filter((run) => {
      if (run.furnaceCode !== furnace.code || !runOverlapsDate(run, bizDate)) return false;
      if (productCode && run.productCode !== productCode) return false;
      if (run.status === "active" && run._id !== furnace.currentRunId) return false;
      const start = normalizeBizDateTime(run.startDate, run.startTime);
      const end = normalizeBizDateTime(run.endDate, run.endTime);
      return (!start || start <= time) && (!end || end >= time);
    })
    .sort((a, b) => {
      const startA = normalizeBizDateTime(a.startDate, a.startTime) || a.startDate;
      const startB = normalizeBizDateTime(b.startDate, b.startTime) || b.startDate;
      return startB.localeCompare(startA) || b._id.localeCompare(a._id);
    })[0] || null;
}

function stateEvent(r) {
  return !!r.stateChange || (!r.historyOnly && ["开炉","转料","停炉"].includes(r.eventType));
}

module.exports = { stateEvent, uniqueBy, selectEnergyRecord, energyRevision, runOverlapsDate, findRunAt };
