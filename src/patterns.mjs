// 内容模式识别 —— 纯叶子模块（零内部 import）
//
// 把「两个文件内容不同」这个观察，变成「内容里第 N 字节处是一个 unix 时间戳」
// 这样可执行的归因。
//
// 核心方法：定位差异字节区间，然后在区间内做模式匹配。
// 不用「整文件正则扫描」—— 那会在两个文件都含同一模式时误报。

/** 差异片段的最小长度（短于此不认为是有效片段） */
export const MIN_DIFF_RUN = 1;

/**
 * 硬分隔符：出现这些字符即认为 token 边界。
 *
 * 刻意**不包含** '/' '.' '-' '_' ':' —— 它们都是常见 token 的合法组成部分
 * （路径 / 版本号 / UUID / ISO 时间）。若把它们当分隔符，
 * "/home/alice/proj/src" 会被切成 "/alice/proj"，"2024-01-01T00:00:00Z"
 * 会被切成 "2024-01-01T00"，模式就再也匹配不上。
 */
const HARD_SEPARATORS = new Set([
  0x00, 0x09, 0x0a, 0x0d, 0x20, // \0 \t \n \r 空格
  0x22, 0x27, 0x28, 0x29, // " ' ( )
  0x3c, 0x3e, 0x5b, 0x5d, // < > [ ]
  0x7b, 0x7d, // { }
  0x3b, 0x2c, // ; ,
  0x3d, // =
]);

/** token 字符（用于策略 B：扩展到非 token 字符为止） */
function isTokenChar(byte) {
  return (
    (byte >= 0x30 && byte <= 0x39) || // 0-9
    (byte >= 0x41 && byte <= 0x5a) || // A-Z
    (byte >= 0x61 && byte <= 0x7a) || // a-z
    byte === 0x2f || byte === 0x2e || byte === 0x2d || // / . -
    byte === 0x5f || byte === 0x3a // _ :
  );
}

/**
 * 把差异区段向两侧扩展到 token 边界。
 *
 * 为什么必须扩展：直接对差异字节做模式识别会失败。
 * "built at 1700000000 end" vs "built at 1700000123 end" 的差异字节只有 "00" vs "123"，
 * 因为前后缀剥离已经把数字切碎了 —— 而 "00" 既不是合法时间戳也不是路径。
 * 扩展到完整 token 后才能拿到 "1700000000" 这个可识别的模式。
 *
 * @param {Buffer} buf
 * @param {number} start 差异起点
 * @param {number} end 差异终点（含）
 * @param {'hard'|'token'} mode 扩展策略
 */
function expandToken(buf, start, end, mode) {
  let s = start;
  let e = end;
  const isBoundary = mode === 'hard'
    ? (b) => HARD_SEPARATORS.has(b)
    : (b) => !isTokenChar(b);
  while (s > 0 && !isBoundary(buf[s - 1])) s--;
  while (e < buf.length - 1 && !isBoundary(buf[e + 1])) e++;
  return [s, e];
}

/**
 * 计算两个 buffer 的差异片段。
 *
 * 返回按 offset 升序排列的片段列表：
 *   { offset, length, a: Buffer, b: Buffer }
 *
 * 实现：先按块跳过相同前缀/后缀（快路径），剩下的中间段再逐块比对。
 */
export function diffRanges(bufA, bufB) {
  const lenA = bufA.length;
  const lenB = bufB.length;
  let head = 0;
  const maxHead = Math.min(lenA, lenB);
  while (head < maxHead && bufA[head] === bufB[head]) head++;

  let tail = 0;
  const maxTail = Math.min(lenA - head, lenB - head);
  while (tail < maxTail && bufA[lenA - 1 - tail] === bufB[lenB - 1 - tail]) tail++;

  const midA = bufA.subarray(head, lenA - tail);
  const midB = bufB.subarray(head, lenB - tail);
  if (midA.length === 0 && midB.length === 0) return [];

  // 中间段再切分成连续的不同块
  const ranges = [];
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
      i++;
      j++;
      continue;
    }
    const startA = i;
    const startB = j;
    // 吞掉 A 侧的不同字节
    while (i < midA.length && (j >= midB.length || midA[i] !== midB[j])) i++;
    // 吞掉 B 侧的不同字节
    while (j < midB.length && (i >= midA.length || midA[i] !== midB[j])) j++;
    const aSlice = midA.subarray(startA, i);
    const bSlice = midB.subarray(startB, j);
    ranges.push({
      offset: head + startA,
      length: Math.max(aSlice.length, bSlice.length),
      a: aSlice,
      b: bSlice,
    });
  }
  return ranges;
}

/**
 * 在**原始** buffer 上定位差异，并扩展到 token 边界。
 *
 * 与 diffRanges 的区别：diffRanges 给出的是「字节级差异块」，
 * 本函数给出的是「可识别的 token 级差异」—— 模式识别需要后者。
 *
 * @returns {Array<{offset, length, a, b}>}
 */
export function tokenDiffRanges(bufA, bufB) {
  const ranges = diffRanges(bufA, bufB);
  if (ranges.length === 0) return [];

  const out = [];
  for (const range of ranges) {
    // 在原始 buffer 上还原该差异块的绝对位置
    const absAStart = range.offset;
    const absAEnd = range.offset + range.a.length - 1;
    const absBStart = range.offset;
    const absBEnd = range.offset + range.b.length - 1;

    const [sA, eA] = expandToken(bufA, absAStart, Math.max(absAStart, absAEnd), 'hard');
    const [sB, eB] = expandToken(bufB, absBStart, Math.max(absBStart, absBEnd), 'hard');
    const hardA = bufA.subarray(sA, eA + 1);
    const hardB = bufB.subarray(sB, eB + 1);

    // 硬分隔符策略可能仍然切碎（如连续两个不同 token），
    // 再用 token 字符策略兜一次，取两者中更长的
    const [tA, tAe] = expandToken(bufA, absAStart, Math.max(absAStart, absAEnd), 'token');
    const [tB, tBe] = expandToken(bufB, absBStart, Math.max(absBStart, absBEnd), 'token');
    const tokA = bufA.subarray(tA, tAe + 1);
    const tokB = bufB.subarray(tB, tBe + 1);

    const useToken = tokA.length + tokB.length > hardA.length + hardB.length;
    const aSlice = useToken ? tokA : hardA;
    const bSlice = useToken ? tokB : hardB;

    out.push({
      offset: Math.min(sA, tA),
      length: Math.max(aSlice.length, bSlice.length),
      a: aSlice,
      b: bSlice,
    });
  }
  return out;
}

// ------------------------------------------------------------------
// 模式定义
// ------------------------------------------------------------------

/** unix 时间戳（10 位，2001-09-09 ~ 2286 年） */
const UNIX_TS = /^\d{9,11}$/;
/** ISO8601 时间戳 */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;
/** 仅日期 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** unix 时间戳转可读日期的合法范围（秒） */
const TS_MIN = 1000000000; // 2001-09-09
const TS_MAX = 4102444800; // 2100-01-01

/** UUID v4 / v1 形态 */
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** 纯 hex 长串（≥16 位） */
const HEX_BLOB = /^[0-9a-fA-F]{16,}$/;

/** 绝对路径：POSIX 与 Windows 形态 */
const ABS_PATH = /^(?:\/[A-Za-z0-9._+-]+){2,}(?:\/[A-Za-z0-9._+-]*)*$/;
const WIN_PATH = /^[A-Za-z]:\\[A-Za-z0-9._+\-\\]+$/;

/** git commit sha（7~40 位 hex） */
const GIT_SHA = /^[0-9a-f]{7,40}$/;
/** semver 形态 */
const SEMVER = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * 判断一个字符串片段像不像 unix 时间戳。
 * 关键：必须真的能转成合理的时间范围，否则 "12345678" 这种数字会误判。
 */
export function looksLikeUnixTimestamp(text) {
  if (!UNIX_TS.test(text)) return false;
  const value = Number(text);
  return Number.isFinite(value) && value >= TS_MIN && value <= TS_MAX;
}

/**
 * 判断字符串片段像不像路径。
 * 绝对路径必须至少两段，且不能全是数字（避免与时间戳混淆）。
 */
export function looksLikePath(text) {
  if (WIN_PATH.test(text)) return true;
  if (!ABS_PATH.test(text)) return false;
  const segments = text.split('/').filter(Boolean);
  if (segments.length < 2) return false;
  // 全部是数字 → 更可能是时间戳
  if (segments.every((s) => /^\d+$/.test(s))) return false;
  return true;
}

/**
 * 把一个字节片段解码成可读文本。
 * 二进制内容返回 null（不是所有字节都是可打印字符）。
 */
export function decodeFragment(buf) {
  if (!buf || buf.length === 0) return '';
  let printable = 0;
  for (const byte of buf) {
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte < 0x7f)) {
      printable++;
    }
  }
  if (printable / buf.length < 0.85) return null;
  return buf.toString('utf8');
}

/**
 * 对一个差异片段做模式识别。
 *
 * @returns {{pattern: string|null, confidence: string, detail: string}}
 */
export function classifyFragment(aBuf, bBuf) {
  const textA = decodeFragment(aBuf);
  const textB = decodeFragment(bBuf);

  // 两侧都可能是文本时，逐个判
  const candidates = [];
  if (textA !== null) candidates.push({ side: 'a', text: textA });
  if (textB !== null) candidates.push({ side: 'b', text: textB });

  for (const cand of candidates) {
    const hit = classifyText(cand.text);
    if (hit) return { ...hit, side: cand.side };
  }
  return { pattern: null, confidence: 'none', detail: '差异片段不是可识别的文本模式', side: null };
}

/** 对单个文本做模式识别 */
export function classifyText(text) {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { pattern: 'whitespace', confidence: 'certain', detail: '差异仅为空白字符' };
  }
  if (ISO_TIME.test(trimmed)) {
    return { pattern: 'timestamp', confidence: 'certain', detail: `匹配 ISO8601 时间戳：${trimmed}` };
  }
  if (DATE_ONLY.test(trimmed)) {
    return { pattern: 'timestamp', confidence: 'likely', detail: `匹配日期：${trimmed}` };
  }
  if (looksLikeUnixTimestamp(trimmed)) {
    const asDate = new Date(Number(trimmed) * 1000).toISOString();
    return { pattern: 'timestamp', confidence: 'certain', detail: `匹配 unix 时间戳 ${trimmed}（${asDate}）` };
  }
  if (UUID.test(trimmed)) {
    return { pattern: 'random', confidence: 'certain', detail: `匹配 UUID：${trimmed}` };
  }
  if (HEX_BLOB.test(trimmed)) {
    return { pattern: 'random', confidence: 'likely', detail: `匹配长 hex 串（${trimmed.length} 位）：${trimmed.slice(0, 16)}…` };
  }
  if (looksLikePath(trimmed)) {
    return { pattern: 'path', confidence: 'certain', detail: `匹配绝对路径：${trimmed}` };
  }
  if (GIT_SHA.test(trimmed)) {
    return { pattern: 'version', confidence: 'likely', detail: `匹配 git sha：${trimmed}` };
  }
  if (SEMVER.test(trimmed)) {
    return { pattern: 'version', confidence: 'likely', detail: `匹配版本号：${trimmed}` };
  }
  return null;
}

/**
 * 对两个文件内容做完整的差异归因。
 *
 * 用 tokenDiffRanges（token 级）而不是 diffRanges（字节级）：
 * 字节级差异会把 token 切碎，导致模式识别失效。
 *
 * @returns {{
 *   ranges: Array,
 *   patterns: Array<{pattern, confidence, detail, offset, length}>,
 *   dominant: string|null,
 *   dominantConfidence: string
 * }}
 */
export function analyzeContentDiff(bufA, bufB) {
  const ranges = tokenDiffRanges(bufA, bufB);
  const patterns = [];
  for (const range of ranges) {
    const cls = classifyFragment(range.a, range.b);
    patterns.push({
      pattern: cls.pattern,
      confidence: cls.confidence,
      detail: cls.detail,
      side: cls.side,
      offset: range.offset,
      length: range.length,
      excerpt: excerptOf(range),
    });
  }

  // 主导模式：取出现次数最多的非 null 模式
  const counts = new Map();
  for (const p of patterns) {
    if (!p.pattern) continue;
    counts.set(p.pattern, (counts.get(p.pattern) || 0) + 1);
  }
  let dominant = null;
  let dominantCount = 0;
  for (const [pattern, count] of counts) {
    if (count > dominantCount) {
      dominant = pattern;
      dominantCount = count;
    }
  }

  return {
    ranges,
    patterns,
    dominant,
    dominantConfidence: dominant ? confidenceOf(patterns, dominant) : 'none',
  };
}

/** 主导模式的置信度取该模式所有片段中的最高置信度 */
function confidenceOf(patterns, pattern) {
  const order = { certain: 3, likely: 2, none: 1 };
  let best = 'none';
  for (const p of patterns) {
    if (p.pattern !== pattern) continue;
    if ((order[p.confidence] || 0) > (order[best] || 0)) best = p.confidence;
  }
  return best;
}

/** 从差异片段里截一段可读摘录 */
function excerptOf(range) {
  const text = decodeFragment(range.a) ?? decodeFragment(range.b);
  if (text === null) return null;
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed;
}
