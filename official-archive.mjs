/**
 * official-archive.mjs — 官方导出 ZIP 的 fd 流式读取（0.6 F）
 *
 * 为什么需要：0.5 的 official-export.mjs 打开 ZIP 时把整包读进内存，再 subarray 切片；
 * 官方导出动辄几百 MB～几 GB，官方导入器（0.3.x）也是暂存磁盘 + 按条读 + 5 GiB / 256 MiB 上限。
 * 这里改成：
 *   - 打开时只看文件大小、EOCD 尾部（≤ 64 KiB + 22）、可选 ZIP64 记录、中央目录（有上限）；
 *   - 不把整包读进内存，也不在任何地方调用整文件读取；
 *   - 每次 `read(name)` 开一个短命 fd，读完立刻关（位置读），所以现有测试不调用 `close()`
 *     也能在 Windows 上删临时目录；
 *   - `stream(handler)` 一次打开 fd 顺序遍历条目，逐条交给 handler，一条一条读，异常时也会关 fd。
 *
 * 不依赖第三方包：ZIP 支持 stored(0) 与 deflate(8)、ZIP64（EOCD / locator / 0x0001 扩展字段）、
 * data descriptor 条目（大小以中央目录为准）。加密、分卷、其他压缩方法、重复条目、路径穿越、
 * stored 条目压缩/原始大小不一致、CRC/大小不符都报 unreadable-archive。
 *
 * 错误分级（spec §2.1）：
 *   - 压缩包超过 maxArchiveBytes、条目数量/中央目录/单条目超过上限 → too-large；
 *   - 不是 ZIP / EOCD 或中央目录损坏 / 加密 / 不支持的压缩方法 / CRC 或大小不符 → unreadable-archive；
 *   - 打不开文件（不存在、被占用、不是文件）→ read-failed；
 *   - manifest/index 的条目级错误发生在 read() 里，由 readOfficialIndex / inspectOfficialExport
 *     按原语义上抛；会话条目错误在 inspectOfficialExport 里只标记该会话 readable:false。
 *
 * 本模块只负责「读 ZIP + 官方导出索引/会话条目 + --pick 解析」；
 * 分支选择与消息转换在 official-convert.mjs（0.6 C），official-export.mjs 是二者的门面。
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

import { IMPORT_ERROR_CODES as E, ImportError } from './import-errors.mjs';

/** 压缩包大小上限：5 GiB（与官方导入器 maxUploadBytes 默认值一致） */
export const MAX_ARCHIVE_BYTES = 5 * 1024 ** 3;
/** 单个条目解压后的上限：256 MiB（与官方导入器 maxEntryBytes 默认值一致） */
export const MAX_ENTRY_BYTES = 256 * 1024 ** 2;
/** 中央目录里的条目数量上限 */
export const MAX_ENTRIES = 100000;
/** 中央目录本身的大小上限：64 MiB */
export const MAX_CENTRAL_DIR_BYTES = 64 * 1024 ** 2;

/** 默认上限集合（只读） */
export const LIMITS = Object.freeze({
  maxArchiveBytes: MAX_ARCHIVE_BYTES,
  maxEntryBytes: MAX_ENTRY_BYTES,
  maxEntries: MAX_ENTRIES,
  maxCentralDirBytes: MAX_CENTRAL_DIR_BYTES,
});
/** LIMITS 的别名，方便 `import { DEFAULT_LIMITS }` 风格的调用方 */
export const DEFAULT_LIMITS = LIMITS;

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const ZIP64_EOCD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EXTRA_ID = 0x0001;
const ZIP64_EOCD_MIN_BYTES = 56;
const ZIP64_LOCATOR_BYTES = 20;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const EOCD_MIN_BYTES = 22;
const EOCD_MAX_COMMENT_BYTES = 0xffff;
const EOCD_TAIL_BYTES = EOCD_MIN_BYTES + EOCD_MAX_COMMENT_BYTES;
/** 位置读的块大小：压缩数据也分块读入（不是一次性大读） */
const READ_CHUNK_BYTES = 64 * 1024;
/**
 * 只读头部（head cap）时 deflate 探测的余量。
 * 单个 deflate 块的最大「跳变」约 64 KiB（stored 块头 ~5 字节可展开 65535 字节）；
 * 留 128 KiB 余量能保证二分探测里存在一个前缀，其解压结果落在 [headCap, headCap+余量]。
 */
const HEAD_SLACK_BYTES = 128 * 1024;

// ---------------------------------------------------------------- 小工具

function unreadable(message) {
  return new ImportError(E.UNREADABLE_ARCHIVE, message);
}

function tooLarge(message) {
  return new ImportError(E.TOO_LARGE, message);
}

function readFailed(path, error) {
  return new ImportError(E.READ_FAILED, `读不了这个文件：${path}（${error?.message ?? error}）`);
}

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

function hex32(value) {
  return `0x${(value >>> 0).toString(16).padStart(8, '0')}`;
}

function toSafeNumber(value, what) {
  if (typeof value === 'bigint') {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw unreadable(`${what} 超出可支持范围（${value}）`);
    }
    return Number(value);
  }
  if (!Number.isSafeInteger(value) || value < 0) throw unreadable(`${what} 超出可支持范围（${value}）`);
  return value;
}

/** deflate 压缩后大小的理论上界（zlib deflateBound + 一点余量）；超过它说明中央目录在说谎 */
function deflateBound(uncompressedSize) {
  const n = uncompressedSize;
  return n + (n >> 12) + (n >> 14) + (n >> 25) + 13 + 64;
}

// ---------------------------------------------------------------- CRC32（stored 不做压缩，必须自己校验）

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** 标准 CRC-32（IEEE 802.3，ZIP 用多项式 0xedb88320） */
export function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- 取消（AbortSignal）

function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  if (reason && typeof reason === 'object' && reason.name === 'AbortError') return reason;
  const error = new Error('读取已取消（aborted）');
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}

// ---------------------------------------------------------------- 上限选项

function limitValue(value, fallback, name, { integer = false } = {}) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ImportError(E.INVALID_ARGUMENT, `${name} 必须是非负有限数字（收到 ${String(value)}）`);
  }
  return integer ? Math.floor(value) : value;
}

function resolveLimits(opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  return {
    maxArchiveBytes: limitValue(options.maxArchiveBytes, MAX_ARCHIVE_BYTES, 'maxArchiveBytes'),
    maxEntryBytes: limitValue(options.maxEntryBytes, MAX_ENTRY_BYTES, 'maxEntryBytes'),
    maxEntries: limitValue(options.maxEntries, MAX_ENTRIES, 'maxEntries', { integer: true }),
    maxCentralDirBytes: limitValue(options.maxCentralDirBytes, MAX_CENTRAL_DIR_BYTES, 'maxCentralDirBytes'),
  };
}

// ---------------------------------------------------------------- 位置读

/**
 * 从 fd 的 position 处精确读 length 字节；读不满就抛 unreadable-archive。
 * 打开阶段用（文件尾部 EOCD、ZIP64 记录、中央目录），I/O 异常原样上抛给调用方包成 read-failed。
 */
function readFullyOrThrow(fd, position, length, what) {
  if (length === 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buffer, done, length - done, position + done);
    if (n <= 0) throw unreadable(`ZIP 文件意外结束（读取${what}时，偏移 ${position + done}）`);
    done += n;
  }
  return buffer;
}

/**
 * 带取消与分块的条目位置读：每次最多读 64 KiB，逐块填满 length 字节。
 * 读不满（文件被截断/条目越界）→ unreadable-archive；I/O 错误原样上抛。
 */
function readRange(fd, position, length, signal) {
  if (length === 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    throwIfAborted(signal);
    const want = Math.min(length - done, READ_CHUNK_BYTES);
    const n = fs.readSync(fd, buffer, done, want, position + done);
    if (n <= 0) throw unreadable(`ZIP 条目数据意外结束（偏移 ${position + done}，期望 ${length} 字节）`);
    done += n;
  }
  return buffer;
}

// ---------------------------------------------------------------- 条目名 / 中央目录解析

function decodeEntryName(buffer, start, length) {
  // flags & 0x800 表示 UTF-8；官方导出都是 UTF-8。非 UTF-8 名字在官方导出里只是 ASCII，按 UTF-8 解码结果相同。
  return buffer.toString('utf8', start, start + length);
}

/**
 * 规范化并校验条目名：反斜杠统一成 `/`；拒绝绝对路径、盘符、`..` 段、NUL。
 * 这些在打开压缩包时就当作 unreadable-archive（spec §2.1）。
 */
function normalizeEntryName(rawName) {
  let name = rawName.replace(/\\/g, '/');
  if (name.length === 0) throw unreadable('ZIP 里有一个空文件名的条目');
  if (name.includes('\u0000')) throw unreadable(`ZIP 条目名含非法字符：${JSON.stringify(rawName)}`);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw unreadable(`ZIP 条目路径非法（绝对路径）：${rawName}`);
  }
  if (name.split('/').some((segment) => segment === '..')) {
    throw unreadable(`ZIP 条目路径非法（含 ..）：${rawName}`);
  }
  return name;
}

/**
 * 解析 EOCD +（按需）ZIP64 locator / ZIP64 EOCD + 中央目录。
 * 只读有界的数据；不读本地头，也不读条目数据。
 * @returns {{ entries: Array<object>, byName: Map<string, object>, fileSize: number }}
 */
function parseCentralDirectory(fd, fileSize, limits, display) {
  // 1) EOCD 在文件尾部（最多带 64 KiB 注释）；从后往前找，注释长度必须正好到文件末尾
  const tailLength = Math.min(fileSize, EOCD_TAIL_BYTES);
  const tail = readFullyOrThrow(fd, fileSize - tailLength, tailLength, 'EOCD 尾部');
  let eocdRel = -1;
  for (let i = tail.length - EOCD_MIN_BYTES; i >= 0; i--) {
    if (tail.readUInt32LE(i) === ZIP_EOCD) {
      const commentLength = tail.readUInt16LE(i + 20);
      if (i + EOCD_MIN_BYTES + commentLength === tail.length) {
        eocdRel = i;
        break;
      }
    }
  }
  if (eocdRel < 0) throw unreadable(`不是可读的 ZIP 压缩包：${display}`);
  const eocdAbsolute = fileSize - tailLength + eocdRel;
  const eocd = tail.subarray(eocdRel, eocdRel + EOCD_MIN_BYTES);

  let diskNumber = eocd.readUInt16LE(4);
  let cdStartDisk = eocd.readUInt16LE(6);
  let entriesThisDisk = eocd.readUInt16LE(8);
  let totalEntries = eocd.readUInt16LE(10);
  let cdSize = eocd.readUInt32LE(12);
  let cdOffset = eocd.readUInt32LE(16);

  // 2) ZIP64：EOCD 里任一字段是哨兵值，就顺着 locator 找 ZIP64 EOCD
  const needsZip64 =
    diskNumber === 0xffff ||
    cdStartDisk === 0xffff ||
    entriesThisDisk === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff;
  if (needsZip64) {
    if (eocdAbsolute < ZIP64_LOCATOR_BYTES) throw unreadable(`ZIP64 定位记录缺失：${display}`);
    const locator = readFullyOrThrow(fd, eocdAbsolute - ZIP64_LOCATOR_BYTES, ZIP64_LOCATOR_BYTES, 'ZIP64 locator');
    if (locator.readUInt32LE(0) !== ZIP64_LOCATOR) throw unreadable(`ZIP64 定位记录缺失或损坏：${display}`);
    const z64Disk = locator.readUInt32LE(4);
    const z64Offset = toSafeNumber(locator.readBigUInt64LE(8), 'ZIP64 EOCD 偏移');
    const totalDisks = locator.readUInt32LE(16);
    if (z64Disk !== 0 || totalDisks > 1) throw unreadable(`不支持分卷 ZIP：${display}`);
    if (z64Offset + ZIP64_EOCD_MIN_BYTES > fileSize) throw unreadable(`ZIP64 EOCD 超出文件范围：${display}`);
    const z64 = readFullyOrThrow(fd, z64Offset, ZIP64_EOCD_MIN_BYTES, 'ZIP64 EOCD');
    if (z64.readUInt32LE(0) !== ZIP64_EOCD) throw unreadable(`ZIP64 EOCD 损坏：${display}`);
    const recordSize = toSafeNumber(z64.readBigUInt64LE(4), 'ZIP64 EOCD 大小');
    if (recordSize < 44) throw unreadable(`ZIP64 EOCD 大小不合法：${display}`);
    diskNumber = z64.readUInt32LE(16);
    cdStartDisk = z64.readUInt32LE(20);
    entriesThisDisk = toSafeNumber(z64.readBigUInt64LE(24), 'ZIP64 本卷条目数');
    totalEntries = toSafeNumber(z64.readBigUInt64LE(32), 'ZIP64 总条目数');
    cdSize = toSafeNumber(z64.readBigUInt64LE(40), 'ZIP64 中央目录大小');
    cdOffset = toSafeNumber(z64.readBigUInt64LE(48), 'ZIP64 中央目录偏移');
  }

  // 3) 分卷不支持（单文件 ZIP 才读得了）
  if (diskNumber !== 0 || cdStartDisk !== 0) throw unreadable(`不支持分卷 ZIP：${display}`);

  // 4) 上限与边界
  if (totalEntries > limits.maxEntries) {
    throw tooLarge(`ZIP 条目数量过多（${totalEntries} 条，上限 ${limits.maxEntries}）`);
  }
  if (cdSize > limits.maxCentralDirBytes) {
    throw tooLarge(`ZIP 中央目录过大（${cdSize} 字节，上限 ${limits.maxCentralDirBytes}）`);
  }
  if (cdOffset + cdSize > fileSize) throw unreadable(`ZIP 中央目录超出文件范围：${display}`);

  // 5) 读中央目录（有界）
  const cd = cdSize > 0 ? readFullyOrThrow(fd, cdOffset, cdSize, '中央目录') : Buffer.alloc(0);
  const entries = [];
  const byName = new Map();
  let p = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (p + CENTRAL_HEADER_BYTES > cd.length || cd.readUInt32LE(p) !== ZIP_CENTRAL) {
      throw unreadable(`ZIP 的中央目录损坏（第 ${i + 1} 条）`);
    }
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    let compSize = cd.readUInt32LE(p + 20);
    let uncompSize = cd.readUInt32LE(p + 24);
    const nameLength = cd.readUInt16LE(p + 28);
    const extraLength = cd.readUInt16LE(p + 30);
    const commentLength = cd.readUInt16LE(p + 32);
    let diskStart = cd.readUInt16LE(p + 34);
    let localOffset = cd.readUInt32LE(p + 42);

    const nameStart = p + CENTRAL_HEADER_BYTES;
    const extraStart = nameStart + nameLength;
    const extraEnd = extraStart + extraLength;
    if (extraEnd + commentLength > cd.length) {
      throw unreadable(`ZIP 的中央目录损坏（第 ${i + 1} 条：长度越界）`);
    }
    const rawName = decodeEntryName(cd, nameStart, nameLength);

    // ZIP64 扩展字段 0x0001：只包含被置为哨兵值的字段，顺序固定：原始大小、压缩后大小、本地头偏移、磁盘号
    const hasSentinel = () =>
      uncompSize === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff || diskStart === 0xffff;
    if (hasSentinel()) {
      let q = extraStart;
      let found = false;
      while (q + 4 <= extraEnd) {
        const id = cd.readUInt16LE(q);
        const size = cd.readUInt16LE(q + 2);
        const dataStart = q + 4;
        if (dataStart + size > extraEnd) break; // 扩展字段本身截断：下面按缺失处理
        if (id === ZIP64_EXTRA_ID && !found) {
          found = true;
          let r = dataStart;
          const end = dataStart + size;
          const take64 = (what) => {
            if (r + 8 > end) throw unreadable(`ZIP64 扩展字段损坏：${rawName}（缺${what}）`);
            const value = cd.readBigUInt64LE(r);
            r += 8;
            return toSafeNumber(value, `ZIP64 ${what}`);
          };
          if (uncompSize === 0xffffffff) uncompSize = take64('原始大小');
          if (compSize === 0xffffffff) compSize = take64('压缩后大小');
          if (localOffset === 0xffffffff) localOffset = take64('本地头偏移');
          if (diskStart === 0xffff) {
            if (r + 4 > end) throw unreadable(`ZIP64 扩展字段损坏：${rawName}（缺磁盘号）`);
            diskStart = cd.readUInt32LE(r);
            r += 4;
          }
        }
        q = dataStart + size;
      }
      if (hasSentinel()) throw unreadable(`ZIP64 扩展字段缺失：${rawName}`);
    }
    if (diskStart !== 0) throw unreadable(`不支持分卷 ZIP（条目 ${rawName} 在别的卷上）`);

    const name = normalizeEntryName(rawName);
    if (byName.has(name)) throw unreadable(`ZIP 里有重复条目：${name}`);
    // stored 条目的压缩后大小必须等于原始大小（spec §2.1 的归档级检查）
    if (method === 0 && compSize !== uncompSize) {
      throw unreadable(`ZIP 存储条目大小不一致：${name}（压缩 ${compSize} 字节，原始 ${uncompSize} 字节）`);
    }

    const entry = {
      name,
      index: i,
      method,
      flags,
      encrypted: Boolean(flags & 0x1),
      crc32: crc >>> 0,
      compSize,
      uncompSize,
      localOffset,
    };
    entries.push(entry);
    byName.set(name, entry);
    p = extraEnd + commentLength;
  }

  return { entries, byName, fileSize };
}

// ---------------------------------------------------------------- 单条目读取（打开 fd 之后的部分）

/** 条目信息（stream 的 handler 收到的就是它；不含 dataStart） */
function entryInfo(entry) {
  return {
    name: entry.name,
    index: entry.index,
    method: entry.method,
    flags: entry.flags,
    encrypted: entry.encrypted,
    crc32: entry.crc32,
    compSize: entry.compSize,
    uncompSize: entry.uncompSize,
    localOffset: entry.localOffset,
  };
}

/**
 * 读取前的公共检查：大小上限、加密、压缩方法、deflate 压缩后大小上界。
 * 这些检查都不读数据，所以 stream 可以在读之前就把超限/加密条目交给 reject。
 */
function checkEntryReadable(entry, limits) {
  if (entry.uncompSize > limits.maxEntryBytes) {
    throw tooLarge(`条目过大：${entry.name}（${entry.uncompSize} 字节，上限 ${limits.maxEntryBytes}）`);
  }
  if (entry.encrypted) throw unreadable(`加密的 ZIP 条目不支持：${entry.name}`);
  if (entry.method !== 0 && entry.method !== 8) {
    throw unreadable(`不支持的 ZIP 压缩方法 ${entry.method}：${entry.name}`);
  }
  if (entry.method === 0 && entry.compSize !== entry.uncompSize) {
    throw unreadable(`ZIP 存储条目大小不一致：${entry.name}（压缩 ${entry.compSize} 字节，原始 ${entry.uncompSize} 字节）`);
  }
  if (entry.method === 8 && entry.compSize > deflateBound(entry.uncompSize)) {
    throw unreadable(`ZIP 条目压缩后大小不合理：${entry.name}（压缩 ${entry.compSize} 字节，原始 ${entry.uncompSize} 字节）`);
  }
}

/**
 * 校验本地头并算出数据起点；数据必须落在文件范围内。
 * 大小以中央目录为准（data descriptor 条目的本地头大小可能是 0）。
 */
function locateEntryData(fd, fileSize, entry, signal) {
  throwIfAborted(signal);
  const { localOffset, name } = entry;
  if (!Number.isSafeInteger(localOffset) || localOffset < 0 || localOffset + LOCAL_HEADER_BYTES > fileSize) {
    throw unreadable(`ZIP 条目头损坏：${name}`);
  }
  const local = readRange(fd, localOffset, LOCAL_HEADER_BYTES, signal);
  if (local.readUInt32LE(0) !== ZIP_LOCAL) throw unreadable(`ZIP 条目头损坏：${name}`);
  const localFlags = local.readUInt16LE(6);
  if (localFlags & 0x1) throw unreadable(`加密的 ZIP 条目不支持：${name}`);
  const localNameLength = local.readUInt16LE(26);
  const localExtraLength = local.readUInt16LE(28);
  const dataStart = localOffset + LOCAL_HEADER_BYTES + localNameLength + localExtraLength;
  if (dataStart + entry.compSize > fileSize) throw unreadable(`ZIP 条目数据越界：${name}`);
  return { dataStart };
}

function verifyCrc32(bytes, entry) {
  const actual = crc32(bytes);
  if (actual !== entry.crc32) {
    throw unreadable(`ZIP 条目 CRC 校验失败：${entry.name}（期望 ${hex32(entry.crc32)}，实际 ${hex32(actual)}）`);
  }
}

/** 完整解压一个 deflate 条目并校验大小 + CRC */
function inflateFull(compressed, entry, limits, signal) {
  throwIfAborted(signal);
  let out;
  try {
    out = zlib.inflateRawSync(compressed, { maxOutputLength: limits.maxEntryBytes });
  } catch (error) {
    if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw tooLarge(`条目过大：${entry.name}（解压后超过上限 ${limits.maxEntryBytes} 字节）`);
    }
    throw unreadable(`解压失败：${entry.name}（${error?.message ?? error}）`);
  }
  throwIfAborted(signal);
  if (out.length !== entry.uncompSize) {
    throw unreadable(`ZIP 条目大小不符：${entry.name}（解压后 ${out.length} 字节，期望 ${entry.uncompSize} 字节）`);
  }
  verifyCrc32(out, entry);
  return out;
}

/**
 * 只解压前 headBytes 字节（head cap）。
 *
 * 对 deflate 不能指望一次 inflate 截断：用 Z_SYNC_FLUSH 对「压缩前缀」做部分解压，
 * 二分出最短的压缩前缀使输出 ≥ headBytes，再切前 headBytes 字节——这样不必解压整个大条目。
 * 部分读取无法校验 CRC/完整长度，这是有意的（head cap 只用于嗅探/预览）。
 */
function inflateHead(compressed, headBytes, entry, limits, signal) {
  throwIfAborted(signal);
  const probeLimit = headBytes + HEAD_SLACK_BYTES + 1;
  let low = 1;
  let high = compressed.length;
  let best = null;
  while (low <= high) {
    throwIfAborted(signal);
    const mid = Math.floor((low + high) / 2);
    let out;
    try {
      out = zlib.inflateRawSync(compressed.subarray(0, mid), {
        finishFlush: zlib.constants.Z_SYNC_FLUSH,
        maxOutputLength: probeLimit,
      });
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
        high = mid - 1; // 前缀已经产出超过探测上限：缩短前缀
        continue;
      }
      throw unreadable(`解压失败：${entry.name}（${error?.message ?? error}）`);
    }
    if (out.length >= headBytes) {
      best = Buffer.from(out.subarray(0, headBytes));
      high = mid - 1; // 试试更短的前缀
    } else {
      low = mid + 1; // 输出还不够：加长前缀
    }
  }
  if (best) return best;
  // 兜底：完整解压再切（极小/异常的压缩流；正常不会走到）
  const full = inflateFull(compressed, entry, limits, signal);
  if (full.length < headBytes) {
    throw unreadable(`ZIP 条目大小不符：${entry.name}（解压后 ${full.length} 字节，期望至少 ${headBytes} 字节）`);
  }
  return Buffer.from(full.subarray(0, headBytes));
}

/**
 * 从已打开的 fd 读一个条目。
 * @param {number} fd
 * @param {number} fileSize
 * @param {object} entry
 * @param {{limits:object, signal?:AbortSignal, headCap?:number|null}} context
 * @returns {Buffer}
 */
function readEntryFromFd(fd, fileSize, entry, { limits, signal, headCap = null } = {}) {
  throwIfAborted(signal);
  checkEntryReadable(entry, limits);
  const { dataStart } = locateEntryData(fd, fileSize, entry, signal);

  // head cap：只读前 N 字节（N < 原始大小时不校验 CRC/长度）
  if (headCap !== null && headCap !== undefined) {
    const want = Math.floor(headCap);
    if (want > 0 && want < entry.uncompSize) {
      if (entry.method === 0) return readRange(fd, dataStart, want, signal);
      const compressed = readRange(fd, dataStart, entry.compSize, signal);
      return inflateHead(compressed, want, entry, limits, signal);
    }
  }

  if (entry.method === 0) {
    const out = readRange(fd, dataStart, entry.compSize, signal);
    if (out.length !== entry.uncompSize) throw unreadable(`ZIP 条目大小不符：${entry.name}`);
    verifyCrc32(out, entry);
    return out;
  }
  const compressed = readRange(fd, dataStart, entry.compSize, signal);
  return inflateFull(compressed, entry, limits, signal);
}

// ---------------------------------------------------------------- 生成器驱动：同步优先，回调返回 Promise 时自动转异步

function driveGenerator(gen) {
  let first;
  try {
    first = gen.next();
  } catch (error) {
    throw error;
  }
  if (first.done) return first.value;
  const advance = (method, arg) => {
    let next;
    try {
      next = gen[method](arg);
    } catch (error) {
      return Promise.reject(error);
    }
    if (next.done) return Promise.resolve(next.value);
    return Promise.resolve(next.value).then(
      (value) => advance('next', value),
      (error) => advance('throw', error)
    );
  };
  return Promise.resolve(first.value).then(
    (value) => advance('next', value),
    (error) => advance('throw', error)
  );
}

// ---------------------------------------------------------------- openExportArchive

/**
 * 打开一个官方导出 ZIP，返回按条目名读取的只读句柄（同步 API，兼容 0.5）。
 *
 * 打开时只读文件尾部 / 中央目录，读完后立即关 fd，不保持任何句柄：
 *   - `read(name)` 每次重新开 fd、读完即关，所以不调用 `close()` 也能在 Windows 上删除临时目录；
 *   - `close()` 是无害的空操作（保留它是为了 API 对称与未来可能的实现变化）；
 *   - `stream(handler)` 在一次打开里顺序遍历条目，回调全部同步时同步返回 summary，
 *     回调返回 Promise 时继续异步执行并返回 Promise（`await` 两者都可以）。
 *
 * @param {string} zipPath
 * @param {{maxArchiveBytes?:number, maxEntryBytes?:number, maxEntries?:number, maxCentralDirBytes?:number}} [opts]
 * @returns {{
 *   names: () => string[],
 *   has: (name: string) => boolean,
 *   read: (name: string, opts?: {signal?: AbortSignal}) => Buffer|null,
 *   close: () => void,
 *   stream: (handler: {select?:Function, entry?:Function, reject?:Function}, opts?: {signal?: AbortSignal}) => object|Promise<object>,
 * }}
 */
export function openExportArchive(zipPath, opts = {}) {
  const limits = resolveLimits(opts);
  const display = String(zipPath);

  let fd;
  try {
    fd = fs.openSync(zipPath, 'r');
  } catch (error) {
    throw readFailed(display, error);
  }

  let parsed;
  try {
    let stat;
    try {
      stat = fs.fstatSync(fd);
    } catch (error) {
      throw readFailed(display, error);
    }
    if (!stat.isFile()) throw unreadable(`不是可读的 ZIP 压缩包：${display}`);
    const fileSize = stat.size;
    if (fileSize > limits.maxArchiveBytes) {
      throw tooLarge(`压缩包过大：${display}（${fileSize} 字节，上限 ${limits.maxArchiveBytes}）`);
    }
    if (fileSize < EOCD_MIN_BYTES) throw unreadable(`不是可读的 ZIP 压缩包：${display}`);
    try {
      parsed = parseCentralDirectory(fd, fileSize, limits, display);
    } catch (error) {
      if (error instanceof ImportError) throw error;
      throw readFailed(display, error);
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* 关闭失败不掩盖主错误 */
    }
  }

  const { entries, byName, fileSize } = parsed;

  function read(name, readOpts = {}) {
    const signal = readOpts?.signal;
    throwIfAborted(signal);
    const key = typeof name === 'string' ? name : String(name);
    const entry = byName.get(key);
    if (!entry) return null;

    let readFd;
    try {
      readFd = fs.openSync(zipPath, 'r');
    } catch (error) {
      throw readFailed(display, error);
    }
    try {
      let currentSize = fileSize;
      try {
        currentSize = fs.fstatSync(readFd).size;
      } catch {
        /* 用打开时的大小兜底 */
      }
      return readEntryFromFd(readFd, currentSize, entry, { limits, signal });
    } catch (error) {
      if (error instanceof ImportError) throw error;
      throw readFailed(display, error);
    } finally {
      try {
        fs.closeSync(readFd);
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 一次 fd 顺序遍历中央目录里的条目（按中央目录顺序）。
   *
   * handler.select(info) → 真值表示要读这条；可以返回数字 N 表示只读前 N 字节（head cap，
   * 此时不校验 CRC/长度）。handler.entry(info, bytes) 拿到完整（或 head cap）字节。
   * 条目级读取失败（加密/不支持的方法/越界/CRC 或大小不符/超上限）时：有 handler.reject 就
   * `reject(info, error)` 后继续下一条；没有 reject 就抛出该错误（快速失败）。
   * `signal` 在每条前与每次位置读前检查：中止时抛 AbortError（或 signal.reason），并在 finally 里关 fd。
   *
   * 返回 summary：{ total, selected, read, skipped, rejected, bytes }。
   */
  function stream(handler, streamOpts = {}) {
    const h = handler && typeof handler === 'object' ? handler : {};
    const signal = streamOpts?.signal;
    const selectFn = typeof h.select === 'function' ? h.select : null;
    const entryFn = typeof h.entry === 'function' ? h.entry : null;
    const rejectFn = typeof h.reject === 'function' ? h.reject : null;
    const summary = { total: entries.length, selected: 0, read: 0, skipped: 0, rejected: 0, bytes: 0 };

    const run = function* runStream() {
      throwIfAborted(signal);
      let streamFd;
      try {
        streamFd = fs.openSync(zipPath, 'r');
      } catch (error) {
        throw readFailed(display, error);
      }
      try {
        let currentSize = fileSize;
        try {
          currentSize = fs.fstatSync(streamFd).size;
        } catch {
          /* 用打开时的大小兜底 */
        }
        for (const entry of entries) {
          throwIfAborted(signal);
          const info = entryInfo(entry);
          let choice = true;
          if (selectFn) {
            let value = selectFn(info);
            if (isThenable(value)) value = yield value;
            choice = value;
          }
          if (!choice) {
            summary.skipped += 1;
            continue;
          }
          let headCap = null;
          if (typeof choice === 'number') {
            headCap = Math.floor(choice);
          } else if (choice && typeof choice === 'object' && typeof choice.head === 'number' && Number.isFinite(choice.head)) {
            headCap = Math.floor(choice.head);
          }
          if (headCap !== null && !(headCap > 0)) {
            summary.skipped += 1;
            continue;
          }
          if (!entryFn) {
            throw new ImportError(E.INVALID_ARGUMENT, 'stream 需要 handler.entry(info, bytes) 来接收选中的条目');
          }
          summary.selected += 1;
          let bytes;
          try {
            bytes = readEntryFromFd(streamFd, currentSize, entry, { limits, signal, headCap });
          } catch (error) {
            if (signal?.aborted) throw error;
            if (error instanceof ImportError && (error.code === E.TOO_LARGE || error.code === E.UNREADABLE_ARCHIVE)) {
              if (!rejectFn) throw error;
              summary.rejected += 1;
              let rejected = rejectFn(info, error);
              if (isThenable(rejected)) rejected = yield rejected;
              continue;
            }
            throw error;
          }
          summary.read += 1;
          summary.bytes += bytes.length;
          let handled = entryFn(info, bytes);
          if (isThenable(handled)) handled = yield handled;
        }
        return summary;
      } finally {
        try {
          fs.closeSync(streamFd);
        } catch {
          /* ignore */
        }
      }
    };

    return driveGenerator(run());
  }

  return {
    names: () => entries.map((entry) => entry.name),
    has: (name) => byName.has(typeof name === 'string' ? name : String(name)),
    read,
    stream,
    close() {
      /* 没有持久 fd；保留空操作以便调用方统一 `try/finally archive.close()` */
    },
  };
}

// ---------------------------------------------------------------- 官方导出索引 / 会话 / 列表 / --pick

function parseJsonEntry(archive, name, missingCode, missingMessage) {
  const raw = archive.read(name);
  if (raw === null || raw === undefined) {
    throw new ImportError(missingCode, missingMessage ?? `压缩包里没有 ${name}`);
  }
  try {
    return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new ImportError(missingCode, `${name} 不是合法 JSON（${error.message}）`);
  }
}

const timeMs = (value) => {
  const t = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(t) && t >= 0 ? t : undefined;
};

/**
 * 读官方导出的索引（会校验 manifest 版本）。
 *
 * 错误分级：manifest 缺失/坏 JSON → missing-manifest；版本不是 3 → unsupported-version；
 * 索引缺失/坏 JSON/不是数组 → missing-index；没有任何可用会话 → no-conversations；
 * 条目加密/损坏/超上限 → 由 archive.read 抛出 unreadable-archive / too-large（整包失败）。
 *
 * @returns {{ manifest: object, rows: Array<{id:string, insertedAt:number|undefined, updatedAt:number|undefined}> }}
 */
export function readOfficialIndex(archive) {
  const manifest = parseJsonEntry(archive, 'manifest.json', E.MISSING_MANIFEST, '压缩包里没有 manifest.json');
  if (manifest?.export_format_version !== 3) {
    throw new ImportError(
      E.UNSUPPORTED_VERSION,
      `不支持的官方导出格式版本：${String(manifest?.export_format_version)}（只支持 export_format_version 3）`
    );
  }
  const index = parseJsonEntry(
    archive,
    'chat_session_index.json',
    E.MISSING_INDEX,
    '压缩包里没有可读的 chat_session_index.json'
  );
  if (!Array.isArray(index)) {
    throw new ImportError(E.MISSING_INDEX, 'chat_session_index.json 不是数组');
  }
  if (index.length === 0) throw new ImportError(E.NO_CONVERSATIONS, 'chat_session_index.json 里没有任何会话');
  const rows = [];
  const seen = new Set();
  for (const row of index) {
    if (!row || typeof row.id !== 'string' || !row.id) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push({ id: row.id, insertedAt: timeMs(row.inserted_at), updatedAt: timeMs(row.updated_at) });
  }
  if (rows.length === 0) throw new ImportError(E.NO_CONVERSATIONS, 'chat_session_index.json 没有列出任何可用会话');
  return { manifest, rows };
}

/** 读 chat_sessions/<id>.json；缺失或坏 JSON → no-conversations（单个会话读失败不致命） */
export function readOfficialSessionFile(archive, id) {
  return parseJsonEntry(
    archive,
    `chat_sessions/${id}.json`,
    E.NO_CONVERSATIONS,
    `压缩包里缺少会话文件：chat_sessions/${id}.json`
  );
}

/**
 * 列出官方导出里的会话（标题/更新时间/消息数）。
 *
 * 索引只保证 id 与时间；标题和消息数要读 chat_sessions/<id>.json。读单个会话失败只标记
 * 这一条（readable:false），不让整个列表失败——包括条目加密、损坏、超过 maxEntryBytes。
 * 压缩包/索引级错误仍整包抛出（inspect 读完会关掉自己打开的句柄；没有持久 fd）。
 *
 * @param {string} zipPath
 * @param {{maxArchiveBytes?:number, maxEntryBytes?:number, maxEntries?:number, maxCentralDirBytes?:number}} [opts]
 * @returns {{ manifest: object, sessions: Array<{number:number,id:string,insertedAt:number|undefined,updatedAt:number|undefined,title:string,messageCount:number,readable:boolean,error:string|null}> }}
 */
export function inspectOfficialExport(zipPath, opts = {}) {
  const archive = openExportArchive(zipPath, opts);
  try {
    const { manifest, rows } = readOfficialIndex(archive);
    const sessions = rows.map((row, index) => {
      const base = {
        number: index + 1,
        id: row.id,
        insertedAt: row.insertedAt,
        updatedAt: row.updatedAt,
        title: '',
        messageCount: 0,
        readable: true,
        error: null,
      };
      try {
        const file = readOfficialSessionFile(archive, row.id);
        base.title = typeof file?.title === 'string' ? file.title : '';
        base.messageCount = Array.isArray(file?.messages) ? file.messages.length : 0;
        if (!file || !Array.isArray(file.messages)) {
          base.readable = false;
          base.error = '会话文件结构不对（缺 messages）';
        }
      } catch (error) {
        base.readable = false;
        base.error = String(error?.message ?? error);
      }
      return base;
    });
    return { manifest, sessions };
  } finally {
    archive.close();
  }
}

/** 把 --pick 的每项（编号 1-based 或会话 id/前缀）解析成索引；解析不了返回 { error } */
export function resolveOfficialPicks(rows, pickList) {
  const picked = [];
  const seen = new Set();
  for (const raw of pickList) {
    const token = String(raw).trim();
    if (!token) continue;
    let row;
    const asNumber = /^\d+$/.test(token) ? Number(token) : NaN;
    if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= rows.length) row = rows[asNumber - 1];
    if (!row) row = rows.find((r) => r.id === token) ?? rows.find((r) => r.id.startsWith(token));
    if (!row) return { error: `--pick 里有一项找不到：${token}` };
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    picked.push(row);
  }
  return { rows: picked };
}
