"use strict";

/**
 * 回归测试：PR 描述正文规范校验（scripts/check-pr-body.js）
 * 覆盖：模板结构校验、HTML 注释隔离、代码块内假标题忽略、占位符拦截、
 * 影响范围勾选、重复章节检测以及 CLI/Actions 入口。
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const {
  TEMPLATE_PATH,
  stripHtmlCommentsOutsideFences,
  validatePrBody,
  runCli,
} = require("../../scripts/check-pr-body");

const VALID_BODY = [
  "## 变更目的",
  "统一 PR 描述正文格式，减少 Review 沟通成本。",
  "",
  "## 改动摘要",
  "- 新增 `.github/PULL_REQUEST_TEMPLATE.md` 模板",
  "- 新增 `scripts/check-pr-body.js` 校验脚本并接入 CI",
  "",
  "## 影响范围",
  "- [ ] `shared/`（已执行 `pwsh ./scripts/sync-shared.ps1` 同步三端副本）",
  "- [x] `.github/`、`scripts/` 或 `tests/`（CI / 自动化脚本 / 测试）",
  "- [x] 文档与配置（`README.md` / `AGENTS.md` 等）",
  "",
  "## 验证方式",
  "- 本地执行 `npm run verify` 全部通过",
  "",
  "## 风险与注意事项",
  "无",
].join("\n");

describe("PR 描述规范校验（validatePrBody）", () => {
  test("规范填写的完整 PR 描述校验通过", () => {
    const res = validatePrBody(VALID_BODY);
    assert.equal(res.ok, true);
    assert.deepEqual(res.errors, []);
  });

  test("空白正文或原始未填写模板会被拦截", () => {
    const emptyRes = validatePrBody("   ");
    assert.equal(emptyRes.ok, false);
    assert.match(emptyRes.errors[0], /不能为空/);

    const templatePath = path.resolve(__dirname, "..", "..", TEMPLATE_PATH);
    const rawTemplate = readFileSync(templatePath, "utf8");
    const tplRes = validatePrBody(rawTemplate);
    assert.equal(tplRes.ok, false);
    assert.equal(tplRes.errors.length, 5);
  });

  test("允许风险与注意事项写「无」，但拒绝在变更目的/改动摘要/验证方式只写「无」或 TODO", () => {
    const body = [
      "## 变更目的",
      "无",
      "## 改动摘要",
      "TODO",
      "## 影响范围",
      "- [x] 文档与配置",
      "## 验证方式",
      "待补充",
      "## 风险与注意事项",
      "无",
    ].join("\n");

    const res = validatePrBody(body);
    assert.equal(res.ok, false);
    assert.equal(res.errors.length, 3);
    assert.ok(res.errors.some((e) => e.includes("变更目的")));
    assert.ok(res.errors.some((e) => e.includes("改动摘要")));
    assert.ok(res.errors.some((e) => e.includes("验证方式")));
  });

  test("风险与注意事项拒绝 TODO 占位符", () => {
    const body = VALID_BODY.replace(/\n无$/, "\nTODO");
    const res = validatePrBody(body);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("风险与注意事项")));
  });

  test("影响范围未勾选任何条目时报错", () => {
    const body = VALID_BODY.replace(/- \[x\]/g, "- [ ]");
    const res = validatePrBody(body);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("影响范围") && e.includes("未勾选")));
  });

  test("忽略代码块与 HTML 注释中的伪造标题，无法绕过必填校验", () => {
    const body = [
      "<!--",
      "## 变更目的",
      "藏在注释里的假目的",
      "-->",
      "```markdown",
      "## 改动摘要",
      "- 藏在代码块里的假摘要",
      "```",
      "## 影响范围",
      "- [x] 文档与配置",
      "## 验证方式",
      "已运行 npm run verify 校验通过",
      "## 风险与注意事项",
      "无",
    ].join("\n");

    const res = validatePrBody(body);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("缺少必填章节「## 变更目的」")));
    assert.ok(res.errors.some((e) => e.includes("缺少必填章节「## 改动摘要」")));
  });

  test("保留代码块内的 HTML 注释示例，且允许自定义额外章节与三级标题", () => {
    const sample = [
      "## 变更目的：",
      "优化评论解析并在示例中保留注释。",
      "## 改动摘要",
      "### 核心脚本",
      "```html",
      "<!-- keep this example -->",
      "```",
      "## 影响范围",
      "- [X] `.github/`、`scripts/` 或 `tests/`",
      "## 验证方式",
      "```powershell",
      "npm run verify",
      "```",
      "## 风险与注意事项",
      "无特殊风险。",
      "## 截图预览",
      "（可选补充章节）",
    ].join("\n");

    assert.ok(stripHtmlCommentsOutsideFences(sample).includes("<!-- keep this example -->"));
    const res = validatePrBody(sample);
    assert.equal(res.ok, true);
  });

  test("重复出现同一必填章节时给出明确错误", () => {
    const body = `${VALID_BODY}\n\n## 变更目的\n重复的目的`;
    const res = validatePrBody(body);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("重复章节") && e.includes("变更目的")));
  });
});

describe("PR 描述校验 CLI 入口（runCli）", () => {
  test("支持通过 GITHUB_EVENT_PATH 校验 PR 正文并在非 PR 事件时跳过", () => {
    const logs = [];
    const errors = [];
    const logger = { log: (m) => logs.push(m), error: (m) => errors.push(m) };

    const passCode = runCli({
      argv: [],
      env: { GITHUB_EVENT_PATH: "/fake/event.json" },
      readFile: () => JSON.stringify({ pull_request: { number: 7, body: VALID_BODY } }),
      logger,
    });
    assert.equal(passCode, 0);
    assert.ok(logs.some((m) => m.includes("PR #7") && m.includes("通过")));

    const failCode = runCli({
      argv: [],
      env: { GITHUB_EVENT_PATH: "/fake/event.json" },
      readFile: () => JSON.stringify({ pull_request: { number: 8, body: "" } }),
      logger,
    });
    assert.equal(failCode, 1);
    assert.ok(errors.some((m) => m.includes("Edit 修改描述")));

    const skipCode = runCli({
      argv: [],
      env: { GITHUB_EVENT_PATH: "/fake/push.json" },
      readFile: () => JSON.stringify({ ref: "refs/heads/main" }),
      logger,
    });
    assert.equal(skipCode, 0);
  });

  test("支持 --file 本地校验模式", () => {
    const logs = [];
    const logger = { log: (m) => logs.push(m), error: () => {} };
    const code = runCli({
      argv: ["--file", "pr.md"],
      env: {},
      readFile: () => VALID_BODY,
      logger,
    });
    assert.equal(code, 0);
    assert.ok(logs.some((m) => m.includes("校验通过")));
  });
});
