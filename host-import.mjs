/**
 * host-import.mjs — 0.6 Host 写入链（B）与导入编排（路由 / 工具共用）
 *
 * 关键约束（见 docs/misc/0.6-spec-be.md §1）：
 * - 插件装在 profile 里，核心包在 app.asar 内，不能 import @deepseek-ai/dsh-session-store 等；
 *   所有宿主服务只能通过 `ctx.get('…')` 取（sessionData / agents / workspaceRegistry /
 *   sessionPersistence / sessionProjections）。缺服务时不是崩溃，而是「host 不可用」：
 *   工具退回旧的磁盘 runImport（带重启提示），路由返回 host-unavailable。
 * - 写入顺序：sessionData.create(header,{seed,signal}) → agents.createFromData(data,{mode:'create',signal})
 *   → handle.dispose() → workspace.attachSession(id) → 回读校验（sessionPersistence.open('read')）
 *   → 成员检查 → 可选 title 投影缓存轮询。
 * - Host seed：去掉开头 `session/end-seed`（Session 构造器会在尾部补一个）、时间取整且非负安全整数、
 *   seq 从 0 连续、`session/title.messageSeqs` 指向第一条 user/message、标题 UTF-8 ≤ 80 字节。
 * - 写之前先做本地 pre-flight（seq/time/system head/toolCallId 等），尽量把坏 seed 拦在
 *   sessionData.create 之前，避免留下空会话句柄。
 * - 「停止并丢弃」只能近似：workspace.detachSession(id) + workspaceRegistry.archiveSession(id)
 *   （从工作区与列表隐藏）；Host 没有删除已存会话的公开操作，磁盘文件仍在（CLI 的
 *   remove-session.mjs 可在退出 DSH 后清理）。
 *
 * 控制器与编排：
 * - createImportController：单忙槽（工具与 UI 共享）、停止（keep / discard）、/state、卸载等待。
 * - executeHostImport：一次导入的完整流程（token 查找、工作区解析、inspect/选择、hostWriter、
 *   runImport、停止/丢弃、结果归一化成 outcome），供 index.js 工具与 host-routes.mjs 复用。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { IMPORT_ERROR_CODES as EC, ImportError } from './import-errors.mjs';
import { resolveStagingConfig } from './staging.mjs';

// ------------------------------------------------------------------ 常量

const SURFACE_EVENT_TYPES = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result']);
const ENVELOPE_KEYS = new Set(['type', 'seq', 'time', 'data', 'surfaceOp', 'sourceEventSeqs', 'ignorable']);
const DEFAULT_MAX_SESSIONS = 1000;
const DEFAULT_MAX_TITLE_BYTES = 80;
const DEFAULT_VERIFY_TITLE_POLL_MS = 800;
const DEFAULT_SESSION_ID_PREFIX = 'session-';

/** 路由/工具可能传进来的 options 白名单（其余忽略） */
const FORWARDED_OPTION_KEYS = [
  'tail',
  'fromMatch',
  'fromIndex',
  'keepInterrupted',
  'keepAll',
  'thinking',
  'textOnly',
  'allowDuplicate',
  'dedupe',
  'branch',
  'branchLeafId',
  'noSidecar',
  'sidecarDir',
];

// ------------------------------------------------------------------ 基础工具

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function errorText(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function positiveInt(value, fallback) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  return fallback;
}

function nonNegativeInt(value, fallback) {
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
  return fallback;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** 生成一个 AbortError（保留原因，便于上层区分「取消」与「真失败」） */
export function makeAbortError(reason, message = 'the import was aborted') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = EC.CANCELLED;
  if (reason !== undefined) error.cause = reason;
  return error;
}

function isAbortLike(error, signal) {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object') return false;
  if (error.name === 'AbortError') return true;
  if (error.code === 'ABORT_ERR' || error.code === EC.CANCELLED) return true;
  return false;
}

/** 把插件 config 规整成 host 侧配置（staging 字段 + host 字段） */
export function resolveHostConfig(config = {}) {
  const staging = resolveStagingConfig(config);
  return {
    ...staging,
    maxSessions: positiveInt(config.maxSessions, DEFAULT_MAX_SESSIONS),
    maxTitleBytes: positiveInt(config.maxTitleBytes, DEFAULT_MAX_TITLE_BYTES),
    verifyTitlePollMs: nonNegativeInt(config.verifyTitlePollMs, DEFAULT_VERIFY_TITLE_POLL_MS),
  };
}

// ------------------------------------------------------------------ Host 服务可用性

/**
 * 通过 `ctx.get(...)` 取宿主服务（绝不 import 核心包；不读取未在 inject 声明的属性）。
 * @param {object} ctx - Cordis 插件上下文（或测试替身）
 * @returns {{available:boolean, missing:string[], sessionData?:object, agents?:object, workspaceRegistry?:object, sessionPersistence?:object, sessionProjections?:object}}
 */
export function getHostServices(ctx) {
  const get = (name) => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get(name) : undefined;
    } catch {
      return undefined;
    }
  };
  const sessionData = get('sessionData');
  const agents = get('agents');
  const workspaceRegistry = get('workspaceRegistry');
  const missing = [];
  if (!sessionData || typeof sessionData.create !== 'function') missing.push('sessionData');
  if (!agents || typeof agents.createFromData !== 'function') missing.push('agents');
  if (!workspaceRegistry || typeof workspaceRegistry.get !== 'function' || typeof workspaceRegistry.list !== 'function') {
    missing.push('workspaceRegistry');
  }
  return {
    available: missing.length === 0,
    missing,
    sessionData: sessionData && typeof sessionData.create === 'function' ? sessionData : undefined,
    agents: agents && typeof agents.createFromData === 'function' ? agents : undefined,
    workspaceRegistry: workspaceRegistry && typeof workspaceRegistry.get === 'function' ? workspaceRegistry : undefined,
    sessionPersistence: get('sessionPersistence'),
    sessionProjections: get('sessionProjections'),
  };
}

/** 当前组合是否具备 Host 写入链（供工具/路由决定走哪条路） */
export function hostAvailability(ctx) {
  const services = getHostServices(ctx);
  return { available: services.available, missing: services.missing, services };
}

// ------------------------------------------------------------------ Host seed

/** UTF-8 字节数 */
export function utf8ByteLength(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8');
}

/**
 * 按 UTF-8 字节上限截断（不切碎多字节字符；截断且放得下时补 `…`）。
 * CJK 标题 60 字符可能超过 80 字节，宿主的 session-title 上限是 80 字节。
 */
export function truncateUtf8(text, maxBytes = DEFAULT_MAX_TITLE_BYTES) {
  const limit = positiveInt(maxBytes, DEFAULT_MAX_TITLE_BYTES);
  const str = String(text ?? '');
  if (Buffer.byteLength(str, 'utf8') <= limit) return str;
  const ellipsis = '…';
  const ellipsisBytes = Buffer.byteLength(ellipsis, 'utf8');
  const budget = limit >= ellipsisBytes + 1 ? limit - ellipsisBytes : limit;
  let out = '';
  let used = 0;
  for (const ch of str) {
    const bytes = Buffer.byteLength(ch, 'utf8');
    if (used + bytes > budget) break;
    out += ch;
    used += bytes;
  }
  if (budget < limit && used + ellipsisBytes <= limit) out += ellipsis;
  return out;
}

/** 深拷贝一条事件（不修改调用方的输入） */
function cloneEvent(event) {
  if (!isPlainObject(event)) return event;
  try {
    return structuredClone(event);
  } catch {
    try {
      return JSON.parse(JSON.stringify(event));
    } catch {
      return { ...event };
    }
  }
}

/**
 * 把 buildEvents 产出的离线事件流整理成 Host seed：
 * - 去掉开头的 `session/end-seed {}`（Session 构造器会在尾部补一个；保留开头的会变成两个）；
 * - `seq` 重排为从 0 连续；
 * - `time` 取整为 ≥0 的安全整数且单调不减（导出时间可能是小数或缺失）；
 * - `session/title`：标题按 UTF-8 ≤ maxTitleBytes 截断，`messageSeqs` 指向第一条 user/message；
 * - 策略事件（permission/preset、sandbox/mode、approval/policy）、空 system 头、request/context、
 *   turn/step、user/assistant/tool 事件原样保留。
 *
 * 幂等：对已经整理过的 seed 再调用一次结果不变。
 * @param {Array<object>} events
 * @param {{maxTitleBytes?:number}} [options]
 * @returns {Array<object>} 新的 seed 事件数组
 */
export function prepareHostSeed(events, options = {}) {
  if (!Array.isArray(events)) throw new TypeError('prepareHostSeed expects an array of events');
  const maxTitleBytes = positiveInt(options.maxTitleBytes, DEFAULT_MAX_TITLE_BYTES);
  const cloned = events.map(cloneEvent);

  // 找开头 seed 段的边界：第一个 turn/start / step/start / user/message / assistant/message 之前
  let boundary = cloned.length;
  for (let i = 0; i < cloned.length; i++) {
    const type = cloned[i]?.type;
    if (type === 'turn/start' || type === 'step/start' || type === 'user/message' || type === 'assistant/message') {
      boundary = i;
      break;
    }
  }
  let seed = cloned.filter((event, index) => !(index < boundary && event?.type === 'session/end-seed'));

  // 时间/序号清洗
  const firstTimeRaw = Number(seed[0]?.time);
  let clock = Number.isFinite(firstTimeRaw) && firstTimeRaw >= 0
    ? Math.min(Math.trunc(firstTimeRaw), Number.MAX_SAFE_INTEGER)
    : Date.now();
  const initialClock = clock;
  seed = seed.map((event, index) => {
    if (!isPlainObject(event)) return event;
    event.seq = index;
    let time = Number(event.time);
    if (!Number.isFinite(time)) time = clock;
    time = Math.trunc(time);
    if (time < 0) time = 0;
    if (time > Number.MAX_SAFE_INTEGER) time = Number.MAX_SAFE_INTEGER;
    // 单调不减；若首条事件时间不可用，沿用起始时钟
    if (index === 0 && !(Number.isFinite(firstTimeRaw) && firstTimeRaw >= 0)) time = initialClock;
    if (time < clock) time = clock;
    clock = time;
    event.time = time;
    return event;
  });

  // 标题：UTF-8 字节上限 + messageSeqs 指向第一条用户消息
  const firstUserSeq = seed.findIndex((event) => event?.type === 'user/message');
  for (const event of seed) {
    if (!isPlainObject(event) || event.type !== 'session/title') continue;
    if (!isPlainObject(event.data)) event.data = {};
    const rawTitle = String(event.data.title ?? '').trim() || '导入的对话';
    event.data.title = truncateUtf8(rawTitle, maxTitleBytes);
    if (firstUserSeq >= 0) event.data.messageSeqs = [firstUserSeq];
    else if (!Array.isArray(event.data.messageSeqs)) event.data.messageSeqs = [];
    if (!isPlainObject(event.data.source) || typeof event.data.source.kind !== 'string' || !event.data.source.kind) {
      event.data.source = { kind: 'fallback' };
    }
  }

  return seed;
}

/** 构造发给 sessionData.create 的逻辑 header（不带离线文件的 `type:'session'` 和 agentPreset 等） */
export function buildHostHeader({ sessionId, header, events, workspacePath } = {}) {
  const id = typeof sessionId === 'string' && sessionId ? sessionId : typeof header?.id === 'string' ? header.id : '';
  if (!id) throw new Error('cannot build a Session header without an id');
  const rawCreatedAt = Number(events?.[0]?.time ?? header?.createdAt);
  const createdAt = Number.isFinite(rawCreatedAt)
    ? Math.max(0, Math.min(Math.trunc(rawCreatedAt), Number.MAX_SAFE_INTEGER))
    : Date.now();
  const cwd = typeof workspacePath === 'string' && workspacePath ? workspacePath : typeof header?.cwd === 'string' ? header.cwd : '';
  if (!cwd) throw new Error('cannot build a Session header without a cwd');
  return { version: 4, id, createdAt, cwd, isSeeded: false };
}

function seedError(message, details) {
  const error = new Error(message);
  error.name = 'HostSeedError';
  error.code = EC.WRITE_FAILED;
  error.reason = 'invalid-seed';
  if (details !== undefined) error.details = details;
  return error;
}

/**
 * 写前 pre-flight：在调用 sessionData.create 之前尽量把坏 seed 拦下来。
 * 覆盖：header 字段、事件信封白名单、seq 连续、time 安全整数、消息形状、system head 为
 * 第一个 surface 事件、tool/result 的 callId 与 toolCallId 一致且有对应 tool/call、
 * 至少一条 user/message、title.messageSeqs 合法。
 * @throws {Error} `.code='write-failed'`, `.reason='invalid-seed'`
 */
export function assertHostSeed(seed, options = {}) {
  const { header, maxTitleBytes = DEFAULT_MAX_TITLE_BYTES } = options;
  if (!Array.isArray(seed) || seed.length === 0) throw seedError('host seed is empty');
  if (header !== undefined) {
    if (!isPlainObject(header)) throw seedError('host header must be an object');
    if (header.version !== 4) throw seedError(`unsupported Session header version: ${String(header.version)}`);
    if (typeof header.id !== 'string' || !header.id) throw seedError('host header.id must be a non-empty string');
    if (!Number.isSafeInteger(header.createdAt) || header.createdAt < 0) throw seedError('host header.createdAt must be a non-negative safe integer');
    if (typeof header.cwd !== 'string' || !header.cwd) throw seedError('host header.cwd must be a non-empty absolute path');
    if (header.isSeeded !== false) throw seedError('host header.isSeeded must be false');
  }

  const callIds = new Set();
  let firstSurface = null;
  let firstUserSeq = -1;
  let titleSeq = -1;
  for (let index = 0; index < seed.length; index++) {
    const event = seed[index];
    if (!isPlainObject(event)) throw seedError(`seed event at index ${index} is not an object`);
    for (const key of Object.keys(event)) {
      if (!ENVELOPE_KEYS.has(key)) throw seedError(`seed event at index ${index} has an invalid envelope key "${key}"`);
    }
    const { type } = event;
    if (typeof type !== 'string' || !type) throw seedError(`seed event at index ${index} has no type`);
    const seq = event.seq;
    if (!Number.isSafeInteger(seq) || seq < 0 || Object.is(seq, -0)) throw seedError(`seed event at index ${index} has an invalid seq`);
    if (seq !== index) throw seedError(`seed event at index ${index} has seq ${seq} (expected ${index}); seed must be contiguous from 0`);
    if (!Number.isSafeInteger(event.time) || event.time < 0) throw seedError(`seed event ${type} at index ${index} has a non-integer or negative time`);
    if (event.data === undefined) throw seedError(`seed event ${type} at index ${index} has no data`);
    if (event.ignorable !== undefined && event.ignorable !== true) throw seedError(`seed event ${type} at index ${index} has an invalid ignorable marker`);
    if (event.sourceEventSeqs !== undefined && !Array.isArray(event.sourceEventSeqs)) throw seedError(`seed event ${type} at index ${index} has invalid sourceEventSeqs`);

    const subject = `seed ${type} at index ${index}`;
    const data = event.data;
    if (SURFACE_EVENT_TYPES.has(type) && event.surfaceOp !== undefined && firstSurface === null) firstSurface = event;

    switch (type) {
      case 'system/message': {
        const message = isPlainObject(data) ? data.message : undefined;
        if (!isPlainObject(message) || message.role !== 'system') throw seedError(`${subject} must carry a system message`);
        if (typeof message.id !== 'string' || !message.id) throw seedError(`${subject} lacks an identified message`);
        if (!isPlainObject(message.source) || message.source.kind !== 'system-prompt') throw seedError(`${subject} message must have system-prompt source`);
        if (!Array.isArray(message.content)) throw seedError(`${subject} message has invalid content`);
        break;
      }
      case 'user/message': {
        if (!isPlainObject(data) || data.role !== 'user') throw seedError(`${subject} must have role "user"`);
        if (typeof data.id !== 'string' || !data.id) throw seedError(`${subject} lacks an identified message`);
        if (!isPlainObject(data.source) || typeof data.source.kind !== 'string' || !data.source.kind) throw seedError(`${subject} message has invalid source`);
        if (!Array.isArray(data.content)) throw seedError(`${subject} message has invalid content`);
        if (firstUserSeq < 0) firstUserSeq = index;
        break;
      }
      case 'assistant/message': {
        const message = isPlainObject(data) ? data.message : undefined;
        if (!isPlainObject(message) || message.role !== 'assistant') throw seedError(`${subject} must carry an assistant message`);
        if (typeof message.id !== 'string' || !message.id) throw seedError(`${subject} lacks an identified message`);
        if (!isPlainObject(message.source) || message.source.kind !== 'model'
          || typeof message.source.provider !== 'string' || !message.source.provider
          || typeof message.source.model !== 'string' || !message.source.model) {
          throw seedError(`${subject} message must have a model source with provider and model`);
        }
        if (!Array.isArray(message.content)) throw seedError(`${subject} message has invalid content`);
        if (!Number.isInteger(data.turn) || !Number.isInteger(data.step)) throw seedError(`${subject} has invalid turn/step`);
        if (!Array.isArray(data.stream)) throw seedError(`${subject} must carry stream: []`);
        break;
      }
      case 'tool/call': {
        if (!isPlainObject(data) || typeof data.callId !== 'string' || !data.callId) throw seedError(`${subject} lacks a callId`);
        callIds.add(data.callId);
        break;
      }
      case 'tool/result': {
        const message = isPlainObject(data) ? data.message : undefined;
        if (!isPlainObject(message) || message.role !== 'tool') throw seedError(`${subject} must carry a tool message`);
        if (typeof message.id !== 'string' || !message.id) throw seedError(`${subject} lacks an identified message`);
        if (!isPlainObject(message.source) || message.source.kind !== 'tool' || typeof message.source.callId !== 'string' || !message.source.callId) {
          throw seedError(`${subject} message must have a tool source with callId`);
        }
        if (message.toolCallId !== message.source.callId) throw seedError(`${subject} message has mismatched tool call ids`);
        if (!Array.isArray(message.content)) throw seedError(`${subject} message has invalid content`);
        if (!callIds.has(message.source.callId)) throw seedError(`${subject} references callId ${message.source.callId} without a preceding tool/call`);
        break;
      }
      case 'session/title': {
        if (!isPlainObject(data)) throw seedError(`${subject} data must be an object`);
        if (typeof data.title !== 'string' || !data.title) throw seedError(`${subject} must carry a non-empty title`);
        if (utf8ByteLength(data.title) > positiveInt(maxTitleBytes, DEFAULT_MAX_TITLE_BYTES)) {
          throw seedError(`${subject} title exceeds ${positiveInt(maxTitleBytes, DEFAULT_MAX_TITLE_BYTES)} UTF-8 bytes`);
        }
        if (!Array.isArray(data.messageSeqs)) throw seedError(`${subject} messageSeqs must be an array`);
        for (const seqRef of data.messageSeqs) {
          if (!Number.isInteger(seqRef) || seqRef < 0 || seqRef >= seed.length) throw seedError(`${subject} has an out-of-range messageSeqs entry`);
        }
        if (firstUserSeq >= 0 && !data.messageSeqs.includes(firstUserSeq)) {
          throw seedError(`${subject} messageSeqs must point at the first user/message (seq ${firstUserSeq})`);
        }
        if (!isPlainObject(data.source) || typeof data.source.kind !== 'string' || !data.source.kind) {
          throw seedError(`${subject} must carry a source`);
        }
        if (titleSeq < 0) titleSeq = index;
        break;
      }
      default:
        break;
    }
  }

  if (firstUserSeq < 0) throw seedError('host seed has no user/message event');
  if (firstSurface === null) throw seedError('host seed has no surface events');
  if (firstSurface.type !== 'system/message') {
    throw seedError(`the first surface event must be the system/message head (node 0), got ${firstSurface.type} at index ${firstSurface.seq}`);
  }
  return { events: seed.length, firstUserSeq, titleSeq, callIds: [...callIds] };
}

// ------------------------------------------------------------------ 工作区解析

function listRegistryWorkspaces(registry) {
  try {
    const list = typeof registry?.list === 'function' ? registry.list() : [];
    return Array.isArray(list) ? list.filter((ws) => ws && typeof ws.path === 'string') : [];
  } catch {
    return [];
  }
}

function describeAvailable(workspaces) {
  if (!workspaces.length) return '（当前没有任何已登记的工作区）';
  return workspaces
    .map((ws) => `  - ${ws.title || path.basename(ws.path || '')} (${ws.id ?? '?'}) → ${ws.path}`)
    .join('\n');
}

function pathKey(p) {
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function canonicalPath(p) {
  try {
    return await fsp.realpath(String(p));
  } catch {
    return path.resolve(String(p));
  }
}

async function ensureWorkspaceUsable(workspace, workspaces = []) {
  if (!workspace) {
    throw new ImportError(EC.WORKSPACE_NOT_FOUND, `workspace not found.\n可用工作区：\n${describeAvailable(workspaces)}`);
  }
  const wsPath = typeof workspace.path === 'string' ? workspace.path : '';
  if (!wsPath) throw new ImportError(EC.WORKSPACE_NOT_FOUND, 'workspace has no path');
  let isDir = false;
  try {
    isDir = (await fsp.stat(wsPath)).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new ImportError(EC.WORKSPACE_NOT_FOUND, `工作区目录不存在：${wsPath}（工作区 ${workspace.id ?? '?'}）`);
  }
  if (typeof workspace.attachSession !== 'function') {
    throw new ImportError(EC.HOST_UNAVAILABLE, `工作区 ${workspace.id ?? '?'} 不支持 attachSession，Host 写入链不可用`);
  }
  return workspace;
}

/**
 * 按 workspaceId 解析（路由用）。
 * @throws {ImportError} `workspace-not-found` / `host-unavailable`
 */
export async function resolveWorkspaceById(ctx, workspaceId) {
  const services = getHostServices(ctx);
  if (!services.workspaceRegistry) {
    throw new ImportError(EC.HOST_UNAVAILABLE, `Host 服务缺失：${services.missing.join(', ') || 'workspaceRegistry'}`);
  }
  const workspaces = listRegistryWorkspaces(services.workspaceRegistry);
  const id = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!id) throw new ImportError(EC.WORKSPACE_NOT_FOUND, `workspaceId 不能为空。\n可用工作区：\n${describeAvailable(workspaces)}`);
  let workspace;
  try {
    workspace = services.workspaceRegistry.get(id);
  } catch {
    workspace = undefined;
  }
  if (!workspace) {
    throw new ImportError(EC.WORKSPACE_NOT_FOUND, `工作区 ${id} 不存在。\n可用工作区：\n${describeAvailable(workspaces)}`);
  }
  return ensureWorkspaceUsable(workspace, workspaces);
}

/**
 * 按路径 / id / 真实路径解析（工具用）：
 * 1. 匹配 workspace id → get(id)；
 * 2. 匹配 workspace path（先按 path.resolve 比较，再按 realpath 比较）；
 * 3. 传入目录存在且能匹配到已登记工作区的真实路径 → 该工作区；
 * 4. 否则 workspace-not-found（不自动创建/注册；列出可用工作区）。
 * `ref` 为空时用 `cwd`（调用会话的工作目录）解析。
 * @throws {ImportError} `workspace-not-found` / `host-unavailable`
 */
export async function resolveWorkspaceRef(ctx, ref, options = {}) {
  const services = getHostServices(ctx);
  if (!services.workspaceRegistry) {
    throw new ImportError(EC.HOST_UNAVAILABLE, `Host 服务缺失：${services.missing.join(', ') || 'workspaceRegistry'}`);
  }
  const registry = services.workspaceRegistry;
  const workspaces = listRegistryWorkspaces(registry);
  const rawRef = typeof ref === 'string' ? ref.trim() : '';
  const rawCwd = typeof options.cwd === 'string' ? options.cwd.trim() : '';
  const wanted = rawRef || rawCwd;
  if (!wanted) {
    throw new ImportError(EC.WORKSPACE_NOT_FOUND, `没有指定工作区，也拿不到当前会话的工作目录。\n可用工作区：\n${describeAvailable(workspaces)}`);
  }

  // 1) id
  let byId;
  try {
    byId = registry.get(wanted);
  } catch {
    byId = undefined;
  }
  if (byId) return ensureWorkspaceUsable(byId, workspaces);

  // 2) 路径 / realpath 比较
  const wantedResolved = path.resolve(wanted);
  const wantedCanonical = await canonicalPath(wantedResolved);
  const wantedKeys = new Set([pathKey(wantedResolved), pathKey(wantedCanonical)]);
  for (const candidate of workspaces) {
    const candidateCanonical = await canonicalPath(candidate.path);
    if (wantedKeys.has(pathKey(candidate.path)) || wantedKeys.has(pathKey(candidateCanonical))) {
      const exact = (() => {
        try {
          return registry.get(candidate.id);
        } catch {
          return undefined;
        }
      })();
      return ensureWorkspaceUsable(exact ?? candidate, workspaces);
    }
  }

  // 3) 目录存在但没登记 → 明确报错（不自动创建）
  let existsAsDir = false;
  try {
    existsAsDir = (await fsp.stat(wantedCanonical)).isDirectory();
  } catch {
    existsAsDir = false;
  }
  const hint = existsAsDir
    ? `目录 ${wantedResolved} 存在，但还没有登记为 DSH 工作区；请先在 DSH 里把它添加为工作区（本插件不会自动创建/注册工作区）。`
    : `找不到工作区：${rawRef || rawCwd}`;
  throw new ImportError(EC.WORKSPACE_NOT_FOUND, `${hint}\n可用工作区：\n${describeAvailable(workspaces)}`);
}

// ------------------------------------------------------------------ 回读 / 标题缓存

/** 回读已存会话（sessionPersistence.open(id,'read') → read → close） */
export async function readBackSession(persistence, sessionId, expected = {}) {
  if (!persistence || typeof persistence.open !== 'function') return { checked: false, ok: false, problems: ['sessionPersistence is not available'] };
  let handle;
  try {
    handle = await persistence.open(sessionId, 'read');
    let result;
    try {
      result = await handle.read();
    } finally {
      try {
        await handle?.close?.();
      } catch {
        /* 忽略 close 失败 */
      }
    }
    const events = Array.isArray(result?.events) ? result.events : [];
    const problems = [];
    const expectedCount = Number.isInteger(expected.seedLength) ? expected.seedLength : 0;
    if (!Array.isArray(result?.events)) problems.push('persistence read returned no events array');
    if (expectedCount > 0 && events.length < expectedCount) problems.push(`stored ${events.length} events, expected at least ${expectedCount}`);
    for (let i = 0; i < events.length; i++) {
      if (events[i]?.seq !== i) {
        problems.push(`stored log is not contiguous at index ${i} (seq ${events[i]?.seq})`);
        break;
      }
    }
    if (events.length > 0 && events[0]?.seq !== 0) problems.push('first stored seq is not 0');
    const last = events[events.length - 1];
    if (last && last.type !== 'session/end-seed') problems.push(`last stored event is ${last.type}, expected session/end-seed`);
    if (expected.titleExpected !== false && events.length > 0 && !events.some((event) => event?.type === 'session/title')) {
      problems.push('stored log has no session/title');
    }
    return {
      checked: true,
      ok: problems.length === 0,
      eventCount: events.length,
      lastType: last?.type ?? null,
      problems,
    };
  } catch (error) {
    try {
      await handle?.close?.();
    } catch {
      /* 忽略 */
    }
    return { checked: true, ok: false, eventCount: 0, problems: [`read-back failed: ${errorText(error)}`], error: errorText(error) };
  }
}

/** 轮询 title 投影缓存（fire-and-forget 写入，可能晚于 dispose 一点才落盘） */
async function pollTitleCache(sessionProjections, header, options = {}) {
  const { timeoutMs = DEFAULT_VERIFY_TITLE_POLL_MS, sleep = defaultSleep, signal } = options;
  if (!sessionProjections || typeof sessionProjections.getProjectionsFromCache !== 'function') return { titleCached: false, polled: false };
  const read = () => {
    try {
      const snapshot = sessionProjections.getProjectionsFromCache(header, ['title']);
      const title = snapshot?.values?.title;
      return typeof title === 'string' && title.length > 0;
    } catch {
      return false;
    }
  };
  if (read()) return { titleCached: true, polled: true };
  if (timeoutMs <= 0) return { titleCached: false, polled: true };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) break;
    await sleep(Math.min(75, Math.max(1, deadline - Date.now())));
    if (read()) return { titleCached: true, polled: true };
  }
  return { titleCached: read(), polled: true };
}

// ------------------------------------------------------------------ 单会话写入

function normalizeSessionId(sessionId, headerId) {
  if (typeof sessionId === 'string' && sessionId) return sessionId;
  if (typeof headerId === 'string' && headerId) return headerId;
  return `${DEFAULT_SESSION_ID_PREFIX}${randomUUID()}`;
}

function membershipOf(workspace, sessionId) {
  try {
    const ids = workspace?.sessionIds;
    if (Array.isArray(ids)) return ids.includes(sessionId);
    if (ids && typeof ids[Symbol.iterator] === 'function') return [...ids].includes(sessionId);
    return null;
  } catch {
    return null;
  }
}

/**
 * 写一个新的 Host 会话（单条对话）：
 *   prepareHostSeed → 本地 pre-flight → sessionData.create → agents.createFromData →
 *   handle.dispose → workspace.attachSession → 回读 + 成员检查 + title 缓存轮询。
 *
 * 错误约定：
 * - 取消（signal aborted / AbortError）→ 抛出 name='AbortError'、code='cancelled' 的错误；
 * - create/attach 之前失败 → 普通 Error（code='write-failed' 或宿主 code），runImport 记 skipped；
 * - attach 失败但会话已存好 → Error 带 `.orphanSessionId = sessionId`（skipped 里带 orphanSessionId）。
 *
 * @param {object} options
 * @param {object} options.ctx - 插件上下文
 * @param {object} options.workspace - 工作区实体（id/path/attachSession）
 * @param {string} options.sessionId
 * @param {object} [options.header] - runImport 给的 header（会重建成规范 host header）
 * @param {Array<object>} options.events
 * @param {object} [options.conversation]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.maxTitleBytes]
 * @param {number} [options.verifyTitlePollMs]
 * @param {Function} [options.sleep]
 */
export async function writeOneSession(options = {}) {
  const {
    ctx,
    workspace,
    sessionId: rawSessionId,
    header: inputHeader,
    events,
    conversation,
    signal,
    maxTitleBytes = DEFAULT_MAX_TITLE_BYTES,
    verifyTitlePollMs = DEFAULT_VERIFY_TITLE_POLL_MS,
    sleep = defaultSleep,
  } = options;
  const services = getHostServices(ctx);
  if (!services.available) {
    throw new ImportError(EC.HOST_UNAVAILABLE, `Host 写入链不可用：缺少服务 ${services.missing.join(', ') || 'unknown'}`);
  }
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path) {
    throw new ImportError(EC.WORKSPACE_NOT_FOUND, 'writeOneSession requires a resolved workspace');
  }
  if (typeof workspace.attachSession !== 'function') {
    throw new ImportError(EC.HOST_UNAVAILABLE, `工作区 ${workspace.id ?? '?'} 不支持 attachSession`);
  }
  const id = normalizeSessionId(rawSessionId, inputHeader?.id);
  const seed = prepareHostSeed(events, { maxTitleBytes });
  let hostHeader;
  try {
    hostHeader = buildHostHeader({ sessionId: id, header: inputHeader, events: seed, workspacePath: workspace.path });
  } catch (error) {
    throw seedError(errorText(error));
  }
  assertHostSeed(seed, { header: hostHeader, maxTitleBytes });
  if (signal?.aborted) throw makeAbortError(signal.reason, 'the import was aborted before writing');

  // 1) sessionData.create（校验 seed；持久化挂载时先建写句柄，不落事件）
  let data;
  try {
    data = await services.sessionData.create(hostHeader, { seed, signal });
  } catch (error) {
    if (isAbortLike(error, signal)) throw makeAbortError(error?.cause ?? signal?.reason ?? error);
    const wrapped = new Error(`sessionData.create failed for ${id}: ${errorText(error)}`);
    wrapped.code = error?.code && error.code !== 'write-failed' ? error.code : EC.WRITE_FAILED;
    wrapped.cause = error;
    throw wrapped;
  }

  // 2) agents.createFromData（surface replay → flush 落盘 → announce；失败时由 factory 关闭 data）
  let handle;
  try {
    handle = await services.agents.createFromData(data, { mode: 'create', signal });
  } catch (error) {
    try {
      await data?.close?.();
    } catch {
      /* factory 通常已经关闭 data；这里的关闭是防御性的 */
    }
    if (isAbortLike(error, signal)) throw makeAbortError(error?.cause ?? signal?.reason ?? error);
    const wrapped = new Error(`agents.createFromData failed for ${id}: ${errorText(error)}`);
    wrapped.code = error?.code && error.code !== 'write-failed' ? error.code : EC.WRITE_FAILED;
    wrapped.cause = error;
    throw wrapped;
  }

  // 3) dispose（停 loop、data.close 排空、退出会话注册表）
  try {
    await handle?.dispose?.();
  } catch (error) {
    if (isAbortLike(error, signal)) throw makeAbortError(error?.cause ?? signal?.reason ?? error);
    const wrapped = new Error(`agent handle dispose failed for ${id}: ${errorText(error)}`);
    wrapped.code = EC.WRITE_FAILED;
    wrapped.cause = error;
    throw wrapped;
  }

  // 4) attach 到工作区（cwd realpath 必须等于 workspace.path）
  try {
    await workspace.attachSession(id);
  } catch (error) {
    const wrapped = new Error(`stored as Session ${id} but not added to the workspace: ${errorText(error)}`);
    wrapped.name = 'HostAttachError';
    wrapped.code = EC.WRITE_FAILED;
    wrapped.orphanSessionId = id;
    wrapped.cause = error;
    throw wrapped;
  }

  // 5) 回读 + 成员检查（best-effort，不因校验失败回滚）
  const readBack = await readBackSession(services.sessionPersistence, id, { seedLength: seed.length });
  const membership = membershipOf(workspace, id);
  if (signal?.aborted) {
    // attach 已完成：会话已创建并归入工作区，交由调用方按 keep 处理
    return { sessionId: id, verified: readBack.checked ? readBack.ok : membership === true, titleCached: false, membership, readBack, header: hostHeader, seedLength: seed.length, abortedAfterAttach: true };
  }
  const titleInfo = await pollTitleCache(services.sessionProjections, hostHeader, { timeoutMs: verifyTitlePollMs, sleep, signal });
  const verified = readBack.checked ? readBack.ok : membership === true;
  return {
    sessionId: id,
    verified,
    titleCached: titleInfo.titleCached === true,
    membership,
    readBack,
    header: hostHeader,
    seedLength: seed.length,
  };
}

/**
 * 近似删除：把会话从工作区移除并归档（从侧栏隐藏）。
 * Host 没有删除已存会话的公开操作，磁盘上的会话日志仍在。
 * @returns {{sessionId:string, removed:boolean, detached:boolean, archived:boolean, error?:string}}
 */
export async function discardHostSession(ctx, workspace, sessionId) {
  const services = getHostServices(ctx);
  const registry = services.workspaceRegistry;
  const wsId = workspace?.id;
  let current = workspace;
  try {
    if (registry && typeof registry.get === 'function' && wsId !== undefined) {
      current = registry.get(wsId) ?? workspace;
    }
  } catch {
    current = workspace;
  }
  let detached = false;
  let detachError = null;
  const target = current && typeof current.detachSession === 'function' ? current : workspace;
  try {
    if (target && typeof target.detachSession === 'function') {
      await target.detachSession(sessionId);
      detached = true;
    } else {
      detachError = new Error('workspace has no detachSession method');
    }
  } catch (error) {
    detachError = error;
  }

  let archived = false;
  let archiveError = null;
  let unknownSession = false;
  if (registry && typeof registry.archiveSession === 'function') {
    try {
      await registry.archiveSession(sessionId, { stopActivity: true });
      archived = true;
    } catch (error) {
      const name = String(error?.name ?? '');
      const message = errorText(error);
      if (name === 'WorkspaceUnknownSessionError' || /no such session|unknown session/i.test(message)) {
        // 会话根本没落盘（例如写入前就被取消）：没有东西可归档
        unknownSession = true;
      } else {
        archiveError = error;
      }
    }
  } else {
    archiveError = new Error('workspaceRegistry.archiveSession is not available');
  }

  const removed = detached && (archived || unknownSession);
  const record = { sessionId, removed, detached, archived, ...(unknownSession ? { unknownSession: true } : {}) };
  if (!removed) {
    const parts = [];
    if (detachError) parts.push(`detach failed: ${errorText(detachError)}`);
    if (archiveError) parts.push(`archive failed: ${errorText(archiveError)}`);
    record.error = parts.join('; ') || 'rollback could not remove the session';
  }
  return record;
}

/**
 * 为 runImport 创建 hostWriter：
 *   - `createSession({sessionId, header, events, conversation, workspacePath, signal})` → 调 writeOneSession；
 *     成功返回 `{sessionId, verified, titleCached}`；attach 失败抛带 `.orphanSessionId` 的错误。
 *   - `discardSession(id)` → discardHostSession（幂等）。
 *   - `discardAll()` → 丢弃所有 attempted 且尚未丢弃的会话（停止并丢弃 / 异常兜底）。
 *   - `getState()` → 供编排层归一化 created/skipped/orphans/removed/rollbackFailed。
 *
 * @param {object} ctx
 * @param {object} workspace - 目标工作区实体
 * @param {{signal?:AbortSignal, maxTitleBytes?:number, verifyTitlePollMs?:number, sleep?:Function, logger?:object}} [options]
 */
export function createHostWriter(ctx, workspace, options = {}) {
  const { signal: defaultSignal, maxTitleBytes = DEFAULT_MAX_TITLE_BYTES, verifyTitlePollMs = DEFAULT_VERIFY_TITLE_POLL_MS, sleep, logger } = options;
  const state = {
    attempted: [],
    failed: [],
    created: [],
    orphans: [],
    discarded: [],
    removed: [],
    rollbackFailed: [],
    rollbackErrors: [],
  };
  const attemptedIds = new Set();
  const discardedIds = new Set();

  async function createSession(args = {}) {
    const conversation = args.conversation ?? null;
    const conversationId = conversation?.id ?? conversation?.conversationId ?? null;
    const title = typeof conversation?.title === 'string' ? conversation.title : null;
    const sessionId = normalizeSessionId(args.sessionId, args.header?.id);
    if (!attemptedIds.has(sessionId)) {
      attemptedIds.add(sessionId);
      state.attempted.push({ sessionId, conversationId, title, index: Number.isInteger(args.index) ? args.index : undefined });
    }
    try {
      const result = await writeOneSession({
        ctx,
        workspace,
        sessionId,
        header: args.header,
        events: args.events,
        conversation,
        signal: args.signal ?? defaultSignal,
        maxTitleBytes,
        verifyTitlePollMs,
        sleep,
      });
      state.created.push({
        sessionId: result.sessionId,
        conversationId,
        title: title ?? undefined,
        verified: result.verified === true,
        titleCached: result.titleCached === true,
        readBack: result.readBack,
      });
      return { sessionId: result.sessionId, verified: result.verified === true, titleCached: result.titleCached === true };
    } catch (error) {
      const orphanSessionId = error?.orphanSessionId ?? null;
      if (orphanSessionId) state.orphans.push(String(orphanSessionId));
      state.failed.push({
        sessionId,
        conversationId,
        title,
        reason: errorText(error),
        code: error?.code ?? EC.WRITE_FAILED,
        orphanSessionId: orphanSessionId ? String(orphanSessionId) : undefined,
      });
      throw error;
    }
  }

  async function discardSession(sessionId) {
    const id = String(sessionId);
    if (discardedIds.has(id)) {
      const known = state.discarded.find((item) => item.sessionId === id);
      return known ?? { sessionId: id, removed: state.removed.includes(id), duplicate: true };
    }
    discardedIds.add(id);
    const record = await discardHostSession(ctx, workspace, id);
    state.discarded.push(record);
    if (record.removed) {
      if (!state.removed.includes(id)) state.removed.push(id);
    } else if (!state.rollbackFailed.includes(id)) {
      state.rollbackFailed.push(id);
      state.rollbackErrors.push({ sessionId: id, error: record.error ?? 'rollback failed' });
    }
    return record;
  }

  async function discardAll() {
    const results = [];
    for (const item of state.attempted) {
      results.push(await discardSession(item.sessionId));
    }
    return results;
  }

  function getState() {
    return {
      attempted: state.attempted.map((item) => ({ ...item })),
      failed: state.failed.map((item) => ({ ...item })),
      created: state.created.map((item) => ({ ...item })),
      orphans: [...state.orphans],
      discarded: state.discarded.map((item) => ({ ...item })),
      removed: [...state.removed],
      rollbackFailed: [...state.rollbackFailed],
      rollbackErrors: state.rollbackErrors.map((item) => ({ ...item })),
    };
  }

  return {
    createSession,
    discardSession,
    discardAll,
    getState,
    state,
  };
}

// ------------------------------------------------------------------ inspect（/inspect 与工具共用）

/** 动态加载 dsh-import.mjs（不在插件加载时触发其 import.log 副作用） */
let dshImportPromise = null;
export async function loadDshImport() {
  if (!dshImportPromise) dshImportPromise = import('./dsh-import.mjs');
  return dshImportPromise;
}

async function loadOptional(relativePath) {
  try {
    return await import(new URL(relativePath, import.meta.url).href);
  } catch {
    return null;
  }
}

function estimateFallback(characters, messages) {
  const tokens = Math.max(1, Math.ceil(characters * 0.35) + Math.round((Number(messages) || 0) * 4));
  const cost = Number(((tokens * 2) / 1_000_000).toFixed(4));
  return { tokens, cost, currency: 'CNY', model: 'deepseek-flash', label: `≈ ${tokens} tokens` };
}

function normalizeEstimate(raw, characters, messages) {
  if (isPlainObject(raw) && Number.isFinite(Number(raw.tokens))) {
    return {
      tokens: Math.trunc(Number(raw.tokens)),
      ...(Number.isFinite(Number(raw.cost)) ? { cost: Number(raw.cost) } : {}),
      ...(typeof raw.currency === 'string' ? { currency: raw.currency } : {}),
      ...(typeof raw.model === 'string' ? { model: raw.model } : {}),
      ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
    };
  }
  return estimateFallback(characters, messages);
}

function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.trunc(parsed);
  }
  return null;
}

/**
 * 把 inspect 结果归一化成路由行：`{index, conversationId, title, turns, messages, characters,
 * createdAt, updatedAt, estimatedTokens, requiresPick, imported, estimate, branches?}`。
 * `index` 从 0 开始，是 `/import` 的 `picks` 取值。
 */
export function normalizeInspectRows(rows, kind) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map((raw, position) => {
    const row = isPlainObject(raw) ? raw : {};
    const index = Number.isInteger(row.index) && row.index >= 0 ? row.index : position;
    const messages = Number.isFinite(Number(row.messages)) ? Math.trunc(Number(row.messages)) : 0;
    const characters = Number.isFinite(Number(row.characters)) ? Math.trunc(Number(row.characters)) : 0;
    const turns = Number.isFinite(Number(row.turns)) ? Math.trunc(Number(row.turns)) : 0;
    const estimate = normalizeEstimate(row.estimate, characters, messages);
    const createdAt = toMs(row.createdAt ?? row.updatedAt ?? row.created_at ?? row.updated_at ?? null);
    const updatedAt = toMs(row.updatedAt ?? row.createdAt ?? row.updated_at ?? row.created_at ?? null);
    const conversationId = row.conversationId ?? row.conversation_id ?? row.id ?? null;
    const normalized = {
      index,
      conversationId: conversationId === null || conversationId === undefined ? null : String(conversationId),
      title: String(row.title ?? ''),
      turns,
      messages,
      characters,
      estimatedTokens: estimate.tokens,
      createdAt: createdAt ?? updatedAt,
      updatedAt: updatedAt ?? createdAt,
      requiresPick: kind === 'zip',
      imported: row.imported ?? null,
      estimate,
    };
    if (Array.isArray(row.branches)) {
      normalized.branches = row.branches.map((branch, i) => ({
        index: Number.isInteger(branch?.index) ? branch.index : i + 1,
        leafId: branch?.leafId ?? null,
        messageCount: Number.isFinite(Number(branch?.messageCount)) ? Number(branch.messageCount) : 0,
        isCurrent: branch?.isCurrent === true,
        isLatest: branch?.isLatest === true,
        isLongest: branch?.isLongest === true,
      }));
    }
    return normalized;
  });
}

function looksLikeZip(file, head) {
  if (/\.zip$/i.test(file)) return true;
  return head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);
}

async function estimateFor(conversation, characters, messages) {
  const estimateMod = await loadOptional('./estimate.mjs');
  if (estimateMod && typeof estimateMod.estimateConversation === 'function' && conversation) {
    try {
      return normalizeEstimate(estimateMod.estimateConversation(conversation, { thinking: false, textOnly: false }), characters, messages);
    } catch {
      /* 回退启发式 */
    }
  }
  return estimateFallback(characters, messages);
}

async function importedMarksFor(dshHome, workspacePaths) {
  const ledger = await loadOptional('./import-ledger.mjs');
  if (!ledger || typeof ledger.readImportedMarks !== 'function') return null;
  try {
    const marks = ledger.readImportedMarks({ dshHome, workspacePaths, warn: () => {} });
    return marks?.byConversation ?? null;
  } catch {
    return null;
  }
}

/**
 * `/inspect` 用的兜底实现：不依赖 impl-import 的 inspectImportSource，直接用现有解析
 * （peekExport / inspectOfficialExport / convertOfficialSession / listOfficialBranches + estimate + marks）。
 * 等 inspectImportSource 落地后由 inspectSource 优先调用它。
 */
export async function fallbackInspectSource(file, options = {}) {
  const { config = {}, maxRows } = options;
  const cfg = resolveHostConfig(config);
  const limit = positiveInt(maxRows, cfg.maxSessions);
  let head = Buffer.alloc(0);
  try {
    const handle = await fsp.open(file, 'r');
    try {
      const buffer = Buffer.alloc(4);
      const { bytesRead } = await handle.read(buffer, 0, 4, 0);
      head = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw new ImportError(EC.READ_FAILED, `读不了这个文件：${file}（${errorText(error)}）`);
  }
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? null;
  const marks = await importedMarksFor(dshHome, options.workspacePaths ?? []);

  if (looksLikeZip(file, head)) {
    const dsh = await loadDshImport();
    const official = await loadOptional('./official-export.mjs');
    if (!official || typeof official.inspectOfficialExport !== 'function') {
      throw new ImportError(EC.UNSUPPORTED_FILE, 'cannot inspect a ZIP export: the official ZIP reader is unavailable');
    }
    let report;
    try {
      report = official.inspectOfficialExport(file);
    } catch (error) {
      throw error instanceof ImportError ? error : new ImportError(EC.UNREADABLE_ARCHIVE, errorText(error));
    }
    const sessions = Array.isArray(report?.sessions) ? report.sessions : [];
    if (!sessions.length) throw new ImportError(EC.NO_CONVERSATIONS, '官方导出里没有任何会话');
    if (sessions.length > limit) {
      throw new ImportError(EC.TOO_LARGE, `官方导出包含 ${sessions.length} 个会话，超过上限 ${limit}`);
    }
    let archive = null;
    try {
      archive = typeof official.openExportArchive === 'function' ? official.openExportArchive(file) : null;
    } catch {
      archive = null;
    }
    const rows = [];
    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i];
      const row = {
        index: i,
        conversationId: session.id,
        title: session.title || '',
        turns: 0,
        messages: Number.isFinite(Number(session.messageCount)) ? Number(session.messageCount) : 0,
        characters: 0,
        updatedAt: session.updatedAt ?? session.insertedAt ?? null,
        imported: marks?.[session.id] ?? null,
      };
      try {
        const raw = archive && typeof official.readOfficialSessionFile === 'function'
          ? official.readOfficialSessionFile(archive, session.id)
          : null;
        if (raw) {
          const conversation = typeof official.convertOfficialSession === 'function'
            ? official.convertOfficialSession(raw, { sourcePath: file, updatedAt: session.updatedAt })
            : null;
          if (conversation) {
            const list = Array.isArray(conversation.messages) ? conversation.messages : [];
            row.title = row.title || conversation.title || '';
            row.messages = list.length;
            row.turns = list.filter((message) => message?.role === 'user').length;
            row.characters = list.reduce((sum, message) => sum + (typeof message?.content === 'string' ? message.content.length : 0), 0);
            row.estimate = await estimateFor(conversation, row.characters, row.messages);
            row.estimatedTokens = row.estimate?.tokens ?? 0;
          }
          if (typeof official.listOfficialBranches === 'function') {
            try {
              row.branches = official.listOfficialBranches(raw).map((branch) => ({
                index: branch.index,
                leafId: branch.leafId,
                messageCount: branch.messageCount,
                isCurrent: branch.isCurrent,
                isLatest: branch.isLatest,
                isLongest: branch.isLongest,
              }));
            } catch {
              /* 分支信息可选 */
            }
          }
        }
      } catch {
        /* 单条读失败：保留索引里的标题/消息数 */
      }
      if (!row.estimate) row.estimate = estimateFallback(row.characters, row.messages);
      if (row.estimatedTokens === undefined) row.estimatedTokens = row.estimate?.tokens ?? 0;
      rows.push(row);
    }
    return { kind: 'zip', rows, fileName: path.basename(file), source: { file, kind: 'zip' } };
  }

  // JSON 导出
  const dsh = await loadDshImport();
  let entries;
  try {
    entries = typeof dsh.peekExport === 'function' ? dsh.peekExport([file]) : null;
  } catch (error) {
    throw new ImportError(EC.UNSUPPORTED_FILE, `无法解析导出文件：${errorText(error)}`);
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ImportError(EC.UNSUPPORTED_FILE, '无法识别的导出文件（既不是 dsh-deepseek 导出 JSON，也不是官方 ZIP）');
  }
  const errorEntry = entries.find((entry) => entry?.error);
  if (errorEntry && entries.every((entry) => entry?.error)) {
    throw new ImportError(EC.UNSUPPORTED_FILE, `无法解析导出文件：${errorEntry.error}`);
  }
  const usable = entries.filter((entry) => !entry?.error);
  if (usable.length > limit) throw new ImportError(EC.TOO_LARGE, `导出包含 ${usable.length} 个对话，超过上限 ${limit}`);
  const rows = [];
  for (let i = 0; i < usable.length; i++) {
    const entry = usable[i];
    const messageList = Array.isArray(entry.messageList) ? entry.messageList : [];
    const characters = Number.isFinite(Number(entry.chars)) ? Number(entry.chars) : messageList.reduce((sum, m) => sum + (typeof m?.content === 'string' ? m.content.length : 0), 0);
    const messages = Number.isFinite(Number(entry.messages)) ? Number(entry.messages) : messageList.length;
    const times = messageList.map((m) => toMs(m?.time)).filter((t) => t !== null);
    const updatedAt = times.length ? Math.max(...times) : null;
    const conversation = { id: entry.id ?? null, title: entry.title ?? '', messages: messageList };
    const estimate = await estimateFor(conversation, characters, messages);
    rows.push({
      index: i,
      conversationId: entry.id ?? null,
      title: entry.title ?? '',
      turns: messageList.filter((m) => m?.role === 'user').length,
      messages,
      characters,
      updatedAt,
      imported: entry.id ? marks?.[entry.id] ?? null : null,
      estimate,
      estimatedTokens: estimate?.tokens ?? 0,
    });
  }
  return { kind: 'json', rows, fileName: path.basename(file), source: { file, kind: 'json' } };
}

/**
 * 解析导出文件元信息（不写盘）。
 * 优先用 dsh-import.mjs 的 `inspectImportSource`；尚未提供时退回 fallbackInspectSource。
 * @param {{files:string[], config?:object, deps?:object, maxRows?:number, dshHome?:string, workspacePaths?:string[]}} request
 * @returns {Promise<{kind:'json'|'zip', rows:Array, fileName:string, conversationCount:number, source:object}>}
 */
export async function inspectSource(request = {}) {
  const { files = [], config = {}, deps = {} } = request;
  const file = files.find((item) => typeof item === 'string' && item);
  if (!file) throw new ImportError(EC.NO_INPUT, '没有指定导出文件');
  const cfg = resolveHostConfig(config);
  const limit = positiveInt(request.maxRows, cfg.maxSessions);
  let raw;
  let inspectFn = deps.inspectImportSource;
  if (typeof inspectFn !== 'function') {
    const dsh = await loadDshImport();
    inspectFn = dsh.inspectImportSource;
  }
  if (typeof inspectFn === 'function') {
    raw = await inspectFn({ file, dshHome: request.dshHome, workspacePaths: request.workspacePaths });
  } else {
    raw = await fallbackInspectSource(file, {
      config,
      maxRows: limit,
      dshHome: request.dshHome,
      workspacePaths: request.workspacePaths,
    });
  }
  if (!raw || typeof raw !== 'object') throw new ImportError(EC.UNSUPPORTED_FILE, '无法解析导出文件');
  const kind = raw.kind === 'zip' ? 'zip' : raw.kind === 'json' ? 'json' : /\.zip$/i.test(file) ? 'zip' : 'json';
  const rows = normalizeInspectRows(raw.rows ?? raw.conversations ?? [], kind);
  if (!rows.length) throw new ImportError(EC.NO_CONVERSATIONS, '导出里没有可导入的对话（没有被 `only`/`pick` 选中的内容）');
  if (rows.length > limit) throw new ImportError(EC.TOO_LARGE, `导出包含 ${rows.length} 个对话，超过上限 ${limit}`);
  return {
    kind,
    rows,
    fileName: request.fileName ?? raw.fileName ?? path.basename(file),
    conversationCount: rows.length,
    source: raw.source ?? { file, kind },
  };
}

// ------------------------------------------------------------------ 繁忙槽 / 停止控制器

/**
 * 导入控制器：单忙槽（工具与 UI 共用）、keep/discard 停止、/state、卸载等待。
 * 停止语义：
 * - `keep`：置 `stopRequested` + `stopMode='keep'`，**不** abort signal → 正在写的那条完成后停；
 * - `discard`：置 `stopRequested` + `stopMode='discard'` 并 abort run signal → 在写的被取消，
 *   已尝试的会话走 `discardSession`（detach + archive）；
 * - 卸载 dispose：未停止时按 keep abort 并等待 settled。
 */
export function createImportController(options = {}) {
  const { now = () => Date.now(), onDisposeTimeout = null } = options;
  let active = null;
  let seq = 0;

  function claim(meta = {}) {
    if (active) return null;
    const { promise: settled, resolve: settle } = Promise.withResolvers();
    const run = {
      id: ++seq,
      workspaceId: meta.workspaceId ?? null,
      workspaceName: meta.workspaceName ?? null,
      total: 0,
      done: 0,
      stopRequested: false,
      stopMode: 'keep',
      abort: new AbortController(),
      startedAt: now(),
      settled,
      release: null,
    };
    let released = false;
    run.release = () => {
      if (released) return;
      released = true;
      if (active === run) active = null;
      settle();
    };
    active = run;
    return run;
  }

  function release(run) {
    if (!run) return;
    if (active === run) {
      active = null;
      run.release?.();
    }
  }

  function requestStop(mode) {
    if (mode !== 'keep' && mode !== 'discard') {
      return { ok: false, error: { reason: EC.INVALID_ARGUMENT, message: `mode must be 'keep' or 'discard', got ${JSON.stringify(mode)}` } };
    }
    const run = active;
    if (!run) return { ok: false, error: { reason: EC.NOT_RUNNING, message: 'no import is running' } };
    if (run.stopRequested) {
      // 第一次请求生效（幂等）：重复 stop 返回已接受的第一种模式
      return { ok: true, value: { accepted: true, mode: run.stopMode, duplicate: true } };
    }
    run.stopRequested = true;
    run.stopMode = mode;
    if (mode === 'discard') {
      // 取消在写的会话；runImport 看到 signal aborted + stopMode='discard' 会做回滚
      run.abort.abort(makeAbortError('stopped-discarded', 'import stopped and discarded by the user'));
    }
    return { ok: true, value: { accepted: true, mode } };
  }

  function state() {
    if (!active) return { active: false };
    return {
      active: true,
      workspaceId: active.workspaceId,
      workspaceName: active.workspaceName,
      done: active.done,
      total: active.total,
      stopping: active.stopRequested ? active.stopMode : null,
    };
  }

  async function dispose() {
    const run = active;
    if (!run) return;
    if (!run.stopRequested) {
      run.stopRequested = true;
      run.stopMode = 'keep';
    }
    // 卸载时中止在写会话（keep：已完成保留；discard 维持原语义由编排层回滚）
    if (!run.abort.signal.aborted) run.abort.abort(makeAbortError('plugin-unloaded', 'the import plugin is unloading'));
    await run.settled;
    if (active === run) active = null;
    void onDisposeTimeout;
  }

  return {
    claim,
    release,
    requestStop,
    state,
    dispose,
    get active() {
      return active;
    },
    get running() {
      return active !== null;
    },
  };
}

// ------------------------------------------------------------------ 结果归一化

function failureOutcome(reason, message, extra) {
  const error = { reason: typeof reason === 'string' && reason ? reason : 'internal-error', message: String(message ?? '') };
  if (isPlainObject(extra)) {
    for (const key of ['removed', 'rollbackFailed', 'rollbackErrors', 'details']) {
      if (extra[key] !== undefined) error[key] = extra[key];
    }
  }
  return { ok: false, error };
}

function successOutcome(value) {
  return { ok: true, value };
}

function resolveSelectedIndex(rawIndex, conversationId, selectedRows, allRows) {
  const n = Number(rawIndex);
  const hasIdx = Number.isInteger(n) && n >= 0;
  const hasConv = conversationId !== null && conversationId !== undefined && conversationId !== '';
  if (hasConv) {
    if (hasIdx && selectedRows[n] && String(selectedRows[n].conversationId) === String(conversationId)) return n;
    const at = selectedRows.findIndex((row) => String(row.conversationId) === String(conversationId));
    if (at >= 0) return at;
    if (hasIdx && allRows[n] && String(allRows[n].conversationId) === String(conversationId)) {
      const mapped = selectedRows.findIndex((row) => String(row.conversationId) === String(conversationId));
      if (mapped >= 0) return mapped;
    }
    return hasIdx && n < selectedRows.length ? n : -1;
  }
  return hasIdx && n < selectedRows.length ? n : -1;
}

/**
 * 把 runImport 的 created/skipped + hostWriter 状态归一化成路由 outcome 里的
 * `created[]` / `skipped[]`（index 为选中顺序的 0-based 下标，带 conversationId 便于客户端映射）。
 */
export function normalizeCreatedSkipped({ result, hostState, selectedRows = [], allRows = [] }) {
  const hostCreated = Array.isArray(hostState?.created) ? hostState.created : [];
  const hostAttempted = Array.isArray(hostState?.attempted) ? hostState.attempted : [];
  const hostOrphans = Array.isArray(hostState?.orphans) ? hostState.orphans : [];
  const hostFailed = Array.isArray(hostState?.failed) ? hostState.failed : [];
  const createdBySession = new Map(hostCreated.map((item) => [String(item.sessionId), item]));
  const created = [];
  const seenCreated = new Set();

  const rawCreated = Array.isArray(result?.created) ? result.created : [];
  for (const [position, item] of rawCreated.entries()) {
    const sessionId = typeof item === 'string' ? item : item?.sessionId;
    if (!sessionId) continue;
    const stateItem = createdBySession.get(String(sessionId));
    const convId = item?.conversationId ?? item?.conversation?.id ?? stateItem?.conversationId ?? null;
    let index = resolveSelectedIndex(item?.index, convId, selectedRows, allRows);
    if (index < 0) index = position;
    const resolvedConvId = convId ?? selectedRows[index]?.conversationId ?? null;
    created.push({
      index,
      conversationId: resolvedConvId === null || resolvedConvId === undefined ? null : String(resolvedConvId),
      sessionId: String(sessionId),
      title: String(item?.title ?? stateItem?.title ?? selectedRows[index]?.title ?? ''),
      verified: typeof item?.verified === 'boolean' ? item.verified : stateItem?.verified === true,
      titleCached: typeof item?.titleCached === 'boolean' ? item.titleCached : stateItem?.titleCached === true,
    });
    seenCreated.add(String(sessionId));
  }
  // 兜底：hostWriter 实际写成功但 runImport 没回传的条目（例如异常中断）
  for (const stateItem of hostCreated) {
    if (seenCreated.has(String(stateItem.sessionId))) continue;
    const convId = stateItem.conversationId ?? null;
    let index = resolveSelectedIndex(undefined, convId, selectedRows, allRows);
    if (index < 0) index = created.length;
    created.push({
      index,
      conversationId: convId === null || convId === undefined ? selectedRows[index]?.conversationId ?? null : String(convId),
      sessionId: String(stateItem.sessionId),
      title: String(stateItem.title ?? selectedRows[index]?.title ?? ''),
      verified: stateItem.verified === true,
      titleCached: stateItem.titleCached === true,
    });
    seenCreated.add(String(stateItem.sessionId));
  }

  const skipped = [];
  const skippedOrphans = new Set();
  const rawSkipped = Array.isArray(result?.skipped) ? result.skipped : hostFailed.map((item) => ({
    conversationId: item.conversationId,
    title: item.title,
    reason: item.reason,
    orphanSessionId: item.orphanSessionId,
  }));
  for (const [position, item] of rawSkipped.entries()) {
    const convId = item?.conversationId ?? item?.conversation?.id ?? null;
    let index = resolveSelectedIndex(item?.index, convId, selectedRows, allRows);
    if (index < 0) index = created.length + position;
    const entry = {
      index,
      conversationId: convId === null || convId === undefined ? selectedRows[index]?.conversationId ?? null : String(convId),
      title: String(item?.title ?? selectedRows[index]?.title ?? ''),
      reason: String(item?.reason ?? item?.code ?? 'skipped'),
    };
    if (item?.orphanSessionId) {
      entry.orphanSessionId = String(item.orphanSessionId);
      skippedOrphans.add(String(item.orphanSessionId));
    }
    if (item?.detail !== undefined) entry.detail = item.detail;
    skipped.push(entry);
  }
  // 兜底：attach 失败留下孤儿会话，但 runImport 没写进 skipped
  for (const orphan of hostOrphans) {
    const key = String(orphan);
    if (skippedOrphans.has(key)) continue;
    const attempt = hostAttempted.find((item) => String(item.sessionId) === key)
      ?? hostFailed.find((item) => String(item.orphanSessionId) === key)
      ?? null;
    const convId = attempt?.conversationId ?? null;
    let index = resolveSelectedIndex(attempt?.index, convId, selectedRows, allRows);
    if (index < 0) index = created.length + skipped.length;
    const failure = hostFailed.find((item) => String(item.sessionId) === key || String(item.orphanSessionId) === key);
    skipped.push({
      index,
      conversationId: convId === null || convId === undefined ? selectedRows[index]?.conversationId ?? null : String(convId),
      title: String(attempt?.title ?? selectedRows[index]?.title ?? ''),
      reason: String(failure?.reason ?? 'attach-failed'),
      orphanSessionId: key,
    });
    skippedOrphans.add(key);
  }
  return { created, skipped };
}

// ------------------------------------------------------------------ 选择 / options / 分支

function selectRowsByPicks(rows, picks) {
  if (picks === undefined || picks === null) return { selected: rows, indexes: rows.map((_, i) => i), all: true };
  if (!Array.isArray(picks)) return { error: 'picks must be an array of 0-based row indexes' };
  const seen = new Set();
  const indexes = [];
  for (const raw of picks) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n >= rows.length) {
      return { error: `picks contains an invalid row index: ${JSON.stringify(raw)} (rows: ${rows.length})` };
    }
    if (!seen.has(n)) {
      seen.add(n);
      indexes.push(n);
    }
  }
  if (!indexes.length) return { error: 'picks selected no rows' };
  indexes.sort((a, b) => a - b);
  return { selected: indexes.map((i) => rows[i]), indexes, all: indexes.length === rows.length };
}

function sanitizeOptions(raw) {
  const options = {};
  if (!isPlainObject(raw)) return options;
  for (const key of FORWARDED_OPTION_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null) options[key] = raw[key];
  }
  if (options.tail !== undefined) {
    const n = Number(options.tail);
    options.tail = Number.isInteger(n) && n > 0 ? n : undefined;
    if (options.tail === undefined) delete options.tail;
  }
  if (options.fromIndex !== undefined) {
    const n = Number(options.fromIndex);
    options.fromIndex = Number.isInteger(n) && n >= 0 ? n : undefined;
    if (options.fromIndex === undefined) delete options.fromIndex;
  }
  if (options.fromMatch !== undefined) {
    options.fromMatch = String(options.fromMatch);
    if (!options.fromMatch.trim()) delete options.fromMatch;
  }
  for (const key of ['keepInterrupted', 'keepAll', 'thinking', 'textOnly', 'allowDuplicate', 'noSidecar']) {
    if (options[key] !== undefined) options[key] = options[key] === true;
  }
  if (options.branch !== undefined) options.branch = String(options.branch);
  if (options.branchLeafId !== undefined) options.branchLeafId = String(options.branchLeafId);
  if (options.sidecarDir !== undefined) options.sidecarDir = String(options.sidecarDir);
  return options;
}

/**
 * 解析分支选择：客户端发 `branch`/`branchLeafId`（叶子消息 id 或 current/latest/longest/序号）。
 * official-export 的 `resolveOfficialBranch` 把纯数字字符串先当 1-based 序号，所以这里按
 * `listOfficialBranches(file)` 精确匹配 leafId，命中后换成绝不会撞车的 1-based 序号再传给
 * runImport（`branch`），未命中则原样透传（current/latest/longest/序号/非数字 leafId）。
 * 只有「选中的 ZIP 会话恰好 1 条」时分支才有意义；多条时忽略。
 * @returns {Promise<string|null>}
 */
export async function resolveBranchToken(options, context = {}) {
  const { kind, files = [], selectedRows = [] } = context;
  const rawBranch = options?.branchLeafId ?? options?.branch;
  if (rawBranch === undefined || rawBranch === null || rawBranch === '') return options?.branch ?? null;
  if (kind !== 'zip') return null;
  if (selectedRows.length !== 1) return null;
  const target = String(rawBranch).trim();
  if (!target) return null;
  if (target === 'current' || target === 'latest' || target === 'longest') return target;
  try {
    const official = await loadOptional('./official-export.mjs');
    if (!official || typeof official.openExportArchive !== 'function' || typeof official.readOfficialSessionFile !== 'function' || typeof official.listOfficialBranches !== 'function') {
      return options?.branch ?? target;
    }
    const archive = official.openExportArchive(files[0]);
    const raw = official.readOfficialSessionFile(archive, selectedRows[0].conversationId);
    const branches = official.listOfficialBranches(raw);
    const exact = branches.find((branch) => String(branch.leafId) === target);
    if (exact) return String(exact.index);
    // 非数字 leafId 或序号原样透传
    return target;
  } catch {
    return options?.branch ?? target;
  }
}

// ------------------------------------------------------------------ 编排

function knownReason(value) {
  if (typeof value !== 'string' || !value) return null;
  const known = new Set(Object.values(EC));
  return known.has(value) ? value : null;
}

/** 把任意异常/ImportError 映射成 outcome failure */
export function outcomeFromError(error, fallbackReason = 'internal-error') {
  const reason = knownReason(error?.code) ?? knownReason(error?.reason) ?? fallbackReason;
  const message = error instanceof ImportError || error instanceof Error ? errorText(error) : String(error ?? 'unknown error');
  const extra = error && typeof error === 'object' && error.details !== undefined ? { details: error.details } : undefined;
  return failureOutcome(reason, message, extra);
}

function buildKeepAbortOutcome({ hostState, workspace, selectedRows, allRows, total }) {
  const { created, skipped } = normalizeCreatedSkipped({ result: null, hostState, selectedRows, allRows });
  const sessionIds = created.map((item) => item.sessionId);
  return successOutcome({
    workspaceId: workspace?.id ?? null,
    workspacePath: workspace?.path ?? null,
    workspaceName: workspace?.title ?? (workspace?.path ? path.basename(workspace.path) : null),
    conversationCount: total,
    sessionIds,
    created,
    skipped,
    stopped: 'keep',
  });
}

function buildDiscardOutcome({ hostState, rolledBack }) {
  const removedSet = new Set(hostState.removed ?? []);
  const failedSet = new Set(hostState.rollbackFailed ?? []);
  const errors = [...(hostState.rollbackErrors ?? [])];
  if (Array.isArray(rolledBack)) {
    for (const item of rolledBack) {
      const id = typeof item === 'string' ? item : item?.sessionId;
      if (!id) continue;
      const ok = typeof item === 'object' && item !== null ? (item.removed === true || (item.removed === undefined && !item.error)) : true;
      if (ok) removedSet.add(String(id));
      else {
        failedSet.add(String(id));
        if (item?.error && !errors.some((entry) => entry.sessionId === String(id))) errors.push({ sessionId: String(id), error: errorText(item.error) });
      }
    }
  }
  for (const id of failedSet) removedSet.delete(id);
  return failureOutcome(
    EC.STOPPED_DISCARDED,
    '导入已停止并丢弃：本次写出的会话已从工作区和列表移除并归档（会话文件仍保留在本机，可退出 DSH 后用 dsh-import 的 CLI 清理）',
    {
      removed: [...removedSet],
      rollbackFailed: [...failedSet],
      ...(errors.length ? { rollbackErrors: errors } : {}),
    }
  );
}

/**
 * 共享编排：一次导入从 token/文件到 outcome。
 *
 * 负责：占忙槽 → token 查找（/import）→ 工作区解析（host 链；工具在 host 不可用时退回磁盘
 * runImport）→ inspect/选择映射（picks 0-based → conversationId）→ 建 hostWriter →
 * 调 runImport（hostWriter/signal/shouldStop/stopMode/onProgress）→ 停止/丢弃 → 归一化 outcome。
 *
 * @param {object} request
 * @param {'route'|'tool'} request.mode
 * @param {string} [request.token] - 路由：/inspect 的 token
 * @param {string[]} [request.files] - 工具：直接文件路径
 * @param {string} [request.workspaceId] - 路由：workspaceId
 * @param {string} [request.workspaceRef] - 工具：args.workspace
 * @param {string} [request.cwd] - 工具：调用会话 cwd
 * @param {number[]} [request.picks] - 路由：0-based inspect 行号
 * @param {object} [request.options]
 * @param {boolean} [request.dryRun]
 * @param {string|string[]} [request.pick] - 工具：args.pick（官方 ZIP 编号/id/all）
 * @param {boolean} [request.allowDiskFallback]
 * @param {AbortSignal} [request.signal] - 客户端断开（路由）
 * @param {Function} [request.onStart]
 * @param {Function} [request.onProgress]
 * @param {Function} [request.onItem]
 * @param {Function} [request.onStopped]
 * @param {object} env - `{ctx, config, controller, staging, logger, deps}`
 */
export async function executeHostImport(request, env = {}) {
  const { ctx, config = {}, controller, staging, logger = console, deps = {} } = env;
  const cfg = resolveHostConfig(config);
  const mode = request.mode === 'tool' ? 'tool' : 'route';
  if (!controller || typeof controller.claim !== 'function') {
    return { outcome: failureOutcome('internal-error', 'import controller is not available'), started: false, busy: false };
  }
  const run = controller.claim({ workspaceId: request.workspaceId ?? null });
  if (!run) {
    return { outcome: failureOutcome(EC.BUSY, 'another import is running'), started: false, busy: true };
  }
  const requestSignal = request.signal ?? null;
  const runSignal = requestSignal ? AbortSignal.any([run.abort.signal, requestSignal]) : run.abort.signal;
  let started = false;
  let stagedFile = null;
  let tokenConsumed = false;
  let workspace = null;
  let usedHostChain = false;
  let selectedRows = [];
  let allRows = [];
  let total = 0;
  let hostWriter = null;

  const emitStart = (info) => {
    if (started) return;
    started = true;
    try {
      request.onStart?.(info);
    } catch (error) {
      logger.warn?.(`dsh-deepseek-import: onStart callback failed: ${errorText(error)}`);
    }
  };
  const emitStopped = (stopMode) => {
    try {
      request.onStopped?.(stopMode);
    } catch (error) {
      logger.warn?.(`dsh-deepseek-import: onStopped callback failed: ${errorText(error)}`);
    }
  };
  const emitProgress = (event) => {
    if (!isPlainObject(event)) return;
    if (Number.isFinite(Number(event.done))) run.done = Math.trunc(Number(event.done));
    if (Number.isFinite(Number(event.total))) run.total = Math.trunc(Number(event.total));
    try {
      request.onProgress?.(event);
    } catch (error) {
      logger.warn?.(`dsh-deepseek-import: onProgress callback failed: ${errorText(error)}`);
    }
  };
  const emittedItems = new Set();
  const itemKey = (item) => `${item?.status ?? ''}:${item?.conversationId ?? ''}:${item?.index ?? ''}`;
  const emitItem = (item) => {
    const key = itemKey(item);
    if (emittedItems.has(key)) return;
    emittedItems.add(key);
    try {
      request.onItem?.(item);
    } catch (error) {
      logger.warn?.(`dsh-deepseek-import: onItem callback failed: ${errorText(error)}`);
    }
  };
  const onProgressEvent = (event) => {
    if (!isPlainObject(event)) return;
    const phase = event.phase ?? event.type;
    if (phase === 'item') {
      // item 行统一在 runImport 结算后由 created/skipped 归一化输出（保证 index/conversationId 完整且不重复）
      if (event.done !== undefined || event.total !== undefined) emitProgress(event);
      return;
    }
    if (event.done === undefined && event.total === undefined && event.current === undefined) return;
    emitProgress(event);
  };
  const flushItemsFromResult = (created, skipped) => {
    for (const item of created) emitItem({ ...item, status: 'imported' });
    for (const item of skipped) emitItem({ ...item, status: 'skipped' });
  };

  try {
    // ---------- 1) 源文件 / 行信息 ----------
    let files;

    if (request.token !== undefined && request.token !== null) {
      if (!staging || typeof staging.peekToken !== 'function') {
        return { outcome: failureOutcome('internal-error', 'staging store is not available'), started, busy: false };
      }
      const looked = await staging.peekToken(request.token);
      if (!looked.ok) {
        return { outcome: failureOutcome(looked.error.reason, looked.error.message), started, busy: false };
      }
      stagedFile = looked.entry.path;
      files = [looked.entry.path];
      allRows = normalizeInspectRows(looked.entry.rows, looked.entry.kind);
    } else {
      files = Array.isArray(request.files) ? request.files.filter((file) => typeof file === 'string' && file) : [];
      if (!files.length) return { outcome: failureOutcome(EC.NO_INPUT, '没有指定导出文件'), started, busy: false };
    }

    if (requestSignal?.aborted || runSignal.aborted) {
      return {
        outcome: request.stopMode === 'discard' || run.stopMode === 'discard'
          ? buildDiscardOutcome({ hostState: { removed: [], rollbackFailed: [], rollbackErrors: [] }, rolledBack: [] })
          : failureOutcome(EC.CANCELLED, 'the import was cancelled before it started'),
        started,
        busy: false,
      };
    }

    // ---------- 2) 宿主机可用性 + 工作区解析 ----------
    const availability = hostAvailability(ctx);
    usedHostChain = availability.available;
    // 路由必须走 Host 链；工具在 Host 不可用时退回旧的磁盘 runImport
    if (!usedHostChain && mode === 'route') {
      return {
        outcome: failureOutcome(EC.HOST_UNAVAILABLE, `Host 写入链不可用：当前组合缺少 ${availability.missing.join(', ') || '必需服务'}`),
        started,
        busy: false,
      };
    }

    if (!usedHostChain) {
      // ---------- 工具：磁盘回退（保持 0.2.x / CLI 行为，返回旧提示由 index.js 拼） ----------
      const workspacePath = typeof request.workspaceRef === 'string' && request.workspaceRef
        ? request.workspaceRef
        : typeof request.cwd === 'string' && request.cwd
          ? request.cwd
          : process.cwd();
      const dsh = await loadDshImport();
      const diskRunImport = deps.runImport ?? dsh.runImport;
      if (typeof diskRunImport !== 'function') {
        return { outcome: failureOutcome(EC.HOST_UNAVAILABLE, 'dsh-import.mjs 没有导出 runImport'), started, busy: false };
      }
      emitStart({ workspaceId: null, workspaceName: path.basename(workspacePath), total: 0 });
      try {
        const result = await diskRunImport({
          files,
          workspacePath,
          dryRun: request.dryRun === true,
          thinking: request.options?.thinking === true,
          keepAll: request.options?.keepAll === true,
          keepInterrupted: request.options?.keepInterrupted === true,
          fromIndex: request.options?.fromIndex ?? null,
          fromMatch: request.options?.fromMatch ?? null,
          tail: request.options?.tail ?? null,
          pick: request.pick ?? request.options?.pick ?? null,
          only: null,
          insideHost: true,
        });
        const rawCreated = Array.isArray(result?.created) ? result.created : [];
        const created = rawCreated.map((item, position) => {
          const sessionId = typeof item === 'string' ? item : item?.sessionId;
          return {
            index: Number.isInteger(item?.index) ? item.index : position,
            conversationId: item?.conversationId ?? null,
            sessionId: String(sessionId ?? ''),
            title: String(item?.title ?? ''),
            verified: false,
            titleCached: false,
          };
        });
        const skipped = (Array.isArray(result?.skipped) ? result.skipped : []).map((item, position) => ({
          index: Number.isInteger(item?.index) ? item.index : position,
          conversationId: item?.conversationId ?? null,
          title: String(item?.title ?? ''),
          reason: String(item?.reason ?? 'skipped'),
        }));
        const wsPath = result?.workspace?.path ?? workspacePath;
        const outcome = successOutcome({
          workspaceId: result?.workspace?.id ?? null,
          workspacePath: wsPath,
          workspaceName: path.basename(wsPath),
          conversationCount: created.length + skipped.length,
          sessionIds: created.map((item) => item.sessionId),
          created,
          skipped,
          ...(request.dryRun === true ? { dryRun: true } : {}),
          ...(result?.planned !== undefined ? { planned: result.planned } : {}),
        });
        return { outcome, result, workspace: { id: result?.workspace?.id ?? null, path: wsPath, title: path.basename(wsPath) }, usedHostChain: false, restartRequired: true, started, busy: false };
      } catch (error) {
        return { outcome: outcomeFromError(error), started, busy: false, usedHostChain: false, restartRequired: true };
      }
    }

    // host 链：解析工作区
    try {
      workspace = mode === 'route'
        ? await resolveWorkspaceById(ctx, request.workspaceId)
        : await resolveWorkspaceRef(ctx, request.workspaceRef, { cwd: request.cwd });
    } catch (error) {
      if (mode === 'tool' && error?.code === EC.HOST_UNAVAILABLE && request.allowDiskFallback === true) {
        // attachSession 不可用等：退回磁盘 runImport
        const workspacePath = typeof request.workspaceRef === 'string' && request.workspaceRef
          ? request.workspaceRef
          : typeof request.cwd === 'string' && request.cwd
            ? request.cwd
            : process.cwd();
        const dsh = await loadDshImport();
        const diskRunImport = deps.runImport ?? dsh.runImport;
        try {
          const result = await diskRunImport({
            files,
            workspacePath,
            dryRun: request.dryRun === true,
            keepInterrupted: request.options?.keepInterrupted === true,
            fromMatch: request.options?.fromMatch ?? null,
            tail: request.options?.tail ?? null,
            pick: request.pick ?? null,
            insideHost: true,
          });
          const created = (result?.created ?? []).map((item, position) => ({
            index: position,
            conversationId: item?.conversationId ?? null,
            sessionId: String(typeof item === 'string' ? item : item?.sessionId ?? ''),
            title: String(item?.title ?? ''),
            verified: false,
            titleCached: false,
          }));
          const wsPath = result?.workspace?.path ?? workspacePath;
          return {
            outcome: successOutcome({
              workspaceId: null,
              workspacePath: wsPath,
              workspaceName: path.basename(wsPath),
              conversationCount: created.length,
              sessionIds: created.map((item) => item.sessionId),
              created,
              skipped: [],
              ...(request.dryRun === true ? { dryRun: true } : {}),
            }),
            result,
            workspace: { id: null, path: wsPath, title: path.basename(wsPath) },
            usedHostChain: false,
            restartRequired: true,
            started,
            busy: false,
          };
        } catch (fallbackError) {
          return { outcome: outcomeFromError(fallbackError), started, busy: false, usedHostChain: false, restartRequired: true };
        }
      }
      return { outcome: outcomeFromError(error), started, busy: false };
    }

    run.workspaceId = workspace.id ?? request.workspaceId ?? null;
    run.workspaceName = workspace.title ?? path.basename(workspace.path);

    // ---------- 3) 行信息 / picks / options ----------
    const options = sanitizeOptions(request.options);
    let pick = null;
    let only = null;

    if (mode === 'route') {
      // 先按 token 里的行信息校验 picks；失败时 token 不消费，用户可修正后重试
      const picked = selectRowsByPicks(allRows, request.picks);
      if (picked.error) {
        return { outcome: failureOutcome(EC.INVALID_ARGUMENT, picked.error), started, busy: false };
      }
      const consumed = await staging.consumeToken(request.token);
      if (!consumed.ok) {
        return { outcome: failureOutcome(consumed.error.reason, consumed.error.message), started, busy: false };
      }
      tokenConsumed = true;
      stagedFile = consumed.entry.path;
      files = [stagedFile];
      allRows = normalizeInspectRows(consumed.entry.rows, consumed.entry.kind);
      selectedRows = picked.selected;
      total = selectedRows.length;
      const selectedIds = selectedRows.map((row) => row.conversationId);
      // kind 以 token 行信息为准：normalize 时 ZIP 行 requiresPick=true
      const sourceKind = allRows[0]?.requiresPick === true ? 'zip' : 'json';
      const allSelected = selectedIds.length === allRows.length && picked.all;
      if (sourceKind === 'zip') {
        pick = selectedIds.filter((id) => id !== null && id !== undefined);
        if (pick.length !== selectedIds.length || !pick.length) {
          return { outcome: failureOutcome(EC.INVALID_ARGUMENT, 'one or more selected ZIP rows have no conversation id'), started, busy: false };
        }
        // ZIP 始终给出 pick（全选时也显式给 all 的 id 列表，避免 runImport 交互式提问）
        only = allSelected ? null : selectedIds;
      } else {
        pick = null;
        if (!allSelected) {
          if (selectedIds.some((id) => id === null || id === undefined)) {
            return { outcome: failureOutcome(EC.INVALID_ARGUMENT, 'selected rows have no stable conversation id; import all rows instead'), started, busy: false };
          }
          only = selectedIds;
        } else {
          only = null;
        }
      }
      emitStart({ workspaceId: workspace.id ?? null, workspaceName: run.workspaceName, workspacePath: workspace.path, total });
    } else {
      // 工具：自己解析文件行（用于 kind / ZIP 默认 all / 行信息）
      let inspected;
      try {
        inspected = await inspectSource({ files, config, deps, maxRows: cfg.maxSessions, dshHome: request.dshHome, workspacePaths: request.workspacePaths });
      } catch (error) {
        return { outcome: outcomeFromError(error), started: false, busy: false };
      }
      allRows = inspected.rows;
      selectedRows = allRows;
      total = allRows.length;
      const kind = inspected.kind;
      if (kind === 'zip') {
        const rawPick = request.pick ?? options.pick ?? (request.options && typeof request.options === 'object' ? request.options.pick : undefined);
        if (rawPick === undefined || rawPick === null || rawPick === '') pick = 'all';
        else if (Array.isArray(rawPick)) pick = rawPick.map(String);
        else pick = String(rawPick);
      } else {
        pick = null;
      }
      only = null;
      emitStart({ workspaceId: workspace.id ?? null, workspaceName: run.workspaceName, workspacePath: workspace.path, total });
    }

    // ---------- 4) 分支 token（仅单个选中的 ZIP 会话） ----------
    const branchToken = await resolveBranchToken(options, {
      kind: allRows[0]?.requiresPick === true || /\.zip$/i.test(files[0] ?? '') ? 'zip' : 'json',
      files,
      selectedRows,
    });
    const branch = branchToken ?? (options.branch !== undefined && selectedRows.length > 1 ? null : options.branch ?? null);

    // ---------- 5) hostWriter + runImport ----------
    hostWriter = createHostWriter(ctx, workspace, {
      signal: runSignal,
      maxTitleBytes: cfg.maxTitleBytes,
      verifyTitlePollMs: cfg.verifyTitlePollMs,
      sleep: deps.sleep,
      logger,
    });
    const runImportFn = deps.runImport ?? (await loadDshImport()).runImport;
    if (typeof runImportFn !== 'function') {
      return { outcome: failureOutcome(EC.HOST_UNAVAILABLE, 'dsh-import.mjs 没有导出 runImport'), started, busy: false };
    }
    const runOptions = {
      files,
      workspacePath: workspace.path,
      dryRun: request.dryRun === true,
      register: true,
      insideHost: true,
      hostWriter,
      signal: runSignal,
      shouldStop: () => run.stopRequested === true,
      stopMode: () => run.stopMode,
      onProgress: onProgressEvent,
      ...(options.thinking !== undefined ? { thinking: options.thinking } : {}),
      ...(options.keepAll !== undefined ? { keepAll: options.keepAll } : {}),
      ...(options.keepInterrupted !== undefined ? { keepInterrupted: options.keepInterrupted } : {}),
      ...(options.textOnly !== undefined ? { textOnly: options.textOnly } : {}),
      ...(options.allowDuplicate !== undefined ? { allowDuplicate: options.allowDuplicate } : {}),
      ...(options.dedupe !== undefined ? { dedupe: options.dedupe } : {}),
      ...(options.tail !== undefined ? { tail: options.tail } : {}),
      ...(options.fromMatch !== undefined ? { fromMatch: options.fromMatch } : {}),
      ...(options.fromIndex !== undefined ? { fromIndex: options.fromIndex } : {}),
      ...(options.noSidecar !== undefined ? { noSidecar: options.noSidecar } : {}),
      ...(options.sidecarDir !== undefined ? { sidecarDir: options.sidecarDir } : {}),
      only,
      pick,
      ...(branch !== null && branch !== undefined && branch !== '' ? { branch } : {}),
    };

    try {
      const result = await runImportFn(runOptions);
      const resultDryRun = request.dryRun === true || result?.dryRun === true;
      let hostState = hostWriter.getState();
      const stoppedFlag = result?.stopped === true;
      const stopKeep = stoppedFlag && result?.discarded !== true;
      const stopDiscard = result?.discarded === true || (run.stopRequested && run.stopMode === 'discard');
      if (stopDiscard) {
        // 确保所有 attempted 都被 detach + archive（幂等；runImport 可能已调用过 discardSession）
        await hostWriter.discardAll().catch((error) => logger.warn?.(`dsh-deepseek-import: discardAll failed: ${errorText(error)}`));
        hostState = hostWriter.getState();
        emitStopped('discard');
        const outcome = buildDiscardOutcome({ hostState, rolledBack: result?.rolledBack });
        return { outcome, result, workspace, hostState, usedHostChain: true, started, busy: false, stopped: 'discard' };
      }
      const { created, skipped } = normalizeCreatedSkipped({ result, hostState, selectedRows, allRows });
      flushItemsFromResult(created, skipped);
      if (stopKeep) emitStopped('keep');
      const workspaceValue = {
        workspaceId: workspace.id ?? null,
        workspacePath: workspace.path ?? null,
        workspaceName: workspace.title ?? (workspace.path ? path.basename(workspace.path) : null),
      };
      const value = {
        ...workspaceValue,
        conversationCount: total,
        sessionIds: created.map((item) => item.sessionId),
        created,
        skipped,
        ...(stopKeep ? { stopped: 'keep' } : {}),
        ...(hostState.orphans.length ? { orphans: [...hostState.orphans] } : {}),
        ...(Array.isArray(result?.alreadyImported) && result.alreadyImported.length ? { alreadyImported: result.alreadyImported } : {}),
        ...(resultDryRun ? { dryRun: true } : {}),
        ...(result?.planned !== undefined ? { planned: result.planned } : {}),
        ...(result?.estimate !== undefined ? { estimate: result.estimate } : {}),
        ...(result?.attachments !== undefined ? { attachments: result.attachments } : {}),
        ...(result?.ledger !== undefined ? { ledger: result.ledger } : {}),
        ...(Array.isArray(result?.warnings) ? { warnings: result.warnings } : {}),
      };
      return {
        outcome: successOutcome(value),
        result,
        workspace,
        hostState,
        usedHostChain: true,
        started,
        busy: false,
        ...(stopKeep ? { stopped: 'keep' } : {}),
      };
    } catch (error) {
      let hostState = hostWriter.getState();
      const abortLike = isAbortLike(error, runSignal) || runSignal.aborted;
      if (run.stopRequested && run.stopMode === 'discard') {
        await hostWriter.discardAll().catch((discardError) => logger.warn?.(`dsh-deepseek-import: discardAll failed: ${errorText(discardError)}`));
        hostState = hostWriter.getState();
        emitStopped('discard');
        return { outcome: buildDiscardOutcome({ hostState }), result: null, workspace, hostState, usedHostChain: true, started, busy: false, stopped: 'discard', error };
      }
      if (abortLike) {
        // 客户端断开 / 卸载 / keep 停止：保留已完成会话，在写的会话已被 signal 中止
        const keepOutcome = buildKeepAbortOutcome({ hostState, workspace, selectedRows, allRows, total });
        if (run.stopRequested && run.stopMode === 'keep') emitStopped('keep');
        return { outcome: keepOutcome, result: null, workspace, hostState, usedHostChain: true, started, busy: false, stopped: 'keep', error };
      }
      // 失败前可能已经有完成的会话：不丢 created，错误 outcome 里不带 created（按协议）；但
      // 兜底把已完成项发成 item，便于 UI 知道哪些已经写进去了
      if (hostState.created.length) {
        const { created, skipped } = normalizeCreatedSkipped({ result: null, hostState, selectedRows, allRows });
        flushItemsFromResult(created, skipped);
      }
      return { outcome: outcomeFromError(error), result: null, workspace, hostState, usedHostChain: true, started, busy: false, error };
    }
  } catch (error) {
    // 编排层自身意外错误：转成 outcome，避免把流打断
    logger.error?.(`dsh-deepseek-import: import orchestration failed: ${errorText(error)}`);
    return { outcome: outcomeFromError(error), started, busy: false, error };
  } finally {
    try {
      if (stagedFile && staging && typeof staging.removeFile === 'function') await staging.removeFile(stagedFile);
    } catch {
      /* 清理失败不影响结果 */
    }
    // 若 token 在失败前已 peek 但未 consume：保留 token 供重试；若 consume 后失败，文件已删
    void tokenConsumed;
    try {
      controller.release(run);
    } catch {
      /* 忽略 */
    }
  }
}

/** 供 index.js / 测试复用：把工具结果映射成旧工具输出 schema（ok/created/workspace/message/errorCode） */
export function mapOutcomeToToolResult(outcome, context = {}) {
  const workspaceFallback = typeof context.workspace === 'string' ? context.workspace : '';
  if (outcome?.ok === true) {
    const value = outcome.value ?? {};
    const created = Array.isArray(value.created) ? value.created : [];
    const skipped = Array.isArray(value.skipped) ? value.skipped : [];
    const createdIds = created.map((item) => (typeof item === 'string' ? item : item.sessionId)).filter(Boolean);
    return {
      ok: createdIds.length > 0 || value.dryRun === true,
      created: createdIds,
      workspace: value.workspacePath ?? value.workspaceId ?? workspaceFallback,
      message: '',
      ...(value.dryRun === true ? { dryRun: true } : {}),
      skippedCount: skipped.length,
      stopped: value.stopped ?? null,
    };
  }
  const error = outcome?.error ?? { reason: 'internal-error', message: 'unknown error' };
  return {
    ok: false,
    created: [],
    workspace: workspaceFallback,
    message: `导入失败 [${error.reason}]：${error.message}`,
    errorCode: error.reason,
  };
}
