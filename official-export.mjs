/**
 * official-export.mjs — 读 DeepSeek 官网导出的 deepseek_data-*.zip（export_format_version 3）
 *
 * 为什么需要：官方插件把最新的 maxSessions 条整包导入、不能挑；这里只读
 * chat_session_index.json 和用户选中的 chat_sessions/<id>.json，把官方结构转成
 * dsh-import 原来的中间格式（{ id, title, messages: [{ role, content, thinking, files, time, ... }] }），
 * 之后完全复用 buildEvents / 写会话 / 注册工作区那套。
 *
 * 不依赖第三方包：ZIP 只支持 stored(0) 与 deflate(8)，够读官网导出的普通 ZIP；
 * 遇到 ZIP64 的目录/偏移会按 ZIP64 字段读。加密、其他压缩方法直接报错。
 *
 * 官方导出格式（2026-11-12，v3）大致：
 *   manifest.json                  {"export_format_version": 3}
 *   chat_session_index.json        [{ id, inserted_at, updated_at, ... }]
 *   chat_sessions/<id>.json        { id, title, current_message_id, inserted_at, messages: [...] }
 *   每个 message: { id, parent_id, role: USER|ASSISTANT, status, inserted_at, fragments: [...] }
 *   fragment: REQUEST / RESPONSE / THINK / FILE / TOOL_SEARCH / ...（D 只取文本 + 思考 + 文件名）
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

import { IMPORT_ERROR_CODES as E, ImportError } from './import-errors.mjs';
import { mapReplySteps } from './search-links.mjs';

/** 单个条目解压后的上限：与官方导入器默认的 maxEntryBytes 一致（256 MiB） */
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const ZIP64_EOCD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;

/**
 * 打开一个 ZIP，返回按条目名读取的只读句柄。
 * @param {string} zipPath
 */
export function openExportArchive(zipPath) {
  let buf;
  try {
    buf = fs.readFileSync(zipPath);
  } catch (error) {
    throw new ImportError(E.READ_FAILED, `读不了这个文件：${zipPath}（${error.message}）`);
  }
  if (buf.length < 22) {
    throw new ImportError(E.UNREADABLE_ARCHIVE, `不是可读的 ZIP 压缩包：${zipPath}`);
  }

  // End of Central Directory：从文件尾部往前找（末尾最多有 64KB 注释）
  let eocd = -1;
  const stop = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) throw new ImportError(E.UNREADABLE_ARCHIVE, `不是可读的 ZIP 压缩包：${zipPath}`);

  let totalEntries = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  // ZIP64：三个字段里任何一个溢出就去找 locator + ZIP64 EOCD
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator >= 0 && buf.readUInt32LE(locator) === ZIP64_LOCATOR) {
      const z64Offset = Number(buf.readBigUInt64LE(locator + 8));
      if (buf.readUInt32LE(z64Offset) === ZIP64_EOCD) {
        totalEntries = Number(buf.readBigUInt64LE(z64Offset + 32));
        cdSize = Number(buf.readBigUInt64LE(z64Offset + 40));
        cdOffset = Number(buf.readBigUInt64LE(z64Offset + 48));
      }
    }
  }

  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== ZIP_CENTRAL) {
      throw new ImportError(E.UNREADABLE_ARCHIVE, `ZIP 的中央目录损坏（第 ${i + 1} 条）`);
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');

    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      // ZIP64 扩展字段：只包含被置为 0xffffffff 的那几个，顺序是 原大小、压缩后大小、本地头偏移
      let q = p + 46 + nameLen;
      const extraEnd = q + extraLen;
      while (q + 4 <= extraEnd) {
        const id = buf.readUInt16LE(q);
        const size = buf.readUInt16LE(q + 2);
        if (id === 0x0001) {
          let r = q + 4;
          if (uncompSize === 0xffffffff) { uncompSize = Number(buf.readBigUInt64LE(r)); r += 8; }
          if (compSize === 0xffffffff) { compSize = Number(buf.readBigUInt64LE(r)); r += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(buf.readBigUInt64LE(r)); r += 8; }
          break;
        }
        q += 4 + size;
      }
    }

    entries.set(name, { name, flags, method, compSize, uncompSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  if (cdSize < 0 || cdOffset + cdSize > buf.length + 4) {
    // 这里不硬失败：有些工具写的 cdSize 不准；真正读取条目时还会再校验
  }

  function read(name) {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.uncompSize > MAX_ENTRY_BYTES) {
      throw new ImportError(E.TOO_LARGE, `条目过大：${name}（${entry.uncompSize} 字节，上限 ${MAX_ENTRY_BYTES}）`);
    }
    if (entry.flags & 0x1) throw new ImportError(E.UNREADABLE_ARCHIVE, `加密的 ZIP 条目不支持：${name}`);
    const lh = entry.localOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== ZIP_LOCAL) {
      throw new ImportError(E.UNREADABLE_ARCHIVE, `ZIP 条目头损坏：${name}`);
    }
    const nameLen = buf.readUInt16LE(lh + 26);
    const extraLen = buf.readUInt16LE(lh + 28);
    const start = lh + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + entry.compSize);
    if (entry.method === 0) return data;
    if (entry.method === 8) {
      try {
        return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
      } catch (error) {
        throw new ImportError(E.UNREADABLE_ARCHIVE, `解压失败：${name}（${error.message}）`);
      }
    }
    throw new ImportError(E.UNREADABLE_ARCHIVE, `不支持的 ZIP 压缩方法 ${entry.method}：${name}`);
  }

  return {
    names: () => [...entries.keys()],
    has: (name) => entries.has(name),
    read,
  };
}

function parseJsonEntry(archive, name, missingCode, missingMessage) {
  const raw = archive.read(name);
  if (raw === null) throw new ImportError(missingCode, missingMessage ?? `压缩包里没有 ${name}`);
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
  const index = parseJsonEntry(archive, 'chat_session_index.json', E.MISSING_INDEX, '压缩包里没有可读的 chat_session_index.json');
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

export function readOfficialSessionFile(archive, id) {
  return parseJsonEntry(archive, `chat_sessions/${id}.json`, E.NO_CONVERSATIONS, `压缩包里缺少会话文件：chat_sessions/${id}.json`);
}

/**
 * 列出官方导出里的会话（标题/更新时间/消息数）。
 *
 * 索引只保证 id 与时间；标题和消息数要读 chat_sessions/<id>.json。读单个会话失败只标记
 * 这一条（readable:false），不让整个列表失败。
 */
export function inspectOfficialExport(zipPath) {
  const archive = openExportArchive(zipPath);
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
}

/**
 * 官方 message_tree → 选中的链。
 * 默认取当前分支（current_message_id；缺省取 id 最大的叶子往上走）；传入 branchId（消息 id）
 * 时从该消息往上走到根，用于 0.6 的分支选择。
 */
export function selectOfficialBranch(file, branchId = null) {
  const byId = new Map();
  let newest;
  for (const message of Array.isArray(file?.messages) ? file.messages : []) {
    if (byId.has(message.id)) throw new ImportError(E.READ_FAILED, `会话 ${file?.id} 里有重复的 message id ${message.id}`);
    byId.set(message.id, message);
    if (newest === undefined || message.id > newest.id) newest = message;
  }
  if (newest === undefined) return [];
  const current = file.current_message_id;
  let node;
  if (branchId !== null && branchId !== undefined && branchId !== '') {
    node = byId.get(branchId);
    if (!node) throw new ImportError(E.NO_MATCH, `会话 ${file?.id} 里找不到分支消息 ${branchId}`);
  } else {
    node = current === null || current === undefined ? undefined : byId.get(current);
  }
  if (!node) node = newest;
  const chain = [];
  const seen = new Set();
  while (node) {
    if (seen.has(node.id)) throw new ImportError(E.READ_FAILED, `会话 ${file?.id} 的消息树有环（message ${node.id}）`);
    seen.add(node.id);
    chain.push(node);
    if (node.parent_id === null || node.parent_id === undefined) break;
    const parent = byId.get(node.parent_id);
    if (!parent) throw new ImportError(E.READ_FAILED, `会话 ${file?.id} 的消息 ${node.id} 的父消息 ${node.parent_id} 不存在`);
    node = parent;
  }
  return chain.reverse();
}

const fragmentsOf = (message) => (Array.isArray(message?.fragments) ? message.fragments : []);

function chainInfo(file, leaf) {
  const chain = selectOfficialBranch(file, leaf.id);
  const users = chain.filter((message) => message.role === 'USER');
  const last = chain[chain.length - 1];
  let lastUserPreview = '';
  for (const message of users) {
    for (const fragment of fragmentsOf(message)) {
      if (fragment?.type === 'REQUEST' && typeof fragment.content === 'string' && fragment.content.trim()) {
        lastUserPreview = fragment.content.replace(/\s+/g, ' ').trim().slice(0, 40);
      }
    }
  }
  return {
    leafId: leaf.id,
    messageCount: chain.length,
    turnCount: users.length,
    lastTime: timeMs(last?.inserted_at) ?? 0,
    lastUserPreview,
  };
}

/**
 * 列出一条官方会话的所有分支叶子（0.6 分支选择）。
 * 顺序：当前分支、最新（lastTime 最大；并列取更长；再取 id 更大）、最长（并列取最新）、其余按 lastTime 降序。
 */
export function listOfficialBranches(file) {
  const messages = Array.isArray(file?.messages) ? file.messages : [];
  const parentIds = new Set(messages.map((m) => m.parent_id).filter((id) => id !== null && id !== undefined));
  const leaves = messages.filter((m) => !parentIds.has(m.id));
  if (!leaves.length) return [];
  const currentChain = selectOfficialBranch(file);
  const currentLeafId = currentChain[currentChain.length - 1]?.id;
  const rows = leaves.map((leaf) => chainInfo(file, leaf));
  const current = rows.find((row) => row.leafId === currentLeafId);
  const byLatest = [...rows].sort((a, b) => b.lastTime - a.lastTime || b.messageCount - a.messageCount || b.leafId - a.leafId)[0];
  const byLongest = [...rows].sort((a, b) => b.messageCount - a.messageCount || b.lastTime - a.lastTime || b.leafId - a.leafId)[0];
  const ordered = [];
  const push = (row) => {
    if (row && !ordered.some((x) => x.leafId === row.leafId)) ordered.push(row);
  };
  push(current);
  push(byLatest);
  push(byLongest);
  for (const row of [...rows].sort((a, b) => b.lastTime - a.lastTime || b.leafId - a.leafId)) push(row);
  return ordered.map((row, index) => ({
    index: index + 1,
    ...row,
    isCurrent: row.leafId === currentLeafId,
    isLatest: row.leafId === byLatest?.leafId,
    isLongest: row.leafId === byLongest?.leafId,
  }));
}

/**
 * 解析 --branch 的取值：current | latest | longest | <序号> | <叶子消息 id>。
 * @returns {{ leafId:number|undefined, chain:Array, rule:string, branches:Array }}
 */
export function resolveOfficialBranch(file, token = 'current') {
  const raw = token === null || token === undefined || token === '' ? 'current' : String(token).trim();
  const branches = listOfficialBranches(file);
  if (raw === 'current') {
    const chain = selectOfficialBranch(file);
    const leafId = chain[chain.length - 1]?.id;
    const hasCurrent = file?.current_message_id !== null && file?.current_message_id !== undefined && chain.some((m) => m.id === file.current_message_id);
    return { leafId, chain, rule: hasCurrent ? 'current_message_id' : 'latest', branches };
  }
  if (raw === 'latest' || raw === 'longest') {
    const row = branches.find((b) => (raw === 'latest' ? b.isLatest : b.isLongest)) ?? branches[0];
    if (!row) throw new ImportError(E.INVALID_ARGUMENT, '这个会话没有任何消息分支');
    return { leafId: row.leafId, chain: selectOfficialBranch(file, row.leafId), rule: raw, branches };
  }
  let row;
  if (/^\d+$/.test(raw)) row = branches[Number(raw) - 1];
  if (!row && branches.length) row = branches.find((b) => String(b.leafId) === raw);
  if (!row) {
    throw new ImportError(E.INVALID_ARGUMENT, `找不到分支：${raw}（可用：current / latest / longest / 1..${branches.length} / 叶子消息 id）`);
  }
  return { leafId: row.leafId, chain: selectOfficialBranch(file, row.leafId), rule: 'leaf-id', branches };
}

/**
 * 官方会话（chat_sessions/<id>.json）→ dsh-import 的中间格式。
 *
 * 0.6：C 把回复里的 TOOL_SEARCH / TOOL_OPEN / READ_LINK 映射成有序 steps（buildEvents 落成
 * assistant/message + tool/call + tool/result 与 Markdown 链接）；options.textOnly 时跳过 FILE
 * 附件（只导文本）；options.branchId 指定分支叶子（默认 current_message_id）。
 */
export function convertOfficialSession(file, options = {}) {
  const resolved =
    options.branchId !== null && options.branchId !== undefined && options.branchId !== ''
      ? resolveOfficialBranch(file, options.branchId)
      : { chain: selectOfficialBranch(file), leafId: undefined, rule: 'current_message_id', branches: [] };
  const chain = resolved.chain;
  const messages = [];
  for (let i = 0; i < chain.length; i++) {
    const user = chain[i];
    if (user.role !== 'USER') continue;
    const next = chain[i + 1];
    const reply = next?.role === 'ASSISTANT' ? next : undefined;
    if (reply) i += 1;
    if (reply?.status === 'CONTENT_FILTER') continue; // 被内容过滤撤回的问答，官方也不导入

    const parts = [];
    const files = [];
    for (const fragment of fragmentsOf(user)) {
      if (fragment?.type === 'REQUEST' && typeof fragment.content === 'string') parts.push(fragment.content);
      if (fragment?.type === 'FILE' && Array.isArray(fragment.files)) {
        for (const f of fragment.files) {
          files.push({
            name: typeof f?.file_name === 'string' ? f.file_name : 'file',
            size: Number.isFinite(f?.file_size) ? f.file_size : undefined,
            mime: f?.is_image ? 'image/*' : undefined,
            fileId: typeof f?.id === 'string' ? f.id : undefined,
            exportPath: typeof f?.export_path === 'string' ? f.export_path : null,
            isImage: f?.is_image === true,
          });
        }
      }
    }
    messages.push({
      role: 'user',
      content: parts.join('\n'),
      thinking: '',
      files,
      time: timeMs(user.inserted_at),
      messageId: user.id,
      parentId: user.parent_id ?? null,
      status: user.status,
    });

    if (!reply) continue;
    const textParts = [];
    const thinkParts = [];
    const linkParts = [];
    for (const fragment of fragmentsOf(reply)) {
      if (fragment?.type === 'RESPONSE' && typeof fragment.content === 'string') textParts.push(fragment.content);
      if (fragment?.type === 'THINK' && typeof fragment.content === 'string') thinkParts.push(fragment.content);
      if (fragment?.type === 'READ_LINK' && Array.isArray(fragment.results)) {
        const lines = [];
        for (const result of fragment.results) {
          const url = typeof result?.url === 'string' && result.url.trim() ? result.url : undefined;
          const title = typeof result?.title === 'string' && result.title.trim() ? result.title : undefined;
          if (url !== undefined) lines.push(`[${title ?? url}](${url})`);
          else if (title !== undefined) lines.push(title);
        }
        if (lines.length) linkParts.push(lines.join('\n'));
      }
    }
    const steps = mapReplySteps(fragmentsOf(reply), { createId: () => crypto.randomUUID() });
    messages.push({
      role: 'assistant',
      content: [...textParts, ...linkParts].join('\n'),
      thinking: thinkParts.join('\n'),
      files: [],
      steps,
      time: timeMs(reply.inserted_at),
      messageId: reply.id,
      parentId: reply.parent_id ?? null,
      status: reply.status,
    });
  }
  const chainIds = new Set(chain.map((message) => message.id));
  const otherBranches = [];
  for (const message of Array.isArray(file?.messages) ? file.messages : []) {
    if (chainIds.has(message.id)) continue;
    let text = '';
    let thinking = '';
    for (const fragment of fragmentsOf(message)) {
      if ((fragment?.type === 'REQUEST' || fragment?.type === 'RESPONSE') && typeof fragment.content === 'string') {
        text += (text ? '\n' : '') + fragment.content;
      }
      if (fragment?.type === 'THINK' && typeof fragment.content === 'string') {
        thinking += (thinking ? '\n' : '') + fragment.content;
      }
    }
    otherBranches.push({
      messageId: message.id,
      parentId: message.parent_id ?? null,
      role: message.role,
      time: timeMs(message.inserted_at),
      text,
      thinking,
    });
  }
  return {
    id: typeof file?.id === 'string' && file.id ? file.id : 'official',
    title: typeof file?.title === 'string' && file.title.trim() ? file.title : '导入的对话',
    messages,
    source: { type: 'official-zip', path: options.sourcePath, entry: options.entry, exportedAt: options.exportedAt, updatedAt: options.updatedAt },
    branch: {
      rule: resolved.rule,
      leafId: resolved.leafId ?? chain[chain.length - 1]?.id,
      currentMessageId: file?.current_message_id ?? null,
      selectedMessages: chain.length,
      totalMessages: Array.isArray(file?.messages) ? file.messages.length : 0,
      versions: otherBranches.length,
      branches: resolved.branches,
    },
    otherBranches,
  };
}

/** 从 ZIP 里读指定 id 的官方会话并转成中间格式 */
export function loadOfficialConversation(archive, id, options = {}) {
  const file = readOfficialSessionFile(archive, id);
  if (!file || !Array.isArray(file.messages)) {
    throw new ImportError(E.NO_CONVERSATIONS, `chat_sessions/${id}.json 结构不对（缺 messages）`);
  }
  return convertOfficialSession(file, options);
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
