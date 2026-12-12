#!/usr/bin/env node
// 并发稳定性压测：4 并发 × 3 轮，零偶发失败才算通过。
//
// 为什么需要：单进程跑绿不代表并发跑绿。共享可变状态、临时文件竞争、
// 模块级缓存污染都只在并发下暴露。

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const ROUNDS = 3;
const CONCURRENCY = 4;

async function one(round, slot) {
  const started = Date.now();
  try {
    const { stdout } = await run('node', ['--test'], { cwd: root, timeout: 300000 });
    const m = stdout.match(/^# pass (\d+)/m);
    const f = stdout.match(/^# fail (\d+)/m);
    return {
      round, slot,
      ok: m && f && Number(f[1]) === 0,
      pass: m ? Number(m[1]) : 0,
      fail: f ? Number(f[1]) : -1,
      ms: Date.now() - started,
    };
  } catch (err) {
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    const m = out.match(/^# pass (\d+)/m);
    const f = out.match(/^# fail (\d+)/m);
    return {
      round, slot,
      ok: false,
      pass: m ? Number(m[1]) : 0,
      fail: f ? Number(f[1]) : -1,
      ms: Date.now() - started,
      error: (err.message || '').slice(0, 120),
    };
  }
}

const results = [];
for (let r = 1; r <= ROUNDS; r++) {
  const batch = Array.from({ length: CONCURRENCY }, (_, i) => one(r, i + 1));
  const settled = await Promise.all(batch);
  results.push(...settled);
  const bad = settled.filter((x) => !x.ok);
  const passSet = new Set(settled.map((x) => x.pass));
  console.log(
    `第 ${r} 轮：${settled.length - bad.length}/${settled.length} 通过` +
    `，用例数 ${[...passSet].join('/')}` +
    (bad.length ? `，失败 ${bad.length}` : ''),
  );
}

const failed = results.filter((x) => !x.ok);
const passCounts = new Set(results.map((x) => x.pass));
const msList = results.map((x) => x.ms);

console.log('');
console.log(`总计 ${results.length} 次运行，失败 ${failed.length} 次`);
console.log(`单次用例数集合：${[...passCounts].join(', ')}（必须只有 1 个值，否则说明有并发状态污染）`);
console.log(`单次耗时：最快 ${Math.min(...msList)}ms，最慢 ${Math.max(...msList)}ms`);

if (failed.length > 0) {
  console.error('\n失败明细：');
  for (const f of failed) console.error(`  第 ${f.round} 轮 slot ${f.slot}：${f.error || `fail=${f.fail}`}`);
  process.exitCode = 1;
} else if (passCounts.size !== 1) {
  console.error('\n用例数不一致 —— 并发下存在状态污染');
  process.exitCode = 1;
} else {
  console.log('\n并发压测通过');
}
