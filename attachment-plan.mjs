/**
 * attachment-plan.mjs — 0.6 F：两阶段附件（先 plan、再 save）与 --text-only。
 *
 * 0.5 的 buildEvents 一边生成事件一边写附件文件，导致：
 * - 不知道整条会话有哪些附件、无法在落盘前做 dry-run / 进度 / 失败汇总；
 * - 只按消息内序号命名，跨消息会撞名并依赖 existsSync 计数；
 * - 官方 ZIP 里的图片（FILE.export_path）只留名字，不落盘。
 *
 * 0.6 拆成两阶段：
 *   Phase A：planAttachments({ conversations, sessionIds, workspacePath, sidecarRoot, textOnly })
 *            只扫描「保留下来的消息」，给每个附件条目定型（save / placeholder / skip）与
 *            确定性的目标文件名，不碰磁盘、不读 ZIP 条目。
 *   Phase B：saveAttachments(plan, { readEntry, dryRun, signal, shouldStop, onProgress })
 *            写 data-url 字节、通过 readEntry 读取官方 ZIP 条目字节；只读/写操作都在这一步。
 *   Phase C：attachmentLinesForMessage(...) 给 buildEvents 注入正文行；
 *            attachmentSummary(...) 给 outcome / manifest 汇总。
 *
 * 附件来源（中间模型 message.files，见 docs/misc/0.6-spec-core.md §2.2）：
 * - 扩展 JSON：{ name, mime?, size?, dataUrl?, url? }
 * - 官方 ZIP： { name, size?, mime?, fileId?, exportPath?, isImage? }
 *
 * 规则摘要：
 * - dataUrl 匹配 `^data:([^;,]+);base64,(.*)$` → save；
 * - exportPath 非空 → save（official-entry，任何有字节的附件都支持，不只图片）；
 * - 只有 url → placeholder（`[附件未下载：name（size） 原链接：url]`）；
 * - 什么字节来源都没有 → placeholder（`[附件未下载：name（size）]`）；
 * - 扩展入口保留 0.5 的图标过滤（通用名 + 二进制类型 + 小于 4 KiB → skip）；
 *   官方 FILE 是有字节的导出附件，不做图标过滤；
 * - `--text-only`：所有条目都只记名字/大小（action=skip, skipReason=text-only），
 *   不写文件、不读 ZIP 条目、正文不出附件行；图标过滤不生效（名字仍要进 manifest/memory）。
 * - 目标文件名：`<nn>-<base>.<ext>`，nn 是会话内「待落盘附件」的序号（从 01 起，2 位补零），
 *   base 沿用 0.5 的清洗规则，ext 来自 MIME 映射表 / 文件名；不依赖 existsSync，可重放。
 * - 失败（data-url 解码失败 / readEntry 缺失条目或报错 / 写入失败）不抛出：收集到
 *   failed 列表，对应条目仍生成占位行，其余附件继续处理。
 *
 * 关键集成约定：
 * - `messageIndex` 是 `conversation.messages` 里的下标；调用方必须传入 buildEvents 实际遍历的
 *   那份消息列表（扩展路径即 collapseVersions 之后的 active 列表；官方路径即选中分支）。
 * - 只有「有会话 id」的待落盘附件才需要 sessionId（旁挂目录 `<sidecarRoot>/<sessionId>/`）；
 *   占位/跳过/--text-only 不需要目录，但条目仍带 sessionId（没有则 null）。
 * - `attachmentSummary` 的 scoped 形态（传 conversationId）与 manifest.attachments 结构对齐
 *   （items 为 `{name,size,status,file?}`，failed 为 `{name,reason,code?}`）；global 形态
 *   （不传 conversationId）用于 outcome.attachments（items/failed 带 conversationId）。
 */

import fs from 'node:fs';
import path from 'node:path';

/** data URL 语法：`data:<mime>;base64,<payload>`（与 0.5 的 DATA_URL 一致，带 s 允许换行）。 */
const DATA_URL = /^data:([^;,]+);base64,(.*)$/s;

/** MIME → 扩展名；沿用 0.5 dsh-import.mjs 的映射表，保持命名兼容。 */
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/zip': 'zip',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

/** 0.5 图标过滤阈值：通用名 + 二进制类型 + 小于 4 KiB 视为站点图标。 */
const ICON_MAX_BYTES = 4096;

const SKIP_REASON_TEXT_ONLY = 'text-only';
const SKIP_REASON_ICON = 'icon';
const SKIP_REASON_NOT_KEPT = 'not-kept';

function nonEmpty(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function finiteSize(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

/** 与 0.5 的 humanSize 一致：B / KB(1 位小数) / MB(1 位小数)。 */
function humanSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 0.5 的图标过滤规则（只看原始条目字段）。 */
function isIconLike(entry) {
  const genericName = !entry.name || entry.name === 'image' || entry.name === 'icon';
  const binaryMime =
    !entry.mime || entry.mime === 'binary/octet-stream' || entry.mime === 'application/octet-stream';
  const size = finiteSize(entry.size) ?? 0;
  return genericName && binaryMime && size < ICON_MAX_BYTES;
}

/**
 * 官方 FILE 转换后的条目带 exportPath / fileId / isImage 字段（即使值是 null/undefined）。
 * 用「键存在」判断而不看值，这样 export_path 为 null 的官方附件走 metadata-only 占位，
 * 不会被图标过滤误吞。
 */
function isOfficialEntry(entry) {
  return Object.hasOwn(entry, 'exportPath') || Object.hasOwn(entry, 'fileId') || Object.hasOwn(entry, 'isImage');
}

/** 0.5 的 base 清洗规则（去扩展名 → 非法字符换 _ → 截 60 字）。 */
function baseFromName(rawName, fallback) {
  return (
    String(rawName || fallback)
      .replace(/\.[a-z0-9]{1,6}$/i, '')
      .replace(/[^\w\u4e00-\u9fa5.-]+/g, '_')
      .slice(0, 60) || fallback
  );
}

/** 0.5 的扩展名规则：MIME 映射表优先，其次文件名里的后缀，最后 bin。 */
function extFromNameAndMime(mime, rawName) {
  return (
    (mime && MIME_EXT[mime]) ||
    (typeof rawName === 'string' && rawName.match(/\.([a-z0-9]{1,6})$/i)?.[1]) ||
    'bin'
  );
}

/** 旁挂目录名安全检查：必须是单层目录名（会话 id 正常是 session-<uuid>）。 */
function isUsableDirName(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value !== '.' &&
    value !== '..' &&
    !/[\\/:*?"<>|\x00-\x1f]/.test(value) &&
    !/[. ]$/.test(value) &&
    !path.isAbsolute(value)
  );
}

/**
 * 严格解码 data URL 的 base64 载荷（写盘阶段用）。
 * Buffer.from 对非法字符会静默忽略，这里先校验，避免把乱码当附件存下来。
 * @returns {{ mime: string|null, bytes: Buffer }}
 */
function decodeDataUrl(dataUrl) {
  const match = typeof dataUrl === 'string' ? dataUrl.match(DATA_URL) : null;
  if (!match) throw new Error('data URL 格式不对');
  const payload = match[2].replace(/\s+/g, '');
  if (!payload) throw new Error('data URL 没有数据');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length % 4 === 1) {
    throw new Error('data URL 不是合法 base64');
  }
  if (payload.includes('=') && payload.length % 4 !== 0) {
    throw new Error('data URL 的 base64 填充不对');
  }
  return { mime: nonEmpty(match[1]), bytes: Buffer.from(payload, 'base64') };
}

function resolveSessionId(conversation, index, sessionIds) {
  let value;
  if (Array.isArray(sessionIds)) value = sessionIds[index];
  else if (sessionIds instanceof Map) value = sessionIds.get(conversation.id);
  else if (sessionIds && typeof sessionIds === 'object') value = sessionIds[conversation.id ?? index];
  if (value === undefined || value === null || value === '') value = conversation.sessionId;
  return typeof value === 'string' && value ? value : null;
}

/**
 * 附件正文占位行（未下载 / 失败）：`[附件未下载：name（size） 原链接：url]`。
 * 没有大小就不写括号；没有 url 就不写原链接。
 */
function placeholderLine(item) {
  const size = humanSize(item.size);
  const label = `${item.name || '附件'}${size ? `（${size}）` : ''}`;
  return `[附件未下载：${label}${item.url ? ` 原链接：${item.url}` : ''}]`;
}

/**
 * Phase A：为保留的消息规划附件。
 *
 * @param {object} input
 * @param {Array<{id?:string, sessionId?:string, messages?:Array<{files?:Array}>}>} input.conversations
 *        已裁剪 / 已选分支的对话（中间格式），按顺序扫描 messages[].files。
 * @param {string[]|Map<string,string>|Record<string,string>} [input.sessionIds]
 *        与 conversations 同序的会话 id（或按 conversationId 映射）；缺省读 conversation.sessionId。
 * @param {string} [input.workspacePath] 目标工作区；默认旁挂根为 `<workspacePath>/.dsh-imported`。
 * @param {string} [input.sidecarRoot] 旁挂根覆盖（对应 --sidecar-dir / --no-sidecar）。
 * @param {boolean} [input.textOnly=false] `--text-only`：全部只记名字/大小，不落盘。
 * @param {Array<{conversationId:string, name?:string, size?:number}>} [input.omitted]
 *        可选：不在保留消息里、但要在 manifest 里记「省略」的附件（如被截断的前缀）。
 *        生成 action=skip、skipReason=not-kept（--text-only 时为 text-only）的条目。
 * @returns {{items:Array, counts:{total:number,save:number,placeholder:number,skip:number},
 *            textOnly:boolean, workspacePath:string|null, sidecarRoot:string}}
 */
export function planAttachments({
  conversations = [],
  sessionIds = null,
  workspacePath = null,
  sidecarRoot = null,
  textOnly = false,
  omitted = [],
} = {}) {
  const textOnlyMode = textOnly === true;

  let root;
  let workspace = null;
  if (sidecarRoot) {
    root = path.resolve(String(sidecarRoot));
    workspace = workspacePath ? path.resolve(String(workspacePath)) : null;
  } else if (workspacePath) {
    workspace = path.resolve(String(workspacePath));
    root = path.join(workspace, '.dsh-imported');
  } else {
    throw new Error('planAttachments: 需要 workspacePath 或 sidecarRoot 才能确定附件落盘目录');
  }

  const items = [];
  const sequenceBySession = new Map();
  const sessionByConversation = new Map();
  let saveCount = 0;
  let placeholderCount = 0;
  let skipCount = 0;

  const list = Array.isArray(conversations) ? conversations : [];
  for (let ci = 0; ci < list.length; ci++) {
    const conversation = list[ci] || {};
    const conversationId = String(conversation.id ?? `anon-${ci}`);
    const sessionId = resolveSessionId(conversation, ci, sessionIds);
    sessionByConversation.set(conversationId, sessionId);
    const messages = Array.isArray(conversation.messages) ? conversation.messages : [];

    for (let mi = 0; mi < messages.length; mi++) {
      const files = Array.isArray(messages[mi]?.files) ? messages[mi].files : [];
      for (let fi = 0; fi < files.length; fi++) {
        const entry = files[fi];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

        const rawName = typeof entry.name === 'string' ? entry.name : '';
        const name = rawName.trim() ? rawName : '附件';
        const size = finiteSize(entry.size);
        const rawMime = nonEmpty(entry.mime);
        const url = nonEmpty(entry.url);
        const exportPath = nonEmpty(entry.exportPath);
        const dataMatch = typeof entry.dataUrl === 'string' ? entry.dataUrl.match(DATA_URL) : null;
        const officialShape = isOfficialEntry(entry);

        // 字节来源：data URL > 官方 ZIP 条目 > 仅链接 > 仅元数据。
        let source;
        let mime;
        if (dataMatch) {
          source = 'data-url';
          mime = nonEmpty(dataMatch[1]) ?? rawMime;
        } else if (exportPath) {
          source = 'official-entry';
          mime = rawMime;
        } else if (url) {
          source = 'url-only';
          mime = rawMime;
        } else {
          source = 'metadata-only';
          mime = rawMime;
        }

        let action;
        let skipReason;
        if (textOnlyMode) {
          action = 'skip';
          skipReason = SKIP_REASON_TEXT_ONLY;
        } else if (!officialShape && isIconLike(entry)) {
          action = 'skip';
          skipReason = SKIP_REASON_ICON;
        } else if (source === 'data-url' || source === 'official-entry') {
          action = 'save';
        } else {
          action = 'placeholder';
        }

        let targetRel = null;
        let targetAbs = null;
        if (action === 'save') {
          if (!isUsableDirName(sessionId)) {
            throw new Error(
              `planAttachments: 会话 ${conversationId} 缺少可用的 sessionId，无法确定附件落盘目录`
            );
          }
          // 序号只分配給真正待落盘的附件：占位 / 图标跳过不占号，文件名连续且可重放。
          const seq = (sequenceBySession.get(sessionId) ?? 0) + 1;
          sequenceBySession.set(sessionId, seq);
          const nn = String(seq).padStart(2, '0');
          const base = baseFromName(rawName, `attachment-${fi + 1}`);
          const ext = extFromNameAndMime(mime, rawName);
          const fileName = `${nn}-${base}.${ext}`;
          targetRel = `${sessionId}/${fileName}`;
          targetAbs = path.join(root, sessionId, fileName);
        }

        if (action === 'save') saveCount += 1;
        else if (action === 'placeholder') placeholderCount += 1;
        else skipCount += 1;

        items.push({
          key: `${conversationId}:${mi}:${fi}`,
          conversationId,
          messageIndex: mi,
          fileIndex: fi,
          sessionId,
          name,
          size,
          mime,
          source,
          ...(action === 'save' && source === 'data-url' ? { dataUrl: entry.dataUrl } : {}),
          ...(action !== 'skip' && url ? { url } : {}),
          ...(action === 'save' && source === 'official-entry' ? { exportPath } : {}),
          targetRel,
          targetAbs,
          action,
          ...(skipReason ? { skipReason } : {}),
        });
      }
    }
  }

  // 可选扩展：被截断 / 未保留消息里的附件只记名字与大小，供 manifest 记「省略」。
  for (let oi = 0; oi < (Array.isArray(omitted) ? omitted.length : 0); oi++) {
    const entry = omitted[oi] || {};
    const rawName = typeof entry.name === 'string' ? entry.name : '';
    const name = rawName.trim() ? rawName : '附件';
    const conversationId = String(entry.conversationId ?? '');
    skipCount += 1;
    items.push({
      key: `${conversationId}:omitted:${oi}`,
      conversationId,
      messageIndex: null,
      fileIndex: null,
      sessionId: sessionByConversation.get(conversationId) ?? null,
      name,
      size: finiteSize(entry.size),
      mime: null,
      source: 'metadata-only',
      targetRel: null,
      targetAbs: null,
      action: 'skip',
      skipReason: textOnlyMode ? SKIP_REASON_TEXT_ONLY : SKIP_REASON_NOT_KEPT,
    });
  }

  return {
    items,
    counts: { total: items.length, save: saveCount, placeholder: placeholderCount, skip: skipCount },
    textOnly: textOnlyMode,
    workspacePath: workspace,
    sidecarRoot: root,
  };
}

/**
 * Phase B：执行附件落盘。
 *
 * - 不抛异常：单个附件失败进 failed 列表 + outcomes，其余继续。
 * - 不创建旁挂目录，除非真的写出了文件（`readEntry` 也不调用于占位/跳过/--text-only）。
 * - 失败/占位不占磁盘，文件名序号已在 Phase A 固定，重放结果一致。
 * - `signal` / `shouldStop`：每个条目开始前检查；停止后不再读写，剩余条目记为
 *   skipped(stopped) / placeholder；已写出的文件由调用方按 stop 的 keep/discard 语义清理。
 *
 * @param {ReturnType<typeof planAttachments>} plan
 * @param {object} [options]
 * @param {(exportPath:string, ctx:{signal:AbortSignal|null}) => Buffer|Uint8Array|null|Promise<Buffer|Uint8Array|null>} [options.readEntry]
 *        读取官方 ZIP 附件条目字节；条目不存在返回 null（archive.read 语义）。
 * @param {boolean} [options.dryRun=false] 只走一遍状态（不读不写）；save 条目记为 skipped(dry-run)。
 * @param {AbortSignal|null} [options.signal]
 * @param {(() => boolean|Promise<boolean>)|null} [options.shouldStop]
 * @param {((progress:{done:number,total:number,conversationId:string,messageIndex:number|null,fileIndex:number|null,name:string,status:string}) => void|Promise<void>)|null} [options.onProgress]
 * @returns {Promise<{outcomes:Map<string,{status:'saved'|'placeholder'|'skipped'|'failed',path?:string,reason?:string,code?:string}>,
 *   saved:number, omitted:number, failed:Array<{conversationId:string,name:string,reason:string,code?:string}>,
 *   stopped:boolean, dryRun:boolean, textOnly:boolean}>}
 */
export async function saveAttachments(plan, options = {}) {
  const {
    readEntry = null,
    dryRun = false,
    signal = null,
    shouldStop = null,
    onProgress = null,
  } = options || {};
  const items = Array.isArray(plan?.items) ? plan.items : [];
  const textOnlyMode = plan?.textOnly === true;
  const total = items.length;
  const outcomes = new Map();
  const failed = [];
  let saved = 0;
  let stopped = false;

  // --text-only：不读不写（即使被误调用），所有条目统一记为 skipped(text-only)。
  if (textOnlyMode) {
    for (const item of items) {
      outcomes.set(item.key, { status: 'skipped', reason: SKIP_REASON_TEXT_ONLY });
    }
    return { outcomes, saved: 0, omitted: total, failed, stopped: false, dryRun: Boolean(dryRun), textOnly: true };
  }

  const recordFailure = (item, reason, code) => {
    failed.push({
      conversationId: item.conversationId,
      name: item.name,
      reason,
      ...(code ? { code } : {}),
    });
    return { status: 'failed', reason, ...(code ? { code } : {}) };
  };

  const writeBytes = (item, bytes) => {
    try {
      fs.mkdirSync(path.dirname(item.targetAbs), { recursive: true });
      fs.writeFileSync(item.targetAbs, bytes);
    } catch (error) {
      return recordFailure(item, `写入附件失败：${error?.message ?? error}`, 'write-failed');
    }
    return { status: 'saved', path: item.targetAbs };
  };

  const saveItem = async (item) => {
    if (item.source === 'data-url') {
      let bytes;
      try {
        bytes = decodeDataUrl(item.dataUrl).bytes;
      } catch (error) {
        return recordFailure(item, error?.message ?? String(error), 'read-failed');
      }
      return writeBytes(item, bytes);
    }
    if (item.source === 'official-entry') {
      if (typeof readEntry !== 'function') {
        return recordFailure(item, `缺少 readEntry，无法读取官方附件条目：${item.exportPath}`, 'read-failed');
      }
      let raw;
      try {
        raw = await readEntry(item.exportPath, { signal });
      } catch (error) {
        // 中止信号导致的读取失败不算附件失败：交给停止流程记为 skipped(stopped)。
        if (signal?.aborted) return null;
        const code = typeof error?.code === 'string' && error.code ? error.code : 'read-failed';
        return recordFailure(item, `读取附件条目失败：${error?.message ?? error}`, code);
      }
      if (raw === null || raw === undefined) {
        return recordFailure(item, `压缩包里没有附件条目：${item.exportPath}`, 'read-failed');
      }
      let bytes;
      if (Buffer.isBuffer(raw)) bytes = raw;
      else if (raw instanceof Uint8Array) bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      else return recordFailure(item, '附件条目内容不是二进制数据', 'read-failed');
      return writeBytes(item, bytes);
    }
    return recordFailure(item, `未知的附件来源：${item.source}`, 'read-failed');
  };

  const stopping = async () => {
    if (signal?.aborted) return true;
    if (typeof shouldStop === 'function' && Boolean(await shouldStop())) return true;
    return false;
  };

  let index = 0;
  for (; index < total; index++) {
    if (await stopping()) {
      stopped = true;
      break;
    }
    const item = items[index];
    let outcome;
    if (dryRun) {
      if (item.action === 'skip') outcome = { status: 'skipped', reason: item.skipReason || 'skipped' };
      else if (item.action === 'placeholder') outcome = { status: 'placeholder' };
      else outcome = { status: 'skipped', reason: 'dry-run' };
    } else if (item.action === 'skip') {
      outcome = { status: 'skipped', reason: item.skipReason || 'skipped' };
    } else if (item.action === 'placeholder') {
      outcome = { status: 'placeholder' };
    } else {
      outcome = await saveItem(item);
      if (outcome === null) {
        stopped = true;
        break;
      }
    }
    outcomes.set(item.key, outcome);
    if (outcome.status === 'saved') saved += 1;
    if (typeof onProgress === 'function') {
      await onProgress({
        done: index + 1,
        total,
        conversationId: item.conversationId,
        messageIndex: item.messageIndex,
        fileIndex: item.fileIndex,
        name: item.name,
        status: outcome.status,
      });
    }
  }

  // 停止后补齐剩余条目的状态：占位/跳过照常，未处理的待落盘附件记为 skipped(stopped)。
  if (index < total) {
    for (let j = index; j < total; j++) {
      const item = items[j];
      let outcome;
      if (item.action === 'skip') outcome = { status: 'skipped', reason: item.skipReason || 'skipped' };
      else if (item.action === 'placeholder') outcome = { status: 'placeholder' };
      else outcome = { status: 'skipped', reason: 'stopped' };
      outcomes.set(item.key, outcome);
    }
  }

  return {
    outcomes,
    saved,
    omitted: total - saved,
    failed,
    stopped,
    dryRun: Boolean(dryRun),
    textOnly: false,
  };
}

/**
 * Phase C1：某条消息在会话正文里的附件行（按 fileIndex 顺序）。
 *
 * - saved → `[附件已保存：<abs target>]`
 * - placeholder / failed / 未落盘（dry-run、stopped）→ `[附件未下载：…]`
 * - 跳过的图标 → 无行；`--text-only` → 整个函数返回 []
 *
 * @param {ReturnType<typeof planAttachments>} plan
 * @param {Map<string,object>|Record<string,object>|null} outcomes saveAttachments 的 outcomes
 * @param {string} conversationId
 * @param {number} messageIndex
 * @returns {string[]}
 */
export function attachmentLinesForMessage(plan, outcomes, conversationId, messageIndex) {
  if (!plan || plan.textOnly === true) return [];
  const items = Array.isArray(plan.items) ? plan.items : [];
  const targetConversation = String(conversationId);
  const targetMessage = Number(messageIndex);
  const lookup = (item) => {
    if (outcomes instanceof Map) return outcomes.get(item.key);
    if (outcomes && typeof outcomes === 'object') return outcomes[item.key];
    return undefined;
  };
  const lines = [];
  for (const item of items) {
    if (String(item.conversationId) !== targetConversation) continue;
    if (item.messageIndex === null || item.messageIndex === undefined || item.messageIndex !== targetMessage) continue;
    if (item.action === 'skip') continue;
    if (item.action === 'placeholder') {
      lines.push(placeholderLine(item));
      continue;
    }
    const outcome = lookup(item);
    if (outcome?.status === 'saved') {
      lines.push(`[附件已保存：${outcome.path || item.targetAbs}]`);
    } else {
      // failed（以及 dry-run/stopped 未落盘）仍给占位行，失败原因另见 failed/manifest。
      lines.push(placeholderLine(item));
    }
  }
  return lines;
}

/**
 * Phase C2：附件汇总（outcome / manifest 共用）。
 *
 * 形态：
 * - scoped（传 `conversationId` 或字符串参数）：manifest.attachments 形状
 *   `{mode, saved, omitted, failed:[{name,reason,code?}], items:[{name,size,status,file?,reason?,code?}]}`；
 * - global（不传）：outcome.attachments 形状，额外带 conversationId：
 *   `{mode, saved, omitted, failed:[{conversationId,name,reason,code?}], items:[{conversationId,name,size,status,...}]}`。
 *
 * `mode`：`text-only`（--text-only）/ `saved`（至少存下一个文件）/ `metadata`（没有存下任何字节）。
 * `omitted = items.length - saved`：所有没落盘的附件（占位、跳过、失败、dry-run/停止未写）都计入；
 * text-only 时即附件总数（对应 spec 的 `{mode:'text-only', saved:0, omitted:N}`）。
 * outcomes 为空（如 dry-run 只跑了 Phase A、或未跑 saveAttachments）时，save 条目按未保存
 * （status=skipped）计，不会虚报 saved。
 *
 * @param {ReturnType<typeof planAttachments>} plan
 * @param {Map<string,object>|Record<string,object>|null} [outcomes]
 * @param {{conversationId?:string, textOnly?:boolean, dryRun?:boolean}|string} [options]
 * @returns {{mode:'saved'|'text-only'|'metadata', saved:number, omitted:number,
 *            failed:Array<object>, items:Array<object>}}
 */
export function attachmentSummary(plan, outcomes = null, options = {}) {
  const opts = typeof options === 'string' ? { conversationId: options } : options || {};
  const textOnlyMode = opts.textOnly ?? plan?.textOnly ?? false;
  const filterConversation =
    opts.conversationId === undefined || opts.conversationId === null ? null : String(opts.conversationId);
  const scoped = filterConversation !== null;
  const allItems = Array.isArray(plan?.items) ? plan.items : [];
  const items = scoped ? allItems.filter((item) => String(item.conversationId) === filterConversation) : allItems;

  const lookup = (item) => {
    if (outcomes instanceof Map) return outcomes.get(item.key);
    if (outcomes && typeof outcomes === 'object') return outcomes[item.key];
    return undefined;
  };
  const outcomesMissing = outcomes === null || outcomes === undefined || opts.dryRun === true;

  const outItems = [];
  const failed = [];
  let saved = 0;

  for (const item of items) {
    let status;
    let file = null;
    let reason;
    let code;

    if (textOnlyMode) {
      status = 'text-only';
    } else {
      const outcome = outcomesMissing ? undefined : lookup(item);
      if (item.action === 'skip') {
        status = outcome?.status === 'failed' ? 'failed' : 'skipped';
        if (status === 'failed') {
          reason = outcome.reason;
          code = outcome.code;
        }
      } else if (item.action === 'placeholder') {
        status = outcome?.status ?? 'placeholder';
        if (status === 'failed') {
          reason = outcome.reason;
          code = outcome.code;
        }
      } else if (outcome) {
        status = outcome.status;
        if (status === 'saved') {
          const target = outcome.path || item.targetAbs;
          file = target ? String(target).split(/[\\/]/).pop() : null;
        } else if (status === 'failed') {
          reason = outcome.reason;
          code = outcome.code;
        }
      } else {
        // 未运行 Phase B / dry-run：待落盘条目按未保存计，不虚报 saved。
        status = 'skipped';
      }
    }

    if (status === 'saved') saved += 1;
    if (status === 'failed') {
      failed.push({
        ...(scoped ? {} : { conversationId: item.conversationId }),
        name: item.name,
        reason: reason ?? '未知错误',
        ...(code ? { code } : {}),
      });
    }

    const summaryItem = {
      ...(scoped ? {} : { conversationId: item.conversationId }),
      name: item.name,
      size: item.size ?? null,
      status,
    };
    if (file) summaryItem.file = file;
    if (status === 'failed') {
      if (reason !== undefined) summaryItem.reason = reason;
      if (code) summaryItem.code = code;
    }
    outItems.push(summaryItem);
  }

  const mode = textOnlyMode ? 'text-only' : saved > 0 ? 'saved' : 'metadata';
  return { mode, saved, omitted: outItems.length - saved, failed, items: outItems };
}
