// 归因引擎 —— 核心编排层
//
// 依赖：normalize / rules / patterns / tar / gzip
// 不被除 report / cli 外的模块依赖。
//
// 结论模型（两层，证据层优先）：
//   证据层 verdict：
//     REPRODUCIBLE   两份归档归一化后完全一致
//     DIFFERENT      存在差异，且能归因到已知成因
//     UNATTRIBUTED   存在差异，但归因不完整（部分差异无法定位成因）
//   差异层 findings：每条差异带 ruleId + cause + 证据
//
// 为什么要分层：把「不可复现」和「不可复现的原因未知」混成一个红，
// 会让开发者去修一个可能不存在的问题（与家族其他项目一致的口径）。

import { parseTar } from './tar.mjs';
import { decompress, readGzipHeader, isGzip } from './gzip.mjs';
import {
  DEFAULT_POLICY,
  resolvePolicy,
  normalizeEntries,
  entryFingerprint,
  stripPrefix,
  contentHash,
} from './normalize.mjs';
import { RULES, RULE_BY_ID, CAUSE, SEVERITY, LAYERS } from './rules.mjs';
import { analyzeContentDiff } from './patterns.mjs';

export const VERDICT = Object.freeze({
  REPRODUCIBLE: 'reproducible',
  DIFFERENT: 'different',
  UNATTRIBUTED: 'unattributed',
  /** 证据不足：归档无法解析出可比较的条目 */
  NO_DATA: 'no-data',
});

/**
 * 解析一份归档文件。
 *
 * @param {Buffer} buf 原始字节
 * @returns {{entries, warnings, encoding, gzipHeader, issues}}
 */
export function readArchive(buf) {
  const gzipHeader = isGzip(buf) ? readGzipHeader(buf) : null;
  const { data, encoding } = decompress(buf);
  const { entries, warnings, issues } = parseTar(data);
  return { entries, warnings, encoding, gzipHeader, issues };
}

/**
 * 比较两个归档并归因差异。
 *
 * @param {Buffer} bufA
 * @param {Buffer} bufB
 * @param {object} options { policy, compareContent, maxFindings }
 * @returns {{
 *   verdict: string,
 *   findings: Array,
 *   summary: object,
 *   policy: object
 * }}
 */
export function attribute(bufA, bufB, options = {}) {
  const policy = resolvePolicy(options.policy);
  const compareContent = options.compareContent !== false;
  const maxFindings = Number.isFinite(options.maxFindings) ? options.maxFindings : 200;

  const a = readArchive(bufA);
  const b = readArchive(bufB);

  const findings = [];
  const warnings = [...a.warnings.map((w) => `A: ${w}`), ...b.warnings.map((w) => `B: ${w}`)];

  // ---- 归档级：格式 ----
  if (a.encoding !== b.encoding) {
    findings.push(makeFinding('RG004', {
      message: `封装格式不同：A=${a.encoding}，B=${b.encoding}`,
      evidence: { aEncoding: a.encoding, bEncoding: b.encoding },
    }));
    return finalize(findings, warnings, policy, a, b, { maxFindings });
  }

  // ---- 证据充分性：解析不出条目、或归档不可信，就无从比较 ----
  //
  // 「空输入 = 真空通过」是最危险的失败模式（家族 Day 14 铁律）：
  // 归档损坏 / 格式不认识 / 被截断，若报成「可复现」，
  // CI 门禁就会在一个根本没比较完的归档上放行。
  //
  // 三种弃权情形：
  //   ① 解析出 0 个条目 —— 什么都没读到
  //   ② 归档被截断 —— 不知道缺失了什么
  //   ③ 校验和错误 —— 内容本身不可信
  const fatalIssues = [];
  if (a.issues.truncated) fatalIssues.push('A 被截断');
  if (b.issues.truncated) fatalIssues.push('B 被截断');
  if (a.issues.checksumErrors > 0) fatalIssues.push(`A 有 ${a.issues.checksumErrors} 处校验和错误`);
  if (b.issues.checksumErrors > 0) fatalIssues.push(`B 有 ${b.issues.checksumErrors} 处校验和错误`);

  if (a.entries.length === 0 || b.entries.length === 0 || fatalIssues.length > 0) {
    const emptySide = a.entries.length === 0 ? 'A' : 'B';
    const otherSide = emptySide === 'A' ? 'B' : 'A';
    const otherCount = emptySide === 'A' ? b.entries.length : a.entries.length;
    if (a.entries.length === 0) warnings.push('归档 A 解析出 0 个条目，无法比较');
    if (b.entries.length === 0) warnings.push('归档 B 解析出 0 个条目，无法比较');
    if (fatalIssues.length > 0) {
      warnings.push(`归档内容不可信（${fatalIssues.join('，')}），已弃权`);
    }
    return finalize(findings, warnings, policy, a, b, {
      maxFindings,
      summary: {
        entriesA: a.entries.length,
        entriesB: b.entries.length,
        contentCompared: 0,
        contentDiffering: 0,
        emptySide: a.entries.length === 0 && b.entries.length === 0
          ? 'both'
          : (a.entries.length === 0 ? 'A' : 'B'),
        fatalIssues,
      },
    });
  }

  // ---- 归档级：gzip 头部 ----
  if (!policy.ignoreGzipHeader) {
    const gz = compareGzipHeader(a.gzipHeader, b.gzipHeader);
    if (gz) findings.push(gz);
  }

  // ---- 条目集合 ----
  const normA = normalizeEntries(a.entries, policy);
  const normB = normalizeEntries(b.entries, policy);

  // 前缀不同 → 单独归因（RG025），但两边都要用**各自**的前缀剥离
  const prefixFindings = comparePrefix(normA.prefix, normB.prefix);
  findings.push(...prefixFindings);

  const mapA = new Map();
  for (const e of normA.entries) mapA.set(e.normalizedName, e);
  const mapB = new Map();
  for (const e of normB.entries) mapB.set(e.normalizedName, e);

  // ---- 条目级 ----
  const namesA = [...mapA.keys()];
  const namesB = [...mapB.keys()];
  const allNames = [...new Set([...namesA, ...namesB])].sort();

  let contentCompared = 0;
  let contentDiffering = 0;

  for (const name of allNames) {
    const ea = mapA.get(name);
    const eb = mapB.get(name);

    if (!ea) {
      findings.push(makeFinding('RG001', {
        path: name,
        message: `条目只存在于 B：${name}`,
        evidence: { presentIn: 'B' },
      }));
      continue;
    }
    if (!eb) {
      findings.push(makeFinding('RG001', {
        path: name,
        message: `条目只存在于 A：${name}`,
        evidence: { presentIn: 'A' },
      }));
      continue;
    }

    // 元数据
    findings.push(...compareMetadata(ea, eb, policy));

    // 内容
    if (compareContent && ea.type === 'file' && eb.type === 'file') {
      contentCompared++;
      const hashA = contentHash(ea);
      const hashB = contentHash(eb);
      if (hashA !== hashB) {
        contentDiffering++;
        findings.push(...attributeContent(ea, eb));
      }
    }
  }

  // ---- 顺序 ----
  if (!policy.ignoreOrder) {
    const orderFinding = compareOrder(normA.entries, normB.entries);
    if (orderFinding) findings.push(orderFinding);
  }

  const summary = {
    entriesA: normA.entries.length,
    entriesB: normB.entries.length,
    contentCompared,
    contentDiffering,
    prefixA: normA.prefix,
    prefixB: normB.prefix,
  };

  return finalize(findings, warnings, policy, a, b, { maxFindings, summary });
}

/**
 * 条目级元数据差异 → 归因。
 */
function compareMetadata(ea, eb, policy) {
  const out = [];

  if (!policy.ignoreMtime && ea.mtime !== eb.mtime) {
    out.push(makeFinding('RG021', {
      path: ea.normalizedName,
      message: `mtime 不同：${ea.mtime} vs ${eb.mtime}`,
      evidence: { a: ea.mtime, b: eb.mtime },
    }));
  }
  if (!policy.ignoreOwner && (ea.uid !== eb.uid || ea.gid !== eb.gid)) {
    out.push(makeFinding('RG022', {
      path: ea.normalizedName,
      message: `uid/gid 不同：${ea.uid}:${ea.gid} vs ${eb.uid}:${eb.gid}`,
      evidence: { a: [ea.uid, ea.gid], b: [eb.uid, eb.gid] },
    }));
  }
  if (!policy.ignoreOwnerName && (ea.uname !== eb.uname || ea.gname !== eb.gname)) {
    out.push(makeFinding('RG023', {
      path: ea.normalizedName,
      message: `uname/gname 不同：${ea.uname}:${ea.gname} vs ${eb.uname}:${eb.gname}`,
      evidence: { a: [ea.uname, ea.gname], b: [eb.uname, eb.gname] },
    }));
  }
  if (!policy.ignoreMode && ea.mode !== eb.mode) {
    out.push(makeFinding('RG024', {
      path: ea.normalizedName,
      message: `mode 不同：${formatMode(ea.mode)} vs ${formatMode(eb.mode)}`,
      evidence: { a: ea.mode, b: eb.mode },
    }));
  }

  return out;
}

/**
 * 内容差异 → 字节级归因。
 *
 * 归因路径：
 *   1. 定位差异片段
 *   2. 每个片段做模式识别
 *   3. 按主导模式选出 ruleId
 */
function attributeContent(ea, eb) {
  const analysis = analyzeContentDiff(ea.data, eb.data);
  const out = [];

  const ruleIdByPattern = {
    path: 'RG031',
    timestamp: 'RG032',
    random: 'RG033',
    version: 'RG034',
    whitespace: 'RG035',
  };

  if (analysis.dominant) {
    const ruleId = ruleIdByPattern[analysis.dominant];
    const rule = RULE_BY_ID[ruleId];
    const matched = analysis.patterns.filter((p) => p.pattern === analysis.dominant);
    out.push(makeFinding(ruleId, {
      path: ea.normalizedName,
      message: `内容差异归因为「${rule.title}」：${matched[0].detail}`,
      evidence: {
        pattern: analysis.dominant,
        confidence: analysis.dominantConfidence,
        diffRuns: analysis.ranges.length,
        firstOffset: matched[0].offset,
        excerpt: matched[0].excerpt,
        // 逐处差异明细（最多 8 处）—— --content-detail 用它展开
        runs: analysis.patterns.slice(0, 8).map((p) => ({
          offset: p.offset,
          length: p.length,
          pattern: p.pattern,
          excerpt: p.excerpt,
        })),
      },
    }));
    return out;
  }

  // 无主导模式 → RG035（内容差异无法定位）
  const first = analysis.patterns[0];
  out.push(makeFinding('RG035', {
    path: ea.normalizedName,
    message: `内容不同但无法定位到已知模式（${analysis.ranges.length} 处差异）`,
    evidence: {
      pattern: null,
      confidence: 'none',
      diffRuns: analysis.ranges.length,
      firstOffset: first ? first.offset : null,
      excerpt: first ? first.excerpt : null,
      runs: analysis.patterns.slice(0, 8).map((p) => ({
        offset: p.offset,
        length: p.length,
        pattern: p.pattern,
        excerpt: p.excerpt,
      })),
    },
  }));
  return out;
}

/**
 * 顺序比较：集合相同但排列不同 → RG002。
 *
 * 基准必须是**归档里的原始顺序**（originalIndex），
 * 不能用归一化后按名字排序的顺序 —— 拿分析产物当基准等于拿答案对答案，
 * 会让顺序差异永远检测不到。
 */
function compareOrder(entriesA, entriesB) {
  const namesA = entriesA
    .slice()
    .sort((x, y) => x.originalIndex - y.originalIndex)
    .map((e) => e.normalizedName);
  const namesB = entriesB
    .slice()
    .sort((x, y) => x.originalIndex - y.originalIndex)
    .map((e) => e.normalizedName);
  if (namesA.length !== namesB.length) return null;
  let firstDiff = -1;
  for (let i = 0; i < namesA.length; i++) {
    if (namesA[i] !== namesB[i]) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1) return null;
  return makeFinding('RG002', {
    message: `条目顺序不同：第 ${firstDiff + 1} 位 A=${namesA[firstDiff]}，B=${namesB[firstDiff]}`,
    evidence: {
      firstDivergentIndex: firstDiff,
      aOrder: namesA.slice(Math.max(0, firstDiff - 2), firstDiff + 3),
      bOrder: namesB.slice(Math.max(0, firstDiff - 2), firstDiff + 3),
    },
  });
}

/**
 * 路径前缀比较：两侧剥掉各自前缀后能对上，但前缀本身不同 → RG025。
 */
function comparePrefix(prefixA, prefixB) {
  if (prefixA === prefixB) return [];
  if (!prefixA && !prefixB) return [];
  return [makeFinding('RG025', {
    message: `顶层路径前缀不同：A="${prefixA}"，B="${prefixB}"`,
    evidence: { prefixA, prefixB },
  })];
}

/**
 * gzip 头部比较。
 */
function compareGzipHeader(headerA, headerB) {
  if (!headerA || !headerB) return null;
  const diffs = [];
  if (headerA.mtime !== headerB.mtime) {
    diffs.push({ field: 'mtime', a: headerA.mtime, b: headerB.mtime });
  }
  if (headerA.os !== headerB.os) {
    diffs.push({ field: 'os', a: headerA.os, b: headerB.os });
  }
  if (headerA.xfl !== headerB.xfl) {
    diffs.push({ field: 'xfl', a: headerA.xfl, b: headerB.xfl });
  }
  if (diffs.length === 0) return null;
  return makeFinding('RG003', {
    message: `gzip 头差异：${diffs.map((d) => `${d.field} ${d.a}→${d.b}`).join('，')}`,
    evidence: { diffs },
  });
}

/** 组装一条 finding */
function makeFinding(ruleId, extra) {
  const rule = RULE_BY_ID[ruleId];
  if (!rule) {
    // 规则码不存在 = 代码错，必须炸出来，不能静默生成无归属的结论
    throw new Error(`未知 ruleId: ${ruleId}`);
  }
  return {
    ruleId,
    layer: rule.kind,
    cause: rule.cause,
    severity: rule.severity,
    fixable: rule.fixable,
    title: rule.title,
    detail: rule.detail,
    ...extra,
  };
}

/**
 * 收尾：排序、截断、判定 verdict。
 */
function finalize(findings, warnings, policy, archiveA, archiveB, extra = {}) {
  const severityRank = { blocking: 0, warning: 1, info: 2 };
  const layerRank = { archive: 0, metadata: 1, content: 2 };
  findings.sort((x, y) => {
    const s = severityRank[x.severity] - severityRank[y.severity];
    if (s !== 0) return s;
    const l = layerRank[x.layer] - layerRank[y.layer];
    if (l !== 0) return l;
    const r = x.ruleId.localeCompare(y.ruleId);
    if (r !== 0) return r;
    return (x.path || '').localeCompare(y.path || '');
  });

  const maxFindings = extra.maxFindings ?? 200;
  const truncated = findings.length > maxFindings;
  const kept = truncated ? findings.slice(0, maxFindings) : findings;

  // verdict 判定
  let verdict;
  const summary0 = extra.summary || {};
  if (summary0.emptySide) {
    // 证据不足：无法比较 → 弃权，不能报「可复现」
    verdict = VERDICT.NO_DATA;
  } else if (kept.length === 0) {
    verdict = VERDICT.REPRODUCIBLE;
  } else {
    // 归因完整性：所有 finding 都有具体 cause 且 cause != content-unknown
    const unattributed = kept.filter((f) => f.cause === CAUSE.CONTENT_UNKNOWN);
    verdict = unattributed.length === 0 ? VERDICT.DIFFERENT : VERDICT.UNATTRIBUTED;
  }

  const byCause = new Map();
  for (const f of kept) {
    byCause.set(f.cause, (byCause.get(f.cause) || 0) + 1);
  }
  const bySeverity = new Map();
  for (const f of kept) {
    bySeverity.set(f.severity, (bySeverity.get(f.severity) || 0) + 1);
  }

  const summary = {
    ...(extra.summary || {}),
    findings: kept.length,
    truncated,
    byCause: Object.fromEntries([...byCause.entries()].sort()),
    bySeverity: Object.fromEntries([...bySeverity.entries()].sort()),
    warnings: warnings.length,
  };

  return {
    verdict,
    findings: kept,
    summary,
    warnings,
    policy,
    archives: {
      a: { encoding: archiveA.encoding, entries: archiveA.entries.length },
      b: { encoding: archiveB.encoding, entries: archiveB.entries.length },
    },
  };
}

/** mode 转八进制字符串 */
export function formatMode(mode) {
  return `0${(mode & 0o7777).toString(8).padStart(4, '0')}`;
}

/** 条目指纹（对外暴露，供调用方复算） */
export { entryFingerprint, stripPrefix };
export { RULES, RULE_BY_ID, CAUSE, SEVERITY, LAYERS, DEFAULT_POLICY };
