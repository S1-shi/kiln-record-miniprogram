"use strict";

/**
 * 可插拔 AI 审查模型提供方注册表。
 *
 * 设计原则：
 * - 零第三方依赖，仅使用 Node 20 内置 fetch 与 AbortSignal.timeout。
 * - 默认开启已配置密钥的模型：当前仅配置 DEEPSEEK_API_KEY 时自动只跑 DeepSeek，
 *   后续补上 GEMINI_API_KEY 即可无缝启用双模型互审或主备降级，无需改代码。
 * - 严格避免在异常信息中回显任何密钥。
 */

const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 65_536;
const DEFAULT_DEEPSEEK_REASONING_EFFORT = "high";
const DEFAULT_GEMINI_THINKING_LEVEL = "high";

const DEEPSEEK_EFFORT_FALLBACK = {
  max: "high",
  xhigh: "high",
  high: "low",
  medium: "low",
  low: "none",
  minimal: "none",
};

function resolveOpenAiChatUrl(baseUrl, fallbackUrl) {
  const raw = (baseUrl || fallbackUrl).trim().replace(/\/+$/, "");
  if (raw.endsWith("/chat/completions")) return raw;
  return `${raw}/chat/completions`;
}

async function readSafeError(response) {
  try {
    const text = await response.text();
    const compact = text.replace(/\s+/g, " ").trim();
    return compact.length > 260 ? `${compact.slice(0, 260)}...` : compact;
  } catch {
    return "";
  }
}

function extractGeminiInteractionText(payload) {
  if (!payload || !Array.isArray(payload.steps)) return "";
  const modelSteps = payload.steps.filter((step) => step && step.type === "model_output");
  const lastStep = modelSteps[modelSteps.length - 1];
  if (!lastStep || !Array.isArray(lastStep.content)) return "";
  return lastStep.content
    .filter((item) => item && item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n")
    .trim();
}

const PROVIDERS = {
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    defaultModel: "deepseek-flash",
    envKey: "DEEPSEEK_API_KEY",
    envModel: "DEEPSEEK_MODEL",
    envBaseUrl: "DEEPSEEK_BASE_URL",
    async review({ apiKey, model, baseUrl, reasoningEffort, systemPrompt, userPrompt, timeoutMs, maxTokens, fetchImpl }) {
      const endpoint = resolveOpenAiChatUrl(baseUrl, "https://api.deepseek.com");
      const initialEffort = (reasoningEffort || DEFAULT_DEEPSEEK_REASONING_EFFORT).trim().toLowerCase();
      const deadline = Date.now() + timeoutMs;
      const minRetryBudgetMs = Math.min(15_000, Math.max(100, Math.floor(timeoutMs / 4)));

      let effort = initialEffort;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const remainingMs = Math.max(1, deadline - Date.now());
        const requestBody = {
          model,
          max_tokens: maxTokens,
          reasoning_effort: effort,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        };
        if (effort === "none") {
          requestBody.temperature = 0.2;
        }

        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(remainingMs),
        });

        if (!response.ok) {
          const detail = await readSafeError(response);
          throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }

        const data = await response.json();
        const choice = data?.choices?.[0];
        const text = choice?.message?.content;
        if (typeof text === "string" && text.trim()) {
          return {
            text: text.trim(),
            usage: data?.usage || null,
          };
        }

        const finishReason = choice?.finish_reason || "unknown";
        const reasoningLen = typeof choice?.message?.reasoning_content === "string"
          ? choice.message.reasoning_content.length
          : 0;
        const downgradedEffort = DEEPSEEK_EFFORT_FALLBACK[effort];

        if (
          attempt === 1 &&
          finishReason === "length" &&
          downgradedEffort &&
          deadline - Date.now() >= minRetryBudgetMs
        ) {
          effort = downgradedEffort;
          continue;
        }

        throw new Error(
          `模型返回空内容 (effort=${effort}, finish_reason=${finishReason}, reasoning_chars=${reasoningLen})`
        );
      }
    },
  },

  gemini: {
    id: "gemini",
    label: "Gemini",
    defaultModel: "gemini-3.8-flash",
    envKey: "GEMINI_API_KEY",
    envModel: "GEMINI_MODEL",
    envBaseUrl: "GEMINI_BASE_URL",
    async review({ apiKey, model, baseUrl, thinkingLevel, systemPrompt, userPrompt, timeoutMs, maxTokens, fetchImpl }) {
      const endpoint = (baseUrl || "https://generativelanguage.googleapis.com/v1/interactions").trim();
      const generationConfig = {
        max_output_tokens: maxTokens,
      };
      const level = (thinkingLevel || DEFAULT_GEMINI_THINKING_LEVEL).trim().toLowerCase();
      if (level) {
        generationConfig.thinking_level = level;
      }

      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          model,
          system_instruction: systemPrompt,
          input: userPrompt,
          store: false,
          generation_config: generationConfig,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const detail = await readSafeError(response);
        throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }

      const data = await response.json();
      const text = extractGeminiInteractionText(data);
      if (!text) {
        throw new Error(`模型返回空内容 (status=${data?.status || "unknown"})`);
      }
      return {
        text,
        usage: data?.usage || null,
      };
    },
  },
};

function resolveConfiguredProviders(env = process.env) {
  const order = ["deepseek", "gemini"];
  const primary = (env.AI_REVIEW_PRIMARY || "deepseek").trim().toLowerCase();
  if (order.includes(primary) && order[0] !== primary) {
    order.sort((a, b) => (a === primary ? -1 : b === primary ? 1 : 0));
  }

  return order
    .map((id) => {
      const def = PROVIDERS[id];
      const apiKey = (env[def.envKey] || "").trim();
      if (!apiKey) return null;
      return {
        ...def,
        apiKey,
        model: (env[def.envModel] || def.defaultModel).trim(),
        baseUrl: (env[def.envBaseUrl] || "").trim(),
        reasoningEffort: id === "deepseek" ? (env.DEEPSEEK_REASONING_EFFORT || DEFAULT_DEEPSEEK_REASONING_EFFORT).trim() : "",
        thinkingLevel: id === "gemini" ? (env.GEMINI_THINKING_LEVEL || DEFAULT_GEMINI_THINKING_LEVEL).trim() : "",
      };
    })
    .filter(Boolean);
}

async function executeProvider(provider, options) {
  const startedAt = Date.now();
  try {
    const result = await provider.review({
      apiKey: provider.apiKey,
      model: provider.model,
      baseUrl: provider.baseUrl,
      reasoningEffort: provider.reasoningEffort,
      thinkingLevel: provider.thinkingLevel,
      systemPrompt: options.systemPrompt,
      userPrompt: options.userPrompt,
      timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxTokens: options.maxTokens || DEFAULT_MAX_OUTPUT_TOKENS,
      fetchImpl: options.fetchImpl || fetch,
    });
    return {
      id: provider.id,
      label: provider.label,
      model: provider.model,
      ok: true,
      text: result.text,
      usage: result.usage,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      id: provider.id,
      label: provider.label,
      model: provider.model,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
    };
  }
}

async function runProviders(providers, options) {
  const mode = (options.mode || "parallel").trim().toLowerCase();
  if (mode === "fallback") {
    const results = [];
    for (const provider of providers) {
      const outcome = await executeProvider(provider, options);
      results.push(outcome);
      if (outcome.ok) break;
    }
    return { mode: "fallback", results };
  }

  const results = await Promise.all(providers.map((provider) => executeProvider(provider, options)));
  return { mode: "parallel", results };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_DEEPSEEK_REASONING_EFFORT,
  DEFAULT_GEMINI_THINKING_LEVEL,
  PROVIDERS,
  resolveOpenAiChatUrl,
  extractGeminiInteractionText,
  resolveConfiguredProviders,
  runProviders,
};
