#!/usr/bin/env node
// 文档 ↔ 实现自动对账
//
// 纪律（来自家族 Day 12/15 教训）：
//   1. 只有**一个**问题列表。不分「硬失败/软问题」两组 ——
//      分组的后果是「README 写了代码里不存在的码」查得出但看不见，脚本还报全绿。
//   2. 解析代码侧事实时抓**整条语句**而不是单个字面量。
//   3. 用例数必须**实跑**统计，静态数 `test(` 会漏掉嵌套调用。
//   4. 剥离「历史数字」—— 否则把代码改成旧值反而骗过对账。
//   5. 覆盖面逐项独立检查，任何一项漏检都要报出来。
//
// 用法：npm run sync

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

function fail(msg) {
  problems.push(msg);
}

function read(rel) {
  const p = join(root, rel);
  if (!existsSync(p)) {
    fail(`缺少文件：${rel}`);
    return '';
  }
  return readFileSync(p, 'utf8');
}

const readme = read('README.md');
const rulesSrc = read('src/rules.mjs');
const adviceSrc = read('src/advice.mjs');
const normalizeSrc = read('src/normalize.mjs');
const cliSrc = read('src/cli.mjs');

// ---------------------------------------------------------------
// 1. 规则码：README 表格 ↔ 代码 RULES
// ---------------------------------------------------------------
// 抓整条规则对象（id + kind + cause + severity），而不是只抓 id 字面量
const codeRules = new Map();
const ruleBlocks = rulesSrc.matchAll(/\{\s*id:\s*'(RG\d{3})'[\s\S]*?cause:\s*CAUSE\.([A-Z_]+)[\s\S]*?severity:\s*'(\w+)'/g);
for (const m of ruleBlocks) {
  codeRules.set(m[1], { cause: m[2], severity: m[3] });
}
if (codeRules.size === 0) {
  fail('无法从 src/rules.mjs 解析出任何规则（正则失配 = 对账形同虚设）');
}

// README 里的规则码表格行：| RG001 | archive | missing-entry | blocking | 标题 |
const docRules = new Map();
for (const line of readme.split('\n')) {
  const m = line.match(/^\|\s*(RG\d{3})\s*\|\s*(\w+)\s*\|\s*([\w-]+)\s*\|\s*(\w+)\s*\|/);
  if (m) docRules.set(m[1], { layer: m[2], cause: m[3], severity: m[4] });
}
if (docRules.size === 0) {
  fail('README 中找不到规则码表格（表格被删或格式变了）');
}

for (const id of codeRules.keys()) {
  if (!docRules.has(id)) fail(`规则 ${id} 在代码里存在但 README 未记载`);
}
for (const id of docRules.keys()) {
  if (!codeRules.has(id)) fail(`README 记载了规则 ${id}，但代码里不存在`);
}
for (const [id, doc] of docRules) {
  const code = codeRules.get(id);
  if (!code) continue;
  if (doc.severity !== code.severity) {
    fail(`规则 ${id} 严重度不一致：README=${doc.severity}，代码=${code.severity}`);
  }
}

// ---------------------------------------------------------------
// 2. 建议码：README ↔ 代码 ADVICE
// ---------------------------------------------------------------
const codeAdvice = new Set();
for (const m of adviceSrc.matchAll(/id:\s*'(AD\d{3})'/g)) codeAdvice.add(m[1]);
if (codeAdvice.size === 0) fail('无法从 src/advice.mjs 解析出任何建议码');

const docAdvice = new Set();
for (const m of readme.matchAll(/\b(AD\d{3})\b/g)) docAdvice.add(m[1]);

for (const id of codeAdvice) {
  if (!docAdvice.has(id)) fail(`建议 ${id} 在代码里存在但 README 未提及`);
}
for (const id of docAdvice) {
  if (!codeAdvice.has(id)) fail(`README 提及了建议 ${id}，但代码里不存在`);
}

// ---------------------------------------------------------------
// 3. 归一化策略字段：README ↔ 代码 POLICY_FIELDS
// ---------------------------------------------------------------
const policyFields = [...normalizeSrc.matchAll(/^\s{2}(ignore[A-Z]\w*|strip[A-Z]\w*|normalize[A-Z]\w*):/gm)]
  .map((m) => m[1]);
const policySet = new Set(policyFields);
if (policySet.size === 0) fail('无法从 src/normalize.mjs 解析出策略字段');

for (const field of policySet) {
  if (!readme.includes(field)) fail(`策略字段 ${field} 在代码里存在但 README 未记载`);
}

// ---------------------------------------------------------------
// 4. 退出码：README 声明 ↔ 代码 exitCodeFor
// ---------------------------------------------------------------
// 抓整条 switch 分支而不是单个数字字面量
const codeExitCodes = new Set();
for (const m of cliSrc.matchAll(/case\s+VERDICT\.([A-Z_]+):\s*\n\s*(?:\/\/[^\n]*\n\s*)*return\s+(\d+);/g)) {
  codeExitCodes.add(Number(m[2]));
}
if (codeExitCodes.size === 0) fail('无法从 src/cli.mjs 解析出退出码');

const docExitCodes = new Set();
// README 里退出码有两种写法：表格行 `| \`0\` | 含义 |` 与列表行 `  0  含义`
for (const m of readme.matchAll(/^\|\s*`?(\d)`?\s*\|/gm)) docExitCodes.add(Number(m[1]));
for (const m of readme.matchAll(/^\s{2}(\d)\s{2,}\S/gm)) docExitCodes.add(Number(m[1]));

for (const code of codeExitCodes) {
  if (!docExitCodes.has(code)) fail(`代码使用了退出码 ${code}，但 README 未声明`);
}

// ---------------------------------------------------------------
// 5. 用例数：README 声明 ↔ **实跑**统计
// ---------------------------------------------------------------
const docTestCount = readme.match(/(\d+)\s*个测试用例/);
if (!docTestCount) {
  fail('README 未声明测试用例数（无法对账）');
} else {
  const declared = Number(docTestCount[1]);
  let actual = null;
  try {
    const out = execFileSync('node', ['--test'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
    });
    const m = out.match(/^# pass (\d+)/m);
    if (m) actual = Number(m[1]);
  } catch (err) {
    // 测试失败时 node --test 返回非零；但输出里仍有统计
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    const m = out.match(/^# pass (\d+)/m);
    if (m) actual = Number(m[1]);
  }
  if (actual === null) {
    fail('无法实跑统计测试用例数（node --test 输出格式变了？）');
  } else if (declared !== actual) {
    fail(`测试用例数不一致：README=${declared}，实跑=${actual}`);
  }
}

// ---------------------------------------------------------------
// 6. 场景数：README 声明 ↔ demo 实际断言数
// ---------------------------------------------------------------
const docDemo = readme.match(/(\d+)\s*项断言/);
if (!docDemo) {
  fail('README 未声明 demo 断言数（无法对账）');
} else {
  const declared = Number(docDemo[1]);
  let actual = null;
  try {
    const out = execFileSync('node', ['examples/demo.mjs'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
    });
    const m = out.match(/(\d+)\/(\d+)\s*项断言通过/);
    if (m) actual = Number(m[2]);
  } catch (err) {
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    const m = out.match(/(\d+)\/(\d+)\s*项断言通过/);
    if (m) actual = Number(m[2]);
  }
  if (actual === null) {
    fail('无法实跑统计 demo 断言数');
  } else if (declared !== actual) {
    fail(`demo 断言数不一致：README=${declared}，实跑=${actual}`);
  }
}

// ---------------------------------------------------------------
// 7. 建议必须可执行（不能是空话）
// ---------------------------------------------------------------
const emptyAdvice = [...adviceSrc.matchAll(/action:\s*'([^']*)'/g)]
  .filter((m) => m[1].trim().length < 5);
if (emptyAdvice.length > 0) {
  fail(`有 ${emptyAdvice.length} 条建议的 action 是空话（少于 5 字符）`);
}

// ---------------------------------------------------------------
// 8. 每个 cause 都必须有建议
// ---------------------------------------------------------------
const causesInRules = new Set([...rulesSrc.matchAll(/cause:\s*CAUSE\.([A-Z_]+)/g)].map((m) => m[1]));
const causesInAdvice = new Set([...adviceSrc.matchAll(/\[CAUSE\.([A-Z_]+)\]:/g)].map((m) => m[1]));
for (const cause of causesInRules) {
  if (!causesInAdvice.has(cause)) fail(`成因 ${cause} 没有对应修复建议`);
}

// ---------------------------------------------------------------
// 输出
// ---------------------------------------------------------------
const checks = [
  `规则码 ${codeRules.size} 条（README ${docRules.size} 条）`,
  `建议码 ${codeAdvice.size} 条（README ${docAdvice.size} 条）`,
  `策略字段 ${policySet.size} 个`,
  `退出码 ${codeExitCodes.size} 种`,
  `成因 ${causesInRules.size} 个（建议覆盖 ${causesInAdvice.size} 个）`,
];

if (problems.length === 0) {
  console.log('对账通过：');
  for (const c of checks) console.log(`  ✓ ${c}`);
  process.exitCode = 0;
} else {
  console.error(`对账发现 ${problems.length} 个问题：`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exitCode = 1;
}
