/**
 * picker-model.mjs — TUI / UI 用的「可选对话列表」纯模型（0.6）。
 *
 * 覆盖两种导出：
 *   - 扩展导出 JSON（dsh-deepseek-export / 裸 conversations / 裸 messages / DeepSeek 网页原始响应）；
 *   - 官方导出 ZIP（deepseek_data-*.zip，export_format_version 3）。
 *
 * 每条 item 把「列表展示 + 已导入标记 + 成本估算 + 分支 + 导入参数」需要的元信息聚在一起，
 * 这样 TUI / 原生 UI 不必自己解析文件，也不必 import dsh-import.mjs（避免循环依赖）。
 *
 * 本模块只读不写：不写盘、不建目录、不调用模型。
 * 依赖：official-export.mjs（ZIP 读取/转换/分支）、import-ledger.mjs（已导入标记）、estimate.mjs（成本估算）。
 *
 * 主要导出：
 *   buildPickerModel({files, dshHome?, workspacePaths?, marks?, previews?, estimate?, estimateOptions?, keepConversations?})
 *     -> {items, files, marks, warnings}
 *   filterPickerItems(items, query)        // 标题 / 会话 id 大小写不敏感包含匹配
 *   selectAllFiltered(items, query)        // 当前筛选结果里的可读条目（all 的语义）
 *   branchChoicesFor(item)                 // ZIP：分支列表；JSON：null
 *   resolveBranchChoice(item, input)       // 分支输入（回车/current/latest/longest/序号/#叶子id）→ 分支参数
 *   pickerImportArgs({selected, workspace, branchByItem?, fromIndex?, fromIndexByItem?, allowDuplicate?})
 *     -> 可直接展开给 runImport 的参数
 *   readJsonExport(file)                   // 与 dsh-import.mjs conversationsOf 对齐的 JSON 解析（导出供独立使用）
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  openExportArchive,
  readOfficialIndex,
  readOfficialSessionFile,
  convertOfficialSession,
  listOfficialBranches,
  resolveOfficialBranch,
} from './official-export.mjs';
import { readImportedMarks } from './import-ledger.mjs';
import { estimateConversation } from './estimate.mjs';

const DEFAULT_TITLE = '未命名对话';
const SHORT_LEN = 40;

// ---------------------------------------------------------------- 小工具

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** ISO 字符串或 epoch 毫秒 → 毫秒数；无效值返回 undefined（与 dsh-import.mjs 一致）。 */
function toTimeMs(value) {
  const t = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(t) && t >= 0 ? Math.trunc(t) : undefined;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function shorten(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, SHORT_LEN);
}

function asArray(value) {
  if (value === null || value === undefined || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

function markLookup(marksByConversation, conversationId) {
  if (conversationId === null || conversationId === undefined || conversationId === '') return null;
  const key = String(conversationId);
  return marksByConversation?.[key] ?? marksByConversation?.[conversationId] ?? null;
}

function safeEstimate(conversation, estimateOptions) {
  if (!conversation) return null;
  try {
    return estimateConversation(conversation, estimateOptions);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- JSON 解析（对齐 dsh-import.mjs conversationsOf）

/**
 * 读取一个扩展/网页 JSON 导出，返回 `{conversations, options}`。
 *
 * 行为与 dsh-import.mjs 的 conversationsOf 对齐（0.6 起 dsh-import 会给每条会话补 source）：
 *   - `{format:'dsh-deepseek-export', conversations:[...]}` / 任意 `{conversations:[...]}` → extension-json
 *   - `{messages:[...]}` / `[...]` → raw（id/title = 文件名）
 *   - `{data:{biz_data:{chat_messages, chat_session}}}` → deepseek-web
 * 无法识别时抛出与 dsh-import 相同风格的错误。
 *
 * @param {string} file
 * @returns {{conversations:Array<object>, options:object|null}}
 */
export function readJsonExport(file) {
  const abs = path.resolve(file);
  const raw = readJson(abs);
  const options = raw && !Array.isArray(raw) ? raw.options ?? null : null;
  const withSource = (conversation, type) => {
    const createdAt = toTimeMs(conversation?.createdAt);
    const updatedAt = toTimeMs(conversation?.updatedAt);
    return {
      ...conversation,
      source: {
        type,
        path: abs,
        ...(createdAt !== undefined ? { createdAt } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      },
    };
  };

  if (raw?.format === 'dsh-deepseek-export' && Array.isArray(raw.conversations)) {
    return { conversations: raw.conversations.map((c) => withSource(c, 'extension-json')), options };
  }
  if (Array.isArray(raw?.conversations)) {
    return { conversations: raw.conversations.map((c) => withSource(c, 'extension-json')), options };
  }
  if (Array.isArray(raw?.messages)) {
    const base = path.basename(abs, '.json');
    return { conversations: [withSource({ id: base, title: base, messages: raw.messages }, 'raw')], options };
  }
  if (Array.isArray(raw)) {
    const base = path.basename(abs, '.json');
    return { conversations: [withSource({ id: base, title: base, messages: raw }, 'raw')], options };
  }

  // 兼容 DeepSeek 网页 / App 的原始响应
  const biz = raw?.data?.biz_data ?? raw?.biz_data;
  const msgs = biz?.chat_messages;
  if (Array.isArray(msgs) && msgs.length) {
    return {
      options,
      conversations: [
        withSource(
          {
            id: biz.chat_session?.id ?? path.basename(abs, '.json'),
            title: biz.chat_session?.title ?? path.basename(abs, '.json'),
            createdAt: biz.chat_session?.inserted_at ?? biz.chat_session?.created_at,
            updatedAt: biz.chat_session?.updated_at,
            messages: msgs.map((m) => ({
              role: /USER/i.test(String(m.role)) ? 'user' : 'assistant',
              content: typeof m.content === 'string' ? m.content : '',
              thinking: m.thinking_content ?? '',
              files: Array.isArray(m.files) ? m.files.map((f) => ({ name: f.file_name ?? 'file', url: f.url ?? null })) : [],
            })),
          },
          'deepseek-web'
        ),
      ],
    };
  }
  throw new Error(`${abs}：无法识别的导出格式（既不是 dsh-deepseek-export，也没有 chat_messages）`);
}

// ---------------------------------------------------------------- item 构造

function baseItem({ abs, kind, index, conversationId = null, title = '', sourceType = null }) {
  return {
    key: `${kind}:${abs}#${index}:${conversationId ?? ''}`,
    file: abs,
    kind,
    index,
    sourceType,
    conversationId,
    // 兼容 peekExport 风格的 `id` 字段（筛选 / 展示可直接用）
    id: conversationId,
    title,
    messageCount: 0,
    turns: 0,
    characters: 0,
    firstUser: '',
    lastAssistant: '',
    branches: kind === 'zip' ? [] : null,
    branchDefault: null,
    totalMessages: 0,
    thinking: 0,
    attachments: 0,
    imported: null,
    estimate: null,
    readable: true,
    error: null,
    conversation: null,
  };
}

function errorItem({ abs, kind, index, error, conversationId = null, title = '', extra = {} }) {
  const item = baseItem({ abs, kind, index, conversationId, title });
  item.readable = false;
  item.error = String(error?.message ?? error);
  if (kind === 'zip') {
    item.branches = [];
  }
  return { ...item, ...extra };
}

function conversationIdOf(conversation) {
  const raw = conversation?.id;
  if (raw === null || raw === undefined || raw === '') return null;
  return raw;
}

function titleOf(conversation) {
  return typeof conversation?.title === 'string' && conversation.title.trim() ? conversation.title : DEFAULT_TITLE;
}

/**
 * 中间模型会话 → picker item。
 * 字段统计口径（TUI 展示 / 估算共用）：
 *   messageCount = 会话 messages 条数（ZIP 为默认分支转换后的条数；CONTENT_FILTER 轮已跳过）
 *   turns        = role === 'user' 的条数
 *   characters   = messages[].content 的字符数之和（不含 thinking）
 *   firstUser / lastAssistant = 首条用户消息 / 末条助手消息，压缩空白后截 40 字
 */
function itemFromConversation({
  abs,
  kind,
  index,
  conversation,
  sourceType = null,
  branches = null,
  branchDefault = null,
  totalMessages = null,
  marksByConversation,
  doEstimate = true,
  estimateOptions = {},
  keepConversation = true,
  includeMessageList = false,
  rowConversationId = null,
  conversationIdOverride = null,
}) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  // ZIP：dsh-import 载入后会把会话 id 归一成索引行 id（row.id），这里用同一个值，
  // 保证 pickerImportArgs 的 `only` 与 --branch / 账本标记一致；JSON 保持原始 id。
  const conversationId =
    conversationIdOverride !== null && conversationIdOverride !== undefined
      ? conversationIdOverride
      : conversationIdOf(conversation) ?? rowConversationId ?? null;
  const title = titleOf(conversation);
  const firstUserRaw = messages.find((m) => m?.role === 'user')?.content ?? '';
  const lastAssistantRaw = [...messages].reverse().find((m) => m?.role === 'assistant')?.content ?? '';
  const characters = messages.reduce((sum, m) => sum + String(m?.content ?? '').length, 0);
  const item = baseItem({ abs, kind, index, conversationId, title, sourceType });
  item.messageCount = messages.length;
  item.turns = messages.filter((m) => m?.role === 'user').length;
  item.characters = characters;
  item.firstUser = shorten(firstUserRaw);
  item.lastAssistant = shorten(lastAssistantRaw);
  item.branches = branches;
  item.branchDefault = branchDefault;
  item.totalMessages = totalMessages ?? messages.length;
  item.thinking = messages.filter((m) => typeof m?.thinking === 'string' && m.thinking.trim()).length;
  item.attachments = messages.reduce((sum, m) => sum + (Array.isArray(m?.files) ? m.files.length : 0), 0);
  // 已导入标记优先按转换后的会话 id 匹配；ZIP 再回退到索引行 id（两者正常相同）
  item.imported =
    markLookup(marksByConversation, conversationId) ??
    (conversationIdOverride !== null ? markLookup(marksByConversation, conversationIdOf(conversation)) : null) ??
    (rowConversationId !== null ? markLookup(marksByConversation, rowConversationId) : null);
  item.estimate = doEstimate ? safeEstimate(conversation, estimateOptions) : null;
  item.conversation = keepConversation ? conversation : null;
  if (includeMessageList) item.messageList = messages;
  return item;
}

// ---------------------------------------------------------------- previews（可选：复用 peekExport 的结果）

function normalizePreviews(previews) {
  if (!previews) return null;
  if (previews instanceof Map) return previews;
  const map = new Map();
  if (Array.isArray(previews)) {
    for (const peek of previews) {
      const key = path.resolve(String(peek?.file ?? ''));
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(peek);
    }
    return map;
  }
  if (isPlainObject(previews)) {
    for (const [file, list] of Object.entries(previews)) {
      map.set(path.resolve(file), Array.isArray(list) ? list : []);
    }
    return map;
  }
  return null;
}

// ---------------------------------------------------------------- JSON 文件 → items

function buildJsonItems(abs, ctx) {
  const { marksByConversation, doEstimate, estimateOptions, keepConversations, previewMap } = ctx;
  const items = [];
  const peekList = previewMap?.get(abs);

  // 优先用调用方给的 peekExport 结果（TUI 走这条，保证与 dsh-import 的 JSON 解析完全一致）
  if (Array.isArray(peekList)) {
    peekList.forEach((peek, i) => {
      const index = i + 1;
      if (peek?.error) {
        items.push(errorItem({ abs, kind: 'json', index, error: peek.error }));
        return;
      }
      const messageList = Array.isArray(peek?.messageList) ? peek.messageList : [];
      const id = peek?.id ?? null;
      const conversation = {
        id,
        title: typeof peek?.title === 'string' && peek.title ? peek.title : DEFAULT_TITLE,
        messages: messageList,
      };
      items.push(
        itemFromConversation({
          abs,
          kind: 'json',
          index,
          conversation,
          sourceType: 'extension-json',
          marksByConversation,
          doEstimate,
          estimateOptions,
          keepConversation: keepConversations,
          includeMessageList: true,
        })
      );
    });
    return items;
  }

  try {
    const { conversations } = readJsonExport(abs);
    conversations.forEach((conversation, i) => {
      const index = i + 1;
      items.push(
        itemFromConversation({
          abs,
          kind: 'json',
          index,
          conversation,
          sourceType: conversation?.source?.type ?? 'extension-json',
          marksByConversation,
          doEstimate,
          estimateOptions,
          keepConversation: keepConversations,
          includeMessageList: true,
        })
      );
    });
  } catch (error) {
    items.push(errorItem({ abs, kind: 'json', index: 1, error: error?.message ?? error }));
  }
  return items;
}

// ---------------------------------------------------------------- ZIP 文件 → items

function zipRowErrorItem(abs, index, rowId, error, marksByConversation, extra = {}) {
  const imported = markLookup(marksByConversation, rowId);
  return errorItem({
    abs,
    kind: 'zip',
    index,
    conversationId: rowId,
    title: extra.title ?? '',
    error,
    extra: {
      imported,
      branches: extra.branches ?? [],
      branchDefault: extra.branchDefault ?? null,
      totalMessages: extra.totalMessages ?? 0,
    },
  });
}

function buildZipItems(abs, ctx) {
  const { marksByConversation, doEstimate, estimateOptions, keepConversations } = ctx;
  const items = [];
  let archive;
  try {
    archive = openExportArchive(abs);
    const { rows } = readOfficialIndex(archive);
    rows.forEach((row, i) => {
      const index = i + 1;
      let fileObj;
      try {
        fileObj = readOfficialSessionFile(archive, row.id);
      } catch (error) {
        items.push(zipRowErrorItem(abs, index, row.id, error, marksByConversation));
        return;
      }
      if (!fileObj || !Array.isArray(fileObj.messages)) {
        items.push(
          zipRowErrorItem(abs, index, row.id, '会话文件结构不对（缺 messages）', marksByConversation, {
            title: typeof fileObj?.title === 'string' ? fileObj.title : '',
          })
        );
        return;
      }

      // 分支列表（当前 / 最新 / 最长 / 其余）与默认分支（current_message_id，缺省取最大 id）
      let branches = [];
      let branchDefault = null;
      try {
        const resolved = resolveOfficialBranch(fileObj, 'current');
        branches = Array.isArray(resolved?.branches) ? resolved.branches : listOfficialBranches(fileObj);
        branchDefault =
          resolved?.leafId ?? branches.find((b) => b.isCurrent)?.leafId ?? branches[0]?.leafId ?? null;
      } catch {
        // 分支信息读不出来不阻塞列表；分支 prompt 会退化为跳过
        branches = [];
        branchDefault = null;
      }

      let conversation;
      try {
        conversation = convertOfficialSession(fileObj, {
          sourcePath: abs,
          entry: `chat_sessions/${row.id}.json`,
          updatedAt: row.updatedAt,
        });
      } catch (error) {
        const chainUsers = (fileObj.messages || []).filter((m) => m?.role === 'USER').length;
        items.push(
          zipRowErrorItem(abs, index, row.id, error, marksByConversation, {
            title: typeof fileObj.title === 'string' ? fileObj.title : '',
            branches,
            branchDefault,
            totalMessages: fileObj.messages.length,
            turns: chainUsers,
          })
        );
        return;
      }

      items.push(
        itemFromConversation({
          abs,
          kind: 'zip',
          index,
          conversation,
          sourceType: 'official-zip',
          branches,
          branchDefault,
          totalMessages: fileObj.messages.length,
          rowConversationId: row.id,
          conversationIdOverride: row.id,
          marksByConversation,
          doEstimate,
          estimateOptions,
          keepConversation: keepConversations,
        })
      );
    });
  } catch (error) {
    items.push(errorItem({ abs, kind: 'zip', index: 1, error: error?.message ?? error }));
  } finally {
    try {
      archive?.close?.();
    } catch {
      /* 忽略关闭失败 */
    }
  }
  return items;
}

// ---------------------------------------------------------------- 构建模型

/**
 * 扫描若干导出文件（JSON / ZIP 混合），产出可选条目。
 *
 * @param {object} options
 * @param {string|string[]} options.files 导出文件路径（按顺序）
 * @param {string} [options.dshHome] DSH_HOME；缺省 `$DSH_HOME` / `~/.dsh`
 * @param {Array<string|{path:string}>} [options.workspacePaths] 配置的工作区路径（用于扫描 .dsh-imported 回退标记）
 * @param {object} [options.marks] 预先 readImportedMarks() 的结果（或 byConversation 映射），避免重复读账本
 * @param {Array|object|Map} [options.previews] 可选的 peekExport([file]) 结果（仅用于 JSON 文件；按 file 分组或直接数组）
 * @param {boolean} [options.estimate=true] 是否计算成本估算
 * @param {object} [options.estimateOptions] 传给 estimateConversation 的选项（thinking/textOnly/model/pricing）
 * @param {boolean} [options.keepConversations=true] 是否在 item 上保留中间模型 conversation（估算聚合用）
 * @returns {{items:Array<object>, files:string[], marks:Object<string,object>, warnings:string[]}}
 */
export function buildPickerModel(options = {}) {
  const files = asArray(options.files).map((file) => path.resolve(String(file)));
  const dshHome = options.dshHome ?? undefined;
  const workspacePaths = asArray(options.workspacePaths);
  const warnings = [];

  let marksByConversation = {};
  if (options.marks) {
    if (isPlainObject(options.marks) && isPlainObject(options.marks.byConversation)) {
      marksByConversation = options.marks.byConversation;
      if (Array.isArray(options.marks.warnings)) warnings.push(...options.marks.warnings);
    } else if (isPlainObject(options.marks)) {
      marksByConversation = options.marks;
    } else if (options.marks instanceof Map) {
      marksByConversation = Object.fromEntries(options.marks);
    }
  } else {
    try {
      const result = readImportedMarks({ dshHome, workspacePaths });
      marksByConversation = result?.byConversation ?? {};
      if (Array.isArray(result?.warnings)) warnings.push(...result.warnings);
    } catch (error) {
      warnings.push(`读取已导入标记失败：${error?.message ?? error}`);
    }
  }

  const doEstimate = options.estimate !== false;
  const estimateOptions = isPlainObject(options.estimateOptions) ? { ...options.estimateOptions } : {};
  const keepConversations = options.keepConversations !== false;
  const previewMap = normalizePreviews(options.previews);
  const ctx = { marksByConversation, doEstimate, estimateOptions, keepConversations, previewMap };

  const items = [];
  for (const abs of files) {
    if (/\.zip$/i.test(abs)) items.push(...buildZipItems(abs, ctx));
    else items.push(...buildJsonItems(abs, ctx));
  }
  return { items, files, marks: marksByConversation, warnings };
}

// ---------------------------------------------------------------- 筛选 / 全选

/**
 * 按关键词筛选条目：标题、会话 id（conversationId / id）大小写不敏感包含匹配。
 * 空 query（或全空白）返回全部条目的浅拷贝；不改变原数组顺序。
 *
 * @param {Array<object>} items
 * @param {string} [query]
 * @returns {Array<object>}
 */
export function filterPickerItems(items, query) {
  const list = Array.isArray(items) ? items : [];
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!needle) return list.slice();
  return list.filter((item) => {
    if (!item) return false;
    const fields = [item.title, item.conversationId, item.id];
    return fields.some(
      (value) => value !== null && value !== undefined && String(value).toLowerCase().includes(needle)
    );
  });
}

/**
 * `all` 的语义：当前筛选结果里所有可读（无 error）的条目。
 * 空 query 时 = 全部可读条目。
 *
 * @param {Array<object>} items
 * @param {string} [query]
 * @returns {Array<object>}
 */
export function selectAllFiltered(items, query) {
  return filterPickerItems(items, query).filter((item) => item && !item.error && item.readable !== false);
}

// ---------------------------------------------------------------- 分支

/**
 * 取一条 ZIP 条目的分支列表（official listOfficialBranches 结果）；
 * JSON 条目返回 null。条目构建时已带 branches；缺失时懒读 ZIP。
 *
 * @param {object} item
 * @returns {Array<object>|null}
 */
export function branchChoicesFor(item) {
  if (!item || item.kind !== 'zip') return null;
  if (Array.isArray(item.branches)) return item.branches;
  if (typeof item.file === 'string' && item.conversationId !== null && item.conversationId !== undefined) {
    let archive;
    try {
      archive = openExportArchive(item.file);
      const fileObj = readOfficialSessionFile(archive, String(item.conversationId));
      return listOfficialBranches(fileObj);
    } catch {
      return null;
    } finally {
      try {
        archive?.close?.();
      } catch {
        /* 忽略 */
      }
    }
  }
  return null;
}

function branchError(branches, raw) {
  return `找不到分支：${raw}（可用：current / latest / longest / 1..${branches.length} / #叶子消息 id）`;
}

/**
 * 解析分支选择输入：
 *   - 空 / undefined → current（回车默认）
 *   - 'current' | 'latest' | 'longest' → 对应 token
 *   - 纯数字：先按 1-based 序号（与官方分支列表 / runImport --branch 一致）；序号超出范围时再按叶子 id
 *   - '#<id>' / 'id:<id>' → 明确按叶子消息 id（避免与序号混淆）
 *   - 其他 → 叶子 id 精确匹配；找不到返回 {ok:false, error}
 *
 * @param {object} item ZIP 条目
 * @param {string|number} [input]
 * @returns {{ok:true, branch?:string, branchLeafId?:any, leafId:any, rule:string, row:object|null}|{ok:false, error:string, available:Array<object>}}
 */
export function resolveBranchChoice(item, input) {
  const branches = branchChoicesFor(item) ?? [];
  const raw = input === null || input === undefined ? '' : String(input).trim();
  const token = raw.toLowerCase();
  const currentRow = branches.find((b) => b.isCurrent) ?? branches[0] ?? null;
  const currentLeafId = currentRow?.leafId ?? item?.branchDefault ?? null;

  if (!raw) {
    return { ok: true, branch: 'current', leafId: currentLeafId, rule: 'current', row: currentRow };
  }
  if (token === 'current' || token === 'latest' || token === 'longest') {
    let row = null;
    if (token === 'current') row = branches.find((b) => b.isCurrent) ?? null;
    else if (token === 'latest') row = branches.find((b) => b.isLatest) ?? branches[0] ?? null;
    else row = branches.find((b) => b.isLongest) ?? branches[0] ?? null;
    return { ok: true, branch: token, leafId: row?.leafId ?? currentLeafId, rule: token, row };
  }
  if (/^#\d+$/.test(raw) || /^id:\d+$/i.test(raw)) {
    const leafToken = raw.replace(/^#/, '').replace(/^id:/i, '');
    const row = branches.find((b) => String(b.leafId) === leafToken);
    if (row) return { ok: true, branchLeafId: row.leafId, leafId: row.leafId, rule: 'leaf-id', row };
    return { ok: false, error: branchError(branches, raw), available: branches };
  }
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n >= 1 && n <= branches.length) {
      const row = branches[n - 1];
      return { ok: true, branchLeafId: row.leafId, leafId: row.leafId, rule: 'leaf-id', row };
    }
    const byLeaf = branches.find((b) => String(b.leafId) === raw);
    if (byLeaf) return { ok: true, branchLeafId: byLeaf.leafId, leafId: byLeaf.leafId, rule: 'leaf-id', row: byLeaf };
    return { ok: false, error: branchError(branches, raw), available: branches };
  }
  const byId = branches.find((b) => String(b.leafId) === raw);
  if (byId) return { ok: true, branchLeafId: byId.leafId, leafId: byId.leafId, rule: 'leaf-id', row: byId };
  return { ok: false, error: branchError(branches, raw), available: branches };
}

function branchArgsFor(item, value) {
  const branches = branchChoicesFor(item) ?? [];
  const currentRow = branches.find((b) => b.isCurrent) ?? branches[0] ?? null;
  const defaultChoice = {
    branch: 'current',
    branchLeafId: null,
    leafId: currentRow?.leafId ?? item?.branchDefault ?? null,
    rule: 'current',
    row: currentRow,
  };
  if (value === null || value === undefined || value === '') return defaultChoice;
  if (typeof value === 'string' || typeof value === 'number') {
    const resolved = resolveBranchChoice(item, value);
    if (!resolved.ok) throw new Error(resolved.error);
    return {
      branch: resolved.branch ?? null,
      branchLeafId: resolved.branchLeafId ?? null,
      leafId: resolved.leafId ?? null,
      rule: resolved.rule,
      row: resolved.row ?? null,
    };
  }
  if (isPlainObject(value)) {
    if (value.ok === false) throw new Error(value.error || '无效的分支选择');
    if (value.branchLeafId !== null && value.branchLeafId !== undefined && value.branchLeafId !== '') {
      return { branch: null, branchLeafId: value.branchLeafId, leafId: value.branchLeafId, rule: 'leaf-id', row: value.row ?? null };
    }
    if (value.branch !== null && value.branch !== undefined && value.branch !== '') {
      const resolved = resolveBranchChoice(item, String(value.branch));
      if (resolved.ok) {
        return {
          branch: resolved.branch ?? null,
          branchLeafId: resolved.branchLeafId ?? null,
          leafId: resolved.leafId ?? null,
          rule: resolved.rule,
          row: resolved.row ?? null,
        };
      }
      // 透传给 runImport，由它做最终校验
      return { branch: String(value.branch), branchLeafId: null, leafId: null, rule: null, row: null };
    }
    if (value.leafId !== null && value.leafId !== undefined && value.leafId !== '') {
      return { branch: null, branchLeafId: value.leafId, leafId: value.leafId, rule: 'leaf-id', row: value.row ?? null };
    }
    if (typeof value.rule === 'string' && ['current', 'latest', 'longest'].includes(value.rule)) {
      return branchArgsFor(item, value.rule);
    }
    if (value.rule === 'current_message_id') return branchArgsFor(item, 'current');
    return defaultChoice;
  }
  return defaultChoice;
}

// ---------------------------------------------------------------- 导入参数

/**
 * 把选中的 picker 条目变成 runImport 参数。
 *
 * 规则：
 *   - files：选中条目涉及的导出文件（按选中顺序去重）
 *   - JSON 条目：用 `only` 按会话 id 选择
 *   - ZIP 条目：单 ZIP 用 `pick`（1-based 序号）+ `only`（会话 id）；跨多个 ZIP 时 `pick:['all']` + `only` 过滤
 *   - 分支：仅「只选中一条 ZIP」时传 `branch`（current/latest/longest）或 `branchLeafId`（明确叶子）；
 *     多选 / JSON 不传分支
 *   - fromIndex：仅单条 JSON 时可用（TUI 的起始消息 prompt）；单条 ZIP 忽略
 *   - allowDuplicate：仅在显式确认重复导入时为 true；dedupe 固定 'skip'
 *
 * @param {object} params
 * @param {Array<object>} params.selected 选中的 picker 条目
 * @param {object|string} params.workspace 工作区对象（{path,id?,title?}）或路径字符串
 * @param {object|Map} [params.branchByItem] 分支选择：key 为 item.key（或 conversationId）→ 分支 token / resolveBranchChoice 结果
 * @param {number} [params.fromIndex] JSON 起始消息下标（0-based；仅单条 JSON）
 * @param {object|Map} [params.fromIndexByItem] key → fromIndex
 * @param {boolean} [params.allowDuplicate=false]
 * @returns {{files:string[], workspacePath:string, only:Array|null, pick:Array<string>|null, branch:string|null, branchLeafId:any, fromIndex:number|null, allowDuplicate:boolean, dedupe:'skip'}}
 */
export function pickerImportArgs(params = {}) {
  const selected = (Array.isArray(params.selected) ? params.selected : []).filter(Boolean);
  if (!selected.length) throw new Error('pickerImportArgs：没有选中任何对话');
  for (const item of selected) {
    if (item.error || item.readable === false) {
      throw new Error(`不能导入读取失败的对话：${item.title || item.conversationId || item.error || '(未知)'}`);
    }
  }

  const workspace = params.workspace;
  const workspacePath =
    typeof workspace === 'string' ? workspace : typeof workspace?.path === 'string' ? workspace.path : '';
  if (!workspacePath) throw new Error('pickerImportArgs：缺少目标工作区（workspace.path）');

  const files = [];
  for (const item of selected) {
    if (typeof item.file !== 'string' || !item.file) throw new Error('pickerImportArgs：条目缺少 file');
    if (!files.includes(item.file)) files.push(item.file);
  }

  const jsonItems = selected.filter((item) => item.kind !== 'zip');
  const zipItems = selected.filter((item) => item.kind === 'zip');
  const zipFiles = [...new Set(zipItems.map((item) => item.file))];

  // only：JSON 用会话 id；ZIP 也用转换后的会话 id 兜底过滤（pick 已经限制读取范围）
  const only = [];
  for (const item of selected) {
    if (item.kind === 'zip' && !item.conversationId) {
      throw new Error(`无法选择缺少 id 的对话：${item.title || item.file}`);
    }
    if (item.conversationId !== null && item.conversationId !== undefined && item.conversationId !== '') {
      if (!only.includes(item.conversationId)) only.push(item.conversationId);
    }
  }
  if (jsonItems.some((item) => item.conversationId === null || item.conversationId === undefined || item.conversationId === '')) {
    const missing = jsonItems.find((item) => item.conversationId === null || item.conversationId === undefined || item.conversationId === '');
    throw new Error(`无法选择缺少 id 的对话：${missing.title || missing.file}（JSON 对话需要 id 才能用 only 精确选择）`);
  }

  let pick = null;
  if (zipItems.length > 0) {
    if (zipFiles.length === 1) {
      pick = [];
      for (const item of zipItems) {
        const token =
          Number.isInteger(item.index) && item.index >= 1 ? String(item.index) : String(item.conversationId);
        if (!pick.includes(token)) pick.push(token);
      }
    } else {
      // runImport 的 pick 作用于每个 ZIP 文件，跨 ZIP 选择无法按文件分别传序号；
      // 退化为 pick:['all'] + only 过滤（这些条目已确认都有 conversationId）。
      pick = ['all'];
    }
  }

  // 分支：仅单条 ZIP
  let branch = null;
  let branchLeafId = null;
  if (selected.length === 1 && selected[0].kind === 'zip') {
    const item = selected[0];
    const map = params.branchByItem;
    let value;
    if (map instanceof Map) value = map.get(item.key) ?? map.get(item.conversationId);
    else if (isPlainObject(map)) value = map[item.key] ?? (item.conversationId !== null ? map[item.conversationId] : undefined);
    const choice = branchArgsFor(item, value);
    branch = choice.branch ?? null;
    branchLeafId = choice.branchLeafId ?? null;
  }

  // fromIndex：仅单条 JSON
  let fromIndex = null;
  if (selected.length === 1 && selected[0].kind !== 'zip') {
    let value;
    if (Number.isInteger(params.fromIndex)) value = params.fromIndex;
    else {
      const map = params.fromIndexByItem;
      if (map instanceof Map) value = map.get(selected[0].key);
      else if (isPlainObject(map)) value = map[selected[0].key];
    }
    if (Number.isInteger(value) && value >= 0) fromIndex = value;
  }

  return {
    files,
    workspacePath,
    only: only.length ? only : null,
    pick,
    branch,
    branchLeafId,
    fromIndex,
    allowDuplicate: params.allowDuplicate === true,
    dedupe: 'skip',
  };
}
