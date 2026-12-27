/**
 * host-routes.mjs — 0.6 Host 精确 Fetch 路由（B+E）
 *
 * 在 `ctx.connection.fetch` 上注册（通过 ctx.inject(['connection'], scope => ...)）：
 *   POST /api/dsh-deepseek-import/inspect  流式上传原始文件 → 暂存 → JSON 行概览 + token
 *   POST /api/dsh-deepseek-import/import   buffered JSON {token, workspaceId, picks, options} → NDJSON 进度/结果
 *   POST /api/dsh-deepseek-import/stop     buffered JSON {mode:'keep'|'discard'} → JSON
 *   GET  /api/dsh-deepseek-import/state    当前忙槽状态（可选，刷新后恢复 UI 用）
 *
 * 约定（见 docs/misc/0.6-spec-be.md §6）：
 * - 精确路由由 DSH 自动做 owner-only 校验（非 owner → 403），路由内不再做鉴权；
 * - 协议错误用 HTTP 415/400 + JSON `{ok:false,error}`；领域失败统一 HTTP 200 + JSON/NDJSON，
 *   客户端只需要一套解码器（NDJSON 流里恰好一行 outcome；流没有 outcome 视为中断）；
 * - 所有响应带 cache-control: no-store, no-transform 与 x-content-type-options: nosniff；
 * - 客户端断开（request.signal abort / ReadableStream cancel）→ 导入按 keep 收尾、释放忙槽。
 */

import { IMPORT_ERROR_CODES as EC } from './import-errors.mjs';
import { StagingError, sanitizeFileName } from './staging.mjs';
import { executeHostImport, inspectSource, resolveHostConfig } from './host-import.mjs';

/** 路由前缀（绝对路径，注册到 ctx.connection.fetch） */
export const ROUTE_PREFIX = '/api/dsh-deepseek-import';
export const ROUTES = Object.freeze({
  inspect: `${ROUTE_PREFIX}/inspect`,
  import: `${ROUTE_PREFIX}/import`,
  stop: `${ROUTE_PREFIX}/stop`,
  state: `${ROUTE_PREFIX}/state`,
});

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store, no-transform',
  'x-content-type-options': 'nosniff',
});

const NDJSON_HEADERS = Object.freeze({
  'content-type': 'application/x-ndjson; charset=utf-8',
  'cache-control': 'no-store, no-transform',
  'x-content-type-options': 'nosniff',
});

/** /inspect 接受的 content-type（浏览器/扩展可能发 zip/json 的 MIME；显式 octet-stream 最稳） */
const INSPECT_MEDIA_TYPES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/json',
  'text/json',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
]);

const TEXT_ENCODER = new TextEncoder();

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

function mediaTypeOf(request) {
  const raw = request?.headers?.get?.('content-type');
  if (typeof raw !== 'string') return '';
  return raw.split(';', 1)[0].trim().toLowerCase();
}

function jsonResponse(status, body, headers = JSON_HEADERS) {
  return new Response(JSON.stringify(body), { status, headers });
}

function failureJson(reason, message, extra) {
  const error = { reason: typeof reason === 'string' && reason ? reason : 'internal-error', message: String(message ?? '') };
  if (isPlainObject(extra)) {
    for (const key of ['removed', 'rollbackFailed', 'rollbackErrors', 'details']) {
      if (extra[key] !== undefined) error[key] = extra[key];
    }
  }
  return { ok: false, error };
}

function encodeLine(line) {
  return TEXT_ENCODER.encode(`${JSON.stringify(line)}\n`);
}

const KNOWN_REASONS = new Set(Object.values(EC));

function reasonOfError(error, fallback = 'internal-error') {
  const code = typeof error?.code === 'string' ? error.code : typeof error?.reason === 'string' ? error.reason : null;
  if (code && KNOWN_REASONS.has(code)) return code;
  if (typeof error?.name === 'string' && error.name === 'AbortError') return EC.CANCELLED;
  return fallback;
}

/** 校验 /import 请求体；返回 {token, workspaceId, picks, options} 或 {error} */
function validateImportBody(body) {
  if (!isPlainObject(body)) return { error: 'request body must be a JSON object' };
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!token) return { error: 'token is required' };
  const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
  if (!workspaceId) return { error: 'workspaceId is required' };
  let picks = null;
  if (body.picks !== undefined && body.picks !== null) {
    if (!Array.isArray(body.picks)) return { error: 'picks must be an array of 0-based row indexes' };
    picks = [];
    for (const raw of body.picks) {
      if (!Number.isInteger(raw) || raw < 0) return { error: `picks contains an invalid row index: ${JSON.stringify(raw)}` };
      picks.push(raw);
    }
  }
  let options = {};
  if (body.options !== undefined && body.options !== null) {
    if (!isPlainObject(body.options)) return { error: 'options must be an object' };
    options = body.options;
  }
  return { token, workspaceId, picks, options };
}

/**
 * 创建路由处理器。
 *
 * @param {object} options
 * @param {object} options.ctx - 插件上下文
 * @param {object} [options.config] - 插件配置
 * @param {object} options.controller - createImportController 的返回值（单忙槽/停止）
 * @param {object} options.staging - createStaging 的返回值
 * @param {object} [options.logger]
 * @param {object} [options.deps] - 测试注入（runImport / inspectImportSource / sleep 等）
 * @returns {{inspect:Function, import:Function, stop:Function, state:Function, handlers:object, routes:Array}}
 */
export function createRouteHandlers(options = {}) {
  const { ctx, config = {}, controller, staging, logger = console, deps = {} } = options;
  const cfg = resolveHostConfig(config);
  if (!controller) throw new Error('createRouteHandlers requires an import controller');
  if (!staging) throw new Error('createRouteHandlers requires a staging store');

  async function inspectHandler(request) {
    if (request?.method && request.method !== 'POST') {
      return jsonResponse(405, failureJson(EC.INVALID_ARGUMENT, 'use POST for /inspect'));
    }
    const media = mediaTypeOf(request);
    if (!INSPECT_MEDIA_TYPES.has(media)) {
      return jsonResponse(415, failureJson(EC.UNSUPPORTED_FILE, `unsupported content-type "${media || '(none)'}"; send application/octet-stream`));
    }
    let fileName = 'upload';
    try {
      const url = new URL(request.url ?? 'http://localhost/api/dsh-deepseek-import/inspect');
      fileName = sanitizeFileName(url.searchParams.get('name') || '', 'upload');
    } catch {
      fileName = 'upload';
    }
    const requestSignal = request.signal;

    // 1) 流式写进 staging 目录（超限/取消都在这里处理）
    let staged;
    try {
      staged = await staging.stageUpload({
        body: request.body,
        contentLength: request.headers?.get?.('content-length') ?? null,
        fileName,
        limit: cfg.maxUploadBytes,
        signal: requestSignal,
      });
    } catch (error) {
      if (error instanceof StagingError || error?.name === 'StagingError') {
        const reason = error.reason === 'too-large'
          ? 'too-large'
          : error.reason === 'cancelled' || error.name === 'AbortError'
            ? 'cancelled'
            : 'staging-failed';
        return jsonResponse(200, failureJson(reason, error.message));
      }
      if (requestSignal?.aborted || error?.name === 'AbortError') {
        return jsonResponse(200, failureJson(EC.CANCELLED, 'upload aborted'));
      }
      logger.error?.(`dsh-deepseek-import: staging upload failed: ${errorText(error)}`);
      return jsonResponse(200, failureJson('staging-failed', errorText(error)));
    }

    // 2) 解析导出文件（JSON / 官方 ZIP）并生成行概览
    let inspected;
    try {
      inspected = await inspectSource({
        files: [staged.path],
        fileName: staged.fileName,
        config,
        deps,
        maxRows: cfg.maxSessions,
        dshHome: options.dshHome,
      });
    } catch (error) {
      await staging.removeFile(staged.path).catch(() => undefined);
      const reason = reasonOfError(error);
      if (reason === 'internal-error') logger.error?.(`dsh-deepseek-import: inspect failed: ${errorText(error)}`);
      return jsonResponse(200, failureJson(reason, errorText(error)));
    }

    // 3) 发一次性 token（暂存文件留到 /import 结束或 TTL 过期）
    try {
      const entry = await staging.putToken({
        path: staged.path,
        fileName: staged.fileName,
        kind: inspected.kind,
        rows: inspected.rows,
        conversationCount: inspected.rows.length,
        size: staged.size,
      });
      return jsonResponse(200, {
        ok: true,
        value: {
          token: entry.token,
          fileName: entry.fileName,
          kind: inspected.kind,
          conversationCount: inspected.rows.length,
          rows: inspected.rows,
          limits: {
            maxSessions: cfg.maxSessions,
            maxUploadBytes: cfg.maxUploadBytes,
            maxTitleBytes: cfg.maxTitleBytes,
          },
        },
      });
    } catch (error) {
      await staging.removeFile(staged.path).catch(() => undefined);
      const reason = error instanceof StagingError ? error.reason : 'staging-failed';
      return jsonResponse(200, failureJson(reason === 'too-large' ? 'too-large' : 'staging-failed', errorText(error)));
    }
  }

  async function importHandler(request) {
    if (request?.method && request.method !== 'POST') {
      return jsonResponse(405, failureJson(EC.INVALID_ARGUMENT, 'use POST for /import'));
    }
    if (mediaTypeOf(request) !== 'application/json') {
      return jsonResponse(415, failureJson(EC.INVALID_ARGUMENT, 'content-type must be application/json'));
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(400, failureJson(EC.INVALID_ARGUMENT, 'request body must be valid JSON'));
    }
    const validated = validateImportBody(body);
    if (validated.error) return jsonResponse(400, failureJson(EC.INVALID_ARGUMENT, validated.error));
    const { token, workspaceId, picks, options: importOptions } = validated;

    // 客户端断开：request.signal 会 abort；另外 ReadableStream.cancel 也主动 abort 兜底
    const disconnect = new AbortController();
    const clientSignal = request.signal;
    const signal = clientSignal ? AbortSignal.any([clientSignal, disconnect.signal]) : disconnect.signal;
    let open = true;

    const stream = new ReadableStream({
      start(streamController) {
        const send = (line) => {
          if (!open || clientSignal?.aborted || disconnect.signal.aborted) return;
          try {
            streamController.enqueue(encodeLine(line));
          } catch {
            open = false;
          }
        };
        const finish = () => {
          if (!open) return;
          open = false;
          try {
            streamController.close();
          } catch {
            /* 已被取消 */
          }
        };
        (async () => {
          try {
            const result = await executeHostImport(
              {
                mode: 'route',
                token,
                workspaceId,
                picks,
                options: importOptions,
                signal,
                onStart: (info) => {
                  send({
                    type: 'start',
                    workspaceId: info.workspaceId ?? workspaceId,
                    workspaceName: info.workspaceName ?? null,
                    total: Number.isFinite(Number(info.total)) ? Number(info.total) : 0,
                  });
                },
                onProgress: (event) => {
                  const done = Number.isFinite(Number(event?.done)) ? Number(event.done) : 0;
                  const total = Number.isFinite(Number(event?.total)) ? Number(event.total) : 0;
                  let current = null;
                  if (isPlainObject(event?.current)) {
                    const c = event.current;
                    current = {
                      index: Number.isInteger(c.index) ? c.index : 0,
                      ...(c.conversationId !== undefined ? { conversationId: c.conversationId } : {}),
                      title: c.title ?? '',
                      phase: c.phase ?? 'writing',
                    };
                  } else if (Number.isInteger(event?.index)) {
                    current = {
                      index: event.index,
                      ...(event.conversationId !== undefined ? { conversationId: event.conversationId } : {}),
                      title: event.title ?? '',
                      phase: event.phase === 'attaching' ? 'attaching' : 'writing',
                    };
                  }
                  send({ type: 'progress', done, total, current });
                },
                onItem: (item) => {
                  const line = {
                    type: 'item',
                    index: Number.isInteger(item?.index) ? item.index : -1,
                    ...(item?.conversationId !== undefined ? { conversationId: item.conversationId } : {}),
                    ...(item?.sessionId ? { sessionId: item.sessionId } : {}),
                    title: item?.title ?? '',
                    status: item?.status === 'skipped' ? 'skipped' : 'imported',
                  };
                  if (item?.reason !== undefined) line.reason = String(item.reason);
                  if (item?.orphanSessionId) line.orphanSessionId = String(item.orphanSessionId);
                  if (item?.detail !== undefined) line.detail = item.detail;
                  send(line);
                },
                onStopped: (stopMode) => send({ type: 'stopped', mode: stopMode === 'discard' ? 'discard' : 'keep' }),
              },
              { ctx, config, controller, staging, logger, deps }
            );
            if (open && !clientSignal?.aborted && !disconnect.signal.aborted) {
              send({ type: 'outcome', outcome: result.outcome });
            }
          } catch (error) {
            // 编排层已经把绝大多数错误变成 outcome；这里只兜底未预料异常
            if (open && !clientSignal?.aborted && !disconnect.signal.aborted) {
              send({
                type: 'outcome',
                outcome: {
                  ok: false,
                  error: { reason: reasonOfError(error), message: errorText(error) },
                },
              });
            }
          } finally {
            finish();
          }
        })();
      },
      cancel() {
        open = false;
        try {
          disconnect.abort(new Error('client disconnected'));
        } catch {
          /* 忽略 */
        }
      },
    });
    return new Response(stream, { status: 200, headers: NDJSON_HEADERS });
  }

  async function stopHandler(request) {
    if (request?.method && request.method !== 'POST') {
      return jsonResponse(405, failureJson(EC.INVALID_ARGUMENT, 'use POST for /stop'));
    }
    if (mediaTypeOf(request) !== 'application/json') {
      return jsonResponse(415, failureJson(EC.INVALID_ARGUMENT, 'content-type must be application/json'));
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(400, failureJson(EC.INVALID_ARGUMENT, 'request body must be valid JSON'));
    }
    if (!isPlainObject(body) || (body.mode !== 'keep' && body.mode !== 'discard')) {
      return jsonResponse(400, failureJson(EC.INVALID_ARGUMENT, "mode must be 'keep' or 'discard'"));
    }
    return jsonResponse(200, controller.requestStop(body.mode));
  }

  async function stateHandler(request) {
    if (request?.method && request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse(405, failureJson(EC.INVALID_ARGUMENT, 'use GET for /state'));
    }
    return jsonResponse(200, { ok: true, value: controller.state() });
  }

  const handlers = { inspect: inspectHandler, import: importHandler, stop: stopHandler, state: stateHandler };
  return {
    ...handlers,
    handlers,
    routes: [
      { path: ROUTES.inspect, methods: ['POST'], requestBody: 'streaming', fetch: inspectHandler },
      { path: ROUTES.import, methods: ['POST'], requestBody: 'buffered', fetch: importHandler },
      { path: ROUTES.stop, methods: ['POST'], requestBody: 'buffered', fetch: stopHandler },
      { path: ROUTES.state, methods: ['GET'], requestBody: 'buffered', fetch: stateHandler },
    ],
  };
}

/**
 * 在 DSH 的 `ctx.connection.fetch` 上注册全部路由。
 *
 * 优先用 `ctx.inject(['connection'], scope => ...)`（没有 connection 的组合里插件仍以「仅工具」激活，
 * 连接服务出现/重载时自动注册/注销）；最小 stub 或旧宿主没有 inject 时，若 connection 已存在则直接注册。
 * 每个路由都通过 `scope.effect(() => register(...), label)` 绑定生命周期（卸载即注销）。
 *
 * @param {object} ctx
 * @param {object} options - 同 createRouteHandlers（可传 `handlers` 复用已建处理器）
 * @returns {object|undefined} inject 返回的 fiber（若有）
 */
export function registerHostRoutes(ctx, options = {}) {
  const handlers = options.handlers ?? createRouteHandlers(options);
  const routes = handlers.routes ?? [];

  const registerWith = (scope) => {
    const connection = scope?.connection ?? (typeof scope?.get === 'function' ? scope.get('connection') : undefined);
    const registry = connection?.fetch;
    if (!registry || typeof registry.register !== 'function') return;
    for (const route of routes) {
      const label = `dsh-deepseek-import: ${route.path.slice(ROUTE_PREFIX.length + 1)} route`;
      if (typeof scope?.effect === 'function') {
        scope.effect(() => registry.register(route), label);
      } else {
        registry.register(route);
      }
    }
  };

  if (typeof ctx?.inject === 'function') {
    return ctx.inject(['connection'], (scope) => {
      registerWith(scope ?? ctx);
    });
  }
  if (typeof ctx?.get === 'function' && ctx.get('connection')) {
    registerWith(ctx);
  } else if (ctx?.connection) {
    registerWith(ctx);
  }
  return undefined;
}
