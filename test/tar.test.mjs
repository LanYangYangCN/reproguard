// tar 解析器测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTar, verifyChecksum, parsePaxRecords, TYPE, BLOCK_SIZE } from '../src/tar.mjs';
import { makeTar, tarHeader } from '../examples/tar-writer.mjs';

test('tar: 解析单个文件条目', () => {
  const buf = makeTar([{ name: 'a.txt', content: 'hello' }]);
  const { entries, warnings } = parseTar(buf);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'a.txt');
  assert.equal(entries[0].type, TYPE.FILE);
  assert.equal(entries[0].size, 5);
  assert.equal(entries[0].data.toString('utf8'), 'hello');
  assert.deepEqual(warnings, []);
});

test('tar: 目录条目标记为 directory 且 size 归零', () => {
  const buf = makeTar([
    { name: 'dir/', typeflag: '5', mode: 0o755 },
    { name: 'dir/f.txt', content: 'x' },
  ]);
  const { entries } = parseTar(buf);
  assert.equal(entries[0].type, TYPE.DIRECTORY);
  assert.equal(entries[0].size, 0);
});

test('tar: 符号链接记录目标', () => {
  const buf = makeTar([
    { name: 'link', typeflag: '2', linkname: 'a.txt', size: 0 },
  ]);
  const { entries } = parseTar(buf);
  assert.equal(entries[0].type, TYPE.SYMLINK);
  assert.equal(entries[0].linkname, 'a.txt');
});

test('tar: 读取 mtime / uid / gid / mode / uname / gname', () => {
  const buf = makeTar([{
    name: 'a', content: 'x', mtime: 1700000000,
    uid: 501, gid: 20, mode: 0o600, uname: 'alice', gname: 'staff',
  }]);
  const { entries } = parseTar(buf);
  assert.equal(entries[0].mtime, 1700000000);
  assert.equal(entries[0].uid, 501);
  assert.equal(entries[0].gid, 20);
  assert.equal(entries[0].mode, 0o600);
  assert.equal(entries[0].uname, 'alice');
  assert.equal(entries[0].gname, 'staff');
});

test('tar: 校验和正确时 verifyChecksum 返回 true', () => {
  const block = tarHeader({ name: 'a', size: 0 });
  assert.equal(verifyChecksum(block), true);
});

test('tar: 篡改内容后校验和失败', () => {
  const block = tarHeader({ name: 'a', size: 0 });
  block[10] = 0x58; // 改 name 字段的一个字节
  assert.equal(verifyChecksum(block), false);
});

test('tar: 内容跨块对齐正确（长度非 512 倍数）', () => {
  const content = 'A'.repeat(1000);
  const buf = makeTar([
    { name: 'big.txt', content },
    { name: 'after.txt', content: 'ok' },
  ]);
  const { entries } = parseTar(buf);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].data.length, 1000);
  assert.equal(entries[1].data.toString('utf8'), 'ok');
});

test('tar: 空归档返回空条目列表', () => {
  const { entries } = parseTar(Buffer.alloc(BLOCK_SIZE * 2, 0));
  assert.equal(entries.length, 0);
});

test('tar: 归档被截断时给出警告', () => {
  const buf = makeTar([{ name: 'a.txt', content: 'hello' }]);
  const truncated = buf.subarray(0, 700);
  const { warnings } = parseTar(truncated);
  assert.ok(warnings.some((w) => w.includes('截断')), `实际警告：${JSON.stringify(warnings)}`);
});

test('tar: 校验和损坏时给出警告而非静默通过', () => {
  const buf = makeTar([{ name: 'a.txt', content: 'hello' }]);
  buf[10] = 0x58;
  const { warnings } = parseTar(buf);
  assert.ok(warnings.some((w) => w.includes('校验和')), `实际警告：${JSON.stringify(warnings)}`);
});

test('pax: 解析 path/size 记录', () => {
  // PAX 记录格式： "<len> <key>=<value>\n"，len 包含自身的字节数。
  // body='path=abc.txt\n' 是 13 字节；len 占 2 位数 + 1 空格 = 3 字节 → 总长 16。
  const body = 'path=abc.txt\n';
  const len = String(body.length + 3);
  const full = `${len} ${body}`;
  assert.equal(Buffer.byteLength(full, 'utf8'), Number(len));
  const rec = parsePaxRecords(Buffer.from(full, 'utf8'));
  assert.equal(rec.path, 'abc.txt');
});

test('pax: 多个记录都能解析', () => {
  const mk = (k, v) => {
    const body = `${k}=${v}\n`;
    let len = body.length + 3;
    while (`${len} ${body}`.length !== len) len = `${len} ${body}`.length;
    return `${len} ${body}`;
  };
  const rec = parsePaxRecords(Buffer.from(mk('path', 'x/y.txt') + mk('size', '42'), 'utf8'));
  assert.equal(rec.path, 'x/y.txt');
  assert.equal(rec.size, '42');
});

test('tar: GNU long name 生效', () => {
  const longName = `${'d'.repeat(120)}/file.txt`;
  const buf = Buffer.concat([
    tarHeader({ name: '././@LongLink', size: longName.length + 1, typeflag: 'L' }),
    (() => {
      const c = Buffer.from(`${longName}\0`, 'utf8');
      const pad = (BLOCK_SIZE - (c.length % BLOCK_SIZE)) % BLOCK_SIZE;
      return Buffer.concat([c, Buffer.alloc(pad, 0)]);
    })(),
    tarHeader({ name: 'short', size: 0 }),
    Buffer.alloc(BLOCK_SIZE * 2, 0),
  ]);
  const { entries } = parseTar(buf);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, longName);
});

test('tar: base-256 编码的大数字被正确解析', () => {
  // base-256：字段首字节最高位为标志位，其余 11 字节是大端数值。
  // 1<<48 = 256^6 → 12 字节字段里落在下标 5（124+5=129）。
  const header = tarHeader({ name: 'a', size: 0 });
  for (let i = 124; i < 136; i++) header[i] = 0;
  header[124] = 0x80;
  header[129] = 0x01;
  // 重算校验和，避免产生无关的校验和警告
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;

  const { entries } = parseTar(Buffer.concat([header, Buffer.alloc(BLOCK_SIZE * 2, 0)]));
  // 注意：本 fixture 的 size 是人工设定的巨大值且没有对应数据体，
  // 因此解析器会报「截断」警告 —— 这是正确行为，这里只断言 size 的解析结果。
  assert.equal(entries[0].size, 256 ** 6);
});
