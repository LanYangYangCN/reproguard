// gzip 包装层 —— 纯叶子模块（零内部 import）
//
// 只负责「判断是不是 gzip」+「解压」。不做归因判断。

import { gunzipSync, inflateSync, inflateRawSync } from 'node:zlib';

/** gzip 魔数：1f 8b */
export function isGzip(buf) {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/** zlib 包装的 deflate（78 01 / 78 9c / 78 da） */
export function isZlib(buf) {
  if (buf.length < 2) return false;
  const cmf = buf[0];
  const flg = buf[1];
  return (cmf & 0x0f) === 8 && ((cmf << 8) | flg) % 31 === 0;
}

/** raw deflate */
export function isRawDeflate(buf) {
  // 没有可靠的魔数，只能靠尝试解压判断
  return false;
}

/**
 * 读取 gzip 头部元数据（用于归因 gzip 封装参数差异）。
 *
 * gzip 头固定 10 字节：
 *   0-1   魔数
 *   2     压缩方法 (8 = deflate)
 *   3     标志位
 *   4-7   MTIME（Unix 时间戳，little-endian）★ 可复现性关键
 *   8     XFL（额外标志：2 = 最佳压缩, 4 = 最快）
 *   9     OS（操作系统标识）★ 可复现性关键
 * 若 FLG.FEXTRA 置位，紧跟 2 字节 XLEN + 附加字段。
 */
export function readGzipHeader(buf) {
  if (!isGzip(buf) || buf.length < 10) return null;
  const flg = buf[3];
  let offset = 10;
  let extra = null;
  if (flg & 0x04) {
    const xlen = buf.readUInt16LE(offset);
    offset += 2;
    extra = buf.subarray(offset, offset + xlen);
    offset += xlen;
  }
  return {
    method: buf[2],
    flags: flg,
    mtime: buf.readUInt32LE(4),
    xfl: buf[8],
    os: buf[9],
    hasName: Boolean(flg & 0x08),
    hasComment: Boolean(flg & 0x10),
    hasExtra: Boolean(flg & 0x04),
    extra,
    headerSize: offset,
  };
}

/**
 * 解压归档字节。
 *
 * **只识别有魔数的格式**（gzip / zlib）。
 * 刻意**不**盲猜 raw deflate：raw deflate 没有魔数，
 * 对任意字节串都可能有小概率"解压成功"并产出垃圾数据 ——
 * 实测 `root=/home/alice/proj/src` 这样的普通文本就会命中，
 * 导致 tar 解析出 0 条目、归档被误判成"可复现"（空输入真空通过）。
 * 需要 raw deflate 时显式传 `allowRaw`。
 *
 * @param {Buffer} buf
 * @param {{allowRaw?: boolean}} options
 * @returns {{data: Buffer, encoding: string}}
 */
export function decompress(buf, options = {}) {
  if (isGzip(buf)) {
    return { data: gunzipSync(buf), encoding: 'gzip' };
  }
  if (isZlib(buf)) {
    return { data: inflateSync(buf), encoding: 'zlib' };
  }
  if (options.allowRaw) {
    try {
      return { data: inflateRawSync(buf), encoding: 'raw-deflate' };
    } catch {
      return { data: buf, encoding: 'none' };
    }
  }
  return { data: buf, encoding: 'none' };
}
