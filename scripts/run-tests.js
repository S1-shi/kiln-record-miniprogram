#!/usr/bin/env node
"use strict";

/**
 * 测试入口：在单进程内依次加载所有 *.test.js。
 *
 * 不使用 `node --test <目录>` 的原因：那会为每个测试文件 spawn 一个子进程，
 * 在受限环境（CI 容器、部分沙箱）里可能因无法创建管道而失败。单进程加载
 * 对这些测试已经足够隔离，因为每个文件都会通过 bootService() 重建云函数模块。
 */

const { readdirSync } = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const target = process.argv[2] ? path.join(ROOT, process.argv[2]) : path.join(ROOT, "tests");

function discover(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...discover(full));
    else if (entry.name.endsWith(".test.js")) found.push(full);
  }
  return found.sort();
}

const files = discover(target);
if (!files.length) {
  console.error(`未找到测试文件：${path.relative(ROOT, target) || target}`);
  process.exit(1);
}

console.log(`运行 ${files.length} 个测试文件\n`);
for (const file of files) {
  console.log(`▶ ${path.relative(ROOT, file)}`);
  require(file);
}
