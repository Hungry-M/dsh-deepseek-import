/**
 * staging.mjs — 0.6 Host 路由的上传暂存与 inspect token 表（零依赖，Node ≥22）
 *
 * `/inspect` 把上传的导出文件（JSON 或官方 ZIP）流式写进 staging 目录的临时文件，
 * 解析成功后发一个一次性 token；`/import` 凭 token 找到同一个临时文件再导入。
 *
 * 设计要点：
 * - 临时文件永远落在专用 staging 目录，文件名 `dsh-import-<uuid>.upload`，开 `wx`（0o600）；
 *   目录 `0o700`。只有专用前缀的文件会被清理，不会误删目录里别人的东西。
 * - 上传流式写入并强制 `maxUploadBytes`（默认 512 MiB）；超限立即取消请求体、删掉半个文件。
 * - token 表只在内存里：TTL 默认 10 分钟，最多 3 个（超出淘汰最旧的），总暂存字节也设上限。
 * - 清理时机：每个请求顺手 sweep 过期 token/孤儿文件、启动（init）清掉上次进程遗留的
 *   `dsh-import-*` 文件、插件卸载 dispose 清空全部 token 与文件、可选的 unref 定时器定期 sweep。
 * - 不依赖任何第三方包；所有失败统一抛 `StagingError(reason, message)`，reason 直接是
 *   NDJSON/JSON 协议里的 reason（too-large / staging-failed / cancelled）。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** 单个上传文件的默认上限：512 MiB（JSON 导出通常 < 50 MB；官方 ZIP 可能很大，可用配置放宽） */
export const DEFAULT_MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
/** inspect token 默认有效期：10 分钟 */
export const DEFAULT_INSPECT_TOKEN_TTL_MS = 10 * 60 * 1000;
/** 同时最多保留几个 inspect token（暂存文件） */
export const DEFAULT_MAX_TOKENS = 3;
/** staging 目录里临时文件的前缀；清理只认这个前缀 */
export const STAGING_FILE_PREFIX = 'dsh-import-';
/** 后台 sweep 间隔（unref 定时器，不阻止进程退出） */
export const DEFAULT_SWEEP_INTERVAL_MS = 60 * 1000;

/** 暂存 / 上传失败；`reason` 是协议里的稳定字符串 */
export class StagingError extends Error {
  constructor(reason, message, details) {
    super(message);
    this.name = 'StagingError';
    this.reason = reason;
    this.code = reason;
    if (details !== undefined) this.details = details;
  }
}

/** 正整数或回退默认值 */
function positiveInt(value, fallback) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  return fallback;
}

/**
 * 默认 staging 目录。
 *
 * 优先 `DSH_DEEPSEEK_IMPORT_STAGING_DIR`，否则 `<DSH_HOME>/cache/dsh-deepseek-import`
 * （没设 DSH_HOME 时用 `~/.dsh/cache/dsh-deepseek-import`）。
 * 不用 `os.tmpdir()` 作默认：某些平台 tmp 是内存盘，放几百 MB 的上传会吃内存；
 * 放在 DSH 自己的缓存目录下既持久又容易定位清理。可用 config.stagingDirectory 覆盖。
 */
export function defaultStagingDirectory(env = process.env, home = os.homedir()) {
  const fromEnv = env?.DSH_DEEPSEEK_IMPORT_STAGING_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return path.resolve(fromEnv.trim());
  const dshHome = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() ? env.DSH_HOME.trim() : path.join(home, '.dsh');
  return path.join(path.resolve(dshHome), 'cache', 'dsh-deepseek-import');
}

/** 把插件 config 里的 staging 相关字段整理成完整配置（未知字段忽略） */
export function resolveStagingConfig(config = {}, env = process.env, home = os.homedir()) {
  const c = config && typeof config === 'object' ? config : {};
  const maxUploadBytes = positiveInt(c.maxUploadBytes, DEFAULT_MAX_UPLOAD_BYTES);
  const tokenTtlMs = positiveInt(c.inspectTokenTtlMs ?? c.tokenTtlMs, DEFAULT_INSPECT_TOKEN_TTL_MS);
  const maxTokens = positiveInt(c.maxStagedTokens ?? c.maxTokens, DEFAULT_MAX_TOKENS);
  const maxStagedBytes = positiveInt(c.maxStagedBytes, maxUploadBytes);
  const directory = path.resolve(
    typeof c.stagingDirectory === 'string' && c.stagingDirectory.trim()
      ? c.stagingDirectory.trim()
      : defaultStagingDirectory(env, home)
  );
  const sweepIntervalMs = positiveInt(c.sweepIntervalMs, DEFAULT_SWEEP_INTERVAL_MS);
  const staleFileMs = positiveInt(c.staleFileMs, Math.max(tokenTtlMs, DEFAULT_SWEEP_INTERVAL_MS));
  return {
    directory,
    maxUploadBytes,
    tokenTtlMs,
    maxTokens,
    maxStagedBytes: Math.max(maxStagedBytes, maxUploadBytes),
    sweepIntervalMs,
    staleFileMs,
    autoSweep: c.autoSweep !== false,
  };
}

/** 显示用文件名：只取 basename、去掉控制字符、限长；绝不参与临时路径拼接 */
export function sanitizeFileName(name, fallback = 'upload') {
  let base = typeof name === 'string' ? name : '';
  // 统一分隔符后再取最后一段，兼容 Windows / POSIX 路径
  base = base.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  // 去掉控制字符与非法文件名字符（保留中文、空格、括号等）
  base = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  if (base === '.' || base === '..') base = '';
  if (base.length > 180) {
    const ext = path.extname(base).slice(0, 12);
    base = base.slice(0, 180 - ext.length) + ext;
  }
  return base || fallback;
}

/** 把 web ReadableStream / Node Readable / 异步可迭代对象统一成 reader 接口 */
function getBodyReader(body) {
  if (body === null || body === undefined) return null;
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    return {
      read: () => reader.read(),
      cancel: async (reason) => {
        try {
          await reader.cancel(reason);
        } catch {
          /* 取消失败不影响清理 */
        }
      },
    };
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const iterator = body[Symbol.asyncIterator]();
    return {
      read: async () => {
        const next = await iterator.next();
        return next.done ? { done: true, value: undefined } : { done: false, value: next.value };
      },
      cancel: async () => {
        try {
          if (typeof iterator.return === 'function') await iterator.return();
          if (typeof body.destroy === 'function') body.destroy();
        } catch {
          /* 忽略 */
        }
      },
    };
  }
  throw new StagingError('staging-failed', 'request body is not a readable stream');
}

function abortReason(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  if (reason !== undefined) {
    const error = new Error(String(reason));
    error.name = 'AbortError';
    return error;
  }
  const error = new Error('the upload was aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * 把一个请求体流式写进 staging 目录里的临时文件。
 *
 * @param {object} options
 * @param {string} options.directory - staging 目录
 * @param {ReadableStream|import('node:stream').Readable|AsyncIterable<Uint8Array>|null} options.body - 请求体
 * @param {number} options.limit - 字节上限
 * @param {AbortSignal} [options.signal] - 取消（客户端断开 / 插件卸载）
 * @param {number|string|null} [options.contentLength] - Content-Length（可提前拒绝过大）
 * @param {string} [options.prefix] - 临时文件前缀
 * @returns {Promise<{path:string, size:number}>}
 * @throws {StagingError} `too-large` / `staging-failed` / `cancelled`
 */
export async function stageUploadToFile(options) {
  const {
    directory,
    body,
    limit,
    signal,
    contentLength = null,
    prefix = STAGING_FILE_PREFIX,
  } = options;
  const maxBytes = positiveInt(limit, DEFAULT_MAX_UPLOAD_BYTES);
  const declared = Number(contentLength);
  if (contentLength !== null && contentLength !== undefined && contentLength !== '' && Number.isFinite(declared) && declared > maxBytes) {
    try {
      if (body && typeof body.cancel === 'function') await body.cancel();
      else if (body && typeof body.getReader === 'function') await body.cancel().catch(() => undefined);
    } catch {
      /* 忽略取消失败 */
    }
    throw new StagingError('too-large', `the upload exceeds the ${maxBytes}-byte limit (declared ${declared} bytes)`);
  }
  if (signal?.aborted) throw abortReason(signal);

  const filePath = path.join(directory, `${prefix}${randomUUID()}.upload`);
  let file = null;
  let reader = null;
  let written = 0;
  let completed = false;
  let onAbort = null;

  const cleanupPartial = async () => {
    try {
      reader?.cancel('upload failed');
    } catch {
      /* 忽略 */
    }
    try {
      await file?.close();
    } catch {
      /* 忽略 */
    }
    file = null;
    try {
      await fsp.unlink(filePath);
    } catch {
      /* 可能还没创建或已删 */
    }
  };

  try {
    try {
      await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
      file = await fsp.open(filePath, 'wx', 0o600);
    } catch (error) {
      throw new StagingError('staging-failed', `cannot create the staging file in ${directory}: ${error?.message ?? error}`, { cause: error });
    }

    reader = getBodyReader(body);
    if (reader && signal) {
      onAbort = () => {
        // 取消正在等待的 read：关闭底层流，循环里的 signal 检查/拒绝会接手清理
        Promise.resolve(reader?.cancel(abortReason(signal))).catch(() => undefined);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (reader) {
      for (;;) {
        if (signal?.aborted) throw abortReason(signal);
        let chunk;
        try {
          chunk = await reader.read();
        } catch (error) {
          if (signal?.aborted) throw abortReason(signal);
          throw new StagingError('staging-failed', `reading the upload failed: ${error?.message ?? error}`, { cause: error });
        }
        if (chunk.done) break;
        const value = chunk.value;
        const buffer = Buffer.isBuffer(value)
          ? value
          : typeof value === 'string'
            ? Buffer.from(value, 'utf8')
            : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        written += buffer.length;
        if (written > maxBytes) {
          throw new StagingError('too-large', `the upload exceeds the ${maxBytes}-byte limit`);
        }
        try {
          await file.writeFile(buffer);
        } catch (error) {
          if (signal?.aborted) throw abortReason(signal);
          throw new StagingError('staging-failed', `writing the staging file failed: ${error?.message ?? error}`, { cause: error });
        }
      }
    }
    if (signal?.aborted) throw abortReason(signal);
    try {
      await file.close();
    } catch (error) {
      throw new StagingError('staging-failed', `closing the staging file failed: ${error?.message ?? error}`, { cause: error });
    }
    file = null;
    completed = true;
    return { path: filePath, size: written };
  } catch (error) {
    await cleanupPartial();
    if (error instanceof StagingError) throw error;
    if (signal?.aborted) throw abortReason(signal);
    throw new StagingError('staging-failed', `staging the upload failed: ${error?.message ?? error}`, { cause: error });
  } finally {
    if (onAbort && signal) signal.removeEventListener('abort', onAbort);
    if (!completed && reader) {
      try {
        await reader.cancel('staging failed');
      } catch {
        /* 忽略 */
      }
    }
  }
}

/**
 * 创建 staging 存储：目录清理 + token 表 + 上传暂存。
 *
 * @param {object} [config] - 插件 config（见 resolveStagingConfig）
 * @param {object} [deps] - 测试注入：`{now, logger, env, home}`
 * @returns {ReturnType<typeof createStaging>} staging 控制器
 */
export function createStaging(config = {}, deps = {}) {
  const cfg = resolveStagingConfig(config, deps.env ?? process.env, deps.home ?? os.homedir());
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const logger = deps.logger ?? { warn() {}, error() {} };
  /** @type {Map<string, {token:string, path:string, fileName:string, kind:string, rows:Array, conversationCount:number, size:number, createdAt:number, expiresAt:number}>} */
  const tokens = new Map();
  let bytes = 0;
  let disposed = false;
  let initialized = false;
  let initPromise = null;
  let timer = null;

  const filePathOf = (entry) => entry.path;

  async function unlinkEntry(entry) {
    if (!entry) return;
    try {
      await fsp.unlink(entry.path);
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.(`dsh-deepseek-import: could not remove staged file ${entry.path}: ${error?.message ?? error}`);
    }
  }

  async function dropEntry(token, { unlink = true } = {}) {
    const entry = tokens.get(token);
    if (!entry) return null;
    tokens.delete(token);
    bytes = Math.max(0, bytes - entry.size);
    if (unlink) await unlinkEntry(entry);
    return entry;
  }

  /** 过期 token 出表并删文件 */
  async function sweepExpired() {
    const current = now();
    let removed = 0;
    for (const [token, entry] of [...tokens.entries()]) {
      if (current >= entry.expiresAt) {
        await dropEntry(token, { unlink: true });
        removed += 1;
      }
    }
    return removed;
  }

  /** 清理专用前缀的孤儿文件（不属于任何存活 token） */
  async function sweepOrphanFiles({ all = false } = {}) {
    let names = [];
    try {
      names = await fsp.readdir(cfg.directory);
    } catch (error) {
      if (error?.code === 'ENOENT') return 0;
      logger.warn?.(`dsh-deepseek-import: could not list staging directory ${cfg.directory}: ${error?.message ?? error}`);
      return 0;
    }
    const live = new Set([...tokens.values()].map(filePathOf));
    const current = now();
    let removed = 0;
    for (const name of names) {
      if (!name.startsWith(STAGING_FILE_PREFIX)) continue;
      const full = path.join(cfg.directory, name);
      if (live.has(full)) continue;
      try {
        if (!all) {
          const stat = await fsp.stat(full);
          if (!stat.isFile()) continue;
          if (current - stat.mtimeMs < cfg.staleFileMs) continue;
        }
        await fsp.unlink(full);
        removed += 1;
      } catch (error) {
        if (error?.code !== 'ENOENT') logger.warn?.(`dsh-deepseek-import: could not remove stale staged file ${full}: ${error?.message ?? error}`);
      }
    }
    return removed;
  }

  /** 启动清理：清掉上次进程遗留的 dsh-import-* 文件（此时 token 表必为空） */
  async function init() {
    if (initialized) return initPromise;
    initialized = true;
    initPromise = (async () => {
      await sweepOrphanFiles({ all: true }).catch(() => 0);
      if (cfg.autoSweep && !timer && typeof setInterval === 'function') {
        timer = setInterval(() => {
          void sweep().catch(() => undefined);
        }, cfg.sweepIntervalMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
    })();
    return initPromise;
  }

  /** 清过期 token + 清扫孤儿文件；每次请求/定时器调用 */
  async function sweep() {
    if (disposed) return 0;
    const expired = await sweepExpired();
    const orphans = await sweepOrphanFiles({ all: false });
    return expired + orphans;
  }

  /** 取 staging 配置（只读副本） */
  function getConfig() {
    return { ...cfg };
  }

  /**
   * 流式暂存一次上传。
   * @param {{body:any, contentLength?:number|string|null, fileName?:string, signal?:AbortSignal, limit?:number}} request
   * @returns {Promise<{path:string, size:number, fileName:string}>}
   */
  async function stageUpload(request = {}) {
    if (disposed) throw new StagingError('cancelled', 'the import service is shutting down');
    await init();
    await sweep();
    const limit = Math.min(positiveInt(request.limit, cfg.maxUploadBytes), cfg.maxUploadBytes);
    const staged = await stageUploadToFile({
      directory: cfg.directory,
      body: request.body,
      limit,
      signal: request.signal,
      contentLength: request.contentLength ?? null,
      prefix: STAGING_FILE_PREFIX,
    });
    return { ...staged, fileName: sanitizeFileName(request.fileName, 'upload') };
  }

  /** 为一次成功 inspect 登记 token；超出数量/字节上限时淘汰最旧的 token（连同文件） */
  async function putToken(input = {}) {
    if (disposed) throw new StagingError('cancelled', 'the import service is shutting down');
    await init();
    await sweepExpired();
    const filePath = String(input.path ?? '');
    if (!filePath) throw new StagingError('staging-failed', 'putToken requires a staged file path');
    const size = positiveInt(input.size, 0);
    if (size > cfg.maxStagedBytes) {
      await fsp.unlink(filePath).catch(() => undefined);
      throw new StagingError('too-large', `the staged file exceeds the ${cfg.maxStagedBytes}-byte staging limit`);
    }
    // 淘汰最旧的 token，直到数量与字节都在上限内
    while (tokens.size > 0 && (tokens.size >= cfg.maxTokens || bytes + size > cfg.maxStagedBytes)) {
      const oldest = tokens.keys().next().value;
      await dropEntry(oldest, { unlink: true });
    }
    const token = randomUUID();
    const createdAt = now();
    const entry = {
      token,
      path: filePath,
      fileName: sanitizeFileName(input.fileName, 'upload'),
      kind: input.kind === 'zip' ? 'zip' : 'json',
      rows: Array.isArray(input.rows) ? input.rows : [],
      conversationCount: Number.isFinite(input.conversationCount) ? input.conversationCount : Array.isArray(input.rows) ? input.rows.length : 0,
      size,
      createdAt,
      expiresAt: createdAt + cfg.tokenTtlMs,
    };
    tokens.set(token, entry);
    bytes += size;
    return { ...entry, rows: [...entry.rows] };
  }

  /**
   * 查 token（不消费）：过期则删除并返回 token-expired；未知返回 token-not-found。
   * @returns {{ok:true, entry:object}|{ok:false, error:{reason:string, message:string}}}
   */
  async function peekToken(token) {
    await init();
    const key = typeof token === 'string' ? token : '';
    // 先直接判断这个 token 是否过期：即使 sweep 会清掉它，也要报 token-expired 而不是 token-not-found。
    const direct = key ? tokens.get(key) : undefined;
    if (direct && now() >= direct.expiresAt) {
      await dropEntry(key, { unlink: true });
      return { ok: false, error: { reason: 'token-expired', message: 'the import token has expired; inspect the file again' } };
    }
    await sweepExpired();
    if (!key || !tokens.has(key)) {
      return { ok: false, error: { reason: 'token-not-found', message: 'the import token is unknown or has already been used' } };
    }
    const entry = tokens.get(key);
    return { ok: true, entry: { ...entry, rows: [...entry.rows] } };
  }

  /** 消费 token（从表里移除，文件留给调用方在导入结束后 removeFile） */
  async function consumeToken(token) {
    const looked = await peekToken(token);
    if (!looked.ok) return looked;
    const entry = tokens.get(token);
    tokens.delete(token);
    bytes = Math.max(0, bytes - (entry?.size ?? 0));
    return { ok: true, entry: { ...looked.entry } };
  }

  /** 丢弃一个 token 及其文件 */
  async function discardToken(token) {
    const entry = tokens.get(token);
    if (!entry) return false;
    await dropEntry(token, { unlink: true });
    return true;
  }

  /** 删掉一个暂存文件；只允许删 staging 目录下、本模块前缀的文件 */
  async function removeFile(filePath) {
    if (typeof filePath !== 'string' || !filePath) return false;
    const resolved = path.resolve(filePath);
    const dir = path.resolve(cfg.directory);
    const rel = path.relative(dir, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !path.basename(resolved).startsWith(STAGING_FILE_PREFIX)) return false;
    try {
      await fsp.unlink(resolved);
      return true;
    } catch (error) {
      return error?.code === 'ENOENT' ? false : false;
    }
  }

  function stats() {
    return {
      directory: cfg.directory,
      tokens: tokens.size,
      bytes,
      maxTokens: cfg.maxTokens,
      maxStagedBytes: cfg.maxStagedBytes,
      maxUploadBytes: cfg.maxUploadBytes,
      tokenTtlMs: cfg.tokenTtlMs,
      disposed,
    };
  }

  /** 卸载：清掉全部 token 与暂存文件（含上次遗留），停掉定时器 */
  async function dispose() {
    if (disposed) return;
    disposed = true;
    if (timer && typeof clearInterval === 'function') {
      clearInterval(timer);
      timer = null;
    }
    for (const token of [...tokens.keys()]) {
      await dropEntry(token, { unlink: true });
    }
    await sweepOrphanFiles({ all: true }).catch(() => 0);
  }

  return {
    config: cfg,
    getConfig,
    init,
    sweep,
    stageUpload,
    putToken,
    peekToken,
    consumeToken,
    discardToken,
    removeFile,
    stats,
    dispose,
    // 测试/诊断用
    _tokens: tokens,
  };
}

/** 同步判断 `fs.existsSync` 风格的 staging 目录是否存在（诊断/测试用） */
export function stagingDirectoryExists(directory) {
  try {
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}
