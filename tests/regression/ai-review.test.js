"use strict";

/**
 * 回归测试：自定义 AI PR 审查脚本（DeepSeek / Gemini 可插拔提供方 + Diff 过滤 + 评论原地更新）。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveOpenAiChatUrl,
  extractGeminiInteractionText,
  resolveConfiguredProviders,
  runProviders,
} = require("../../scripts/ai-review/providers");
const { prepareDiffContext } = require("../../scripts/ai-review/diff");
const { COMMENT_MARKER, renderReviewComment } = require("../../scripts/ai-review/prompt");
const { runReviewPipeline } = require("../../scripts/ai-review/index");

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
    async text() {
      return JSON.stringify(payload);
    },
  };
}

describe("模型提供方与 URL 归一化", () => {
  test("DeepSeek OpenAI 兼容地址自动补全 /chat/completions", () => {
    assert.equal(
      resolveOpenAiChatUrl("", "https://api.deepseek.com"),
      "https://api.deepseek.com/chat/completions"
    );
    assert.equal(
      resolveOpenAiChatUrl("https://api.deepseek.com/v1/", "https://api.deepseek.com"),
      "https://api.deepseek.com/v1/chat/completions"
    );
    assert.equal(
      resolveOpenAiChatUrl("https://proxy.example/v1/chat/completions", "https://api.deepseek.com"),
      "https://proxy.example/v1/chat/completions"
    );
  });

  test("仅配置 DEEPSEEK_API_KEY 时默认选用满血 deepseek-flash", () => {
    const list = resolveConfiguredProviders({ DEEPSEEK_API_KEY: "sk-test" });
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "deepseek");
    assert.equal(list[0].model, "deepseek-flash");
    assert.equal(list[0].reasoningEffort, "max");
  });

  test("同时配置两个密钥时遵循 AI_REVIEW_PRIMARY 顺序", () => {
    const list = resolveConfiguredProviders({
      DEEPSEEK_API_KEY: "sk-ds",
      GEMINI_API_KEY: "gm-key",
      AI_REVIEW_PRIMARY: "gemini",
    });
    assert.deepEqual(
      list.map((p) => [p.id, p.model]),
      [
        ["gemini", "gemini-3.8-flash"],
        ["deepseek", "deepseek-flash"],
      ]
    );
  });

  test("正确提取 Gemini Interactions API 最终 model_output 文本", () => {
    const text = extractGeminiInteractionText({
      steps: [
        { type: "thought", summary: [{ type: "text", text: "思考过程" }] },
        {
          type: "model_output",
          content: [
            { type: "text", text: "### 结论" },
            { type: "text", text: "- 可合并" },
          ],
        },
      ],
    });
    assert.equal(text, "### 结论\n- 可合并");
  });
});

describe("Diff 过滤、共享副本去重与预算截断", () => {
  test("跳过图片与同步副本，但保留单独修改副本的异常变更", () => {
    const ctx = prepareDiffContext([
      { filename: "miniprogram/images/icons/home-active.png", status: "modified", patch: "@@ -1 +1 @@" },
      { filename: "shared/reportCalc.js", status: "modified", additions: 5, deletions: 1, patch: "@@ -1 +1 @@\n+const x = 1;" },
      { filename: "miniprogram/shared/reportCalc.js", status: "modified", additions: 5, deletions: 1, patch: "@@ -1 +1 @@\n+const x = 1;" },
      { filename: "cloudfunctions/productionService/shared/reportCalc.js", status: "modified", additions: 5, deletions: 1, patch: "@@ -1 +1 @@\n+const x = 1;" },
      { filename: "miniprogram/shared/date.js", status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+// orphan edit" },
    ]);

    assert.deepEqual(ctx.reviewedFiles, ["shared/reportCalc.js", "miniprogram/shared/date.js"]);
    assert.equal(ctx.skippedFiles.length, 3);
  });

  test("超出总字数预算时优雅截断并记录被截断文件", () => {
    const bigPatch = `+${"a".repeat(800)}`;
    const ctx = prepareDiffContext(
      [
        { filename: "a.js", status: "modified", additions: 1, deletions: 0, patch: bigPatch },
        { filename: "b.js", status: "modified", additions: 1, deletions: 0, patch: bigPatch },
      ],
      { maxDiffChars: 500, maxFileChars: 1000 }
    );
    assert.equal(ctx.reviewedFiles.length, 1);
    assert.deepEqual(ctx.truncatedFiles, ["a.js", "b.js"]);
  });
});

describe("执行编排与 PR 评论原地更新", () => {
  test("fallback 模式下主模型失败自动切换备模型", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.includes("deepseek")) {
        return jsonResponse({ error: { message: "quota exceeded" } }, 429);
      }
      return jsonResponse({
        steps: [{ type: "model_output", content: [{ type: "text", text: "Gemini 兜底审查通过" }] }],
      });
    };

    const providers = resolveConfiguredProviders({
      DEEPSEEK_API_KEY: "sk-ds",
      GEMINI_API_KEY: "gm-key",
    });
    const out = await runProviders(providers, {
      mode: "fallback",
      systemPrompt: "sys",
      userPrompt: "diff",
      fetchImpl,
    });

    assert.equal(calls.length, 2);
    assert.equal(out.results[0].ok, false);
    assert.equal(out.results[1].ok, true);
    assert.equal(out.results[1].text, "Gemini 兜底审查通过");
  });

  test("端到端流程：调用 DeepSeek 并原地 PATCH 已有审查评论", async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const method = init.method || "GET";
      requests.push({ method, url, body: init.body ? JSON.parse(init.body) : null });

      if (url.endsWith("/pulls/7/files?per_page=100&page=1")) {
        return jsonResponse([
          { filename: "shared/date.js", status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1 @@\n+const ok = true;" },
        ]);
      }
      if (url === "https://api.deepseek.com/chat/completions") {
        return jsonResponse({
          choices: [{ message: { content: "### 结论\n- 可合并\n\n### 🔴 高危 / 必须修复\n- 无" } }],
        });
      }
      if (url.endsWith("/issues/7/comments?per_page=100&page=1")) {
        return jsonResponse([{ id: 99, body: `${COMMENT_MARKER}\n旧评论` }]);
      }
      if (method === "PATCH" && url.endsWith("/issues/comments/99")) {
        return jsonResponse({ id: 99 });
      }
      throw new Error(`未预期的请求：${method} ${url}`);
    };

    const res = await runReviewPipeline({
      event: {
        repository: { full_name: "kuonyuma/qw-kiln-record" },
        pull_request: {
          number: 7,
          title: "test pr",
          body: "",
          base: { ref: "main" },
          head: { ref: "feat/test", sha: "1234567890abcdef" },
        },
      },
      env: {
        GITHUB_TOKEN: "gh-token",
        DEEPSEEK_API_KEY: "sk-deepseek",
      },
      fetchImpl,
      logger: { log() {} },
    });

    assert.equal(res.skipped, false);
    const dsCall = requests.find((r) => r.url === "https://api.deepseek.com/chat/completions");
    assert.equal(dsCall.body.model, "deepseek-flash");
    assert.equal(dsCall.body.max_tokens, 65536);
    assert.equal(dsCall.body.reasoning_effort, "max");

    const patchCall = requests.find((r) => r.method === "PATCH");
    assert.ok(patchCall, "已存在带标记的评论时应使用 PATCH 原地更新");
    assert.ok(patchCall.body.body.includes(COMMENT_MARKER));
    assert.ok(patchCall.body.body.includes("deepseek-flash"));
  });

  test("思考模式耗尽 max_tokens 返回空 content 时给出明确诊断", async () => {
    const providers = resolveConfiguredProviders({
      DEEPSEEK_API_KEY: "sk-ds",
      DEEPSEEK_REASONING_EFFORT: "high",
    });
    const out = await runProviders(providers, {
      mode: "parallel",
      systemPrompt: "sys",
      userPrompt: "diff",
      fetchImpl: async () =>
        jsonResponse({
          choices: [
            {
              finish_reason: "length",
              message: { content: "", reasoning_content: "思考了很久..." },
            },
          ],
        }),
    });
    assert.equal(out.results[0].ok, false);
    assert.match(out.results[0].error, /finish_reason=length/);
    assert.match(out.results[0].error, /reasoning_chars=8/);
  });

  test("未配置任何密钥时优雅跳过而不报错", async () => {
    const res = await runReviewPipeline({
      event: {
        repository: { full_name: "kuonyuma/qw-kiln-record" },
        pull_request: { number: 8, head: { sha: "abc" } },
      },
      env: { GITHUB_TOKEN: "gh-token" },
      fetchImpl: async () => {
        throw new Error("不应发出任何网络请求");
      },
      logger: { log() {} },
    });
    assert.deepEqual(res, { skipped: true, reason: "no_api_key" });
  });

  test("双模型输出包含状态汇总表与各自章节", () => {
    const md = renderReviewComment({
      headSha: "abcdef123456",
      mode: "parallel",
      diffContext: { reviewedFiles: ["a.js"], totalFiles: 1, truncatedFiles: [] },
      results: [
        { id: "deepseek", label: "DeepSeek", model: "deepseek-flash", ok: true, text: "DS意见", durationMs: 1200 },
        { id: "gemini", label: "Gemini", model: "gemini-3.8-flash", ok: false, error: "HTTP 429", durationMs: 500 },
      ],
    });
    assert.ok(md.includes("| DeepSeek | `deepseek-flash` | ✅ 完成 | 1.2s |"));
    assert.ok(md.includes("| Gemini | `gemini-3.8-flash` | ⚠️ 失败 | 0.5s |"));
    assert.ok(md.includes("DS意见"));
  });
});
