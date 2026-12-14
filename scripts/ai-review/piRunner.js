"use strict";

/**
 * Pi Coding Agent（@earendil-works/pi-coding-agent）只读 PR 审查执行器。
 *
 * 设计原则：
 * - 以非交互 `--print` 模式运行 Pi，只开放 `read,grep,find,ls` 四个只读工具，
 *   彻底禁用 bash / edit / write / 扩展 / MCP / 项目本地配置，确保审查过程不改文件、不执行 PR 代码。
 * - 通过 stdin 传入 PR 变更摘要与 diff，避免大 PR 触碰命令行参数长度上限（ARG_MAX）。
 * - 子进程环境变量仅透传必要的运行时变量与当前单个模型 API Key，绝不传入 GITHUB_TOKEN。
 */

const { spawn } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_PI_TIMEOUT_MS = 20 * 60 * 1000;
const KILL_GRACE_MS = 5_000;

const PI_PROVIDER_MAP = {
  deepseek: "deepseek",
  gemini: "google",
};

const SAFE_RUNTIME_ENV_KEYS = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "TERM",
  "NODE_ENV",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SystemRoot",
  "ComSpec",
];

function maskSecrets(text, secrets = []) {
  let output = String(text || "");
  for (const secret of secrets) {
    const value = String(secret || "").trim();
    if (value.length >= 6) {
      output = output.split(value).join("***");
    }
  }
  return output;
}

function resolvePiProvider(providerId) {
  const mapped = PI_PROVIDER_MAP[String(providerId || "").trim().toLowerCase()];
  if (!mapped) {
    throw new Error(`Pi 引擎暂不支持模型提供方：${providerId}`);
  }
  return mapped;
}

function buildPiArgs({ providerId, model, thinkingLevel, agentDir, systemPrompt }) {
  const piProvider = resolvePiProvider(providerId);
  const args = [
    "--print",
    "--no-session",
    "--offline",
    "--agent-dir",
    agentDir,
    "--tools",
    "read,grep,find,ls",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--provider",
    piProvider,
    "--model",
    model,
  ];

  const level = String(thinkingLevel || "").trim().toLowerCase();
  if (level) {
    args.push("--thinking", level);
  }

  if (systemPrompt) {
    args.push("--append-system-prompt", systemPrompt);
  }

  return args;
}

function buildSanitizedPiEnv(provider, baseEnv = process.env) {
  const env = {};
  for (const key of SAFE_RUNTIME_ENV_KEYS) {
    if (baseEnv[key] !== undefined) {
      env[key] = baseEnv[key];
    }
  }
  env.PI_OFFLINE = "1";
  if (provider?.envKey && provider?.apiKey) {
    env[provider.envKey] = provider.apiKey;
  }
  return env;
}

function writeCustomBaseUrlModelsJson(agentDir, provider) {
  const baseUrl = String(provider?.baseUrl || "").trim();
  if (!baseUrl) return;
  const piProvider = resolvePiProvider(provider.id);
  const payload = {
    providers: {
      [piProvider]: {
        baseUrl,
      },
    },
  };
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify(payload, null, 2), "utf8");
}

function summarizeErrorTail(stderr, stdout) {
  const raw = String(stderr || stdout || "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  return raw.length > 400 ? `...${raw.slice(-400)}` : raw;
}

async function runPiReview({
  provider,
  systemPrompt,
  userPrompt,
  workspaceDir,
  timeoutMs = DEFAULT_PI_TIMEOUT_MS,
  piBin = "pi",
  baseEnv = process.env,
  spawnImpl = spawn,
}) {
  if (!workspaceDir) {
    throw new Error("缺少 AI_REVIEW_WORKSPACE，无法定位待审查的 PR 代码目录");
  }

  const agentDir = mkdtempSync(path.join(os.tmpdir(), "kiln-pi-agent-"));
  const secrets = [provider?.apiKey];

  try {
    writeCustomBaseUrlModelsJson(agentDir, provider);

    const thinkingLevel = provider.thinkingLevel || provider.reasoningEffort || "";
    const args = buildPiArgs({
      providerId: provider.id,
      model: provider.model,
      thinkingLevel,
      agentDir,
      systemPrompt,
    });
    const env = buildSanitizedPiEnv(provider, baseEnv);

    return await new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      let forceKillTimer = null;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        if (err) reject(err);
        else resolve(value);
      };

      const child = spawnImpl(piBin, args, {
        cwd: workspaceDir,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // 忽略已退出进程的信号异常
        }
        forceKillTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // 忽略
          }
        }, KILL_GRACE_MS);
        forceKillTimer.unref?.();
      }, timeoutMs);
      timeoutTimer.unref?.();

      child.stdout?.setEncoding?.("utf8");
      child.stderr?.setEncoding?.("utf8");
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });

      child.on("error", (err) => {
        const msg = maskSecrets(err instanceof Error ? err.message : String(err), secrets);
        finish(new Error(`启动 Pi CLI 失败 (${piBin}): ${msg}`));
      });

      child.on("close", (code, signal) => {
        const safeOut = maskSecrets(stdout, secrets).trim();
        const safeErr = maskSecrets(stderr, secrets).trim();

        if (timedOut) {
          finish(new Error(`Pi Agent 审查超时 (${Math.round(timeoutMs / 1000)}s)`));
          return;
        }
        if (code !== 0) {
          const detail = summarizeErrorTail(safeErr, safeOut);
          const exitLabel = signal ? `signal=${signal}` : `exit=${code}`;
          finish(new Error(`Pi Agent 执行失败 (${exitLabel})${detail ? `: ${detail}` : ""}`));
          return;
        }
        if (!safeOut) {
          const detail = summarizeErrorTail(safeErr, "");
          finish(new Error(`Pi Agent 返回空内容${detail ? `: ${detail}` : ""}`));
          return;
        }

        finish(null, { text: safeOut, usage: null });
      });

      if (child.stdin) {
        child.stdin.on("error", () => {
          // 子进程提前退出时忽略 EPIPE，交由 close/error 事件汇报真实原因
        });
        child.stdin.end(String(userPrompt || ""), "utf8");
      }
    });
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
}

module.exports = {
  DEFAULT_PI_TIMEOUT_MS,
  PI_PROVIDER_MAP,
  SAFE_RUNTIME_ENV_KEYS,
  maskSecrets,
  resolvePiProvider,
  buildPiArgs,
  buildSanitizedPiEnv,
  writeCustomBaseUrlModelsJson,
  runPiReview,
};
