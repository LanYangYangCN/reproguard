// CLI —— 依赖 attribute / report / rules
//
// 退出码语义（分层，与家族其他项目一致）：
//   0  可复现（归一化后无差异）
//   1  发现不可复现差异（且已归因）
//   2  用法错误 / 输入不可读
//   3  存在差异但归因不完整（证据不足，不当作"确定不可复现"）
//
// 为什么单独设 3：把"确实不同"和"不同但不知道为什么不同"混成一个红，
// 会让开发者去修一个可能不存在的问题。

import { readFileSync, existsSync } from 'node:fs';
import { attribute, VERDICT } from './attribute.mjs';
import { renderReport, renderJson, renderSummaryLine } from './report.mjs';
import { RULES, RULE_BY_ID, CAUSE } from './rules.mjs';
import { advise, ADVICE_IDS } from './advice.mjs';
import { POLICY_FIELDS, DEFAULT_POLICY } from './normalize.mjs';

export const USAGE = `reproguard —— 构建产物不可复现性的差异归因器

用法：
  reproguard diff <A.tar> <B.tar> [选项]      比较两份归档并归因差异
  reproguard rules                          列出全部归因规则码
  reproguard advice                         列出全部修复建议码
  reproguard policy                         列出归一化策略字段与默认值

选项（diff）：
  --json                    输出 JSON 报告
  --summary                 只输出一行摘要
  --content-detail          在报告里展开每处差异的字节偏移与摘录
  --no-content               跳过内容比较（只看条目集合与元数据）
  --ignore-mtime            忽略 mtime 差异
  --ignore-owner            忽略 uid/gid 差异
  --ignore-owner-name       忽略 uname/gname 差异
  --ignore-mode             忽略 mode 差异
  --ignore-order            忽略条目顺序差异
  --no-strip-prefix         不剥离公共路径前缀
  --check-gzip-header       比较 gzip 头部参数（默认忽略）
  --max-findings <n>        最多输出多少条差异（默认 200）
  -h, --help                显示本帮助

退出码：
  0  可复现
  1  发现不可复现差异
  2  用法错误
  3  存在差异但归因不完整
`;

/**
 * 解析命令行参数。
 *
 * 注意：命令行值一律是字符串，所以数值参数必须显式转换，
 * 不能依赖 Number.isFinite 直接判断（Day 9 踩过的坑）。
 */
export function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        args.flags[token.slice(2, eq)] = token.slice(eq + 1);
        continue;
      }
      const name = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        args.flags[name] = next;
        i++;
      } else {
        args.flags[name] = true;
      }
    } else if (token === '-h') {
      args.flags.help = true;
    } else {
      args._.push(token);
    }
  }
  return args;
}

/** 布尔标志读取 */
function boolFlag(flags, name, fallback = false) {
  if (!Object.prototype.hasOwnProperty.call(flags, name)) return fallback;
  const v = flags[name];
  if (v === true || v === 'true') return true;
  if (v === 'false') return false;
  return Boolean(v);
}

/** 整数参数读取（命令行值是字符串，必须显式转换） */
function intFlag(flags, name, fallback) {
  if (!Object.prototype.hasOwnProperty.call(flags, name)) return fallback;
  const raw = flags[name];
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`--${name} 需要一个整数，收到：${raw}`);
  }
  return parsed;
}

/** 从 flags 构造归一化策略 */
export function policyFromFlags(flags) {
  const policy = { ...DEFAULT_POLICY };
  if (boolFlag(flags, 'ignore-mtime')) policy.ignoreMtime = true;
  if (boolFlag(flags, 'no-ignore-mtime')) policy.ignoreMtime = false;
  if (boolFlag(flags, 'ignore-owner')) policy.ignoreOwner = true;
  if (boolFlag(flags, 'no-ignore-owner')) policy.ignoreOwner = false;
  if (boolFlag(flags, 'ignore-owner-name')) policy.ignoreOwnerName = true;
  if (boolFlag(flags, 'no-ignore-owner-name')) policy.ignoreOwnerName = false;
  if (boolFlag(flags, 'ignore-mode')) policy.ignoreMode = true;
  if (boolFlag(flags, 'no-ignore-mode')) policy.ignoreMode = false;
  if (boolFlag(flags, 'ignore-order')) policy.ignoreOrder = true;
  if (boolFlag(flags, 'no-ignore-order')) policy.ignoreOrder = false;
  if (boolFlag(flags, 'no-strip-prefix')) policy.stripCommonPrefix = false;
  if (boolFlag(flags, 'check-gzip-header')) policy.ignoreGzipHeader = false;
  return policy;
}

/** 读取归档文件字节 */
function readArchiveFile(path) {
  if (!existsSync(path)) {
    throw new Error(`文件不存在：${path}`);
  }
  return readFileSync(path);
}

/**
 * 主入口。
 *
 * @param {string[]} argv
 * @param {{write?: (text: string) => void}} io
 * @returns {number} 退出码
 */
export function run(argv, io = {}) {
  const write = io.write || ((t) => process.stdout.write(t));
  const args = parseArgs(argv);

  if (args.flags.help || args._.length === 0) {
    write(USAGE);
    return args.flags.help ? 0 : 2;
  }

  const command = args._[0];

  try {
    switch (command) {
      case 'diff':
        return runDiff(args, write);
      case 'rules':
        return runRules(write);
      case 'advice':
        return runAdvice(write);
      case 'policy':
        return runPolicy(write);
      default:
        write(`未知子命令：${command}\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    write(`错误：${err.message}\n`);
    return 2;
  }
}

/** diff 子命令 */
function runDiff(args, write) {
  const files = args._.slice(1);
  if (files.length !== 2) {
    write('用法：reproguard diff <A.tar> <B.tar>\n');
    return 2;
  }

  const bufA = readArchiveFile(files[0]);
  const bufB = readArchiveFile(files[1]);

  const policy = policyFromFlags(args.flags);
  const result = attribute(bufA, bufB, {
    policy,
    compareContent: !boolFlag(args.flags, 'no-content'),
    maxFindings: intFlag(args.flags, 'max-findings', 200),
  });

  if (boolFlag(args.flags, 'json')) {
    write(`${renderJson(result, { detail: !boolFlag(args.flags, 'summary') })}\n`);
  } else if (boolFlag(args.flags, 'summary')) {
    write(`${renderSummaryLine(result)}\n`);
  } else {
    write(`${renderReport(result, { detail: boolFlag(args.flags, 'content-detail') })}\n`);
  }

  return exitCodeFor(result.verdict);
}

/** 由 verdict 推导退出码 */
export function exitCodeFor(verdict) {
  switch (verdict) {
    case VERDICT.REPRODUCIBLE:
      return 0;
    case VERDICT.DIFFERENT:
      return 1;
    case VERDICT.UNATTRIBUTED:
      return 3;
    case VERDICT.NO_DATA:
      // 证据不足：弃权，不是「通过」。空输入真空通过是最危险的失败模式。
      return 3;
    default:
      // 未知 verdict 不能当成"通过"—— 这是最危险的默认值
      return 2;
  }
}

/** rules 子命令 */
function runRules(write) {
  write('# 归因规则码\n\n');
  write('| ruleId | 层 | 成因 | 严重度 | 标题 |');
  write('\n| --- | --- | --- | --- | --- |\n');
  for (const r of RULES) {
    write(`| ${r.id} | ${r.kind} | ${r.cause} | ${r.severity} | ${r.title} |\n`);
  }
  write(`\n共 ${RULES.length} 条。\n`);
  return 0;
}

/** advice 子命令 */
function runAdvice(write) {
  write('# 修复建议码\n\n');
  const list = advise(
    RULES.map((r) => ({ cause: r.cause })),
  );
  write('| adviceId | 成因 | 标题 | 动作 |');
  write('\n| --- | --- | --- | --- |\n');
  for (const a of list) {
    write(`| ${a.adviceId} | ${a.cause} | ${a.title} | \`${a.action}\` |\n`);
  }
  write(`\n共 ${ADVICE_IDS.length} 条。\n`);
  return 0;
}

/** policy 子命令 */
function runPolicy(write) {
  write('# 归一化策略\n\n');
  write('| 字段 | 默认值 | 含义 |');
  write('\n| --- | --- | --- | --- |\n');
  const meaning = {
    ignoreMtime: '忽略 mtime 差异',
    ignoreOwner: '忽略 uid/gid 差异',
    ignoreOwnerName: '忽略 uname/gname 差异',
    ignoreMode: '忽略 mode 差异',
    ignoreOrder: '忽略条目顺序差异',
    stripCommonPrefix: '剥离公共路径前缀',
    normalizePathSeparators: '归一化路径分隔符',
    ignoreGzipHeader: '忽略 gzip 头部差异',
  };
  for (const f of POLICY_FIELDS) {
    write(`| ${f} | ${DEFAULT_POLICY[f]} | ${meaning[f] || ''} |\n`);
  }
  write(`\n共 ${POLICY_FIELDS.length} 个字段。\n`);
  return 0;
}

export { VERDICT, RULES, RULE_BY_ID, CAUSE };
