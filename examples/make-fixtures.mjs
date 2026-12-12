// 生成 demo 与测试用的归档夹具
//
// 用法：node examples/make-fixtures.mjs
// 产物：examples/fixtures/*.tar 与 *.tar.gz
//
// 每个夹具对应一类典型的不可复现成因。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTar, makeGz } from './tar-writer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'fixtures');
mkdirSync(outDir, { recursive: true });

/** 写出一个夹具 */
function emit(name, buf) {
  const path = join(outDir, name);
  writeFileSync(path, buf);
  console.log(`${name}  ${buf.length} bytes`);
}

// ---- 1. 完全一致：应判为可复现 ----
const identical = makeTar([
  { name: 'pkg/', typeflag: '5', mode: 0o755, mtime: 1700000000 },
  { name: 'pkg/README.md', content: '# hello\n', mode: 0o644, mtime: 1700000000 },
  { name: 'pkg/bin/app', content: 'ELF-ish binary\n', mode: 0o755, mtime: 1700000000 },
]);
emit('identical.tar', identical);
emit('identical-copy.tar', identical);

// ---- 2. mtime 未固定：应归因到 RG021 ----
const stampA = makeTar([
  { name: 'pkg/', typeflag: '5', mode: 0o755, mtime: 1700000000 },
  { name: 'pkg/app.js', content: 'console.log(1)\n', mode: 0o644, mtime: 1700000000 },
]);
const stampB = makeTar([
  { name: 'pkg/', typeflag: '5', mode: 0o755, mtime: 1750000000 },
  { name: 'pkg/app.js', content: 'console.log(1)\n', mode: 0o644, mtime: 1750000000 },
]);
emit('mtime-a.tar', stampA);
emit('mtime-b.tar', stampB);

// ---- 3. 顺序不稳定：应归因到 RG002 ----
const orderA = makeTar([
  { name: 'a.txt', content: 'A', mtime: 1700000000 },
  { name: 'b.txt', content: 'B', mtime: 1700000000 },
  { name: 'c.txt', content: 'C', mtime: 1700000000 },
]);
const orderB = makeTar([
  { name: 'c.txt', content: 'C', mtime: 1700000000 },
  { name: 'a.txt', content: 'A', mtime: 1700000000 },
  { name: 'b.txt', content: 'B', mtime: 1700000000 },
]);
emit('order-a.tar', orderA);
emit('order-b.tar', orderB);

// ---- 4. 内容嵌入构建机路径：应归因到 RG031 ----
const pathA = makeTar([
  { name: 'config.json', content: '{\n  "root": "/home/alice/work/project/src"\n}\n', mtime: 1700000000 },
]);
const pathB = makeTar([
  { name: 'config.json', content: '{\n  "root": "/home/bob/work/project/src"\n}\n', mtime: 1700000000 },
]);
emit('abs-path-a.tar', pathA);
emit('abs-path-b.tar', pathB);

// ---- 5. 内容嵌入构建时间：应归因到 RG032 ----
const timeA = makeTar([
  { name: 'build-info.txt', content: 'built at 1700000000 by builder\n', mtime: 1700000000 },
]);
const timeB = makeTar([
  { name: 'build-info.txt', content: 'built at 1700000123 by builder\n', mtime: 1700000000 },
]);
emit('embed-time-a.tar', timeA);
emit('embed-time-b.tar', timeB);

// ---- 6. 混入多种成因：一次看全 ----
const mixedA = makeTar([
  { name: 'proj-1.0/', typeflag: '5', mode: 0o755, mtime: 1700000000 },
  { name: 'proj-1.0/app', content: 'bin', mode: 0o755, mtime: 1700000000, uid: 0, gid: 0 },
  { name: 'proj-1.0/meta.json', content: '{\n  "id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301"\n}\n', mode: 0o644, mtime: 1700000000 },
]);
const mixedB = makeTar([
  { name: 'proj-2.0/', typeflag: '5', mode: 0o755, mtime: 1750000000 },
  { name: 'proj-2.0/meta.json', content: '{\n  "id": "9c858901-8a57-4791-81fe-4c455b099bc9"\n}\n', mode: 0o644, mtime: 1750000000 },
  { name: 'proj-2.0/app', content: 'bin', mode: 0o755, mtime: 1750000000, uid: 0, gid: 0 },
]);
emit('mixed-a.tar', mixedA);
emit('mixed-b.tar', mixedB);

// ---- 7. gzip 封装：内容一致，仅封装参数不同 ----
const gzTar = makeTar([
  { name: 'pkg/app.js', content: 'console.log(1)\n', mtime: 1700000000 },
]);
emit('gzip-a.tar.gz', makeGz(gzTar, { mtime: 1700000000, os: 3 }));
emit('gzip-b.tar.gz', makeGz(gzTar, { mtime: 1750000000, os: 3 }));

// ---- 8. 非归档输入：应弃权而不是判"可复现" ----
emit('not-an-archive.bin', Buffer.from('this is definitely not a tar archive\n'));

console.log(`\n夹具已写入 ${outDir}`);
