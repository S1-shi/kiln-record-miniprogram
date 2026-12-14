#!/usr/bin/env node
"use strict";

/**
 * 防呆开发自动链路：同步远端 main -> 创建分支 -> 同步更新 -> 本地验证与 PR 规范校验 -> 提 PR。
 *
 * 用法：
 *   npm run flow:start -- feat/your-task     # 强制同步 origin/main 后创建并切换新分支
 *   npm run flow:sync                        # 将远端最新 origin/main 合并到当前开发分支（支持 --rebase）
 *   npm run flow:pr -- --title "feat: ..."   # 校验基线新鲜度 + verify + PR 模板后推送并创建 PR
 *
 * 设计原则：
 * - 零第三方依赖，跨平台支持 Windows (PowerShell 7 / Git Bash)、macOS 与 Linux。
 * - 所有外部命令通过 execFileSync 参数数组调用，杜绝 Shell 注入风险。
 * - 绝不静默覆盖脏工作区或本地 main 上的误提交，确保零数据丢失。
 */

const { execFileSync } = require("node:child_process");
const { existsSync, readFileSync, unlinkSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { validatePrBody, formatFailureReport } = require("./check-pr-body");

const DEFAULT_BASE_BRANCH = "main";
const PROTECTED_BRANCHES = new Set(["main", "master"]);
const ALLOWED_BRANCH_PREFIXES = [
  "feat",
  "fix",
  "docs",
  "refactor",
  "test",
  "chore",
  "style",
  "perf",
  "ci",
  "hotfix",
];

const IMPACT_RULES = [
  {
    key: "shared",
    label: "`shared/`（已执行 `pwsh ./scripts/sync-shared.ps1` 同步三端副本）",
    match: (file) =>
      file.startsWith("shared/") ||
      file.startsWith("miniprogram/shared/") ||
      file.startsWith("cloudfunctions/productionService/shared/"),
  },
  {
    key: "miniprogram",
    label: "`miniprogram/`（小程序页面 / 组件 / 插件 / 样式）",
    match: (file) => file.startsWith("miniprogram/") && !file.startsWith("miniprogram/shared/"),
  },
  {
    key: "cloudfunctions",
    label: "`cloudfunctions/`（云函数接口 / 权限 / 数据库读写）",
    match: (file) =>
      file.startsWith("cloudfunctions/") && !file.startsWith("cloudfunctions/productionService/shared/"),
  },
  {
    key: "tooling",
    label: "`.github/`、`scripts/` 或 `tests/`（CI / 自动化脚本 / 测试）",
    match: (file) =>
      file.startsWith(".github/") ||
      file.startsWith("scripts/") ||
      file.startsWith("tests/") ||
      file === "package.json",
  },
  {
    key: "docs",
    label: "文档与配置（`README.md` / `AGENTS.md` 等）",
    match: (file) =>
      file === "README.md" ||
      file === "AGENTS.md" ||
      file.startsWith("docs/") ||
      file.endsWith(".md") ||
      file === "project.config.json" ||
      file === ".gitignore",
  },
];

function createDefaultExec() {
  return {
    capture(cmd, args, options = {}) {
      return execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        ...options,
      }).trim();
    },
    inherit(cmd, args, options = {}) {
      execFileSync(cmd, args, {
        stdio: "inherit",
        ...options,
      });
    },
  };
}

function validateBranchName(branch) {
  const name = String(branch || "").trim();
  if (!name) {
    return {
      ok: false,
      error: `请提供新分支名称，例如：npm run flow:start -- feat/export-filter`,
    };
  }
  if (PROTECTED_BRANCHES.has(name.toLowerCase()) || name.toUpperCase() === "HEAD") {
    return { ok: false, error: `禁止直接使用受保护名称「${name}」作为开发分支。` };
  }
  if (
    name.startsWith("-") ||
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.endsWith(".") ||
    name.endsWith(".lock") ||
    /[\s~^:?*[\]\\]/.test(name) ||
    name.includes("..") ||
    name.includes("//") ||
    name.includes("@{")
  ) {
    return { ok: false, error: `分支名「${name}」包含非法 Git 字符。` };
  }

  const slashIdx = name.indexOf("/");
  if (slashIdx === -1) {
    return {
      ok: false,
      error: `分支名「${name}」需采用 <类型>/<简短描述> 格式（可用前缀：${ALLOWED_BRANCH_PREFIXES.join(" / ")}），例如 feat/add-filter。`,
    };
  }

  const prefix = name.slice(0, slashIdx);
  const slug = name.slice(slashIdx + 1);
  if (!ALLOWED_BRANCH_PREFIXES.includes(prefix)) {
    return {
      ok: false,
      error: `不支持的分支前缀「${prefix}/」，请使用：${ALLOWED_BRANCH_PREFIXES.join(" / ")}。`,
    };
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{1,60}$/.test(slug)) {
    return {
      ok: false,
      error: `分支描述「${slug}」不规范，请使用 2~61 位字母、数字、连字符或点号（例如 feat/export-filter）。`,
    };
  }

  return { ok: true, name };
}

function sanitizeBranchForFilename(branch) {
  return String(branch || "unknown")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "branch";
}

function detectImpactKeys(changedFiles) {
  const normalized = (changedFiles || []).map((f) => String(f || "").replace(/\\/g, "/"));
  const matched = new Set();
  for (const rule of IMPACT_RULES) {
    if (normalized.some((file) => rule.match(file))) {
      matched.add(rule.key);
    }
  }
  return matched;
}

function buildPrDraft(changedFiles) {
  const impactKeys = detectImpactKeys(changedFiles);
  const normalizedFiles = (changedFiles || []).map((f) => String(f || "").replace(/\\/g, "/"));
  const filesPreview = normalizedFiles.length
    ? normalizedFiles.slice(0, 20).map((f) => `  - ${f}`).join("\n")
    : "  （无）";
  const extraHint =
    normalizedFiles.length > 20 ? `\n  ... 等共 ${normalizedFiles.length} 个文件` : "";

  const impactLines = IMPACT_RULES.map(
    (rule) => `- [${impactKeys.has(rule.key) ? "x" : " "}] ${rule.label}`
  ).join("\n");

  return [
    "## 变更目的",
    "<!-- 用 1~3 句话说明为什么要做这次改动（解决什么问题 / 实现什么需求，可关联 Issue） -->",
    "",
    "## 改动摘要",
    "<!-- 按模块或核心文件列出主要修改，并标出 Reviewer 应重点关注的逻辑 -->",
    `<!-- 本分支相对 origin/${DEFAULT_BASE_BRANCH} 变更的文件（供参考，提交时会被忽略）：`,
    `${filesPreview}${extraHint}`,
    "-->",
    "- ",
    "",
    "## 影响范围",
    "<!-- 已根据当前改动自动预勾选，请核对是否准确 -->",
    impactLines,
    "",
    "## 验证方式",
    "<!-- 说明本地或真机已执行的验证命令与结果（例如 npm run verify、node scripts/verify.js、微信开发者工具验证等） -->",
    "- ",
    "",
    "## 风险与注意事项",
    "<!-- 无特殊风险请明确写「无」；若涉及云函数部署、数据库索引、权限变更、旧数据兼容或回滚步骤，请在此说明 -->",
    "",
  ].join("\n");
}

function parseAheadBehind(raw) {
  const parts = String(raw || "").trim().split(/\s+/);
  const ahead = Number.parseInt(parts[0], 10);
  const behind = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) {
    throw new Error(`无法解析分支领先/落后计数：${raw}`);
  }
  return { ahead, behind };
}

function parseCliArgs(argv) {
  const list = Array.isArray(argv) ? [...argv] : [];
  if (!list.length || list[0] === "-h" || list[0] === "--help") {
    return { command: "help", args: [], flags: {} };
  }

  const command = list.shift();
  const args = [];
  const flags = {};

  for (let i = 0; i < list.length; i++) {
    const token = list[i];
    if (token === "--") continue;
    if (token === "-h" || token === "--help") {
      return { command: "help", args: [], flags: {} };
    }
    if (token === "--rebase") {
      flags.rebase = true;
      continue;
    }
    if (token === "--draft") {
      flags.draft = true;
      continue;
    }
    if (token === "--title" || token === "--body-file") {
      const value = list[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      flags[token === "--title" ? "title" : "bodyFile"] = value;
      i++;
      continue;
    }
    if (token.startsWith("--title=") || token.startsWith("--body-file=")) {
      const eqIdx = token.indexOf("=");
      const key = token.slice(0, eqIdx);
      const value = token.slice(eqIdx + 1);
      if (!value) throw new Error(`参数 ${key} 缺少取值`);
      flags[key === "--title" ? "title" : "bodyFile"] = value;
      continue;
    }
    if (token.startsWith("-")) {
      throw new Error(`未知参数：${token}`);
    }
    args.push(token);
  }

  return { command, args, flags };
}

function getHelpText() {
  return [
    "防呆开发自动链路（scripts/dev-flow.js）",
    "",
    "子命令：",
    "  npm run flow:start -- <type>/<name>                同步远端 main 并基于最新 origin/main 创建新分支",
    "  npm run flow:sync [-- --rebase]                    将远端最新 origin/main 同步到当前开发分支",
    "  npm run flow:pr [-- --title \"...\" --body-file f]   校验基线新鲜度 + 本地 verify + PR 描述后推送并创建 PR",
    "",
    "常用示例：",
    "  npm run flow:start -- feat/export-filter",
    "  npm run flow:sync",
    "  npm run flow:pr -- --title \"feat(report): add export filter\"",
    "  npm run flow:pr -- --title \"docs: update readme\" --body-file pr.md",
  ].join("\n");
}

function ensureCleanWorktree(exec) {
  const status = exec.capture("git", ["status", "--porcelain"]);
  if (status) {
    const preview = status.split(/\r?\n/).slice(0, 10).map((l) => `  ${l}`).join("\n");
    throw new Error(
      `当前工作区存在未提交改动，已中止操作以防代码串分支或漏提交：\n${preview}\n请先 git add / git commit 或 git stash -u 处理干净后再重试。`
    );
  }
}

function getCurrentBranch(exec) {
  try {
    return exec.capture("git", ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  } catch {
    throw new Error("当前处于游离 HEAD 状态，请先切换到正常开发分支后再操作。");
  }
}

function localRefExists(exec, ref) {
  try {
    exec.capture("git", ["show-ref", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

function syncLocalMainSafely(exec, currentBranch, logger) {
  const baseRef = DEFAULT_BASE_BRANCH;
  const localMainRef = `refs/heads/${baseRef}`;
  const remoteMainRef = `origin/${baseRef}`;

  if (!localRefExists(exec, localMainRef)) {
    exec.capture("git", ["branch", baseRef, remoteMainRef]);
    logger.log(`[sync] 已创建本地 ${baseRef} 并对齐 ${remoteMainRef}`);
    return;
  }

  const { ahead, behind } = parseAheadBehind(
    exec.capture("git", ["rev-list", "--left-right", "--count", `${baseRef}...${remoteMainRef}`])
  );

  if (ahead > 0) {
    throw new Error(
      [
        `本地 ${baseRef} 领先 ${remoteMainRef} 共 ${ahead} 个提交（不应直接在 ${baseRef} 上开发提交）。`,
        "为防止丢失你的本地改动，脚本已中止。请先用以下命令将提交迁移到新分支：",
        `  git branch rescue/local-main ${baseRef}`,
        `  git checkout ${baseRef} && git reset --hard ${remoteMainRef}`,
      ].join("\n")
    );
  }

  if (behind > 0) {
    if (currentBranch === baseRef) {
      exec.capture("git", ["merge", "--ff-only", remoteMainRef]);
    } else {
      exec.capture("git", ["branch", "-f", baseRef, remoteMainRef]);
    }
    logger.log(`[sync] 本地 ${baseRef} 已快进同步 ${behind} 个远端提交`);
  }
}

function runStart({ branch, exec, logger }) {
  const check = validateBranchName(branch);
  if (!check.ok) throw new Error(check.error);

  ensureCleanWorktree(exec);
  const currentBranch = getCurrentBranch(exec);

  logger.log(`[1/4] 拉取远端最新 origin/${DEFAULT_BASE_BRANCH}...`);
  exec.capture("git", [
    "fetch",
    "--no-tags",
    "origin",
    `+refs/heads/${DEFAULT_BASE_BRANCH}:refs/remotes/origin/${DEFAULT_BASE_BRANCH}`,
  ]);

  logger.log(`[2/4] 安全对齐本地 ${DEFAULT_BASE_BRANCH} 分支...`);
  syncLocalMainSafely(exec, currentBranch, logger);

  logger.log(`[3/4] 检查分支名「${check.name}」是否冲突...`);
  if (localRefExists(exec, `refs/heads/${check.name}`)) {
    throw new Error(`本地已存在同名分支「${check.name}」，请更换名称或手动切换检查。`);
  }
  const remoteMatch = exec.capture("git", ["ls-remote", "--heads", "origin", `refs/heads/${check.name}`]);
  if (remoteMatch) {
    throw new Error(`远端 origin 已存在同名分支「${check.name}」，为避免覆盖旧分支请更换名称。`);
  }

  logger.log(`[4/4] 基于最新 origin/${DEFAULT_BASE_BRANCH} 创建并切换至「${check.name}」...`);
  exec.capture("git", ["checkout", "--no-track", "-b", check.name, `origin/${DEFAULT_BASE_BRANCH}`]);

  const headSummary = exec.capture("git", ["log", "-1", "--pretty=%h %s", "HEAD"]);
  logger.log(`\n✅ 已就绪！新分支 ${check.name} 基于最新 main（${headSummary}）。`);
  logger.log("开发并提交完成后，运行以下命令自动校验并提 PR：");
  logger.log(`  npm run flow:pr -- --title "feat: 简明标题"`);
  return 0;
}

function runSync({ rebase = false, exec, logger }) {
  const currentBranch = getCurrentBranch(exec);
  if (PROTECTED_BRANCHES.has(currentBranch)) {
    throw new Error(
      `当前位于 ${currentBranch} 分支。如需开始新任务，请直接运行 npm run flow:start -- feat/你的任务名。`
    );
  }

  ensureCleanWorktree(exec);

  logger.log(`[1/3] 拉取远端最新 origin/${DEFAULT_BASE_BRANCH}...`);
  exec.capture("git", [
    "fetch",
    "--no-tags",
    "origin",
    `+refs/heads/${DEFAULT_BASE_BRANCH}:refs/remotes/origin/${DEFAULT_BASE_BRANCH}`,
  ]);
  syncLocalMainSafely(exec, currentBranch, logger);

  const { behind } = parseAheadBehind(
    exec.capture("git", ["rev-list", "--left-right", "--count", `HEAD...origin/${DEFAULT_BASE_BRANCH}`])
  );
  if (behind === 0) {
    logger.log(`✅ 分支 ${currentBranch} 已包含最新 origin/${DEFAULT_BASE_BRANCH}，无需同步。`);
    return 0;
  }

  logger.log(`[2/3] 当前分支落后 origin/${DEFAULT_BASE_BRANCH} 共 ${behind} 个提交，开始${rebase ? "变基" : "合并"}同步...`);
  try {
    if (rebase) {
      exec.inherit("git", ["rebase", `origin/${DEFAULT_BASE_BRANCH}`]);
    } else {
      exec.inherit("git", ["merge", "--no-edit", `origin/${DEFAULT_BASE_BRANCH}`]);
    }
  } catch {
    throw new Error(
      rebase
        ? "rebase 过程中遇到冲突，请手动解决冲突后执行 git rebase --continue，并重新运行 npm run verify。"
        : "merge 过程中遇到冲突，请手动解决冲突并提交，然后重新运行 npm run verify。"
    );
  }

  logger.log(`[3/3] ✅ 已同步最新 origin/${DEFAULT_BASE_BRANCH} 到 ${currentBranch}，建议运行 npm run verify 后再推送。`);
  return 0;
}

function runPr({
  title = "",
  bodyFile = "",
  draft = false,
  exec,
  logger,
  repoRoot = path.resolve(__dirname, ".."),
  cwd = process.cwd(),
}) {
  const currentBranch = getCurrentBranch(exec);
  if (PROTECTED_BRANCHES.has(currentBranch)) {
    throw new Error(`禁止在 ${currentBranch} 分支直接提 PR，请先运行 npm run flow:start -- <类型>/<名称> 创建开发分支。`);
  }

  ensureCleanWorktree(exec);

  logger.log(`[1/6] 拉取远端最新 origin/${DEFAULT_BASE_BRANCH} 并检查分支新鲜度...`);
  exec.capture("git", [
    "fetch",
    "--no-tags",
    "origin",
    `+refs/heads/${DEFAULT_BASE_BRANCH}:refs/remotes/origin/${DEFAULT_BASE_BRANCH}`,
  ]);

  const { ahead, behind } = parseAheadBehind(
    exec.capture("git", ["rev-list", "--left-right", "--count", `HEAD...origin/${DEFAULT_BASE_BRANCH}`])
  );
  if (behind > 0) {
    throw new Error(
      [
        `当前分支「${currentBranch}」落后 origin/${DEFAULT_BASE_BRANCH} 共 ${behind} 个提交，已拦截提 PR（防止基于旧代码合入）。`,
        "请先同步最新代码后再重试：",
        "  npm run flow:sync",
      ].join("\n")
    );
  }
  if (ahead === 0) {
    throw new Error(`当前分支「${currentBranch}」相对 origin/${DEFAULT_BASE_BRANCH} 没有新提交，无需创建 PR。`);
  }

  logger.log("[2/6] 检查 GitHub CLI (gh) 登录状态与现有 PR...");
  try {
    exec.capture("gh", ["auth", "status"]);
  } catch {
    throw new Error("未检测到已登录的 GitHub CLI (gh)。请先安装 gh 并运行 `gh auth login` 后重试。");
  }

  const existingRaw = exec.capture("gh", [
    "pr",
    "list",
    "--head",
    currentBranch,
    "--base",
    DEFAULT_BASE_BRANCH,
    "--state",
    "open",
    "--json",
    "number,url",
  ]);
  const existingPrs = existingRaw ? JSON.parse(existingRaw) : [];
  const existingPr = Array.isArray(existingPrs) && existingPrs.length > 0 ? existingPrs[0] : null;

  logger.log("[3/6] 校验 PR 描述规范...");
  let resolvedBodyPath = "";
  let usedAutoDraft = false;

  if (bodyFile) {
    resolvedBodyPath = path.resolve(cwd, bodyFile);
    if (!existsSync(resolvedBodyPath)) {
      throw new Error(`指定的 PR 描述文件不存在：${resolvedBodyPath}`);
    }
    const content = readFileSync(resolvedBodyPath, "utf8");
    const check = validatePrBody(content);
    if (!check.ok) {
      throw new Error(formatFailureReport(check.errors));
    }
  } else if (!existingPr) {
    const gitDirRaw = exec.capture("git", ["rev-parse", "--git-dir"]);
    const gitDir = path.resolve(cwd, gitDirRaw);
    const draftPath = path.join(gitDir, `pr-draft-${sanitizeBranchForFilename(currentBranch)}.md`);
    if (!existsSync(draftPath)) {
      const diffFilesRaw = exec.capture("git", [
        "diff",
        "--name-only",
        `origin/${DEFAULT_BASE_BRANCH}...HEAD`,
      ]);
      const changedFiles = diffFilesRaw ? diffFilesRaw.split(/\r?\n/).filter(Boolean) : [];
      writeFileSync(draftPath, buildPrDraft(changedFiles), "utf8");
      const titleArg = title
        ? ` -- --title "${title}"`
        : ahead > 1
          ? ` -- --title "<简明PR标题>"`
          : "";
      throw new Error(
        [
          "尚未提供 PR 描述正文。已根据当前变更自动预勾选影响范围并生成草稿：",
          `  ${draftPath}`,
          "请打开并填写「变更目的 / 改动摘要 / 验证方式 / 风险与注意事项」，保存后重新运行：",
          `  npm run flow:pr${titleArg}`,
          "（也可以通过 --body-file <文件> 直接指定已写好的 Markdown 文件。）",
        ].join("\n")
      );
    }

    const content = readFileSync(draftPath, "utf8");
    const check = validatePrBody(content);
    if (!check.ok) {
      throw new Error(`${formatFailureReport(check.errors)}\n\n草稿文件位置：${draftPath}`);
    }
    resolvedBodyPath = draftPath;
    usedAutoDraft = true;
  }

  let resolvedTitle = String(title || "").trim();
  if (!existingPr && !resolvedTitle) {
    if (ahead === 1) {
      resolvedTitle = exec.capture("git", ["log", "-1", "--pretty=%s", "HEAD"]);
    } else {
      throw new Error(
        `当前分支包含 ${ahead} 个提交，请通过 --title "<简明标题>" 显式指定 PR 标题（避免误用最后一条提交信息）。`
      );
    }
  }

  logger.log("[4/6] 运行本地门禁校验（check:shared + 全部测试）...");
  exec.inherit(process.execPath, [path.join(repoRoot, "scripts", "check-shared.mjs")]);
  exec.inherit(process.execPath, [path.join(repoRoot, "scripts", "run-tests.js")]);

  logger.log(`[5/6] 推送分支「${currentBranch}」到 origin...`);
  exec.inherit("git", ["push", "-u", "origin", currentBranch]);

  logger.log("[6/6] 创建或更新 Pull Request...");
  if (existingPr) {
    if (resolvedBodyPath || resolvedTitle) {
      const editArgs = ["pr", "edit", String(existingPr.number)];
      if (resolvedTitle) editArgs.push("--title", resolvedTitle);
      if (resolvedBodyPath) editArgs.push("--body-file", resolvedBodyPath);
      exec.capture("gh", editArgs);
    }
    logger.log(`\n✅ 分支已推送并更新现有 PR #${existingPr.number}：${existingPr.url}`);
    return 0;
  }

  const createArgs = [
    "pr",
    "create",
    "--base",
    DEFAULT_BASE_BRANCH,
    "--head",
    currentBranch,
    "--title",
    resolvedTitle,
    "--body-file",
    resolvedBodyPath,
  ];
  if (draft) createArgs.push("--draft");

  const prUrl = exec.capture("gh", createArgs);
  if (usedAutoDraft && existsSync(resolvedBodyPath)) {
    try {
      unlinkSync(resolvedBodyPath);
    } catch {
      // 清理临时草稿失败不影响已创建的 PR
    }
  }
  logger.log(`\n✅ Pull Request 创建成功：${prUrl}`);
  return 0;
}

function runCli({ argv = process.argv.slice(2), exec = createDefaultExec(), logger = console } = {}) {
  const parsed = parseCliArgs(argv);
  if (parsed.command === "help") {
    logger.log(getHelpText());
    return 0;
  }
  if (parsed.command === "start") {
    return runStart({ branch: parsed.args[0], exec, logger });
  }
  if (parsed.command === "sync") {
    return runSync({ rebase: Boolean(parsed.flags.rebase), exec, logger });
  }
  if (parsed.command === "pr") {
    return runPr({
      title: parsed.flags.title || "",
      bodyFile: parsed.flags.bodyFile || "",
      draft: Boolean(parsed.flags.draft),
      exec,
      logger,
    });
  }
  throw new Error(`未知子命令「${parsed.command}」。请运行 node scripts/dev-flow.js --help 查看用法。`);
}

if (require.main === module) {
  try {
    process.exitCode = runCli();
  } catch (err) {
    console.error(`\n[dev-flow] ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_BASE_BRANCH,
  ALLOWED_BRANCH_PREFIXES,
  IMPACT_RULES,
  validateBranchName,
  sanitizeBranchForFilename,
  detectImpactKeys,
  buildPrDraft,
  parseAheadBehind,
  parseCliArgs,
  runStart,
  runSync,
  runPr,
  runCli,
};
