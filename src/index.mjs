// reproguard —— 构建产物不可复现性的差异归因器
//
// 公开入口。零运行时依赖，只用 Node 内置模块。

export { parseTar, verifyChecksum, parsePaxRecords, TYPE, BLOCK_SIZE } from './tar.mjs';
export { isGzip, isZlib, readGzipHeader, decompress } from './gzip.mjs';
export {
  DEFAULT_POLICY,
  POLICY_FIELDS,
  normalizePath,
  commonPrefix,
  stripPrefix,
  entryFingerprint,
  contentHash,
  quickHash,
  normalizeEntries,
  resolvePolicy,
} from './normalize.mjs';
export {
  RULES,
  RULE_BY_ID,
  RULE_IDS,
  LAYERS,
  CAUSE,
  SEVERITY,
  SEVERITY_ORDER,
} from './rules.mjs';
export {
  analyzeContentDiff,
  diffRanges,
  classifyFragment,
  classifyText,
  decodeFragment,
  looksLikePath,
  looksLikeUnixTimestamp,
} from './patterns.mjs';
export { attribute, readArchive, VERDICT, formatMode } from './attribute.mjs';
export { ADVICE, advise, ADVICE_IDS } from './advice.mjs';
export { renderReport, renderJson, renderSummaryLine } from './report.mjs';
export { run as runCli, parseArgs, exitCodeFor, USAGE } from './cli.mjs';
