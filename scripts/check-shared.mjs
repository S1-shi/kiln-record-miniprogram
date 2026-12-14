#!/usr/bin/env node
/**
 * 校验 shared/ 的三份副本是否与唯一真源一致。
 *
 * 业务规则被同时复制到 miniprogram/ 与 cloudfunctions/，靠 scripts/sync-shared.ps1
 * 同步。多人协作时最常见的坑是只改其中一份（或改错方向被下次同步覆盖），
 * 因此把一致性做成 CI 的必过项。
 *
 * 这里用 Node 实现而不是调用 PowerShell，保证本地 Windows 与 CI 的 Linux
 * 跑的是同一套判断逻辑。
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ROOT, "shared");
const TARGETS = [
  path.join(ROOT, "miniprogram", "shared"),
  path.join(ROOT, "cloudfunctions", "productionService", "shared"),
];

const jsFiles = (dir) => readdirSync(dir).filter((name) => name.endsWith(".js")).sort();
const rel = (target) => path.relative(ROOT, target) || ".";

const sources = jsFiles(SOURCE);
const problems = [];

for (const target of TARGETS) {
  if (!existsSync(target)) {
    problems.push(`缺少副本目录：${rel(target)}`);
    continue;
  }
  const copies = jsFiles(target);
  for (const file of sources) {
    if (!copies.includes(file)) {
      problems.push(`${rel(target)}/${file} 缺失`);
      continue;
    }
    if (readFileSync(path.join(SOURCE, file), "utf8") !== readFileSync(path.join(target, file), "utf8")) {
      problems.push(`${rel(target)}/${file} 与 shared/${file} 内容不一致`);
    }
  }
  for (const file of copies) {
    if (!sources.includes(file)) {
      problems.push(`${rel(target)}/${file} 在 shared/ 中不存在`);
    }
  }
}

if (problems.length) {
  console.error("shared/ 副本校验失败：");
  for (const item of problems) console.error(`  - ${item}`);
  console.error("\n请只修改仓库根目录 shared/，同步后再提交：");
  console.error("  pwsh ./scripts/sync-shared.ps1");
  process.exit(1);
}

console.log(`shared/ 副本一致（${sources.length} 个文件 × ${TARGETS.length} 份副本）`);
