#!/usr/bin/env node
"use strict";

/**
 * GitHub PR 自动 AI 审查入口脚本。
 *
 * 工作流：
 * 1. 从 GitHub Actions 事件读取 PR 上下文；未配置任何模型密钥时优雅跳过。
 * 2. 翻页拉取 PR 变更文件（支持 Link 翻页与上限显式标记）并过滤/去重/截断 diff。
 * 3. 默认使用 Pi Coding Agent（只读工具 `read,grep,find,ls`）在 PR 快照目录内深度审查，
 *    也支持通过 `AI_REVIEW_ENGINE=api` 切换为直连 HTTP API 模式。
 * 4. 仅原地更新 github-actions[bot] 自己发布的带标记评论，并对输出做密钥脱敏；
 *    若 PATCH 返回 403/404 则自动降级为新建评论，保证审查结果不丢失。
 */

const { readFileSync } = require("node:fs");
const { resolveConfiguredProviders, runProviders } = require("./providers");
const { DEFAULT_PI_TIMEOUT_MS, maskSecrets } = require("./piRunner");
const { prepareDiffContext } = require("./diff");
const {
  COMMENT_MARKER,
  SYSTEM_PROMPT,
  AGENT_SYSTEM_PROMPT,
  buildUserPrompt,
  renderReviewComment,
} = require("./prompt");

const GITHUB_API_BASE = "https://api.github.com";
const BOT_COMMENT_AUTHOR = "github-actions[bot]";
const DEFAULT_MAX_FILE_PAGES = 10;

async function githubRequest(pathname, { token, method = "GET", body, fetchImpl = fetch }) {
  const response = await fetchImpl(`${GITHUB_API_BASE}${pathname}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const error = new Error(
      `GitHub API ${method} ${pathname} 失败 (${response.status}): ${text.slice(0, 200)}`
    );
    error.status = response.status;
    throw error;
  }

  const data = await response.json();
  const linkHeader = typeof response.headers?.get === "function" ? response.headers.get("link") || "" : "";
  return { data, linkHeader };
}

function hasNextPageLink(linkHeader) {
  return typeof linkHeader === "string" && /rel="next"/i.test(linkHeader);
}

async function listPullRequestFiles({
  owner,
  repo,
  prNumber,
  token,
  maxPages = DEFAULT_MAX_FILE_PAGES,
  fetchImpl = fetch,
}) {
  const files = [];
  let capped = false;

  for (let page = 1; page <= maxPages; page++) {
    const { data: batch, linkHeader } = await githubRequest(
      `/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      { token, fetchImpl }
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    files.push(...batch);

    const hasMore = hasNextPageLink(linkHeader) || batch.length === 100;
    if (!hasMore) break;
    if (page === maxPages) {
      capped = true;
    }
  }

  return { files, capped };
}

function isOwnReviewComment(comment, expectedAuthor = BOT_COMMENT_AUTHOR) {
  if (!comment || typeof comment.body !== "string") return false;
  if (!comment.body.includes(COMMENT_MARKER)) return false;
  return comment.user?.login === expectedAuthor;
}

async function upsertReviewComment({
  owner,
  repo,
  prNumber,
  body,
  token,
  expectedAuthor = BOT_COMMENT_AUTHOR,
  fetchImpl = fetch,
}) {
  let existingId = null;

  for (let page = 1; page <= 10; page++) {
    const { data: comments, linkHeader } = await githubRequest(
      `/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`,
      { token, fetchImpl }
    );
    if (!Array.isArray(comments) || comments.length === 0) break;
    const match = comments.find((comment) => isOwnReviewComment(comment, expectedAuthor));
    if (match) {
      existingId = match.id;
      break;
    }
    if (!hasNextPageLink(linkHeader) && comments.length < 100) break;
  }

  if (existingId) {
    try {
      const { data } = await githubRequest(`/repos/${owner}/${repo}/issues/comments/${existingId}`, {
        token,
        method: "PATCH",
        body: { body },
        fetchImpl,
      });
      return data;
    } catch (err) {
      if (err && (err.status === 403 || err.status === 404)) {
        // 旧评论被删或权限变更时降级为新建，保证审查结果不丢失
      } else {
        throw err;
      }
    }
  }

  const { data } = await githubRequest(`/repos/${owner}/${repo}/issues/${prNumber}/comments`, {
    token,
    method: "POST",
    body: { body },
    fetchImpl,
  });
  return data;
}

async function runReviewPipeline({
  event,
  env = process.env,
  fetchImpl = fetch,
  piRunnerImpl,
  spawnImpl,
  logger = console,
}) {
  const pr = event?.pull_request;
  const repoFullName = event?.repository?.full_name || env.GITHUB_REPOSITORY || "";
  if (!pr || !repoFullName.includes("/")) {
    logger.log("未检测到 Pull Request 上下文，跳过 AI 审查。");
    return { skipped: true, reason: "no_pr" };
  }

  const providers = resolveConfiguredProviders(env);
  if (!providers.length) {
    logger.log("未配置 DEEPSEEK_API_KEY 或 GEMINI_API_KEY（例如来自 Fork PR），跳过 AI 审查。");
    return { skipped: true, reason: "no_api_key" };
  }

  const token = (env.GITHUB_TOKEN || "").trim();
  if (!token) {
    throw new Error("缺少 GITHUB_TOKEN 环境变量");
  }

  const engine = (env.AI_REVIEW_ENGINE || "pi").trim().toLowerCase() === "api" ? "api" : "pi";
  const workspaceDir = (env.AI_REVIEW_WORKSPACE || process.cwd()).trim();
  const [owner, repo] = repoFullName.split("/");
  const prNumber = pr.number;
  const { files, capped } = await listPullRequestFiles({ owner, repo, prNumber, token, fetchImpl });

  const diffContext = prepareDiffContext(files, {
    maxDiffChars: Number(env.AI_REVIEW_MAX_DIFF_CHARS) || undefined,
    maxFileChars: Number(env.AI_REVIEW_MAX_FILE_CHARS) || undefined,
    filesCapped: capped,
  });

  let mode = (env.AI_REVIEW_MODE || "parallel").trim().toLowerCase();
  let results = [];

  if (diffContext.reviewedFiles.length > 0) {
    const userPrompt = buildUserPrompt({
      prNumber,
      title: pr.title,
      body: pr.body,
      baseRef: pr.base?.ref || "main",
      headRef: pr.head?.ref || "",
      diffContext,
      engine,
    });

    const defaultPiTimeoutMs =
      mode === "fallback" && providers.length > 1
        ? Math.floor(DEFAULT_PI_TIMEOUT_MS / providers.length)
        : DEFAULT_PI_TIMEOUT_MS;

    const outcome = await runProviders(providers, {
      mode,
      engine,
      workspaceDir,
      piBin: (env.AI_REVIEW_PI_BIN || "pi").trim(),
      baseEnv: env,
      piRunnerImpl,
      spawnImpl,
      systemPrompt: engine === "pi" ? AGENT_SYSTEM_PROMPT : SYSTEM_PROMPT,
      userPrompt,
      timeoutMs: Number(env.AI_REVIEW_TIMEOUT_MS) || (engine === "pi" ? defaultPiTimeoutMs : undefined),
      maxTokens: Number(env.AI_REVIEW_MAX_OUTPUT_TOKENS) || undefined,
      fetchImpl,
    });
    mode = outcome.mode;
    results = outcome.results;
  }

  const rawCommentBody = renderReviewComment({
    headSha: pr.head?.sha || "",
    mode,
    engine,
    diffContext,
    results,
  });

  const commentBody = maskSecrets(rawCommentBody, [
    env.DEEPSEEK_API_KEY,
    env.GEMINI_API_KEY,
    token,
  ]);

  await upsertReviewComment({ owner, repo, prNumber, body: commentBody, token, fetchImpl });

  const summary = results.map((r) => `${r.label}(${r.model}): ${r.ok ? "ok" : "fail"}`).join(", ");
  logger.log(`PR #${prNumber} 审查评论已更新 [${engine}]${summary ? ` [${summary}]` : ""}`);
  return { skipped: false, engine, mode, diffContext, results, commentBody };
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new Error("缺少 GITHUB_EVENT_PATH，需在 GitHub Actions Pull Request 上下文中运行");
  }
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  await runReviewPipeline({ event, env: process.env });
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[ai-review] 执行失败：", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  BOT_COMMENT_AUTHOR,
  DEFAULT_MAX_FILE_PAGES,
  isOwnReviewComment,
  listPullRequestFiles,
  upsertReviewComment,
  runReviewPipeline,
};
