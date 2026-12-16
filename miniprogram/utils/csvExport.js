const { buildReportCsv } = require("../shared/reportCalc");
const ui = require("./ui");

function copyCsvToClipboard(csvContent) {
  return new Promise((resolve, reject) => {
    wx.setClipboardData({
      data: csvContent,
      success: () => {
        ui.success("已复制 CSV");
        resolve();
      },
      fail: () => reject(new Error("无法复制 CSV，请检查隐私授权")),
    });
  });
}

/**
 * 生成指定生产日 CSV 并拉起系统转发或剪贴板降级复制
 */
async function exportAndShareCsv(report, exportType = "daily") {
  const { fileName, csvContent } = buildReportCsv(report, exportType);
  const shareSupported = typeof wx.shareFileMessage === "function";
  const choice = await new Promise((resolve) => {
    wx.showActionSheet({
      itemList: shareSupported ? ["转发 CSV 文件（Excel 直接打开）", "复制 CSV 文本"] : ["复制 CSV 文本"],
      success: ({ tapIndex }) => resolve(tapIndex),
      fail: () => resolve(null),
    });
  });
  if (choice === null) return;
  if (!shareSupported || choice === 1) return copyCsvToClipboard(csvContent);

  // 每种报表只保留一个本地转发文件，分享时使用带生产日期的文件名。
  const filePath = `${wx.env.USER_DATA_PATH}/kiln-${exportType === "temperature" ? "temperature" : "daily"}.csv`;
  try {
    wx.getFileSystemManager().writeFileSync(filePath, csvContent, "utf8");
  } catch (error) {
    console.error("CSV 文件写入失败", error);
    throw new Error("无法写入 CSV，可重新选择复制文本");
  }
  return new Promise((resolve, reject) => {
    wx.shareFileMessage({
      filePath,
      fileName,
      success: resolve,
      fail: (error) => {
        if (/cancel/i.test(error?.errMsg || "")) resolve();
        else reject(new Error("无法转发 CSV，可重新选择复制文本"));
      },
    });
  });
}

module.exports = {
  exportAndShareCsv,
};
