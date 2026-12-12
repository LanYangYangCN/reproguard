// 归一化 / 模式识别 / 建议 / 报告 / CLI 测试
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePath, commonPrefix, stripPrefix, quickHash,
  contentHash, normalizeEntries, resolvePolicy, DEFAULT_POLICY, POLICY_FIELDS,
} from '../src/normalize.mjs';
import {
  diffRanges, tokenDiffRanges, classifyText, classifyFragment,
  decodeFragment, looksLikePath, looksLikeUnixTimestamp, analyzeContentDiff,
} from '../src/patterns.mjs';
import { advise, ADVICE, ADVICE_IDS } from '../src/advice.mjs';
import { renderReport, renderJson, renderSummaryLine } from '../src/report.mjs';
import { attribute, VERDICT } from '../src/attribute.mjs';
import { parseArgs, exitCodeFor, policyFromFlags } from '../src/cli.mjs';
import { RULES, RULE_BY_ID, RULE_IDS, CAUSE } from '../src/rules.mjs';
import { makeTar, makeGz } from '../examples/tar-writer.mjs';

// ---------------- normalize ----------------

test('normalize: 反斜杠转正斜杠', () => {
  assert.equal(normalizePath('a\\b\\c'), 'a/b/c');
});

test('normalize: 去掉重复斜杠与 ./ 前缀', () => {
  assert.equal(normalizePath('./a//b/'), 'a/b');
});

test('normalize: commonPrefix 按路径段切分', () => {
  assert.equal(commonPrefix(['pkg/a/x.txt', 'pkg/b/y.txt']), 'pkg/');
  assert.equal(commonPrefix(['pkg/sub/a.txt', 'pkg/sub/b.txt']), 'pkg/sub/');
});

test('normalize: commonPrefix 不切进文件名', () => {
  assert.equal(commonPrefix(['pkg/ab.txt', 'pkg/ac.txt']), 'pkg/');
});

test('回归：commonPrefix 以目录条目开头时仍能算出前缀', () => {
  // 曾经的 bug：算法用「第一个条目的段数减一」定界，
  // 第一个条目是目录 'proj-1.0/' 时算出空前缀，
  // 于是后续条目全部被误判成「只在一侧存在」（6 条 RG001 缺失误报）。
  const entries = [
    { name: 'proj-1.0/', type: 'directory' },
    { name: 'proj-1.0/app', type: 'file' },
    { name: 'proj-1.0/meta.json', type: 'file' },
  ];
  assert.equal(commonPrefix(entries), 'proj-1.0/');
});

test('回归：stripPrefix 对目录条目返回空串', () => {
  // 目录条目本身就是那个前缀目录，剥离后应为空串，两侧才对得上
  assert.equal(stripPrefix('proj-1.0/', 'proj-1.0/'), '');
  assert.equal(stripPrefix('proj-1.0/app', 'proj-1.0/'), 'app');
});

test('回归：前缀剥离后两侧条目一一对应，不产生缺失误报', () => {
  const a = makeTar([
    { name: 'proj-1.0/', typeflag: '5', mode: 0o755, mtime: 1 },
    { name: 'proj-1.0/app', content: 'bin', mode: 0o755, mtime: 1 },
  ]);
  const b = makeTar([
    { name: 'proj-2.0/', typeflag: '5', mode: 0o755, mtime: 2 },
    { name: 'proj-2.0/app', content: 'bin', mode: 0o755, mtime: 2 },
  ]);
  const r = attribute(a, b, { policy: { ignoreMtime: false } });
  const ids = r.findings.map((f) => f.ruleId);
  assert.ok(ids.includes('RG025'), `实际：${ids.join(',')}`);
  assert.ok(!ids.includes('RG001'), `前缀剥离失效，误报缺失误报：${ids.join(',')}`);
});

test('normalize: stripPrefix 两侧一致剥离', () => {
  assert.equal(stripPrefix('pkg/a.txt', 'pkg/'), 'a.txt');
  assert.equal(stripPrefix('other/a.txt', 'pkg/'), 'other/a.txt');
});

test('normalize: quickHash 对相同内容一致、不同内容不同', () => {
  assert.equal(quickHash(Buffer.from('abc')), quickHash(Buffer.from('abc')));
  assert.notEqual(quickHash(Buffer.from('abc')), quickHash(Buffer.from('abd')));
});

test('normalize: quickHash 空 buffer 有稳定值', () => {
  assert.equal(quickHash(Buffer.alloc(0)), quickHash(Buffer.alloc(0)));
});

test('normalize: contentHash 按类型区分', () => {
  assert.equal(contentHash({ type: 'directory' }), 'dir');
  assert.equal(contentHash({ type: 'symlink', linkname: 'x' }), 'link:x');
  assert.ok(contentHash({ type: 'file', data: Buffer.from('a') }).startsWith('len=1:'));
});

test('normalize: normalizeEntries 保留 originalIndex', () => {
  const entries = [
    { name: 'z.txt', type: 'file', size: 0 },
    { name: 'a.txt', type: 'file', size: 0 },
  ];
  const { entries: norm } = normalizeEntries(entries);
  assert.equal(norm[0].normalizedName, 'a.txt');
  assert.equal(norm[0].originalIndex, 1);
  assert.equal(norm[1].normalizedName, 'z.txt');
  assert.equal(norm[1].originalIndex, 0);
});

test('normalize: resolvePolicy 只接受已知字段', () => {
  const p = resolvePolicy({ ignoreMode: true, bogusField: true });
  assert.equal(p.ignoreMode, true);
  assert.equal('bogusField' in p, false);
});

test('normalize: POLICY_FIELDS 与 DEFAULT_POLICY 键一致', () => {
  assert.deepEqual([...POLICY_FIELDS].sort(), Object.keys(DEFAULT_POLICY).sort());
});

// ---------------- patterns ----------------

test('patterns: diffRanges 定位差异偏移', () => {
  const a = Buffer.from('hello world');
  const b = Buffer.from('hello there');
  const ranges = diffRanges(a, b);
  assert.ok(ranges.length >= 1);
  assert.equal(ranges[0].offset, 6);
});

test('patterns: tokenDiffRanges 扩展到完整 token', () => {
  const a = Buffer.from('built at 1700000000 end');
  const b = Buffer.from('built at 1700000123 end');
  const ranges = tokenDiffRanges(a, b);
  assert.equal(ranges.length, 1);
  assert.ok(ranges[0].a.toString().includes('1700000000'), `实际：${ranges[0].a.toString()}`);
  assert.ok(ranges[0].b.toString().includes('1700000123'), `实际：${ranges[0].b.toString()}`);
});

test('patterns: classifyText 识别 unix 时间戳', () => {
  const r = classifyText('1700000000');
  assert.equal(r.pattern, 'timestamp');
  assert.equal(r.confidence, 'certain');
});

test('patterns: 小数字不被误判为时间戳', () => {
  assert.equal(classifyText('123'), null);
});

test('patterns: 超出合理范围的数字不是时间戳', () => {
  assert.equal(looksLikeUnixTimestamp('100'), false);
  assert.equal(looksLikeUnixTimestamp('99999999999'), false);
});

test('patterns: classifyText 识别 ISO 时间', () => {
  assert.equal(classifyText('2024-01-01T00:00:00Z').pattern, 'timestamp');
});

test('patterns: classifyText 识别 UUID', () => {
  const r = classifyText('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
  assert.equal(r.pattern, 'random');
  assert.equal(r.confidence, 'certain');
});

test('patterns: classifyText 识别绝对路径', () => {
  assert.equal(classifyText('/home/alice/proj/src').pattern, 'path');
});

test('patterns: 纯数字路径段不被当成路径', () => {
  assert.equal(looksLikePath('/123/456'), false);
});

test('patterns: Windows 路径被识别', () => {
  assert.equal(looksLikePath('C:\\Users\\alice\\proj'), true);
});

test('patterns: classifyText 识别 git sha', () => {
  assert.equal(classifyText('abc1234').pattern, 'version');
});

test('patterns: classifyText 识别 semver', () => {
  assert.equal(classifyText('1.2.3').pattern, 'version');
});

test('patterns: classifyText 空白差异', () => {
  assert.equal(classifyText('   ').pattern, 'whitespace');
});

test('patterns: decodeFragment 对二进制返回 null', () => {
  assert.equal(decodeFragment(Buffer.from([1, 2, 3, 4, 5])), null);
});

test('patterns: classifyFragment 无模式时返回 pattern=null', () => {
  const r = classifyFragment(Buffer.from('alice'), Buffer.from('bob'));
  assert.equal(r.pattern, null);
  assert.equal(r.confidence, 'none');
});

test('patterns: analyzeContentDiff 给出主导模式', () => {
  const a = Buffer.from('t=1700000000');
  const b = Buffer.from('t=1700000123');
  const r = analyzeContentDiff(a, b);
  assert.equal(r.dominant, 'timestamp');
  assert.equal(r.dominantConfidence, 'certain');
});

test('patterns: analyzeContentDiff 无差异时主导模式为 null', () => {
  const r = analyzeContentDiff(Buffer.from('abc'), Buffer.from('abc'));
  assert.equal(r.dominant, null);
  assert.equal(r.dominantConfidence, 'none');
});

// ---------------- advice ----------------

test('advice: 每个 cause 都有对应建议', () => {
  for (const rule of RULES) {
    assert.ok(ADVICE[rule.cause], `cause ${rule.cause} 缺少建议`);
  }
});

test('advice: advise 返回具体 adviceId', () => {
  const list = advise([{ cause: CAUSE.TIMESTAMP, path: 'a.txt' }]);
  assert.ok(list.length >= 1);
  assert.equal(list[0].adviceId, 'AD010');
  assert.equal(list[0].cause, CAUSE.TIMESTAMP);
  assert.equal(list[0].matched, 1);
});

test('advice: 建议动作是可执行命令而非空话', () => {
  for (const id of ADVICE_IDS) {
    const a = Object.values(ADVICE).flat().find((x) => x.id === id);
    assert.ok(a.action.length > 5, `${id} 的 action 过短：${a.action}`);
    assert.ok(a.detail.length > 10, `${id} 的 detail 过短`);
  }
});

test('advice: samplePaths 只取前 3 条', () => {
  const list = advise(Array.from({ length: 10 }, (_, i) => ({ cause: CAUSE.TIMESTAMP, path: `f${i}` })));
  assert.equal(list[0].samplePaths.length, 3);
});

// ---------------- report ----------------

test('report: 文本报告含结论行', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x', mtime: 1 }]);
  const b = makeTar([{ name: 'a.txt', content: 'x', mtime: 2 }]);
  const r = attribute(a, b, { policy: { ignoreMtime: false } });
  const text = renderReport(r);
  assert.ok(text.includes('结论：不可复现'));
  assert.ok(text.includes('RG021'));
});

test('report: JSON 报告可解析且含 ruleId', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x' }]);
  const b = makeTar([{ name: 'b.txt', content: 'y' }]);
  const r = attribute(a, b);
  const parsed = JSON.parse(renderJson(r));
  assert.equal(parsed.verdict, 'different');
  assert.equal(parsed.findings[0].ruleId, 'RG001');
  assert.ok(parsed.advice.length >= 1);
});

test('report: 摘要行含 verdict 与条数', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x' }]);
  const b = makeTar([{ name: 'a.txt', content: 'x' }]);
  const r = attribute(a, b);
  const line = renderSummaryLine(r);
  assert.ok(line.includes('verdict=reproducible'));
  assert.ok(line.includes('findings=0'));
});

// ---------------- CLI ----------------

test('cli: parseArgs 解析位置参数与标志', () => {
  const args = parseArgs(['diff', 'a.tar', 'b.tar', '--json', '--max-findings', '10']);
  assert.deepEqual(args._, ['diff', 'a.tar', 'b.tar']);
  assert.equal(args.flags.json, true);
  assert.equal(args.flags['max-findings'], '10');
});

test('cli: parseArgs 支持 --flag=value', () => {
  const args = parseArgs(['diff', '--max-findings=5']);
  assert.equal(args.flags['max-findings'], '5');
});

test('cli: exitCodeFor 映射四个 verdict', () => {
  assert.equal(exitCodeFor(VERDICT.REPRODUCIBLE), 0);
  assert.equal(exitCodeFor(VERDICT.DIFFERENT), 1);
  assert.equal(exitCodeFor(VERDICT.UNATTRIBUTED), 3);
  assert.equal(exitCodeFor(VERDICT.NO_DATA), 3);
});

test('cli: 未知 verdict 不返回 0（不能当成通过）', () => {
  assert.notEqual(exitCodeFor('bogus-verdict'), 0);
});

test('cli: policyFromFlags 支持反向开关', () => {
  const p = policyFromFlags({ 'no-ignore-mtime': true });
  assert.equal(p.ignoreMtime, false);
});

test('cli: policyFromFlags 默认值与 DEFAULT_POLICY 一致', () => {
  const p = policyFromFlags({});
  assert.deepEqual(p, DEFAULT_POLICY);
});

// ---------------- 规则表完整性 ----------------

test('rules: ruleId 唯一', () => {
  assert.equal(new Set(RULE_IDS).size, RULE_IDS.length);
});

test('rules: 每个 ruleId 都能在 RULE_BY_ID 里查到', () => {
  for (const id of RULE_IDS) {
    assert.ok(RULE_BY_ID[id], `查不到 ${id}`);
  }
});

test('rules: 规则码符合分段约定', () => {
  for (const r of RULES) {
    assert.match(r.id, /^RG\d{3}$/, `规则码格式不对：${r.id}`);
    assert.ok(r.cause, `${r.id} 缺 cause`);
    assert.ok(['blocking', 'warning', 'info'].includes(r.severity), `${r.id} severity 非法`);
  }
});

// ---------------- 证据不足（回归） ----------------

test('回归：非归档输入不得被判成可复现', () => {
  // 普通文本：曾经被 raw deflate 误判成"可复现"（空输入真空通过）
  const junk = Buffer.from('root=/home/alice/proj/src');
  const r = attribute(junk, junk);
  assert.equal(r.verdict, VERDICT.NO_DATA);
  assert.notEqual(exitCodeFor(r.verdict), 0);
});

test('回归：截断的归档不得被判成可复现', () => {
  const buf = makeTar([{ name: 'a.txt', content: 'hello world' }]);
  const truncated = buf.subarray(0, 600);
  const r = attribute(truncated, truncated);
  assert.equal(r.verdict, VERDICT.NO_DATA);
});

test('回归：损坏归档产出 warning 而不是静默通过', () => {
  const buf = makeTar([{ name: 'a.txt', content: 'hello' }]);
  buf[10] = 0x58;
  const r = attribute(buf, buf);
  assert.ok(r.warnings.some((w) => w.includes('校验和')), `实际：${JSON.stringify(r.warnings)}`);
  // 校验和错误 = 内容不可信 → 必须弃权，不能报「可复现」
  assert.equal(r.verdict, VERDICT.NO_DATA);
  assert.notEqual(exitCodeFor(r.verdict), 0);
});

test('回归：归档被截断时必须弃权', () => {
  const buf = makeTar([{ name: 'a.txt', content: 'hello world' }]);
  const truncated = buf.subarray(0, 600);
  const r = attribute(truncated, truncated);
  assert.equal(r.verdict, VERDICT.NO_DATA);
  assert.ok(r.summary.fatalIssues.some((x) => x.includes('截断')), `实际：${JSON.stringify(r.summary.fatalIssues)}`);
});
