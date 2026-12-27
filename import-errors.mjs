/**
 * import-errors.mjs — 导入链路的错误分类（0.5.0）
 *
 * 以前失败只有一句自由文本：CLI 打印、TUI 打印、插件工具结果里各自散着。
 * 这里给每类失败一个稳定的 code（与官方导入器同名，脚本/--json 可消费），
 * 同时保留人读的 message。TUI / Host 插件 / CLI 共用同一组 code。
 *
 * 只列我们真的会产生的；官方有而这里没有的（busy / signed-out 等）不属于本工具。
 */

export const IMPORT_ERROR_CODES = Object.freeze({
  /** 文件/条目过大（超过我们设的上限） */
  TOO_LARGE: 'too-large',
  /** 不是能读的 ZIP / ZIP 目录坏了 / 条目无法解压 */
  UNREADABLE_ARCHIVE: 'unreadable-archive',
  /** 官方导出缺 manifest.json（或它不是合法 JSON） */
  MISSING_MANIFEST: 'missing-manifest',
  /** 官方导出缺 chat_session_index.json */
  MISSING_INDEX: 'missing-index',
  /** manifest.json 的 export_format_version 不是 3 */
  UNSUPPORTED_VERSION: 'unsupported-version',
  /** 索引里没有任何会话，或选中的会话都没有可用内容 */
  NO_CONVERSATIONS: 'no-conversations',
  /** 目标工作区不存在 / 未登记 */
  WORKSPACE_NOT_FOUND: 'workspace-not-found',
  /** --only / --pick 没匹配到任何会话 */
  NO_MATCH: 'no-match',
  /** 命令行参数互相矛盾或格式不对 */
  INVALID_ARGUMENT: 'invalid-argument',
  /** 没指定文件，也没有可自动选的导出 */
  NO_INPUT: 'no-input',
  /** 读取本地导出文件失败 */
  READ_FAILED: 'read-failed',
  /** 写入会话或 workspace.json 失败 */
  WRITE_FAILED: 'write-failed',
  /** 独立导入器检测到 DSH 正在运行；此时它写回的 workspace.json 会覆盖本次登记 */
  HOST_RUNNING: 'host-running',
  // ---- 0.6 Host 链路 / 路由（B+E）：以下为追加的稳定 reason，旧 code 不变 ----
  /** 同一时间只允许一个导入：UI 或工具正在跑另一次导入 */
  BUSY: 'busy',
  /** /inspect 拿到的 token 不存在（已导入、已过期或服务重启过） */
  TOKEN_NOT_FOUND: 'token-not-found',
  /** /inspect 拿到的 token 已超过 TTL */
  TOKEN_EXPIRED: 'token-expired',
  /** Host 写入链所需的服务（sessionData/agents/workspaceRegistry）在当前组合里缺失 */
  HOST_UNAVAILABLE: 'host-unavailable',
  /** 用户选择「停止并丢弃」：本次写出的会话已从工作区移除并归档（磁盘文件仍在） */
  STOPPED_DISCARDED: 'stopped-discarded',
  /** 既不是可识别的 JSON 导出，也不是官方 ZIP（/inspect 上传的文件） */
  UNSUPPORTED_FILE: 'unsupported-file',
  /** 上传/写入或运行被取消（客户端断开、插件卸载、AbortSignal） */
  CANCELLED: 'cancelled',
  /** 上传暂存到 staging 目录失败（磁盘/权限） */
  STAGING_FAILED: 'staging-failed',
  /** /stop 时没有正在运行的导入 */
  NOT_RUNNING: 'not-running',
  /** 单个会话被跳过（不算致命，放在 warnings/skipped 里） */
  SKIPPED: 'skipped',
});

/**
 * 0.6 Host 路由 / 控制器会用到的 reason（追加集合；`describeImportError` 认识的 code 也包含它们）。
 * 值全部落在 `IMPORT_ERROR_CODES` 里，便于 `--json` / NDJSON / 工具结果共用同一套字符串。
 */
export const HOST_IMPORT_REASONS = Object.freeze([
  'busy',
  'token-not-found',
  'token-expired',
  'host-unavailable',
  'stopped-discarded',
  'unsupported-file',
  'cancelled',
  'staging-failed',
  'not-running',
]);

/** 带 code 的导入错误；`toJSON()` 直接进 --json 的 error 字段 */
export class ImportError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ImportError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

/** 把任意异常整理成 { code, message }：认不出的 code 一律归为 internal-error */
export function describeImportError(error) {
  if (error instanceof ImportError) return error.toJSON();
  const known = new Set(Object.values(IMPORT_ERROR_CODES));
  const code = typeof error?.code === 'string' && known.has(error.code) ? error.code : 'internal-error';
  return { code, message: String(error?.message ?? error) };
}

/** 人类可读的一行：`✗ [too-large] ...` */
export function formatImportError(error) {
  const info = describeImportError(error);
  return `✗ [${info.code}] ${info.message}`;
}
