#!/usr/bin/env node
// reproguard CLI 入口
//
// 退出码用 process.exitCode 而不是 process.exit()：
// 管道场景下 process.exit() 可能丢掉尚未 flush 的 stdout
// （家族 Day 4 踩过的坑）。

import { run } from '../src/cli.mjs';

process.exitCode = run(process.argv.slice(2));
