const { DEFAULT_FURNACES, DEFAULT_PRODUCTS, DEFAULT_STAFF } = require("../../shared/constants");
const { shiftDate, composeBizDateTime, pad2 } = require("../../shared/date");

/**
 * 基于《产量统计表11.28》与《5号炉温度巡检表》生成的初始演示数据，
 * 基础字典直接引用 shared/constants 单一真相源。
 */
function createSeedDatabase(bizDate) {
  const dMinus3 = shiftDate(bizDate, -3);
  const dMinus2 = shiftDate(bizDate, -2);

  const runIdByFurnace = {
    F1: "run_f1_nh",
    F3: "run_f3_1002",
    F4: "run_f4_310",
  };

  const furnaces = DEFAULT_FURNACES.map((f, idx) => ({
    ...f,
    _id: `f_${idx + 1}`,
    currentRunId: runIdByFurnace[f.code] || "",
  }));

  const products = DEFAULT_PRODUCTS.map((code, idx) => ({
    _id: `prod_${idx + 1}`,
    code,
    active: true,
    sortOrder: idx + 1,
  }));

  const staff = DEFAULT_STAFF.map((person, idx) => ({
    ...person,
    _id: `staff_${idx + 1}`,
  }));

  const runs = [
    { _id: "run_f1_nh", furnaceCode: "F1", productCode: "奶黄", startDate: dMinus3, startTime: `${dMinus3} 08:00:00`, endDate: "", endTime: "", status: "active", initialWeightKg: 27962 },
    { _id: "run_f3_106", furnaceCode: "F3", productCode: "H-106", startDate: dMinus2, startTime: `${dMinus2} 08:00:00`, endDate: bizDate, endTime: `${bizDate} 17:30:00`, status: "finished", initialWeightKg: 22820 },
    { _id: "run_f3_1002", furnaceCode: "F3", productCode: "H-1002", startDate: bizDate, startTime: `${bizDate} 18:20:00`, endDate: "", endTime: "", status: "active", initialWeightKg: 0 },
    { _id: "run_f4_2466", furnaceCode: "F4", productCode: "H-2466", startDate: dMinus2, startTime: `${dMinus2} 08:00:00`, endDate: bizDate, endTime: `${bizDate} 11:30:00`, status: "finished", initialWeightKg: 12655 },
    { _id: "run_f4_301", furnaceCode: "F4", productCode: "H-301", startDate: bizDate, startTime: `${bizDate} 12:00:00`, endDate: bizDate, endTime: composeBizDateTime(bizDate, "01:20"), status: "finished", initialWeightKg: 0 },
    { _id: "run_f4_310", furnaceCode: "F4", productCode: "H-310", startDate: bizDate, startTime: composeBizDateTime(bizDate, "01:20"), endDate: "", endTime: "", status: "active", initialWeightKg: 0 },
  ];

  let outSeq = 1;
  const makeOut = (furnaceCode, furnaceName, shift, leaderName, runId, productCode, weightKg, timeStr) => ({
    _id: `out_${outSeq++}`,
    bizDate,
    shift,
    leaderName,
    furnaceCode,
    furnaceName,
    runId,
    productCode,
    weightKg,
    recordedAt: composeBizDateTime(bizDate, timeStr),
    note: "",
  });

  const outputs = [
    ...[744, 796, 781, 776, 793].map((w, i) => makeOut("F1", "1号炉", "day", "阳长发", "run_f1_nh", "奶黄", w, `${pad2(9 + i)}:15:00`)),
    ...[724, 707, 746, 719, 734, 726].map((w, i) => makeOut("F1", "1号炉", "mid", "樊朝武", "run_f1_nh", "奶黄", w, `${17 + i}:10:00`)),
    ...[779, 761, 739, 813, 744, 791, 379].map((w, i) => makeOut("F1", "1号炉", "night", "刘福成", "run_f1_nh", "奶黄", w, `00:5${i}:00`)),

    ...[635, 677, 660, 670, 682, 675, 672].map((w, i) => makeOut("F3", "3号炉", "day", "阳长发", "run_f3_106", "H-106", w, `${pad2(8 + i)}:30:00`)),
    makeOut("F3", "3号炉", "mid", "樊朝武", "run_f3_106", "H-106", 465, "16:40:00"),
    makeOut("F3", "3号炉", "mid", "樊朝武", "run_f3_1002", "H-1002", 714, "19:30:00"),
    makeOut("F3", "3号炉", "mid", "樊朝武", "run_f3_1002", "H-1002", 731, "21:50:00"),
    ...[692, 729, 711, 719, 712, 707].map((w, i) => makeOut("F3", "3号炉", "night", "刘福成", "run_f3_1002", "H-1002", w, `00:4${i}:00`)),

    makeOut("F4", "4号炉", "day", "阳长发", "run_f4_2466", "H-2466", 976, "09:40:00"),
    makeOut("F4", "4号炉", "day", "阳长发", "run_f4_301", "H-301", 763, "13:30:00"),
    ...[727, 729, 712, 724, 692, 697].map((w, i) => makeOut("F4", "4号炉", "mid", "樊朝武", "run_f4_301", "H-301", w, `${17 + i}:20:00`)),
    makeOut("F4", "4号炉", "night", "刘福成", "run_f4_301", "H-301", 719, "00:10:00"),
    makeOut("F4", "4号炉", "night", "刘福成", "run_f4_301", "H-301", 435, "00:35:00"),
    makeOut("F4", "4号炉", "night", "刘福成", "run_f4_310", "H-310", 715, "01:58:00"),
  ];

  const energies = [
    { _id: "eng_1", bizDate, shift: "day", leaderName: "阳长发", gasM3: 2435, note: "" },
    { _id: "eng_2", bizDate, shift: "mid", leaderName: "樊朝武", gasM3: 2580, note: "" },
    { _id: "eng_3", bizDate, shift: "night", leaderName: "刘福成", gasM3: 2374, note: "" },
  ];

  const events = [
    { _id: "evt_1", bizDate, shift: "night", furnaceCode: "F1", furnaceName: "1号炉", runId: "run_f1_nh", productCode: "奶黄", eventType: "停止加料", eventTime: `${bizDate} 04:00:00`, detail: "4点停止加料" },
    { _id: "evt_2", bizDate, shift: "night", furnaceCode: "F1", furnaceName: "1号炉", runId: "run_f1_nh", productCode: "奶黄", eventType: "扒炉", eventTime: `${bizDate} 07:20:00`, detail: "7:20扒炉" },
    { _id: "evt_3", bizDate, shift: "day", furnaceCode: "F3", furnaceName: "3号炉", runId: "run_f3_106", productCode: "H-106", eventType: "转料", eventTime: `${bizDate} 14:20:00`, detail: "7:40加完106，转1002，14:20加料，14:40开火，18:20出料" },
    { _id: "evt_4", bizDate, shift: "night", furnaceCode: "F3", furnaceName: "3号炉", runId: "run_f3_1002", productCode: "H-1002", eventType: "换设备", eventTime: `${bizDate} 04:10:00`, detail: "4:10-4:40换加料机（3换6）" },
    { _id: "evt_5", bizDate, shift: "day", furnaceCode: "F4", furnaceName: "4号炉", runId: "run_f4_301", productCode: "H-301", eventType: "转料", eventTime: `${bizDate} 12:00:00`, detail: "8:10加料，8:37开火，12:00出料301" },
    { _id: "evt_6", bizDate, shift: "night", furnaceCode: "F4", furnaceName: "4号炉", runId: "run_f4_310", productCode: "H-310", eventType: "转料", eventTime: `${bizDate} 01:20:00`, detail: "22:00加完301，1:20加料310，1:50开火，4:10出料" },
  ];

  const temperatures = [
    { _id: "tmp_1", bizDate, furnaceCode: "F5", furnaceName: "5号炉", runId: "", productCode: "H-N-2", measuredAt: `${bizDate} 08:30:00`, actualTemp: 1059, furnaceTemp: 1048, avgFurnaceTemp: 1044, extraParam: "", statusTag: "正常", note: "" },
    { _id: "tmp_2", bizDate, furnaceCode: "F5", furnaceName: "5号炉", runId: "", productCode: "H-N-2", measuredAt: `${bizDate} 11:10:00`, actualTemp: 1064, furnaceTemp: 1058, avgFurnaceTemp: 1051, extraParam: "", statusTag: "正常", note: "" },
    { _id: "tmp_3", bizDate, furnaceCode: "F5", furnaceName: "5号炉", runId: "", productCode: "H-N-2", measuredAt: `${bizDate} 16:00:00`, actualTemp: 1034, furnaceTemp: 1046, avgFurnaceTemp: 1026, extraParam: "", statusTag: "转料", note: "转料H-928" },
    { _id: "tmp_4", bizDate, furnaceCode: "F3", furnaceName: "3号炉", runId: "run_f3_106", productCode: "H-106", measuredAt: `${bizDate} 15:30:00`, actualTemp: 1081, furnaceTemp: 1035, avgFurnaceTemp: 1096, extraParam: "", statusTag: "正常", note: "" },
    { _id: "tmp_5", bizDate, furnaceCode: "F4", furnaceName: "4号炉", runId: "run_f4_2466", productCode: "H-2466", measuredAt: `${bizDate} 11:30:00`, actualTemp: 1089, furnaceTemp: 1091, avgFurnaceTemp: 1031, extraParam: "", statusTag: "堵", note: "8:30出现堵料，11:30恢复正常" },
  ];

  return { furnaces, products, staff, runs, outputs, temperatures, events, energies };
}

module.exports = { createSeedDatabase };
