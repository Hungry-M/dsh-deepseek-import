/**
 * import-ledger.mjs — 0.6 D+：导入账本、内容指纹、去重决策。
 *
 * 对应 docs/misc/0.6-spec-core.md §3.1（账本 / 已导入标记）、§3.2（指纹 / 去重 v2）。
 * 零依赖、Node ≥22、纯 ESM；不 import dsh-import.mjs（无环）。
 *
 * 账本位置：$DSH_HOME/storages/dsh-deepseek-import/imports.json
 *   - DSH_HOME 每次调用时解析（显式 dshHome > 环境变量 DSH_HOME > ~/.dsh），临时 home 测试可用；
 *   - 结构：{ version: 1, updatedAt: 'ISO', imports: { [conversationId]: record } }；
 *   - record 顶层字段始终描述「最优（best-ranked）」的一次导入；history 保存每一次导入
 *     （含当前顶层、allow-duplicate 副本、被替换的旧导入）；
 *   - 写：锁文件 imports.json.lock（open 'wx'，重试 ≤2s，>30s 视为陈旧锁），
 *     临时文件 + rename 原子替换；写前把上一份有效账本复制到 imports.json.bak；
 *     损坏文件在下次写入时保留为 imports.json.corrupt-<ts>；
 *   - 读：损坏/不可读 → 回退 .bak → 仍不行则空账本 + warning（加载本身不改盘）；
 *   - 过期清理：会话目录 $DSH_HOME/sessions/*\/<sessionId> 已不存在的导入，
 *     读取标记时忽略，写入账本时清理（可用 pruneStale:false 关闭）。
 *
 * 指纹（§3.2，分支选择之后、截断之前计算）：
 *   - contentFingerprint：消息的规范化 JSON（role / 文本 / 思考 / 附件名+大小 / references /
 *     steps 的文本块 + 工具调用名/参数/结果/错误/meta）；忽略 id、时间、标题、status、options；
 *     文本做 CRLF→LF + trim；工具参数解析后按键排序规范化；
 *   - definitionFingerprint：{ contentFingerprint, branch, branchLeafId, fromIndex, thinking,
 *     keepAll, keepInterrupted, textOnly, tail, archive } 的规范化 JSON。
 *
 * 去重（§3.2）：
 *   - 同批去重始终生效（与 --dedupe 无关），按 conversationId 分组保留 comparator 胜者；
 *   - 账本去重：内容相同 → 跳过 already-imported/identical；内容不同 → comparator 比较，
 *     新者胜 → import + replaced（旧会话永不自动删除）；旧者胜 → 跳过；
 *     allowDuplicate → 仍然导入，记 duplicate-allowed，顶层保持最优；
 *   - planDedupe 只读：不写盘、不修改传入的 ledger/candidates。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LEDGER_VERSION = 1;

/** 来源优先级：official-zip(3) > extension-json(2) > deepseek-web(1) > raw(1)。 */
export const SOURCE_RANK = Object.freeze({
  'official-zip': 3,
  'extension-json': 2,
  'deepseek-web': 1,
  raw: 1,
});

const STORAGE_PARTS = ['storages', 'dsh-deepseek-import'];
const LEDGER_FILE = 'imports.json';
const LEDGER_LOCK_FILE = 'imports.json.lock';
const LEDGER_BAK_FILE = 'imports.json.bak';
const LEDGER_CORRUPT_PREFIX = 'imports.json.corrupt-';
const DEFAULT_LOCK_RETRY_MS = 2000;
const DEFAULT_STALE_LOCK_MS = 30000;
const DEFAULT_LOCK_POLL_MS = 25;
const DEFAULT_OPTION_VALUES = Object.freeze({
  thinking: false,
  keepAll: false,
  keepInterrupted: false,
  textOnly: false,
  tail: null,
  autoTrim: false,
  branch: 'current',
  branchLeafId: null,
  fromIndex: null,
  archive: 'full',
});

// ---------------------------------------------------------------- 基础工具

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeArgs(options) {
  if (typeof options === 'string') return { dshHome: options };
  return isPlainObject(options) ? options : {};
}

function warnSink(warnings, onWarning) {
  return (message) => {
    if (typeof message !== 'string' || !message) return;
    warnings.push(message);
    if (typeof onWarning === 'function') {
      try {
        onWarning(message);
      } catch {
        /* 回调出错不影响主流程 */
      }
    }
  };
}

function sleepSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* 极端环境没有 SharedArrayBuffer 时退化为忙等（一般不会走到） */
    }
  }
}

function isoStamp(now) {
  return new Date(now).toISOString().replace(/[-:.]/g, '');
}

function normalizeImportedAt(value) {
  if (typeof value === 'string' && value.trim()) return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (value !== null && value !== undefined && value !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return new Date(n).toISOString();
  }
  return new Date().toISOString();
}

function resolveNow(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now.getTime();
  const n = Number(now);
  return now !== null && now !== undefined && Number.isFinite(n) ? n : Date.now();
}

// ---------------------------------------------------------------- 路径

/**
 * 解析 DSH_HOME：显式 dshHome > 环境变量 DSH_HOME > ~/.dsh（每次调用重新读取环境变量）。
 * @param {string|{dshHome?:string, home?:string}} [value]
 * @returns {string} 绝对路径
 */
export function resolveDshHome(value) {
  let candidate = '';
  if (typeof value === 'string') candidate = value.trim();
  else if (isPlainObject(value)) {
    if (typeof value.dshHome === 'string') candidate = value.dshHome.trim();
    else if (typeof value.home === 'string') candidate = value.home.trim();
  }
  if (!candidate) {
    const env = process.env.DSH_HOME;
    if (typeof env === 'string' && env.trim()) candidate = env.trim();
  }
  if (!candidate) candidate = path.join(os.homedir(), '.dsh');
  return path.resolve(candidate);
}

/** 账本目录：$DSH_HOME/storages/dsh-deepseek-import */
export function ledgerDir(dshHome) {
  return path.join(resolveDshHome(dshHome), ...STORAGE_PARTS);
}

/**
 * 账本文件路径：$DSH_HOME/storages/dsh-deepseek-import/imports.json
 * @param {string|{dshHome?:string}} [dshHome]
 */
export function ledgerPath(dshHome) {
  return path.join(ledgerDir(dshHome), LEDGER_FILE);
}

function backupPathFor(file) {
  return `${file}.bak`;
}

function lockPathFor(file) {
  return `${file}.lock`;
}

function normalizePathForCompare(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a, b) {
  const left = normalizePathForCompare(a);
  const right = normalizePathForCompare(b);
  return left !== '' && left === right;
}

/**
 * 会话目录是否仍存在：$DSH_HOME/sessions/<任意项目目录>/<sessionId>/。
 * @param {string|{dshHome?:string}} dshHome
 * @param {string} sessionId
 */
export function sessionDirExists(dshHome, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return false;
  const root = path.join(resolveDshHome(dshHome), 'sessions');
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      if (fs.statSync(path.join(root, entry.name, sessionId)).isDirectory()) return true;
    } catch {
      /* 该工作区下没有这个会话，继续找 */
    }
  }
  return false;
}

// ---------------------------------------------------------------- 规范化 JSON / 哈希

function canonicalizeValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const raw = value[key];
      if (raw === undefined || typeof raw === 'function' || typeof raw === 'symbol') continue;
      out[key] = canonicalizeValue(raw);
    }
    return out;
  }
  return String(value);
}

/**
 * 键有序的规范化 JSON（对象键按 UTF-16 code unit 排序，数组保持顺序，忽略 undefined）。
 * @param {*} value
 * @returns {string}
 */
export function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

/** SHA-256 十六进制（小写）。 */
export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

// ---------------------------------------------------------------- 指纹（§3.2）

const norm = (value) => {
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n').trim();
  if (value === null || value === undefined) return '';
  return String(value).replace(/\r\n?/g, '\n').trim();
};

function blockText(block) {
  if (typeof block === 'string') return block;
  if (isPlainObject(block) && typeof block.text === 'string') return block.text;
  return null;
}

function normalizeArguments(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    if (!raw.trim()) return '';
    try {
      return canonicalizeValue(JSON.parse(raw));
    } catch {
      return raw;
    }
  }
  if (typeof raw === 'object') return canonicalizeValue(raw);
  return raw;
}

/**
 * 统一工具调用的中间模型形状：
 *   A) search-links / 当前 buildEvents 使用的 { block:{name,arguments,id}, result:{content,isError}, meta }
 *   B) 规范里的 { name, arguments, result:[{type:'text',text}], isError, meta }
 * 指纹只取 name / arguments（键排序）/ isError / resultText / meta（键排序）。
 */
function normalizeCallForFingerprint(call) {
  if (!isPlainObject(call)) {
    return { name: String(call ?? ''), arguments: null, isError: false, resultText: '', meta: null };
  }
  const block = isPlainObject(call.block) ? call.block : null;
  const name = String(block?.name ?? call.name ?? '');
  const args = normalizeArguments(block?.arguments ?? call.arguments);
  let isError = call.isError === true;
  let resultText = '';
  if (Array.isArray(call.result)) {
    resultText = call.result.map(blockText).filter((t) => t !== null).join('\n');
  } else if (isPlainObject(call.result)) {
    if (call.result.isError === true) isError = true;
    if (Array.isArray(call.result.content)) {
      resultText = call.result.content.map(blockText).filter((t) => t !== null).join('\n');
    }
    if (typeof call.result.text === 'string') {
      resultText = resultText ? `${resultText}\n${call.result.text}` : call.result.text;
    }
  } else if (typeof call.result === 'string') {
    resultText = call.result;
  } else if (typeof call.resultText === 'string') {
    resultText = call.resultText;
  }
  return {
    name,
    arguments: args,
    isError,
    resultText: norm(resultText),
    meta: call.meta === undefined ? null : canonicalizeValue(call.meta),
  };
}

function normalizeStepForFingerprint(step) {
  const content = (Array.isArray(step?.content) ? step.content : []).map((block) => ({
    type: String(block?.type ?? 'text'),
    text: norm(block?.text),
  }));
  const calls = (Array.isArray(step?.calls) ? step.calls : []).map(normalizeCallForFingerprint);
  return { content, calls };
}

function normalizeFileForFingerprint(file) {
  if (isPlainObject(file)) {
    const name = norm(file.name ?? file.file_name ?? file.fileName ?? '');
    const rawSize = file.size ?? file.file_size ?? file.fileSize;
    return { name, size: finiteNumber(rawSize, 0) };
  }
  return { name: norm(file), size: 0 };
}

function normalizeReferenceForFingerprint(reference) {
  if (isPlainObject(reference)) {
    return { url: norm(reference.url), title: norm(reference.title) };
  }
  return { url: norm(reference), title: '' };
}

/** 单条消息参与指纹的规范化形状（空消息也保留，字段齐全，保证稳定）。 */
function normalizeMessageForFingerprint(message) {
  const m = isPlainObject(message) ? message : {};
  return {
    role: String(m.role ?? ''),
    text: norm(m.content),
    thinking: norm(m.thinking),
    files: (Array.isArray(m.files) ? m.files : []).map(normalizeFileForFingerprint),
    references: (Array.isArray(m.references) ? m.references : []).map(normalizeReferenceForFingerprint),
    steps: (Array.isArray(m.steps) ? m.steps : []).map(normalizeStepForFingerprint),
  };
}

function resolveMessagesForFingerprint(conversation, options) {
  if (Array.isArray(options?.messages)) return options.messages;
  if (Array.isArray(options?.branch)) return options.branch;
  if (isPlainObject(options?.branch) && Array.isArray(options.branch.messages)) return options.branch.messages;
  if (Array.isArray(conversation?.messages)) return conversation.messages;
  if (Array.isArray(conversation)) return conversation;
  return [];
}

/**
 * 内容指纹：'sha256:' + sha256(canonical JSON of messages)。
 * 忽略 id、时间、标题、status、incomplete、template、options、source、otherBranches 等元数据；
 * 保留空消息；文本 CRLF→LF + trim；工具参数与 meta 键排序。
 *
 * @param {object|Array} conversation 中间模型会话（应已完成分支选择、尚未截断）
 * @param {{branch?: any, messages?: Array}} [options]
 *   - branch 为数组或 {messages} 时用作消息来源；否则使用 conversation.messages。
 * @returns {string}
 */
export function conversationFingerprint(conversation, options = {}) {
  const messages = resolveMessagesForFingerprint(conversation, isPlainObject(options) ? options : {});
  const normalized = messages.map(normalizeMessageForFingerprint);
  return `sha256:${sha256Hex(canonicalJson(normalized))}`;
}

function normalizeDefinitionOptions(conversation, options) {
  const o = isPlainObject(options) ? options : {};
  const convBranch = isPlainObject(conversation) && isPlainObject(conversation.branch) ? conversation.branch : null;
  let branch = typeof o.branch === 'string' && o.branch ? o.branch : null;
  let branchLeafId = o.branchLeafId !== undefined && o.branchLeafId !== null && o.branchLeafId !== '' ? o.branchLeafId : null;
  if (isPlainObject(o.branch)) {
    if (branch === null && typeof o.branch.rule === 'string' && o.branch.rule) branch = o.branch.rule;
    if (branchLeafId === null && o.branch.leafId !== undefined && o.branch.leafId !== null) branchLeafId = o.branch.leafId;
  }
  if (branch === null && convBranch && typeof convBranch.rule === 'string' && convBranch.rule) branch = convBranch.rule;
  if (branchLeafId === null && convBranch && convBranch.leafId !== undefined && convBranch.leafId !== null) branchLeafId = convBranch.leafId;
  const tailNum = Number(o.tail);
  const fromNum = Number(o.fromIndex);
  return {
    branch: branch ?? 'current',
    branchLeafId,
    fromIndex: o.fromIndex !== null && o.fromIndex !== undefined && Number.isInteger(fromNum) ? fromNum : null,
    thinking: o.thinking === true,
    keepAll: o.keepAll === true,
    keepInterrupted: o.keepInterrupted === true,
    textOnly: o.textOnly === true,
    tail: o.tail !== null && o.tail !== undefined && Number.isInteger(tailNum) && tailNum > 0 ? tailNum : null,
    archive: typeof o.archive === 'string' && o.archive ? o.archive : 'full',
  };
}

/**
 * 定义指纹：'sha256:' + sha256(canonical JSON of
 *   { contentFingerprint, branch, branchLeafId, fromIndex, thinking, keepAll,
 *     keepInterrupted, textOnly, tail, archive })。
 * 同一个会话内容，只改导入选项（思考/保持版本/截断/分支等）也会得到不同定义指纹。
 *
 * @param {object|Array} conversation
 * @param {object} [options] 定义字段；可传 contentFingerprint（或 content）以复用已算内容指纹；
 *   branch 可为规则字符串或 {rule, leafId} 对象。
 * @returns {string}
 */
export function definitionFingerprint(conversation, options = {}) {
  const o = isPlainObject(options) ? options : {};
  const content =
    typeof o.contentFingerprint === 'string' && o.contentFingerprint
      ? o.contentFingerprint
      : typeof o.content === 'string' && o.content
        ? o.content
        : conversationFingerprint(conversation, o);
  const def = normalizeDefinitionOptions(conversation, o);
  return `sha256:${sha256Hex(canonicalJson({ contentFingerprint: content, ...def }))}`;
}

// ---------------------------------------------------------------- 排序比较（§3.2）

function readRankInfo(candidate) {
  const c = isPlainObject(candidate) ? candidate : {};
  const conversation = isPlainObject(c.conversation) ? c.conversation : null;
  const source = isPlainObject(c.source) ? c.source : isPlainObject(conversation?.source) ? conversation.source : null;
  const sourceType = String(c.sourceType ?? source?.type ?? conversation?.source?.type ?? 'raw');
  const updatedRaw = c.sourceUpdatedAt ?? source?.updatedAt ?? c.updatedAt ?? 0;
  const messageRaw =
    c.messageCount ??
    (Array.isArray(conversation?.messages) ? conversation.messages.length : undefined) ??
    (Array.isArray(c.messages) ? c.messages.length : undefined) ??
    c.selectedMessages ??
    conversation?.branch?.selectedMessages ??
    0;
  return {
    sourceUpdatedAt: finiteNumber(updatedRaw, 0),
    messageCount: finiteNumber(messageRaw, 0),
    sourceType,
    sourceRank: SOURCE_RANK[sourceType] ?? 1,
    title: String(c.title ?? conversation?.title ?? ''),
  };
}

/**
 * 比较「新候选」（incoming）与「已存在导入」（existing），决定谁更优。
 * 规则顺序：sourceUpdatedAt 高者胜（缺失=0）→ messageCount 高者胜 →
 * 来源优先级 official-zip(3) > extension-json(2) > deepseek-web(1) > raw(1) →
 * 全部相同则 existing 胜（existing-tie）。
 *
 * 入参可接受多种形状（都通过同一组访问器读取）：
 *   - { conversation, source, sourceUpdatedAt?, messageCount? }
 *   - 账本 record（source.type / source.updatedAt / messageCount）
 *   - 标记 mark（sourceType / sourceUpdatedAt / messageCount）
 *   - 账本 history 条目
 *
 * @param {object} incoming 新候选
 * @param {object} existing 已存在/当前保留的候选
 * @returns {{winner:'incoming'|'existing', reason:string, field:'sourceUpdatedAt'|'messageCount'|'sourcePriority'|'tie', incoming:object, existing:object}}
 *   reason ∈ incoming-newer | existing-newer | incoming-more-complete | existing-more-complete |
 *            incoming-source-priority | existing-source-priority | existing-tie
 */
export function compareCandidates(incoming, existing) {
  const a = readRankInfo(incoming);
  const b = readRankInfo(existing);
  const base = { incoming: a, existing: b };
  if (a.sourceUpdatedAt !== b.sourceUpdatedAt) {
    return a.sourceUpdatedAt > b.sourceUpdatedAt
      ? { ...base, winner: 'incoming', reason: 'incoming-newer', field: 'sourceUpdatedAt' }
      : { ...base, winner: 'existing', reason: 'existing-newer', field: 'sourceUpdatedAt' };
  }
  if (a.messageCount !== b.messageCount) {
    return a.messageCount > b.messageCount
      ? { ...base, winner: 'incoming', reason: 'incoming-more-complete', field: 'messageCount' }
      : { ...base, winner: 'existing', reason: 'existing-more-complete', field: 'messageCount' };
  }
  if (a.sourceRank !== b.sourceRank) {
    return a.sourceRank > b.sourceRank
      ? { ...base, winner: 'incoming', reason: 'incoming-source-priority', field: 'sourcePriority' }
      : { ...base, winner: 'existing', reason: 'existing-source-priority', field: 'sourcePriority' };
  }
  return { ...base, winner: 'existing', reason: 'existing-tie', field: 'tie' };
}

// ---------------------------------------------------------------- 账本记录规范化

function normalizeSource(source) {
  const s = typeof source === 'string' ? { type: source } : isPlainObject(source) ? source : {};
  const out = { type: typeof s.type === 'string' && s.type ? s.type : 'raw' };
  if (typeof s.path === 'string' && s.path) out.path = s.path;
  if (typeof s.entry === 'string' && s.entry) out.entry = s.entry;
  const updatedAt = finiteNumber(s.updatedAt, null);
  if (updatedAt !== null) out.updatedAt = updatedAt;
  if (typeof s.exportedAt === 'string' && s.exportedAt) out.exportedAt = s.exportedAt;
  else if (finiteNumber(s.exportedAt, null) !== null) out.exportedAt = finiteNumber(s.exportedAt, null);
  const createdAt = finiteNumber(s.createdAt, null);
  if (createdAt !== null) out.createdAt = createdAt;
  return out;
}

function normalizeWorkspace(workspace) {
  const w = typeof workspace === 'string' ? { path: workspace } : isPlainObject(workspace) ? workspace : {};
  return {
    id: w.id === undefined || w.id === null ? '' : String(w.id),
    path: typeof w.path === 'string' ? w.path : '',
  };
}

function normalizeFingerprint(fingerprint) {
  const f = isPlainObject(fingerprint) ? fingerprint : {};
  const out = { content: typeof f.content === 'string' ? f.content : '' };
  if (typeof f.definition === 'string' && f.definition) out.definition = f.definition;
  return out;
}

function normalizeRecordOptions(raw) {
  const o = isPlainObject(raw) ? raw : {};
  const tailNum = Number(o.tail);
  const fromNum = Number(o.fromIndex);
  return {
    thinking: o.thinking === true,
    keepAll: o.keepAll === true,
    keepInterrupted: o.keepInterrupted === true,
    textOnly: o.textOnly === true,
    tail: o.tail !== null && o.tail !== undefined && Number.isInteger(tailNum) && tailNum > 0 ? tailNum : null,
    autoTrim: o.autoTrim === true,
    branch: typeof o.branch === 'string' && o.branch ? o.branch : DEFAULT_OPTION_VALUES.branch,
    branchLeafId:
      o.branchLeafId === undefined || o.branchLeafId === null || o.branchLeafId === '' ? null : o.branchLeafId,
    fromIndex: o.fromIndex !== null && o.fromIndex !== undefined && Number.isInteger(fromNum) ? fromNum : null,
    archive: typeof o.archive === 'string' && o.archive ? o.archive : DEFAULT_OPTION_VALUES.archive,
  };
}

function historyEntryFromParts(parts) {
  const p = isPlainObject(parts) ? parts : {};
  return {
    sessionId: typeof p.sessionId === 'string' ? p.sessionId : String(p.sessionId ?? ''),
    title: typeof p.title === 'string' ? p.title : '',
    workspace: normalizeWorkspace(p.workspace),
    importedAt: normalizeImportedAt(p.importedAt),
    fingerprint: normalizeFingerprint(p.fingerprint),
    source: normalizeSource(p.source),
    messageCount: finiteNumber(p.messageCount, 0),
    turnCount: finiteNumber(p.turnCount, 0),
    options: normalizeRecordOptions(p.options),
  };
}

function normalizeHistoryEntry(entry, fallback = {}) {
  if (!isPlainObject(entry)) return null;
  const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId : entry.sessionId != null ? String(entry.sessionId) : '';
  if (!sessionId) return null;
  return historyEntryFromParts({
    sessionId,
    title: typeof entry.title === 'string' ? entry.title : fallback.title ?? '',
    workspace: entry.workspace ?? fallback.workspace,
    importedAt: entry.importedAt ?? fallback.importedAt,
    fingerprint: entry.fingerprint ?? fallback.fingerprint,
    source: entry.source ?? fallback.source,
    messageCount: entry.messageCount ?? fallback.messageCount,
    turnCount: entry.turnCount ?? fallback.turnCount,
    options: entry.options ?? fallback.options,
  });
}

function normalizeLedgerRecord(raw) {
  if (!isPlainObject(raw)) return null;
  const conversationId =
    typeof raw.conversationId === 'string' ? raw.conversationId : raw.conversationId != null ? String(raw.conversationId) : '';
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : raw.sessionId != null ? String(raw.sessionId) : '';
  if (!conversationId || !sessionId) return null;
  const title = typeof raw.title === 'string' ? raw.title : '';
  const fingerprint = normalizeFingerprint(raw.fingerprint);
  const source = normalizeSource(raw.source);
  const workspace = normalizeWorkspace(raw.workspace);
  const importedAt = normalizeImportedAt(raw.importedAt);
  const messageCount = finiteNumber(raw.messageCount, 0);
  const turnCount = finiteNumber(raw.turnCount, 0);
  const options = normalizeRecordOptions(raw.options);
  const base = { conversationId, title, fingerprint, source, workspace, sessionId, importedAt, messageCount, turnCount, options };
  const top = historyEntryFromParts(base);
  const history = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.history) ? raw.history : []) {
    const entry = normalizeHistoryEntry(item, base);
    if (!entry || seen.has(entry.sessionId)) continue;
    seen.add(entry.sessionId);
    history.push(entry.sessionId === top.sessionId ? top : entry);
  }
  if (!seen.has(top.sessionId)) history.push(top);
  return { ...base, history };
}

function instanceFromRecord(record) {
  return historyEntryFromParts(record);
}

/** 记录的每一次导入（顶层 + history，按 sessionId 去重；顶层字段为顶层那次导入的权威值）。 */
function instancesOfRecord(record) {
  const top = instanceFromRecord(record);
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(record.history) ? record.history : []) {
    if (!entry || !entry.sessionId) continue;
    const instance = entry.sessionId === top.sessionId ? { ...top } : entry;
    if (seen.has(instance.sessionId)) continue;
    seen.add(instance.sessionId);
    out.push(instance);
  }
  if (!seen.has(top.sessionId)) out.push(top);
  return out;
}

function recordFromInstance(conversationId, best, history) {
  const b = isPlainObject(best) ? best : {};
  return {
    conversationId: String(conversationId),
    title: typeof b.title === 'string' ? b.title : '',
    fingerprint: normalizeFingerprint(b.fingerprint),
    source: normalizeSource(b.source),
    workspace: normalizeWorkspace(b.workspace),
    sessionId: String(b.sessionId ?? ''),
    importedAt: normalizeImportedAt(b.importedAt),
    messageCount: finiteNumber(b.messageCount, 0),
    turnCount: finiteNumber(b.turnCount, 0),
    options: normalizeRecordOptions(b.options),
    history: (Array.isArray(history) ? history : []).map((entry) => historyEntryFromParts(entry)),
  };
}

/**
 * 从候选实例里选择最优且（可选）会话仍存在的一次导入。
 * 平局时：若 preferSessionId 对应的实例仍有效，它获胜；否则更靠前的有效历史项获胜。
 */
function pickBestInstance(instances, { preferSessionId = null, isAlive = null } = {}) {
  const alive = [];
  const dead = [];
  for (const instance of Array.isArray(instances) ? instances : []) {
    if (!instance || !instance.sessionId) continue;
    if (typeof isAlive === 'function' && !isAlive(instance.sessionId)) dead.push(instance);
    else alive.push(instance);
  }
  const removedSessions = dead.map((instance) => instance.sessionId);
  if (alive.length === 0) return { best: null, kept: [], removedSessions, removedInstances: dead };
  let best = preferSessionId ? alive.find((instance) => instance.sessionId === preferSessionId) ?? null : null;
  for (const instance of alive) {
    if (!best) {
      best = instance;
      continue;
    }
    if (instance.sessionId === best.sessionId) continue;
    if (compareCandidates(instance, best).winner === 'incoming') best = instance;
  }
  return { best, kept: alive, removedSessions, removedInstances: dead };
}

/**
 * 由会话构造账本记录（§3.1 / §3.2）。
 * 指纹在传入的 conversation.messages 上计算（调用方应已完成分支选择、尚未截断）。
 *
 * @param {object} params
 * @param {object} params.conversation 中间模型会话（id/title/messages/source/branch）
 * @param {object|string} [params.source] 来源 {type,path?,entry?,updatedAt?,exportedAt?,createdAt?}；
 *   缺省继承 conversation.source
 * @param {{id?:string, path:string}|string} params.workspace 目标工作区
 * @param {string} params.sessionId 写入的会话 id
 * @param {object} [params.options] {thinking,keepAll,keepInterrupted,textOnly,tail,autoTrim,branch,branchLeafId,fromIndex,archive}
 * @param {string|{rule?:string, leafId?:any}} [params.branch] 分支信息；缺省取 conversation.branch
 * @param {string|number|Date} [params.importedAt] 默认当前时间 ISO
 * @param {number} [params.messageCount] 默认 conversation.messages.length（分支选择后、截断前）
 * @param {number} [params.turnCount] 默认 user 消息数量
 * @returns {object} 账本 record（history 含本次导入）
 */
export function buildLedgerRecord({
  conversation,
  source,
  workspace,
  sessionId,
  options = {},
  branch = null,
  importedAt,
  messageCount,
  turnCount,
} = {}) {
  if (!isPlainObject(conversation)) throw new TypeError('buildLedgerRecord: conversation 必填');
  if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('buildLedgerRecord: sessionId 必填');
  const opts = isPlainObject(options) ? options : {};
  const convBranch = isPlainObject(conversation.branch) ? conversation.branch : null;
  const branchMeta = branch !== null && branch !== undefined ? branch : convBranch;
  let branchRule = null;
  let branchLeafId = opts.branchLeafId !== undefined && opts.branchLeafId !== null && opts.branchLeafId !== '' ? opts.branchLeafId : null;
  if (typeof branchMeta === 'string' && branchMeta) branchRule = branchMeta;
  else if (isPlainObject(branchMeta)) {
    if (typeof branchMeta.rule === 'string' && branchMeta.rule) branchRule = branchMeta.rule;
    if (branchLeafId === null && branchMeta.leafId !== undefined && branchMeta.leafId !== null) branchLeafId = branchMeta.leafId;
  }
  if (!branchRule) branchRule = typeof opts.branch === 'string' && opts.branch ? opts.branch : convBranch?.rule ?? 'current';
  if (branchLeafId === null && convBranch?.leafId !== undefined && convBranch?.leafId !== null) branchLeafId = convBranch.leafId;
  const recordOptions = normalizeRecordOptions({ ...opts, branch: branchRule, branchLeafId });

  const contentFp = conversationFingerprint(conversation, { branch: branchMeta });
  const definitionFp = definitionFingerprint(conversation, {
    branch: recordOptions.branch,
    branchLeafId: recordOptions.branchLeafId,
    fromIndex: recordOptions.fromIndex,
    thinking: recordOptions.thinking,
    keepAll: recordOptions.keepAll,
    keepInterrupted: recordOptions.keepInterrupted,
    textOnly: recordOptions.textOnly,
    tail: recordOptions.tail,
    archive: recordOptions.archive,
    contentFingerprint: contentFp,
  });

  const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  const resolvedMessageCount =
    messageCount !== undefined && messageCount !== null && Number.isFinite(Number(messageCount))
      ? Number(messageCount)
      : messages.length;
  const resolvedTurnCount =
    turnCount !== undefined && turnCount !== null && Number.isFinite(Number(turnCount))
      ? Number(turnCount)
      : messages.filter((message) => message?.role === 'user').length;

  const record = {
    conversationId: String(conversation.id ?? opts.conversationId ?? ''),
    title: typeof conversation.title === 'string' ? conversation.title : '',
    fingerprint: { content: contentFp, definition: definitionFp },
    source: normalizeSource(source ?? conversation.source),
    workspace: normalizeWorkspace(workspace),
    sessionId,
    importedAt: normalizeImportedAt(importedAt),
    messageCount: resolvedMessageCount,
    turnCount: resolvedTurnCount,
    options: recordOptions,
    history: [],
  };
  record.history = [historyEntryFromParts(record)];
  return record;
}

// ---------------------------------------------------------------- 锁 + 原子写

function acquireLock(lockFile, { retryMs = DEFAULT_LOCK_RETRY_MS, staleMs = DEFAULT_STALE_LOCK_MS, pollMs = DEFAULT_LOCK_POLL_MS } = {}) {
  const started = Date.now();
  const deadline = started + Math.max(0, Number(retryMs) || 0);
  const staleAfter = Math.max(0, Number(staleMs) || 0);
  const waitStep = Math.max(1, Math.min(Number(pollMs) || DEFAULT_LOCK_POLL_MS, 200));
  for (;;) {
    let fd;
    try {
      fd = fs.openSync(lockFile, 'wx');
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let stat = null;
      try {
        stat = fs.statSync(lockFile);
      } catch (statError) {
        if (statError?.code === 'ENOENT') continue;
        throw statError;
      }
      const age = Date.now() - stat.mtimeMs;
      if (age > staleAfter) {
        // 陈旧锁：上一次进程可能崩溃/被杀，删掉后重试
        try {
          fs.unlinkSync(lockFile);
        } catch (unlinkError) {
          if (unlinkError?.code !== 'ENOENT') throw unlinkError;
        }
        continue;
      }
      if (Date.now() >= deadline) {
        const lockError = new Error(`导入记录被占用：${lockFile}（等待 ${retryMs}ms 仍未释放；若确认没有其它导入在运行，可删除该锁文件）`);
        lockError.code = 'LEDGER_LOCKED';
        lockError.lockFile = lockFile;
        throw lockError;
      }
      sleepSync(Math.min(waitStep, Math.max(1, deadline - Date.now())));
      continue;
    }
    let released = false;
    try {
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    } catch {
      /* 锁内容只是诊断信息，写不进去不影响互斥 */
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        /* 忽略 */
      }
    }
    return {
      lockFile,
      release() {
        if (released) return;
        released = true;
        try {
          fs.unlinkSync(lockFile);
        } catch {
          /* 已不存在/无权删除都不影响结果 */
        }
      },
    };
  }
}

function parseLedgerText(text) {
  if (typeof text !== 'string') return { ok: false, error: '内容不是文本' };
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `JSON 解析失败：${error.message}` };
  }
  if (!isPlainObject(data)) return { ok: false, error: '顶层不是对象' };
  if (data.version !== LEDGER_VERSION) {
    return { ok: false, error: `版本不支持：${JSON.stringify(data.version)}（需要 ${LEDGER_VERSION}）` };
  }
  if (!isPlainObject(data.imports)) return { ok: false, error: 'imports 不是对象' };
  const imports = {};
  let dropped = 0;
  for (const [id, value] of Object.entries(data.imports)) {
    const raw = isPlainObject(value) ? { ...value, conversationId: value.conversationId ?? id } : value;
    const record = normalizeLedgerRecord(raw);
    if (!record) {
      dropped += 1;
      continue;
    }
    record.conversationId = String(id);
    imports[String(id)] = record;
  }
  return { ok: true, imports, updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null, dropped };
}

function prepareImportsForSave(imports, { dshHome, pruneStale, warn }) {
  const out = {};
  const pruned = [];
  for (const conversationId of Object.keys(imports).sort()) {
    const record = normalizeLedgerRecord(imports[conversationId]);
    if (!record) {
      warn(`忽略无效的导入记录：${conversationId}`);
      continue;
    }
    record.conversationId = conversationId;
    if (!pruneStale) {
      out[conversationId] = record;
      continue;
    }
    const instances = instancesOfRecord(record);
    const picked = pickBestInstance(instances, {
      preferSessionId: record.sessionId,
      isAlive: (sessionId) => sessionDirExists(dshHome, sessionId),
    });
    const deadSessions = [...new Set(picked.removedSessions)];
    if (!picked.best) {
      pruned.push({ conversationId, sessionIds: deadSessions, dropped: true });
      if (deadSessions.length) warn(`清理过期导入记录：${conversationId}（会话已不存在：${deadSessions.join(', ')}）`);
      continue;
    }
    const rebuilt = recordFromInstance(conversationId, picked.best, picked.kept);
    if (rebuilt.sessionId !== record.sessionId) {
      pruned.push({
        conversationId,
        sessionIds: deadSessions,
        dropped: false,
        promotedFrom: record.sessionId,
        promotedTo: rebuilt.sessionId,
      });
      warn(`导入记录 ${conversationId} 的原会话已不存在，已改用仍存在的会话 ${rebuilt.sessionId}`);
    } else if (deadSessions.length) {
      pruned.push({ conversationId, sessionIds: deadSessions, dropped: false });
      warn(`清理过期导入历史：${conversationId}（会话已不存在：${deadSessions.join(', ')}）`);
    }
    out[conversationId] = rebuilt;
  }
  return { imports: out, pruned };
}

// ---------------------------------------------------------------- 读账本

/**
 * 读取账本（只读；不创建目录/文件）。
 * 损坏/不可读 → 尝试 imports.json.bak → 仍不行则空账本 + warnings。
 * 不抛错；调用方应检查 warnings / recoveredFrom / corrupt。
 *
 * @param {string|{dshHome?:string, file?:string, onWarning?:(message:string)=>void}} [options]
 * @returns {{version:number, updatedAt:string|null, imports:Object, path:string, warnings:string[],
 *   exists:boolean, recoveredFrom:'file'|'bak'|'empty', corrupt:boolean}}
 */
export function loadLedger(options = {}) {
  const opts = normalizeArgs(options);
  const file = opts.file ? path.resolve(String(opts.file)) : ledgerPath(opts.dshHome);
  const warnings = [];
  const warn = warnSink(warnings, opts.onWarning);
  const result = {
    version: LEDGER_VERSION,
    updatedAt: null,
    imports: {},
    path: file,
    warnings,
    exists: true,
    recoveredFrom: 'file',
    corrupt: false,
  };

  let text = null;
  let readReason = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ...result, exists: false, recoveredFrom: 'empty' };
    }
    readReason = `读取失败：${error?.message ?? error}`;
  }

  let reason = readReason;
  if (text !== null) {
    const parsed = parseLedgerText(text);
    if (parsed.ok) {
      if (parsed.dropped) warn(`导入记录中有 ${parsed.dropped} 条无效条目，已忽略`);
      return { ...result, imports: parsed.imports, updatedAt: parsed.updatedAt, recoveredFrom: 'file' };
    }
    reason = parsed.error;
    result.corrupt = true;
  }

  // 回退 .bak
  const bakFile = backupPathFor(file);
  let bakText = null;
  try {
    bakText = fs.readFileSync(bakFile, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') warn(`无法读取导入记录备份 ${bakFile}：${error?.message ?? error}`);
  }
  if (bakText !== null) {
    const parsedBak = parseLedgerText(bakText);
    if (parsedBak.ok) {
      warn(`导入记录${result.corrupt ? '损坏' : '无法读取'}（${reason}），已回退到备份 ${bakFile}`);
      if (parsedBak.dropped) warn(`备份中有 ${parsedBak.dropped} 条无效条目，已忽略`);
      return {
        ...result,
        imports: parsedBak.imports,
        updatedAt: parsedBak.updatedAt,
        recoveredFrom: 'bak',
      };
    }
    warn(
      `导入记录不可用（${reason}），备份 ${bakFile} 也无法使用（${parsedBak.error}）；已按空记录处理，原文件将在下次写入时保留为 ${LEDGER_CORRUPT_PREFIX}<时间>`
    );
  } else {
    warn(
      `导入记录不可用（${reason}）且没有可用备份；已按空记录处理，原文件将在下次写入时保留为 ${LEDGER_CORRUPT_PREFIX}<时间>`
    );
  }
  return { ...result, imports: {}, recoveredFrom: 'empty' };
}

// ---------------------------------------------------------------- 写账本

/**
 * 写账本：加锁（imports.json.lock）→ 读旧账本（有效则复制到 .bak，损坏则保留为
 * imports.json.corrupt-<ts>）→ 按 pruneStale 清理过期会话 → 临时文件 + rename 原子替换。
 * 锁等待超时抛错（error.code === 'LEDGER_LOCKED'）；其它 IO 错误也抛出。
 *
 * @param {object} ledger {version?, imports:{...}}（version 固定写 1，updatedAt 写当前时间）
 * @param {object} [options]
 * @param {string} [options.dshHome]
 * @param {string} [options.file] 自定义账本路径（测试/迁移用）
 * @param {number|Date} [options.now] 写入时间（默认当前；测试可固定）
 * @param {boolean} [options.pruneStale=true] 清理会话目录已不存在的导入
 * @param {number} [options.lockRetryMs=2000]
 * @param {number} [options.staleLockMs=30000]
 * @param {number} [options.lockPollMs=25]
 * @param {boolean} [options.preserveCorrupt=true]
 * @returns {{ok:true, path:string, updatedAt:string, backupPath:string|null, corruptPreserved:string|null,
 *   pruned:Array, warnings:string[]}}
 */
export function saveLedger(ledger, options = {}) {
  const opts = normalizeArgs(options);
  const file = opts.file ? path.resolve(String(opts.file)) : ledgerPath(opts.dshHome);
  const dir = path.dirname(file);
  const dshHome = resolveDshHome(opts.dshHome);
  const nowMs = resolveNow(opts.now);
  const warnings = [];
  const warn = warnSink(warnings, opts.onWarning);
  if (!isPlainObject(ledger)) throw new TypeError('saveLedger: ledger 必须是对象');
  const sourceImports = isPlainObject(ledger.imports) ? ledger.imports : {};
  fs.mkdirSync(dir, { recursive: true });

  const lock = acquireLock(lockPathFor(file), {
    retryMs: opts.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS,
    staleMs: opts.staleLockMs ?? DEFAULT_STALE_LOCK_MS,
    pollMs: opts.lockPollMs ?? DEFAULT_LOCK_POLL_MS,
  });
  try {
    const prepared = prepareImportsForSave(sourceImports, {
      dshHome,
      pruneStale: opts.pruneStale !== false,
      warn,
    });
    const updatedAt = new Date(nowMs).toISOString();
    const output = { version: LEDGER_VERSION, updatedAt, imports: prepared.imports };
    const text = `${JSON.stringify(output, null, 2)}\n`;

    // 旧文件：有效 → 复制为 .bak；损坏 → 保留为 imports.json.corrupt-<ts>
    let previousText = null;
    try {
      previousText = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // 读不了旧文件（权限/占用）：不覆盖备份，尽量继续写
        warn(`无法读取旧导入记录 ${file}：${error?.message ?? error}`);
      }
    }
    let backupPath = null;
    let corruptPreserved = null;
    if (previousText !== null) {
      const parsedPrevious = parseLedgerText(previousText);
      if (parsedPrevious.ok) {
        const bakFile = backupPathFor(file);
        const bakTmp = `${bakFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
        try {
          fs.writeFileSync(bakTmp, previousText, 'utf8');
          fs.renameSync(bakTmp, bakFile);
          backupPath = bakFile;
        } catch (error) {
          try {
            fs.unlinkSync(bakTmp);
          } catch {
            /* 忽略 */
          }
          throw error;
        }
      } else if (opts.preserveCorrupt !== false) {
        const stamp = isoStamp(nowMs);
        let candidate = path.join(dir, `${LEDGER_CORRUPT_PREFIX}${stamp}`);
        let suffix = 1;
        while (fs.existsSync(candidate)) candidate = path.join(dir, `${LEDGER_CORRUPT_PREFIX}${stamp}-${suffix++}`);
        fs.writeFileSync(candidate, previousText, 'utf8');
        corruptPreserved = candidate;
        warn(`检测到损坏的导入记录，已保留为 ${candidate}`);
      }
    }

    // 临时文件 + rename 原子替换
    const tmpFile = path.join(dir, `${LEDGER_FILE}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    let renamed = false;
    try {
      fs.writeFileSync(tmpFile, text, 'utf8');
      fs.renameSync(tmpFile, file);
      renamed = true;
    } finally {
      if (!renamed) {
        try {
          fs.unlinkSync(tmpFile);
        } catch {
          /* 忽略 */
        }
      }
    }
    return { ok: true, path: file, updatedAt, backupPath, corruptPreserved, pruned: prepared.pruned, warnings };
  } finally {
    lock.release();
  }
}

// ---------------------------------------------------------------- 已导入标记（§3.1）

function normalizeWorkspacePaths(input) {
  const list = Array.isArray(input) ? input : input === null || input === undefined ? [] : [input];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const raw = typeof item === 'string' ? item : isPlainObject(item) ? item.path ?? item.workspacePath : '';
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const key = normalizePathForCompare(raw);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path.resolve(raw));
  }
  return out;
}

function markFromInstance(conversationId, record, instance, from) {
  const workspace = normalizeWorkspace(instance.workspace ?? record.workspace);
  return {
    conversationId: String(conversationId ?? record.conversationId ?? ''),
    sessionId: instance.sessionId,
    title: record.title || instance.title || '',
    workspaceId: workspace.id,
    workspacePath: workspace.path,
    importedAt: instance.importedAt || record.importedAt || '',
    sourceUpdatedAt: finiteNumber(instance.source?.updatedAt ?? record.source?.updatedAt, 0),
    messageCount: finiteNumber(instance.messageCount ?? record.messageCount, 0),
    contentFingerprint: instance.fingerprint?.content || record.fingerprint?.content || '',
    from,
    sourceType: instance.source?.type || record.source?.type || 'raw',
  };
}

function markFromManifest(manifest, { workspacePathHint, dshHome }) {
  if (!isPlainObject(manifest)) return null;
  if (manifest.format !== undefined && manifest.format !== 'dsh-deepseek-import/manifest') return null;
  if (manifest.version !== undefined && manifest.version !== 1) return null;
  const conversationId = typeof manifest.conversationId === 'string' ? manifest.conversationId : '';
  const sessionId = typeof manifest.sessionId === 'string' ? manifest.sessionId : '';
  const contentFingerprint = typeof manifest.fingerprint?.content === 'string' ? manifest.fingerprint.content : '';
  if (!conversationId || !sessionId || !contentFingerprint) return null;
  if (!sessionDirExists(dshHome, sessionId)) {
    return { stale: true, conversationId, sessionId };
  }
  const workspace = normalizeWorkspace(manifest.workspace);
  if (!workspace.path && workspacePathHint) workspace.path = workspacePathHint;
  const source = normalizeSource(manifest.source);
  const messageCount = finiteNumber(
    manifest.messageCount ?? manifest.branch?.selectedMessages ?? manifest.branch?.importedMessages,
    null
  );
  return {
    conversationId,
    sessionId,
    title: typeof manifest.title === 'string' ? manifest.title : '',
    workspaceId: workspace.id,
    workspacePath: workspace.path,
    importedAt: typeof manifest.importedAt === 'string' ? manifest.importedAt : '',
    sourceUpdatedAt: finiteNumber(source.updatedAt, 0),
    messageCount,
    contentFingerprint,
    from: 'manifest',
    sourceType: source.type,
  };
}

/**
 * 扫描回退标记：<workspace>/.dsh-imported/<sessionId>/manifest.json
 * 以及 $DSH_HOME/import-archive/<sessionId>/manifest.json。
 */
function scanManifestMarks({ dshHome, workspacePaths, warn }) {
  const roots = [];
  for (const workspacePath of workspacePaths) {
    roots.push({ dir: path.join(workspacePath, '.dsh-imported'), workspacePath });
  }
  roots.push({ dir: path.join(dshHome, 'import-archive'), workspacePath: null });
  const seenRoots = new Set();
  const marks = [];
  const stale = [];
  for (const root of roots) {
    const key = normalizePathForCompare(root.dir);
    if (seenRoots.has(key)) continue;
    seenRoots.add(key);
    let entries;
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifestFile = path.join(root.dir, entry.name, 'manifest.json');
      let text;
      try {
        text = fs.readFileSync(manifestFile, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') continue; // 0.5.x 旁挂目录可能只有附件/无 manifest
        warn(`无法读取导入归档清单 ${manifestFile}：${error?.message ?? error}`);
        continue;
      }
      let manifest;
      try {
        manifest = JSON.parse(text);
      } catch (error) {
        warn(`导入归档清单不是合法 JSON：${manifestFile}（${error.message}）`);
        continue;
      }
      const mark = markFromManifest(manifest, { workspacePathHint: root.workspacePath, dshHome });
      if (!mark) continue;
      if (mark.stale) {
        stale.push({ source: 'manifest', conversationId: mark.conversationId, sessionIds: [mark.sessionId] });
        continue;
      }
      marks.push(mark);
    }
  }
  return { marks, stale };
}

function normalizeMarkOptions(options) {
  if (Array.isArray(options)) return { workspacePaths: normalizeWorkspacePaths(options) };
  if (typeof options === 'string') return { dshHome: options };
  const opts = isPlainObject(options) ? { ...options } : {};
  if (opts.workspacePaths === undefined && opts.workspacePath !== undefined) opts.workspacePaths = opts.workspacePath;
  opts.workspacePaths = normalizeWorkspacePaths(opts.workspacePaths);
  return opts;
}

/**
 * 读取「已导入」标记（TUI / Host / --list-sessions 用）。
 *
 * 合并来源：
 *   1) 账本 imports.json（from:'ledger'，优先）；
 *   2) 回退清单：<workspace>/.dsh-imported/*\/manifest.json + $DSH_HOME/import-archive/*\/manifest.json
 *      （from:'manifest'；同名会话被账本覆盖）。
 * 有效性：mark 的 sessionId 必须在 $DSH_HOME/sessions/<任意项目>/<sessionId> 仍存在；
 * 顶层会话被删但 history 里还有存活会话时，使用仍存活且最优的那次导入。
 * 工作区路径不参与有效性判断（换路径不影响已导入）。
 *
 * @param {object|string[]|string} [options]
 * @param {string} [options.dshHome]
 * @param {string[]|{path:string}[]} [options.workspacePaths] 配置的工作区路径（扫描 .dsh-imported）
 * @param {object|null} [options.ledger] 已加载的账本（loadLedger 返回值）；传 null 表示忽略账本
 * @param {(message:string)=>void} [options.onWarning]
 * @returns {{byConversation:Object<string,object>, bySession:Object<string,object>, warnings:string[],
 *   stale:Array<{source:string, conversationId:string, sessionIds:string[]}>, ledgerPath:string}}
 *   mark = {conversationId, sessionId, title, workspaceId, workspacePath, importedAt,
 *           sourceUpdatedAt, messageCount, contentFingerprint, from:'ledger'|'manifest', sourceType}
 */
export function readImportedMarks(options = {}) {
  const opts = normalizeMarkOptions(options);
  const dshHome = resolveDshHome(opts.dshHome);
  const warnings = [];
  const warn = warnSink(warnings, opts.onWarning);
  const byConversation = {};
  const stale = [];
  let loadedPath = ledgerPath(opts.dshHome);

  try {
    let ledger;
    if (opts.ledger !== undefined) {
      if (opts.ledger === null) {
        ledger = { version: LEDGER_VERSION, imports: {} };
      } else if (isPlainObject(opts.ledger) && isPlainObject(opts.ledger.imports)) {
        ledger = opts.ledger;
        if (typeof ledger.path === 'string') loadedPath = ledger.path;
      } else {
        warn('传入的 ledger 结构无效，已忽略');
        ledger = { version: LEDGER_VERSION, imports: {} };
      }
    } else {
      const loaded = loadLedger({ dshHome });
      loadedPath = loaded.path;
      for (const message of loaded.warnings) warn(message);
      ledger = loaded;
    }
    for (const [conversationId, rawRecord] of Object.entries(ledger.imports)) {
      const record = normalizeLedgerRecord(rawRecord);
      if (!record) continue;
      record.conversationId = String(conversationId);
      const instances = instancesOfRecord(record);
      const picked = pickBestInstance(instances, {
        preferSessionId: record.sessionId,
        isAlive: (sessionId) => sessionDirExists(dshHome, sessionId),
      });
      if (!picked.best) {
        stale.push({
          source: 'ledger',
          conversationId: record.conversationId,
          sessionIds: instances.map((instance) => instance.sessionId),
        });
        continue;
      }
      const mark = markFromInstance(record.conversationId, record, picked.best, 'ledger');
      byConversation[mark.conversationId] = mark;
    }
  } catch (error) {
    warn(`读取导入记录失败：${error?.message ?? error}`);
  }

  // 清单回退
  try {
    const scanned = scanManifestMarks({ dshHome, workspacePaths: opts.workspacePaths, warn });
    const bestManifest = new Map();
    for (const mark of scanned.marks) {
      const current = bestManifest.get(mark.conversationId);
      if (!current) {
        bestManifest.set(mark.conversationId, mark);
        continue;
      }
      if (compareCandidates(mark, current).winner === 'incoming') bestManifest.set(mark.conversationId, mark);
    }
    for (const mark of bestManifest.values()) {
      if (byConversation[mark.conversationId]) continue; // 账本优先
      byConversation[mark.conversationId] = mark;
    }
    for (const item of scanned.stale) stale.push(item);
  } catch (error) {
    warn(`扫描导入归档清单失败：${error?.message ?? error}`);
  }

  const bySession = {};
  for (const mark of Object.values(byConversation)) {
    if (mark.sessionId) bySession[mark.sessionId] = mark;
  }
  return { byConversation, bySession, warnings, stale, ledgerPath: loadedPath };
}

// ---------------------------------------------------------------- 去重计划（§3.2）

function candidateConversation(candidate) {
  if (isPlainObject(candidate) && isPlainObject(candidate.conversation)) return candidate.conversation;
  return isPlainObject(candidate) ? candidate : {};
}

function candidateSource(candidate, conversation) {
  const raw = (isPlainObject(candidate) ? candidate.source : undefined) ?? conversation?.source ?? null;
  return normalizeSource(raw);
}

function candidateRank(candidate, conversation, source) {
  const c = isPlainObject(candidate) ? candidate : {};
  const rank = readRankInfo({
    sourceUpdatedAt: c.sourceUpdatedAt ?? source.updatedAt ?? conversation?.source?.updatedAt,
    messageCount: c.messageCount ?? (Array.isArray(conversation.messages) ? conversation.messages.length : undefined) ?? conversation?.branch?.selectedMessages,
    sourceType: c.sourceType ?? source.type,
    title: c.title ?? conversation.title,
    conversation,
  });
  return { sourceUpdatedAt: rank.sourceUpdatedAt, messageCount: rank.messageCount, sourceType: rank.sourceType, sourceRank: rank.sourceRank };
}

function definitionOptionsForCandidate(candidate, conversation) {
  const c = isPlainObject(candidate) ? candidate : {};
  const o = isPlainObject(c.definitionOptions) ? c.definitionOptions : isPlainObject(c.options) ? c.options : {};
  const convBranch = isPlainObject(conversation?.branch) ? conversation.branch : null;
  const branchMeta = c.branch !== undefined ? c.branch : convBranch;
  let branch = null;
  let branchLeafId = c.branchLeafId ?? o.branchLeafId ?? null;
  if (typeof branchMeta === 'string' && branchMeta) branch = branchMeta;
  else if (isPlainObject(branchMeta)) {
    if (typeof branchMeta.rule === 'string' && branchMeta.rule) branch = branchMeta.rule;
    if (branchLeafId === null && branchMeta.leafId !== undefined && branchMeta.leafId !== null) branchLeafId = branchMeta.leafId;
  }
  if (branch === null && convBranch && typeof convBranch.rule === 'string' && convBranch.rule) branch = convBranch.rule;
  if (branchLeafId === null && convBranch && convBranch.leafId !== undefined && convBranch.leafId !== null) branchLeafId = convBranch.leafId;
  return {
    branch: branch ?? 'current',
    branchLeafId,
    fromIndex: c.fromIndex ?? o.fromIndex ?? null,
    thinking: c.thinking ?? o.thinking ?? false,
    keepAll: c.keepAll ?? o.keepAll ?? false,
    keepInterrupted: c.keepInterrupted ?? o.keepInterrupted ?? false,
    textOnly: c.textOnly ?? o.textOnly ?? false,
    tail: c.tail ?? o.tail ?? null,
    archive: c.archive ?? o.archive ?? 'full',
  };
}

function resolveMarksForPlan(options) {
  if (isPlainObject(options.marks) && isPlainObject(options.marks.byConversation)) {
    return {
      byConversation: options.marks.byConversation,
      bySession: isPlainObject(options.marks.bySession) ? options.marks.bySession : {},
      warnings: Array.isArray(options.marks.warnings) ? options.marks.warnings : [],
    };
  }
  return readImportedMarks({
    dshHome: options.dshHome,
    workspacePaths: options.workspacePaths,
    ledger: options.ledger,
  });
}

/**
 * 计算去重决策（只读：不写盘、不修改传入的 candidates / ledger / marks）。
 *
 * 同批去重始终生效（即使 allowDuplicate）：按 conversationId 分组，保留 comparator 胜者
 * （平局保留靠前者），其余 `skipped` reason:'duplicate-in-run'。
 * 胜者再与账本/清单标记比较：
 *   - 无标记 → import / reason:'new' / dedupe:{action:'import'}
 *   - 有标记且 allowDuplicate → import / reason:'duplicate-allowed' /
 *       dedupe:{action:'duplicate-allowed'}；顶层是否换成新导入由 replacesTopLevel 给出
 *   - 内容指纹相同 → skip / reason:'already-imported' / detail:'identical'
 *   - 内容不同且新候选更优 → import / reason:'replaced' /
 *       dedupe:{action:'replaced', previousSessionId}；旧会话永不自动删除（warning 会说明）
 *   - 内容不同且已有导入更优/平局 → skip / reason:'already-imported' /
 *       detail:'existing-newer'|'existing-more-complete'|'existing-source-priority'|'existing-tie'
 *
 * 候选形状：{ conversation, source?, workspace?, sourceUpdatedAt?, messageCount?, branch?,
 *   options?, definitionOptions?, title? }，或直接传中间模型 conversation。
 *
 * @param {object} options
 * @param {Array} options.candidates 已选中的候选（分支已定、未截断）
 * @param {object} [options.ledger] loadLedger 结果；缺省按 dshHome 读取（并合并清单回退）
 * @param {object} [options.marks] readImportedMarks 结果（显式传入时不再读盘）
 * @param {boolean} [options.allowDuplicate=false] 等价于 dedupe:'all'
 * @param {'skip'|'all'} [options.dedupe] 可选；'all' 等同 allowDuplicate
 * @param {string} [options.dshHome]
 * @param {string[]} [options.workspacePaths]
 * @param {boolean} [options.dryRun=false] 仅语义标记；本函数永远只读
 * @returns {{decisions:Array, importable:Array, skipped:Array, warnings:string[]}}
 *   decision = {index, conversationId, title, action:'import'|'skip', reason, detail?, dedupe,
 *     fingerprint:{content,definition}, messageCount, sourceUpdatedAt, sourceType, candidate,
 *     existingSessionId?, existingWorkspacePath?, existingImportedAt?, existingFrom?,
 *     previousSessionId?, replacesTopLevel?, duplicateOf?, compare?}
 *   skipped[] = {conversationId, title, reason, detail?, existingSessionId?, existingWorkspacePath?}
 */
export function planDedupe(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const candidates = Array.isArray(opts.candidates) ? opts.candidates : [];
  const allowDuplicate = opts.allowDuplicate === true || opts.dedupe === 'all';
  const warnings = [];
  const warn = (message) => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const marksResult = resolveMarksForPlan(opts);
  for (const message of marksResult.warnings ?? []) warn(message);
  const byConversation = marksResult.byConversation ?? {};

  const entries = candidates.map((candidate, index) => {
    const conversation = candidateConversation(candidate);
    const source = candidateSource(candidate, conversation);
    const rawId = isPlainObject(candidate) ? candidate.conversationId : undefined;
    const conversationId = String(rawId ?? conversation.id ?? '').trim();
    const rank = candidateRank(candidate, conversation, source);
    const title = String((isPlainObject(candidate) ? candidate.title : undefined) ?? conversation.title ?? '');
    const contentFp = conversationFingerprint(conversation, {
      branch: isPlainObject(candidate) ? candidate.branch : undefined,
    });
    const definitionFp = definitionFingerprint(conversation, {
      ...definitionOptionsForCandidate(candidate, conversation),
      contentFingerprint: contentFp,
    });
    return {
      index,
      candidate,
      conversation,
      conversationId,
      title,
      rank,
      fingerprint: { content: contentFp, definition: definitionFp },
    };
  });

  // 1) 同批去重（始终生效）
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.conversationId || `__anon-${entry.index}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const droppedBy = new Map();
  for (const group of groups.values()) {
    let best = group[0];
    for (let i = 1; i < group.length; i += 1) {
      const challenger = group[i];
      if (compareCandidates(challenger.rank, best.rank).winner === 'incoming') best = challenger;
    }
    for (const entry of group) {
      if (entry !== best) droppedBy.set(entry.index, best);
    }
  }

  // 2) 账本去重
  const decisions = [];
  const importable = [];
  const skipped = [];
  for (const entry of entries) {
    const base = {
      index: entry.index,
      conversationId: entry.conversationId,
      title: entry.title,
      fingerprint: entry.fingerprint,
      messageCount: entry.rank.messageCount,
      sourceUpdatedAt: entry.rank.sourceUpdatedAt,
      sourceType: entry.rank.sourceType,
      candidate: entry.candidate,
    };

    const winner = droppedBy.get(entry.index);
    if (winner) {
      const winnerLabel = winner.title || winner.conversationId || `#${winner.index + 1}`;
      const detail = `与同批候选「${winnerLabel}」（${winner.rank.messageCount} 条消息）重复，仅导入更优/靠前的一份`;
      const duplicateOf = {
        index: winner.index,
        conversationId: winner.conversationId,
        title: winner.title,
        messageCount: winner.rank.messageCount,
        sourceUpdatedAt: winner.rank.sourceUpdatedAt,
        sourceType: winner.rank.sourceType,
      };
      decisions.push({
        ...base,
        action: 'skip',
        reason: 'duplicate-in-run',
        detail,
        duplicateOf,
        dedupe: { action: 'skip', reason: 'duplicate-in-run', detail },
      });
      skipped.push({ conversationId: entry.conversationId, title: entry.title, reason: 'duplicate-in-run', detail });
      continue;
    }

    const mark = entry.conversationId ? byConversation[entry.conversationId] : null;
    if (!isPlainObject(mark) || !mark.sessionId) {
      decisions.push({ ...base, action: 'import', reason: 'new', dedupe: { action: 'import' } });
      importable.push(entry.candidate);
      continue;
    }

    const existing = {
      messageCount: finiteNumber(mark.messageCount, 0),
      sourceUpdatedAt: finiteNumber(mark.sourceUpdatedAt, 0),
      sourceType: mark.sourceType ?? 'raw',
      title: mark.title ?? '',
    };
    const existingInfo = {
      existingSessionId: mark.sessionId,
      ...(mark.workspacePath ? { existingWorkspacePath: mark.workspacePath } : {}),
      ...(mark.importedAt ? { existingImportedAt: mark.importedAt } : {}),
      ...(mark.from ? { existingFrom: mark.from } : {}),
    };

    if (allowDuplicate) {
      const compare = compareCandidates(entry.rank, existing);
      const replacesTopLevel = compare.winner === 'incoming';
      decisions.push({
        ...base,
        ...existingInfo,
        action: 'import',
        reason: 'duplicate-allowed',
        detail: compare.reason,
        dedupe: { action: 'duplicate-allowed' },
        replacesTopLevel,
        compare,
      });
      importable.push(entry.candidate);
      continue;
    }

    if (typeof mark.contentFingerprint === 'string' && mark.contentFingerprint && mark.contentFingerprint === entry.fingerprint.content) {
      decisions.push({
        ...base,
        ...existingInfo,
        action: 'skip',
        reason: 'already-imported',
        detail: 'identical',
        dedupe: { action: 'skip', reason: 'already-imported', detail: 'identical' },
      });
      skipped.push({
        conversationId: entry.conversationId,
        title: entry.title,
        reason: 'already-imported',
        detail: 'identical',
        existingSessionId: mark.sessionId,
        ...(mark.workspacePath ? { existingWorkspacePath: mark.workspacePath } : {}),
      });
      continue;
    }

    const compare = compareCandidates(entry.rank, existing);
    if (compare.winner === 'incoming') {
      const previousSessionId = mark.sessionId;
      const warning = `「${entry.title || entry.conversationId}」内容与已导入版本不同且更优，将替换导入记录（旧会话 ${previousSessionId} 保留，不自动删除）`;
      warn(warning);
      decisions.push({
        ...base,
        ...existingInfo,
        action: 'import',
        reason: 'replaced',
        detail: compare.reason,
        dedupe: { action: 'replaced', previousSessionId },
        previousSessionId,
        replacesTopLevel: true,
        compare,
      });
      importable.push(entry.candidate);
      continue;
    }

    const detail = compare.reason; // existing-newer | existing-more-complete | existing-source-priority | existing-tie
    decisions.push({
      ...base,
      ...existingInfo,
      action: 'skip',
      reason: 'already-imported',
      detail,
      dedupe: { action: 'skip', reason: 'already-imported', detail },
      compare,
    });
    skipped.push({
      conversationId: entry.conversationId,
      title: entry.title,
      reason: 'already-imported',
      detail,
      existingSessionId: mark.sessionId,
      ...(mark.workspacePath ? { existingWorkspacePath: mark.workspacePath } : {}),
    });
  }

  return { decisions, importable, skipped, warnings };
}

// ---------------------------------------------------------------- 账本更新（recordImports / forget / move）

function mergeInstances(existingInstances, newInstances) {
  const merged = [];
  const indexBySession = new Map();
  for (const instance of [...existingInstances, ...newInstances]) {
    if (!instance || !instance.sessionId) continue;
    if (indexBySession.has(instance.sessionId)) {
      // 同一会话重复记录（重试/重建）：用新数据覆盖，位置不变
      merged[indexBySession.get(instance.sessionId)] = instance;
    } else {
      indexBySession.set(instance.sessionId, merged.length);
      merged.push(instance);
    }
  }
  return merged;
}

/**
 * 记录一批导入到账本（先读-改-写；一次调用只写一次盘，一次 .bak）。
 * 顶层始终描述最优导入：新导入更优则替换顶层（旧导入进 history 保留），否则只追加 history。
 * 同 sessionId 重复记录会覆盖而不重复。失败不抛错，返回 {updated:false, error}（导入不应因此失败）。
 *
 * @param {object|Array} optionsOrRecords
 * @param {object} [maybeOptions]
 * @param {string} [options.dshHome]
 * @param {Array} [options.records] buildLedgerRecord 生成的记录（允许同一会话多条，按顺序合并）
 * @param {number|Date} [options.now]
 * @param {boolean} [options.pruneStale=true]
 * @param {number} [options.lockRetryMs]
 * @param {number} [options.staleLockMs]
 * @param {(message:string)=>void} [options.onWarning]
 * @returns {{updated:boolean, path:string, backupPath?:string|null, changes:Array, warnings:string[],
 *   error?:string, pruned?:Array}}
 *   changes[i] = {conversationId, sessionId, topSessionId, replaced:boolean, appended:boolean}
 */
export function recordImports(optionsOrRecords, maybeOptions) {
  let opts;
  if (Array.isArray(optionsOrRecords)) {
    opts = { ...(isPlainObject(maybeOptions) ? maybeOptions : {}), records: optionsOrRecords };
  } else {
    opts = isPlainObject(optionsOrRecords) ? optionsOrRecords : {};
  }
  const dshHome = resolveDshHome(opts.dshHome);
  const pathHint = opts.file ? path.resolve(String(opts.file)) : ledgerPath(opts.dshHome);
  const warnings = [];
  const warn = warnSink(warnings, opts.onWarning);
  const changes = [];
  const records = Array.isArray(opts.records) ? opts.records : opts.records ? [opts.records] : [];
  if (records.length === 0) {
    return { updated: false, path: pathHint, changes, warnings, error: '没有要记录的导入' };
  }
  try {
    const loaded = loadLedger({ dshHome: opts.dshHome, file: opts.file });
    for (const message of loaded.warnings) warn(message);
    const ledger = { version: LEDGER_VERSION, updatedAt: loaded.updatedAt, imports: { ...loaded.imports } };
    const pruneStale = opts.pruneStale !== false;
    for (const rawRecord of records) {
      const record = normalizeLedgerRecord(rawRecord);
      if (!record) {
        warn('忽略无效的导入记录（缺 conversationId/sessionId）');
        continue;
      }
      const conversationId = record.conversationId;
      const existing = ledger.imports[conversationId] ? normalizeLedgerRecord(ledger.imports[conversationId]) : null;
      const recInstances = instancesOfRecord(record);
      if (!existing) {
        const picked = pickBestInstance(recInstances, {
          preferSessionId: record.sessionId,
          isAlive: pruneStale ? (sessionId) => sessionDirExists(dshHome, sessionId) : null,
        });
        if (!picked.best) {
          warn(`会话目录不存在，未写入导入记录：${conversationId} → ${record.sessionId}`);
          changes.push({ conversationId, sessionId: record.sessionId, topSessionId: record.sessionId, replaced: false, appended: false });
          continue;
        }
        const rebuilt = recordFromInstance(conversationId, picked.best, picked.kept);
        ledger.imports[conversationId] = rebuilt;
        changes.push({
          conversationId,
          sessionId: record.sessionId,
          topSessionId: rebuilt.sessionId,
          replaced: false,
          appended: true,
        });
        continue;
      }
      const existingInstances = instancesOfRecord(existing);
      const merged = mergeInstances(existingInstances, recInstances);
      const picked = pickBestInstance(merged, {
        preferSessionId: existing.sessionId,
        isAlive: pruneStale ? (sessionId) => sessionDirExists(dshHome, sessionId) : null,
      });
      if (!picked.best) {
        // 新旧会话目录都不存在：保留原记录交由 saveLedger 清理逻辑处理
        delete ledger.imports[conversationId];
        changes.push({ conversationId, sessionId: record.sessionId, topSessionId: null, replaced: true, appended: false });
        continue;
      }
      const rebuilt = recordFromInstance(conversationId, picked.best, picked.kept);
      ledger.imports[conversationId] = rebuilt;
      const replaced = picked.best.sessionId !== existing.sessionId;
      changes.push({
        conversationId,
        sessionId: record.sessionId,
        topSessionId: rebuilt.sessionId,
        replaced,
        appended: !replaced,
      });
    }
    const saved = saveLedger(ledger, {
      dshHome: opts.dshHome,
      file: opts.file,
      now: opts.now,
      pruneStale,
      lockRetryMs: opts.lockRetryMs,
      staleLockMs: opts.staleLockMs,
      lockPollMs: opts.lockPollMs,
    });
    for (const message of saved.warnings) warn(message);
    return {
      updated: true,
      path: saved.path,
      backupPath: saved.backupPath,
      changes,
      warnings,
      pruned: saved.pruned,
    };
  } catch (error) {
    warn(`写入导入记录失败：${error?.message ?? error}`);
    return {
      updated: false,
      path: pathHint,
      changes,
      warnings,
      error: String(error?.message ?? error),
    };
  }
}

/**
 * 忘掉指定会话对应的导入记录（供 session-core 删除会话后调用；也可完全依赖 stale 清理）。
 * 删除顶层时会从剩余 history 里提升最优且仍存在的导入；没有剩余则整条记录删除。
 * 不抛错；返回 {ok, updated, changed, ...}。
 *
 * @param {object|string|string[]} optionsOrSessionIds
 * @param {object} [maybeOptions]
 * @param {string} [options.dshHome]
 * @param {string|string[]} [options.sessionIds]
 * @param {number|Date} [options.now]
 * @param {boolean} [options.pruneStale=true]
 * @param {(message:string)=>void} [options.onWarning]
 * @returns {{ok:boolean, updated:boolean, changed:boolean, path:string, removed:string[],
 *   forgotten:string[], promoted:Array<{conversationId:string, fromSessionId:string, toSessionId:string}>,
 *   pruned:Array, warnings:string[], error?:string}}
 */
export function forgetSessions(optionsOrSessionIds, maybeOptions) {
  let opts;
  if (Array.isArray(optionsOrSessionIds) || typeof optionsOrSessionIds === 'string') {
    opts = { ...(isPlainObject(maybeOptions) ? maybeOptions : {}), sessionIds: optionsOrSessionIds };
  } else {
    opts = isPlainObject(optionsOrSessionIds) ? optionsOrSessionIds : {};
  }
  const dshHome = resolveDshHome(opts.dshHome);
  const pathHint = opts.file ? path.resolve(String(opts.file)) : ledgerPath(opts.dshHome);
  const warnings = [];
  const warn = warnSink(warnings, opts.onWarning);
  const sessionIds = (Array.isArray(opts.sessionIds) ? opts.sessionIds : opts.sessionIds != null ? [opts.sessionIds] : [])
    .map((value) => String(value))
    .filter(Boolean);
  const base = { ok: true, updated: false, changed: false, path: pathHint, removed: [], forgotten: [], promoted: [], pruned: [], warnings };
  if (sessionIds.length === 0) return { ...base, error: 'sessionIds 不能为空', ok: false };
  try {
    const loaded = loadLedger({ dshHome: opts.dshHome, file: opts.file });
    for (const message of loaded.warnings) warn(message);
    if (!loaded.exists) return { ...base, path: loaded.path };
    const wanted = new Set(sessionIds);
    const pruneStale = opts.pruneStale !== false;
    const nextImports = {};
    const removed = [];
    const forgotten = [];
    const promoted = [];
    const pruned = [];
    for (const [conversationId, rawRecord] of Object.entries(loaded.imports)) {
      const record = normalizeLedgerRecord(rawRecord);
      if (!record) continue;
      record.conversationId = conversationId;
      const instances = instancesOfRecord(record);
      const matched = instances.filter((instance) => wanted.has(instance.sessionId));
      for (const instance of matched) forgotten.push(instance.sessionId);
      if (matched.length === instances.length) {
        // 该会话的所有导入都被忘掉 → 整条记录删除
        removed.push(conversationId);
        continue;
      }
      const remaining = instances.filter((instance) => !wanted.has(instance.sessionId));
      const picked = pickBestInstance(remaining, {
        preferSessionId: record.sessionId,
        isAlive: pruneStale ? (sessionId) => sessionDirExists(dshHome, sessionId) : null,
      });
      const deadSessions = [...new Set(picked.removedSessions)];
      if (deadSessions.length) pruned.push({ conversationId, sessionIds: deadSessions, dropped: !picked.best });
      if (!picked.best) {
        removed.push(conversationId);
        continue;
      }
      const rebuilt = recordFromInstance(conversationId, picked.best, picked.kept);
      if (rebuilt.sessionId !== record.sessionId) {
        promoted.push({ conversationId, fromSessionId: record.sessionId, toSessionId: rebuilt.sessionId });
      }
      nextImports[conversationId] = rebuilt;
    }
    if (forgotten.length === 0 && pruned.length === 0) {
      return { ...base, path: loaded.path, removed: [], forgotten: [], promoted: [], pruned: [] };
    }
    const changed = canonicalJson(nextImports) !== canonicalJson(loaded.imports);
    if (!changed) {
      return { ...base, path: loaded.path, forgotten: [...new Set(forgotten)], removed, promoted, pruned };
    }
    const saved = saveLedger(
      { version: LEDGER_VERSION, updatedAt: loaded.updatedAt, imports: nextImports },
      {
        dshHome: opts.dshHome,
        file: opts.file,
        now: opts.now,
        pruneStale,
        lockRetryMs: opts.lockRetryMs,
        staleLockMs: opts.staleLockMs,
        lockPollMs: opts.lockPollMs,
      }
    );
    for (const message of saved.warnings) warn(message);
    return {
      ...base,
      updated: true,
      changed: true,
      path: saved.path,
      removed,
      forgotten: [...new Set(forgotten)],
      promoted,
      pruned,
    };
  } catch (error) {
    warn(`更新导入记录失败：${error?.message ?? error}`);
    return { ...base, ok: false, error: String(error?.message ?? error), path: pathHint };
  }
}

/**
 * 工作区换路径后同步账本里的 workspace.path（顶层与 history 都改）。
 * 路径按 resolve 后比较（Windows 不区分大小写/分隔符）；不抛错。
 *
 * @param {object|string} optionsOrOldPath
 * @param {string} [newPath]
 * @param {object} [maybeOptions]
 * @param {string} [options.dshHome]
 * @param {string} [options.oldPath]
 * @param {string} [options.newPath]
 * @param {number|Date} [options.now]
 * @param {boolean} [options.pruneStale=true]
 * @param {(message:string)=>void} [options.onWarning]
 * @returns {{ok:boolean, updated:boolean, changed:boolean, path:string,
 *   changedConversations:string[], pruned:Array, warnings:string[], error?:string}}
 */
export function updateWorkspacePath(optionsOrOldPath, newPath, maybeOptions) {
  let opts;
  if (typeof optionsOrOldPath === 'string') {
    opts = { ...(isPlainObject(maybeOptions) ? maybeOptions : {}), oldPath: optionsOrOldPath, newPath };
  } else {
    opts = isPlainObject(optionsOrOldPath) ? optionsOrOldPath : {};
  }
  const dshHome = resolveDshHome(opts.dshHome);
  const pathHint = opts.file ? path.resolve(String(opts.file)) : ledgerPath(opts.dshHome);
  const warnings = [];
  const warn = warnSink(warnings, opts.onWarning);
  const oldPath = typeof opts.oldPath === 'string' ? opts.oldPath : '';
  const nextPathValue = typeof opts.newPath === 'string' ? opts.newPath : '';
  const base = { ok: true, updated: false, changed: false, path: pathHint, changedConversations: [], pruned: [], warnings };
  if (!oldPath.trim() || !nextPathValue.trim()) {
    return { ...base, ok: false, error: 'oldPath / newPath 不能为空' };
  }
  if (samePath(oldPath, nextPathValue)) return base;
  try {
    const loaded = loadLedger({ dshHome: opts.dshHome, file: opts.file });
    for (const message of loaded.warnings) warn(message);
    if (!loaded.exists) return { ...base, path: loaded.path };
    const pruneStale = opts.pruneStale !== false;
    const nextImports = {};
    const changedConversations = [];
    const pruned = [];
    for (const [conversationId, rawRecord] of Object.entries(loaded.imports)) {
      const record = normalizeLedgerRecord(rawRecord);
      if (!record) continue;
      record.conversationId = conversationId;
      const instances = instancesOfRecord(record);
      let matched = false;
      for (const instance of instances) {
        if (samePath(instance.workspace?.path, oldPath)) {
          instance.workspace = { ...instance.workspace, path: nextPathValue };
          matched = true;
        }
      }
      const picked = pickBestInstance(instances, {
        preferSessionId: record.sessionId,
        isAlive: pruneStale ? (sessionId) => sessionDirExists(dshHome, sessionId) : null,
      });
      const deadSessions = [...new Set(picked.removedSessions)];
      if (deadSessions.length) pruned.push({ conversationId, sessionIds: deadSessions, dropped: !picked.best });
      if (!picked.best) continue;
      const rebuilt = recordFromInstance(conversationId, picked.best, picked.kept);
      if (matched) changedConversations.push(conversationId);
      nextImports[conversationId] = rebuilt;
    }
    const changed = canonicalJson(nextImports) !== canonicalJson(loaded.imports);
    if (!changed) {
      return { ...base, path: loaded.path, changedConversations: [], pruned };
    }
    const saved = saveLedger(
      { version: LEDGER_VERSION, updatedAt: loaded.updatedAt, imports: nextImports },
      {
        dshHome: opts.dshHome,
        file: opts.file,
        now: opts.now,
        pruneStale,
        lockRetryMs: opts.lockRetryMs,
        staleLockMs: opts.staleLockMs,
        lockPollMs: opts.lockPollMs,
      }
    );
    for (const message of saved.warnings) warn(message);
    return {
      ...base,
      updated: true,
      changed: true,
      path: saved.path,
      changedConversations,
      pruned: [...pruned, ...saved.pruned],
    };
  } catch (error) {
    warn(`更新导入记录中的工作区路径失败：${error?.message ?? error}`);
    return { ...base, ok: false, error: String(error?.message ?? error), path: pathHint };
  }
}
