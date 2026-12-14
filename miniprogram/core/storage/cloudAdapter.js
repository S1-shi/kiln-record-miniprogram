/**
 * 微信云开发存储驱动：所有操作统一转发至 productionService 云函数
 */
async function callCloud(action, payload = {}) {
  let res;
  try {
    res = await wx.cloud.callFunction({
      name: "productionService",
      data: { action, payload },
    });
  } catch (error) {
    console.error("云函数调用失败", action, error);
    throw Object.assign(new Error("云服务连接失败，请稍后重试"),{code:"NETWORK"});
  }
  const result = res && res.result;
  if (!result || !result.success) {
    const error = new Error((result && result.errMsg) || "云函数调用失败");
    error.code = result && result.code;
    throw error;
  }
  return result.data;
}

module.exports = {
  name: "cloud",
  queryBook: (p) => callCloud("queryBook", p),
  operate: (p) => callCloud("operate", p),
  initCloudCollections: (payload) => callCloud("initCollections", payload),
  getAccess: () => callCloud("getAccess"),
  getMasterData: () => callCloud("getMasterData"),
  getDashboard: (bizDate) => callCloud("getDashboard", { bizDate }),
  getDailyReport: (bizDate) => callCloud("getDailyReport", { bizDate }),
  getRecordContext: (bizDate) => callCloud("getRecordContext", { bizDate }),
  getRecordHints: (bizDate) => callCloud("getRecordHints", { bizDate }),
  addOutputRecord: (payload) => callCloud("addOutputRecord", payload),
  addTempRecord: (payload) => callCloud("addTempRecord", payload),
  addProcessEvent: (payload) => callCloud("addProcessEvent", payload),
  switchFurnaceState: (payload) => callCloud("switchFurnaceState", payload),
  saveEnergyRecord: (payload) => callCloud("saveEnergyRecord", payload),
  deleteRecord: (collection, id, clientRequestId) => callCloud("deleteRecord", { collection, id, clientRequestId }),
  manageMasterData: (payload) => callCloud("manageMasterData", payload),
  setPluginEnabled: (payload) => callCloud("setPluginEnabled", payload),
};
