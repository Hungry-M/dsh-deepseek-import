#!/usr/bin/env node
/**
 * test-official-archive.mjs — 0.6 F：fd 流式官方 ZIP 读取器（official-archive.mjs）
 *
 * 覆盖 spec §2.1 与 §7 F 清单：
 * - 不整包读文件（monkeypatch fs.readFileSync 对归档路径抛错；读取走位置读 fs.readSync）；
 *   打开/每次 read 的 fd 都是短命的，不调用 close() 也能在 Windows 上删除临时目录；
 * - 上限：maxArchiveBytes / maxEntryBytes / maxEntries / maxCentralDirBytes → too-large；
 *   归档大小检查先于 ZIP 结构检查；超大 manifest/index 整包 too-large，超大会话条目只标记不可读；
 * - stored / deflate / data descriptor / ZIP64（EOCD + locator + 0x0001 扩展字段，含只有部分字段是哨兵）；
 * - 错误分级：非 ZIP、EOCD 损坏、中央目录损坏/越界、重复条目、路径穿越、绝对路径、
 *   stored 大小不一致、加密、不支持的压缩方法、CRC 不符、大小不符、本地头损坏 → unreadable-archive；
 * - stream(handler)：单 fd 按中央目录顺序遍历、select/entry/reject、head cap（数字 N）、
 *   无 reject 时快速失败、回调返回 Promise 时转异步、signal 中止、summary 计数、finally 关 fd；
 * - inspectOfficialExport / readOfficialIndex / readOfficialSessionFile / resolveOfficialPicks 回归；
 * - 复用 verify/lib/official-fixture.mjs 的官方导出夹具（searchSession / toolOnlySession / writeOfficialZip）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { ImportError } from '../import-errors.mjs';
import {
  crc32 as crc32Ref,
  makeZip,
  officialMessage,
  officialSession,
  searchSession,
  toolOnlySession,
  writeOfficialZip,
} from './lib/official-fixture.mjs';
import {
  DEFAULT_LIMITS,
  LIMITS,
  MAX_ARCHIVE_BYTES,
  MAX_CENTRAL_DIR_BYTES,
  MAX_ENTRIES,
  MAX_ENTRY_BYTES,
  crc32,
  inspectOfficialExport,
  openExportArchive,
  readOfficialIndex,
  readOfficialSessionFile,
  resolveOfficialPicks,
} from '../official-archive.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail });

function expectError(fn) {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
}

/** 期望抛 ImportError 且 code 匹配（可选 message 片段） */
function checkError(name, fn, code, messagePart = '') {
  const error = expectError(fn);
  const ok =
    error instanceof ImportError &&
    error.code === code &&
    (!messagePart || String(error.message).includes(messagePart));
  check(name, ok, error ? `${error.code ?? error.name}: ${error.message}` : '没有抛错');
  return error;
}

// ================================================================ 测试专用 ZIP 构造/变异工具

/**
 * 通用 ZIP 构造器（仅供测试）：支持 stored/deflate、data descriptor、ZIP64 扩展字段与 ZIP64 EOCD。
 * @param {Array<{name:string, data:string|Buffer, method?:'deflate'|'stored'|0|8, flags?:number}>} entries
 */
function buildZip(entries, { zip64Extra = false, zip64Eocd = false, zip64Fields = ['uncomp', 'comp', 'offset'], dataDescriptor = false } = {}) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const item of entries) {
    const data = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data), 'utf8');
    const nameBuf = Buffer.from(item.name, 'utf8');
    const method = item.method === 'stored' || item.method === 0 ? 0 : 8;
    const body = method === 0 ? data : zlib.deflateRawSync(data);
    const crc = crc32Ref(data);
    const flags = (item.flags ?? 0) | 0x800 | (dataDescriptor ? 0x8 : 0);
    const version = zip64Extra || zip64Eocd ? 45 : 20;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(version, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(dataDescriptor ? 0 : crc, 14);
    local.writeUInt32LE(dataDescriptor ? 0 : body.length, 18);
    local.writeUInt32LE(dataDescriptor ? 0 : data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, body);
    if (dataDescriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(body.length, 8);
      dd.writeUInt32LE(data.length, 12);
      chunks.push(dd);
    }

    const useUncomp = zip64Extra && zip64Fields.includes('uncomp');
    const useComp = zip64Extra && zip64Fields.includes('comp');
    const useOffset = zip64Extra && zip64Fields.includes('offset');
    const values = [];
    if (useUncomp) values.push(BigInt(data.length));
    if (useComp) values.push(BigInt(body.length));
    if (useOffset) values.push(BigInt(offset));
    let extra = Buffer.alloc(0);
    if (zip64Extra) {
      const inner = Buffer.alloc(values.length * 8);
      values.forEach((value, i) => inner.writeBigUInt64LE(value, i * 8));
      extra = Buffer.alloc(4 + inner.length);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(inner.length, 2);
      inner.copy(extra, 4);
    }

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);
    cd.writeUInt16LE(version, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(useComp ? 0xffffffff : body.length, 20);
    cd.writeUInt32LE(useUncomp ? 0xffffffff : data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt32LE(useOffset ? 0xffffffff : offset, 42);
    central.push(cd, nameBuf, extra);
    offset += local.length + nameBuf.length + body.length + (dataDescriptor ? 16 : 0);
  }

  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const cdOffset = offset;
  const tail = [];
  if (zip64Eocd) {
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeUInt16LE(45, 12);
    z64.writeUInt16LE(45, 14);
    z64.writeUInt32LE(0, 16);
    z64.writeUInt32LE(0, 20);
    z64.writeBigUInt64LE(BigInt(entries.length), 24);
    z64.writeBigUInt64LE(BigInt(entries.length), 32);
    z64.writeBigUInt64LE(BigInt(cdSize), 40);
    z64.writeBigUInt64LE(BigInt(cdOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeUInt32LE(0, 4);
    locator.writeBigUInt64LE(BigInt(cdOffset + cdSize), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(z64, locator);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(zip64Eocd ? 0xffff : entries.length, 8);
  eocd.writeUInt16LE(zip64Eocd ? 0xffff : entries.length, 10);
  eocd.writeUInt32LE(zip64Eocd ? 0xffffffff : cdSize, 12);
  eocd.writeUInt32LE(zip64Eocd ? 0xffffffff : cdOffset, 16);
  return Buffer.concat([...chunks, ...central, ...tail, eocd]);
}

function findEocd(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) return i;
  }
  return -1;
}

/** 解析普通（非 ZIP64）ZIP 的中央目录，用于测试里定位/篡改字段。 */
function centralIndex(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('测试构造：找不到 EOCD');
  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({
      name,
      recordOffset: p,
      flagsOffset: p + 8,
      methodOffset: p + 10,
      crcOffset: p + 16,
      compSizeOffset: p + 20,
      uncompSizeOffset: p + 24,
      localOffsetOffset: p + 42,
      flags: buf.readUInt16LE(p + 8),
      method: buf.readUInt16LE(p + 10),
      crc: buf.readUInt32LE(p + 16),
      compSize: buf.readUInt32LE(p + 20),
      uncompSize: buf.readUInt32LE(p + 24),
      localOffset: buf.readUInt32LE(p + 42),
      nameLen,
      extraLen,
      commentLen,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { eocd, cdOffset, cdSize: buf.readUInt32LE(eocd + 12), entries };
}

function mutateZip(buffer, fn) {
  const copy = Buffer.from(buffer);
  fn(copy, centralIndex(copy));
  return copy;
}

/** 本地头 -> 数据起点（夹具写的本地头没有 extra 字段） */
function localDataStart(buf, entry) {
  const localNameLen = buf.readUInt16LE(entry.localOffset + 26);
  const localExtraLen = buf.readUInt16LE(entry.localOffset + 28);
  return entry.localOffset + 30 + localNameLen + localExtraLen;
}

// ================================================================ 0. 源码/常量/工具

const source = fs.readFileSync(new URL('../official-archive.mjs', import.meta.url), 'utf8');
check('源码不整文件读取归档（无 readFileSync / readFile / createReadStream）', !/readFileSync|readFile\s*\(|createReadStream/.test(source));

check(
  '默认上限：5 GiB / 256 MiB / 100000 / 64 MiB',
  MAX_ARCHIVE_BYTES === 5 * 1024 ** 3 &&
    MAX_ENTRY_BYTES === 256 * 1024 ** 2 &&
    MAX_ENTRIES === 100000 &&
    MAX_CENTRAL_DIR_BYTES === 64 * 1024 ** 2 &&
    LIMITS.maxArchiveBytes === MAX_ARCHIVE_BYTES &&
    DEFAULT_LIMITS.maxEntryBytes === MAX_ENTRY_BYTES,
  `${MAX_ARCHIVE_BYTES} / ${MAX_ENTRY_BYTES} / ${MAX_ENTRIES} / ${MAX_CENTRAL_DIR_BYTES}`
);
check('crc32 与夹具参考实现一致（"123456789" → 0xcbf43926）', crc32(Buffer.from('123456789')) === 0xcbf43926 && crc32(Buffer.from('123456789')) === crc32Ref(Buffer.from('123456789')));
check('crc32 空缓冲为 0', crc32(Buffer.alloc(0)) === 0);

// ================================================================ 1. 夹具

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-official-archive-'));
const mainDir = path.join(root, 'main');
fs.mkdirSync(mainDir);

const search = searchSession();
const toolOnly = toolOnlySession();

const pngBytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) & 0xff));
const noteBytes = Buffer.from('附件说明：stored 与 deflate 的混合内容。', 'utf8');
const bigRandom = Buffer.alloc(300 * 1024);
{
  let x = 0x12345678;
  for (let i = 0; i < bigRandom.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    bigRandom[i] = (x >>> 16) & 0xff;
  }
}

const mainFixture = writeOfficialZip(mainDir, {
  sessions: [search, toolOnly],
  index: [
    { id: 'chat-search', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-05T00:00:00Z' },
    { id: 'chat-tool-only', inserted_at: '2025-01-02T00:00:00Z', updated_at: '2025-01-04T00:00:00Z' },
  ],
  extraEntries: [
    ['chat_sessions/chat-search_files/f1.png', pngBytes, 'stored'],
    ['notes.txt', noteBytes, 'deflate'],
    ['chat_sessions/chat-search_files/big.bin', bigRandom, 'deflate'],
    ['raw-big.bin', bigRandom, 'stored'],
  ],
});
const { zipPath, buffer: mainZipBuffer } = mainFixture;
const mainCentral = centralIndex(mainZipBuffer);
const mainEntry = (name) => mainCentral.entries.find((entry) => entry.name === name);
const expectedNames = [
  'manifest.json',
  'chat_session_index.json',
  'chat_sessions/chat-search.json',
  'chat_sessions/chat-tool-only.json',
  'chat_sessions/chat-search_files/f1.png',
  'notes.txt',
  'chat_sessions/chat-search_files/big.bin',
  'raw-big.bin',
];
check('夹具：8 个条目（含 stored 与 deflate）', mainCentral.entries.length === 8 && mainCentral.entries.map((e) => e.name).join('|') === expectedNames.join('|'));

// ================================================================ 2. open / names / has / read（stored + deflate + 分块）

const archive = openExportArchive(zipPath);
check('names() 按中央目录顺序返回', archive.names().join('|') === expectedNames.join('|'), archive.names().join('|'));
check('has() 精确匹配', archive.has('manifest.json') && archive.has('chat_sessions/chat-search.json') && !archive.has('nope.json') && !archive.has('manifest'));

const manifestBytes = archive.read('manifest.json');
const indexBytes = archive.read('chat_session_index.json');
const searchBytes = archive.read('chat_sessions/chat-search.json');
const toolOnlyBytes = archive.read('chat_sessions/chat-tool-only.json');
const pngRead = archive.read('chat_sessions/chat-search_files/f1.png');
const noteRead = archive.read('notes.txt');
const bigDeflateRead = archive.read('chat_sessions/chat-search_files/big.bin');
const bigStoredRead = archive.read('raw-big.bin');
const sessionMin = Math.min(searchBytes.length, toolOnlyBytes.length);

check('read(manifest.json) 是 Buffer 且是合法 JSON', Buffer.isBuffer(manifestBytes) && JSON.parse(manifestBytes.toString('utf8')).export_format_version === 3);
check('read 缺失条目返回 null', archive.read('missing.json') === null && archive.read('chat_sessions/missing.json') === null);
check('stored 条目字节完全一致（4096 字节）', pngRead.equals(pngBytes), `len=${pngRead?.length}`);
check('deflate 条目字节完全一致（note）', noteRead.equals(noteBytes));
check('deflate 大条目（300 KiB，跨 64 KiB 读块）字节一致', bigDeflateRead.equals(bigRandom), `len=${bigDeflateRead?.length}`);
check('stored 大条目（300 KiB，跨 64 KiB 读块）字节一致', bigStoredRead.equals(bigRandom), `len=${bigStoredRead?.length}`);
check('deflate 会话 JSON 与工具会话 JSON 内容一致', JSON.parse(searchBytes.toString('utf8')).id === 'chat-search' && JSON.parse(toolOnlyBytes.toString('utf8')).id === 'chat-tool-only');
check('read(name, {signal}) 未中止时正常', archive.read('manifest.json', { signal: new AbortController().signal }).equals(manifestBytes));
check('close() 幂等且之后仍可读（无持久 fd）', (() => {
  archive.close();
  archive.close();
  return archive.read('manifest.json').equals(manifestBytes);
})());

// ================================================================ 3. 不整包读文件 + 短命 fd

{
  const originalReadFileSync = fs.readFileSync;
  const originalReadSync = fs.readSync;
  const originalOpenSync = fs.openSync;
  const originalCloseSync = fs.closeSync;
  const forbidden = path.resolve(zipPath);
  let wholeFileReads = 0;
  let positionalReads = 0;
  let opens = 0;
  let closes = 0;
  fs.readFileSync = function patchedReadFileSync(target, ...args) {
    if (typeof target === 'string' && path.resolve(target) === forbidden) {
      wholeFileReads += 1;
      throw new Error('禁止整文件读取官方导出 ZIP');
    }
    return originalReadFileSync.call(fs, target, ...args);
  };
  fs.readSync = function patchedReadSync(...args) {
    positionalReads += 1;
    return originalReadSync.apply(fs, args);
  };
  fs.openSync = function patchedOpenSync(...args) {
    opens += 1;
    return originalOpenSync.apply(fs, args);
  };
  fs.closeSync = function patchedCloseSync(...args) {
    closes += 1;
    return originalCloseSync.apply(fs, args);
  };
  let report;
  let streamSummary;
  let namesRead = 0;
  try {
    report = inspectOfficialExport(zipPath);
    const handle = openExportArchive(zipPath);
    for (const name of handle.names()) {
      handle.read(name);
      namesRead += 1;
    }
    streamSummary = handle.stream({ entry: () => {} });
    handle.close();
  } finally {
    fs.readFileSync = originalReadFileSync;
    fs.readSync = originalReadSync;
    fs.openSync = originalOpenSync;
    fs.closeSync = originalCloseSync;
  }
  check('禁止整文件读取时 inspect / open / read / stream 全部成功', report.sessions.length === 2 && namesRead === 8 && streamSummary.read === 8 && streamSummary.total === 8, JSON.stringify(streamSummary));
  check('归档路径从未传给 fs.readFileSync', wholeFileReads === 0, `wholeFileReads=${wholeFileReads}`);
  check('读取走位置读 fs.readSync（不是空实现）', positionalReads > 20, `readSync=${positionalReads}`);
  check('全部 fd 都成对关闭（openSync === closeSync，> 8 次）', opens > 8 && opens === closes, `open=${opens} close=${closes}`);
}

// ================================================================ 4. 上限（too-large）

{
  const zipSize = mainZipBuffer.length;
  check('maxArchiveBytes 等于文件大小可打开', openExportArchive(zipPath, { maxArchiveBytes: zipSize }).has('manifest.json'));
  checkError('maxArchiveBytes 小于文件大小 → too-large', () => openExportArchive(zipPath, { maxArchiveBytes: zipSize - 1 }), 'too-large', '压缩包过大');
  checkError('maxArchiveBytes = 0 → too-large', () => openExportArchive(zipPath, { maxArchiveBytes: 0 }), 'too-large');

  const garbagePath = path.join(mainDir, 'garbage-100.bin');
  fs.writeFileSync(garbagePath, Buffer.alloc(100, 0x41));
  checkError('归档大小检查先于 ZIP 结构检查（100 字节垃圾，上限 50 → too-large）', () => openExportArchive(garbagePath, { maxArchiveBytes: 50 }), 'too-large');
  checkError('没有上限覆盖时垃圾文件 → unreadable-archive', () => openExportArchive(garbagePath), 'unreadable-archive');

  check('maxEntries 等于条目数可打开', openExportArchive(zipPath, { maxEntries: 8 }).names().length === 8);
  checkError('maxEntries 小于条目数 → too-large', () => openExportArchive(zipPath, { maxEntries: 7 }), 'too-large', '条目数量过多');

  const cdSize = mainCentral.cdSize;
  check('maxCentralDirBytes 等于中央目录大小可打开', openExportArchive(zipPath, { maxCentralDirBytes: cdSize }).names().length === 8);
  checkError('maxCentralDirBytes 小于中央目录 → too-large', () => openExportArchive(zipPath, { maxCentralDirBytes: cdSize - 1 }), 'too-large', '中央目录过大');

  checkError('非法上限值 → invalid-argument', () => openExportArchive(zipPath, { maxEntryBytes: -1 }), 'invalid-argument');
  checkError('非法上限类型 → invalid-argument', () => openExportArchive(zipPath, { maxArchiveBytes: '5G' }), 'invalid-argument');

  // maxEntryBytes：index 放得下、会话放不下
  check('夹具大小关系：manifest < index < 最小会话条目', manifestBytes.length < indexBytes.length && indexBytes.length < sessionMin, `manifest=${manifestBytes.length} index=${indexBytes.length} sessionMin=${sessionMin}`);
  const sessionLimit = sessionMin - 1;
  const capped = openExportArchive(zipPath, { maxEntryBytes: sessionLimit });
  check('maxEntryBytes 不阻止打开压缩包', capped.has('chat_sessions/chat-search.json'));
  check('maxEntryBytes 内条目正常读取', capped.read('manifest.json').equals(manifestBytes) && capped.read('chat_session_index.json').equals(indexBytes));
  checkError('会话条目超过 maxEntryBytes → read 抛 too-large', () => capped.read('chat_sessions/chat-search.json'), 'too-large', '条目过大');
  checkError('附件条目超过 maxEntryBytes → read 抛 too-large', () => capped.read('chat_sessions/chat-search_files/big.bin'), 'too-large');

  const cappedReport = inspectOfficialExport(zipPath, { maxEntryBytes: sessionLimit });
  check(
    'inspect：超大会话条目只标记该条不可读（readable:false，列表成功）',
    cappedReport.sessions.length === 2 &&
      cappedReport.sessions.every((s) => s.readable === false && s.error.includes('过大') && s.title === '' && s.messageCount === 0),
    JSON.stringify(cappedReport.sessions.map((s) => [s.id, s.readable, s.error]))
  );

  checkError('超大 manifest → inspect 整包 too-large', () => inspectOfficialExport(zipPath, { maxEntryBytes: manifestBytes.length - 1 }), 'too-large');
  check('manifest 比 index 小至少 2 字节（用于 index 单独超限测试）', manifestBytes.length <= indexBytes.length - 2, `manifest=${manifestBytes.length} index=${indexBytes.length}`);
  checkError('超大 index → inspect 整包 too-large', () => inspectOfficialExport(zipPath, { maxEntryBytes: indexBytes.length - 1 }), 'too-large');
  checkError('inspect 转发 maxArchiveBytes 覆盖', () => inspectOfficialExport(zipPath, { maxArchiveBytes: 10 }), 'too-large');
}

// ================================================================ 5. 归档 / 条目级错误（unreadable-archive）

const errorsDir = path.join(root, 'errors');
fs.mkdirSync(errorsDir);
const writeZipFile = (name, buffer) => {
  const file = path.join(errorsDir, name);
  fs.writeFileSync(file, buffer);
  return file;
};

const errZips = {};

errZips.notZip = writeZipFile('not-zip.bin', Buffer.from('definitely not a zip archive, just plain text padding'));
errZips.tiny = writeZipFile('tiny.zip', Buffer.from('tiny'));
errZips.empty = writeZipFile('empty.zip', Buffer.alloc(0));
errZips.corruptEocd = writeZipFile('corrupt-eocd.zip', mutateZip(mainZipBuffer, (buf, ci) => buf.writeUInt32LE(0xdeadbeef, ci.eocd)));
errZips.truncated = writeZipFile('truncated.zip', mainZipBuffer.subarray(0, mainZipBuffer.length - 8));
errZips.trailingJunk = writeZipFile('trailing-junk.zip', Buffer.concat([mainZipBuffer, Buffer.from('junk')]));
errZips.corruptCdSig = writeZipFile('corrupt-cd-sig.zip', mutateZip(mainZipBuffer, (buf, ci) => buf.writeUInt32LE(0x02014b51, ci.entries[0].recordOffset)));
errZips.cdOutOfRange = writeZipFile('cd-out-of-range.zip', mutateZip(mainZipBuffer, (buf, ci) => buf.writeUInt32LE(buf.length - 10, ci.eocd + 16)));
errZips.cdTooManyEntries = writeZipFile(
  'cd-too-many-entries.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    buf.writeUInt16LE(ci.entries.length + 1, ci.eocd + 8);
    buf.writeUInt16LE(ci.entries.length + 1, ci.eocd + 10);
  })
);
errZips.dup = writeZipFile(
  'dup-entry.zip',
  makeZip([
    ['manifest.json', '{"export_format_version":3}', 'stored'],
    ['manifest.json', '{"export_format_version":3}', 'stored'],
  ])
);
errZips.storedMismatch = writeZipFile(
  'stored-size-mismatch.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const png = ci.entries.find((e) => e.name === 'chat_sessions/chat-search_files/f1.png');
    buf.writeUInt32LE(png.compSize + 1, png.compSizeOffset);
  })
);
errZips.encryptedManifest = writeZipFile(
  'encrypted-manifest.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const manifest = ci.entries.find((e) => e.name === 'manifest.json');
    buf.writeUInt16LE(manifest.flags | 0x1, manifest.flagsOffset);
  })
);
errZips.encryptedIndex = writeZipFile(
  'encrypted-index.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const index = ci.entries.find((e) => e.name === 'chat_session_index.json');
    buf.writeUInt16LE(index.flags | 0x1, index.flagsOffset);
  })
);
errZips.encryptedSession = writeZipFile(
  'encrypted-session.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt16LE(session.flags | 0x1, session.flagsOffset);
  })
);
errZips.unsupportedMethod = writeZipFile(
  'unsupported-method.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const notes = ci.entries.find((e) => e.name === 'notes.txt');
    buf.writeUInt16LE(12, notes.methodOffset);
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt16LE(12, session.methodOffset);
  })
);
errZips.crcBadStored = writeZipFile(
  'crc-bad-stored.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const png = ci.entries.find((e) => e.name === 'chat_sessions/chat-search_files/f1.png');
    buf[localDataStart(buf, png)] ^= 0xff;
  })
);
errZips.crcBadDeflate = writeZipFile(
  'crc-bad-deflate.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt32LE((session.crc ^ 0x1) >>> 0, session.crcOffset);
  })
);
errZips.sizeMismatch = writeZipFile(
  'size-mismatch-deflate.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt32LE(searchBytes.length - 1, session.uncompSizeOffset);
  })
);
errZips.corruptDeflate = writeZipFile(
  'corrupt-deflate-data.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const notes = ci.entries.find((e) => e.name === 'notes.txt');
    buf[localDataStart(buf, notes)] = 0xff; // 保留块类型 3 → 非法块
  })
);
errZips.corruptLocalHeader = writeZipFile(
  'corrupt-local-header.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt32LE(0x04034b51, session.localOffset);
  })
);
errZips.bogusLocalOffset = writeZipFile(
  'bogus-local-offset.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt32LE(buf.length + 100, session.localOffsetOffset);
  })
);
errZips.multiDisk = writeZipFile('multi-disk.zip', mutateZip(mainZipBuffer, (buf, ci) => buf.writeUInt16LE(1, ci.eocd + 4)));
errZips.zip64SentinelNoLocator = writeZipFile(
  'zip64-sentinel-no-locator.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    buf.writeUInt16LE(0xffff, ci.eocd + 8);
    buf.writeUInt16LE(0xffff, ci.eocd + 10);
  })
);
errZips.localEncryptedManifest = writeZipFile(
  'local-encrypted-manifest.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const manifest = ci.entries.find((e) => e.name === 'manifest.json');
    buf.writeUInt16LE(buf.readUInt16LE(manifest.localOffset + 6) | 0x1, manifest.localOffset + 6);
  })
);
errZips.cdTooShort = writeZipFile('cd-too-short.zip', mutateZip(mainZipBuffer, (buf, ci) => buf.writeUInt32LE(10, ci.eocd + 12)));
errZips.compSizeUnreasonable = writeZipFile(
  'comp-size-unreasonable.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    const session = ci.entries.find((e) => e.name === 'chat_sessions/chat-search.json');
    buf.writeUInt32LE(searchBytes.length * 2 + 1000, session.compSizeOffset);
  })
);
errZips.dataOutOfBounds = writeZipFile(
  'data-out-of-bounds.zip',
  mutateZip(mainZipBuffer, (buf, ci) => {
    // 把最后一个 stored 条目改报为 deflate，大小都报 400000（仍在上界内），数据越过文件末尾
    const rawBig = ci.entries.find((e) => e.name === 'raw-big.bin');
    buf.writeUInt16LE(8, rawBig.methodOffset);
    buf.writeUInt32LE(400000, rawBig.compSizeOffset);
    buf.writeUInt32LE(400000, rawBig.uncompSizeOffset);
  })
);

checkError('不存在的文件 → read-failed', () => openExportArchive(path.join(errorsDir, 'does-not-exist.zip')), 'read-failed');
{
  const dirError = expectError(() => openExportArchive(errorsDir));
  check('传目录 → read-failed 或 unreadable-archive', dirError instanceof ImportError && ['read-failed', 'unreadable-archive'].includes(dirError.code), dirError ? `${dirError.code}: ${dirError.message}` : '没有抛错');
}
checkError('非 ZIP 文本 → unreadable-archive', () => openExportArchive(errZips.notZip), 'unreadable-archive');
checkError('不足 22 字节 → unreadable-archive', () => openExportArchive(errZips.tiny), 'unreadable-archive');
checkError('空文件 → unreadable-archive', () => openExportArchive(errZips.empty), 'unreadable-archive');
checkError('EOCD 签名损坏 → unreadable-archive', () => openExportArchive(errZips.corruptEocd), 'unreadable-archive');
checkError('文件被截断（EOCD 丢失）→ unreadable-archive', () => openExportArchive(errZips.truncated), 'unreadable-archive');
checkError('EOCD 后有尾随垃圾 → unreadable-archive', () => openExportArchive(errZips.trailingJunk), 'unreadable-archive');
checkError('中央目录签名损坏 → unreadable-archive（中央目录损坏）', () => openExportArchive(errZips.corruptCdSig), 'unreadable-archive', '中央目录损坏');
checkError('中央目录越界 → unreadable-archive', () => openExportArchive(errZips.cdOutOfRange), 'unreadable-archive', '中央目录超出文件范围');
checkError('EOCD 声称的条目数多于实际 → unreadable-archive', () => openExportArchive(errZips.cdTooManyEntries), 'unreadable-archive', '中央目录损坏');
checkError('重复条目名 → unreadable-archive', () => openExportArchive(errZips.dup), 'unreadable-archive', '重复条目');
checkError('stored 条目压缩/原始大小不一致 → unreadable-archive（打开时）', () => openExportArchive(errZips.storedMismatch), 'unreadable-archive', '存储条目大小不一致');
checkError('分卷 ZIP（EOCD 磁盘号非 0）→ unreadable-archive', () => openExportArchive(errZips.multiDisk), 'unreadable-archive', '分卷');
checkError('ZIP64 哨兵值但没有 locator → unreadable-archive', () => openExportArchive(errZips.zip64SentinelNoLocator), 'unreadable-archive', 'ZIP64');
checkError('中央目录大小被改小 → unreadable-archive（中央目录损坏）', () => openExportArchive(errZips.cdTooShort), 'unreadable-archive', '中央目录损坏');
checkError('空条目名 → unreadable-archive', () => openExportArchive(writeZipFile('empty-name.zip', makeZip([['', 'x', 'stored']]))), 'unreadable-archive', '空文件名');
checkError('本地头标记加密（中央目录未标）→ unreadable-archive', () => openExportArchive(errZips.localEncryptedManifest).read('manifest.json'), 'unreadable-archive', '加密');
checkError('deflate 压缩后大小不合理 → unreadable-archive', () => openExportArchive(errZips.compSizeUnreasonable).read('chat_sessions/chat-search.json'), 'unreadable-archive', '压缩后大小不合理');
checkError('条目数据越界 → unreadable-archive', () => openExportArchive(errZips.dataOutOfBounds).read('raw-big.bin'), 'unreadable-archive', '条目数据越界');

// 路径穿越 / 绝对路径
for (const badName of ['../evil.txt', 'chat_sessions/../../evil.json', '/abs.txt', '//share/evil.txt', 'C:/windows/evil.txt', 'a\\..\\b.txt', '..\\evil.txt']) {
  const badPath = writeZipFile(`bad-name-${Buffer.from(badName).toString('hex')}.zip`, makeZip([[badName, 'x', 'stored']]));
  checkError(`非法条目名被拒：${badName}`, () => openExportArchive(badPath), 'unreadable-archive', '路径非法');
}

// 加密 / 方法 / CRC / 大小 / 本地头（打开成功，read 时报错）
const encryptedManifestArchive = openExportArchive(errZips.encryptedManifest);
checkError('加密 manifest：read → unreadable-archive', () => encryptedManifestArchive.read('manifest.json'), 'unreadable-archive', '加密');
checkError('加密 manifest：readOfficialIndex 抛 unreadable-archive（不是 missing-manifest）', () => readOfficialIndex(encryptedManifestArchive), 'unreadable-archive', '加密');
checkError('加密 manifest：inspect 整包 unreadable-archive', () => inspectOfficialExport(errZips.encryptedManifest), 'unreadable-archive', '加密');

const encryptedIndexArchive = openExportArchive(errZips.encryptedIndex);
checkError('加密 index：readOfficialIndex 抛 unreadable-archive（不是 missing-index）', () => readOfficialIndex(encryptedIndexArchive), 'unreadable-archive', '加密');

const encryptedSessionArchive = openExportArchive(errZips.encryptedSession);
check('加密会话：打开压缩包仍成功（不因单条加密整包失败）', encryptedSessionArchive.has('chat_sessions/chat-search.json'));
checkError('加密会话：read → unreadable-archive', () => encryptedSessionArchive.read('chat_sessions/chat-search.json'), 'unreadable-archive', '加密');
{
  const report = inspectOfficialExport(errZips.encryptedSession);
  check(
    '加密会话：inspect 只标记该条不可读，其它会话正常',
    report.sessions.length === 2 && report.sessions[0].readable === false && report.sessions[0].error.includes('加密') && report.sessions[1].readable === true && report.sessions[1].title === '只调用工具',
    JSON.stringify(report.sessions.map((s) => [s.id, s.readable, s.error]))
  );
}

const methodArchive = openExportArchive(errZips.unsupportedMethod);
checkError('不支持的压缩方法 12：read → unreadable-archive', () => methodArchive.read('notes.txt'), 'unreadable-archive', '不支持的 ZIP 压缩方法 12');
checkError('不支持压缩方法的会话：read → unreadable-archive', () => methodArchive.read('chat_sessions/chat-search.json'), 'unreadable-archive', '不支持的 ZIP 压缩方法 12');
{
  const report = inspectOfficialExport(errZips.unsupportedMethod);
  check(
    '不支持压缩方法的会话：inspect 标记该条不可读，另一条照常',
    report.sessions[0].readable === false && report.sessions[0].error.includes('不支持的 ZIP 压缩方法') && report.sessions[1].readable === true,
    JSON.stringify(report.sessions.map((s) => [s.id, s.readable, s.error]))
  );
}

checkError('stored 条目 CRC 不符 → unreadable-archive', () => openExportArchive(errZips.crcBadStored).read('chat_sessions/chat-search_files/f1.png'), 'unreadable-archive', 'CRC');
checkError('deflate 条目 CRC 不符 → unreadable-archive', () => openExportArchive(errZips.crcBadDeflate).read('chat_sessions/chat-search.json'), 'unreadable-archive', 'CRC');
checkError('deflate 解压后大小不符 → unreadable-archive', () => openExportArchive(errZips.sizeMismatch).read('chat_sessions/chat-search.json'), 'unreadable-archive', '大小不符');
checkError('deflate 数据损坏 → unreadable-archive', () => openExportArchive(errZips.corruptDeflate).read('notes.txt'), 'unreadable-archive');
checkError('本地头签名损坏 → unreadable-archive', () => openExportArchive(errZips.corruptLocalHeader).read('chat_sessions/chat-search.json'), 'unreadable-archive', '条目头损坏');
checkError('本地头偏移越界 → unreadable-archive', () => openExportArchive(errZips.bogusLocalOffset).read('chat_sessions/chat-search.json'), 'unreadable-archive', '条目头损坏');
{
  const report = inspectOfficialExport(errZips.crcBadDeflate);
  check(
    '坏 CRC 会话：inspect 标记该条不可读，另一条照常',
    report.sessions[0].readable === false && report.sessions[0].error.includes('CRC') && report.sessions[1].readable === true,
    JSON.stringify(report.sessions.map((s) => [s.id, s.readable, s.error]))
  );
}
{
  const report = inspectOfficialExport(errZips.corruptLocalHeader);
  check(
    '本地头损坏会话：inspect 标记该条不可读',
    report.sessions[0].readable === false && report.sessions[0].error.includes('条目头损坏'),
    JSON.stringify(report.sessions.map((s) => [s.id, s.readable, s.error]))
  );
}

// ================================================================ 6. manifest / index / 会话结构错误

const metaDir = path.join(root, 'meta');
fs.mkdirSync(metaDir);
const writeMeta = (name, entries) => {
  const file = path.join(metaDir, name);
  fs.writeFileSync(file, makeZip(entries));
  return file;
};
const manifestOk = ['manifest.json', JSON.stringify({ export_format_version: 3 }), 'stored'];

checkError('缺 manifest.json → missing-manifest', () => inspectOfficialExport(writeMeta('no-manifest.zip', [['chat_session_index.json', '[]']])), 'missing-manifest');
checkError('manifest.json 坏 JSON → missing-manifest', () => inspectOfficialExport(writeMeta('bad-manifest.zip', [['manifest.json', '{not json'], ['chat_session_index.json', '[]']])), 'missing-manifest');
checkError('export_format_version=2 → unsupported-version', () => inspectOfficialExport(writeMeta('v2.zip', [['manifest.json', JSON.stringify({ export_format_version: 2 }), 'stored'], ['chat_session_index.json', '[]']])), 'unsupported-version');
checkError('export_format_version="3"（字符串）→ unsupported-version', () => inspectOfficialExport(writeMeta('v3-string.zip', [['manifest.json', JSON.stringify({ export_format_version: '3' }), 'stored'], ['chat_session_index.json', '[]']])), 'unsupported-version');
checkError('缺 chat_session_index.json → missing-index', () => inspectOfficialExport(writeMeta('no-index.zip', [manifestOk])), 'missing-index');
checkError('index 坏 JSON → missing-index', () => inspectOfficialExport(writeMeta('bad-index.zip', [manifestOk, ['chat_session_index.json', '[{oops']])), 'missing-index');
checkError('index 不是数组 → missing-index', () => inspectOfficialExport(writeMeta('index-object.zip', [manifestOk, ['chat_session_index.json', '{"rows":[]}']])), 'missing-index');
checkError('index 空数组 → no-conversations', () => inspectOfficialExport(writeMeta('index-empty.zip', [manifestOk, ['chat_session_index.json', '[]']])), 'no-conversations');
checkError('index 没有可用行 → no-conversations', () => inspectOfficialExport(writeMeta('index-no-rows.zip', [manifestOk, ['chat_session_index.json', JSON.stringify([{}, null, { id: '' }, { id: 5 }])]])), 'no-conversations');

// BOM 容忍 + 行去重/非法行跳过 + 时间解析
{
  const file = path.join(metaDir, 'bom-dedupe.zip');
  fs.writeFileSync(
    file,
    makeZip([
      ['manifest.json', `\uFEFF${JSON.stringify({ export_format_version: 3 })}`, 'stored'],
      [
        'chat_session_index.json',
        `\uFEFF${JSON.stringify([
          { id: 's1', inserted_at: '2025-04-01T00:00:00Z', updated_at: '2025-04-02T00:00:00Z' },
          { id: 's1', inserted_at: '1999-01-01T00:00:00Z', updated_at: '1999-01-01T00:00:00Z' },
          { id: 's2', inserted_at: 'not-a-date', updated_at: 1710000000000 },
          null,
          { id: '' },
        ])}`,
      ],
      ['chat_sessions/s1.json', JSON.stringify(officialSession({ id: 's1', title: 'BOM 会话一', current: 2, messages: [officialMessage(1, null, 'USER', '2025-04-01T00:00:01Z', [{ type: 'REQUEST', content: 'q1' }]), officialMessage(2, 1, 'ASSISTANT', '2025-04-01T00:00:02Z', [{ type: 'RESPONSE', content: 'a1' }])] }))],
      ['chat_sessions/s2.json', JSON.stringify(officialSession({ id: 's2', title: 'BOM 会话二', current: 2, messages: [officialMessage(1, null, 'USER', '2025-04-01T00:00:01Z', [{ type: 'REQUEST', content: 'q2' }]), officialMessage(2, 1, 'ASSISTANT', '2025-04-01T00:00:02Z', [{ type: 'RESPONSE', content: 'a2' }])] }))],
    ])
  );
  const report = inspectOfficialExport(file);
  check(
    'BOM 可读；重复 id 去重（保留首行时间）；非法行跳过；无效时间 → undefined；数字时间保留',
    report.sessions.length === 2 &&
      report.sessions[0].id === 's1' &&
      report.sessions[0].updatedAt === Date.parse('2025-04-02T00:00:00Z') &&
      report.sessions[0].title === 'BOM 会话一' &&
      report.sessions[1].id === 's2' &&
      report.sessions[1].insertedAt === undefined &&
      report.sessions[1].updatedAt === 1710000000000 &&
      report.sessions[1].title === 'BOM 会话二',
    JSON.stringify(report.sessions.map((s) => [s.id, s.insertedAt, s.updatedAt, s.title]))
  );
}

// 会话文件缺失 / 坏 JSON / 缺 messages
{
  const missingFile = writeOfficialZip(metaDir, {
    sessions: [search],
    zipName: 'missing-session.zip',
    index: [
      { id: 'chat-search', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-05T00:00:00Z' },
      { id: 'chat-missing', inserted_at: '2025-01-02T00:00:00Z', updated_at: '2025-01-04T00:00:00Z' },
    ],
  }).zipPath;
  const report = inspectOfficialExport(missingFile);
  check(
    '缺会话文件的条目：readable:false、error 含「缺少会话文件」、不拖垮其它行',
    report.sessions.length === 2 && report.sessions[0].readable === true && report.sessions[1].readable === false && report.sessions[1].error.includes('缺少会话文件') && report.sessions[1].title === '' && report.sessions[1].messageCount === 0,
    JSON.stringify(report.sessions.map((s) => [s.id, s.readable, s.error]))
  );
  const missingArchive = openExportArchive(missingFile);
  checkError('readOfficialSessionFile 缺文件 → no-conversations（含「缺少会话文件」）', () => readOfficialSessionFile(missingArchive, 'chat-missing'), 'no-conversations', '缺少会话文件');

  const badSessionFile = writeMeta('bad-session-json.zip', [
    manifestOk,
    ['chat_session_index.json', JSON.stringify([{ id: 'bad' }])],
    ['chat_sessions/bad.json', '{not json'],
  ]);
  const badReport = inspectOfficialExport(badSessionFile);
  check('坏 JSON 会话：readable:false 且 error 含「不是合法 JSON」', badReport.sessions[0].readable === false && badReport.sessions[0].error.includes('不是合法 JSON'), badReport.sessions[0].error);
  checkError('readOfficialSessionFile 坏 JSON → no-conversations', () => readOfficialSessionFile(openExportArchive(badSessionFile), 'bad'), 'no-conversations', '不是合法 JSON');

  const noMessagesFile = writeMeta('no-messages.zip', [
    manifestOk,
    ['chat_session_index.json', JSON.stringify([{ id: 'empty' }])],
    ['chat_sessions/empty.json', JSON.stringify({ id: 'empty', title: '无消息' })],
  ]);
  const noMsgReport = inspectOfficialExport(noMessagesFile);
  check(
    '会话缺 messages：readable:false、保留标题、messageCount=0、error 含结构文案',
    noMsgReport.sessions[0].readable === false && noMsgReport.sessions[0].error === '会话文件结构不对（缺 messages）' && noMsgReport.sessions[0].title === '无消息' && noMsgReport.sessions[0].messageCount === 0,
    JSON.stringify(noMsgReport.sessions[0])
  );
}

// ================================================================ 7. ZIP64 / data descriptor

const z64Dir = path.join(root, 'zip64');
fs.mkdirSync(z64Dir);
const z64Session = officialSession({
  id: 'chat-z64',
  title: 'ZIP64 会话',
  current: 2,
  messages: [
    officialMessage(1, null, 'USER', '2025-03-01T00:00:01Z', [{ type: 'REQUEST', content: 'ZIP64 问题' }]),
    officialMessage(2, 1, 'ASSISTANT', '2025-03-01T00:00:02Z', [{ type: 'RESPONSE', content: 'ZIP64 回答' }, { type: 'THINK', content: 'ZIP64 思考', elapsed_secs: 1 }]),
  ],
});
const z64Att = Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 13 + 7) & 0xff));
const z64Entries = [
  { name: 'manifest.json', data: JSON.stringify({ export_format_version: 3 }), method: 'stored' },
  { name: 'chat_session_index.json', data: JSON.stringify([{ id: 'chat-z64', inserted_at: '2025-03-01T00:00:00Z', updated_at: '2025-03-02T00:00:00Z' }]), method: 'deflate' },
  { name: 'chat_sessions/chat-z64.json', data: JSON.stringify(z64Session), method: 'deflate' },
  { name: 'chat_sessions/chat-z64_files/a.bin', data: z64Att, method: 'stored' },
];
const z64Expected = new Map(z64Entries.map((entry) => [entry.name, Buffer.from(entry.data)]));
const writeZ64 = (name, options) => {
  const file = path.join(z64Dir, name);
  fs.writeFileSync(file, buildZip(z64Entries, options));
  return file;
};
const checkZ64Reads = (label, file, options) => {
  const handle = openExportArchive(file, options);
  const allEqual = handle.names().every((name) => handle.read(name).equals(z64Expected.get(name)));
  const summary = handle.stream({ entry: () => {} });
  const report = inspectOfficialExport(file, options);
  const session = report.sessions[0];
  check(
    `ZIP64 ${label}：条目可读、stream 4 条、inspect 正确`,
    allEqual && handle.names().length === 4 && summary.total === 4 && summary.read === 4 && report.sessions.length === 1 && session.id === 'chat-z64' && session.title === 'ZIP64 会话' && session.messageCount === 2 && session.readable === true,
    JSON.stringify({ allEqual, count: handle.names().length, summary, session: session ? [session.id, session.title, session.messageCount, session.readable] : null })
  );
  handle.close();
};

const z64FullPath = writeZ64('full.zip', { zip64Extra: true, zip64Eocd: true });
checkZ64Reads('完整（扩展字段 + ZIP64 EOCD）', z64FullPath);
const z64EocdOnlyPath = writeZ64('eocd-only.zip', { zip64Eocd: true });
checkZ64Reads('仅 ZIP64 EOCD（CD 条目仍是 32 位）', z64EocdOnlyPath);
const z64ExtraOnlyPath = writeZ64('extra-only.zip', { zip64Extra: true });
checkZ64Reads('仅 ZIP64 扩展字段（EOCD 仍 32 位）', z64ExtraOnlyPath);
const z64OffsetOnlyPath = writeZ64('offset-only.zip', { zip64Extra: true, zip64Fields: ['offset'], zip64Eocd: true });
checkZ64Reads('扩展字段只含 offset 哨兵', z64OffsetOnlyPath);

// ZIP64 字段损坏 / 缺失 / 计数超限
{
  const fullBuf = fs.readFileSync(z64FullPath);
  const cdOffset = fullBuf.readUInt32LE(fullBuf.length - 22 - 20 - 56 + 48); // ZIP64 EOCD 里的 cdOffset
  const z64Offset = fullBuf.length - 22 - 20 - 56;

  const badZ64Sig = Buffer.from(fullBuf);
  badZ64Sig.writeUInt32LE(0x06064b51, z64Offset);
  const badZ64SigPath = path.join(z64Dir, 'bad-z64-sig.zip');
  fs.writeFileSync(badZ64SigPath, badZ64Sig);
  checkError('ZIP64 EOCD 签名损坏 → unreadable-archive', () => openExportArchive(badZ64SigPath), 'unreadable-archive', 'ZIP64 EOCD 损坏');

  const badLocator = Buffer.from(fullBuf);
  badLocator.writeUInt32LE(0x07064b51, z64Offset + 56);
  const badLocatorPath = path.join(z64Dir, 'bad-locator.zip');
  fs.writeFileSync(badLocatorPath, badLocator);
  checkError('ZIP64 locator 损坏 → unreadable-archive', () => openExportArchive(badLocatorPath), 'unreadable-archive', 'ZIP64 定位记录');

  const hugeCount = Buffer.from(fullBuf);
  hugeCount.writeBigUInt64LE(100001n, z64Offset + 32);
  const hugeCountPath = path.join(z64Dir, 'huge-count.zip');
  fs.writeFileSync(hugeCountPath, hugeCount);
  checkError('ZIP64 条目数超 maxEntries → too-large', () => openExportArchive(hugeCountPath), 'too-large', '条目数量过多');

  // 把 manifest 条目的 ZIP64 扩展字段 id 改掉 → 哨兵值无法解析
  const noExtra = Buffer.from(fullBuf);
  const cdManifest = cdOffset + 46 + Buffer.byteLength('manifest.json');
  noExtra.writeUInt16LE(0x0099, cdManifest);
  const noExtraPath = path.join(z64Dir, 'missing-extra.zip');
  fs.writeFileSync(noExtraPath, noExtra);
  checkError('ZIP64 哨兵值但扩展字段缺失 → unreadable-archive', () => openExportArchive(noExtraPath), 'unreadable-archive', 'ZIP64 扩展字段缺失');
}

// data descriptor 条目（本地头大小/CRC 为 0，以中央目录为准）
{
  const ddPath = path.join(z64Dir, 'data-descriptor.zip');
  fs.writeFileSync(ddPath, buildZip(z64Entries, { dataDescriptor: true }));
  checkZ64Reads('data descriptor', ddPath);
}

// ================================================================ 8. stream(handler)

{
  // 8.1 按中央目录顺序、select/entry、summary
  const seen = [];
  const summary = archive.stream({
    select: (info) => info.name.startsWith('chat_sessions/') && !info.name.includes('_files'),
    entry: (info, bytes) => seen.push({ info, bytes }),
  });
  check(
    'stream 同步返回 summary（8 条中选 2 条会话）',
    !(summary instanceof Promise) && summary.total === 8 && summary.selected === 2 && summary.read === 2 && summary.skipped === 6 && summary.rejected === 0 && summary.bytes === searchBytes.length + toolOnlyBytes.length,
    JSON.stringify(summary)
  );
  check('stream 按中央目录顺序回调', seen.map((x) => x.info.name).join('|') === 'chat_sessions/chat-search.json|chat_sessions/chat-tool-only.json', seen.map((x) => x.info.name).join('|'));
  check('stream 回调字节与 read() 完全一致', seen[0].bytes.equals(searchBytes) && seen[1].bytes.equals(toolOnlyBytes));
  check(
    'stream info 含名称/序号/方法/大小/CRC/本地头偏移',
    (() => {
      const info = seen[0].info;
      const cd = mainEntry('chat_sessions/chat-search.json');
      return (
        info.name === 'chat_sessions/chat-search.json' &&
        info.index === 2 &&
        info.method === 8 &&
        info.encrypted === false &&
        info.compSize === cd.compSize &&
        info.uncompSize === searchBytes.length &&
        info.crc32 === cd.crc &&
        info.localOffset === cd.localOffset &&
        typeof info.flags === 'number'
      );
    })(),
    JSON.stringify(seen[0].info)
  );

  // 8.2 select 全部 false / 不传 select
  let entryCalls = 0;
  const none = archive.stream({ select: () => false, entry: () => { entryCalls += 1; } });
  check('select 全 false：不读任何条目', none.total === 8 && none.selected === 0 && none.read === 0 && none.skipped === 8 && none.bytes === 0 && entryCalls === 0, JSON.stringify(none));
  const all = archive.stream({ entry: () => {} });
  check('不传 select：读全部 8 条', all.total === 8 && all.selected === 8 && all.read === 8 && all.skipped === 0 && all.bytes === archive.names().reduce((n, name) => n + archive.read(name).length, 0), JSON.stringify(all));
  checkError('select 选中但缺 handler.entry → invalid-argument', () => archive.stream({ select: () => true }), 'invalid-argument');

  // 8.3 head cap：select 返回数字 → 只读前 N 字节（stored / deflate）
  const heads = new Map();
  const headSummary = archive.stream({
    select: (info) => {
      if (info.name === 'chat_sessions/chat-search.json') return 32;
      if (info.name === 'notes.txt') return 10;
      if (info.name === 'chat_sessions/chat-search_files/big.bin') return 128;
      if (info.name === 'raw-big.bin') return 64;
      return false;
    },
    entry: (info, bytes) => heads.set(info.name, bytes),
  });
  check(
    'head cap：deflate 与 stored 都只返回前 N 字节（内容为完整条目的前缀）',
    heads.get('chat_sessions/chat-search.json').equals(searchBytes.subarray(0, 32)) &&
      heads.get('notes.txt').equals(noteBytes.subarray(0, 10)) &&
      heads.get('chat_sessions/chat-search_files/big.bin').equals(bigRandom.subarray(0, 128)) &&
      heads.get('raw-big.bin').equals(bigRandom.subarray(0, 64)),
    JSON.stringify([...heads.entries()].map(([name, bytes]) => [name, bytes.length]))
  );
  check('head cap summary', headSummary.selected === 4 && headSummary.read === 4 && headSummary.bytes === 32 + 10 + 128 + 64 && headSummary.rejected === 0, JSON.stringify(headSummary));

  // head cap >= 条目大小 → 完整读取（并校验 CRC）
  const fullCap = [];
  const fullCapSummary = archive.stream({ select: (info) => (info.name === 'notes.txt' ? noteBytes.length + 100 : false), entry: (info, bytes) => fullCap.push(bytes) });
  check('head cap ≥ 条目大小：按完整条目读取', fullCap.length === 1 && fullCap[0].equals(noteBytes) && fullCapSummary.bytes === noteBytes.length);

  // head cap 跳过 CRC：CRC 坏的条目，read() 报错，但 head cap 能取到前缀
  const badCrcArchive = openExportArchive(errZips.crcBadDeflate);
  checkError('（对照）CRC 坏的 deflate 条目完整读取报 unreadable-archive', () => badCrcArchive.read('chat_sessions/chat-search.json'), 'unreadable-archive', 'CRC');
  const badCrcHeads = [];
  const badCrcSummary = badCrcArchive.stream({ select: (info) => (info.name === 'chat_sessions/chat-search.json' ? 16 : false), entry: (info, bytes) => badCrcHeads.push(bytes) });
  check('head cap 不校验 CRC（取到前 16 字节，rejected=0）', badCrcHeads.length === 1 && badCrcHeads[0].length === 16 && badCrcHeads[0].equals(searchBytes.subarray(0, 16)) && badCrcSummary.rejected === 0, JSON.stringify(badCrcSummary));

  // 8.4 reject：加密条目 + 其它条目继续
  const rejected = [];
  const delivered = [];
  const encSummary = encryptedSessionArchive.stream({
    select: (info) => info.name.endsWith('.json'),
    entry: (info) => delivered.push(info.name),
    reject: (info, error) => rejected.push({ name: info.name, code: error.code, message: error.message }),
  });
  check(
    'reject：加密会话交给 reject，其余 json 条目照常读取',
    rejected.length === 1 && rejected[0].name === 'chat_sessions/chat-search.json' && rejected[0].code === 'unreadable-archive' && rejected[0].message.includes('加密') && delivered.join('|') === 'manifest.json|chat_session_index.json|chat_sessions/chat-tool-only.json',
    JSON.stringify({ rejected, delivered, summary: encSummary })
  );
  check('reject summary：selected=4 read=3 rejected=1', encSummary.total === 8 && encSummary.selected === 4 && encSummary.read === 3 && encSummary.rejected === 1 && encSummary.skipped === 4, JSON.stringify(encSummary));

  // reject：超上限条目（maxEntryBytes = 最小会话条目 - 1）：2 会话 + png + 2 大附件走 reject，manifest/index/notes 照常
  const capRejected = [];
  const capDelivered = [];
  const cappedArchive = openExportArchive(zipPath, { maxEntryBytes: sessionMin - 1 });
  const cappedSummary = cappedArchive.stream({
    select: () => true,
    entry: (info) => capDelivered.push(info.name),
    reject: (info, error) => capRejected.push({ name: info.name, code: error.code, message: error.message }),
  });
  const expectedRejected = ['chat_sessions/chat-search.json', 'chat_sessions/chat-tool-only.json', 'chat_sessions/chat-search_files/f1.png', 'chat_sessions/chat-search_files/big.bin', 'raw-big.bin'].sort();
  check(
    'reject：超 maxEntryBytes 的条目（2 会话 + png + 2 大附件）走 reject，小条目照常',
    capRejected.length === expectedRejected.length &&
      capRejected.every((r) => r.code === 'too-large' && r.message.includes('条目过大')) &&
      capRejected.map((r) => r.name).sort().join('|') === expectedRejected.join('|') &&
      capDelivered.sort().join('|') === ['manifest.json', 'chat_session_index.json', 'notes.txt'].sort().join('|'),
    JSON.stringify({ rejected: capRejected.map((r) => [r.name, r.code]), delivered: capDelivered, summary: cappedSummary })
  );
  check('reject summary：total=8 selected=8 read=3 rejected=5', cappedSummary.total === 8 && cappedSummary.selected === 8 && cappedSummary.read === 3 && cappedSummary.rejected === 5 && cappedSummary.bytes === manifestBytes.length + indexBytes.length + noteBytes.length, JSON.stringify(cappedSummary));

  // reject：CRC 坏的 deflate
  const crcRejected = [];
  openExportArchive(errZips.crcBadDeflate).stream({ select: (info) => info.name === 'chat_sessions/chat-search.json', entry: () => {}, reject: (info, error) => crcRejected.push([info.name, error.code, error.message]) });
  check('reject：CRC 错误走 reject', crcRejected.length === 1 && crcRejected[0][1] === 'unreadable-archive' && crcRejected[0][2].includes('CRC'), JSON.stringify(crcRejected));

  // 无 reject 时快速失败
  checkError('缺 reject 时遇到损坏条目直接抛错（fail-fast）', () => badCrcArchive.stream({ entry: () => {} }), 'unreadable-archive', 'CRC');
  checkError('缺 reject 时加密条目直接抛错', () => encryptedSessionArchive.stream({ entry: () => {} }), 'unreadable-archive', '加密');

  // 8.5 异步回调：返回 Promise，await 后 summary 一致；async reject
  const asyncSeen = [];
  const asyncResult = archive.stream({
    select: async (info) => info.name === 'notes.txt',
    entry: async (info, bytes) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      asyncSeen.push(bytes.toString('utf8'));
    },
  });
  check('回调返回 Promise 时 stream 返回 Promise', asyncResult instanceof Promise);
  const asyncSummary = await asyncResult;
  check('await 后 async stream summary / 内容正确', asyncSummary.read === 1 && asyncSummary.bytes === noteBytes.length && asyncSummary.skipped === 7 && asyncSeen[0] === noteBytes.toString('utf8'), JSON.stringify(asyncSummary));

  const asyncRejected = [];
  const asyncRejectSummary = await openExportArchive(errZips.encryptedSession).stream({
    select: async (info) => info.name === 'chat_sessions/chat-search.json',
    entry: async () => {
      throw new Error('不应调用 entry');
    },
    reject: async (info, error) => {
      await Promise.resolve();
      asyncRejected.push(`${info.name}:${error.code}`);
    },
  });
  check('async reject 生效', asyncRejectSummary.rejected === 1 && asyncRejectSummary.read === 0 && asyncRejected.join() === 'chat_sessions/chat-search.json:unreadable-archive', JSON.stringify({ asyncRejected, asyncRejectSummary }));

  // 8.6 signal 中止
  const preAborted = new AbortController();
  preAborted.abort();
  let preAbortedEntryCalls = 0;
  const preAbortedError = expectError(() => archive.stream({ entry: () => { preAbortedEntryCalls += 1; } }, { signal: preAborted.signal }));
  check('stream 预先中止：抛 AbortError、不读任何条目', preAbortedError?.name === 'AbortError' && preAbortedEntryCalls === 0, preAbortedError ? `${preAbortedError.name}: ${preAbortedError.message}` : '没有抛错');

  const customAbort = new AbortController();
  const customReason = new Error('stop-now');
  customAbort.abort(customReason);
  const customAbortError = expectError(() => archive.stream({ entry: () => {} }, { signal: customAbort.signal }));
  check('stream 中止时抛出 signal.reason（若为 Error）', customAbortError === customReason, String(customAbortError));

  const midAbort = new AbortController();
  const midSeen = [];
  const midError = expectError(() =>
    archive.stream(
      {
        select: (info) => info.name.startsWith('chat_sessions/') && !info.name.includes('_files'),
        entry: (info) => {
          midSeen.push(info.name);
          midAbort.abort();
        },
      },
      { signal: midAbort.signal }
    )
  );
  check('stream 中途中止：已交付条目保留，后续停止并抛 AbortError', midSeen.join('|') === 'chat_sessions/chat-search.json' && midError?.name === 'AbortError', `${midSeen.join('|')} / ${midError?.name}`);

  const readAbort = new AbortController();
  readAbort.abort();
  const readAbortError = expectError(() => archive.read('manifest.json', { signal: readAbort.signal }));
  check('read 预先中止：抛 AbortError', readAbortError?.name === 'AbortError', readAbortError ? `${readAbortError.name}: ${readAbortError.message}` : '没有抛错');

  // 8.7 单次 fd 遍历：stream 只 open 一次 / close 一次；read() 每次短命 fd
  {
    const originalOpenSync = fs.openSync;
    const originalCloseSync = fs.closeSync;
    const originalReadSync = fs.readSync;
    let opens = 0;
    let closes = 0;
    let reads = 0;
    fs.openSync = function patchedOpenSync(...args) {
      opens += 1;
      return originalOpenSync.apply(fs, args);
    };
    fs.closeSync = function patchedCloseSync(...args) {
      closes += 1;
      return originalCloseSync.apply(fs, args);
    };
    fs.readSync = function patchedReadSync(...args) {
      reads += 1;
      return originalReadSync.apply(fs, args);
    };
    let summaryOnePass;
    let streamOpens = 0;
    let streamCloses = 0;
    let streamReads = 0;
    let readOpens = 0;
    let readCloses = 0;
    try {
      summaryOnePass = archive.stream({ entry: () => {} });
      streamOpens = opens;
      streamCloses = closes;
      streamReads = reads;
      opens = 0;
      closes = 0;
      archive.read('manifest.json');
      readOpens = opens;
      readCloses = closes;
    } finally {
      fs.openSync = originalOpenSync;
      fs.closeSync = originalCloseSync;
      fs.readSync = originalReadSync;
    }
    check(
      'stream 一次 fd 遍历：open 1 次、close 1 次、多次位置读',
      summaryOnePass.read === 8 && streamOpens === 1 && streamCloses === 1 && streamReads > 10,
      `open=${streamOpens} close=${streamCloses} readSync=${streamReads}`
    );
    check('read() 每次开/关一个短命 fd', readOpens === 1 && readCloses === 1, `open=${readOpens} close=${readCloses}`);
  }

  // 8.8 真实写附件：一次 fd pass 把附件写到目录（同步 write）
  const outDir = path.join(root, 'stream-out');
  fs.mkdirSync(outDir);
  const writeSummary = archive.stream({
    select: (info) => info.name.startsWith('chat_sessions/chat-search_files/') || info.name === 'notes.txt',
    entry: (info, bytes) => fs.writeFileSync(path.join(outDir, path.basename(info.name)), bytes),
    reject: () => {},
  });
  check(
    'stream 一次 fd 把附件写入目录：与 read() 一致',
    writeSummary.read === 3 &&
      writeSummary.selected === 3 &&
      fs.readFileSync(path.join(outDir, 'f1.png')).equals(pngBytes) &&
      fs.readFileSync(path.join(outDir, 'big.bin')).equals(bigRandom) &&
      fs.readFileSync(path.join(outDir, 'notes.txt')).equals(noteBytes),
    JSON.stringify(writeSummary)
  );

  // 8.9 ZIP64 归档上的 stream
  const z64Stream = openExportArchive(z64FullPath).stream({ select: (info) => info.name.endsWith('.json'), entry: () => {} });
  check('ZIP64 归档上的 stream 正常', z64Stream.total === 4 && z64Stream.read === 3 && z64Stream.skipped === 1, JSON.stringify(z64Stream));

  // 8.10 head cap：高压缩比 deflate（需二分压缩前缀）与边界值
  {
    const repeat = Buffer.alloc(200 * 1024, 0x41);
    const mixed = Buffer.concat([
      Buffer.alloc(80 * 1024, 0x42),
      Buffer.from(Array.from({ length: 40000 }, (_, i) => (i * 131 + 17) & 0xff)),
      Buffer.alloc(80 * 1024, 0x43),
    ]);
    const compressPath = path.join(root, 'compress-headcap.zip');
    fs.writeFileSync(compressPath, buildZip([
      { name: 'repeat.txt', data: repeat, method: 'deflate' },
      { name: 'mixed.bin', data: mixed, method: 'deflate' },
    ]));
    const handle = openExportArchive(compressPath);
    const caps = [1, 3, 17, 1000, 65535, 65536, 65537, repeat.length - 1, repeat.length, repeat.length + 10];
    let ok = true;
    let detail = '';
    for (const cap of caps) {
      for (const [name, data] of [['repeat.txt', repeat], ['mixed.bin', mixed]]) {
        const got = [];
        const s = handle.stream({ select: (info) => (info.name === name ? cap : false), entry: (info, bytes) => got.push(bytes) });
        const expected = data.subarray(0, Math.min(cap, data.length));
        if (!got[0] || !got[0].equals(expected) || s.rejected !== 0 || s.read !== 1) {
          ok = false;
          detail = `${name}@${cap}: got ${got[0]?.length} want ${expected.length} ${JSON.stringify(s)}`;
          break;
        }
      }
      if (!ok) break;
    }
    check('head cap：高压缩比 deflate（二分探测前缀）与边界值都精确等于完整前缀', ok, detail);
    handle.close();
  }
}

// ================================================================ 9. inspect / readOfficialIndex / 会话 / resolveOfficialPicks 回归

{
  const report = inspectOfficialExport(zipPath);
  check('inspect：manifest + 2 条会话', report.manifest.export_format_version === 3 && report.sessions.length === 2, JSON.stringify(report.sessions.map((s) => s.id)));
  const [s0, s1] = report.sessions;
  check(
    'inspect：第一行字段完整（编号/标题/消息数/时间/可读/error=null）',
    s0.number === 1 &&
      s0.id === 'chat-search' &&
      s0.title === '搜索与链接' &&
      s0.messageCount === search.messages.length &&
      s0.insertedAt === Date.parse('2025-01-01T00:00:00Z') &&
      s0.updatedAt === Date.parse('2025-01-05T00:00:00Z') &&
      s0.readable === true &&
      s0.error === null,
    JSON.stringify(s0)
  );
  check(
    'inspect：第二行字段完整',
    s1.number === 2 &&
      s1.id === 'chat-tool-only' &&
      s1.title === '只调用工具' &&
      s1.messageCount === toolOnly.messages.length &&
      s1.insertedAt === Date.parse('2025-01-02T00:00:00Z') &&
      s1.updatedAt === Date.parse('2025-01-04T00:00:00Z') &&
      s1.readable === true &&
      s1.error === null,
    JSON.stringify(s1)
  );

  // 索引顺序优先于 ZIP 内条目顺序
  const reordered = writeOfficialZip(root, {
    sessions: [search, toolOnly],
    zipName: 'reordered.zip',
    index: [
      { id: 'chat-tool-only', inserted_at: '2025-01-02T00:00:00Z', updated_at: '2025-01-04T00:00:00Z' },
      { id: 'chat-search', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-05T00:00:00Z' },
    ],
  }).zipPath;
  const reorderedReport = inspectOfficialExport(reordered);
  check('inspect 按索引顺序列出（不受 ZIP 内条目顺序影响）', reorderedReport.sessions.map((s) => s.id).join('|') === 'chat-tool-only|chat-search' && reorderedReport.sessions[0].number === 1 && reorderedReport.sessions[1].number === 2);

  // readOfficialIndex / readOfficialSessionFile 直接调用
  const handle = openExportArchive(zipPath);
  const indexed = readOfficialIndex(handle);
  check(
    'readOfficialIndex：manifest 与 rows（id/insertedAt/updatedAt）',
    indexed.manifest.export_format_version === 3 &&
      indexed.rows.length === 2 &&
      indexed.rows[0].id === 'chat-search' &&
      indexed.rows[0].insertedAt === Date.parse('2025-01-01T00:00:00Z') &&
      indexed.rows[0].updatedAt === Date.parse('2025-01-05T00:00:00Z') &&
      indexed.rows[1].id === 'chat-tool-only',
    JSON.stringify(indexed.rows)
  );
  const sessionFile = readOfficialSessionFile(handle, 'chat-search');
  check('readOfficialSessionFile 返回会话 JSON', sessionFile.id === 'chat-search' && sessionFile.title === '搜索与链接' && Array.isArray(sessionFile.messages) && sessionFile.messages.length === search.messages.length && sessionFile.current_message_id === 2);
  checkError('readOfficialSessionFile 缺文件 → no-conversations', () => readOfficialSessionFile(handle, 'chat-missing'), 'no-conversations', '缺少会话文件');
  handle.close();

  // resolveOfficialPicks
  const rows = report.sessions;
  check('pick：1-based 编号', resolveOfficialPicks(rows, ['2']).rows.map((r) => r.id).join('|') === 'chat-tool-only');
  check('pick：完整 id', resolveOfficialPicks(rows, ['chat-search']).rows.map((r) => r.id).join('|') === 'chat-search');
  check('pick：id 前缀', resolveOfficialPicks(rows, ['chat-t']).rows.map((r) => r.id).join('|') === 'chat-tool-only');
  check('pick：去重 / 去空白 / 保持选择顺序', resolveOfficialPicks(rows, ['2', ' 2 ', '1', '']).rows.map((r) => r.id).join('|') === 'chat-tool-only|chat-search');
  check('pick：空列表返回空 rows', resolveOfficialPicks(rows, []).rows.length === 0 && resolveOfficialPicks(rows, ['', '  ']).rows.length === 0);
  check('pick：找不到 → error 文案（保留首项）', resolveOfficialPicks(rows, ['1', '99']).error === '--pick 里有一项找不到：99', String(resolveOfficialPicks(rows, ['1', '99']).error));
  check('pick：非编号且不匹配（all）→ error', resolveOfficialPicks(rows, ['all']).error === '--pick 里有一项找不到：all', String(resolveOfficialPicks(rows, ['all']).error));
  check('pick：编号越界不算编号，按 id/前缀找 → error', resolveOfficialPicks(rows, ['0']).error === '--pick 里有一项找不到：0', String(resolveOfficialPicks(rows, ['0']).error));

  // inspect 错误路径
  checkError('inspect 不存在文件 → read-failed', () => inspectOfficialExport(path.join(root, 'nope.zip')), 'read-failed');
  checkError('inspect 非 ZIP → unreadable-archive', () => inspectOfficialExport(errZips.notZip), 'unreadable-archive');
  checkError('inspect 版本 2 → unsupported-version', () => inspectOfficialExport(path.join(metaDir, 'v2.zip')), 'unsupported-version');
  checkError('inspect 缺 manifest → missing-manifest', () => inspectOfficialExport(path.join(metaDir, 'no-manifest.zip')), 'missing-manifest');
  checkError('inspect 缺 index → missing-index', () => inspectOfficialExport(path.join(metaDir, 'no-index.zip')), 'missing-index');
  checkError('inspect 空 index → no-conversations', () => inspectOfficialExport(path.join(metaDir, 'index-empty.zip')), 'no-conversations');
}

// ================================================================ 10. fd 清理：不调用 close() 也能删除（Windows 关键）

{
  const fdDir = path.join(root, 'fd');
  fs.mkdirSync(fdDir);

  // 10.1 普通操作后 unlink/删目录
  const fdZip = path.join(fdDir, 'copy.zip');
  fs.copyFileSync(zipPath, fdZip);
  const fdArchive = openExportArchive(fdZip);
  fdArchive.read('manifest.json');
  fdArchive.read('chat_sessions/chat-search.json');
  fdArchive.read('chat_sessions/chat-search_files/big.bin');
  fdArchive.stream({ entry: () => {} });
  await fdArchive.stream({
    select: async (info) => info.name === 'notes.txt',
    entry: async () => {
      await Promise.resolve();
    },
  });
  // 注意：刻意不调用 fdArchive.close()
  let unlinkOk = true;
  let unlinkErr = null;
  try {
    fs.unlinkSync(fdZip);
  } catch (error) {
    unlinkOk = false;
    unlinkErr = error;
  }
  check('不调用 close() 也能删除 ZIP（读完后没有残留 fd，Windows 安全）', unlinkOk, unlinkErr?.message ?? '');
  let rmDirOk = true;
  let rmDirErr = null;
  try {
    fs.rmSync(fdDir, { recursive: true, force: true });
  } catch (error) {
    rmDirOk = false;
    rmDirErr = error;
  }
  check('不调用 close() 也能删除临时目录', rmDirOk && !fs.existsSync(fdDir), rmDirErr?.message ?? '');

  // 10.2 inspect 之后
  const inspectDir = path.join(root, 'fd-inspect');
  fs.mkdirSync(inspectDir);
  const inspectZip = path.join(inspectDir, 'copy.zip');
  fs.copyFileSync(zipPath, inspectZip);
  inspectOfficialExport(inspectZip);
  let inspectUnlinkOk = true;
  try {
    fs.unlinkSync(inspectZip);
  } catch {
    inspectUnlinkOk = false;
  }
  fs.rmSync(inspectDir, { recursive: true, force: true });
  check('inspectOfficialExport 读完即关 fd（可删除文件与目录）', inspectUnlinkOk && !fs.existsSync(inspectDir));

  // 10.3 stream 抛错（无 reject）之后
  const throwDir = path.join(root, 'fd-throw');
  fs.mkdirSync(throwDir);
  const throwZip = path.join(throwDir, 'bad-crc.zip');
  fs.copyFileSync(errZips.crcBadDeflate, throwZip);
  const throwArchive = openExportArchive(throwZip);
  const thrown = expectError(() => throwArchive.stream({ entry: () => {} }));
  let throwUnlinkOk = true;
  try {
    fs.unlinkSync(throwZip);
  } catch {
    throwUnlinkOk = false;
  }
  check('stream 抛错后 fd 已关闭（可删除文件）', thrown?.code === 'unreadable-archive' && throwUnlinkOk, `${thrown?.code} / unlinkOk=${throwUnlinkOk}`);
  fs.rmSync(throwDir, { recursive: true, force: true });

  // 10.4 stream 中止之后
  const abortDir = path.join(root, 'fd-abort');
  fs.mkdirSync(abortDir);
  const abortZip = path.join(abortDir, 'copy.zip');
  fs.copyFileSync(zipPath, abortZip);
  const abortArchive = openExportArchive(abortZip);
  const controller = new AbortController();
  const abortThrown = expectError(() =>
    abortArchive.stream(
      {
        entry: () => {
          controller.abort();
        },
      },
      { signal: controller.signal }
    )
  );
  let abortUnlinkOk = true;
  try {
    fs.unlinkSync(abortZip);
  } catch {
    abortUnlinkOk = false;
  }
  check('stream 中止后 fd 已关闭（可删除文件）', abortThrown?.name === 'AbortError' && abortUnlinkOk, `${abortThrown?.name} / unlinkOk=${abortUnlinkOk}`);
  fs.rmSync(abortDir, { recursive: true, force: true });
}

// ================================================================ 收尾

let rootRemoved = true;
let rootErr = null;
try {
  fs.rmSync(root, { recursive: true, force: true });
} catch (error) {
  rootRemoved = false;
  rootErr = error;
}
check('整个临时根目录可删除（没有残留 fd）', rootRemoved && !fs.existsSync(root), rootErr?.message ?? '');

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}
const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log(`\n全部通过（${checks.length} 项）`);
