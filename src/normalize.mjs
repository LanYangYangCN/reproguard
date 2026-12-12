// 归一化层 —— 纯叶子模块（零内部 import）
//
// 决定「哪些字段的差异算不可复现」，哪些属于正常的构建元数据。
// 策略可被调用方覆盖，但默认值必须有一致的立场：
//
//   默认忽略（视为可复现性噪音）：mtime、uid、gid、uname、gname
//   默认保留（差异即不可复现）：  路径名、文件内容、mode 权限位、条目顺序
//
// 立场理由见 ARCHITECTURE.md §3。

/** 归一化策略默认值 */
export const DEFAULT_POLICY = Object.freeze({
  /** 忽略 mtime 差异（SOURCE_DATE_EPOCH 未设置时最常见的元数据差异） */
  ignoreMtime: true,
  /** 忽略 uid/gid 差异（不同构建机用户不同） */
  ignoreOwner: true,
  /** 忽略 uname/gname 差异 */
  ignoreOwnerName: true,
  /** 忽略 mode 差异（umask / 环境差异）—— 默认 false：权限位差异往往影响产物可用性 */
  ignoreMode: false,
  /** 忽略条目顺序差异（打包工具的遍历顺序不稳定） */
  ignoreOrder: false,
  /** 路径归一化：剥离共同前缀后再比较 */
  stripCommonPrefix: true,
  /** 归一化路径分隔符与 ./ 前缀 */
  normalizePathSeparators: true,
  /** 忽略 gzip 头部的 mtime / OS / XFL 差异 */
  ignoreGzipHeader: true,
});

/** 归一化策略的字段名清单（对账用） */
export const POLICY_FIELDS = Object.freeze(Object.keys(DEFAULT_POLICY));

/**
 * 规范化路径：
 *   - 反斜杠 → 正斜杠
 *   - 去掉重复的连续斜杠
 *   - 去掉开头的 "./"
 *   - 去掉结尾的 "/"（目录）
 */
export function normalizePath(name, policy = DEFAULT_POLICY) {
  let out = name;
  if (policy.normalizePathSeparators) {
    out = out.replace(/\\/g, '/');
  }
  out = out.replace(/\/{2,}/g, '/');
  while (out.startsWith('./')) out = out.slice(2);
  out = out.replace(/\/+$/, '');
  return out;
}

/**
 * 找出两个条目集合的公共路径前缀。
 *
 * 算法基于**父目录链**的最长公共前缀，而不是「第一个条目的段数减一」。
 * 后者在遇到以目录开头的归档时会退化成空前缀：
 *   条目 ['proj-1.0/', 'proj-1.0/app'] —— 第一个条目是目录，
 *   它的「段数减一」= 0，于是公共前缀算成空，
 *   后续条目全部被误判成「只在一侧存在」。
 *
 * 父目录链的定义：
 *   目录条目 → 它的全部路径段（['proj-1.0']）
 *   普通条目 → 去掉最后一段文件名（['pkg','sub'] of 'pkg/sub/a.txt'）
 *
 * @param {Array<string|{name: string, type?: string}>} items 条目或名字
 * @returns {string} 形如 'pkg/sub/' 的前缀，无则空串
 */
export function commonPrefix(items) {
  if (!items || items.length === 0) return '';
  const seqs = items.map((item) => {
    const name = typeof item === 'string' ? item : item.name;
    const type = typeof item === 'string' ? 'file' : (item.type || 'file');
    const normalized = normalizePath(name);
    if (normalized === '') return [];
    const segs = normalized.split('/');
    // 目录条目的每一段都是目录；普通条目的最后一段是文件名，不进前缀
    return type === 'directory' ? segs : segs.slice(0, -1);
  });

  const first = seqs[0];
  const prefixSegments = [];
  for (let i = 0; i < first.length; i++) {
    const seg = first[i];
    if (!seg) continue;
    if (seqs.every((s) => s[i] === seg)) {
      prefixSegments.push(seg);
    } else {
      break;
    }
  }
  return prefixSegments.length ? `${prefixSegments.join('/')}/` : '';
}

/**
 * 剥离公共前缀。
 *
 * 注意：必须两侧用**同一个**前缀，否则会把「一侧有前缀」误判成「路径不同」。
 *
 * 目录条目剥离后返回空串（它本身就是那个前缀目录）：
 *   normalizePath('proj-1.0/') = 'proj-1.0'（尾斜杠被去掉）
 *   prefix = 'proj-1.0/'
 *   两者归一化后相等 → 返回 ''，两侧才对得上。
 */
export function stripPrefix(name, prefix) {
  const normalized = normalizePath(name);
  if (!prefix) return normalized;
  const p = normalizePath(prefix);
  if (normalized === p) return '';
  if (normalized.startsWith(`${p}/`)) {
    return normalized.slice(p.length + 1);
  }
  return normalized;
}

/**
 * 计算条目的「可复现性指纹」。
 *
 * 指纹只覆盖**应该一致**的字段：归一化路径 + mode + 内容哈希。
 * 被策略忽略的字段不进指纹 —— 这正是「归一化后再比较」的实现。
 *
 * @param {object} entry tar 条目
 * @param {object} policy 归一化策略
 * @param {string} prefix 要剥离的公共前缀
 * @returns {string} 十六进制指纹
 */
export function entryFingerprint(entry, policy = DEFAULT_POLICY, prefix = '') {
  const parts = [];
  parts.push(`path=${stripPrefix(entry.name, prefix)}`);
  parts.push(`type=${entry.type}`);
  if (!policy.ignoreMode) {
    parts.push(`mode=${entry.mode}`);
  }
  if (entry.type === 'symlink' || entry.type === 'hardlink') {
    parts.push(`link=${entry.linkname}`);
  }
  parts.push(`content=${contentHash(entry)}`);
  return parts.join('|');
}

/** 内容哈希：普通文件算 data，符号链接算目标，目录算空串 */
export function contentHash(entry) {
  if (entry.type === 'file') {
    // 用长度 + 前后字节做快速指纹，避免大文件全量哈希拖慢
    return quickHash(entry.data);
  }
  if (entry.type === 'symlink' || entry.type === 'hardlink') {
    return `link:${entry.linkname}`;
  }
  if (entry.type === 'directory') {
    return 'dir';
  }
  return `empty:${entry.type}`;
}

/**
 * 快速内容哈希。
 * 使用 FNV-1a 64 位变体的两个 32 位分量 + 长度，
 * 避免全量 crypto 哈希在大文件上的开销，同时保持足够区分度。
 */
export function quickHash(buf) {
  if (!buf || buf.length === 0) return 'len=0:h=0:0';
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i];
    h1 ^= byte;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + byte + i) >>> 0;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `len=${buf.length}:h=${h1.toString(16).padStart(8, '0')}:${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 归一化一个 tar 归档的条目集合。
 *
 * 注意：返回的 entries 是**按名字排序**的（便于逐条目比对），
 * 但每个条目保留 `originalIndex` —— 顺序差异的比较必须用原始索引，
 * 用排序后的顺序比较会永远得到「顺序相同」（家族 Day 15 教训：
 * 拿分析产物当基准 = 拿答案对答案）。
 *
 * @param {Array} entries tar 条目
 * @param {object} policy 归一化策略
 * @returns {{entries: Array, prefix: string}} 排序后的条目 + 公共前缀
 */
export function normalizeEntries(entries, policy = DEFAULT_POLICY) {
  // 前缀计算必须知道条目类型（目录 vs 文件），见 commonPrefix 的说明
  const prefix = policy.stripCommonPrefix ? commonPrefix(entries) : '';
  const normalized = entries
    .map((entry, originalIndex) => ({
      ...entry,
      originalIndex,
      normalizedName: stripPrefix(entry.name, prefix),
    }))
    .sort((a, b) => (a.normalizedName < b.normalizedName ? -1 : a.normalizedName > b.normalizedName ? 1 : 0));
  return { entries: normalized, prefix };
}

/** 合并用户覆盖与默认策略 */
export function resolvePolicy(overrides = {}) {
  const policy = { ...DEFAULT_POLICY };
  for (const key of POLICY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(overrides, key) && overrides[key] !== undefined) {
      policy[key] = Boolean(overrides[key]);
    }
  }
  return policy;
}
