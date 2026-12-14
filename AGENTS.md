# 项目协作与工程约束

## 架构与界面原则

- 功能模块化、组件化、插件化。
- 代码书写易于读取，优先保证正确性、可维护性与边界清晰。
- 界面设计简约，统一复用 `miniprogram/app.wxss` 中的天青明水设计 Token，避免散落硬编码色值。

## 单一真相源（`shared/`）

- 前后端共享业务规则仅允许修改仓库根目录 `shared/*.js`，禁止直接编辑 `miniprogram/shared/` 或 `cloudfunctions/productionService/shared/`。
- 修改 `shared/*.js` 后必须执行 `pwsh -NoProfile -File ./scripts/sync-shared.ps1` 同步三端副本，并确保 `npm run check:shared` 通过。

## 防呆开发链路（禁止基于旧 `main` 开发）

- 禁止直接在 `main` 分支开发或提交，禁止基于未同步远端的旧代码开分支。
- 开工前统一执行 `npm run flow:start -- <type>/<name>`（自动拉取最新 `origin/main` 并切出干净新分支）。
- 开发中途同步主干统一执行 `npm run flow:sync`（可选 `-- --rebase`）。
- 提交完成后统一执行 `npm run flow:pr`（自动校验基线新鲜度、本地 `verify` 与 PR 描述模板，再推送并创建/更新 PR）。

## 测试与门禁约定

- 新功能与 Bug 修复必须在同一个 PR 中补充对应测试（见 `tests/README.md`）。
- 提 PR 前本地必须通过 `npm run verify`；涉及小程序组件绑定、页面逻辑或云函数并发事务时同步执行 `node ./scripts/verify.js`。

## Pull Request 描述正文规范（CI 硬门禁）

所有 PR 描述必须遵循 `.github/PULL_REQUEST_TEMPLATE.md`，并包含以下 5 个二级章节（由 CI `verify` 强制校验）：

1. `## 变更目的`：1~3 句话说明改动原因与目标，禁止留空、占位文案或仅写「无」。
2. `## 改动摘要`：按模块或核心文件列出主要变更，并标出 Reviewer 需重点关注的逻辑。
3. `## 影响范围`：至少勾选一项涉及的区域（`- [x]`）。
4. `## 验证方式`：写明本地或真机已执行的验证命令与结果。
5. `## 风险与注意事项`：无特殊风险请明确写「无」；若涉及云函数部署、数据库索引、权限或旧数据兼容需说明。
