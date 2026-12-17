/**
 * 跨 Tab 页快捷录入意图管理，避免各页面直接裸读写 getApp().globalData
 */
function setRecordIntent(intent = null) {
  const app = typeof getApp === "function" ? getApp() : null;
  if (app && app.globalData) {
    app.globalData.pendingRecordIntent = intent ? { ...intent } : null;
  }
}

function consumeRecordIntent() {
  const app = typeof getApp === "function" ? getApp() : null;
  if (!app || !app.globalData || !app.globalData.pendingRecordIntent) {
    return null;
  }
  const intent = app.globalData.pendingRecordIntent;
  app.globalData.pendingRecordIntent = null;
  return intent;
}

function navigateToRecord(intent = {}) {
  setRecordIntent(intent);
  wx.switchTab({ url: "/pages/record/index" });
}

module.exports = {
  consumeRecordIntent,
  navigateToRecord,
};
