"use strict";

/**
 * 回归测试：防呆开发链路（scripts/dev-flow.js）与 PR 基线新鲜度门禁（scripts/check-base-sync.js）
 * 覆盖：分支名校验、落后 main 拦截、脏工作区拦截、本地 main 防误删保护、
 * --no-track 建分支、自动影响范围预勾选草稿与 CLI 参数解析。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  isValidBranchRef,
  isValidSha,
  checkCommitFreshness,
  formatSyncFailureReport,
  runCli: runBaseSyncCli,
} = require("../../scripts/check-base-sync");

const {
  validateBranchName,
  detectImpactKeys,
  buildPrDraft,
  parseCliArgs,
  runStart,
  runSync,
  runPr,
} = require("../../scripts/dev-flow");

const { validatePrBody } = require("../../scripts/check-pr-body");

const SHA_BASE = "1111111111111111111111111111111111111111";
const SHA_HEAD = "2222222222222222222222222222222222222222";

describe("PR 基线同步门禁（scripts/check-base-sync.js）", () => {
  test("拒绝非法分支名与非法 SHA，防止参数注入", () => {
    assert.equal(isValidBranchRef("main"), true);
    assert.equal(isValidBranchRef("release/v1.2"), true);
    assert.equal(isValidBranchRef("-bad"), false);
    assert.equal(isValidBranchRef("main..evil"), false);
    assert.equal(isValidSha(SHA_BASE), true);
    assert.equal(isValidSha("not-a-sha"), false);
  });

  test("PR head 包含最新 main（behind = 0）时通过", () => {
    const calls = [];
    const git = (args) => {
      calls.push(args.join(" "));
      if (args[0] === "fetch") return "";
      if (args[0] === "rev-parse") return SHA_BASE;
      if (args[0] === "cat-file") return "";
      if (args[0] === "rev-list") return "0";
      throw new Error(`意外 git 调用: ${args.join(" ")}`);
    };

    const res = checkCommitFreshness({ baseRef: "main", headSha: SHA_HEAD, prNumber: 5, git });
    assert.equal(res.ok, true);
    assert.equal(res.behindCount, 0);
    assert.ok(calls.some((c) => c.includes("fetch --no-tags origin -- refs/heads/main")));
  });

  test("PR head 落后远端 main 时拦截并输出缺失提交与修复命令", () => {
    const git = (args) => {
      if (args[0] === "fetch") return "";
      if (args[0] === "rev-parse") return SHA_BASE;
      if (args[0] === "cat-file") return "";
      if (args[0] === "rev-list") return "2";
      if (args[0] === "log") return "aaaa111 feat: A\nbbbb222 fix: B";
      throw new Error(`意外 git 调用: ${args.join(" ")}`);
    };

    const res = checkCommitFreshness({ baseRef: "main", headSha: SHA_HEAD, prNumber: 6, git });
    assert.equal(res.ok, false);
    assert.equal(res.behindCount, 2);
    assert.deepEqual(res.missingCommits, ["aaaa111 feat: A", "bbbb222 fix: B"]);

    const report = formatSyncFailureReport(res);
    assert.match(report, /落后目标分支 main/);
    assert.match(report, /npm run flow:sync/);
  });

  test("本地缺少 PR head 提交对象时会按 PR ref 补拉后再比对", () => {
    let catFileCount = 0;
    const fetched = [];
    const git = (args) => {
      if (args[0] === "fetch") {
        fetched.push(args[args.length - 1]);
        return "";
      }
      if (args[0] === "rev-parse") return SHA_BASE;
      if (args[0] === "cat-file") {
        catFileCount++;
        if (catFileCount === 1) throw new Error("missing object");
        return "";
      }
      if (args[0] === "rev-list") return "0";
      return "";
    };

    const res = checkCommitFreshness({ baseRef: "main", headSha: SHA_HEAD, prNumber: 12, git });
    assert.equal(res.ok, true);
    assert.deepEqual(fetched, ["refs/heads/main", "refs/pull/12/head"]);
  });

  test("Actions CLI 在非 PR 事件跳过，在落后 PR 时返回退出码 1", () => {
    const errors = [];
    const logger = { log: () => {}, error: (m) => errors.push(m) };

    const skipCode = runBaseSyncCli({
      argv: [],
      env: { GITHUB_EVENT_PATH: "/push.json" },
      readFile: () => JSON.stringify({ ref: "refs/heads/main" }),
      git: () => {
        throw new Error("不应执行 git");
      },
      logger,
    });
    assert.equal(skipCode, 0);

    const failCode = runBaseSyncCli({
      argv: [],
      env: { GITHUB_EVENT_PATH: "/pr.json" },
      readFile: () =>
        JSON.stringify({
          pull_request: { number: 9, base: { ref: "main" }, head: { sha: SHA_HEAD } },
        }),
      git: (args) => {
        if (args[0] === "rev-parse") return SHA_BASE;
        if (args[0] === "rev-list") return "1";
        if (args[0] === "log") return "cccc333 fix: stale";
        return "";
      },
      logger,
    });
    assert.equal(failCode, 1);
    assert.ok(errors.some((e) => e.includes("cccc333")));
  });
});

describe("防呆开发链路（scripts/dev-flow.js）", () => {
  test("分支名校验拦截受保护分支、非法字符与无前缀命名", () => {
    assert.equal(validateBranchName("feat/export-filter").ok, true);
    assert.equal(validateBranchName("fix/night-shift-01").ok, true);
    assert.equal(validateBranchName("main").ok, false);
    assert.equal(validateBranchName("master").ok, false);
    assert.equal(validateBranchName("random-branch").ok, false);
    assert.equal(validateBranchName("feat/has space").ok, false);
    assert.equal(validateBranchName("-feat/evil").ok, false);
  });

  test("参数解析支持 --flag value 与 --flag=value 并拒绝未知参数", () => {
    const parsed = parseCliArgs(["pr", "--title=feat: demo", "--body-file", "pr.md", "--draft"]);
    assert.equal(parsed.command, "pr");
    assert.equal(parsed.flags.title, "feat: demo");
    assert.equal(parsed.flags.bodyFile, "pr.md");
    assert.equal(parsed.flags.draft, true);

    assert.throws(() => parseCliArgs(["pr", "--titel", "typo"]), /未知参数/);
  });

  test("根据变更文件自动预勾选 PR 草稿的影响范围", () => {
    const keys = detectImpactKeys([
      "shared/date.js",
      "miniprogram/pages/report/index.js",
      "README.md",
    ]);
    assert.equal(keys.has("shared"), true);
    assert.equal(keys.has("miniprogram"), true);
    assert.equal(keys.has("docs"), true);
    assert.equal(keys.has("cloudfunctions"), false);

    const draft = buildPrDraft(["scripts/dev-flow.js"]);
    assert.match(draft, /- \[x\] `\.github\/`、`scripts\/` 或 `tests\/`/);
    // 刚生成的草稿尚未填写文字，仍会被 PR 描述校验拦下
    assert.equal(validatePrBody(draft).ok, false);
  });

  test("flow:start 先同步远端 main，使用 --no-track 建分支，并保护本地 main 未推送提交", () => {
    const commands = [];
    const logger = { log: () => {}, error: () => {} };
    const exec = {
      capture(cmd, args) {
        commands.push([cmd, ...args].join(" "));
        const key = args.join(" ");
        if (key === "status --porcelain") return "";
        if (key === "symbolic-ref --quiet --short HEAD") return "main";
        if (key === "fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main") return "";
        if (key === "show-ref --verify --quiet refs/heads/main") return "";
        if (key === "rev-list --left-right --count main...origin/main") return "0\t3";
        if (key === "merge --ff-only origin/main") return "";
        if (key === "show-ref --verify --quiet refs/heads/feat/new-task") throw new Error("missing");
        if (key === "ls-remote --heads origin refs/heads/feat/new-task") return "";
        if (key === "checkout --no-track -b feat/new-task origin/main") return "";
        if (key === "log -1 --pretty=%h %s HEAD") return "fc5d1d5 Merge pull request #4";
        throw new Error(`意外命令: ${cmd} ${key}`);
      },
      inherit() {},
    };

    assert.equal(runStart({ branch: "feat/new-task", exec, logger }), 0);
    assert.ok(commands.includes("git merge --ff-only origin/main"));
    assert.ok(commands.includes("git checkout --no-track -b feat/new-task origin/main"));

    // 本地 main 领先远端时必须拒绝覆盖并给出救援提示
    const aheadExec = {
      capture(_cmd, args) {
        const key = args.join(" ");
        if (key === "status --porcelain") return "";
        if (key === "symbolic-ref --quiet --short HEAD") return "main";
        if (key === "fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main") return "";
        if (key === "show-ref --verify --quiet refs/heads/main") return "";
        if (key === "rev-list --left-right --count main...origin/main") return "2\t0";
        return "";
      },
      inherit() {},
    };
    assert.throws(
      () => runStart({ branch: "feat/new-task", exec: aheadExec, logger }),
      /rescue\/local-main/
    );
  });

  test("flow:sync 在落后 origin/main 时合并最新代码，已是最新时直接通过", () => {
    const inherited = [];
    const logger = { log: () => {}, error: () => {} };
    const exec = {
      capture(_cmd, args) {
        const key = args.join(" ");
        if (key === "symbolic-ref --quiet --short HEAD") return "feat/demo";
        if (key === "status --porcelain") return "";
        if (key === "fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main") return "";
        if (key === "show-ref --verify --quiet refs/heads/main") return "";
        if (key === "rev-list --left-right --count main...origin/main") return "0\t1";
        if (key === "branch -f main origin/main") return "";
        if (key === "rev-list --left-right --count HEAD...origin/main") return "1\t2";
        return "";
      },
      inherit(cmd, args) {
        inherited.push([cmd, ...args].join(" "));
      },
    };

    assert.equal(runSync({ rebase: false, exec, logger }), 0);
    assert.deepEqual(inherited, ["git merge --no-edit origin/main"]);
  });

  test("flow:pr 拦截脏工作区、拦截落后 origin/main，并在全通过后自动推送与创建 PR", () => {
    const logger = { log: () => {}, error: () => {} };

    // 0. 工作区存在未提交改动时必须直接拦截
    const dirtyExec = {
      capture(_cmd, args) {
        const key = args.join(" ");
        if (key === "symbolic-ref --quiet --short HEAD") return "feat/dirty";
        if (key === "status --porcelain") return " M README.md";
        throw new Error(`不应执行后续命令: ${key}`);
      },
      inherit() {},
    };
    assert.throws(() => runPr({ title: "feat: dirty", exec: dirtyExec, logger }), /工作区存在未提交改动/);

    // 1. 落后 origin/main 必须直接拦截
    const staleExec = {
      capture(_cmd, args) {
        const key = args.join(" ");
        if (key === "symbolic-ref --quiet --short HEAD") return "feat/stale";
        if (key === "status --porcelain") return "";
        if (key === "fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main") return "";
        if (key === "rev-list --left-right --count HEAD...origin/main") return "1\t3";
        return "";
      },
      inherit() {},
    };
    assert.throws(() => runPr({ title: "feat: stale", exec: staleExec, logger }), /落后 origin\/main 共 3 个提交/);

    // 2. 规范正文 + 最新基线：依次执行 verify -> push -> gh pr create
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "kiln-flow-"));
    try {
      const bodyFile = path.join(tmpDir, "pr.md");
      writeFileSync(
        bodyFile,
        [
          "## 变更目的",
          "验证自动化提 PR 链路。",
          "## 改动摘要",
          "- 新增防呆提 PR 脚本",
          "## 影响范围",
          "- [x] `.github/`、`scripts/` 或 `tests/`",
          "## 验证方式",
          "- 运行 npm run verify 通过",
          "## 风险与注意事项",
          "无",
        ].join("\n"),
        "utf8"
      );

      const events = [];
      const okExec = {
        capture(cmd, args) {
          events.push(`${cmd} ${args.join(" ")}`);
          const key = args.join(" ");
          if (cmd === "git" && key === "symbolic-ref --quiet --short HEAD") return "feat/ok";
          if (cmd === "git" && key === "status --porcelain") return "";
          if (cmd === "git" && key === "fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main") return "";
          if (cmd === "git" && key === "rev-list --left-right --count HEAD...origin/main") return "1\t0";
          if (cmd === "gh" && key === "auth status") return "Logged in";
          if (cmd === "gh" && args[0] === "pr" && args[1] === "list") return "[]";
          if (cmd === "gh" && args[0] === "pr" && args[1] === "create") {
            return "https://github.com/kuonyuma/qw-kiln-record/pull/99";
          }
          throw new Error(`意外命令: ${cmd} ${key}`);
        },
        inherit(cmd, args) {
          const renderedArgs = cmd === process.execPath ? args.map((a) => path.basename(a)) : args;
          events.push(`INHERIT:${path.basename(cmd)} ${renderedArgs.join(" ")}`);
        },
      };

      const code = runPr({
        title: "feat: add anti-fool flow",
        bodyFile,
        exec: okExec,
        logger,
        cwd: tmpDir,
      });
      assert.equal(code, 0);
      assert.ok(events.some((e) => e.includes("check-shared.mjs")));
      assert.ok(events.some((e) => e.includes("run-tests.js")));
      assert.ok(events.includes("INHERIT:git push -u origin feat/ok"));
      assert.ok(events.some((e) => e.startsWith("gh pr create --base main --head feat/ok")));
      assert.ok(readFileSync(bodyFile, "utf8").includes("验证自动化提 PR 链路"));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
