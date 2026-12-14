#!/usr/bin/env node
"use strict";

/**
 * PR 基线新鲜度校验脚本（零外部依赖）。
 *
 * 目标：
 * 防止开发者未同步远端最新 main 就基于旧代码开发并提 PR。
 * 在 GitHub Actions `pull_request` 场景下，不依赖合成合并提交，而是显式拉取目标分支
 * 最新提交并与 PR head 提交做祖先关系比对；只要落后目标分支（behind > 0）即拦截。
 */

const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");

const SAFE_BRANCH_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const HEX_SHA_RE = /^[0-9a-f]{40}$/i;

function defaultGitRunner(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function isValidBranchRef(ref) {
  const value = String(ref || "").trim();
  if (!value || value.length > 200) return false;
  if (value.includes("..") || value.includes("//") || value.endsWith("/") || value.endsWith(".")) {
    return false;
  }
  return SAFE_BRANCH_REF_RE.test(value);
}

function isValidSha(sha) {
  return HEX_SHA_RE.test(String(sha || "").trim());
}

function checkCommitFreshness({
  baseRef = "main",
  headSha,
  prNumber = null,
  git = defaultGitRunner,
  skipFetch = false,
}) {
  if (!isValidBranchRef(baseRef)) {
    throw new Error(`目标分支名不合法：${baseRef}`);
  }
  if (!isValidSha(headSha)) {
    throw new Error(`PR head 提交 SHA 不合法：${headSha}`);
  }

  let baseTarget = `origin/${baseRef}`;
  if (!skipFetch) {
    git(["fetch", "--no-tags", "origin", "--", `refs/heads/${baseRef}`]);
    baseTarget = git(["rev-parse", "FETCH_HEAD"]);
  } else {
    baseTarget = git(["rev-parse", baseTarget]);
  }

  let headAvailable = true;
  try {
    git(["cat-file", "-e", `${headSha}^{commit}`]);
  } catch {
    headAvailable = false;
  }

  if (!headAvailable) {
    if (!skipFetch && Number.isInteger(prNumber) && prNumber > 0) {
      git(["fetch", "--no-tags", "origin", "--", `refs/pull/${prNumber}/head`]);
    }
    git(["cat-file", "-e", `${headSha}^{commit}`]);
  }

  const behindRaw = git(["rev-list", "--count", `${headSha}..${baseTarget}`]);
  const behindCount = Number.parseInt(behindRaw, 10);
  if (!Number.isFinite(behindCount) || behindCount < 0) {
    throw new Error(`无法解析落后提交数：${behindRaw}`);
  }

  let missingCommits = [];
  if (behindCount > 0) {
    const logOutput = git(["log", "--oneline", "-n", "5", `${headSha}..${baseTarget}`]);
    missingCommits = logOutput
      ? logOutput.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : [];
  }

  return {
    ok: behindCount === 0,
    baseRef,
    baseSha: baseTarget,
    headSha,
    behindCount,
    missingCommits,
  };
}

function formatSyncFailureReport(result) {
  const shortBase = String(result.baseSha || "").slice(0, 7) || result.baseRef;
  const lines = [
    `PR 基线同步检查失败：当前分支落后目标分支 ${result.baseRef}（${shortBase}）共 ${result.behindCount} 个提交，疑似基于旧代码开发。`,
  ];

  if (result.missingCommits.length) {
    lines.push("缺少的远端提交（最多展示 5 条）：");
    for (const commit of result.missingCommits) {
      lines.push(`  - ${commit}`);
    }
  }

  lines.push("");
  if (result.baseRef === "main") {
    lines.push("请先同步远端最新 main 并重新验证后再推送：");
    lines.push("  npm run flow:sync");
    lines.push("  npm run verify");
    lines.push("  git push");
  } else {
    lines.push(`请先同步远端最新 ${result.baseRef} 并重新验证后再推送：`);
    lines.push(`  git fetch origin ${result.baseRef} && git merge origin/${result.baseRef}`);
    lines.push("  npm run verify");
    lines.push("  git push");
  }

  return lines.join("\n");
}

function runCli({
  argv = process.argv.slice(2),
  env = process.env,
  readFile = readFileSync,
  git = defaultGitRunner,
  logger = console,
} = {}) {
  if (argv.includes("--local")) {
    const baseRef = "main";
    const headSha = git(["rev-parse", "HEAD"]);
    const result = checkCommitFreshness({ baseRef, headSha, git });
    if (!result.ok) {
      logger.error(formatSyncFailureReport(result));
      return 1;
    }
    logger.log(
      `本地分支基线同步检查通过（已包含最新 ${result.baseRef} @ ${result.baseSha.slice(0, 7)}）`
    );
    return 0;
  }

  const eventPath = (env.GITHUB_EVENT_PATH || "").trim();
  if (!eventPath) {
    logger.error(
      "缺少 GITHUB_EVENT_PATH。请在 GitHub Actions pull_request 上下文中运行，或本地使用 --local 参数。"
    );
    return 1;
  }

  const event = JSON.parse(readFile(eventPath, "utf8"));
  const pr = event && event.pull_request;
  if (!pr) {
    logger.log("未检测到 Pull Request 上下文，跳过 PR 基线同步检查。");
    return 0;
  }

  const baseRef = String(pr.base?.ref || "main").trim();
  const headSha = String(pr.head?.sha || "").trim();
  const prNumber = Number(pr.number) || null;
  const result = checkCommitFreshness({ baseRef, headSha, prNumber, git });

  if (!result.ok) {
    logger.error(formatSyncFailureReport(result));
    return 1;
  }

  logger.log(
    `PR #${prNumber || "?"} 基线同步检查通过（已包含最新 ${result.baseRef} @ ${result.baseSha.slice(0, 7)}）`
  );
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = runCli();
  } catch (err) {
    console.error("[check-base-sync] 执行失败：", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

module.exports = {
  isValidBranchRef,
  isValidSha,
  checkCommitFreshness,
  formatSyncFailureReport,
  runCli,
};
