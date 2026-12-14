"use strict";

/**
 * PR 变更文件过滤、共享副本去重与字符预算截断模块。
 *
 * 目标：
 * 1. 跳过图片、锁文件与压缩产物，避免无效噪声浪费 Token。
 * 2. 若本次 PR 已修改根目录 shared/xxx.js，则跳过 miniprogram/shared/xxx.js 与
 *    cloudfunctions/productionService/shared/xxx.js 两份同步副本，避免 3 倍重复送审；
 *    但若只改了副本未改根目录真源，则照常送审以便模型立刻揪出错误。
 * 3. 严格区分「部分截断（truncatedFiles）」与「完全未送审（omittedFiles）」，
 *    避免误导模型对完全未展示的文件做臆测。
 */

const DEFAULT_MAX_DIFF_CHARS = 200_000;
const DEFAULT_MAX_FILE_CHARS = 50_000;

const IGNORED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".svg",
  ".bmp",
  ".pdf",
  ".zip",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp3",
  ".mp4",
]);

const IGNORED_BASENAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
]);

const SHARED_MIRROR_PREFIXES = [
  "miniprogram/shared/",
  "cloudfunctions/productionService/shared/",
];

function getLowerExtension(filename) {
  const idx = filename.lastIndexOf(".");
  return idx === -1 ? "" : filename.slice(idx).toLowerCase();
}

function getBasename(filename) {
  const normalized = filename.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

function isIgnoredAsset(filename) {
  const normalized = filename.replace(/\\/g, "/");
  const base = getBasename(normalized).toLowerCase();
  if (IGNORED_BASENAMES.has(base)) return true;
  if (base.endsWith(".min.js") || base.endsWith(".min.css")) return true;
  return IGNORED_EXTENSIONS.has(getLowerExtension(base));
}

function findSharedMirrorSource(filename) {
  const normalized = filename.replace(/\\/g, "/");
  for (const prefix of SHARED_MIRROR_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return `shared/${normalized.slice(prefix.length)}`;
    }
  }
  return null;
}

function prepareDiffContext(files, options = {}) {
  const maxDiffChars = Number(options.maxDiffChars) || DEFAULT_MAX_DIFF_CHARS;
  const maxFileChars = Number(options.maxFileChars) || DEFAULT_MAX_FILE_CHARS;
  const filesCapped = Boolean(options.filesCapped);

  const changedPaths = new Set((files || []).map((f) => String(f.filename || "").replace(/\\/g, "/")));
  const reviewedFiles = [];
  const skippedFiles = [];
  const truncatedFiles = [];
  const omittedFiles = [];
  const sections = [];
  let usedChars = 0;
  let budgetExhausted = false;

  for (const file of files || []) {
    const filename = String(file.filename || "").replace(/\\/g, "/");
    const status = file.status || "modified";
    const additions = Number(file.additions || 0);
    const deletions = Number(file.deletions || 0);

    if (isIgnoredAsset(filename)) {
      skippedFiles.push({ filename, reason: "静态资源/锁文件" });
      continue;
    }

    const mirrorSource = findSharedMirrorSource(filename);
    if (mirrorSource && changedPaths.has(mirrorSource)) {
      skippedFiles.push({ filename, reason: `已随 ${mirrorSource} 同步校验` });
      continue;
    }

    if (!file.patch) {
      skippedFiles.push({ filename, reason: "无文本 diff（二进制或过大）" });
      continue;
    }

    if (budgetExhausted) {
      omittedFiles.push(filename);
      continue;
    }

    let patch = String(file.patch);
    let fileTruncated = false;
    if (patch.length > maxFileChars) {
      patch = `${patch.slice(0, maxFileChars)}\n... [单文件 diff 过长，已截断]`;
      fileTruncated = true;
    }

    const header = `### File: ${filename} (${status}, +${additions}/-${deletions})\n\`\`\`diff\n`;
    const footer = "\n```\n";
    const remaining = maxDiffChars - usedChars;

    if (remaining <= header.length + footer.length + 120) {
      budgetExhausted = true;
      omittedFiles.push(filename);
      continue;
    }

    const allowedPatchLen = remaining - header.length - footer.length;
    if (patch.length > allowedPatchLen) {
      patch = `${patch.slice(0, Math.max(0, allowedPatchLen - 40))}\n... [达到总审查字数上限，已截断]`;
      fileTruncated = true;
      budgetExhausted = true;
    }

    const block = `${header}${patch}${footer}`;
    sections.push(block);
    usedChars += block.length;
    reviewedFiles.push(filename);
    if (fileTruncated) truncatedFiles.push(filename);
  }

  return {
    diffText: sections.join("\n"),
    reviewedFiles,
    skippedFiles,
    truncatedFiles,
    omittedFiles,
    filesCapped,
    totalFiles: (files || []).length,
    totalChars: usedChars,
  };
}

module.exports = {
  DEFAULT_MAX_DIFF_CHARS,
  DEFAULT_MAX_FILE_CHARS,
  isIgnoredAsset,
  findSharedMirrorSource,
  prepareDiffContext,
};
