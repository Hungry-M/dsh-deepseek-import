/**
 * official-export.mjs — 官方导出（deepseek_data-*.zip）的对外门面。
 *
 * 0.6 F：ZIP 读取 / 索引 / 列表 / pick 解析移到 `official-archive.mjs`（fd 短句柄、不整包读入、
 * 5 GiB 归档 / 256 MiB 条目上限、ZIP64、CRC 校验）；这里原样再导出，保持既有 import 路径。
 * 0.6 C/分支：message_tree 分支选择、`TOOL_SEARCH`/`TOOL_OPEN`/`READ_LINK` 的转换仍在本文件
 * （`search-links.mjs` 负责片段映射），`buildEvents` 在 dsh-import.mjs 中落成工具事件。
 */

import { IMPORT_ERROR_CODES as E, ImportError } from './import-errors.mjs';
import { mapReplySteps } from './search-links.mjs';
import { readOfficialSessionFile } from './official-archive.mjs';

export {
  openExportArchive,
  readOfficialIndex,
  readOfficialSessionFile,
  inspectOfficialExport,
  resolveOfficialPicks,
  MAX_ARCHIVE_BYTES,
  MAX_ENTRY_BYTES,
  MAX_ENTRIES,
  MAX_CENTRAL_DIR_BYTES,
  LIMITS,
} from './official-archive.mjs';

const timeMs = (value) => {
  const t = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(t) && t >= 0 ? t : undefined;
};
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
  // 两种调用方式：
  //   options.branch    → 解析 --branch 取值（current / latest / longest / 序号 / 叶子 id）
  //   options.branchId  → 已解析好的叶子消息 id（不再按序号解释，避免 leafId=2 与序号 2 混淆）
  let resolved;
  if (options.branch !== null && options.branch !== undefined && options.branch !== '') {
    resolved = resolveOfficialBranch(file, options.branch);
  } else if (options.branchId !== null && options.branchId !== undefined && options.branchId !== '') {
    const chain = selectOfficialBranch(file, options.branchId);
    resolved = {
      chain,
      leafId: chain[chain.length - 1]?.id,
      rule: 'leaf-id',
      branches: listOfficialBranches(file),
    };
  } else {
    resolved = { chain: selectOfficialBranch(file), leafId: undefined, rule: 'current_message_id', branches: [] };
  }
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
