#!/usr/bin/env node
"use strict";

/**
 * GitHub PR 自动 AI 审查入口脚本。
 *
 * 工作流：
 * 1. 从 GitHub Actions 事件读取 PR 上下文；未配置任何模型密钥时优雅跳过。
 * 2. 拉取 PR 变更文件并过滤/去重/截断 diff。
 * 3. 调用已配置的模型（支持 DeepSeek / Gemini，单模型或双模型并行/降级）。
 * 4. 通过隐藏标记原地更新或新建同一条 PR 评论，避免多次 push 刷屏。
 */

const { readFileSync } = require("node:fs");
const { resolveConfiguredProviders, runProviders } = require("./providers");
const { prepareDiffContext } = require("./diff");
const { COMMENT_MARKER, SYSTEM_PROMPT, buildUserPrompt, renderReviewComment } = require("./prompt");

const GITHUB_API_BASE = "https://api.github.com";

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
    throw new Error(`GitHub API ${method} ${pathname} 失败 (${response.status}): ${text.slice(0, 200)}`);
  }
  return response.json();
}

async function listPullRequestFiles({ owner, repo, prNumber, token, fetchImpl = fetch }) {
  const all = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await githubRequest(
      `/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      { token, fetchImpl }
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function upsertReviewComment({ owner, repo, prNumber, body, token, fetchImpl = fetch }) {
  let existingId = null;
  for (let page = 1; page <= 5; page++) {
    const comments = await githubRequest(
      `/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`,
      { token, fetchImpl }
    );
    if (!Array.isArray(comments) || comments.length === 0) break;
    const match = comments.find(
      (comment) => typeof comment?.body === "string" && comment.body.includes(COMMENT_MARKER)
    );
    if (match) {
      existingId = match.id;
      break;
    }
    if (comments.length < 100) break;
  }

  if (existingId) {
    return githubRequest(`/repos/${owner}/${repo}/issues/comments/${existingId}`, {
      token,
      method: "PATCH",
      body: { body },
      fetchImpl,
    });
  }

  return githubRequest(`/repos/${owner}/${repo}/issues/${prNumber}/comments`, {
    token,
    method: "POST",
    body: { body },
    fetchImpl,
  });
}

async function runReviewPipeline({ event, env = process.env, fetchImpl = fetch, logger = console }) {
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

  const [owner, repo] = repoFullName.split("/");
  const prNumber = pr.number;
  const files = await listPullRequestFiles({ owner, repo, prNumber, token, fetchImpl });

  const diffContext = prepareDiffContext(files, {
    maxDiffChars: Number(env.AI_REVIEW_MAX_DIFF_CHARS) || undefined,
    maxFileChars: Number(env.AI_REVIEW_MAX_FILE_CHARS) || undefined,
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
    });

    const outcome = await runProviders(providers, {
      mode,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt,
      timeoutMs: Number(env.AI_REVIEW_TIMEOUT_MS) || undefined,
      maxTokens: Number(env.AI_REVIEW_MAX_OUTPUT_TOKENS) || undefined,
      fetchImpl,
    });
    mode = outcome.mode;
    results = outcome.results;
  }

  const commentBody = renderReviewComment({
    headSha: pr.head?.sha || "",
    mode,
    diffContext,
    results,
  });

  await upsertReviewComment({ owner, repo, prNumber, body: commentBody, token, fetchImpl });

  const summary = results.map((r) => `${r.label}(${r.model}): ${r.ok ? "ok" : "fail"}`).join(", ");
  logger.log(`PR #${prNumber} 审查评论已更新${summary ? ` [${summary}]` : ""}`);
  return { skipped: false, mode, diffContext, results, commentBody };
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
  listPullRequestFiles,
  upsertReviewComment,
  runReviewPipeline,
};
