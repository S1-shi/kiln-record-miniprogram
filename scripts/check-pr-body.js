#!/usr/bin/env node
"use strict";

/**
 * Pull Request 描述正文规范校验脚本（零外部依赖）。
 *
 * 目标：
 * 1. 强制 PR 作者按 `.github/PULL_REQUEST_TEMPLATE.md` 写明变更目的、改动摘要、
 *    影响范围、验证方式与风险注意事项，降低 Reviewer 理解成本。
 * 2. 在 GitHub Actions 中直接读取 GITHUB_EVENT_PATH，避免把 PR 正文拼进 Shell 造成注入风险。
 * 3. 支持本地 `--file <path>` 参数用于提交前自检与单元测试。
 */

const { readFileSync } = require("node:fs");
const path = require("node:path");

const REQUIRED_SECTIONS = [
  {
    title: "变更目的",
    kind: "text",
    minLength: 4,
    allowNone: false,
    hint: "请用 1~3 句话说明为什么要做这次改动（解决什么问题或实现什么需求）。",
  },
  {
    title: "改动摘要",
    kind: "text",
    minLength: 4,
    allowNone: false,
    hint: "请按模块或核心文件列出主要修改，并标出 Reviewer 应重点关注的逻辑。",
  },
  {
    title: "影响范围",
    kind: "checklist",
    hint: "请至少勾选一项本次改动涉及的区域（将 `- [ ]` 改为 `- [x]`）。",
  },
  {
    title: "验证方式",
    kind: "text",
    minLength: 4,
    allowNone: false,
    hint: "请写明已执行的验证命令或手动核对方式与结果（如 `npm run verify`、`node scripts/verify.js`）。",
  },
  {
    title: "风险与注意事项",
    kind: "text",
    minLength: 1,
    allowNone: true,
    hint: "无特殊风险请明确写「无」；若涉及云函数部署、数据库索引、权限或旧数据兼容请说明。",
  },
];

const ALWAYS_PLACEHOLDER_SET = new Set([
  "todo",
  "tbd",
  "wip",
  "xxx",
  "待补充",
  "待填写",
  "待完善",
  "占位",
  "略",
]);

const NONE_PLACEHOLDER_SET = new Set([
  "无",
  "暂无",
  "没有",
  "无特殊",
  "none",
  "n/a",
  "na",
  "null",
  "nil",
]);

const TEMPLATE_PATH = ".github/PULL_REQUEST_TEMPLATE.md";

function matchFenceOpen(line) {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  return { char: m[1][0], length: m[1].length };
}

function isFenceClose(line, fence) {
  const escaped = fence.char === "`" ? "`" : "~";
  const pattern = new RegExp(`^\\s{0,3}${escaped}{${fence.length},}\\s*$`);
  return pattern.test(line);
}

/**
 * 仅移除围栏代码块（``` / ~~~）之外的 HTML 注释，避免代码块里的示例被误删，
 * 同时防止注释掉的模板标题（<!-- ## 变更目的 -->）绕过校验。
 */
function stripHtmlCommentsOutsideFences(markdown) {
  const normalized = String(markdown || "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const segments = [];
  let buffer = [];
  let fence = null;

  const flush = (isCode) => {
    if (!buffer.length) return;
    segments.push({ isCode, text: buffer.join("\n") });
    buffer = [];
  };

  for (const line of lines) {
    if (!fence) {
      const opened = matchFenceOpen(line);
      if (opened) {
        flush(false);
        fence = opened;
        buffer.push(line);
        continue;
      }
      buffer.push(line);
    } else {
      buffer.push(line);
      if (isFenceClose(line, fence)) {
        flush(true);
        fence = null;
      }
    }
  }
  flush(Boolean(fence));

  return segments
    .map((seg) => (seg.isCode ? seg.text : seg.text.replace(/<!--[\s\S]*?-->/g, "")))
    .join("\n");
}

function normalizeHeadingTitle(raw) {
  return String(raw || "")
    .replace(/\s+#+$/, "")
    .replace(/[：:]\s*$/, "")
    .trim();
}

function parseSections(markdown) {
  const cleaned = stripHtmlCommentsOutsideFences(markdown);
  const lines = cleaned.split("\n");
  const sections = new Map();
  const duplicates = [];

  let fence = null;
  let currentTitle = null;
  let currentLines = [];

  const commitCurrent = () => {
    if (currentTitle === null) return;
    const content = currentLines.join("\n").trim();
    if (!sections.has(currentTitle)) {
      sections.set(currentTitle, content);
    }
    currentTitle = null;
    currentLines = [];
  };

  for (const line of lines) {
    if (!fence) {
      const opened = matchFenceOpen(line);
      if (opened) {
        fence = opened;
        if (currentTitle !== null) currentLines.push(line);
        continue;
      }

      const headingMatch = line.match(/^##\s+(.+?)\s*$/);
      if (headingMatch) {
        commitCurrent();
        const title = normalizeHeadingTitle(headingMatch[1]);
        if (sections.has(title)) {
          duplicates.push(title);
          currentTitle = null;
        } else {
          currentTitle = title;
        }
        continue;
      }

      if (currentTitle !== null) currentLines.push(line);
    } else {
      if (currentTitle !== null) currentLines.push(line);
      if (isFenceClose(line, fence)) {
        fence = null;
      }
    }
  }
  commitCurrent();

  return { sections, duplicates };
}

function hasCheckedChecklistItem(content) {
  const lines = String(content || "").split("\n");
  let fence = null;
  for (const line of lines) {
    if (!fence) {
      const opened = matchFenceOpen(line);
      if (opened) {
        fence = opened;
        continue;
      }
      if (/^\s*(?:[-*+]|\d+\.)\s+\[[xX]\]\s+\S+/.test(line)) {
        return true;
      }
    } else if (isFenceClose(line, fence)) {
      fence = null;
    }
  }
  return false;
}

function extractMeaningfulText(content) {
  const lines = String(content || "").split("\n");
  const kept = [];
  let fence = null;

  for (const line of lines) {
    if (!fence) {
      const opened = matchFenceOpen(line);
      if (opened) {
        fence = opened;
        continue;
      }
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) continue;
      const stripped = line
        .replace(/^\s*(?:>\s*)+/, "")
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s*)?/, "")
        .trim();
      if (stripped) kept.push(stripped);
    } else {
      if (isFenceClose(line, fence)) {
        fence = null;
        continue;
      }
      const trimmed = line.trim();
      if (trimmed) kept.push(trimmed);
    }
  }

  return kept.join(" ").replace(/\s+/g, " ").trim();
}

function normalizeForPlaceholder(text) {
  return String(text || "")
    .replace(/[`*_~|]/g, "")
    .replace(/^[\s。，,.！!？?：:；;（）()【】[\]「」"'…—-]+|[\s。，,.！!？?：:；;（）()【】[\]「」"'…—-]+$/g, "")
    .toLowerCase();
}

function countMeaningfulChars(text) {
  return String(text || "")
    .replace(/[\s`*_~|。，,.！!？?：:；;（）()【】[\]「」"'…—-]+/g, "")
    .length;
}

function validatePrBody(body) {
  const errors = [];
  const raw = typeof body === "string" ? body.trim() : "";

  if (!raw) {
    return {
      ok: false,
      errors: [
        "PR 描述正文不能为空。请按照 `.github/PULL_REQUEST_TEMPLATE.md` 填写变更目的、改动摘要、影响范围、验证方式与风险说明。",
      ],
    };
  }

  const { sections, duplicates } = parseSections(raw);
  const requiredTitles = new Set(REQUIRED_SECTIONS.map((s) => s.title));

  for (const dup of new Set(duplicates)) {
    if (requiredTitles.has(dup)) {
      errors.push(`存在重复章节「## ${dup}」，请合并后仅保留一处。`);
    }
  }

  for (const spec of REQUIRED_SECTIONS) {
    if (!sections.has(spec.title)) {
      errors.push(`缺少必填章节「## ${spec.title}」：${spec.hint}`);
      continue;
    }

    const content = sections.get(spec.title);
    if (spec.kind === "checklist") {
      if (!hasCheckedChecklistItem(content)) {
        errors.push(`「## ${spec.title}」未勾选任何条目：${spec.hint}`);
      }
      continue;
    }

    const meaningful = extractMeaningfulText(content);
    if (!meaningful) {
      errors.push(`「## ${spec.title}」内容为空：${spec.hint}`);
      continue;
    }

    const normalized = normalizeForPlaceholder(meaningful);
    if (!normalized || ALWAYS_PLACEHOLDER_SET.has(normalized)) {
      errors.push(`「## ${spec.title}」不能使用占位文案，请填写真实内容：${spec.hint}`);
      continue;
    }

    if (!spec.allowNone && NONE_PLACEHOLDER_SET.has(normalized)) {
      errors.push(`「## ${spec.title}」不能仅填「${meaningful}」：${spec.hint}`);
      continue;
    }

    const charCount = countMeaningfulChars(meaningful);
    if (charCount < spec.minLength) {
      errors.push(
        `「## ${spec.title}」内容过于简略（至少需要 ${spec.minLength} 个有效字符）：${spec.hint}`
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

function formatFailureReport(errors) {
  const lines = [
    "PR 描述规范校验失败：",
    ...errors.map((item) => `  - ${item}`),
    "",
    `请参照 ${TEMPLATE_PATH} 补全 PR 描述。`,
    "提示：直接在 GitHub PR 页面点击右上角 Edit 修改描述后，CI `verify` 检查会自动重新运行，无需重新提交代码。",
  ];
  return lines.join("\n");
}

function runCli({ argv = process.argv.slice(2), env = process.env, readFile = readFileSync, logger = console } = {}) {
  const fileFlagIndex = argv.indexOf("--file");
  if (fileFlagIndex !== -1) {
    const filePath = argv[fileFlagIndex + 1];
    if (!filePath) {
      logger.error("缺少文件路径参数，用法：node scripts/check-pr-body.js --file <markdown文件>");
      return 1;
    }
    const content = readFile(path.resolve(filePath), "utf8");
    const result = validatePrBody(content);
    if (!result.ok) {
      logger.error(formatFailureReport(result.errors));
      return 1;
    }
    logger.log("PR 描述规范校验通过（5 项必填章节齐全且内容有效）");
    return 0;
  }

  const eventPath = (env.GITHUB_EVENT_PATH || "").trim();
  if (!eventPath) {
    logger.error("未提供 --file 且缺少 GITHUB_EVENT_PATH。用法：node scripts/check-pr-body.js --file <markdown文件>");
    return 1;
  }

  const event = JSON.parse(readFile(eventPath, "utf8"));
  if (!event || !event.pull_request) {
    logger.log("未检测到 Pull Request 上下文，跳过 PR 描述规范校验。");
    return 0;
  }

  const result = validatePrBody(event.pull_request.body);
  if (!result.ok) {
    logger.error(formatFailureReport(result.errors));
    return 1;
  }

  logger.log(`PR #${event.pull_request.number || "?"} 描述规范校验通过（5 项必填章节齐全且内容有效）`);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = runCli();
  } catch (err) {
    console.error("[check-pr-body] 执行失败：", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

module.exports = {
  REQUIRED_SECTIONS,
  TEMPLATE_PATH,
  stripHtmlCommentsOutsideFences,
  parseSections,
  hasCheckedChecklistItem,
  extractMeaningfulText,
  validatePrBody,
  formatFailureReport,
  runCli,
};
