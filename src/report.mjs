// 报告渲染 —— 依赖 rules / advice
//
// 只负责把归因结果渲染成人读得懂的文本。
// 不做判断，不产生新的结论。

import { RULES, RULE_BY_ID, SEVERITY, SEVERITY_ORDER } from './rules.mjs';
import { advise } from './advice.mjs';

const SEVERITY_LABEL = {
  [SEVERITY.BLOCKING]: '阻断',
  [SEVERITY.WARNING]: '警告',
  [SEVERITY.INFO]: '提示',
};

/**
 * 渲染文本报告。
 *
 * @param {object} result attribute() 的返回值
 * @param {object} options { detail, maxAdvice }
 */
export function renderReport(result, options = {}) {
  const detail = options.detail !== false;
  const lines = [];

  const verdictLabel = {
    reproducible: '可复现（归一化后完全一致）',
    different: '不可复现（差异已归因）',
    unattributed: '不可复现（部分差异无法归因）',
    'no-data': '证据不足（归档无法解析出可比较的条目，已弃权）',
  }[result.verdict];

  lines.push('# reproguard 归因报告');
  lines.push('');
  lines.push(`结论：${verdictLabel}`);
  lines.push('');
  lines.push(`归档 A：${result.archives.a.entries} 个条目，封装 ${result.archives.a.encoding}`);
  lines.push(`归档 B：${result.archives.b.entries} 个条目，封装 ${result.archives.b.encoding}`);
  lines.push(`差异条数：${result.summary.findings}${result.summary.truncated ? '（已截断）' : ''}`);
  lines.push('');

  if (result.findings.length === 0) {
    if (result.verdict === 'no-data') {
      // 不能说「未发现差异」—— 那会被读成「可复现」。
      // 这里的真相是「什么都没比较」。
      lines.push('**未进行比较**：至少一侧归档无法解析出条目，无法判断是否可复现。');
      lines.push('');
      lines.push('这不是「可复现」的结论。请检查输入是否为有效的 tar / tar.gz 归档，');
      lines.push('以及归档是否完整（未被截断、校验和正确）。');
      if (result.warnings.length > 0) {
        lines.push('');
        lines.push('解析警告：');
        for (const w of result.warnings) lines.push(`- ${w}`);
      }
      return lines.join('\n');
    }
    lines.push('未发现差异。');
    return lines.join('\n');
  }

  // 按成因汇总
  lines.push('## 差异归因汇总');
  lines.push('');
  lines.push('| 成因 | 条数 | 说明 |');
  lines.push('| --- | ---: | --- |');
  for (const [cause, count] of Object.entries(result.summary.byCause)) {
    const rule = RULES.find((r) => r.cause === cause);
    lines.push(`| ${cause} | ${count} | ${rule ? rule.title : '—'} |`);
  }
  lines.push('');

  // 按严重度汇总
  lines.push('## 严重度分布');
  lines.push('');
  for (const sev of SEVERITY_ORDER) {
    const count = result.summary.bySeverity[sev] || 0;
    lines.push(`- ${SEVERITY_LABEL[sev]}（${sev}）：${count}`);
  }
  lines.push('');

  // 逐条明细
  lines.push('## 差异明细');
  lines.push('');
  for (const f of result.findings) {
    const rule = RULE_BY_ID[f.ruleId];
    lines.push(`### ${f.ruleId} ${rule.title}`);
    lines.push('');
    lines.push(`- 层级：${f.layer}｜严重度：${SEVERITY_LABEL[f.severity]}（${f.severity}）｜成因：${f.cause}`);
    if (f.path) lines.push(`- 条目：${f.path}`);
    lines.push(`- 现象：${f.message}`);
    lines.push(`- 含义：${rule.detail}`);
    if (detail && f.evidence) {
      const ev = f.evidence;
      const bits = [];
      if (ev.pattern) bits.push(`pattern=${ev.pattern}`);
      if (ev.confidence) bits.push(`confidence=${ev.confidence}`);
      if (ev.diffRuns !== undefined) bits.push(`diffRuns=${ev.diffRuns}`);
      if (ev.firstOffset !== undefined && ev.firstOffset !== null) bits.push(`firstOffset=${ev.firstOffset}`);
      if (ev.excerpt) bits.push(`excerpt=${JSON.stringify(ev.excerpt)}`);
      if (bits.length) lines.push(`- 证据：${bits.join('，')}`);
    }
    // --content-detail：展开逐处差异的字节偏移与摘录
    if (options.contentDetail && Array.isArray(f.evidence?.runs) && f.evidence.runs.length > 0) {
      lines.push('- 逐处差异：');
      for (const run of f.evidence.runs) {
        const desc = run.excerpt ? JSON.stringify(run.excerpt) : '（非文本片段）';
        lines.push(`  - offset=${run.offset} length=${run.length} pattern=${run.pattern ?? 'none'} ${desc}`);
      }
    }
    lines.push('');
  }

  // 修复建议
  const adviceList = advise(result.findings);
  if (adviceList.length > 0) {
    lines.push('## 修复建议');
    lines.push('');
    for (const a of adviceList) {
      lines.push(`### ${a.adviceId} ${a.title}`);
      lines.push('');
      lines.push(`- 命中 ${a.matched} 处差异（成因 ${a.cause}）`);
      lines.push(`- 建议动作：`);
      lines.push('');
      lines.push('```bash');
      lines.push(a.action);
      lines.push('```');
      lines.push('');
      lines.push(`- 说明：${a.detail}`);
      if (a.samplePaths.length) {
        lines.push(`- 示例条目：${a.samplePaths.map((p) => `\`${p}\``).join('、')}`);
      }
      lines.push('');
    }
  }

  if (result.warnings.length > 0) {
    lines.push('## 解析警告');
    lines.push('');
    for (const w of result.warnings) lines.push(`- ${w}`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * 渲染 JSON 报告。
 */
export function renderJson(result, options = {}) {
  const detail = options.detail !== false;
  const adviceList = advise(result.findings);
  const payload = {
    verdict: result.verdict,
    summary: result.summary,
    archives: result.archives,
    findings: result.findings.map((f) => {
      const base = {
        ruleId: f.ruleId,
        layer: f.layer,
        cause: f.cause,
        severity: f.severity,
        fixable: f.fixable,
        title: f.title,
        message: f.message,
      };
      if (f.path) base.path = f.path;
      if (detail && f.evidence) base.evidence = f.evidence;
      return base;
    }),
    advice: adviceList.map((a) => ({
      adviceId: a.adviceId,
      cause: a.cause,
      title: a.title,
      action: a.action,
      detail: a.detail,
      tools: a.tools,
      matched: a.matched,
      samplePaths: a.samplePaths,
    })),
    warnings: result.warnings,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * 渲染紧凑的一行摘要（CI 日志用）。
 */
export function renderSummaryLine(result) {
  const s = result.summary;
  const causes = Object.entries(s.byCause)
    .map(([k, v]) => `${k}×${v}`)
    .join(' ');
  return `[reproguard] verdict=${result.verdict} findings=${s.findings} ${causes}`.trim();
}
