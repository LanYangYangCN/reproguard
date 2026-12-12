// reproguard 离线 demo
//
// 纪律：每条断言都断言到**具体 ruleId / verdict 枚举值**，
// 不是「有输出」或「length > 0」。
// 写成 `assert.ok(r.matched)` 那种断言，bug 照样全绿（家族 Day 8 教训）。
//
// 用法：node examples/demo.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { attribute, VERDICT } from '../src/attribute.mjs';
import { renderReport, renderSummaryLine } from '../src/report.mjs';
import { advise } from '../src/advice.mjs';
import { CAUSE } from '../src/rules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name) => readFileSync(join(here, 'fixtures', name));

let passed = 0;
let total = 0;
function check(label, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  ✓ ${label}`);
  } catch (err) {
    console.error(`  ✗ ${label}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
}

/** 取某条 finding */
const pick = (findings, ruleId) => findings.find((f) => f.ruleId === ruleId);

console.log('reproguard demo —— 构建产物不可复现性归因\n');

// ---------------------------------------------------------------
console.log('场景 1：两次构建完全一致 → 可复现');
{
  const r = attribute(fx('identical.tar'), fx('identical-copy.tar'));
  check('verdict = reproducible', () => assert.equal(r.verdict, VERDICT.REPRODUCIBLE));
  check('零 findings', () => assert.equal(r.findings.length, 0));
  check('退出码语义为 0', () => assert.equal(r.summary.findings, 0));
}

// ---------------------------------------------------------------
console.log('\n场景 2：mtime 未固定 → 归因到 RG021（时间戳）');
{
  const r = attribute(fx('mtime-a.tar'), fx('mtime-b.tar'), {
    policy: { ignoreMtime: false },
  });
  const f = pick(r.findings, 'RG021');
  check('存在 RG021 finding', () => assert.ok(f, `实际：${r.findings.map((x) => x.ruleId).join(',')}`));
  check('成因是 timestamp', () => assert.equal(f.cause, CAUSE.TIMESTAMP));
  check('verdict = different', () => assert.equal(r.verdict, VERDICT.DIFFERENT));
  check('给出了可执行的修复建议', () => {
    const list = advise(r.findings);
    assert.ok(list.some((a) => a.adviceId === 'AD010'), '缺少 SOURCE_DATE_EPOCH 建议');
  });
}

// ---------------------------------------------------------------
console.log('\n场景 3：打包顺序不稳定 → 归因到 RG002（顺序）');
{
  const r = attribute(fx('order-a.tar'), fx('order-b.tar'), {
    policy: { ignoreOrder: false },
  });
  const f = pick(r.findings, 'RG002');
  check('存在 RG002 finding', () => assert.ok(f, `实际：${r.findings.map((x) => x.ruleId).join(',')}`));
  check('成因是 order', () => assert.equal(f.cause, CAUSE.ORDER));
  check('定位到首个分歧位置', () => assert.equal(f.evidence.firstDivergentIndex, 0));
}

// ---------------------------------------------------------------
console.log('\n场景 4：内容嵌入构建机绝对路径 → 归因到 RG031');
{
  const r = attribute(fx('abs-path-a.tar'), fx('abs-path-b.tar'));
  const f = pick(r.findings, 'RG031');
  check('存在 RG031 finding', () => assert.ok(f, `实际：${r.findings.map((x) => x.ruleId).join(',')}`));
  check('成因是 absolute-path', () => assert.equal(f.cause, CAUSE.ABSOLUTE_PATH));
  check('给出了字节偏移', () => assert.ok(typeof f.evidence.firstOffset === 'number'));
}

// ---------------------------------------------------------------
console.log('\n场景 5：内容嵌入构建时间 → 归因到 RG032');
{
  const r = attribute(fx('embed-time-a.tar'), fx('embed-time-b.tar'));
  const f = pick(r.findings, 'RG032');
  check('存在 RG032 finding', () => assert.ok(f, `实际：${r.findings.map((x) => x.ruleId).join(',')}`));
  check('成因是 embedded-time', () => assert.equal(f.cause, CAUSE.EMBEDDED_TIME));
  check('置信度为 certain', () => assert.equal(f.evidence.confidence, 'certain'));
}

// ---------------------------------------------------------------
console.log('\n场景 6：多成因混合 → 一次归因出全部');
{
  const r = attribute(fx('mixed-a.tar'), fx('mixed-b.tar'), {
    policy: { ignoreMtime: false, ignoreMode: false },
  });
  const ids = r.findings.map((f) => f.ruleId);
  check('报出路径前缀差异 RG025', () => assert.ok(ids.includes('RG025'), `实际：${ids.join(',')}`));
  check('报出顺序差异 RG002', () => assert.ok(ids.includes('RG002'), `实际：${ids.join(',')}`));
  check('报出 mtime 差异 RG021', () => assert.ok(ids.includes('RG021'), `实际：${ids.join(',')}`));
  check('报出随机值 RG033', () => assert.ok(ids.includes('RG033'), `实际：${ids.join(',')}`));
  // 剥离各自前缀后两侧条目一一对应，因此**不应**有 RG001（缺失）。
  // 这条断言同时验证了「前缀剥离真的生效」—— 若前缀没剥掉，
  // 两侧名字不同就会退化成 6 条 RG001 缺失误报。
  check('前缀剥离后无缺失误报 RG001', () => assert.ok(!ids.includes('RG001'), `实际：${ids.join(',')}`));
  check('verdict = different', () => assert.equal(r.verdict, VERDICT.DIFFERENT));
}

// ---------------------------------------------------------------
console.log('\n场景 7：gzip 封装参数不同 → RG003（默认忽略）');
{
  const ignored = attribute(fx('gzip-a.tar.gz'), fx('gzip-b.tar.gz'));
  check('默认不报 RG003', () => assert.equal(pick(ignored.findings, 'RG003'), undefined));
  check('默认 verdict = reproducible', () => assert.equal(ignored.verdict, VERDICT.REPRODUCIBLE));

  const shown = attribute(fx('gzip-a.tar.gz'), fx('gzip-b.tar.gz'), {
    policy: { ignoreGzipHeader: false },
  });
  const f = pick(shown.findings, 'RG003');
  check('开启后报出 RG003', () => assert.ok(f, `实际：${shown.findings.map((x) => x.ruleId).join(',')}`));
  check('成因是 gzip-header', () => assert.equal(f.cause, CAUSE.GZIP_HEADER));
}

// ---------------------------------------------------------------
console.log('\n场景 8：非归档输入 → 弃权（不判"可复现"）');
{
  const r = attribute(fx('not-an-archive.bin'), fx('not-an-archive.bin'));
  check('verdict = no-data', () => assert.equal(r.verdict, VERDICT.NO_DATA));
  check('不是 reproducible', () => assert.notEqual(r.verdict, VERDICT.REPRODUCIBLE));
  check('给出了警告', () => assert.ok(r.warnings.length > 0));
}

// ---------------------------------------------------------------
console.log('\n场景 9：报告渲染');
{
  const r = attribute(fx('abs-path-a.tar'), fx('abs-path-b.tar'));
  const text = renderReport(r);
  check('报告含结论行', () => assert.ok(text.includes('结论：不可复现')));
  check('报告含规则码', () => assert.ok(text.includes('RG031')));
  check('报告含修复建议', () => assert.ok(text.includes('修复建议')));
  check('报告含可执行命令', () => assert.ok(text.includes('CFLAGS') || text.includes('SOURCE_DATE_EPOCH')));

  const line = renderSummaryLine(r);
  check('摘要行含 verdict', () => assert.ok(line.includes('verdict=different')));
}

// ---------------------------------------------------------------
console.log('\n场景 10：归一化策略生效（忽略 mtime 后判为可复现）');
{
  const strict = attribute(fx('mtime-a.tar'), fx('mtime-b.tar'), {
    policy: { ignoreMtime: false },
  });
  const loose = attribute(fx('mtime-a.tar'), fx('mtime-b.tar'));
  check('严格模式报出差异', () => assert.ok(strict.findings.length > 0));
  check('宽松模式无差异', () => assert.equal(loose.findings.length, 0));
  check('宽松模式 verdict = reproducible', () => assert.equal(loose.verdict, VERDICT.REPRODUCIBLE));
}

console.log(`\n${passed}/${total} 项断言通过`);
if (passed !== total) {
  console.error(`有 ${total - passed} 项断言失败`);
  process.exitCode = 1;
}
