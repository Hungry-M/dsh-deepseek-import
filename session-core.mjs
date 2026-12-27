/**
 * session-core.mjs — 一个会话的「四份状态」的唯一真源
 *
 * DSH 的一个会话同时存在于四个地方，任何操作都必须一起处理：
 *
 *   sessions/--<projectKey(cwd)>--/<id>/session.v4.jsonl.zstd   会话本体
 *   storages/workspace.json 的 tables.workspaces[id].sessionIds 归属登记
 *   storages/session_projcache/sessions/<id>.json               侧栏标题与统计
 *   <工作区>/.dsh-imported/<id>/                                旁挂文件与附件
 *
 * 本模块只做「计划 → 应用」两件事，不打印、不读 process.argv、不看 process.env，
 * 由 CLI（dsh-session.mjs）、旧脚本（move/remove/repair-session.mjs）和 TUI 各自适配。
 *
 * 三条硬约束（都是踩过的坑，改代码前先看 docs/ROADMAP.md）：
 *
 * 1. 会话目录名必须是 projectKey(header.cwd)。DSH 的 JSONL 持久化在读取日志时用
 *    `assertStoredIdentity` 比对「物理路径 == projectKey(header.cwd)」，不相等直接
 *    报 `corrupt session log: header id and cwd identify ...`。所以这里照抄了
 *    @deepseek-ai/dsh-session-persistence-jsonl 的 projectKey / encodeSegment，
 *    包括 `~XXXX` 与 `-` 的转义规则——不能用 path.replace(/[\\/:]/g,'-') 近似，
 *    含空格、中文的路径会被算成另一个目录。
 * 2. 会话归属看 header.cwd 的 realpath，而不是登记表。DSH 的
 *    WorkspaceRegistry.candidateMatches 用「会话 cwd == 工作区 path」过滤 sessionIds，
 *    所以迁移会话必须改 header.cwd，只改登记表不生效。
 * 3. 同一个会话 id 不能同时出现在两个项目目录：DSH 启动时 `findLog` 会抛
 *    `duplicate JSONL session id appears in multiple project directories`。
 *    所以任何搬迁前都要先查目标位置是否已存在。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { findRunningDsh, shouldProbeHost } from './host-process.mjs';

/** 可以出错给用户看的错误；CLI 捕获后打印消息并以非零码退出 */
export class CoreError extends Error {
  constructor(message, hints = []) {
    super(message);
    this.name = 'CoreError';
    this.hints = hints;
  }
}

export const SESSION_LOG = 'session.v4.jsonl.zstd';
export const SIDECAR_ROOT = '.dsh-imported';
export const REQUIRED_WORKSPACE_FIELDS = ['path', 'title', 'sessionIds', 'createdAt', 'updatedAt'];
export const SURFACE_TYPES = new Set([
  'system/message',
  'user/message',
  'assistant/message',
  'developer/message',
  'tool/result',
]);

/**
 * 独立进程（dsh-session / 旧脚本）写盘前确认 DSH 不在运行。
 *
 * workspace.json 是「启动时读一次、之后整份从内存写回」的存储：DSH 运行期间
 * 外部改登记，下一次宿主保存就会覆盖。所以 move / workspace-move / delete /
 * repair 的 apply 一律先过这里；只读的 plan / list / doctor 不拦。
 * 临时 DSH_HOME（测试 / 隔离）由 shouldProbeHost 豁免。
 */
export function assertStandaloneWrite(home) {
  if (!shouldProbeHost({ dshHome: home })) return;
  const pids = findRunningDsh();
  if (!pids.length) return;
  throw new CoreError(`检测到 DeepSeek Harness 正在运行（PID ${pids.join(', ')}），已拒绝写入。`, [
    '请先完全退出 DSH（包括托盘/后台进程），再执行 --apply。',
    '运行中的 DSH 会用内存里的旧 workspace.json 覆盖外部改动；只读的 list / doctor / dry-run 不受影响。',
  ]);
}

// ---------------------------------------------------------------- 路径

/** DSH_HOME 与它下面所有要碰的路径；一次算好，避免各函数各写一遍 */
export function dshPaths(home) {
  const root = home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return {
    home: root,
    sessionsRoot: path.join(root, 'sessions'),
    storePath: path.join(root, 'storages', 'workspace.json'),
    cacheRoot: path.join(root, 'storages', 'session_projcache', 'sessions'),
  };
}

/**
 * 把任意字符串编码成一个安全的路径段（照抄 DSH 的 encodeSegment）。
 * 除了 [A-Za-z0-9._-]，其余一律 `~XXXX`（大写十六进制），所以中文、空格、`~` 都可逆。
 */
export function encodeSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0) throw new CoreError('不能编码空的路径段');
  if (raw === '.') return '~002E';
  if (raw === '..') return '~002E~002E';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return out;
}

/**
 * 会话的工作目录 → sessions/ 下的项目目录名（照抄 DSH 的 projectKey）。
 *
 * 分隔符（/ \ :）连在一起折叠成一个 `-`；开头的 `-` 去掉；空则 `root`；
 * 截断到 251 字符。截断是有损的，但和 DSH 完全一致——不一致就是「会话损坏」。
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new CoreError('不能编码空的工作目录');
  let readable = '';
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-';
      separatorRun = true;
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}

/** 会话目录：sessions/<projectKey(cwd)>/<id> */
export function sessionDirFor(paths, cwd, id) {
  return path.join(paths.sessionsRoot, projectKey(cwd), id);
}

/** 旁挂文件目录：<工作区>/.dsh-imported/<id> */
export function sidecarDirFor(workspacePath, id) {
  return path.join(workspacePath, SIDECAR_ROOT, id);
}

/** 投影缓存文件：storages/session_projcache/sessions/<id>.json */
export function cacheFileFor(paths, id) {
  return path.join(paths.cacheRoot, `${id}.json`);
}

/** 路径比较用的规范化：Windows 不分大小写，且不要求目录此刻存在 */
export function canonicalPath(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}

/** 两个路径是否指同一处（Windows 忽略大小写） */
export function samePath(left, right) {
  if (!left || !right) return false;
  const norm = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  return norm(canonicalPath(left)) === norm(canonicalPath(right));
}

/**
 * 解析一个「可能还不存在」的路径：存在的祖先走 realpath，其余部分按字面拼回去。
 * 用来判断「新路径是否在旧目录里面」这类包含关系——新目录还没创建时 realpath 会失败。
 */
function canonicalLoose(target) {
  const resolved = path.resolve(target);
  const tail = [];
  let current = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** child 相对 parent 的位置：'same' | 'inside' | 'outside'（Windows 忽略大小写，尽量解析链接） */
function pathRelation(child, parent) {
  const norm = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const childPath = norm(canonicalLoose(child));
  const parentPath = norm(canonicalLoose(parent));
  if (childPath === parentPath) return 'same';
  const rel = path.relative(parentPath, childPath);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return 'inside';
  return 'outside';
}

/**
 * 路径本身是否是重解析点 / 符号链接。
 * Windows 的目录 Junction 在 lstat 里同样表现为 symlink；复制/删除前要单独识别，
 * 否则「复制旧目录」会顺着链接复制到别处，或把链接当成旧目录删掉。
 */
export function isReparsePoint(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- 会话日志

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 多帧 zstd：每帧一行 JSON（第一帧是 header） */
export function readFrames(file) {
  return [...eachFrame(file)];
}

/**
 * 逐帧迭代：一次只解压一帧。
 *
 * 只读体检（doctor）不需要把整份日志的文本同时留在内存里——0.3 时代的日志解开
 * 能有几十 MB（本机最大的 8.6MB zstd → 29MB 文本、4747 帧），整份解压会让
 * Node 24 的 zstd 偶发 `Allocation error : not enough memory`。逐帧读能把这个峰值
 * 压到单帧大小，配合单条失败降级，一条坏日志也不会再把整份体检判死。
 */
export function* eachFrame(file) {
  const buf = fs.readFileSync(file);
  const offsets = [];
  for (let i = -1; (i = buf.indexOf(ZSTD_MAGIC, i + 1)) !== -1;) offsets.push(i);
  for (let k = 0; k < offsets.length; k++) {
    yield zlib.zstdDecompressSync(buf.subarray(offsets[k], offsets[k + 1] ?? buf.length)).toString('utf8');
  }
}

export function encodeFrames(texts) {
  return Buffer.concat(texts.map((text) => zlib.zstdCompressSync(Buffer.from(text, 'utf8'))));
}

/**
 * 只读 header（第一帧）。
 *
 * 为什么单独写一个：一个会话日志可能有几 MB 上百帧，而大多数操作只需要 header 里的
 * cwd / id / origin。整份解压再丢掉，在大目录（几十个会话）上就是纯浪费。
 */
export function readHeaderOnly(file) {
  const buf = fs.readFileSync(file);
  const first = buf.indexOf(ZSTD_MAGIC);
  if (first < 0) throw new CoreError(`不是 zstd 会话日志：${file}`);
  const second = buf.indexOf(ZSTD_MAGIC, first + 1);
  const text = zlib.zstdDecompressSync(buf.subarray(first, second < 0 ? buf.length : second)).toString('utf8');
  return JSON.parse(text.trim());
}

/** 读会话日志 → { texts, header, events } */
export function readSessionLog(file) {
  const texts = readFrames(file);
  const rows = texts
    .join('')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { texts, header: rows[0], events: rows.slice(1) };
}

/** 写会话日志：一行一帧，header 首帧 */
export function writeSessionLog(file, header, events) {
  const lines = [JSON.stringify(header), ...events.map((event) => JSON.stringify(event))];
  fs.writeFileSync(file, encodeFrames(lines.map((line) => `${line}\n`)));
}

// ---------------------------------------------------------------- 状态装载

export function loadStore(paths) {
  if (!fs.existsSync(paths.storePath)) {
    throw new CoreError(`找不到 ${paths.storePath}`, ['DSH 至少启动过一次才会写出 workspace.json']);
  }
  try {
    return JSON.parse(fs.readFileSync(paths.storePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new CoreError(`${paths.storePath} 不是合法 JSON：${error.message}`);
  }
}

/** 工作区列表（保持 workspace.json 里的顺序，并用 global.workspaceIds 排序） */
export function loadWorkspaces(store) {
  const table = store?.tables?.workspaces ?? {};
  const order = Array.isArray(store?.global?.workspaceIds) ? store.global.workspaceIds : [];
  const rank = new Map(order.map((id, index) => [id, index]));
  return Object.entries(table)
    .map(([id, record]) => ({
      id,
      path: record.path,
      title: record.title || path.basename(record.path || ''),
      sessionIds: Array.isArray(record.sessionIds) ? record.sessionIds : [],
      record,
    }))
    .sort((left, right) => (rank.get(left.id) ?? 1e9) - (rank.get(right.id) ?? 1e9));
}

/** 磁盘上的所有会话目录（跨全部项目目录），按发现顺序 */
export function scanSessions(paths) {
  const found = [];
  if (!fs.existsSync(paths.sessionsRoot)) return found;
  for (const project of fs.readdirSync(paths.sessionsRoot)) {
    const projectDir = path.join(paths.sessionsRoot, project);
    let stat;
    try {
      stat = fs.statSync(projectDir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    for (const entry of fs.readdirSync(projectDir)) {
      const dir = path.join(projectDir, entry);
      const file = path.join(dir, SESSION_LOG);
      if (fs.existsSync(file)) found.push({ id: entry, dir, file, project: projectDir, projectName: project });
    }
  }
  return found;
}

/** 某个 id 在磁盘上的所有副本（正常只有一个；多个就是 DSH 会拒绝启动的坏状态） */
export function locateSession(paths, id) {
  return scanSessions(paths).filter((item) => item.id === id);
}

/**
 * 把用户输入解析成真实会话 id。
 * 支持完整 id、去掉 `session-` 前缀的 UUID、以及唯一前缀（doctor 打印的是前 12 位）。
 */
export function resolveSessionIds(knownIds, inputs) {
  const resolutions = [];
  const warnings = [];
  for (const input of inputs) {
    const raw = String(input).trim();
    if (!raw) continue;
    const candidates = new Set([raw, raw.startsWith('session-') ? raw : `session-${raw}`]);
    let hit = knownIds.find((id) => candidates.has(id));
    if (!hit) {
      const prefixed = knownIds.filter((id) => id.startsWith(raw) || id.startsWith(`session-${raw}`));
      if (prefixed.length === 1) hit = prefixed[0];
      else if (prefixed.length > 1) {
        warnings.push(`会话 id 前缀「${raw}」匹配到 ${prefixed.length} 个会话：${prefixed.join(', ')}`);
        continue;
      }
    }
    if (!hit) {
      warnings.push(`找不到会话「${raw}」`);
      continue;
    }
    resolutions.push(hit);
  }
  return { ids: [...new Set(resolutions)], warnings };
}

/** 按 id / 路径 / 目录名 / 标题找目标工作区 */
export function findWorkspace(workspaces, reference) {
  const ref = String(reference ?? '').trim();
  if (!ref) return null;
  const byId = workspaces.find((ws) => ws.id === ref);
  if (byId) return byId;
  const wanted = canonicalPath(ref);
  const norm = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const byPath = workspaces.find((ws) => ws.path && norm(canonicalPath(ws.path)) === norm(wanted));
  if (byPath) return byPath;
  const byTitle = workspaces.filter((ws) => ws.title === ref);
  if (byTitle.length === 1) return byTitle[0];
  return null;
}

/** workspace.json 的 schema 自检：少一个字段 DSH 就起不来（0.2.6 事故） */
export function validateStore(store) {
  const errors = [];
  if (!store || typeof store !== 'object') errors.push('workspace.json 顶层不是对象');
  const table = store?.tables?.workspaces;
  if (!table || typeof table !== 'object') {
    errors.push('缺少 tables.workspaces');
    return errors;
  }
  const seenPaths = new Map();
  const seenSessions = new Map();
  for (const [id, record] of Object.entries(table)) {
    const missing = REQUIRED_WORKSPACE_FIELDS.filter((field) => !(field in (record ?? {})) || record[field] === undefined);
    if (missing.length) errors.push(`工作区 ${id} 缺字段 ${missing.join(', ')}`);
    if (record?.sessionIds !== undefined && !Array.isArray(record.sessionIds)) {
      errors.push(`工作区 ${id} 的 sessionIds 不是数组`);
    }
    for (const field of ['createdAt', 'updatedAt']) {
      if (record?.[field] !== undefined && Number.isNaN(Date.parse(record[field]))) {
        errors.push(`工作区 ${id} 的 ${field} 不是合法时间：${record[field]}`);
      }
    }
    if (record?.path) {
      const key = process.platform === 'win32' ? record.path.toLowerCase() : record.path;
      if (seenPaths.has(key)) errors.push(`路径 ${record.path} 被工作区 ${seenPaths.get(key)} 与 ${id} 同时占用`);
      seenPaths.set(key, id);
    }
    for (const sessionId of record?.sessionIds ?? []) {
      // DSH 的 validateStoredState：一个会话被两个工作区登记 = 启动即报错
      if (seenSessions.has(sessionId)) errors.push(`会话 ${sessionId} 同时登记在工作区 ${seenSessions.get(sessionId)} 与 ${id}`);
      seenSessions.set(sessionId, id);
    }
  }
  const order = store?.global?.workspaceIds;
  if (!Array.isArray(order)) errors.push('缺少 global.workspaceIds');
  else for (const id of Object.keys(table)) {
    if (!order.includes(id)) errors.push(`global.workspaceIds 未收录工作区 ${id}`);
  }
  if (Array.isArray(order)) {
    for (const id of order) if (!(id in table)) errors.push(`global.workspaceIds 引用了不存在的工作区 ${id}`);
  }
  return errors;
}

/**
 * 写回 workspace.json：先自检、再备份、写临时文件、最后原子替换。
 *
 * 这里刻意「先校验后写入」而不是「写完再回滚」：校验失败时文件根本没动，
 * 用户不需要再从备份恢复（0.2.6 那次是写了坏内容才回滚的）。
 * 落盘用「写 .tmp 再 rename」：DSH 启动时读的就是这个文件，
 * 半截 JSON 会让它连主窗口都起不来，而 rename 在同一分区上是原子的。
 */
export function writeStore(paths, store, stamp = timestamp()) {
  const errors = validateStore(store);
  if (errors.length) {
    throw new CoreError('workspace.json 自检失败，已放弃写入', errors);
  }
  // 同一秒内重试（例如迁移失败后立刻修好重跑）不能覆盖上一份备份：备份名冲突时加序号
  let backup = `${paths.storePath}.bak-${stamp}`;
  for (let index = 2; fs.existsSync(backup); index++) {
    backup = `${paths.storePath}.bak-${stamp}-${index}`;
  }
  fs.copyFileSync(paths.storePath, backup);
  const temp = `${paths.storePath}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`);
    fs.renameSync(temp, paths.storePath);
  } catch (error) {
    // 替换失败时清掉临时文件，避免在 storages 目录留下半截 .tmp-*（下次重试也不受影响）
    try {
      fs.unlinkSync(temp);
    } catch {
      /* 临时文件可能没写出来 */
    }
    throw error;
  }
  return backup;
}

export function timestamp(date = new Date()) {
  return date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

// ---------------------------------------------------------------- 文件系统小工具

/**
 * 递归删除。
 *
 * 为什么不用 `fs.rmSync(target, { recursive: true })`：本项目实测（Node 24 + Windows）
 * `fs.rmSync` / `fs.cpSync` 在路径含非 ASCII（中文、日文、emoji）时会硬崩
 * （进程直接以 0xC0000409 结束，抛不出异常，try/catch 也拦不住）。工作区路径带中文
 * 是常见情况，一旦命中就是「会话目录删掉了、workspace.json 还没改」的半截状态。
 * `readdirSync` / `unlinkSync` / `rmdirSync` 在同样的路径上没有问题，所以自己走一遍。
 *
 * @returns {boolean} 目标是否存在并被删除
 */
export function removeTree(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  if (!stat.isDirectory()) {
    fs.unlinkSync(target);
    return true;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    removeTree(path.join(target, entry.name));
  }
  fs.rmdirSync(target);
  return true;
}

/**
 * 递归复制。同理不用 `fs.cpSync`（非 ASCII 路径会崩）。
 *
 * 符号链接/目录 Junction 按**内容**复制（不是把链接原样搬过去）：旁挂目录与工作区里
 * 常见指向目录的链接（pnpm / venv / worktree），直接 copyFileSync 会 EISDIR；原样复制
 * 链接则可能在新路径里指向旧目标。按内容复制但用 realpath 栈检测循环，遇到环直接报错，
 * 不会无限递归。普通文件保留可执行位与时间戳（脚本、git、增量构建会看它们）。
 *
 * @returns {{files: number, dirs: number, bytes: number, links: number}}
 */
export function copyTree(from, to) {
  return copyTreeInner(from, to, { files: 0, dirs: 0, bytes: 0, links: 0 }, new Set());
}

function resolveTreeSource(from) {
  let stat;
  try {
    stat = fs.lstatSync(from);
  } catch (error) {
    throw new CoreError(`读取源路径失败：${from}（${error.message}）`);
  }
  if (!stat.isSymbolicLink()) return { stat, link: false };
  try {
    return { stat: fs.statSync(from), link: true };
  } catch (error) {
    throw new CoreError(`符号链接/目录链接无法解析（目标不存在或无权限）：${from}（${error.message}）`);
  }
}

function copyTreeInner(from, to, counters, stack) {
  const { stat, link } = resolveTreeSource(from);
  if (stat.isDirectory()) {
    const real = canonicalPath(from);
    if (stack.has(real)) throw new CoreError(`目录链接形成循环，拒绝复制：${from}`);
    if (link) counters.links += 1;
    stack.add(real);
    fs.mkdirSync(to, { recursive: true });
    counters.dirs += 1;
    for (const entry of fs.readdirSync(from)) copyTreeInner(path.join(from, entry), path.join(to, entry), counters, stack);
    stack.delete(real);
    return counters;
  }
  if (!stat.isFile()) throw new CoreError(`不支持的源条目类型（既不是普通文件也不是目录）：${from}`);
  if (link) counters.links += 1;
  fs.copyFileSync(from, to);
  try {
    fs.chmodSync(to, stat.mode & 0o777);
  } catch {
    /* Windows / 特殊文件系统可能不支持，内容已复制 */
  }
  try {
    fs.utimesSync(to, stat.atime, stat.mtime);
  } catch {
    /* 同上 */
  }
  counters.files += 1;
  counters.bytes += stat.size;
  return counters;
}

/** 只读统计一棵目录树（与 copyTree 相同的跟随链接/环检测规则），供复制计划展示 */
function scanTree(from, counters = { files: 0, dirs: 0, bytes: 0, links: 0 }, stack = new Set()) {
  const { stat, link } = resolveTreeSource(from);
  if (stat.isDirectory()) {
    const real = canonicalPath(from);
    if (stack.has(real)) throw new CoreError(`目录链接形成循环，无法安全复制：${from}`);
    if (link) counters.links += 1;
    stack.add(real);
    counters.dirs += 1;
    for (const entry of fs.readdirSync(from)) scanTree(path.join(from, entry), counters, stack);
    stack.delete(real);
    return counters;
  }
  if (!stat.isFile()) throw new CoreError(`不支持的源条目类型（既不是普通文件也不是目录）：${from}`);
  if (link) counters.links += 1;
  counters.files += 1;
  counters.bytes += stat.size;
  return counters;
}

// ---------------------------------------------------------------- 会话搬迁的公共零件

/**
 * 迁移一个会话目录：改 header.cwd → 换项目目录 → 搬旁挂文件。
 *
 * 顺序上先改 header 再换目录：两次都不是原子操作，但 DSH 崩在中间时
 * 「目录对、cwd 旧」和「cwd 新、目录旧」都会报同一条 corruption 错误，
 * 先改 header 至少让错误信息指向旧路径，便于人工回退。
 *
 * 旁挂文件（.dsh-imported）搬不动时不打断整个迁移：会话本体已经在正确位置了，
 * 附件多留一份在旧工作区比让整条命令回滚更划算，所以只记一条警告。
 */
function moveSessionFiles(item, warnings = []) {
  const applied = [];
  const file = path.join(item.fromDir, SESSION_LOG);
  const { texts, header } = readSessionLog(file);
  const nextHeader = { ...header, cwd: item.toCwd };
  const nextTexts = [...texts];
  nextTexts[0] = `${JSON.stringify(nextHeader)}\n`;
  fs.writeFileSync(file, encodeFrames(nextTexts));
  applied.push({ kind: 'header-cwd', id: item.id, from: item.fromCwd, to: item.toCwd });

  fs.mkdirSync(path.dirname(item.toDir), { recursive: true });
  fs.renameSync(item.fromDir, item.toDir);
  applied.push({ kind: 'session-dir', id: item.id, from: item.fromDir, to: item.toDir });

  if (item.sidecar) {
    fs.mkdirSync(path.dirname(item.sidecar.to), { recursive: true });
    try {
      try {
        fs.renameSync(item.sidecar.from, item.sidecar.to);
      } catch {
        // 跨盘 rename 会 EXDEV：退化成复制 + 删除
        copyTree(item.sidecar.from, item.sidecar.to);
        removeTree(item.sidecar.from);
      }
      applied.push({ kind: 'sidecar', id: item.id, from: item.sidecar.from, to: item.sidecar.to });
    } catch (error) {
      warnings.push(
        `旁挂文件没搬过去（会话本身已迁移）：${item.sidecar.from}（${error.message}）`
      );
    }
  }

  return applied;
}

/** 迁移过程中目标位置被占用的检查：两个项目目录同一个 id，DSH 会拒绝启动 */
function assertTargetFree(item) {
  if (fs.existsSync(item.toDir)) {
    throw new CoreError(`目标位置已存在同名会话目录：${item.toDir}`, [
      '这说明同一个会话 id 已经出现在目标项目目录里；先确认哪一份是想要的，再删掉多余的那份',
    ]);
  }
}

/** 校验会话日志可读，返回 header；顺带把「会话坏了」变成可读的错误 */
function readHeaderOrThrow(item) {
  try {
    return readHeaderOnly(item.file);
  } catch (error) {
    throw new CoreError(`会话日志读不出来：${item.file}（${error.message}）`);
  }
}

/**
 * 读出所有会话的 header 简报，用来判断父子关系。
 *
 * DSH 0.2.2-rc.3 起，子 agent 的会话用**裸 UUID**（不带 `session-` 前缀）作为 id，
 * 并且 header 里带 `origin: "subagent"` 与 `parentSession`。它们不会登记到任何工作区，
 * 但目录确实在 sessions/ 下——所以「磁盘上有、登记里没有」不能一律当成异常。
 */
function parentChildIndex(paths) {
  const index = new Map();
  for (const item of scanSessions(paths)) {
    try {
      const header = readHeaderOnly(item.file);
      index.set(item.id, {
        cwd: typeof header.cwd === 'string' ? header.cwd : undefined,
        parentSession: typeof header.parentSession === 'string' ? header.parentSession : undefined,
        origin: header.origin,
      });
    } catch {
      // 读不出来的会话留给 doctor/repair 去报，这里只是辅助信息
      index.set(item.id, {});
    }
  }
  return index;
}

/**
 * 子 agent 会话跟着父会话走。
 *
 * 子会话不登记到工作区，DSH 按 `parentSession` 把它挂到父会话下面。父会话换了工作区
 * 而子会话留在旧项目目录，父会话的子任务历史仍按 id 找得到，但两者的 cwd 从此不一致，
 * workspace-move 之后还会变成「父在新路径、子在旧路径」的错位状态。所以按 parentSession
 * 把「cwd 还在旧工作区」的子会话一起带上。
 *
 * @param {object} options
 * @param {object} options.paths dshPaths()
 * @param {Map} options.relations parentChildIndex()
 * @param {Array} options.onDisk scanSessions()
 * @param {Map<string, object>} options.parents 已确定要迁移的父会话（id → 计划项）
 * @param {string} options.toCwd 目标 cwd
 * @param {string[]} options.warnings 收集警告用
 */
function followChildren({ paths, relations, onDisk, parents, toCwd, warnings }) {
  const extra = [];
  for (const [id, meta] of relations) {
    if (!meta.parentSession) continue;
    const parent = parents.get(meta.parentSession);
    if (!parent || parents.has(id)) continue;
    // 子会话的 cwd 应该等于父会话原来的 cwd；不相等说明它来自别的工作区，不掺和
    if (!meta.cwd || !samePath(meta.cwd, parent.fromCwd)) continue;

    const copies = onDisk.filter((item) => item.id === id);
    if (copies.length !== 1) {
      warnings.push(`子会话 ${id} 有 ${copies.length} 份目录，没有跟着父会话迁移`);
      continue;
    }
    const toDir = sessionDirFor(paths, toCwd, id);
    if (samePath(copies[0].dir, toDir)) continue;
    extra.push({
      id,
      isChild: true,
      parentId: parent.id,
      fromWorkspace: parent.fromWorkspace,
      fromDir: copies[0].dir,
      toDir,
      fromCwd: meta.cwd,
      toCwd,
      sidecar: null,
      cache: cacheFileFor(paths, id),
    });
  }
  return extra;
}

// ---------------------------------------------------------------- move：会话跨工作区

/**
 * 计划：把若干会话换到目标工作区。
 *
 * @param {object} options
 * @param {string} [options.home] DSH_HOME
 * @param {string[]} options.ids 会话 id（可前缀）
 * @param {string} options.to 目标工作区（路径 / 标题 / id）
 */
export function planMove({ home, ids, to }) {
  const paths = dshPaths(home);
  const store = loadStore(paths);
  const workspaces = loadWorkspaces(store);
  const target = findWorkspace(workspaces, to);
  if (!target) {
    throw new CoreError(`没有这个工作区：${to}`, workspaces.map((ws) => `${ws.title}  ${ws.path}`));
  }
  const warnings = [];
  // 工作区登记还在、目录却被删了：迁过去等于把会话放到一个不存在的项目里，
  // DSH 会把它当成 cwd 失效的会话（列表里看不到），所以先提醒。
  if (target.path && !fs.existsSync(target.path)) {
    warnings.push(`目标工作区「${target.title}」的目录不存在：${target.path}（会话迁过去后 DSH 不会显示它）`);
  }

  const onDisk = scanSessions(paths);
  const known = [...new Set([...onDisk.map((item) => item.id), ...workspaces.flatMap((ws) => ws.sessionIds)])];
  const resolved = resolveSessionIds(known, ids);
  warnings.unshift(...storeHealthWarnings(store), ...resolved.warnings);
  const sessions = [];

  for (const id of resolved.ids) {
    const current = workspaces.find((ws) => ws.sessionIds.includes(id));
    if (!current) {
      warnings.push(`跳过 ${id}：没有任何工作区登记它（dsh-session doctor 可以列出这类孤儿会话）`);
      continue;
    }
    if (current.id === target.id) {
      warnings.push(`跳过 ${id}：已经在「${target.title}」里`);
      continue;
    }
    const copies = onDisk.filter((item) => item.id === id);
    if (copies.length === 0) {
      warnings.push(`跳过 ${id}：磁盘上找不到会话目录`);
      continue;
    }
    if (copies.length > 1) {
      warnings.push(`跳过 ${id}：磁盘上有 ${copies.length} 份同名会话目录（DSH 会拒绝启动，先清理）`);
      continue;
    }

    const item = copies[0];
    const header = readHeaderOrThrow(item);
    const toCwd = target.path;
    const fromCwd = header.cwd ?? current.path;
    const toDir = sessionDirFor(paths, toCwd, id);
    // 用 samePath 而不是字符串相等：Windows 上大小写不同也算同一个目录
    if (samePath(item.dir, toDir)) {
      warnings.push(`跳过 ${id}：目录已经在目标项目目录里`);
      continue;
    }

    const sidecarFrom = [fromCwd, current.path]
      .filter(Boolean)
      .map((root) => sidecarDirFor(root, id))
      .find((dir) => fs.existsSync(dir) && !samePath(dir, sidecarDirFor(toCwd, id)));

    sessions.push({
      id,
      fromWorkspace: { id: current.id, title: current.title, path: current.path },
      fromDir: item.dir,
      toDir,
      fromCwd,
      toCwd,
      sidecar: sidecarFrom ? { from: sidecarFrom, to: sidecarDirFor(toCwd, id) } : null,
    });
  }

  const childItems = followChildren({
    paths,
    relations: parentChildIndex(paths),
    onDisk,
    parents: new Map(sessions.map((item) => [item.id, item])),
    toCwd: target.path,
    warnings,
  });
  sessions.push(...childItems);

  for (const item of sessions) assertTargetFree(item);

  return {
    op: 'move',
    ok: sessions.length > 0,
    home: paths.home,
    store,
    workspaces,
    target: { id: target.id, title: target.title, path: target.path },
    sessions,
    changes: sessions.flatMap((item) => [
      { kind: 'header-cwd', id: item.id, from: item.fromCwd, to: item.toCwd },
      { kind: 'session-dir', id: item.id, from: item.fromDir, to: item.toDir },
      ...(item.sidecar ? [{ kind: 'sidecar', id: item.id, from: item.sidecar.from, to: item.sidecar.to }] : []),
      ...(item.isChild
        ? [{ kind: 'child-session', id: item.id, from: `父会话 ${item.parentId}`, to: target.title }]
        : [{ kind: 'registry', id: item.id, from: item.fromWorkspace.title, to: target.title }]),
    ]),
    warnings,
  };
}

/**
 * 应用迁移。
 *
 * 顺序刻意是「先在内存里改登记并自检 → 再动文件 → 最后落盘」：
 * 自检不过就一个文件都没动，用户看到的是一次干净的失败，
 * 而不是「会话搬走了、workspace.json 写不进去」的半截状态。
 */
export function applyMove(plan) {
  assertStandaloneWrite(plan.home);
  const paths = dshPaths(plan.home);
  const applied = [];
  const warnings = [];
  const stamp = timestamp();

  const nextStore = structuredClone(plan.store);
  for (const item of plan.sessions) {
    // 子会话不登记到工作区，跟着父会话搬文件就够了
    if (item.isChild) continue;
    const fromRecord = nextStore.tables.workspaces[item.fromWorkspace.id];
    const toRecord = nextStore.tables.workspaces[plan.target.id];
    if (fromRecord && Array.isArray(fromRecord.sessionIds)) {
      fromRecord.sessionIds = fromRecord.sessionIds.filter((id) => id !== item.id);
      fromRecord.updatedAt = new Date().toISOString();
    }
    if (toRecord) {
      toRecord.sessionIds = Array.isArray(toRecord.sessionIds) ? toRecord.sessionIds : [];
      if (!toRecord.sessionIds.includes(item.id)) toRecord.sessionIds.push(item.id);
      toRecord.updatedAt = new Date().toISOString();
    }
  }
  assertStoreWritable(nextStore);

  for (const item of plan.sessions) applied.push(...moveSessionFiles(item, warnings));

  if (applied.length) {
    const backup = writeStore(paths, nextStore, stamp);
    applied.push({ kind: 'store', from: null, to: backup });
  }
  return { ok: true, applied, warnings };
}

/** 已有的 workspace.json 就不合法时先提醒：这种情况不该由本工具来「顺手修」 */
function storeHealthWarnings(store) {
  const errors = validateStore(store);
  if (!errors.length) return [];
  return [`现有 workspace.json 本身没通过自检（${errors.length} 项，例如：${errors[0]}），建议先修好再操作`];
}

/** 自检不过就别动文件：DSH 起来时读的是这个文件，写坏了等于把人挡在门外 */
function assertStoreWritable(store) {
  const errors = validateStore(store);
  if (errors.length) {
    throw new CoreError('workspace.json 改完通不过自检，已放弃（没有移动任何文件）', errors);
  }
}

// ---------------------------------------------------------------- workspace-move：工作区换路径

// ---------------------------------------------------------------- workspace-copy：工作区目录复制（--move-dir）

/** 检查复制目标的状态：只有「不存在」或「存在且为空目录」允许复制，非空一律拒绝 */
function inspectCopyTarget(to) {
  let stat;
  try {
    stat = fs.lstatSync(to);
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'missing', exists: false };
    throw new CoreError(`无法检查目标路径：${to}（${error.message}）`);
  }
  if (stat.isSymbolicLink()) {
    throw new CoreError(`目标路径是符号链接/Junction，拒绝复制：${to}`, [
      '请换一个真实目录作为新路径；复制进链接会写到链接指向的位置，迁移结果难以确认',
    ]);
  }
  if (!stat.isDirectory()) throw new CoreError(`目标路径已存在且不是目录：${to}`);
  const entries = fs.readdirSync(to);
  return { state: entries.length ? 'non-empty' : 'empty', exists: true };
}

/**
 * 计划：把工作区目录从旧路径复制到新路径（`--move-dir` / `--relocate`）。
 *
 * 只读：不创建、不复制、不删除。规则：
 *   - 旧路径必须存在、是真实目录，且不是符号链接/Junction（Junction 只是救援兜底，不能当源）；
 *   - 新路径必须在旧目录之外，也不能等于/包含 DSH_HOME（否则 --remove-old 会连 DSH 状态一起删）；
 *   - 新路径必须不存在或为空目录；非空一律拒绝（不覆盖、不合并，中断后由用户清理/确认）；
 *   - 全量复制：隐藏文件、.git、.dsh-imported、未跟踪文件、空目录都包含；链接按内容复制。
 *
 * @param {{from: string, to: string, home?: string}} options
 */
export function planWorkspaceCopy({ from, to, home } = {}) {
  if (!from) throw new CoreError('缺少旧工作区路径');
  if (!to) throw new CoreError('缺少目标路径 --to');
  if (!path.isAbsolute(from)) throw new CoreError(`旧工作区路径不是绝对路径：${from}`);
  if (!path.isAbsolute(to)) throw new CoreError(`目标路径必须是绝对路径：${to}`);
  const source = path.resolve(from);
  const target = path.resolve(to);

  if (source === path.parse(source).root) {
    throw new CoreError(`旧工作区路径是文件系统根目录，拒绝复制：${source}`);
  }
  let sourceStat;
  try {
    sourceStat = fs.lstatSync(source);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new CoreError(`旧工作区目录不存在，无法复制：${source}`, [
        '如果你已经把目录移动/复制到新路径，请去掉 --move-dir，只迁移 DSH 状态',
        '已误移导致 working-directory 报错时，见 docs/WORKSPACE-MIGRATION.md 的 Junction 救援',
      ]);
    }
    throw new CoreError(`无法读取旧工作区目录：${source}（${error.message}）`);
  }
  if (sourceStat.isSymbolicLink()) {
    throw new CoreError(`旧工作区路径是符号链接/Junction，拒绝 --move-dir 复制：${source}`, [
      'Junction 只用于迁移期兜底；请先确认新路径完整并移除 Junction，或按 docs/WORKSPACE-MIGRATION.md 的手工流程迁移',
      '若只是要让 DSH 状态指向已存在的新路径，请去掉 --move-dir',
    ]);
  }
  if (!sourceStat.isDirectory()) throw new CoreError(`旧工作区路径不是目录：${source}`);

  const relation = pathRelation(target, source);
  if (relation === 'same') throw new CoreError(`目标路径和当前路径相同：${target}`);
  if (relation === 'inside') {
    throw new CoreError(`目标路径在旧工作区目录里面，拒绝复制：${target}`, [
      '复制到源目录内部会导致无限递归；请把新路径放在旧目录之外',
    ]);
  }
  if (home) {
    const homeRelation = pathRelation(home, source);
    if (homeRelation === 'same' || homeRelation === 'inside') {
      throw new CoreError(`旧工作区目录包含 DSH_HOME，拒绝复制/删除：${source}`, [
        `DSH_HOME: ${home}；工作区目录不能包含 DSH 状态目录，否则删除旧目录会连会话一起删掉`,
      ]);
    }
    const targetHomeRelation = pathRelation(target, home);
    if (targetHomeRelation === 'same' || targetHomeRelation === 'inside') {
      throw new CoreError(`目标路径在 DSH_HOME 里面，拒绝复制：${target}`, [
        `DSH_HOME: ${home}；不要把工作区目录复制进 DSH 状态目录`,
      ]);
    }
  }

  const targetInfo = inspectCopyTarget(target);
  if (targetInfo.state === 'non-empty') {
    throw new CoreError(`目标目录已存在且非空：${target}`, [
      '--move-dir 只复制到不存在或空的目标目录，避免覆盖已有文件',
      '如果上次复制或状态迁移中断：确认目标是否完整；目录已复制好时去掉 --move-dir，只迁移 DSH 状态',
      '也可以先手动清理/改名目标目录再重试',
    ]);
  }

  const counters = scanTree(source);
  return {
    from: source,
    to: target,
    targetExists: targetInfo.exists,
    targetState: targetInfo.state,
    files: counters.files,
    dirs: counters.dirs,
    bytes: counters.bytes,
    links: counters.links,
  };
}

/**
 * 执行复制（apply）。复制前重新检查目标状态与源类型，防止计划后目录被占用或替换；
 * 复制中途失败时旧目录原样保留，调用方需要提示「目标可能不完整」。
 *
 * @param {ReturnType<typeof planWorkspaceCopy>} plan
 */
export function applyWorkspaceCopy(plan) {
  if (!plan?.from || !plan?.to) throw new CoreError('复制计划缺少源路径或目标路径');
  let sourceStat;
  try {
    sourceStat = fs.lstatSync(plan.from);
  } catch (error) {
    throw new CoreError(`旧工作区目录在复制前消失了：${plan.from}（${error.message}）`);
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new CoreError(`旧工作区路径在复制前发生了变化（不是真实目录）：${plan.from}`);
  }
  const targetInfo = inspectCopyTarget(plan.to);
  if (targetInfo.state === 'non-empty') {
    throw new CoreError(`目标目录在复制前已非空：${plan.to}`, ['请确认目标目录来源后重试']);
  }
  const counters = copyTree(plan.from, plan.to);
  return {
    copied: true,
    files: counters.files,
    dirs: counters.dirs,
    bytes: counters.bytes,
    links: counters.links,
  };
}

/**
 * 计划：把工作区的登记路径从旧路径换到新路径，并让「跟着工作区走」的会话一起迁移。
 *
 * 跟随规则不需要任何标记：`header.cwd` 与旧工作区路径相同就跟随，
 * 不同（已经被单独迁走过）就跳过并提示。
 *
 * DSH 没有改工作区路径的 API（ctx.workspaceController 只能改名/删除/排序），
 * 所以这里只能磁盘操作：改 workspace.json 的 path、搬 sessions 项目目录、改 header.cwd。
 * 工作区目录里的**文件本身不动**——那是用户自己的代码，搬它风险远大于收益。
 * 需要连同目录文件一起复制时由 `--move-dir` 在上层先调 planWorkspaceCopy/applyWorkspaceCopy，
 * 再把 `allowMissingTarget` / `sidecarsCopied` 传给本函数。
 *
 * @param {object} options
 * @param {string} [options.home]
 * @param {string} options.workspace 工作区（路径 / 标题 / id）
 * @param {string} options.to 新路径
 * @param {boolean} [options.clearCache] 迁移后删除投影缓存
 * @param {string} [options.title] 同步工作区标题（非空；与路径在同一次 workspace.json 写入中落盘）
 * @param {boolean} [options.allowMissingTarget] --move-dir 时目标可能还没复制出来
 * @param {boolean} [options.sidecarsCopied] 旁挂目录会/已随 --move-dir 复制到新路径，不再搬移
 */
export function planWorkspaceMove({
  home,
  workspace,
  to,
  clearCache = false,
  title,
  allowMissingTarget = false,
  sidecarsCopied = false,
}) {
  const paths = dshPaths(home);
  const store = loadStore(paths);
  const workspaces = loadWorkspaces(store);
  const current = findWorkspace(workspaces, workspace);
  if (!current) {
    throw new CoreError(`没有这个工作区：${workspace}`, workspaces.map((ws) => `${ws.title}  ${ws.path}`));
  }
  if (!to) throw new CoreError('缺少目标路径 --to');

  let titleChange = null;
  if (title !== undefined && title !== null) {
    if (typeof title !== 'string' || title.trim() === '') {
      throw new CoreError('工作区标题不能为空', ['用法：--title "新标题"（首尾空白会被去掉）']);
    }
    titleChange = { from: current.title, to: title.trim() };
  }

  const nextPath = path.resolve(to);
  if (!path.isAbsolute(to)) {
    throw new CoreError(`目标路径必须是绝对路径：${to}`, ['相对路径会被解析到当前目录，DSH 里存的是绝对路径']);
  }
  if (samePath(nextPath, current.path)) {
    throw new CoreError(`目标路径和当前路径相同：${nextPath}`);
  }
  if (fs.existsSync(nextPath)) {
    if (!fs.statSync(nextPath).isDirectory()) throw new CoreError(`目标不是目录：${nextPath}`);
  } else if (!allowMissingTarget) {
    throw new CoreError(`目标目录不存在：${nextPath}`, [
      '本命令只改 DSH 侧登记，不搬运工作区里的文件；请先把目录移到位（或新建），再执行',
    ]);
  }

  const claimed = workspaces.find((ws) => ws.id !== current.id && ws.path && samePath(ws.path, nextPath));
  if (claimed) {
    throw new CoreError(`目标路径已被工作区「${claimed.title}」占用：${nextPath}`, [
      'DSH 启动时要求工作区路径唯一，两个工作区指向同一目录会直接报错',
    ]);
  }

  const onDisk = scanSessions(paths);
  const sessions = [];
  const warnings = storeHealthWarnings(store);
  for (const id of current.sessionIds) {
    const copies = onDisk.filter((item) => item.id === id);
    if (copies.length === 0) {
      warnings.push(`会话 ${id} 已登记但磁盘上没有日志，跟着路径一起改也没有意义，跳过`);
      continue;
    }
    if (copies.length > 1) {
      warnings.push(`会话 ${id} 有 ${copies.length} 份目录，先清理再迁移`);
      continue;
    }
    const item = copies[0];
    const header = readHeaderOrThrow(item);
    if (!header.cwd || !samePath(header.cwd, current.path)) {
      warnings.push(
        `会话 ${id} 的 cwd 是 ${header.cwd ?? '（空）'}，不等于工作区路径，不跟随（它已经属于别的工作区）`
      );
      continue;
    }
    const toDir = sessionDirFor(paths, nextPath, id);
    const sidecarFrom = sidecarDirFor(current.path, id);
    const sidecarTo = sidecarDirFor(nextPath, id);
    let sidecar = null;
    if (fs.existsSync(sidecarFrom) && !sidecarsCopied) {
      if (fs.existsSync(sidecarTo)) {
        // 工作区目录已被用户先行复制（或手工搬过旁挂）：保留新路径那份，旧路径的交给旧目录一起处理
        warnings.push(`会话 ${id} 的旁挂目录在新路径已存在，保留新路径那份；旧路径的旁挂文件留在旧目录：${sidecarFrom}`);
      } else {
        sidecar = { from: sidecarFrom, to: sidecarTo };
      }
    }
    sessions.push({
      id,
      fromWorkspace: { id: current.id, title: current.title, path: current.path },
      fromDir: item.dir,
      toDir,
      fromCwd: header.cwd,
      toCwd: nextPath,
      sidecar,
      cache: cacheFileFor(paths, id),
    });
  }
  // 子 agent 的子会话不登记工作区，但 cwd 指向这个工作区：跟着走，否则父会话换路径后子会话会留在旧项目目录
  const childItems = followChildren({
    paths,
    relations: parentChildIndex(paths),
    onDisk,
    parents: new Map(sessions.map((item) => [item.id, item])),
    toCwd: nextPath,
    warnings,
  });
  sessions.push(...childItems);

  for (const item of sessions) assertTargetFree(item);

  // 旧项目目录里如果还有别的会话，就不能删
  const oldProject = path.join(paths.sessionsRoot, projectKey(current.path));
  let leftover = [];
  if (fs.existsSync(oldProject)) {
    const moving = new Set(sessions.map((item) => item.id));
    leftover = fs.readdirSync(oldProject).filter((entry) => !moving.has(entry));
  }
  const removeOldProject = fs.existsSync(oldProject) && leftover.length === 0;

  const changes = [
    { kind: 'workspace-path', from: current.path, to: nextPath },
    ...(titleChange && titleChange.to !== current.title
      ? [{ kind: 'workspace-title', from: titleChange.from, to: titleChange.to }]
      : []),
    ...sessions.flatMap((item) => [
      { kind: 'header-cwd', id: item.id, from: item.fromCwd, to: item.toCwd },
      { kind: 'session-dir', id: item.id, from: item.fromDir, to: item.toDir },
      ...(item.sidecar ? [{ kind: 'sidecar', id: item.id, from: item.sidecar.from, to: item.sidecar.to }] : []),
      ...(item.isChild ? [{ kind: 'child-session', id: item.id, from: `父会话 ${item.parentId}`, to: current.title }] : []),
      ...(clearCache && fs.existsSync(item.cache) ? [{ kind: 'cache', id: item.id, from: item.cache, to: null }] : []),
    ]),
    ...(removeOldProject ? [{ kind: 'remove-empty-dir', from: oldProject, to: null }] : []),
  ];

  if (leftover.length) {
    warnings.push(`旧项目目录里还有 ${leftover.length} 个没有登记的会话目录，保留不动：${oldProject}`);
  }

  return {
    op: 'workspace-move',
    ok: true,
    home: paths.home,
    store,
    workspaces,
    workspace: {
      id: current.id,
      title: current.title,
      oldPath: current.path,
      newPath: nextPath,
      newTitle: titleChange ? titleChange.to : current.title,
    },
    title: titleChange,
    sessions,
    clearCache,
    removeOldProject,
    oldProject,
    changes,
    warnings,
  };
}

export function applyWorkspaceMove(plan) {
  assertStandaloneWrite(plan.home);
  const paths = dshPaths(plan.home);
  const applied = [];
  const warnings = [...plan.warnings];
  const stamp = timestamp();

  // 先在内存里改登记并自检（路径唯一性就在这一步被发现），通过后才动文件
  const nextStore = structuredClone(plan.store);
  const record = nextStore.tables.workspaces[plan.workspace.id];
  record.path = plan.workspace.newPath;
  // 标题与路径在同一次写入里落盘：一个备份、一次原子替换，不会出现「路径改了标题没改」的半截状态。
  // 标题是可选参数；未传时保持用户原来的标题。
  if (plan.title && typeof plan.title.to === 'string' && plan.title.to !== record.title) {
    record.title = plan.title.to;
  }
  record.updatedAt = new Date().toISOString();
  assertStoreWritable(nextStore);

  for (const item of plan.sessions) {
    applied.push(...moveSessionFiles(item, warnings));
    if (plan.clearCache && fs.existsSync(item.cache)) {
      removeTree(item.cache);
      applied.push({ kind: 'cache', id: item.id, from: item.cache, to: null });
    }
  }
  applied.push({ kind: 'workspace-path', from: plan.workspace.oldPath, to: plan.workspace.newPath });
  if (plan.title && plan.title.to !== plan.title.from) {
    applied.push({ kind: 'workspace-title', from: plan.title.from, to: plan.title.to });
  }

  const backup = writeStore(paths, nextStore, stamp);
  applied.push({ kind: 'store', from: null, to: backup });

  if (plan.removeOldProject && fs.existsSync(plan.oldProject)) {
    const still = fs.readdirSync(plan.oldProject);
    if (still.length === 0) {
      fs.rmdirSync(plan.oldProject);
      applied.push({ kind: 'remove-empty-dir', from: plan.oldProject, to: null });
    }
  }

  return { ok: true, applied, warnings };
}

/**
 * 校验一次 workspace-move 是否真的落到位（只读，重新从磁盘读取，不信内存里的 plan/result）。
 *
 * 检查项：workspace.json 可解析且通过自检、登记路径/标题已更新、新目录存在、
 * 每个跟随会话的新目录就位且 header.cwd 指向新路径、目录名 == projectKey(header.cwd)、
 * 旧会话目录已清理、登记仍包含这些会话、旧旁挂文件有对应副本、旧项目目录按计划清理。
 *
 * 校验通过前**不能**删除旧工作区目录（`--remove-old` 只在 verify.ok 后才动手）。
 *
 * @param {ReturnType<typeof planWorkspaceMove>} plan 已 apply 的计划（或移动后的重新计划）
 * @returns {{ok: boolean, checks: Array<{name: string, ok: boolean, detail: string}>}}
 */
export function verifyWorkspaceMove(plan) {
  const paths = dshPaths(plan.home);
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

  const { oldPath, newPath } = plan.workspace;
  const expectedTitle = plan.title?.to ?? plan.workspace.title;
  let record = null;
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(paths.storePath, 'utf8').replace(/^\uFEFF/, ''));
    check('workspace.json 可解析', true);
  } catch (error) {
    check('workspace.json 可解析', false, error.message);
  }
  if (store) {
    const errors = validateStore(store);
    check('workspace.json 通过自检', errors.length === 0, errors.join(' / ') || 'ok');
    record = store?.tables?.workspaces?.[plan.workspace.id] ?? null;
    check('工作区登记仍在', Boolean(record), plan.workspace.id);
    if (record) {
      check('工作区路径已更新', samePath(record.path, newPath), `实际 ${record.path} / 期望 ${newPath}`);
      check('工作区标题正确', record.title === expectedTitle, `实际「${record.title}」/ 期望「${expectedTitle}」`);
    }
  }
  let newDirOk = false;
  try {
    newDirOk = fs.statSync(newPath).isDirectory();
  } catch {
    newDirOk = false;
  }
  check('新工作区目录存在', newDirOk, newPath);

  for (const item of plan.sessions) {
    const shortId = item.id.slice(0, 12);
    const logFile = path.join(item.toDir, SESSION_LOG);
    const dirOk = fs.existsSync(logFile);
    check(`会话目录已就位：${shortId}`, dirOk, item.toDir);
    if (dirOk) {
      let header = null;
      try {
        header = readHeaderOnly(logFile);
      } catch (error) {
        check(`header.cwd 已更新：${shortId}`, false, `日志读不出来：${error.message}`);
      }
      if (header) {
        const cwdOk = typeof header.cwd === 'string' && samePath(header.cwd, newPath);
        check(`header.cwd 已更新：${shortId}`, cwdOk, `实际 ${header.cwd} / 期望 ${newPath}`);
        if (cwdOk) {
          // 与 DSH assertStoredIdentity 的 sameFile 一致：Windows 上大小写别名不算错（同 doctor）
          const actualProjectDir = path.dirname(item.toDir);
          const expectedProjectDir = path.join(paths.sessionsRoot, projectKey(header.cwd));
          check(
            `项目目录与 cwd 自洽：${shortId}`,
            samePath(actualProjectDir, expectedProjectDir),
            `${path.basename(actualProjectDir)} / 期望 ${path.basename(expectedProjectDir)}`
          );
        }
      }
    }
    if (!samePath(item.fromDir, item.toDir)) {
      check(`旧会话目录已清理：${shortId}`, !fs.existsSync(item.fromDir), item.fromDir);
    }
    if (!item.isChild && record) {
      check(`登记仍包含会话：${shortId}`, record.sessionIds?.includes(item.id) === true);
    }
    if (!item.isChild) {
      const oldSidecar = sidecarDirFor(oldPath, item.id);
      const newSidecar = sidecarDirFor(newPath, item.id);
      if (item.sidecar) {
        check(`旁挂文件已就位：${shortId}`, fs.existsSync(item.sidecar.to), item.sidecar.to);
      } else if (fs.existsSync(oldSidecar)) {
        // --move-dir 随目录复制、或用户先复制了目录：新路径必须有一份，否则不能删旧目录
        check(`旁挂文件已就位：${shortId}`, fs.existsSync(newSidecar), newSidecar);
      }
    }
  }

  if (plan.removeOldProject) {
    check('旧项目目录已清理', !fs.existsSync(plan.oldProject), plan.oldProject);
  }

  return { ok: checks.every((item) => item.ok), checks };
}

/**
 * 删除旧工作区目录（`--remove-old`）。只在 apply + verify 全部通过后由调用方执行。
 *
 * 安全约束：旧路径是符号链接/Junction 一律拒绝（Junction 只删链接本身，交给用户手动处理）；
 * 根目录、包含 DSH_HOME 的目录、以及「新路径不在旧目录之外」的情况都拒绝；
 * 删除统一走 removeTree（不用 fs.rmSync，非 ASCII 路径在 Windows 上会硬崩）。
 *
 * @param {string} oldPath
 * @param {{newPath?: string, home?: string}} [options]
 * @returns {{removed: boolean, existed: boolean}}
 */
export function removeOldWorkspaceDir(oldPath, { newPath, home } = {}) {
  if (!oldPath) throw new CoreError('缺少旧工作区路径');
  if (!path.isAbsolute(oldPath)) throw new CoreError(`旧工作区路径不是绝对路径：${oldPath}`);
  const target = path.resolve(oldPath);
  if (target === path.parse(target).root) {
    throw new CoreError(`拒绝删除文件系统根目录：${target}`);
  }
  if (home) {
    const homeRelation = pathRelation(home, target);
    if (homeRelation === 'same' || homeRelation === 'inside') {
      throw new CoreError(`旧工作区目录包含 DSH_HOME，拒绝删除：${target}`, [
        `DSH_HOME: ${home}；删掉它会把 DSH 状态一起删掉`,
      ]);
    }
  }
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return { removed: false, existed: false };
    throw new CoreError(`无法检查旧工作区目录：${target}（${error.message}）`);
  }
  if (stat.isSymbolicLink()) {
    throw new CoreError(`旧路径是符号链接/Junction，拒绝 --remove-old：${target}`, [
      'Junction 只用于迁移期兜底；请确认新路径无误后单独删除链接本身，不要递归删除它指向的目录',
      `PowerShell：Remove-Item -LiteralPath "${target}" -Force`,
    ]);
  }
  if (!stat.isDirectory()) throw new CoreError(`旧路径不是目录，拒绝 --remove-old：${target}`);
  if (newPath) {
    if (!fs.existsSync(newPath)) throw new CoreError(`新路径不存在，拒绝删除旧目录：${newPath}`);
    if (pathRelation(newPath, target) !== 'outside') {
      throw new CoreError(`新路径不在旧目录之外，拒绝删除旧目录：${newPath}`);
    }
  }
  removeTree(target);
  return { removed: true, existed: true };
}

// ---------------------------------------------------------------- delete：永久删除

export function planDelete({ home, ids }) {
  const paths = dshPaths(home);
  const store = loadStore(paths);
  const workspaces = loadWorkspaces(store);
  const onDisk = scanSessions(paths);
  const known = [...new Set([...onDisk.map((item) => item.id), ...workspaces.flatMap((ws) => ws.sessionIds)])];
  const resolved = resolveSessionIds(known, ids);
  const warnings = [...storeHealthWarnings(store), ...resolved.warnings];

  // 父子会话（DSH 0.2.2-rc.3 起的 subagent）：不登记到工作区，但目录在会话目录里。
  // 删父会话不会连带删子会话，删子会话也可能让父会话的子任务历史缺一条，所以先提醒。
  const relations = parentChildIndex(paths);
  const invoked = new Set(resolved.ids);
  for (const id of resolved.ids) {
    const info = relations.get(id);
    if (!info) continue;
    if (info.parentSession) {
      warnings.push(`会话 ${id} 是子会话（父会话 ${info.parentSession}），删除后父会话里对它的引用会失效`);
    }
    const children = [...relations].filter(([, meta]) => meta.parentSession === id).map(([childId]) => childId);
    if (children.length) {
      warnings.push(
        `会话 ${id} 有 ${children.length} 个子会话（${children.slice(0, 3).join(', ')}${children.length > 3 ? ' …' : ''}），` +
          '删除不会连带删掉它们，需要的话一并删'
      );
    }
  }
  const sessions = resolved.ids.map((id) => {
    const dirs = onDisk.filter((item) => item.id === id);
    if (dirs.length > 1) warnings.push(`会话 ${id} 有 ${dirs.length} 份目录，会一起删掉`);
    const sidecars = [];
    for (const ws of workspaces) {
      if (!ws.path) continue;
      const dir = sidecarDirFor(ws.path, id);
      if (fs.existsSync(dir)) sidecars.push(dir);
    }
    const cache = cacheFileFor(paths, id);
    const registered = workspaces
      .filter((ws) => ws.sessionIds.includes(id))
      .map((ws) => ({ id: ws.id, title: ws.title }));
    const archived = Array.isArray(store.global?.archivedSessionIds) && store.global.archivedSessionIds.includes(id);
    const pinned = Array.isArray(store.global?.pinnedSessionIds) && store.global.pinnedSessionIds.includes(id);
    return {
      id,
      dirs: dirs.map((item) => item.dir),
      sidecars,
      cache: fs.existsSync(cache) ? cache : null,
      registered,
      archived,
      pinned,
    };
  });

  const changes = sessions.flatMap((item) => [
    ...item.dirs.map((dir) => ({ kind: 'delete-session-dir', id: item.id, from: dir, to: null })),
    ...item.sidecars.map((dir) => ({ kind: 'delete-sidecar', id: item.id, from: dir, to: null })),
    ...(item.cache ? [{ kind: 'delete-cache', id: item.id, from: item.cache, to: null }] : []),
    ...(item.registered.length
      ? [{ kind: 'unregister', id: item.id, from: item.registered.map((ws) => ws.title).join(', '), to: null }]
      : []),
    ...(item.archived ? [{ kind: 'unarchive', id: item.id, from: 'archivedSessionIds', to: null }] : []),
    ...(item.pinned ? [{ kind: 'unpin', id: item.id, from: 'pinnedSessionIds', to: null }] : []),
  ]);

  return { op: 'delete', ok: sessions.length > 0, home: paths.home, store, workspaces, sessions, changes, warnings };
}

export function applyDelete(plan) {
  assertStandaloneWrite(plan.home);
  const paths = dshPaths(plan.home);
  const applied = [];
  const warnings = [];
  const stamp = timestamp();
  const ids = new Set(plan.sessions.map((item) => item.id));

  // 先在内存里算好新的登记并自检：不通过就一个文件都不删
  const nextStore = structuredClone(plan.store);
  for (const record of Object.values(nextStore.tables?.workspaces ?? {})) {
    if (Array.isArray(record.sessionIds) && record.sessionIds.some((id) => ids.has(id))) {
      record.sessionIds = record.sessionIds.filter((id) => !ids.has(id));
      record.updatedAt = new Date().toISOString();
    }
  }
  const global = nextStore.global ?? {};
  if (Array.isArray(global.archivedSessionIds)) {
    global.archivedSessionIds = global.archivedSessionIds.filter((id) => !ids.has(id));
  }
  if (Array.isArray(global.pinnedSessionIds)) {
    global.pinnedSessionIds = global.pinnedSessionIds.filter((id) => !ids.has(id));
  }
  assertStoreWritable(nextStore);

  // 再删文件：删不掉（文件被占用）就整单停下，不动 workspace.json，
  // 免得出现「登记没了、目录还在」的半截状态。
  for (const item of plan.sessions) {
    for (const dir of [...item.dirs, ...item.sidecars]) {
      try {
        removeTree(dir);
        applied.push({ kind: item.dirs.includes(dir) ? 'delete-session-dir' : 'delete-sidecar', id: item.id, from: dir, to: null });
      } catch (error) {
        warnings.push(`删除失败：${dir}（${error.message}）`);
      }
    }
    if (item.cache) {
      try {
        removeTree(item.cache);
        applied.push({ kind: 'delete-cache', id: item.id, from: item.cache, to: null });
      } catch (error) {
        warnings.push(`删除失败：${item.cache}（${error.message}）`);
      }
    }
  }
  const failed = warnings.some((line) => line.startsWith('删除失败'));
  if (failed) {
    warnings.push('有文件删不掉，workspace.json 保持原样（重新执行一次即可继续）');
    return { ok: false, applied, warnings };
  }

  const backup = writeStore(paths, nextStore, stamp);
  applied.push({ kind: 'store', from: null, to: backup });
  for (const id of ids) applied.push({ kind: 'unregister', id, from: null, to: null });
  return { ok: true, applied, warnings };
}

// ---------------------------------------------------------------- repair：补 system 头

// 空 system 头：占住受保护的 surface 节点 0，恢复时由真实系统提示替换，不进模型上下文
function makeSystemEvent(turn, step) {
  return {
    type: 'system/message',
    seq: 0,
    time: Date.now(),
    data: {
      turn,
      step,
      message: {
        role: 'system',
        content: [],
        source: { kind: 'system-prompt' },
        id: randomId(),
      },
    },
    surfaceOp: 'append',
  };
}

function randomId() {
  return globalThis.crypto?.randomUUID?.() ?? `sys-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** v4 要求 surface 第一个节点是 system/message；返回修补后的新事件数组 */
export function planRepairEvents(events) {
  const systemIndexes = events.map((event, index) => (event.type === 'system/message' ? index : -1)).filter((i) => i >= 0);
  const firstSurfaceIndex = events.findIndex((event) => SURFACE_TYPES.has(event.type));
  if (firstSurfaceIndex < 0) return { action: 'skip', reason: '没有 surface 事件' };
  if (systemIndexes.length && systemIndexes[0] === firstSurfaceIndex) return { action: 'ok' };

  const copy = events.map((event) => ({ ...event }));
  if (systemIndexes.length) {
    const source = copy[systemIndexes[0]];
    copy.splice(systemIndexes[0], 1);
    copy.splice(firstSurfaceIndex, 0, { ...source, data: { ...source.data, turn: 1, step: 1 }, surfaceOp: 'append' });
    return { action: 'move', events: copy };
  }
  copy.splice(firstSurfaceIndex, 0, makeSystemEvent(1, 1));
  return { action: 'insert', events: copy };
}

/** 重排 seq，并同步改写 session/title 里引用的 messageSeqs */
export function resequenceEvents(events) {
  const mapping = new Map();
  events.forEach((event, index) => mapping.set(event.seq, index));
  return events.map((event, index) => {
    const next = { ...event, seq: index };
    if (next.type === 'session/title' && Array.isArray(next.data?.messageSeqs)) {
      next.data = { ...next.data, messageSeqs: next.data.messageSeqs.map((seq) => mapping.get(seq) ?? seq) };
    }
    return next;
  });
}

/**
 * 计划：体检所有会话（或指定目录），给出需要修补的清单。
 * @param {object} options
 * @param {string} [options.home]
 * @param {string[]} [options.targets] 会话目录或日志文件；省略 = 全部
 */
export function planRepair({ home, targets = [] }) {
  const paths = dshPaths(home);
  let items;
  if (targets.length) {
    items = targets.map((target) => {
      const dir = target.endsWith(SESSION_LOG) ? path.dirname(target) : target;
      const file = path.join(dir, SESSION_LOG);
      if (!fs.existsSync(file)) throw new CoreError(`找不到会话日志：${file}`);
      return { id: path.basename(dir), dir, file };
    });
  } else {
    items = scanSessions(paths);
  }

  const sessions = [];
  const warnings = [];
  let skipped = 0;
  for (const item of items) {
    let info;
    try {
      info = readSessionLog(item.file);
    } catch (error) {
      warnings.push(`跳过 ${item.id}：日志读不出来（${error.message}）`);
      continue;
    }
    const plan = planRepairEvents(info.events);
    if (plan.action === 'ok') continue;
    if (plan.action === 'skip') {
      // 只有权限/沙箱这类设置事件的空会话：没有 surface 就无所谓 system 头
      skipped += 1;
      continue;
    }
    sessions.push({ ...item, action: plan.action, events: plan.events, header: info.header });
  }

  const changes = sessions.map((item) => ({
    kind: 'repair',
    id: item.id,
    from: item.action,
    to: path.join(item.dir, SESSION_LOG),
  }));

  return { op: 'repair', ok: true, home: paths.home, scanned: items.length, skipped, sessions, changes, warnings };
}

export function applyRepair(plan, { clearCache = true } = {}) {
  assertStandaloneWrite(plan.home);
  const paths = dshPaths(plan.home);
  const applied = [];
  for (const item of plan.sessions) {
    const events = resequenceEvents(item.events);
    writeSessionLog(item.file, item.header, events);
    applied.push({ kind: 'repair', id: item.id, from: item.action, to: item.file });
    const cache = cacheFileFor(paths, item.id);
    // 序号变了，投影缓存里的行就对不上了；直接丢掉，下次打开时重建
    if (clearCache && fs.existsSync(cache)) {
      removeTree(cache);
      applied.push({ kind: 'cache', id: item.id, from: cache, to: null });
    }
  }
  return { ok: true, applied, warnings: plan.warnings };
}
