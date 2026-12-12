// tar 写入器 —— 测试与 demo 专用
//
// 零依赖地生成真实的 tar 字节流，用于构造"只差一个字段"的可控样本。
// 这是本项目的测试基础设施，不属于 src（src 只读不写）。

import { gzipSync } from 'node:zlib';

const BLOCK = 512;

/** 写八进制字段（tar 约定：数字后跟 NUL，再补空格） */
function octal(value, length) {
  const text = value.toString(8).padStart(length - 2, '0');
  return Buffer.from(`${text}\0 `, 'ascii').subarray(0, length);
}

/** 写字符串字段 */
function stringField(text, length) {
  const buf = Buffer.alloc(length, 0);
  const bytes = Buffer.from(text, 'utf8');
  bytes.copy(buf, 0, 0, Math.min(bytes.length, length));
  return buf;
}

/**
 * 构造单个 tar 条目的头部块。
 *
 * @param {object} entry
 *   name, size, mode, uid, gid, mtime, uname, gname, typeflag, linkname
 */
export function tarHeader(entry) {
  const header = Buffer.alloc(BLOCK, 0);
  stringField(entry.name, 100).copy(header, 0);
  octal(entry.mode ?? 0o644, 8).copy(header, 100);
  octal(entry.uid ?? 0, 8).copy(header, 108);
  octal(entry.gid ?? 0, 8).copy(header, 116);
  octal(entry.size ?? 0, 12).copy(header, 124);
  octal(entry.mtime ?? 0, 12).copy(header, 136);
  // 校验和字段先填空格
  header.fill(0x20, 148, 156);
  header[156] = (entry.typeflag ?? '0').charCodeAt(0);
  stringField(entry.linkname ?? '', 100).copy(header, 157);
  stringField('ustar', 6).copy(header, 257);
  header[263] = 0x30;
  header[264] = 0x30;
  stringField(entry.uname ?? '', 32).copy(header, 265);
  stringField(entry.gname ?? '', 32).copy(header, 297);

  // 计算校验和
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += header[i];
  const chk = sum.toString(8).padStart(6, '0');
  header.write(chk, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;

  return header;
}

/**
 * 构造一个完整的 tar 归档。
 *
 * @param {Array} entries 每项：{ name, content (Buffer|string), ...tarHeader 字段 }
 * @returns {Buffer}
 */
export function makeTar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const content = entry.content === undefined
      ? Buffer.alloc(0)
      : Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const size = entry.size ?? content.length;
    chunks.push(tarHeader({ ...entry, size }));
    if (content.length > 0) {
      chunks.push(content);
      const pad = (BLOCK - (content.length % BLOCK)) % BLOCK;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  // 两个零块表示结束
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(chunks);
}

/**
 * gzip 封装。options 用来制造 gzip 头差异。
 */
export function makeGz(tarBuf, options = {}) {
  // zlib 的 gzipSync 会写入 mtime（默认为 0）与 os 字节
  const out = gzipSync(tarBuf, { level: options.level ?? 6 });
  if (options.mtime !== undefined) {
    out.writeUInt32LE(options.mtime >>> 0, 4);
  }
  if (options.os !== undefined) {
    out[9] = options.os;
  }
  if (options.xfl !== undefined) {
    out[8] = options.xfl;
  }
  return out;
}
