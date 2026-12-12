// tar 解析器 —— 纯叶子模块（零内部 import）
//
// 只做一件事：把 tar 字节流解析成条目列表。不做任何判断、不生成结论。
//
// 支持：
//   - ustar / GNU tar / POSIX
//   - GNU long name (typeflag 'L') / long link (typeflag 'K')
//   - PAX extended header (typeflag 'x')，至少支持 path / linkpath / size
//   - 8 字节数字字段的 base-256 编码
//   - 目录 / 普通文件 / 符号链接 / 硬链接 / 字符设备 / 块设备 / FIFO
//
// 不支持（明确声明，不假装支持）：
//   - 稀疏文件（GNU sparse header 会退化成普通文件，size 可能不准）
//   - 压缩归档本身（由 gzip.mjs 负责解压后再喂进来）

export const BLOCK_SIZE = 512;

/** 条目类型常量 */
export const TYPE = {
  FILE: 'file',
  DIRECTORY: 'directory',
  SYMLINK: 'symlink',
  HARDLINK: 'hardlink',
  CHAR_DEVICE: 'chardev',
  BLOCK_DEVICE: 'blockdev',
  FIFO: 'fifo',
  CONTIGUOUS: 'contiguous',
  UNKNOWN: 'unknown',
};

/** typeflag 字节 → 条目类型 */
const TYPE_BY_FLAG = {
  '0': TYPE.FILE,
  '\0': TYPE.FILE,
  '1': TYPE.HARDLINK,
  '2': TYPE.SYMLINK,
  '3': TYPE.CHAR_DEVICE,
  '4': TYPE.BLOCK_DEVICE,
  '5': TYPE.DIRECTORY,
  '6': TYPE.FIFO,
  '7': TYPE.CONTIGUOUS,
};

const NUMERIC_TYPES = new Set([
  TYPE.CHAR_DEVICE,
  TYPE.BLOCK_DEVICE,
  TYPE.FIFO,
  TYPE.CONTIGUOUS,
]);

/**
 * 读取 C 风格 NUL 结尾字符串字段。
 * tar 字段不是 NUL 结尾就是空格填充，两种都要处理。
 */
function readString(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  let end = slice.indexOf(0);
  if (end === -1) end = slice.length;
  return slice.subarray(0, end).toString('utf8');
}

/**
 * 读取数字字段。
 *
 * tar 数字字段有两种编码：
 *   1. 八进制 ASCII，空格或 NUL 结尾
 *   2. base-256（首字节最高位为 1），用于超过八进制上限的大数
 *
 * 第二个字段字节是校验位，历史上 tar 用空格或 NUL 填充。GNU 用空格。
 */
function readNumeric(buf, start, length) {
  const first = buf[start];
  // base-256 编码：最高位为 1
  if (first & 0x80) {
    let value = 0;
    // 第一字节只保留低 7 位
    value = first & 0x7f;
    for (let i = 1; i < length; i++) {
      value = value * 256 + buf[start + i];
    }
    return value;
  }
  // 八进制 ASCII
  let text = '';
  for (let i = 0; i < length; i++) {
    const byte = buf[start + i];
    if (byte === 0 || byte === 0x20) {
      // 可能是空格填充的尾部，也可能是中间的终止符
      // tar 约定：数字字段以空格或 NUL 结束，后面的都是填充
      break;
    }
    text += String.fromCharCode(byte);
  }
  if (text === '') return 0;
  const parsed = parseInt(text, 8);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * 解析 PAX extended header 的键值对。
 * 格式： "<len> <key>=<value>\n"，len 包含自身的字节数。
 */
export function parsePaxRecords(buf) {
  const records = {};
  let offset = 0;
  while (offset < buf.length) {
    // 记录长度是十进制 ASCII，可能跨多个数字位
    let spaceIdx = -1;
    for (let i = offset; i < buf.length && i < offset + 20; i++) {
      if (buf[i] === 0x20) {
        spaceIdx = i;
        break;
      }
      if (buf[i] < 0x30 || buf[i] > 0x39) break; // 非数字 → 停止
    }
    if (spaceIdx === -1) break;
    const lenText = buf.subarray(offset, spaceIdx).toString('ascii');
    const len = parseInt(lenText, 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = buf.subarray(spaceIdx + 1, offset + len);
    // 去掉末尾的换行
    let end = record.length;
    if (end > 0 && record[end - 1] === 0x0a) end -= 1;
    const text = record.subarray(0, end).toString('utf8');
    const eq = text.indexOf('=');
    if (eq > 0) {
      records[text.slice(0, eq)] = text.slice(eq + 1);
    }
    offset += len;
  }
  return records;
}

/**
 * 校验 tar 块头部的 checksum。
 * 存储的校验和按「空格结尾」的约定解析，历史上有两种填法：
 *   - 6 位八进制 + NUL + 空格
 *   - 6 位八进制 + 空格 + NUL
 * 两种都要接受。
 */
export function verifyChecksum(block) {
  const stored = readNumeric(block, 148, 8);
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) {
    // 校验和字段本身按空格参与计算
    const byte = i >= 148 && i < 156 ? 0x20 : block[i];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}

/** 块是否全为 0（归档结束标记） */
function isZeroBlock(block) {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

/**
 * 解析 tar 归档。
 *
 * @param {Buffer} buf 归档字节
 * @returns {{entries: Array, warnings: Array<string>, issues: {truncated: boolean, checksumErrors: number}}}
 *   `issues` 是**致命问题**标记：归档截断或校验和错误意味着内容不可信，
 *   调用方应据此弃权，而不是把"不完整的归档"当成"可复现"。
 */
export function parseTar(buf) {
  const entries = [];
  const warnings = [];
  let offset = 0;
  let pendingLongName = null;
  let pendingLongLink = null;
  let pendingPax = null;
  let sawEnd = false;
  let checksumErrors = 0;

  while (offset + BLOCK_SIZE <= buf.length) {
    const block = buf.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;

    if (isZeroBlock(block)) {
      // 连续两个零块表示结束，单个零块可能是 padding
      const next = buf.subarray(offset, offset + BLOCK_SIZE);
      if (next.length === BLOCK_SIZE && isZeroBlock(next)) {
        sawEnd = true;
        break;
      }
      continue;
    }

    const name = readString(block, 0, 100);
    const mode = readNumeric(block, 100, 8);
    const uid = readNumeric(block, 108, 8);
    const gid = readNumeric(block, 116, 8);
    const size = readNumeric(block, 124, 12);
    const mtime = readNumeric(block, 136, 12);
    const typeflag = String.fromCharCode(block[156]);
    const linkname = readString(block, 157, 100);
    const magic = readString(block, 257, 6);
    const uname = readString(block, 265, 32);
    const gname = readString(block, 297, 32);
    const prefix = readString(block, 345, 155);

    if (!verifyChecksum(block)) {
      checksumErrors++;
      warnings.push(`块 @${offset - BLOCK_SIZE} 校验和不匹配，可能不是有效的 tar`);
    }

    // 数据区
    const dataBlocks = Math.ceil(size / BLOCK_SIZE);
    const dataEnd = offset + dataBlocks * BLOCK_SIZE;
    let data = buf.subarray(offset, Math.min(offset + size, buf.length));
    offset = dataEnd;

    // ---- 扩展头处理 ----
    if (typeflag === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeflag === 'K') {
      pendingLongLink = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeflag === 'x' || typeflag === 'X') {
      pendingPax = parsePaxRecords(data);
      continue;
    }
    if (typeflag === 'g') {
      // global extended header：影响后续所有条目，但本工具只关心 path 类
      warnings.push('遇到 global pax header (typeflag=g)，其字段未应用');
      continue;
    }

    // ---- 组装条目 ----
    let finalName = name;
    if (pendingPax && pendingPax.path) {
      finalName = pendingPax.path;
    } else if (pendingLongName) {
      finalName = pendingLongName;
    } else if (prefix && magic.startsWith('ustar')) {
      finalName = `${prefix}/${name}`;
    }

    let finalLink = linkname;
    if (pendingPax && pendingPax.linkpath) {
      finalLink = pendingPax.linkpath;
    } else if (pendingLongLink) {
      finalLink = pendingLongLink;
    }

    let finalSize = size;
    if (pendingPax && pendingPax.size !== undefined) {
      const parsed = parseInt(pendingPax.size, 10);
      if (Number.isFinite(parsed)) finalSize = parsed;
    }

    const type = TYPE_BY_FLAG[typeflag] ?? TYPE.UNKNOWN;

    const entry = {
      name: finalName,
      type,
      mode,
      uid,
      gid,
      size: finalSize,
      mtime,
      uname,
      gname,
      linkname: finalLink,
      typeflag,
      data: type === TYPE.FILE ? data : Buffer.alloc(0),
    };

    // 目录的 size 在 tar 里恒为 0，但 PAX 可能给非 0
    if (type === TYPE.DIRECTORY) entry.size = 0;

    entries.push(entry);

    pendingLongName = null;
    pendingLongLink = null;
    pendingPax = null;
  }

  if (!sawEnd) {
    warnings.push('归档没有以双零块正常结束，可能被截断');
  }

  return {
    entries,
    warnings,
    issues: {
      truncated: !sawEnd,
      checksumErrors,
    },
  };
}

/** 数字条目（设备/FIFO）的 mode 语义不同，单独标记 */
export function isNumericEntry(entry) {
  return NUMERIC_TYPES.has(entry.type);
}
