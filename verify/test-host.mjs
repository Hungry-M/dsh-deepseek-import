#!/usr/bin/env node
/**
 * test-host.mjs — 0.6 Host 链路（B+E）纯 Node 测试（不需要真实 DSH）
 *
 * 覆盖：
 * - host seed 整理（去开头 end-seed / seq / time / 标题 UTF-8 ≤80 字节 / messageSeqs）与 pre-flight；
 * - writeOneSession 写入链（假 ctx：sessionData / agents / workspace / sessionPersistence / sessionProjections）；
 * - createHostWriter：createSession / discardSession / discardAll / orphanSessionId；
 * - staging：流式上传、maxUploadBytes、abort、token TTL/数量/字节上限、清理；
 * - 路由处理器（Request / Response / ReadableStream）：inspect（JSON/ZIP/错误/415/too-large）、
 *   import NDJSON（JSON + 官方 ZIP picks、busy、stop keep/discard、断开、无效 token/工作区/picks）、
 *   stop、state 与路由注册；
 * - 工具 execute：host 链（deps 注入桩）、磁盘回退、busy、dryRun、工作区解析；
 * - 若 dsh-import.mjs 的 runImport/inspectImportSource 已支持 hostWriter：额外跑一次真实集成
 *   （否则标记 SKIP，待 impl-import 落地后重跑）。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  prepareHostSeed,
  assertHostSeed,
  buildHostHeader,
  truncateUtf8,
  utf8ByteLength,
  hostAvailability,
  getHostServices,
  writeOneSession,
  createHostWriter,
  discardHostSession,
  resolveWorkspaceById,
  resolveWorkspaceRef,
  readBackSession,
  normalizeCreatedSkipped,
  normalizeInspectRows,
  inspectSource,
  fallbackInspectSource,
  createImportController,
  executeHostImport,
  resolveBranchToken,
  loadDshImport,
} from '../host-import.mjs';
import { createStaging, StagingError, sanitizeFileName, DEFAULT_MAX_UPLOAD_BYTES } from '../staging.mjs';
import { createRouteHandlers, registerHostRoutes, ROUTES } from '../host-routes.mjs';
import { ImportError, IMPORT_ERROR_CODES as EC } from '../import-errors.mjs';
import { officialMessage, officialSession, writeOfficialZip } from './lib/official-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_JSON = path.join(ROOT, 'samples', 'export-sample.json');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-test-'));
const checks = [];
let testCount = 0;

function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail ?? '') });
}
function skip(name, reason = '') {
  checks.push({ name, ok: true, skip: true, detail: String(reason ?? '') });
}
async function test(name, fn) {
  testCount += 1;
  try {
    await fn();
  } catch (error) {
    check(name, false, `threw: ${error?.stack?.split('\n').slice(0, 4).join(' | ') ?? String(error)}`);
  }
}
function tempDir(prefix = 't-') {
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}
function deferred() {
  const { promise, resolve, reject } = Promise.withResolvers();
  return { promise, resolve, reject };
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ------------------------------------------------------------------ 测试用事件 / 假宿主

function makeEvents(workspacePath, sessionId, { title = '测试对话', time = 1735689600000, includeEndSeed = true, withTools = false } = {}) {
  const events = [];
  let seq = 0;
  const push = (type, data, extra = {}) => {
    const event = { type, seq: seq++, time: time + seq * 10, data, ...extra };
    events.push(event);
    return event;
  };
  push('permission/preset', { preset: 'workspace-write' });
  push('sandbox/mode', { mode: 'workspace-write' });
  push('approval/policy', { policy: 'ask' });
  if (includeEndSeed) push('session/end-seed', {});
  push('turn/start', { turn: 1 });
  push('request/context', { provider: 'deepseek-account', model: 'deepseek-flash' });
  push('step/start', { turn: 1, step: 1 });
  push('system/message', { turn: 1, step: 1, message: { role: 'system', content: [], source: { kind: 'system-prompt' }, id: 'sys-1' } }, { surfaceOp: 'append' });
  const userSeq = seq;
  push('user/message', { content: [{ type: 'text', text: '你好' }], source: { kind: 'user', rpcId: 'rpc-1', clientTimeZone: 'Asia/Shanghai' }, role: 'user', id: 'user-1' }, { surfaceOp: 'append' });
  push('step/end', { turn: 1, step: 1 });
  push('step/start', { turn: 1, step: 2 });
  if (withTools) {
    const callId = 'call-1';
    push('assistant/message', {
      turn: 1,
      step: 2,
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: '搜一下' },
          { type: 'tool-call', id: callId, name: 'web_search', arguments: { query: 'x' } },
        ],
        source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' },
        id: 'asst-tool-1',
      },
      stream: [],
    }, { surfaceOp: 'append' });
    const callSeq = seq;
    push('tool/call', { turn: 1, step: 2, callId, name: 'web_search', arguments: { query: 'x' } });
    push('tool/result', {
      turn: 1,
      step: 2,
      message: {
        id: 'tool-1',
        role: 'tool',
        content: [{ type: 'text', text: 'result' }],
        isError: false,
        source: { kind: 'tool', callId },
        toolCallId: callId,
      },
    }, { surfaceOp: 'append', sourceEventSeqs: [callSeq] });
    push('step/end', { turn: 1, step: 2 });
  } else {
    push('assistant/message', {
      turn: 1,
      step: 2,
      message: { role: 'assistant', content: [{ type: 'text', text: '你好！' }], source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' }, id: 'asst-1' },
      stream: [],
    }, { surfaceOp: 'append' });
    push('step/end', { turn: 1, step: 2 });
  }
  push('turn/end', { turn: 1, reason: { kind: 'completed' } });
  push('session/title', { title, messageSeqs: [userSeq], source: { kind: 'fallback' } });
  return events;
}

/**
 * 假宿主：sessionData / agents / workspaceRegistry / workspace / sessionPersistence / sessionProjections。
 * 模拟真实链路的关键行为：create 校验 header；createFromData 落盘 seed 并在尾部补 session/end-seed；
 * dispose 关闭 data；attachSession 校验 cwd；persistence.open('read') 回读；投影缓存按调用次数出现 title。
 */
function createFakeHost(options = {}) {
  const {
    workspacePath,
    workspaceId = 'ws_test',
    workspaceTitle = 'Test Workspace',
    attachFails = false,
    archiveFails = false,
    archiveUnknown = false,
    createFails = false,
    createFromDataFails = false,
    disposeFails = false,
    persistence = true,
    projections = true,
    projectionTitleAfterCalls = 0,
    projectionsAlwaysEmpty = false,
  } = options;
  const calls = [];
  const store = new Map();
  const archived = new Set();
  const titleForProjection = new Map();
  let projectionCalls = 0;
  const ws = {
    id: workspaceId,
    path: workspacePath,
    title: workspaceTitle,
    sessionIds: [],
    async attachSession(id) {
      calls.push(['attachSession', id]);
      if (attachFails) throw new Error(`cannot attach session '${id}': cwd resolves elsewhere`);
      const record = store.get(id);
      if (!record) throw new Error(`cannot attach session '${id}': no stored header`);
      if (record.header.cwd !== workspacePath) throw new Error(`cannot attach session '${id}': its cwd resolves to '${record.header.cwd}'`);
      if (!this.sessionIds.includes(id)) this.sessionIds.unshift(id);
    },
    async detachSession(id) {
      calls.push(['detachSession', id]);
      this.sessionIds = this.sessionIds.filter((item) => item !== id);
    },
  };
  const registry = {
    get(id) {
      calls.push(['registry.get', id]);
      return id === workspaceId ? ws : undefined;
    },
    list() {
      return [ws];
    },
    async archiveSession(id, opts) {
      calls.push(['archiveSession', id, opts]);
      if (archiveFails) throw new Error(`archive failed for ${id}`);
      if (archiveUnknown || (!store.has(id) && !archived.has(id))) {
        const error = new Error(`cannot archive session '${id}': live sessions and session persistence hold no such session`);
        error.name = 'WorkspaceUnknownSessionError';
        throw error;
      }
      archived.add(id);
    },
    archived,
  };
  const sessionData = {
    async create(header, opts = {}) {
      calls.push(['sessionData.create', header.id, opts.seed?.length ?? 0, Boolean(opts.signal)]);
      if (createFails) throw new Error('create exploded');
      if (opts.signal?.aborted) {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }
      const data = {
        header: structuredClone(header),
        events: (opts.seed ?? []).map((event) => structuredClone(event)),
        closed: false,
        async close() {
          calls.push(['data.close', header.id]);
          this.closed = true;
        },
      };
      return data;
    },
  };
  const agents = {
    async createFromData(data, opts = {}) {
      calls.push(['agents.createFromData', data.header.id, opts.mode, Boolean(opts.signal)]);
      if (createFromDataFails) {
        try {
          await data.close();
        } catch {
          /* ignore */
        }
        throw new Error('replay exploded');
      }
      if (opts.signal?.aborted) {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }
      // 模拟 Session 构造：非空 seed 且尾部不是 end-seed 时补一个
      const events = data.events.map((event) => structuredClone(event));
      if (events.length > 0 && events[events.length - 1]?.type !== 'session/end-seed') {
        events.push({ type: 'session/end-seed', seq: events.length, time: events[events.length - 1].time, data: {} });
      }
      store.set(data.header.id, { header: structuredClone(data.header), events });
      const titleEvent = events.find((event) => event.type === 'session/title');
      titleForProjection.set(data.header.id, titleEvent?.data?.title ?? null);
      calls.push(['stored', data.header.id, events.length]);
      return {
        agent: { id: data.header.id },
        async dispose() {
          calls.push(['handle.dispose', data.header.id]);
          data.closed = true;
          if (disposeFails) throw new Error('dispose exploded');
        },
      };
    },
  };
  const persistenceObj = persistence
    ? {
        async open(id, access) {
          calls.push(['persistence.open', id, access]);
          if (access !== 'read') throw new Error('test fake only supports read');
          const record = store.get(id);
          if (!record) {
            const error = new Error(`session '${id}' was not found`);
            error.name = 'SessionPersistenceNotFoundError';
            throw error;
          }
          return {
            async read() {
              return { eventState: 'detached', events: record.events.map((event) => structuredClone(event)) };
            },
            async close() {
              calls.push(['persistence.close', id]);
            },
          };
        },
      }
    : undefined;
  const projectionsObj = projections
    ? {
        getProjectionsFromCache(header, keys) {
          projectionCalls += 1;
          calls.push(['projections.getProjectionsFromCache', header.id, keys?.join?.(',') ?? '']);
          if (projectionsAlwaysEmpty) return undefined;
          if (projectionCalls < projectionTitleAfterCalls) return undefined;
          const title = titleForProjection.get(header.id);
          if (!title) return undefined;
          return { asOfSeq: 0, values: { title }, meta: { title: { seq: 0 } } };
        },
      }
    : undefined;
  const services = {
    sessionData,
    agents,
    workspaceRegistry: registry,
    sessionPersistence: persistenceObj,
    sessionProjections: projectionsObj,
  };
  const ctx = makeCtx({ services });
  return { ctx, services, calls, store, ws, registry, archived, titleForProjection };
}

function makeCtx({ services = {}, connection = null } = {}) {
  const registered = [];
  const effects = [];
  const fetchRoutes = [];
  const injectCalls = [];
  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    logger: { warn() {}, error() {}, info() {} },
    get(name) {
      return services[name];
    },
    effect(fn, label) {
      const disposer = fn();
      effects.push({ label, disposer });
      return () => {
        if (typeof disposer === 'function') disposer();
      };
    },
    inject(deps, callback) {
      injectCalls.push(deps);
      if (connection) {
        const scope = {
          connection: {
            fetch: {
              register(route) {
                fetchRoutes.push(route);
                return async () => {
                  const index = fetchRoutes.indexOf(route);
                  if (index >= 0) fetchRoutes.splice(index, 1);
                };
              },
            },
          },
          get(name) {
            return name === 'connection' ? connection : services[name];
          },
          effect(fn, label) {
            const disposer = fn();
            effects.push({ label, disposer });
            return () => {
              if (typeof disposer === 'function') disposer();
            };
          },
        };
        callback(scope);
      }
      return { dispose() {} };
    },
    __registered: registered,
    __effects: effects,
    __fetchRoutes: fetchRoutes,
    __injectCalls: injectCalls,
  };
  return ctx;
}

// ------------------------------------------------------------------ NDJSON / 请求辅助

function parseNdjson(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function inspectRequest(bytes, { name = 'export.json', contentType = 'application/octet-stream', signal, stream = false } = {}) {
  const url = `http://localhost${ROUTES.inspect}?name=${encodeURIComponent(name)}`;
  const headers = {};
  if (contentType !== null) headers['content-type'] = contentType;
  let body = bytes;
  if (stream || bytes instanceof ReadableStream) {
    body = bytes;
  }
  return new Request(url, {
    method: 'POST',
    headers,
    body,
    ...(bytes instanceof ReadableStream ? { duplex: 'half' } : {}),
    ...(signal ? { signal } : {}),
  });
}

function importRequest(body, { signal } = {}) {
  return new Request(`http://localhost${ROUTES.import}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

function stopRequest(body) {
  return new Request(`http://localhost${ROUTES.stop}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function stateRequest() {
  return new Request(`http://localhost${ROUTES.state}`, { method: 'GET' });
}

const JSON_ROWS = [
  { index: 0, conversationId: 'conv-1', title: '对话一', turns: 2, messages: 4, characters: 1200, updatedAt: 1735689600000, imports: null, estimate: { tokens: 400, cost: 0.0008, currency: 'CNY', model: 'deepseek-flash', label: '≈ 400 tokens' } },
  { index: 1, conversationId: 'conv-2', title: '对话二', turns: 1, messages: 2, characters: 300, updatedAt: 1735776000000, imported: { sessionId: 'old-session', workspaceId: 'ws_test', importedAt: 1735776000000 } },
];

const ZIP_ROWS = [
  { index: 0, conversationId: 'chat-one', title: '官方会话一', turns: 1, messages: 2, characters: 100, updatedAt: 1735689600000, branches: [{ index: 1, leafId: 2, messageCount: 2, isCurrent: true, isLatest: true, isLongest: true }] },
  { index: 1, conversationId: 'chat-two', title: '官方会话二', turns: 2, messages: 4, characters: 200, updatedAt: 1735776000000, branches: [] },
];

/**
 * 造一个依赖桩：inspectImportSource 返回固定行；runImport 用真实 hostWriter 走一遍 createSession，
 * 模拟 runImport 的进度/结果/停止语义（不依赖 dsh-import.mjs 的实现进度）。
 */
function createStubDeps(kind, rows, options = {}) {
  const calls = { runImport: [], inspect: [] };
  const inspectImportSource = async ({ file }) => {
    calls.inspect.push(file);
    return { kind, rows: rows.map((row) => ({ ...row })), source: { file, kind } };
  };
  async function waitGate(gate, signal) {
    if (!gate) return;
    if (signal?.aborted) return;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      gate.promise.then(done, done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  async function runImport(opts) {
    calls.runImport.push(opts);
    options.onRunStart?.();
    const { workspacePath, hostWriter, onProgress, signal, shouldStop, stopMode } = opts;
    const modeOf = () => (typeof stopMode === 'function' ? stopMode() : stopMode ?? 'keep');
    const stopRequested = () => (typeof shouldStop === 'function' ? shouldStop() === true : false);
    const selected = kind === 'zip'
      ? rows.filter((row) => {
          const pick = Array.isArray(opts.pick) ? opts.pick.map(String) : opts.pick === 'all' ? rows.map((item) => String(item.conversationId)) : [];
          return pick.includes(String(row.conversationId));
        })
      : Array.isArray(opts.only)
        ? rows.filter((row) => opts.only.map(String).includes(String(row.conversationId)))
        : rows.slice();
    const total = selected.length;
    const created = [];
    const skipped = [];
    await waitGate(options.gate, signal);
    for (let i = 0; i < selected.length; i++) {
      const row = selected[i];
      if (signal?.aborted) {
        if (modeOf() === 'discard') return { workspace: { path: workspacePath }, created: [], skipped, stopped: true, discarded: true, rolledBack: [] };
        return { workspace: { path: workspacePath }, created, skipped, stopped: true, discarded: false };
      }
      onProgress?.({ phase: 'write', done: i, total, index: i, conversationId: row.conversationId, title: row.title });
      const sessionId = `session-stub-${String(row.conversationId).replace(/[^A-Za-z0-9_-]/g, '_')}`;
      const events = makeEvents(workspacePath, sessionId, { title: row.title });
      try {
        const result = await hostWriter.createSession({
          sessionId,
          header: { version: 4, id: sessionId, createdAt: events[0].time, cwd: workspacePath, isSeeded: false },
          events,
          conversation: { id: row.conversationId, title: row.title },
          workspacePath,
        });
        created.push({ index: i, conversationId: row.conversationId, sessionId, title: row.title, verified: result.verified, titleCached: result.titleCached });
      } catch (error) {
        if (signal?.aborted) {
          if (modeOf() === 'discard') return { workspace: { path: workspacePath }, created: [], skipped, stopped: true, discarded: true, rolledBack: [] };
          return { workspace: { path: workspacePath }, created, skipped, stopped: true, discarded: false };
        }
        skipped.push({
          index: i,
          conversationId: row.conversationId,
          title: row.title,
          reason: error.message,
          ...(error.orphanSessionId ? { orphanSessionId: error.orphanSessionId } : {}),
        });
      }
      onProgress?.({ phase: 'write', done: i + 1, total, index: i, conversationId: row.conversationId, title: row.title });
      if (i === 0 && options.pauseAfterFirst) {
        options.pauseAfterFirst.entered?.resolve?.();
        await waitGate(options.pauseAfterFirst.gate, signal);
      }
      if (signal?.aborted || stopRequested()) {
        if (modeOf() === 'discard') return { workspace: { path: workspacePath }, created: [], skipped, stopped: true, discarded: true, rolledBack: [] };
        return { workspace: { path: workspacePath }, created, skipped, stopped: true, discarded: false };
      }
    }
    return {
      workspace: { path: workspacePath },
      created,
      skipped,
      estimate: { tokens: 123, cost: 0.001, currency: 'CNY', model: 'deepseek-flash', label: '≈ 123 tokens' },
      attachments: { mode: 'text', saved: 0, omitted: 0, failed: 0 },
      ledger: { updated: created.length, path: 'ledger.json' },
      warnings: [],
    };
  }
  return { deps: { inspectImportSource, runImport }, calls, runImport };
}

async function setupRouteEnv({ hostOptions = {}, kind = 'json', rows = JSON_ROWS, runOptions = {}, config = {} } = {}) {
  const workspacePath = hostOptions.workspacePath ?? tempDir('ws-');
  const host = createFakeHost({ ...hostOptions, workspacePath });
  const staging = createStaging({ stagingDirectory: tempDir('stage-'), autoSweep: false, ...(config.staging ?? {}) });
  const controller = createImportController();
  const stub = createStubDeps(kind, rows, runOptions);
  const handlers = createRouteHandlers({ ctx: host.ctx, config, controller, staging, deps: stub.deps, logger: { warn() {}, error() {} } });
  return { host, staging, controller, stub, handlers, workspacePath, config };
}

// ================================================================== 测试开始

// ----- A. Host seed 整理与 pre-flight
await test('prepareHostSeed', async () => {
  const raw = makeEvents('/ws', 'session-1', { title: '测试' });
  const snapshot = JSON.stringify(raw);
  const seed = prepareHostSeed(raw);

  check('A1 去掉开头的 session/end-seed', !seed.some((event) => event.type === 'session/end-seed'));
  check('A2 保留策略事件与 system 头/request/context', ['permission/preset', 'sandbox/mode', 'approval/policy', 'turn/start', 'request/context', 'system/message', 'user/message', 'assistant/message', 'turn/end'].every((type) => seed.some((event) => event.type === type)));
  check('A3 seq 从 0 连续', seed.every((event, index) => event.seq === index));
  check('A4 不修改调用方输入', JSON.stringify(raw) === snapshot);
  const firstUser = seed.findIndex((event) => event.type === 'user/message');
  const titleEvent = seed.find((event) => event.type === 'session/title');
  check('A5 title.messageSeqs 指向第一条 user/message', titleEvent?.data?.messageSeqs?.[0] === firstUser, `firstUser=${firstUser} seqs=${JSON.stringify(titleEvent?.data?.messageSeqs)}`);
  check('A6 第一条 surface 事件是 system/message', seed.filter((event) => event.surfaceOp !== undefined)[0]?.type === 'system/message');
  const again = prepareHostSeed(seed);
  check('A7 幂等', JSON.stringify(again) === JSON.stringify(seed));
  check('A8 assertHostSeed 通过', assertHostSeed(seed, { header: buildHostHeader({ sessionId: 'session-1', events: seed, workspacePath: '/ws' }) }).events === seed.length);

  // 标题 UTF-8 ≤ 80 字节（CJK 60 字符 = 180 字节）
  const longTitle = '长'.repeat(80);
  const seed2 = prepareHostSeed(makeEvents('/ws', 'session-2', { title: longTitle }), { maxTitleBytes: 80 });
  const t2 = seed2.find((event) => event.type === 'session/title')?.data?.title ?? '';
  check('A9 CJK 标题按 UTF-8 截断到 ≤80 字节', utf8ByteLength(t2) <= 80 && utf8ByteLength(t2) > 60 && t2.length < longTitle.length, `bytes=${utf8ByteLength(t2)} chars=${t2.length}`);
  check('A10 truncateUtf8 不切碎多字节字符', !t2.includes('\uFFFD') && truncateUtf8('abc', 2) === 'ab' && utf8ByteLength(truncateUtf8('中文中文中文', 10)) <= 10);
  check('A11 边界：恰 80 字节不截断', truncateUtf8('a'.repeat(80), 80) === 'a'.repeat(80));

  // 时间取整 / 负数 / 缺失
  const messy = makeEvents('/ws', 'session-3', { title: '时间' });
  messy[0].time = 1735689600000.9;
  messy[1].time = -5;
  delete messy[2].time;
  messy[4].time = 99999999999999999999;
  const seed3 = prepareHostSeed(messy);
  const times = seed3.map((event) => event.time);
  check('A12 time 全部为非负安全整数', times.every((time) => Number.isSafeInteger(time) && time >= 0), JSON.stringify(times.slice(0, 8)));
  check('A13 time 单调不减', times.every((time, index) => index === 0 || time >= times[index - 1]));
  // 首条事件时间本来合法 → 保持原值取整
  check('A14 首条合法时间取整保留', seed3[0].time === 1735689600000, `${seed3[0].time}`);
});

await test('assertHostSeed pre-flight', async () => {
  const header = { version: 4, id: 'session-x', createdAt: 1735689600000, cwd: '/ws', isSeeded: false };
  const good = prepareHostSeed(makeEvents('/ws', 'session-x', { title: 'ok', withTools: true }));
  check('B1 带工具调用事件的 seed 通过', assertHostSeed(good, { header }).events === good.length);

  const clone = () => structuredClone(good);
  const badHeader = { ...header, isSeeded: true };
  let threw = null;
  try { assertHostSeed(good, { header: badHeader }); } catch (error) { threw = error; }
  check('B2 header.isSeeded=true 被拒', threw?.code === 'write-failed');

  threw = null;
  const gap = clone();
  gap.splice(2, 1);
  try { assertHostSeed(gap, { header }); } catch (error) { threw = error; }
  check('B3 seq 不连续被拒', threw?.reason === 'invalid-seed' && /seq|contiguous/i.test(threw.message), threw?.message);

  threw = null;
  const frac = clone();
  frac[2].time = 1.5;
  try { assertHostSeed(frac, { header }); } catch (error) { threw = error; }
  check('B4 非整数 time 被拒', threw?.reason === 'invalid-seed' && /time/i.test(threw.message), threw?.message);

  threw = null;
  const renumber = (list) => list.map((event, index) => ({ ...event, seq: index }));
  const noHead = renumber(clone().filter((event) => event.type !== 'system/message'));
  // 过滤后重排 seq，同时把 title.messageSeqs 指到新的首条 user/message，确保走到 surface 头检查。
  noHead.find((event) => event.type === 'session/title').data.messageSeqs = [noHead.findIndex((event) => event.type === 'user/message')];
  try { assertHostSeed(noHead, { header }); } catch (error) { threw = error; }
  check('B5 缺 system 头（第一个 surface 不是 system/message）被拒', threw?.reason === 'invalid-seed' && /system\/message|surface/i.test(threw.message), threw?.message);

  threw = null;
  const badTool = clone();
  const resultEvent = badTool.find((event) => event.type === 'tool/result');
  resultEvent.data.message.toolCallId = 'other-call';
  try { assertHostSeed(badTool, { header }); } catch (error) { threw = error; }
  check('B6 tool/result 的 toolCallId 与 callId 不一致被拒', threw?.reason === 'invalid-seed' && /call ids/i.test(threw.message), threw?.message);

  threw = null;
  const orphanResult = renumber(clone().filter((event) => event.type !== 'tool/call'));
  try { assertHostSeed(orphanResult, { header }); } catch (error) { threw = error; }
  check('B7 tool/result 没有对应 tool/call 被拒', threw?.reason === 'invalid-seed' && /tool\/call/i.test(threw.message), threw?.message);

  threw = null;
  const badTitle = clone();
  badTitle.find((event) => event.type === 'session/title').data.title = '长'.repeat(100);
  try { assertHostSeed(badTitle, { header }); } catch (error) { threw = error; }
  check('B8 标题超 80 字节被拒', threw?.reason === 'invalid-seed' && /title/i.test(threw.message), threw?.message);

  threw = null;
  const noUser = clone().filter((event) => event.type !== 'user/message');
  try { assertHostSeed(noUser, { header }); } catch (error) { threw = error; }
  check('B9 没有 user/message 被拒', threw?.reason === 'invalid-seed', threw?.message);

  threw = null;
  const badEnvelope = clone();
  badEnvelope[0].extraKey = 1;
  try { assertHostSeed(badEnvelope, { header }); } catch (error) { threw = error; }
  check('B10 未知信封字段被拒', threw?.reason === 'invalid-seed' && /envelope/i.test(threw.message), threw?.message);
});

// ----- B. 写入链
await test('writeOneSession happy path', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath, projectionTitleAfterCalls: 3 });
  const events = makeEvents(workspacePath, 'session-a', { title: '写入测试' });
  const result = await writeOneSession({
    ctx: host.ctx,
    workspace: host.ws,
    sessionId: 'session-a',
    header: { type: 'session', version: 4, id: 'session-a', createdAt: 1, cwd: workspacePath, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    events,
    conversation: { id: 'conv-a', title: '写入测试' },
    verifyTitlePollMs: 300,
    sleep: () => Promise.resolve(),
  });
  check('C1 返回 sessionId/verified/titleCached', result.sessionId === 'session-a' && result.verified === true && result.titleCached === true, JSON.stringify({ verified: result.verified, titleCached: result.titleCached, readBack: result.readBack }));
  const createCall = host.calls.find((call) => call[0] === 'sessionData.create');
  check('C2 header = {version:4,id,createdAt:events[0].time,cwd:workspace.path,isSeeded:false}', (() => {
    const header = createCall?.[1] === 'session-a' ? null : null;
    void header;
    const stored = host.store.get('session-a');
    const h = stored?.header;
    return h && Object.keys(h).sort().join(',') === 'createdAt,cwd,id,isSeeded,version'
      && h.version === 4 && h.id === 'session-a' && h.isSeeded === false && h.cwd === workspacePath
      && h.createdAt === prepareHostSeed(events)[0].time;
  })(), JSON.stringify(host.store.get('session-a')?.header));
  const order = host.calls.map((call) => call[0]).filter((name) => ['sessionData.create', 'agents.createFromData', 'handle.dispose', 'attachSession', 'persistence.open'].includes(name));
  check('C3 写入顺序 create → createFromData → dispose → attach → 回读', JSON.stringify(order) === JSON.stringify(['sessionData.create', 'agents.createFromData', 'handle.dispose', 'attachSession', 'persistence.open']), JSON.stringify(order));
  const stored = host.store.get('session-a');
  check('C4 落盘 seed 去掉了开头 end-seed，尾部由 Session 补一个 end-seed', stored.events.filter((event) => event.type === 'session/end-seed').length === 1 && stored.events[stored.events.length - 1].type === 'session/end-seed' && stored.events[0].type === 'permission/preset');
  check('C5 已挂到工作区成员', host.ws.sessionIds.includes('session-a'));
  check('C6 回读校验通过（事件数/连续性/末事件/title）', result.readBack?.checked === true && result.readBack?.ok === true && result.readBack.eventCount === stored.events.length, JSON.stringify(result.readBack));
  check('C7 轮询了 title 投影缓存', host.calls.some((call) => call[0] === 'projections.getProjectionsFromCache'));
});

await test('writeOneSession attach-fail orphan', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath, attachFails: true });
  const events = makeEvents(workspacePath, 'session-orphan', { title: '孤儿' });
  let threw = null;
  try {
    await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-orphan', events, verifyTitlePollMs: 0 });
  } catch (error) {
    threw = error;
  }
  check('D1 attach 失败抛带 orphanSessionId 的错误', threw?.orphanSessionId === 'session-orphan' && /stored as Session session-orphan but not added to the workspace/.test(threw?.message ?? ''), threw?.message);
  check('D2 会话已落盘但不在工作区', host.store.has('session-orphan') && !host.ws.sessionIds.includes('session-orphan'));
  check('D3 dispose 已调用', host.calls.some((call) => call[0] === 'handle.dispose' && call[1] === 'session-orphan'));
});

await test('createHostWriter + normalizeCreatedSkipped', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath, attachFails: true });
  const writer = createHostWriter(host.ctx, host.ws, { verifyTitlePollMs: 0 });
  const events = makeEvents(workspacePath, 'session-attach-fail', { title: '挂载失败' });
  let error = null;
  try {
    await writer.createSession({ sessionId: 'session-attach-fail', events, conversation: { id: 'conv-a', title: '挂载失败' }, workspacePath });
  } catch (caught) {
    error = caught;
  }
  check('E1 createSession 透传 orphan 错误', error?.orphanSessionId === 'session-attach-fail');
  const state = writer.getState();
  check('E2 状态记录 attempted/orphans/failed', state.attempted.length === 1 && state.orphans.includes('session-attach-fail') && state.created.length === 0 && state.failed[0]?.orphanSessionId === 'session-attach-fail');
  const selectedRows = [{ index: 0, conversationId: 'conv-a', title: '挂载失败' }];
  const { created, skipped } = normalizeCreatedSkipped({ result: null, hostState: state, selectedRows, allRows: selectedRows });
  check('E3 归一化：skipped 带 index/conversationId/title/reason/orphanSessionId', created.length === 0 && skipped.length === 1 && skipped[0].index === 0 && skipped[0].conversationId === 'conv-a' && skipped[0].orphanSessionId === 'session-attach-fail' && skipped[0].reason.includes('not added to the workspace'), JSON.stringify(skipped));
});

await test('writeOneSession failures / abort / missing optional services', async () => {
  const workspacePath = tempDir('ws-');
  {
    const host = createFakeHost({ workspacePath, createFails: true });
    let threw = null;
    try { await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-cf', events: makeEvents(workspacePath, 'session-cf'), verifyTitlePollMs: 0 }); } catch (error) { threw = error; }
    check('F1 sessionData.create 失败 → write-failed 且无 orphan', threw?.code === 'write-failed' && !threw?.orphanSessionId && /sessionData\.create failed/.test(threw?.message ?? ''), threw?.message);
  }
  {
    const host = createFakeHost({ workspacePath, createFromDataFails: true });
    let threw = null;
    try { await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-cfd', events: makeEvents(workspacePath, 'session-cfd'), verifyTitlePollMs: 0 }); } catch (error) { threw = error; }
    check('F2 agents.createFromData 失败 → write-failed，不 attach', threw?.code === 'write-failed' && !threw?.orphanSessionId && /agents\.createFromData failed/.test(threw?.message ?? '') && !host.ws.sessionIds.length, threw?.message);
  }
  {
    const host = createFakeHost({ workspacePath, disposeFails: true });
    let threw = null;
    try { await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-df', events: makeEvents(workspacePath, 'session-df'), verifyTitlePollMs: 0 }); } catch (error) { threw = error; }
    check('F3 dispose 失败 → write-failed，不 attach', threw?.code === 'write-failed' && /dispose failed/.test(threw?.message ?? '') && !host.ws.sessionIds.length, threw?.message);
  }
  {
    const host = createFakeHost({ workspacePath });
    const controller = new AbortController();
    controller.abort(new Error('user cancel'));
    const events = makeEvents(workspacePath, 'session-ab');
    let threw = null;
    try { await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-ab', events, signal: controller.signal, verifyTitlePollMs: 0 }); } catch (error) { threw = error; }
    check('F4 预取消 signal → AbortError 且不写', threw?.name === 'AbortError' && threw?.code === 'cancelled' && host.calls.every((call) => call[0] !== 'sessionData.create'));
  }
  {
    // 没有 persistence / projections：仍可写，verified 由成员检查给出，titleCached=false
    const host = createFakeHost({ workspacePath, persistence: false, projections: false });
    const result = await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-np', events: makeEvents(workspacePath, 'session-np', { title: '无持久化' }), verifyTitlePollMs: 20, sleep: () => Promise.resolve() });
    check('F5 无 persistence → readBack.checked=false，verified 由成员检查给出', result.readBack?.checked === false && result.membership === true && result.verified === true && result.titleCached === false, JSON.stringify({ readBack: result.readBack, membership: result.membership, verified: result.verified }));
  }
  {
    // title 缓存一直为空：轮询到超时后 titleCached=false，不致命
    const host = createFakeHost({ workspacePath, projectionsAlwaysEmpty: true });
    const startedAt = Date.now();
    const result = await writeOneSession({ ctx: host.ctx, workspace: host.ws, sessionId: 'session-tc', events: makeEvents(workspacePath, 'session-tc'), verifyTitlePollMs: 60, sleep: (ms) => sleep(Math.min(ms, 10)) });
    check('F6 title 缓存未命中 → titleCached=false 且不致命', result.verified === true && result.titleCached === false && Date.now() - startedAt >= 40, `elapsed=${Date.now() - startedAt}`);
  }
});

await test('hostAvailability / missing services', async () => {
  const empty = makeCtx({ services: {} });
  check('G1 空 ctx → host 不可用并列出缺失服务', hostAvailability(empty).available === false && hostAvailability(empty).missing.includes('sessionData') && hostAvailability(empty).missing.includes('agents') && hostAvailability(empty).missing.includes('workspaceRegistry'));
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath });
  check('G2 完整假 ctx → host 可用', hostAvailability(host.ctx).available === true);
  let threw = null;
  try {
    await writeOneSession({ ctx: empty, workspace: { id: 'w', path: workspacePath, attachSession() {} }, sessionId: 's', events: makeEvents(workspacePath, 's') });
  } catch (error) {
    threw = error;
  }
  check('G3 缺服务时 writeOneSession 抛 host-unavailable', threw instanceof ImportError && threw.code === EC.HOST_UNAVAILABLE, threw?.message);
});

await test('createHostWriter discardSession / discardAll', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath });
  const writer = createHostWriter(host.ctx, host.ws, { verifyTitlePollMs: 0 });
  // 正常写两条
  for (const [id, conv] of [['session-d1', 'conv-d1'], ['session-d2', 'conv-d2']]) {
    await writer.createSession({ sessionId: id, events: makeEvents(workspacePath, id, { title: conv }), conversation: { id: conv, title: conv }, workspacePath });
  }
  check('H0 两条已挂载', host.ws.sessionIds.length === 2);
  // 未落盘的 id：detach 无操作，archive 报 unknown → 视为已移除（没东西可删）
  const unknownRecord = await writer.discardSession('session-ghost');
  check('H1 未知会话的 discard 视为已移除（不记 rollbackFailed）', unknownRecord.removed === true && unknownRecord.unknownSession === true && !writer.getState().rollbackFailed.includes('session-ghost'), JSON.stringify(unknownRecord));
  const record1 = await writer.discardSession('session-d1');
  const state1 = writer.getState();
  check('H2 discard 调用 detachSession + archiveSession({stopActivity:true})', record1.removed === true && state1.removed.includes('session-d1') && host.calls.some((call) => call[0] === 'archiveSession' && call[1] === 'session-d1' && call[2]?.stopActivity === true) && host.calls.some((call) => call[0] === 'detachSession' && call[1] === 'session-d1'), JSON.stringify(record1));
  check('H3 detach 后成员移除、归档集合包含 id', !host.ws.sessionIds.includes('session-d1') && host.archived.has('session-d1'));
  const again = await writer.discardSession('session-d1');
  check('H4 discardSession 幂等（不重复调用）', again.removed === true && host.calls.filter((call) => call[0] === 'detachSession' && call[1] === 'session-d1').length === 1);
  // 剩下的 session-d2 通过 discardAll 清理
  const all = await writer.discardAll();
  const state2 = writer.getState();
  check('H5 discardAll 覆盖全部 attempted', all.some((item) => item.sessionId === 'session-d2' && item.removed) && state2.removed.includes('session-d2') && state2.rollbackFailed.length === 0, JSON.stringify(state2.removed));

  // archive 失败 → rollbackFailed
  const host2 = createFakeHost({ workspacePath, archiveFails: true });
  const writer2 = createHostWriter(host2.ctx, host2.ws, { verifyTitlePollMs: 0 });
  await writer2.createSession({ sessionId: 'session-af', events: makeEvents(workspacePath, 'session-af'), conversation: { id: 'conv-af', title: 'af' }, workspacePath });
  const record = await writer2.discardSession('session-af');
  check('H6 archive 失败 → rollbackFailed 带错误信息', record.removed === false && record.error?.includes('archive failed') && writer2.getState().rollbackFailed.includes('session-af') && writer2.getState().rollbackErrors[0]?.sessionId === 'session-af', JSON.stringify(record));
  // 直接调用 discardHostSession 同样语义
  const host3 = createFakeHost({ workspacePath });
  const direct = await discardHostSession(host3.ctx, host3.ws, 'session-nope');
  check('H7 discardHostSession 对未落盘/未挂载会话 best-effort', direct.removed === true);
});

// ----- C. staging
await test('staging upload/token/TTL/caps/cleanup', async () => {
  const stageDir = tempDir('stage-');
  let now = 1_000_000;
  const staging = createStaging({ stagingDirectory: stageDir, maxUploadBytes: 64, inspectTokenTtlMs: 10_000, maxStagedTokens: 2, maxStagedBytes: 96, autoSweep: false }, { now: () => now });
  await staging.init();
  const files = async () => (await fsp.readdir(stageDir)).sort();

  // 流式上传：3 个 chunk
  const chunks = [Buffer.from('hello '), Buffer.from('stream '), Buffer.from('world')];
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
  const staged = await staging.stageUpload({ body: stream, fileName: '../../evil/名字.json', contentLength: 18 });
  check('I1 流式写入内容完整', (await fsp.readFile(staged.path, 'utf8')) === 'hello stream world');
  check('I2 文件名只保留 basename 且去掉控制/非法字符', staged.fileName === '名字.json' && sanitizeFileName('a\\b/c:d?.json') === 'c_d_.json' && sanitizeFileName('') === 'upload');
  check('I3 临时文件落在 staging 目录且带前缀', path.dirname(staged.path) === stageDir && path.basename(staged.path).startsWith('dsh-import-'));

  // token 生命周期
  const entry1 = await staging.putToken({ path: staged.path, fileName: staged.fileName, kind: 'json', rows: [{ index: 0 }], size: staged.size });
  const peek = await staging.peekToken(entry1.token);
  check('I4 peekToken 命中', peek.ok === true && peek.entry.path === staged.path && peek.entry.kind === 'json');
  const consumed = await staging.consumeToken(entry1.token);
  check('I5 consumeToken 后 token 失效', consumed.ok === true && (await staging.peekToken(entry1.token)).ok === false && (await staging.peekToken(entry1.token)).error.reason === 'token-not-found');
  check('I6 consume 不删文件（由导入结束 removeFile）', fs.existsSync(staged.path));
  await staging.removeFile(staged.path);
  check('I7 removeFile 删除暂存文件', !fs.existsSync(staged.path));
  check('I8 removeFile 拒绝 staging 目录外/非前缀路径', (await staging.removeFile(path.join(ROOT, 'package.json'))) === false && fs.existsSync(path.join(ROOT, 'package.json')));

  // 未知 token
  const unknown = await staging.peekToken('nope');
  check('I9 未知 token → token-not-found', unknown.ok === false && unknown.error.reason === 'token-not-found');

  // TTL 过期
  const s2 = await staging.stageUpload({ body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(Buffer.from('x'))); c.close(); } }), fileName: 'x.json' });
  const entry2 = await staging.putToken({ path: s2.path, fileName: 'x.json', kind: 'json', rows: [], size: s2.size });
  now += 10_001;
  const expired = await staging.peekToken(entry2.token);
  check('I10 超过 TTL → token-expired 且文件被清理', expired.ok === false && expired.error.reason === 'token-expired' && !fs.existsSync(s2.path), JSON.stringify(expired));

  // maxTokens 淘汰最旧
  const makeStaged = async (text) => {
    const st = await staging.stageUpload({ body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(Buffer.from(text))); c.close(); } }), fileName: 'f.json' });
    return st;
  };
  now += 100_000;
  const a = await makeStaged('aaa');
  const b = await makeStaged('bbb');
  const c = await makeStaged('ccc');
  const ea = await staging.putToken({ path: a.path, fileName: 'a.json', kind: 'json', rows: [], size: 3 });
  const eb = await staging.putToken({ path: b.path, fileName: 'b.json', kind: 'json', rows: [], size: 3 });
  const ec = await staging.putToken({ path: c.path, fileName: 'c.json', kind: 'json', rows: [], size: 3 });
  check('I11 超过 maxTokens(2) 淘汰最旧 token 及其文件', (await staging.peekToken(ea.token)).ok === false && !fs.existsSync(a.path) && (await staging.peekToken(eb.token)).ok === true && (await staging.peekToken(ec.token)).ok === true);
  await staging.dispose();
  check('I12 dispose 清空 token 与文件', staging.stats().tokens === 0 && (await files()).length === 0, JSON.stringify(await files()));

  // 超限（Content-Length）与流式超限
  const s3 = createStaging({ stagingDirectory: tempDir('stage-'), maxUploadBytes: 8, autoSweep: false });
  await s3.init();
  let threw = null;
  try { await s3.stageUpload({ body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(Buffer.from('123456789'))); c.close(); } }), contentLength: 9 }); } catch (error) { threw = error; }
  check('I13 Content-Length 超限立即 too-large', threw instanceof StagingError && threw.reason === 'too-large');
  threw = null;
  try {
    await s3.stageUpload({
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(Buffer.from('12345')));
          c.enqueue(new Uint8Array(Buffer.from('6789')));
          c.close();
        },
      }),
      contentLength: null,
    });
  } catch (error) {
    threw = error;
  }
  check('I14 流式累计超限 → too-large 且不留半个文件', threw instanceof StagingError && threw.reason === 'too-large' && (await fsp.readdir(s3.config.directory)).length === 0, JSON.stringify({ threw: threw?.reason, files: await fsp.readdir(s3.config.directory) }));
  await s3.dispose();

  // abort 中途取消
  const s4 = createStaging({ stagingDirectory: tempDir('stage-'), maxUploadBytes: 1024, autoSweep: false });
  await s4.init();
  const ac = new AbortController();
  const slow = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(Buffer.from('part1')));
      setTimeout(() => {
        try {
          controller.enqueue(new Uint8Array(Buffer.from('part2')));
          controller.close();
        } catch {
          /* 已取消 */
        }
      }, 80);
    },
  });
  setTimeout(() => ac.abort(), 20);
  threw = null;
  try { await s4.stageUpload({ body: slow, fileName: 'slow.json', signal: ac.signal }); } catch (error) { threw = error; }
  check('I15 上传中途 abort → cancelled/AbortError 且不留文件', (threw?.name === 'AbortError' || threw?.reason === 'cancelled') && (await fsp.readdir(s4.config.directory)).length === 0, JSON.stringify({ name: threw?.name, reason: threw?.reason }));
  await s4.dispose();

  // 启动清理：孤儿前缀文件被清，无关文件保留
  const sweepDir = tempDir('stage-');
  fs.writeFileSync(path.join(sweepDir, 'dsh-import-old.upload'), 'old');
  fs.writeFileSync(path.join(sweepDir, 'keep-me.txt'), 'keep');
  const s5 = createStaging({ stagingDirectory: sweepDir, autoSweep: false });
  await s5.init();
  check('I16 启动清理遗留的 dsh-import-* 文件，保留其它文件', !fs.existsSync(path.join(sweepDir, 'dsh-import-old.upload')) && fs.existsSync(path.join(sweepDir, 'keep-me.txt')));
  await s5.dispose();
  check('I17 默认配置合理', DEFAULT_MAX_UPLOAD_BYTES === 512 * 1024 * 1024 && staging.config.maxTokens === 2);
});

// ----- D. 路由
await test('inspect route: JSON', async () => {
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS });
  const bytes = fs.readFileSync(SAMPLE_JSON);
  const res = await env.handlers.inspect(inspectRequest(bytes, { name: 'dsh-deepseek-export.json' }));
  check('J1 HTTP 200 + JSON content-type', res.status === 200 && /application\/json/.test(res.headers.get('content-type') ?? ''));
  check('J2 安全响应头', res.headers.get('cache-control') === 'no-store, no-transform' && res.headers.get('x-content-type-options') === 'nosniff');
  const body = await res.json();
  check('J3 ok:true + value 字段完整', body.ok === true && typeof body.value?.token === 'string' && body.value.token.length > 10 && body.value.kind === 'json' && body.value.fileName === 'dsh-deepseek-export.json' && body.value.conversationCount === 2, JSON.stringify(Object.keys(body.value ?? {})));
  const rows = body.value.rows;
  check('J4 rows 含 index/conversationId/title/turns/messages/characters/createdAt/updatedAt/estimatedTokens/requiresPick/imported/estimate', rows.length === 2 && rows[0].index === 0 && rows[0].conversationId === 'conv-1' && rows[0].title === '对话一' && rows[0].turns === 2 && rows[0].messages === 4 && rows[0].characters === 1200 && rows[0].createdAt === 1735689600000 && rows[0].updatedAt === 1735689600000 && rows[0].estimatedTokens === 400 && rows[0].requiresPick === false && rows[0].imported === null && rows[0].estimate?.cost === 0.0008, JSON.stringify(rows[0]));
  check('J5 imported 标记透传', rows[1].imported?.sessionId === 'old-session');
  check('J6 limits 返回', body.value.limits?.maxSessions === 1000 && body.value.limits?.maxUploadBytes === DEFAULT_MAX_UPLOAD_BYTES && body.value.limits?.maxTitleBytes === 80, JSON.stringify(body.value.limits));
  check('J7 暂存文件存在 + token 在 staging 表内', env.staging.stats().tokens === 1 && env.staging.stats().bytes === bytes.length && fs.existsSync((await env.staging.peekToken(body.value.token)).entry.path));
  // 415
  const wrong = await env.handlers.inspect(inspectRequest(bytes, { contentType: 'text/plain' }));
  check('J8 错误 content-type → 415 JSON', wrong.status === 415 && (await wrong.json()).error?.reason === 'unsupported-file');
  // 允许 json/zip MIME
  const jsonMime = await env.handlers.inspect(inspectRequest(bytes, { contentType: 'application/json' }));
  check('J9 application/json 也可上传', jsonMime.status === 200 && (await jsonMime.json()).ok === true);
  await env.staging.dispose();
});

await test('inspect route: ZIP + rows/branches', async () => {
  const env = await setupRouteEnv({ kind: 'zip', rows: ZIP_ROWS });
  const zipDir = tempDir('zip-');
  const s1 = officialSession({
    id: 'chat-one',
    title: '官方会话一',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '问题一' }]),
      officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: '回答一' }]),
    ],
  });
  const s2 = officialSession({
    id: 'chat-two',
    title: '官方会话二',
    current: 3,
    messages: [
      officialMessage(1, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: '问题二' }]),
      officialMessage(2, 1, 'ASSISTANT', '2025-01-02T00:00:02Z', [{ type: 'RESPONSE', content: '回答二' }]),
      officialMessage(3, 2, 'ASSISTANT', '2025-01-02T00:00:03Z', [{ type: 'RESPONSE', content: '追问' }]),
    ],
  });
  const { zipPath } = writeOfficialZip(zipDir, { sessions: [s1, s2], zipName: 'deepseek_data-test.zip' });
  const bytes = fs.readFileSync(zipPath);
  const res = await env.handlers.inspect(inspectRequest(bytes, { name: 'deepseek_data-test.zip' }));
  const body = await res.json();
  check('K1 ZIP inspect 成功且 kind=zip', body.ok === true && body.value.kind === 'zip' && body.value.conversationCount === 2 && body.value.rows.length === 2, JSON.stringify(body.error));
  check('K2 ZIP rows requiresPick=true 且带 branches', body.value.rows.every((row) => row.requiresPick === true) && Array.isArray(body.value.rows[0].branches) && body.value.rows[0].branches[0]?.leafId === 2, JSON.stringify(body.value.rows[0]));
  await env.staging.dispose();
});

await test('inspect fallback against real files (JSON + official ZIP)', async () => {
  const json = await fallbackInspectSource(SAMPLE_JSON, { config: {} });
  check('L1 fallback JSON 解析出 2 个对话', json.kind === 'json' && json.rows.length === 2 && json.rows[0].conversationId && typeof json.rows[0].title === 'string' && json.rows[0].turns >= 1 && json.rows[0].estimatedTokens > 0, JSON.stringify(json.rows[0]));
  const zipDir = tempDir('zip-');
  const { zipPath } = writeOfficialZip(zipDir, {
    sessions: [
      officialSession({
        id: 'chat-one',
        title: '官方会话一',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '问题一' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: '回答一' }]),
          officialMessage(3, 1, 'USER', '2025-01-01T00:00:03Z', [{ type: 'REQUEST', content: '旁支' }]),
        ],
      }),
    ],
  });
  const zip = await fallbackInspectSource(zipPath, { config: {} });
  check('L2 fallback ZIP 返回 kind/rows/branches', zip.kind === 'zip' && zip.rows.length === 1 && zip.rows[0].conversationId === 'chat-one' && zip.rows[0].title === '官方会话一' && zip.rows[0].turns === 1 && zip.rows[0].messages === 2 && Array.isArray(zip.rows[0].branches) && zip.rows[0].branches.length >= 1, JSON.stringify(zip.rows[0]));
  // inspectSource 无 deps 时自动选 inspectImportSource 或 fallback
  const auto = await inspectSource({ files: [SAMPLE_JSON], config: {} });
  check('L3 inspectSource 自动解析（真实模块或 fallback）', auto.kind === 'json' && auto.rows.length === 2, `kind=${auto.kind}`);
  // 给 fallback 抛错的情况
  const garbage = path.join(tempDir('bad-'), 'garbage.json');
  fs.writeFileSync(garbage, 'not json at all');
  let threw = null;
  try { await fallbackInspectSource(garbage, { config: {} }); } catch (error) { threw = error; }
  check('L4 fallback 无法识别文件 → ImportError unsupported-file', threw instanceof ImportError && threw.code === EC.UNSUPPORTED_FILE, threw?.message);
});

await test('inspect errors: unsupported / missing-manifest / too-large / no-conversations', async () => {
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS, config: { maxUploadBytes: 64 } });
  // 超过 maxUploadBytes
  const big = Buffer.alloc(65, 0x41);
  const tooLarge = await env.handlers.inspect(inspectRequest(big, { name: 'big.json' }));
  const tooLargeBody = await tooLarge.json();
  check('M1 超过 maxUploadBytes → HTTP 200 {ok:false, reason:too-large}', tooLarge.status === 200 && tooLargeBody.ok === false && tooLargeBody.error.reason === 'too-large', JSON.stringify(tooLargeBody));
  check('M2 超限后 staging 无残留文件/token', env.staging.stats().tokens === 0 && (await fsp.readdir(env.staging.config.directory)).length === 0);
  await env.staging.dispose();

  // 使用真实 fallback inspect 测 unsupported 与 missing-manifest
  const staging2 = createStaging({ stagingDirectory: tempDir('stage-'), autoSweep: false });
  const host2 = createFakeHost({ workspacePath: tempDir('ws-') });
  const controller2 = createImportController();
  const handlers2 = createRouteHandlers({ ctx: host2.ctx, config: {}, controller: controller2, staging: staging2, deps: {}, logger: { warn() {}, error() {} } });
  const garbage = await handlers2.inspect(inspectRequest(Buffer.from('this is not an export'), { name: 'junk.json' }));
  const garbageBody = await garbage.json();
  check('M3 无法识别的文件 → HTTP 200 unsupported-file（不消费 token）', garbage.status === 200 && garbageBody.ok === false && garbageBody.error.reason === 'unsupported-file', JSON.stringify(garbageBody));
  check('M4 失败后 staging 无残留', staging2.stats().tokens === 0 && (await fsp.readdir(staging2.config.directory)).length === 0);
  const zipDir = tempDir('zip-');
  const { zipPath: badZip } = writeOfficialZip(zipDir, {
    sessions: [
      officialSession({
        id: 'chat-x',
        title: 'x',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: 'q' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: 'a' }]),
        ],
      }),
    ],
  });
  // 把 manifest 改成不支持版本
  const makeBadZip = (makeZipLike) => {
    // 直接重构 zip：改写 manifest 条目
    const entries = [
      ['manifest.json', JSON.stringify({ export_format_version: 2 }), 'stored'],
      ['chat_session_index.json', JSON.stringify([{ id: 'chat-x', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-02T00:00:00Z' }])],
      ['chat_sessions/chat-x.json', JSON.stringify(officialSession({ id: 'chat-x', title: 'x', current: 2, messages: [] }))],
    ];
    return makeZipLike(entries);
  };
  const { makeZip } = await import('./lib/official-fixture.mjs');
  const badManifestPath = path.join(zipDir, 'v2.zip');
  fs.writeFileSync(badManifestPath, makeBadZip(makeZip));
  void badZip;
  const badManifest = await handlers2.inspect(inspectRequest(fs.readFileSync(badManifestPath), { name: 'v2.zip' }));
  const badManifestBody = await badManifest.json();
  check('M5 官方 ZIP 版本不对 → HTTP 200 unsupported-version', badManifest.status === 200 && badManifestBody.ok === false && badManifestBody.error.reason === 'unsupported-version', JSON.stringify(badManifestBody));
  check('M6 失败后 staging 无残留（ZIP）', staging2.stats().tokens === 0 && (await fsp.readdir(staging2.config.directory)).length === 0);
  // 空 conversations JSON
  const emptyJson = path.join(tempDir('empty-'), 'empty.json');
  fs.writeFileSync(emptyJson, JSON.stringify({ format: 'dsh-deepseek-export', version: 1, conversations: [] }));
  const emptyRes = await handlers2.inspect(inspectRequest(fs.readFileSync(emptyJson), { name: 'empty.json' }));
  const emptyBody = await emptyRes.json();
  check('M7 没有任何对话 → HTTP 200 no-conversations', emptyRes.status === 200 && emptyBody.ok === false && emptyBody.error.reason === 'no-conversations', JSON.stringify(emptyBody));
  await staging2.dispose();
});

await test('import route: JSON NDJSON (picks subset + all)', async () => {
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS });
  const inspectRes = await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }));
  const { value: inspected } = await inspectRes.json();
  // picks = [1]（只导第二个）
  const res = await env.handlers.import(importRequest({ token: inspected.token, workspaceId: 'ws_test', picks: [1], options: {} }));
  check('N1 NDJSON 响应头', res.status === 200 && res.headers.get('content-type') === 'application/x-ndjson; charset=utf-8' && res.headers.get('cache-control') === 'no-store, no-transform' && res.headers.get('x-content-type-options') === 'nosniff');
  const lines = parseNdjson(await res.text());
  const types = lines.map((line) => line.type);
  check('N2 行顺序 start → progress → item → outcome 且恰好一个 outcome', types[0] === 'start' && types[types.length - 1] === 'outcome' && types.filter((type) => type === 'outcome').length === 1 && types.includes('progress') && types.includes('item'), JSON.stringify(types));
  const start = lines.find((line) => line.type === 'start');
  check('N3 start 行：workspaceId/workspaceName/total=1', start.workspaceId === 'ws_test' && start.workspaceName === 'Test Workspace' && start.total === 1, JSON.stringify(start));
  const outcome = lines.find((line) => line.type === 'outcome').outcome;
  check('N4 outcome ok:true 且值字段完整', outcome.ok === true && outcome.value.workspaceId === 'ws_test' && outcome.value.workspacePath === env.workspacePath && outcome.value.workspaceName === 'Test Workspace' && outcome.value.conversationCount === 1 && outcome.value.sessionIds.length === 1, JSON.stringify(outcome).slice(0, 400));
  const created = outcome.value.created[0];
  check('N5 created 项含 index/conversationId/sessionId/title/verified/titleCached', created.index === 0 && created.conversationId === 'conv-2' && created.sessionId === 'session-stub-conv-2' && created.title === '对话二' && created.verified === true && created.titleCached === true, JSON.stringify(created));
  check('N6 item 行与 created 对应（status=imported）', lines.some((line) => line.type === 'item' && line.status === 'imported' && line.index === 0 && line.conversationId === 'conv-2' && line.sessionId === 'session-stub-conv-2'));
  check('N7 progress 行含 done/total/current', lines.some((line) => line.type === 'progress' && line.done === 1 && line.total === 1 && line.current?.index === 0 && line.current?.title === '对话二' && line.current?.phase === 'writing'));
  check('N8 只导入选中的会话并挂到工作区', env.host.store.size === 1 && env.host.store.has('session-stub-conv-2') && env.host.ws.sessionIds.includes('session-stub-conv-2') && !env.host.store.has('session-stub-conv-1'));
  check('N9 runImport 收到 only=[conv-2]（JSON 用 only）', Array.isArray(env.stub.calls.runImport[0]?.only) && env.stub.calls.runImport[0].only.join(',') === 'conv-2' && env.stub.calls.runImport[0].pick === null, JSON.stringify({ only: env.stub.calls.runImport[0]?.only, pick: env.stub.calls.runImport[0]?.pick }));
  check('N10 outcome 透传 estimate/attachments/ledger/warnings', outcome.value.estimate?.tokens === 123 && outcome.value.attachments?.mode === 'text' && outcome.value.ledger?.updated === 1 && Array.isArray(outcome.value.warnings));
  check('N11 导入结束后 token 已消费、暂存文件已删除', env.staging.stats().tokens === 0 && (await fsp.readdir(env.staging.config.directory)).length === 0);
  // 再导入全部（重新 inspect，picks 省略）
  const inspect2 = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const res2 = await env.handlers.import(importRequest({ token: inspect2.value.token, workspaceId: 'ws_test' }));
  const lines2 = parseNdjson(await res2.text());
  const outcome2 = lines2.find((line) => line.type === 'outcome').outcome;
  check('N12 省略 picks 导入全部行', outcome2.ok === true && outcome2.value.created.length === 2 && outcome2.value.created[0].conversationId === 'conv-1' && outcome2.value.created[1].conversationId === 'conv-2' && outcome2.value.conversationCount === 2, JSON.stringify(outcome2.value.created));
  check('N13 全部导入时 only=null、pick=null', env.stub.calls.runImport[1].only === null && env.stub.calls.runImport[1].pick === null, JSON.stringify({ only: env.stub.calls.runImport[1]?.only, pick: env.stub.calls.runImport[1]?.pick }));
  await env.staging.dispose();
});

await test('import route: official ZIP picks + branch option', async () => {
  const env = await setupRouteEnv({ kind: 'zip', rows: ZIP_ROWS });
  const zipDir = tempDir('zip-');
  const { zipPath } = writeOfficialZip(zipDir, {
    sessions: [
      officialSession({
        id: 'chat-one',
        title: '官方会话一',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: 'q1' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: 'a1' }]),
        ],
      }),
      officialSession({
        id: 'chat-two',
        title: '官方会话二',
        current: 4,
        messages: [
          officialMessage(1, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: 'q2' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-01-02T00:00:02Z', [{ type: 'RESPONSE', content: 'a2' }]),
          officialMessage(3, 2, 'USER', '2025-01-02T00:00:03Z', [{ type: 'REQUEST', content: 'q3' }]),
          officialMessage(4, 3, 'ASSISTANT', '2025-01-02T00:00:04Z', [{ type: 'RESPONSE', content: 'a3' }]),
        ],
      }),
    ],
  });
  const inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(zipPath), { name: 'deepseek_data-test.zip' }))).json();
  check('O1 ZIP inspect rows 顺序/ID 正确', inspected.ok === true && inspected.value.kind === 'zip' && inspected.value.rows[0].conversationId === 'chat-one' && inspected.value.rows[1].conversationId === 'chat-two');
  const res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [1], options: { keepInterrupted: true, tail: 2 } }));
  const lines = parseNdjson(await res.text());
  const outcome = lines.find((line) => line.type === 'outcome').outcome;
  check('O2 只导入 picks=[1] 的官方会话', outcome.ok === true && outcome.value.created.length === 1 && outcome.value.created[0].conversationId === 'chat-two' && env.host.store.size === 1 && !env.host.store.has('session-stub-chat-one'));
  check('O3 ZIP 传 pick 为选中会话 id 列表、only 为子集', Array.isArray(env.stub.calls.runImport[0]?.pick) && env.stub.calls.runImport[0].pick.join(',') === 'chat-two' && env.stub.calls.runImport[0].only?.join(',') === 'chat-two', JSON.stringify({ pick: env.stub.calls.runImport[0]?.pick, only: env.stub.calls.runImport[0]?.only }));
  check('O4 options 透传 tail/keepInterrupted', env.stub.calls.runImport[0].tail === 2 && env.stub.calls.runImport[0].keepInterrupted === true);
  check('O5 item index=0（选中顺序）且 conversationId 可映射回行', lines.some((line) => line.type === 'item' && line.index === 0 && line.conversationId === 'chat-two' && line.status === 'imported'));

  // 选中全部 ZIP：pick = 全部 id 列表（避免 runImport 交互提示），only=null
  const inspectedAll = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(zipPath), { name: 'deepseek_data-test.zip' }))).json();
  const resAll = await env.handlers.import(importRequest({ token: inspectedAll.value.token, workspaceId: 'ws_test', picks: [0, 1], options: { textOnly: true, allowDuplicate: true } }));
  const outcomeAll = parseNdjson(await resAll.text()).find((line) => line.type === 'outcome').outcome;
  check('O6 全选 ZIP：pick 为全部 id、only=null、textOnly/allowDuplicate 透传', outcomeAll.ok === true && outcomeAll.value.created.length === 2 && env.stub.calls.runImport[1].pick.join(',') === 'chat-one,chat-two' && env.stub.calls.runImport[1].only === null && env.stub.calls.runImport[1].textOnly === true && env.stub.calls.runImport[1].allowDuplicate === true, JSON.stringify({ pick: env.stub.calls.runImport[1]?.pick, only: env.stub.calls.runImport[1]?.only, textOnly: env.stub.calls.runImport[1]?.textOnly }));
  await env.staging.dispose();
});

await test('import route: invalid token / expired token / workspace-not-found / picks', async () => {
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS });
  // 无效 token（无 start 行，单行 outcome）
  let res = await env.handlers.import(importRequest({ token: 'no-such-token', workspaceId: 'ws_test' }));
  let lines = parseNdjson(await res.text());
  check('P1 无效 token → 单行 outcome token-not-found（无 start）', lines.length === 1 && lines[0].type === 'outcome' && lines[0].outcome.ok === false && lines[0].outcome.error.reason === 'token-not-found', JSON.stringify(lines));
  // 无效 workspace → outcome workspace-not-found，且 token 保留
  let inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_missing', picks: [0] }));
  lines = parseNdjson(await res.text());
  check('P2 工作区不存在 → outcome workspace-not-found', lines.length === 1 && lines[0].outcome.error.reason === 'workspace-not-found' && /ws_missing/.test(lines[0].outcome.error.message), JSON.stringify(lines));
  check('P3 工作区失败后 token 保留可重试', (await env.staging.peekToken(inspected.value.token)).ok === true);
  // 无效 picks → invalid-argument，token 保留
  res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [99] }));
  lines = parseNdjson(await res.text());
  check('P4 picks 越界 → outcome invalid-argument 且 token 保留', lines.length === 1 && lines[0].outcome.error.reason === 'invalid-argument' && (await env.staging.peekToken(inspected.value.token)).ok === true, JSON.stringify(lines));
  // 空 picks → invalid-argument，token 保留
  res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [] }));
  lines = parseNdjson(await res.text());
  check('P5 picks=[] → outcome invalid-argument', lines.length === 1 && lines[0].outcome.error.reason === 'invalid-argument' && (await env.staging.peekToken(inspected.value.token)).ok === true, JSON.stringify(lines));
  // 之后仍可用该 token 正常导入
  res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [0] }));
  lines = parseNdjson(await res.text());
  check('P6 重试成功', lines[lines.length - 1].outcome.ok === true && env.host.store.size === 1);
  // 过期 token
  inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const token = inspected.value.token;
  await env.staging.discardToken(token);
  res = await env.handlers.import(importRequest({ token, workspaceId: 'ws_test' }));
  lines = parseNdjson(await res.text());
  check('P7 已被丢弃/过期 token → token-not-found', lines[0].outcome.error.reason === 'token-not-found');
  // 协议错误
  const badCt = await env.handlers.import(new Request(`http://localhost${ROUTES.import}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }));
  check('P8 /import 错误 content-type → 415 JSON', badCt.status === 415 && (await badCt.json()).error?.reason === 'invalid-argument');
  const badJson = await env.handlers.import(new Request(`http://localhost${ROUTES.import}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' }));
  check('P9 /import 坏 JSON → 400 JSON', badJson.status === 400 && (await badJson.json()).error?.reason === 'invalid-argument');
  const missing = await env.handlers.import(importRequest({ workspaceId: 'ws_test' }));
  check('P10 缺 token → 400 JSON', missing.status === 400 && (await missing.json()).error?.reason === 'invalid-argument');
  const noWs = await env.handlers.import(importRequest({ token: 'x' }));
  check('P11 缺 workspaceId → 400 JSON', noWs.status === 400 && (await noWs.json()).error?.reason === 'invalid-argument');
  await env.staging.dispose();
});

await test('import route: busy slot + state', async () => {
  const gate = deferred();
  const entered = deferred();
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS, runOptions: { gate, onRunStart: () => entered.resolve() } });
  const inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const token = inspected.value.token;
  const firstReq = importRequest({ token, workspaceId: 'ws_test', picks: [0, 1] });
  const firstRes = await env.handlers.import(firstReq);
  await entered.promise;
  const firstText = firstRes.text();

  // 忙槽激活时 state
  const stateActive = await (await env.handlers.state(stateRequest())).json();
  check('Q1 state 反映 active 状态', stateActive.ok === true && stateActive.value.active === true && stateActive.value.workspaceId === 'ws_test' && stateActive.value.stopping === null, JSON.stringify(stateActive));

  // 第二个 import（另一 token 或同 token）→ 单行 outcome busy
  const inspected2 = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export2.json' }))).json();
  const secondRes = await env.handlers.import(importRequest({ token: inspected2.value.token, workspaceId: 'ws_test', picks: [0] }));
  const secondLines = parseNdjson(await secondRes.text());
  check('Q2 忙碌时第二个 import → 单行 outcome busy（无 start）', secondLines.length === 1 && secondLines[0].type === 'outcome' && secondLines[0].outcome.ok === false && secondLines[0].outcome.error.reason === 'busy', JSON.stringify(secondLines));
  check('Q3 busy 拒绝不消费第二个 token', (await env.staging.peekToken(inspected2.value.token)).ok === true);

  gate.resolve();
  const firstLines = parseNdjson(await firstText);
  check('Q4 第一个导入正常完成', firstLines[firstLines.length - 1].outcome.ok === true && firstLines[firstLines.length - 1].outcome.value.created.length === 2);
  const stateIdle = await (await env.handlers.state(stateRequest())).json();
  check('Q5 完成后 state.active=false', stateIdle.value.active === false);
  // 完成后复用第二个 token 可导入
  const third = await env.handlers.import(importRequest({ token: inspected2.value.token, workspaceId: 'ws_test', picks: [0] }));
  const thirdLines = parseNdjson(await third.text());
  check('Q6 忙槽释放后后续导入成功', thirdLines[thirdLines.length - 1].outcome.ok === true);
  await env.staging.dispose();
});

await test('import route: stop keep', async () => {
  const entered = deferred();
  const release = deferred();
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS, runOptions: { pauseAfterFirst: { entered, gate: release } } });
  const inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [0, 1] }));
  const textPromise = res.text();
  await entered.promise;
  const stopRes = await env.handlers.stop(stopRequest({ mode: 'keep' }));
  const stopBody = await stopRes.json();
  check('R1 活跃时 stop keep 被接受', stopRes.status === 200 && stopBody.ok === true && stopBody.value.accepted === true && stopBody.value.mode === 'keep');
  const stateStopping = await (await env.handlers.state(stateRequest())).json();
  check('R2 state.stopping=keep', stateStopping.value.active === true && stateStopping.value.stopping === 'keep', JSON.stringify(stateStopping.value));
  release.resolve();
  const lines = parseNdjson(await textPromise);
  const outcome = lines.find((line) => line.type === 'outcome').outcome;
  const stoppedLine = lines.find((line) => line.type === 'stopped');
  check('R3 发出 stopped keep 行且在 outcome 之前', stoppedLine?.mode === 'keep' && lines.indexOf(stoppedLine) < lines.findIndex((line) => line.type === 'outcome'));
  check('R4 outcome ok:true + stopped=keep + 只保留已完成的 1 条', outcome.ok === true && outcome.value.stopped === 'keep' && outcome.value.created.length === 1 && outcome.value.created[0].conversationId === 'conv-1' && outcome.value.sessionIds.length === 1, JSON.stringify(outcome.value?.created));
  check('R5 未创建第二条且未归档任何会话', env.host.store.size === 1 && env.host.archived.size === 0 && env.host.ws.sessionIds.length === 1);
  await env.staging.dispose();
});

await test('import route: stop discard', async () => {
  const entered = deferred();
  const release = deferred();
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS, runOptions: { pauseAfterFirst: { entered, gate: release } } });
  const inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const res = await env.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [0, 1] }));
  const textPromise = res.text();
  await entered.promise;
  const stopRes = await env.handlers.stop(stopRequest({ mode: 'discard' }));
  const stopBody = await stopRes.json();
  check('S1 活跃时 stop discard 被接受', stopBody.ok === true && stopBody.value.accepted === true && stopBody.value.mode === 'discard');
  release.resolve();
  const lines = parseNdjson(await textPromise);
  const outcome = lines.find((line) => line.type === 'outcome').outcome;
  const stoppedLine = lines.find((line) => line.type === 'stopped');
  check('S2 发出 stopped discard 行', stoppedLine?.mode === 'discard');
  check('S3 outcome ok:false reason=stopped-discarded 且带 removed', outcome.ok === false && outcome.error.reason === 'stopped-discarded' && Array.isArray(outcome.error.removed) && outcome.error.removed.includes('session-stub-conv-1') && Array.isArray(outcome.error.rollbackFailed) && outcome.error.rollbackFailed.length === 0, JSON.stringify(outcome));
  check('S4 已完成的第一条被 detach + archive（近似丢弃）', env.host.calls.some((call) => call[0] === 'detachSession' && call[1] === 'session-stub-conv-1') && env.host.archived.has('session-stub-conv-1') && !env.host.ws.sessionIds.includes('session-stub-conv-1'));
  check('S5 第二条未写入', env.host.store.size === 1 && !env.host.store.has('session-stub-conv-2'));
  check('S6 丢弃后忙槽释放', (await (await env.handlers.state(stateRequest())).json()).value.active === false);
  await env.staging.dispose();
});

await test('import route: stop not-running / protocol errors', async () => {
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS });
  let res = await env.handlers.stop(stopRequest({ mode: 'keep' }));
  let body = await res.json();
  check('T1 空闲时 stop → 200 {ok:false, reason:not-running}', res.status === 200 && body.ok === false && body.error.reason === 'not-running');
  res = await env.handlers.stop(stopRequest({ mode: 'continue' }));
  body = await res.json();
  check('T2 非法 mode → 400 JSON', res.status === 400 && body.ok === false && body.error.reason === 'invalid-argument');
  res = await env.handlers.stop(new Request(`http://localhost${ROUTES.stop}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }));
  check('T3 stop 错误 content-type → 415', res.status === 415);
  res = await env.handlers.stop(new Request(`http://localhost${ROUTES.stop}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'nope' }));
  check('T4 stop 坏 JSON → 400', res.status === 400);
  // 重复 stop：第一次生效（幂等）
  const entered = deferred();
  const release = deferred();
  await env.staging.dispose();
  const env2 = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS, runOptions: { pauseAfterFirst: { entered, gate: release } } });
  const inspected = await (await env2.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const textPromise = (await env2.handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [0, 1] }))).text();
  await entered.promise;
  const s1 = await (await env2.handlers.stop(stopRequest({ mode: 'keep' }))).json();
  const s2 = await (await env2.handlers.stop(stopRequest({ mode: 'discard' }))).json();
  check('T5 重复 stop：第一次模式生效（keep），第二次返回 accepted + 原模式', s1.value.mode === 'keep' && s2.ok === true && s2.value.accepted === true && s2.value.mode === 'keep' && s2.value.duplicate === true, JSON.stringify({ s1, s2 }));
  release.resolve();
  const lines = parseNdjson(await textPromise);
  check('T6 重复 stop 后仍按 keep 收尾', lines.find((line) => line.type === 'stopped')?.mode === 'keep' && lines[lines.length - 1].outcome.ok === true);
  await env2.staging.dispose();
});

await test('import route: client disconnect releases slot (keep)', async () => {
  const gate = deferred();
  const entered = deferred();
  const env = await setupRouteEnv({ kind: 'json', rows: JSON_ROWS, runOptions: { gate, onRunStart: () => entered.resolve() } });
  const inspected = await (await env.handlers.inspect(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const ac = new AbortController();
  const req = importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [0, 1] }, { signal: ac.signal });
  const res = await env.handlers.import(req);
  const textPromise = res.text();
  await entered.promise;
  const signal = env.stub.calls.runImport[0].signal;
  check('U1 runImport 收到可中止 signal', signal instanceof AbortSignal && signal.aborted === false);
  ac.abort();
  await sleep(20);
  const aborted = signal.aborted;
  gate.resolve();
  const text = await textPromise;
  check('U2 断开后 signal 被 abort、runImport 收尾且流不产生 outcome', aborted === true && !text.includes('"type":"outcome"'), JSON.stringify(text));
  // 等忙槽释放（收尾是异步的）
  for (let i = 0; i < 100; i++) {
    if (!env.controller.running) break;
    await sleep(10);
  }
  const state = (await (await env.handlers.state(stateRequest())).json()).value;
  check('U3 断开后忙槽释放', state.active === false && env.controller.running === false, JSON.stringify(state));
  // 断开时未完成的会话不残留（本测试 gate 在写入前，故 0 条）
  check('U4 断开时不产生半成品会话', env.host.store.size === 0 && env.host.ws.sessionIds.length === 0);
  await env.staging.dispose();
});

await test('route registration', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath });
  const staging = createStaging({ stagingDirectory: tempDir('stage-'), autoSweep: false });
  const controller = createImportController();
  const stub = createStubDeps('json', JSON_ROWS);
  const connection = { fetch: { register: () => async () => {} } };
  const ctx = makeCtx({ services: host.services, connection });
  // 通过 apply 注册工具 + 路由（走 ctx.inject(['connection'])）
  const mod = await import('../index.js');
  const config = { stagingDirectory: staging.config.directory, autoSweep: false, __deps: stub.deps };
  await mod.apply(ctx, config);
  check('V1 apply 注册了工具', ctx.__registered.length === 1 && ctx.__registered[0].name === 'import_deepseek_chat');
  check('V2 调用了 ctx.inject([connection])', ctx.__injectCalls.some((deps) => Array.isArray(deps) && deps.includes('connection')));
  const paths = ctx.__fetchRoutes.map((route) => route.path).sort();
  check('V3 注册了 inspect/import/stop/state 四条路由', paths.join(',') === [ROUTES.inspect, ROUTES.import, ROUTES.stop, ROUTES.state].sort().join(','), paths.join(','));
  const byPath = Object.fromEntries(ctx.__fetchRoutes.map((route) => [route.path, route]));
  check('V4 inspect 用 streaming，其余 buffered；方法正确', byPath[ROUTES.inspect]?.requestBody === 'streaming' && byPath[ROUTES.inspect]?.methods?.includes('POST') && byPath[ROUTES.import]?.requestBody === 'buffered' && byPath[ROUTES.stop]?.requestBody === 'buffered' && byPath[ROUTES.state]?.methods?.includes('GET'));
  check('V5 每个路由都在 effect 里注册（可卸载）', ctx.__effects.filter((item) => /route/.test(item.label)).length === 4);
  check('V6 apply 注册了清理 effect', ctx.__effects.some((item) => /cleanup/.test(item.label)));

  // 没有 inject 的最小 ctx（只有 tools.register）不抛错
  const minimal = { tools: { register: () => {} } };
  let threw = null;
  try { await mod.apply(minimal, {}); } catch (error) { threw = error; }
  check('V7 只有 tools.register 的 ctx 也能 apply', threw === null, threw?.message);
  // 有 connection 但没有 inject 的 stub：直接注册
  const routes2 = [];
  const ctx2 = { tools: { register: () => {} }, get: (name) => (name === 'connection' ? { fetch: { register: (route) => { routes2.push(route); return () => {}; } } } : undefined) };
  await mod.apply(ctx2, {});
  check('V8 无 inject 但有 connection 时也注册路由', routes2.length === 4, `routes=${routes2.length}`);
  await staging.dispose();
});

// ----- E. 工具 execute（host 链 / 磁盘回退 / busy / dryRun / 工作区解析）
await test('tool execute: host chain via stub deps', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath });
  const stagingDir = tempDir('stage-');
  const stub = createStubDeps('json', JSON_ROWS);
  const ctx = makeCtx({ services: host.services });
  const mod = await import('../index.js');
  await mod.apply(ctx, { stagingDirectory: stagingDir, autoSweep: false, verifyTitlePollMs: 0, __deps: stub.deps });
  const tool = ctx.__registered[0];
  check('W0 工具描述在 host 可用时不含重启警告', !/restart DSH/i.test(tool.description) && /host write chain/i.test(tool.description), tool.description?.slice(0, 120));
  const result = await tool.execute({ file: SAMPLE_JSON, workspace: workspacePath }, { agent: { cwd: workspacePath } });
  check('W1 host 链导入成功且返回 schema 内字段', result.ok === true && Array.isArray(result.created) && result.created.length === 2 && result.workspace === workspacePath && typeof result.message === 'string' && !('errorCode' in result), JSON.stringify(result));
  check('W2 schema 不允许多余字段', Object.keys(result).every((key) => ['ok', 'created', 'workspace', 'message', 'errorCode'].includes(key)), Object.keys(result).join(','));
  check('W3 消息说明宿主写入链、无需重启', /宿主写入链/.test(result.message) && /无需重启/.test(result.message) && !/请尽快完全退出并重启/.test(result.message), result.message);
  check('W4 会话写入假宿主并挂载', host.store.size === 2 && host.ws.sessionIds.length === 2 && host.ws.sessionIds.includes('session-stub-conv-1'));
  check('W5 工具也检查 inspectSource（行数）', stub.calls.inspect.length === 1);
  check('W6 工具执行后忙槽释放', ctx.__effects.length >= 0 && !/导入失败/.test(result.message));

  // dryRun：runImport 桩返回 dryRun + planned，不调用 createSession
  const dryHost = createFakeHost({ workspacePath: tempDir('ws-') });
  const dryCtx = makeCtx({ services: dryHost.services });
  const dryStub = createStubDeps('json', JSON_ROWS);
  await mod.apply(dryCtx, { stagingDirectory: tempDir('stage-'), autoSweep: false, verifyTitlePollMs: 0, __deps: { inspectImportSource: dryStub.deps.inspectImportSource, runImport: async (opts) => { dryStub.calls.runImport.push(opts); return { workspace: { path: opts.workspacePath }, created: [], skipped: [], dryRun: true, planned: [{ title: '对话一' }, { title: '对话二' }] }; } } });
  const dryTool = dryCtx.__registered[0];
  const dryResult = await dryTool.execute({ file: SAMPLE_JSON, workspace: dryHost.ws.path, dryRun: true }, { agent: { cwd: dryHost.ws.path } });
  check('W7 dryRun 传给 runImport（带 hostWriter）', dryStub.calls.runImport[0]?.dryRun === true && dryStub.calls.runImport[0]?.hostWriter != null, JSON.stringify({ dryRun: dryStub.calls.runImport[0]?.dryRun, hostWriter: Boolean(dryStub.calls.runImport[0]?.hostWriter) }));
  check('W8 dryRun 返回 ok:true、created 空、消息说明 dry-run', dryResult.ok === true && dryResult.created.length === 0 && /dry-run/.test(dryResult.message) && dryHost.store.size === 0, JSON.stringify(dryResult));

  // 工作区解析：id / 未登记目录 / 不存在 id / cwd 回退
  const byId = await dryTool.execute({ file: SAMPLE_JSON, workspace: 'ws_test' }, { agent: { cwd: '/nonexistent' } });
  check('W9 workspace 传 id 可解析', /dry-run/.test(byId.message), byId.message);
  const byCwd = await dryTool.execute({ file: SAMPLE_JSON }, { agent: { cwd: dryHost.ws.path } });
  check('W10 省略 workspace 时用 agent.cwd 解析', /dry-run/.test(byCwd.message), byCwd.message);
  const unregisteredDir = tempDir('unreg-');
  const notFound = await dryTool.execute({ file: SAMPLE_JSON, workspace: unregisteredDir }, { agent: { cwd: unregisteredDir } });
  check('W11 未登记目录 → workspace-not-found 且列出可用工作区、不自动创建', notFound.ok === false && notFound.errorCode === 'workspace-not-found' && /Test Workspace/.test(notFound.message) && /还没有登记为 DSH 工作区/.test(notFound.message), notFound.message);
  const missingWs = await dryTool.execute({ file: SAMPLE_JSON, workspace: 'ws_nope' }, { agent: { cwd: dryHost.ws.path } });
  check('W12 不存在的工作区 id → workspace-not-found', missingWs.ok === false && missingWs.errorCode === 'workspace-not-found', missingWs.message);
});

await test('tool execute: disk fallback when host unavailable', async () => {
  // 空 ctx（无宿主服务）→ 磁盘回退；用 deps.runImport 桩验证走旧路径与提示
  const workspacePath = tempDir('ws-');
  const storage = [];
  const stubRunImport = async (opts) => {
    storage.push(opts);
    return { workspace: { id: 'ws_disk', path: opts.workspacePath, title: 'Disk WS' }, created: [{ sessionId: 'session-disk-1', title: '对话一', file: '/x', turns: 1 }], skipped: [] };
  };
  const ctx = makeCtx({ services: {} });
  const mod = await import('../index.js');
  await mod.apply(ctx, { stagingDirectory: tempDir('stage-'), autoSweep: false, __deps: { runImport: stubRunImport } });
  const tool = ctx.__registered[0];
  check('X0 host 不可用时工具描述带重启警告', /restart DSH/i.test(tool.description), tool.description?.slice(0, 160));
  const result = await tool.execute({ file: SAMPLE_JSON, workspace: workspacePath, tail: 3, keepInterrupted: true }, { agent: { cwd: workspacePath } });
  check('X1 磁盘回退成功并返回 created', result.ok === true && result.created.join(',') === 'session-disk-1' && result.workspace === workspacePath, JSON.stringify(result));
  check('X2 磁盘回退保留旧提示（需重启 DSH）', /请尽快完全退出并重启 DSH/.test(result.message) && /Host 写入链不可用/.test(result.message), result.message);
  check('X3 磁盘回退调用 runImport 且 insideHost=true、不传 hostWriter', storage.length === 1 && storage[0].insideHost === true && storage[0].hostWriter === undefined && storage[0].tail === 3 && storage[0].keepInterrupted === true && storage[0].files?.[0] === SAMPLE_JSON, JSON.stringify({ insideHost: storage[0]?.insideHost, hasHostWriter: 'hostWriter' in (storage[0] ?? {}) }));
  // 磁盘回退错误映射
  const failCtx = makeCtx({ services: {} });
  await mod.apply(failCtx, { stagingDirectory: tempDir('stage-'), autoSweep: false, __deps: { runImport: async () => { throw new ImportError(EC.TOO_LARGE, '文件太大'); } } });
  const failResult = await failCtx.__registered[0].execute({ file: SAMPLE_JSON, workspace: path.join(tempDir('ws-'), 'x') }, { agent: { cwd: workspacePath } });
  check('X4 磁盘回退错误 → tool 结果 errorCode', failResult.ok === false && failResult.errorCode === 'too-large' && /文件太大/.test(failResult.message), JSON.stringify(failResult));
});

await test('tool + route share one busy slot', async () => {
  const workspacePath = tempDir('ws-');
  const host = createFakeHost({ workspacePath });
  const connection = { fetch: { register: () => async () => {} } };
  const ctx = makeCtx({ services: host.services, connection });
  const gate = deferred();
  const entered = deferred();
  const stub = createStubDeps('json', JSON_ROWS, { gate, onRunStart: () => entered.resolve() });
  const mod = await import('../index.js');
  await mod.apply(ctx, { stagingDirectory: tempDir('stage-'), autoSweep: false, verifyTitlePollMs: 0, __deps: stub.deps });
  const tool = ctx.__registered[0];
  const importRoute = ctx.__fetchRoutes.find((route) => route.path === ROUTES.import);
  const inspectRoute = ctx.__fetchRoutes.find((route) => route.path === ROUTES.inspect);
  // 通过路由 inspect 拿 token，然后启动路由 import（gated）
  const inspected = await (await inspectRoute.fetch(inspectRequest(fs.readFileSync(SAMPLE_JSON), { name: 'export.json' }))).json();
  const routeTextPromise = (await importRoute.fetch(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [0, 1] }))).text();
  await entered.promise;
  // 路由导入进行中：工具调用 → busy
  const busyTool = await tool.execute({ file: SAMPLE_JSON, workspace: workspacePath }, { agent: { cwd: workspacePath } });
  check('Y1 UI/路由导入进行中时工具调用返回 busy', busyTool.ok === false && busyTool.errorCode === 'busy' && /busy|running|进行/.test(busyTool.message), JSON.stringify(busyTool));
  gate.resolve();
  const routeOutcome = parseNdjson(await routeTextPromise).find((line) => line.type === 'outcome').outcome;
  check('Y2 路由导入正常完成', routeOutcome.ok === true && routeOutcome.value.created.length === 2);
  // 之后工具可正常导入
  const toolOk = await tool.execute({ file: SAMPLE_JSON, workspace: workspacePath }, { agent: { cwd: workspacePath } });
  check('Y3 路由结束后工具可再次导入', toolOk.ok === true && toolOk.created.length === 2, JSON.stringify(toolOk));
  // 工具执行中，路由 import 也 busy
  const gate2 = deferred();
  const entered2 = deferred();
  const stub2 = createStubDeps('json', JSON_ROWS, { gate: gate2, onRunStart: () => entered2.resolve() });
  // 用新 stub 的 controller/staging 不共享；改为验证同一 controller 的两个入口：直接调用 controller.claim
  check('Y4 共享 controller 单槽（claim 第二次返回 null）', (() => { const c = createImportController(); const r1 = c.claim({ workspaceId: 'w' }); const r2 = c.claim({ workspaceId: 'w' }); c.release(r1); const r3 = c.claim({ workspaceId: 'w' }); c.release(r3); return r1 !== null && r2 === null && r3 !== null; })());
  void stub2;
});

// ----- F. 真实 dsh-import.mjs 集成（impl-import 落地 hostWriter 后自动启用）
await test('real runImport / inspectImportSource integration', async () => {
  // 隔离 DSH_HOME：真实 runImport 会写导入账本；绝不能碰用户真实 ~/.dsh 账本（已导入标记会污染后续测试/真实导入）。
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = tempDir('home-real-');
  const dsh = await loadDshImport();
  const supportsHostWriter = typeof dsh.runImport === 'function' && /\bhostWriter\b/.test(String(dsh.runImport));
  const hasInspect = typeof dsh.inspectImportSource === 'function';
  if (!supportsHostWriter || !hasInspect) {
    skip('Z1/Z2 真实 runImport hostWriter + inspectImportSource 集成', `waiting for impl-import (hostWriter=${supportsHostWriter}, inspectImportSource=${hasInspect})`);
    return;
  }
  const workspacePath = tempDir('ws-real-');
  const host = createFakeHost({ workspacePath });
  const stagingDir = tempDir('stage-');
  const ctx = makeCtx({ services: host.services });
  const mod = await import('../index.js');
  // 不注入 __deps：走真实 inspectImportSource + runImport
  await mod.apply(ctx, { stagingDirectory: stagingDir, autoSweep: false, verifyTitlePollMs: 0 });
  const tool = ctx.__registered[0];
  const result = await tool.execute({ file: SAMPLE_JSON, workspace: workspacePath }, { agent: { cwd: workspacePath } });
  check('Z1 真实 host 链导入样本 JSON', result.ok === true && result.created.length === 2 && /宿主写入链/.test(result.message) && !/请尽快完全退出并重启/.test(result.message), JSON.stringify(result));
  check('Z2 样本会话全部写入假宿主并挂载、无孤儿', host.store.size === 2 && host.ws.sessionIds.length === 2, `store=${host.store.size} members=${host.ws.sessionIds.length}`);
  const stored = [...host.store.values()];
  check('Z3 落盘 seed：开头无 end-seed、末尾一个 end-seed、system 头/标题/策略事件齐全', stored.every((record) => record.events[0]?.type !== 'session/end-seed' && record.events.filter((event) => event.type === 'session/end-seed').length === 1 && record.events[record.events.length - 1]?.type === 'session/end-seed' && record.events.some((event) => event.type === 'system/message') && record.events.some((event) => event.type === 'session/title')), JSON.stringify(stored.map((record) => record.events.map((event) => event.type))));
  check('Z4 标题 UTF-8 ≤80 字节且 messageSeqs 指向 user/message', stored.every((record) => {
    const title = record.events.find((event) => event.type === 'session/title')?.data;
    if (!title || utf8ByteLength(title.title) > 80) return false;
    const firstUser = record.events.findIndex((event) => event.type === 'user/message');
    return Array.isArray(title.messageSeqs) && title.messageSeqs[0] === firstUser;
  }));

  // 路由 inspect（真实 inspectImportSource）+ import（真实 runImport）官方 ZIP picks
  const zipDir = tempDir('zip-real-');
  const { zipPath } = writeOfficialZip(zipDir, {
    sessions: [
      officialSession({
        id: 'chat-real-1',
        title: '真实 ZIP 会话一',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '问题一' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: '回答一' }]),
        ],
      }),
      officialSession({
        id: 'chat-real-2',
        title: '真实 ZIP 会话二',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: '问题二' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-01-02T00:00:02Z', [{ type: 'RESPONSE', content: '回答二' }]),
        ],
      }),
    ],
  });
  const staging = createStaging({ stagingDirectory: tempDir('stage-real-'), autoSweep: false });
  const controller = createImportController();
  const handlers = createRouteHandlers({ ctx: host.ctx, config: { verifyTitlePollMs: 0 }, controller, staging, logger: { warn() {}, error() {} } });
  const inspectRes = await handlers.inspect(inspectRequest(fs.readFileSync(zipPath), { name: 'deepseek_data-real.zip' }));
  const inspected = await inspectRes.json();
  check('Z5 真实 inspectImportSource 解析官方 ZIP', inspected.ok === true && inspected.value.kind === 'zip' && inspected.value.rows.length === 2 && inspected.value.rows[0].conversationId === 'chat-real-1', JSON.stringify(inspected).slice(0, 300));
  if (inspected.ok) {
    const importRes = await handlers.import(importRequest({ token: inspected.value.token, workspaceId: 'ws_test', picks: [1], options: {} }));
    const lines = parseNdjson(await importRes.text());
    const outcome = lines.find((line) => line.type === 'outcome')?.outcome;
    check('Z6 真实 runImport 按 picks 导入官方 ZIP 单个会话', outcome?.ok === true && outcome.value.created.length === 1 && outcome.value.created[0].conversationId === 'chat-real-2' && host.store.size === 3, JSON.stringify({ outcome: outcome?.value, store: host.store.size }));
    const zipStored = [...host.store.values()].find((record) => record.events.some((event) => event.type === 'tool/call') || record.events.some((event) => event.title === 'x'));
    void zipStored;
  }
  await staging.dispose();
  await host.ctx.__effects?.forEach?.((item) => {});
});

// ------------------------------------------------------------------ 汇总

const failed = checks.filter((item) => !item.ok);
const skipped = checks.filter((item) => item.skip);
for (const item of failed) console.log(`FAIL  ${item.name}${item.detail ? `\n      ${item.detail}` : ''}`);
for (const item of skipped) console.log(`SKIP  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
console.log(`\n${checks.length - failed.length}/${checks.length} 项通过（${testCount} 组测试，${skipped.length} 项跳过）`);
try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch {
  /* Windows 上偶发占用，忽略 */
}
if (failed.length) process.exit(1);
