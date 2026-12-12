// 归因核心测试
//
// 纪律：每个结论都断言到**具体 ruleId**，不断言「非空」或「length > 0」。
// 「函数返回了东西」≠「结论被保住了」（家族 Day 11 教训）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { attribute, VERDICT } from '../src/attribute.mjs';
import { CAUSE } from '../src/rules.mjs';
import { makeTar, makeGz } from '../examples/tar-writer.mjs';

/** 取某条 finding */
function pick(findings, ruleId) {
  return findings.find((f) => f.ruleId === ruleId);
}

/** 取所有 ruleId */
function ruleIds(findings) {
  return findings.map((f) => f.ruleId);
}

test('完全相同的归档 → verdict=reproducible 且零 findings', () => {
  const buf = makeTar([
    { name: 'a.txt', content: 'hello', mtime: 1700000000 },
    { name: 'b.txt', content: 'world', mtime: 1700000000 },
  ]);
  const r = attribute(buf, buf);
  assert.equal(r.verdict, VERDICT.REPRODUCIBLE);
  assert.equal(r.findings.length, 0);
  assert.equal(r.summary.findings, 0);
});

test('mtime 不同 → RG021，成因 timestamp', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x', mtime: 1700000000 }]);
  const b = makeTar([{ name: 'a.txt', content: 'x', mtime: 1700000001 }]);
  const r = attribute(a, b, { policy: { ignoreMtime: false } });
  const f = pick(r.findings, 'RG021');
  assert.ok(f, `实际 findings: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.TIMESTAMP);
  assert.equal(f.severity, 'warning');
  assert.equal(r.verdict, VERDICT.DIFFERENT);
});

test('uid/gid 不同 → RG022，成因 owner', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x', uid: 501, gid: 20 }]);
  const b = makeTar([{ name: 'a.txt', content: 'x', uid: 0, gid: 0 }]);
  const r = attribute(a, b, { policy: { ignoreOwner: false } });
  const f = pick(r.findings, 'RG022');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.OWNER);
});

test('uname/gname 不同 → RG023，成因 owner-name', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x', uname: 'alice', gname: 'staff' }]);
  const b = makeTar([{ name: 'a.txt', content: 'x', uname: 'bob', gname: 'wheel' }]);
  const r = attribute(a, b, { policy: { ignoreOwnerName: false } });
  const f = pick(r.findings, 'RG023');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.OWNER_NAME);
});

test('mode 不同 → RG024，成因 mode', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x', mode: 0o644 }]);
  const b = makeTar([{ name: 'a.txt', content: 'x', mode: 0o755 }]);
  const r = attribute(a, b, { policy: { ignoreMode: false } });
  const f = pick(r.findings, 'RG024');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.MODE);
});

test('条目只在一侧 → RG001，成因 missing-entry', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x' }, { name: 'only-a.txt', content: 'y' }]);
  const b = makeTar([{ name: 'a.txt', content: 'x' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG001');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.MISSING_ENTRY);
  assert.equal(f.path, 'only-a.txt');
  assert.equal(f.evidence.presentIn, 'A');
});

test('条目顺序不同 → RG002，成因 order', () => {
  const a = makeTar([{ name: 'a.txt', content: '1' }, { name: 'b.txt', content: '2' }]);
  const b = makeTar([{ name: 'b.txt', content: '2' }, { name: 'a.txt', content: '1' }]);
  const r = attribute(a, b, { policy: { ignoreOrder: false } });
  const f = pick(r.findings, 'RG002');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.ORDER);
  assert.equal(f.evidence.firstDivergentIndex, 0);
});

test('路径前缀不同 → RG025，成因 path-prefix', () => {
  const a = makeTar([{ name: 'proj-1.0/a.txt', content: 'x' }]);
  const b = makeTar([{ name: 'proj-2.0/a.txt', content: 'x' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG025');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.PATH_PREFIX);
  assert.equal(f.evidence.prefixA, 'proj-1.0/');
  assert.equal(f.evidence.prefixB, 'proj-2.0/');
});

test('内容含 unix 时间戳 → RG032，成因 embedded-time', () => {
  const a = makeTar([{ name: 'build.txt', content: 'built at 1700000000 end' }]);
  const b = makeTar([{ name: 'build.txt', content: 'built at 1700000123 end' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG032');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.EMBEDDED_TIME);
  assert.equal(f.evidence.pattern, 'timestamp');
});

test('内容含 ISO 时间 → RG032', () => {
  const a = makeTar([{ name: 'v.txt', content: '2024-01-01T00:00:00Z' }]);
  const b = makeTar([{ name: 'v.txt', content: '2024-06-01T12:30:00Z' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG032');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.evidence.pattern, 'timestamp');
});

test('内容含绝对路径 → RG031，成因 absolute-path', () => {
  const a = makeTar([{ name: 'cfg.txt', content: 'root=/home/alice/proj/src' }]);
  const b = makeTar([{ name: 'cfg.txt', content: 'root=/home/bob/proj/src' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG031');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.ABSOLUTE_PATH);
  assert.equal(f.evidence.pattern, 'path');
});

test('内容含 UUID → RG033，成因 embedded-random', () => {
  const a = makeTar([{ name: 'id.txt', content: 'id=3f2504e0-4f89-41d3-9a0c-0305e82c3301' }]);
  const b = makeTar([{ name: 'id.txt', content: 'id=9c858901-8a57-4791-81fe-4c455b099bc9' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG033');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.EMBEDDED_RANDOM);
  assert.equal(f.evidence.pattern, 'random');
});

test('内容含 git sha → RG034，成因 embedded-version', () => {
  const a = makeTar([{ name: 'v.txt', content: 'commit=abc1234' }]);
  const b = makeTar([{ name: 'v.txt', content: 'commit=def5678' }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG034');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.EMBEDDED_VERSION);
});

test('内容差异无法定位 → RG035 且 verdict=unattributed', () => {
  const a = makeTar([{ name: 'bin.dat', content: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) }]);
  const b = makeTar([{ name: 'bin.dat', content: Buffer.from([1, 2, 3, 4, 250, 251, 252, 253]) }]);
  const r = attribute(a, b);
  const f = pick(r.findings, 'RG035');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.CONTENT_UNKNOWN);
  assert.equal(r.verdict, VERDICT.UNATTRIBUTED);
});

test('封装格式不同 → RG004 且不再做逐条目比较', () => {
  const tar = makeTar([{ name: 'a.txt', content: 'x' }]);
  const gz = makeGz(tar);
  const r = attribute(tar, gz);
  const f = pick(r.findings, 'RG004');
  assert.ok(f, `实际: ${ruleIds(r.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.FORMAT);
  assert.equal(r.findings.length, 1, '格式不同时不应产生其他 finding');
});

test('gzip 头差异 → RG003（默认忽略，开启后报出）', () => {
  const tar = makeTar([{ name: 'a.txt', content: 'x' }]);
  const gz1 = makeGz(tar, { mtime: 1700000000, os: 3 });
  const gz2 = makeGz(tar, { mtime: 1700000001, os: 3 });
  const ignored = attribute(gz1, gz2);
  assert.equal(pick(ignored.findings, 'RG003'), undefined);
  const shown = attribute(gz1, gz2, { policy: { ignoreGzipHeader: false } });
  const f = pick(shown.findings, 'RG003');
  assert.ok(f, `实际: ${ruleIds(shown.findings).join(',')}`);
  assert.equal(f.cause, CAUSE.GZIP_HEADER);
});

test('默认策略忽略 mtime/uid/gid/uname', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x', mtime: 1, uid: 1, gid: 1, uname: 'a', gname: 'a' }]);
  const b = makeTar([{ name: 'a.txt', content: 'x', mtime: 2, uid: 2, gid: 2, uname: 'b', gname: 'b' }]);
  const r = attribute(a, b);
  assert.equal(r.findings.length, 0);
  assert.equal(r.verdict, VERDICT.REPRODUCIBLE);
});

test('--no-content 时跳过内容比较', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x' }]);
  const b = makeTar([{ name: 'a.txt', content: 'y' }]);
  const r = attribute(a, b, { compareContent: false });
  assert.equal(r.findings.length, 0);
  assert.equal(r.summary.contentCompared, 0);
});

test('findings 按严重度排序：blocking 在前', () => {
  const a = makeTar([
    { name: 'only-a.txt', content: 'x' },
    { name: 'same.txt', content: 'x', mtime: 100 },
  ]);
  const b = makeTar([
    { name: 'same.txt', content: 'x', mtime: 200 },
  ]);
  const r = attribute(a, b, { policy: { ignoreMtime: false } });
  assert.ok(r.findings.length >= 2);
  const severities = r.findings.map((f) => f.severity);
  const firstWarning = severities.indexOf('warning');
  const lastBlocking = severities.lastIndexOf('blocking');
  assert.ok(lastBlocking < firstWarning, `实际顺序：${severities.join(',')}`);
});

test('maxFindings 截断时 summary.truncated 为 true', () => {
  const a = makeTar([{ name: 'a.txt', content: 'x' }]);
  const b = makeTar([{ name: 'b.txt', content: 'y' }]);
  const r = attribute(a, b, { maxFindings: 1 });
  assert.equal(r.findings.length, 1);
  assert.equal(r.summary.truncated, true);
});

test('summary.byCause 统计各成因条数', () => {
  const a = makeTar([{ name: 'only-a.txt', content: 'x' }, { name: 'b.txt', content: 'x', mtime: 1 }]);
  const b = makeTar([{ name: 'b.txt', content: 'x', mtime: 2 }]);
  const r = attribute(a, b, { policy: { ignoreMtime: false } });
  assert.equal(r.summary.byCause[CAUSE.MISSING_ENTRY], 1);
  assert.equal(r.summary.byCause[CAUSE.TIMESTAMP], 1);
});

test('公共前缀相同则不报 RG025', () => {
  const a = makeTar([{ name: 'pkg/a.txt', content: 'x' }]);
  const b = makeTar([{ name: 'pkg/b.txt', content: 'y' }]);
  const r = attribute(a, b);
  assert.equal(pick(r.findings, 'RG025'), undefined);
  assert.equal(r.summary.prefixA, 'pkg/');
});
