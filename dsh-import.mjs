#!/usr/bin/env node
/**
 * dsh-import.mjs — 把 Edge 扩展导出的 DeepSeek 对话重建为 DSH 会话
 *
 * 用法：
 *   node dsh-import.mjs <导出文件或目录> [更多文件...] [选项]
 *   node dsh-import.mjs --tui              # 交互式导入（等同 dsh-import-tui；只能单独使用）
 *   dsh-import-tui                         # 全局安装后的交互式入口
 *
 * 选项：
 *   --tui                   启动交互式导入 TUI（写入前会确认；等同 dsh-import-tui；不能与其它参数并用）
 *   --workspace <路径>      导入到哪个 DSH 工作区（默认交互选择）
 *   --list                  只列出工作区，不导入
 *   --list-sessions         列出官方 ZIP 里的会话（含分支数 / 已导入标记），不导入
 *   --pick <编号或id,...>   官方 ZIP 里要导入的会话（all 表示全部）
 *   --thinking              保留思考过程（默认丢弃）
 *   --keep-interrupted      保留中断输出的原文（默认只留占位符）
 *   --keep-all              保留编辑 / 重新生成留下的所有版本（默认只留当前）
 *   --from-index <N>        从选中分支的第 N 条消息开始导入（0 起算）
 *   --from-match <关键词>   从第一条包含关键词的用户消息开始导入
 *   --tail <N>              只导入最后 N 轮
 *   --text-only             只导入文本：不写附件文件，正文不带附件行（附件名仍进存档）
 *   --branch <值>           官方 ZIP 分支：current（默认）/ latest / longest / <序号> / <叶子消息 id>
 *   --dedupe=skip|all       重复导入策略：skip（默认：相同内容跳过，较新 / 更全的替换记录）；all 等同 --allow-duplicate
 *   --allow-duplicate       即使已导入过也再导入一份（同 --dedupe=all）
 *   --sidecar-dir <路径>    旁挂文件（manifest.json / memory.md 等）写到指定目录
 *   --no-sidecar            旁挂文件写到 DSH 目录（$DSH_HOME/import-archive）
 *   --dry-run               只解析并打印计划，不写盘（不写会话 / 侧挂 / 账本）
 *   --no-register           只写会话文件，不修改 workspace.json
 *   --json                  机器可读输出：stdout 只输出 NDJSON（progress 行 + 唯一 outcome 行）
 *   --dir <路径> / --set-dir <路径> / --lang <zh|en>
 *   --provider / --model / --context-window / --no-auto-trim / --no-system-head / --no-acl-fix
 *   --doctor / --audit / --repair
 *
 * 停止（Ctrl+C / --json / 宿主 signal）：默认「保留已完成部分并停止」；写入过程中会在
 * 附件/会话/登记/账本检查点停下；TUI 与交互式 CLI 询问 继续 / 保留并停止 / 停止并丢弃。
 * 丢弃只回滚本次运行创建的会话与旁挂目录，不动已存在会话、workspace.json 与账本。
 *
 * 原理：
 *   DSH 的会话是 ~/.dsh/sessions/--<规范化工作区路径>--/session-<uuid>/session.v4.jsonl.zstd，
 *   而侧边栏列表来自 ~/.dsh/storages/workspace.json 里的 sessionIds 数组。
 *   本脚本两处都写，并在改 workspace.json 前留备份。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { projectKey, removeTree } from './session-core.mjs';
import { IMPORT_ERROR_CODES as EC, ImportError, describeImportError, formatImportError } from './import-errors.mjs';
import { findRunningDsh, shouldProbeHost } from './host-process.mjs';
import {
  inspectOfficialExport,
  openExportArchive,
  readOfficialSessionFile,
  convertOfficialSession,
  listOfficialBranches,
  resolveOfficialBranch,
  resolveOfficialPicks,
} from './official-export.mjs';
import {
  planAttachments,
  saveAttachments,
  attachmentLinesForMessage,
  attachmentSummary,
} from './attachment-plan.mjs';
import {
  ledgerPath,
  readImportedMarks,
  planDedupe,
  buildLedgerRecord,
  recordImports,
} from './import-ledger.mjs';
import {
  archiveNeeded,
  renderMemoryMd,
  buildManifest,
  writeSessionArchive,
} from './archive-writer.mjs';
import { estimateConversation, estimateImport, formatEstimate } from './estimate.mjs';
import { progressLine, outcomeSuccess, outcomeFailure, writeLine } from './ndjson.mjs';

// ---------------------------------------------------------------- 日志

// 同时写控制台和 import.log：脚本自己记录，cmd 就不用重定向 stdout，
// 交互式提问（选择工作区）才能正常显示。
// 脚本所在目录：源码运行时用 import.meta.url；打包成单文件（SEA / CJS）时退回 exe 目录
const SCRIPT_DIR = (() => {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return path.dirname(process.execPath);
  }
})();

const LOG_FILE = path.join(SCRIPT_DIR, 'import.log');
try {
  fs.writeFileSync(LOG_FILE, `===== ${new Date().toLocaleString('zh-CN')} =====\n`);
} catch {
  /* 没有写权限就不记日志 */
}

function tee(...args) {
  const line = args
    .map((value) => (typeof value === 'string' ? value : String(value)))
    .join(' ');
  try {
    fs.appendFileSync(LOG_FILE, `${line}\n`);
  } catch {
    /* 忽略日志失败 */
  }
  return line;
}

const originalLog = console.log.bind(console);
const originalError = console.error.bind(console);
let quiet = false; // --json 模式下只写日志文件，不往终端刷
console.log = (...args) => {
  const line = tee(...args);
  if (!quiet) originalLog(line);
};
console.error = (...args) => {
  const line = tee(...args);
  if (!quiet) originalError(line);
};

// ---------------------------------------------------------------- 参数

/** 每一轮导入的完整默认参数。runImport 会把所有字段重置，避免上一轮的值泄漏到下一轮。 */
function createDefaultOpts() {
  return {
    files: [],
    workspace: null,
    list: false,
    thinking: false,
    dryRun: false,
    register: true,
    json: false,
    dir: null,
    setDir: null,
    lang: null,
    keepAll: false,
    keepInterrupted: false,
    keepVersions: false,
    noSidecar: false,
    sidecarDir: null,
    pick: null,
    listSessions: false,
    insideHost: false,
    tui: false,
    tail: undefined,
    autoTrim: undefined,
    noSystemHead: false,
    noAclFix: false,
    doctor: false,
    audit: false,
    applyRepair: false,
    contextWindow: null,
    provider: null,
    model: null,
    fromIndex: null,
    fromMatch: null,
    only: null,
    textOnly: false,
    dedupe: 'skip',
    allowDuplicate: false,
    branch: null,
    branchLeafId: null,
    signal: null,
    shouldStop: null,
    stopMode: 'keep',
    onStopRequest: null,
    onProgress: null,
    hostWriter: null,
    tailNote: '',
    noAutoTrim: false,
  };
}

let opts = createDefaultOpts();

function parseArgs(argv) {
  opts = createDefaultOpts();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tui') opts.tui = true;
    else if (arg === '--workspace' || arg === '-w') opts.workspace = argv[++i];
    else if (arg === '--list') opts.list = true;
    else if (arg === '--thinking') opts.thinking = true;
    else if (arg === '--keep-all' || arg === '--keep-versions') opts.keepAll = true;
    else if (arg === '--keep-interrupted') opts.keepInterrupted = true;
    else if (arg === '--text-only') opts.textOnly = true;
    else if (arg === '--allow-duplicate') opts.allowDuplicate = true;
    else if (arg === '--dedupe' || arg.startsWith('--dedupe=')) {
      opts.dedupe = arg.startsWith('--dedupe=') ? arg.slice('--dedupe='.length) : argv[++i] ?? '';
    } else if (arg === '--branch') opts.branch = argv[++i] ?? '';
    else if (arg === '--branch-leaf-id') opts.branchLeafId = argv[++i] ?? '';
    else if (arg === '--tail') opts.tail = Number(argv[++i]);
    else if (arg === '--no-auto-trim') { opts.autoTrim = false; opts.noAutoTrim = true; }
    else if (arg === '--no-system-head') opts.noSystemHead = true;
    else if (arg === '--no-acl-fix') opts.noAclFix = true;
    else if (arg === '--doctor') opts.doctor = true;
    else if (arg === '--audit') opts.audit = true;
    else if (arg === '--repair') { opts.audit = true; opts.applyRepair = true; }
    else if (arg === '--no-sidecar' || arg === '--sidecar') opts.noSidecar = true;
    else if (arg === '--sidecar-dir') opts.sidecarDir = argv[++i];
    else if (arg === '--context-window') opts.contextWindow = Number(argv[++i]) || null;
    else if (arg === '--provider') opts.provider = argv[++i];
    else if (arg === '--model') opts.model = argv[++i];
    else if (arg === '--from-index') opts.fromIndex = Number(argv[++i]);
    else if (arg === '--from-match') opts.fromMatch = argv[++i];
    else if (arg === '--only') opts.only = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--pick') opts.pick = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--list-sessions') opts.listSessions = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-register') opts.register = false;
    else if (arg === '--dir') opts.dir = argv[++i];
    else if (arg === '--set-dir') opts.setDir = argv[++i];
    else if (arg === '--lang') opts.lang = argv[++i];
    else if (arg === '--json') {
      opts.json = true;
      quiet = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
      process.exit(0);
    } else opts.files.push(arg);
  }
}

// ---------------------------------------------------------------- 找导出文件

/**
 * 执行命令并读回 stdout。
 *
 * 不直接用 execFileSync 的默认管道：DSH 沙箱里的受限进程打不开命名管道，
 * 带管道的 spawn 会报 EPERM。改成把 stdout 写进临时文件再读，沙箱内外都能用。
 */
function runCapture(command, args) {
  const tmp = path.join(os.tmpdir(), `dsh-cmd-${process.pid}-${crypto.randomInt(1_000_000)}.txt`);
  let fd;
  let text = '';
  try {
    fd = fs.openSync(tmp, 'w');
    execFileSync(command, args, { stdio: ['ignore', fd, 'ignore'] });
  } catch {
    /* 命令失败时也读回已经写出的内容 */
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* 忽略 */
      }
    }
  }
  try {
    text = fs.readFileSync(tmp, 'utf8');
  } catch {
    text = '';
  }
  fs.rmSync(tmp, { force: true });
  return text;
}

function expandEnv(value) {
  return String(value).replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole);
}

/** 系统层面的「下载」目录（不含用户配置） */
function systemDownloadDirs() {
  const dirs = [];
  if (process.platform === 'win32') {
    try {
      const out = runCapture('reg', [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
        '/v',
        '{374DE290-123F-4565-9164-39C4925E467B}',
      ]);
      const match = out.match(/REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m);
      if (match) dirs.push(expandEnv(match[1].trim()));
    } catch {
      /* 拿不到注册表就退回候选目录 */
    }
  }
  dirs.push(path.join(os.homedir(), 'Downloads'));
  for (const letter of ['C', 'D', 'E', 'F', 'G', 'H']) {
    dirs.push(`${letter}:\\Downloads`);
  }
  return [...new Set(dirs.filter((dir) => dir && fs.existsSync(dir)))];
}

// ---------------------------------------------------------------- 配置

const CONFIG_FILE = path.join(SCRIPT_DIR, 'import.config.json');

function readConfigFile() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

let config = readConfigFile();

function getConfig() {
  return {
    downloadDir: config.downloadDir || systemDownloadDirs()[0] || '',
    subdir: config.subdir || 'dsh-import',
    lang: config.lang === 'en' ? 'en' : 'zh',
    // 超长对话默认自动截断：超过 autoTrimChars 就只导入最后 autoTrimTurns 轮
    autoTrim: config.autoTrim !== false,
    autoTrimChars: Number(config.autoTrimChars) || 120000,
    autoTrimTurns: Number(config.autoTrimTurns) || 20,
    autoTrimBudget: Number(config.autoTrimBudget) || 60000,
    ...config,
  };
}

function saveConfig(patch) {
  config = { ...getConfig(), ...patch };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
  return getConfig();
}

/** 实际要扫描的目录：配置优先，其次系统下载目录；每个目录还会看子目录 */
function downloadDirs() {
  const current = getConfig();
  const dirs = [];
  if (current.downloadDir) dirs.push(current.downloadDir);
  dirs.push(...systemDownloadDirs());
  const expanded = [];
  for (const dir of dirs) {
    expanded.push(dir);
    if (current.subdir) expanded.push(path.join(dir, current.subdir));
  }
  return [...new Set(expanded.filter((dir) => dir && fs.existsSync(dir)))];
}

/**
 * 认不认这个文件：约定名直接认；改过名的 .json 就看开头有没有格式标记。
 * （用户把导出文件重命名成「项目A.json」这种情况。）
 */
function looksLikeExport(file) {
  const name = path.basename(file);
  if (/^dsh-deepseek-.*\.json$/i.test(name)) return true;
  if (!/\.json$/i.test(name)) return false;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return buf.subarray(0, read).toString('utf8').includes('dsh-deepseek-export');
  } catch {
    return false;
  }
}

function newestExport() {
  let latest = null;
  let scanned = 0;
  for (const dir of downloadDirs()) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    scanned += names.length;
    for (const name of names) {
      if (!looksLikeExport(path.join(dir, name))) continue;
      const full = path.join(dir, name);
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) continue;
        if (!latest || stat.mtimeMs > latest.mtimeMs) latest = { full, mtimeMs: stat.mtimeMs };
      } catch {
        /* 跳过读不到的文件 */
      }
    }
  }
  return { latest, dirs: downloadDirs(), scanned };
}

/** 没给文件时自动挑下载目录里最新的导出；返回是否成功 */
function autoPickFile() {
  const found = newestExport();
  if (!found.latest) {
    console.error('用法：node dsh-import.mjs <导出文件或目录> [--workspace <路径>]');
    console.error('（交互式：dsh-import-tui 或 dsh-import --tui；也可以把文件拖到 dsh-import.cmd 上）');
    console.error(`\n已查找的下载目录：`);
    for (const dir of found.dirs) console.error(`  ${dir}`);
    if (!found.dirs.length) console.error('  （一个都没找到，Downloads 可能被重定向或不存在）');
    console.error(`\n文件名需要是 dsh-deepseek-*.json（共扫描 ${found.scanned} 个文件）`);
    return false;
  }
  console.log(`未指定文件，使用最新的导出：${found.latest.full}`);
  opts.files.push(found.latest.full);
  return true;
}

// 这些路径每次调用都会按当前 DSH_HOME 重新解析（测试 / 宿主可能在模块加载后切换环境变量）。
let DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
let SESSIONS_ROOT = path.join(DSH_HOME, 'sessions');
let WORKSPACE_STORE = path.join(DSH_HOME, 'storages', 'workspace.json');

function refreshDshPaths() {
  DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  SESSIONS_ROOT = path.join(DSH_HOME, 'sessions');
  WORKSPACE_STORE = path.join(DSH_HOME, 'storages', 'workspace.json');
}

/**
 * 独立进程写 workspace.json 前的保护。
 *
 * DSH 的 workspace 存储只在启动时读盘，之后整份 JSON 从内存写回。运行中的
 * DSH 不认外部改动；即使刚写完文件里有两个新 id，下一次它保存任何工作区
 * 状态（例如新建会话）都会把它们抹掉，会话随即落入侧栏的「未分组」。
 *
 * Host 插件（insideHost）本来就在 DSH 进程里，保留旧行为；临时 DSH_HOME
 * 是测试/隔离环境，不会碰到正在使用的 profile，因此也不拦。
 */
function assertWorkspaceWritable() {
  // 临时 DSH_HOME（测试 / 隔离环境）不拦；判断逻辑在 host-process.mjs 里，便于单测。
  if (!shouldProbeHost({ dshHome: DSH_HOME, insideHost: opts.insideHost, dryRun: opts.dryRun, register: opts.register })) {
    return;
  }
  const pids = findRunningDsh();
  if (!pids.length) return;
  throw new ImportError(
    EC.HOST_RUNNING,
    `检测到 DeepSeek Harness 正在运行（PID ${pids.join(', ')}）。请先完全退出 DSH（包括托盘/后台进程），再重新运行导入。` +
      'DSH 会把内存里的旧 workspace.json 写回并覆盖这次登记，导致会话显示为「未分组」；先重启再导入也无法补回已被覆盖的登记。'
  );
}

// ---------------------------------------------------------------- 工具

function readJson(file) {
  // 去掉可能的 UTF-8 BOM（记事本 / PowerShell 写的文件常带）
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/** ISO 字符串或 epoch 毫秒 → 毫秒数；无效值返回 undefined。 */
function timeMs(value) {
  const t = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(t) && t >= 0 ? Math.trunc(t) : undefined;
}

// ---------------------------------------------------------------- 工作区

function readWorkspaceStore() {
  if (!fs.existsSync(WORKSPACE_STORE)) {
    throw new ImportError(EC.WORKSPACE_NOT_FOUND, `找不到 ${WORKSPACE_STORE}，DSH 可能还没初始化过工作区`);
  }
  return readJson(WORKSPACE_STORE);
}

/**
 * 写回 workspace.json 前先自检字段，并通过备份回滚。
 *
 * DSH 对工作区条目要求 path/title/sessionIds/createdAt/updatedAt 齐全；
 * 少一个字段整个文件都会校验失败，DSH 连主窗口都起不来。这里把它变成
 * 「写入前拦截 + 自动回滚」，避免再出现 0.2.5 那种把用户挡在门外的情况。
 */
function commitWorkspaceStore(store, backup, label) {
  const required = ['path', 'title', 'sessionIds', 'createdAt', 'updatedAt'];
  for (const [id, ws] of Object.entries(store?.tables?.workspaces ?? {})) {
    const missing = required.filter((key) => !(key in ws));
    if (missing.length) {
      fs.copyFileSync(backup, WORKSPACE_STORE);
      throw new ImportError(
        EC.WRITE_FAILED,
        `workspace.json 自检失败：工作区 ${id} 缺字段 ${missing.join(', ')}；已从备份回滚（${path.basename(backup)}）`
      );
    }
  }
  fs.writeFileSync(WORKSPACE_STORE, JSON.stringify(store, null, 2) + '\n');
  if (label) console.log(label);
}

function listWorkspaces(store) {
  const table = store?.tables?.workspaces ?? {};
  return Object.entries(table).map(([id, ws]) => ({
    id,
    path: ws.path,
    title: ws.title || path.basename(ws.path || ''),
    sessionCount: (ws.sessionIds || []).length,
  }));
}

async function pickWorkspace(workspaces) {
  if (opts.workspace) {
    const wanted = path.resolve(opts.workspace).toLowerCase();
    const hit = workspaces.find((ws) => (ws.path || '').toLowerCase() === wanted);
    if (hit) return hit;

    // 目录存在就自动注册：DSH 只在启动时读 workspace.json，所以仍需重启才可见，
    // 但用户不必再为了「导入到一个新目录」先去界面里加一次工作区。
    const abs = path.resolve(opts.workspace);
    if (!fs.existsSync(abs)) {
      // 允许直接指定一个还不存在的目录，导入时顺手建出来（相当于 mkdir -p）
      fs.mkdirSync(abs, { recursive: true });
      console.log(`  已创建目录：${abs}`);
    }
    const id = crypto.randomUUID();
    const backup = `${WORKSPACE_STORE}.bak-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`;
    fs.copyFileSync(WORKSPACE_STORE, backup);
    const store = readJson(WORKSPACE_STORE);
    store.tables = store.tables || {};
    store.tables.workspaces = store.tables.workspaces || {};
    store.tables.workspaces[id] = {
      path: abs,
      title: path.basename(abs),
      sessionIds: [],
      // DSH 的 workspace schema 要求 createdAt 与 updatedAt 同时存在。
      // 少任意一个，整个 workspace.json 校验失败，DSH 窗口直接起不来。
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.global = store.global || {};
    store.global.workspaceIds = Array.isArray(store.global.workspaceIds) ? store.global.workspaceIds : [];
    if (!store.global.workspaceIds.includes(id)) store.global.workspaceIds.push(id);
    commitWorkspaceStore(store, backup, `  已自动注册新工作区：${abs}（备份 ${path.basename(backup)}）`);
    return { id, path: abs, title: path.basename(abs), sessionCount: 0 };
  }
  if (workspaces.length === 1) return workspaces[0];

  console.log('选择要导入到哪个 DSH 工作区：');
  workspaces.forEach((ws, i) => console.log(`  [${i + 1}] ${ws.title}  ${ws.path}  (${ws.sessionCount} 个会话)`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`序号 [1-${workspaces.length}]，回车默认 1：`);
  rl.close();
  const index = Math.min(Math.max(parseInt(answer.trim() || '1', 10) - 1, 0), workspaces.length - 1);
  return workspaces[index];
}

// ---------------------------------------------------------------- 读取导出

function expandFiles(inputs) {
  const out = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    if (!fs.existsSync(abs)) {
      console.error(`跳过不存在的路径：${abs}`);
      continue;
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(abs)) {
        if (/\.(json|zip)$/i.test(name)) out.push(path.join(abs, name));
      }
    } else out.push(abs);
  }
  return out;
}

/** 按文件头判断是否是 ZIP（暂存文件没有 .zip 扩展名，不能只看扩展名）。 */
function isZipFile(file) {
  try {
    const fd = fs.openSync(path.resolve(String(file)), 'r');
    try {
      const head = Buffer.alloc(4);
      const n = fs.readSync(fd, head, 0, 4, 0);
      return n >= 4 && head[0] === 0x50 && head[1] === 0x4b && [3, 5, 7].includes(head[2]) && [4, 6, 8].includes(head[3]);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/**
 * 返回 { list, options }：options 是导出时带的导入默认值（可被命令行覆盖）。
 * 每条对话补上 0.6 的 `source` 元信息（类型 / 文件 / 源更新时间），供去重比较与 manifest 用。
 */
function conversationsOf(file) {
  const raw = readJson(file);
  const options = raw && !Array.isArray(raw) ? raw.options ?? null : null;
  const withSource = (conversation, type) => {
    const createdAt = timeMs(conversation?.createdAt);
    const updatedAt = timeMs(conversation?.updatedAt);
    return {
      ...conversation,
      source: {
        type,
        path: file,
        ...(createdAt !== undefined ? { createdAt } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      },
    };
  };

  if (raw?.format === 'dsh-deepseek-export' && Array.isArray(raw.conversations)) {
    return { list: raw.conversations.map((c) => withSource(c, 'extension-json')), options };
  }
  if (Array.isArray(raw?.conversations)) {
    return { list: raw.conversations.map((c) => withSource(c, 'extension-json')), options };
  }
  if (Array.isArray(raw?.messages)) {
    const base = path.basename(file, '.json');
    return { list: [withSource({ id: base, title: base, messages: raw.messages }, 'raw')], options };
  }
  if (Array.isArray(raw)) {
    const base = path.basename(file, '.json');
    return { list: [withSource({ id: base, title: base, messages: raw }, 'raw')], options };
  }

  // 兼容 DeepSeek 网页/App 的原始响应
  const biz = raw?.data?.biz_data ?? raw?.biz_data;
  const msgs = biz?.chat_messages;
  if (Array.isArray(msgs) && msgs.length) {
    return {
      options,
      list: [
        withSource(
          {
            id: biz.chat_session?.id ?? path.basename(file, '.json'),
            title: biz.chat_session?.title ?? path.basename(file, '.json'),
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
  throw new Error(`${file}：无法识别的导出格式（既不是 dsh-deepseek-export，也没有 chat_messages）`);
}

// ---------------------------------------------------------------- 官方导出 ZIP（0.5.0 的 D）

function officialWhen(ms) {
  if (!ms) return '时间未知';
  try {
    return new Date(ms).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '时间未知';
  }
}

// ---------------------------------------------------------------- 生成会话

/** 旁挂文件放哪：默认在工作区里，可改到别处 */
function sidecarRoot(workspacePath) {
  if (opts.noSidecar) return path.join(DSH_HOME, 'import-archive');
  if (opts.sidecarDir) return path.resolve(opts.sidecarDir);
  return path.join(workspacePath, '.dsh-imported');
}

/** 纯路径计算，不建目录（干跑 / 标签 / 回滚用） */
function sidecarDirPath(workspacePath, sessionId) {
  return path.join(sidecarRoot(workspacePath), sessionId);
}

/** 正文里引用的显示路径：在工作区内就写相对路径，否则写绝对路径 */
function sidecarLabelFor(workspacePath, sessionId) {
  const full = sidecarDirPath(workspacePath, sessionId);
  const rel = path.relative(workspacePath, full);
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  return (inside ? rel : full).split(path.sep).join('/');
}

/**
 * 会话的旁挂目录：默认 <工作区>/.dsh-imported/<sessionId>/
 * 落在工作区时顺手放一个自忽略的 .gitignore，
 * 这样导入不会在用户仓库的 git status 里刷出一堆未跟踪文件。
 */
function sidecarDir(workspacePath, sessionId) {
  const root = sidecarRoot(workspacePath);
  const dir = path.join(root, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  if (path.resolve(root) === path.resolve(path.join(workspacePath, '.dsh-imported'))) {
    const ignore = path.join(root, '.gitignore');
    if (!fs.existsSync(ignore)) {
      try {
        fs.writeFileSync(ignore, '# DSH 导入存档（思考 / 全文 / 多版本；数据源带引用或附件时另存）\n*\n');
      } catch {
        /* 没有写权限就算了 */
      }
    }
  }
  return dir;
}

/**
 * 编辑提问 / 重新生成会产生树结构：同一个 parent 下、同角色的多条消息
 * 是同一处的多个版本。会话正文只保留当前分支（最后一条），
 * 其余版本交给 revisions.md 存档。
 */
function collapseVersions(messages) {
  const groups = new Map();
  const ordered = [];
  messages.forEach((message, index) => {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    // 没有 parentId 的导出（老捕获 / 别的工具生成）无法判重，
    // 每条各自成组，保持原来的线性行为。
    const key =
      message.parentId === null || message.parentId === undefined
        ? `#${index}|${role}`
        : `${message.parentId}|${role}`;
    const existing = groups.get(key);
    if (existing) {
      existing.entries.push(message);
      existing.active = message;
    } else {
      const group = { role, key, entries: [message], active: message };
      groups.set(key, group);
      ordered.push(group);
    }
  });
  return {
    active: ordered.map((group) => group.active),
    versions: ordered.filter((group) => group.entries.length > 1),
  };
}

function writeRevisions(conversation, workspacePath, sessionId, versions) {
  if (opts.dryRun || !versions.length) return null;
  const dir = sidecarDir(workspacePath, sessionId);
  const file = path.join(dir, 'revisions.md');
  const head = [
    '# 多版本存档',
    '',
    `- 会话：${conversation.title || '未命名对话'}`,
    `- 多版本处：${versions.length} 处`,
    `- 导出时间：${new Date().toISOString()}`,
    '',
    '> 会话正文只保留当前分支；下面是每次编辑 / 重新生成留下的所有版本。',
    '',
    '',
  ].join('\n');

  let index = 0;
  const body = versions
    .map((group) => {
      index += 1;
      const blocks = group.entries.map((entry, i) => {
        const active = entry === group.active;
        const time = entry.time ? new Date(entry.time).toLocaleString('zh-CN') : '时间未知';
        const label = `### 版本 ${i + 1}${active ? '（当前）' : '（已放弃）'} · ${time}`;
        const full = String(entry.content || '');
        const quoted = full
          .slice(0, 20000)
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n');
        const truncated = full.length > 20000 ? '\n>\n> …（已截断，原文见导出 JSON）' : '';
        return `${label}\n\n${quoted}${truncated}`;
      });
      return `## 第 ${index} 处 · ${group.role === 'user' ? '用户提问' : '助手回答'}\n\n${blocks.join('\n\n')}`;
    })
    .join('\n\n');

  fs.writeFileSync(file, `${head}${body}\n`);
  return file;
}

function writeReferences(conversation, workspacePath, sessionId, entries) {
  if (opts.dryRun || !entries.length) return null;
  const dir = sidecarDir(workspacePath, sessionId);
  const file = path.join(dir, 'references.md');
  const head = [
    '# 联网搜索引用',
    '',
    `- 会话：${conversation.title || '未命名对话'}`,
    `- 带引用的消息：${entries.length} 条`,
    `- 导出时间：${new Date().toISOString()}`,
    '',
    '> 正文里的 [reference:N] 已按编号还原成链接；这里是完整清单。',
    '',
    '',
  ].join('\n');
  const body = entries
    .map((entry) => {
      const lines = entry.references
        .map((ref, index) => `- [${index + 1}] ${ref.title ? `${ref.title} — ` : ''}${ref.url}`)
        .join('\n');
      return `## 消息 #${entry.messageIndex}（${entry.role}）\n\n${lines}`;
    })
    .join('\n\n');
  fs.writeFileSync(file, `${head}${body}\n`);
  return file;
}

function writeThinking(conversation, workspacePath, sessionId, entries) {
  if (opts.dryRun || !entries.length) return null;
  const dir = sidecarDir(workspacePath, sessionId);
  const file = path.join(dir, 'thinking.md');
  const head = [
    '# 思考过程存档',
    '',
    `- 会话：${conversation.title || '未命名对话'}`,
    `- 消息数：${(conversation.messages || []).length}`,
    `- 导出时间：${new Date().toISOString()}`,
    '',
    '> 仅供查阅，不进入对话上下文。',
    '',
    '',
  ].join('\n');
  const body = entries
    .map((entry) => {
      const time = entry.time ? new Date(entry.time).toLocaleString('zh-CN') : '时间未知';
      const quoted = String(entry.thinking)
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      return `## #${entry.index} ${entry.role} · ${time}\n\n${quoted}\n`;
    })
    .join('\n');
  fs.writeFileSync(file, head + body);
  return file;
}

/**
 * 把中间格式的对话落成 DSH v4 事件流。
 *
 * options（都可省略，省略时沿用当前这一轮导入的 opts / 0.5 行为）：
 * - `attachmentLines`: Map/对象 `${conversationId}:${messageIndex}` → 附件行数组；
 *   附件已在 Phase A/B 处理好，这里不再读写文件。
 * - `noteParts`: 第一条用户消息尾部「导入存档」索引的条目（调用方已拼好 label）。
 * - `tailNote`: 分支 / 截断说明（同样附在第一条用户消息尾部）。
 * - `hostSeed`: 宿主写入链模式的 seed：不写开头 `session/end-seed`（由 Session 在尾部追加），
 *   时间统一成非负安全整数，标题按 UTF-8 ≤ 80 字节截断。
 */
function buildEvents(conversation, workspacePath, sessionId, options = {}) {
  const o = {
    thinking: opts.thinking,
    keepAll: opts.keepAll,
    keepInterrupted: opts.keepInterrupted,
    provider: opts.provider,
    model: opts.model,
    contextWindow: opts.contextWindow,
    noSystemHead: opts.noSystemHead,
    tailNote: opts.tailNote || '',
    noteParts: null,
    attachmentLines: null,
    hostSeed: false,
    ...options,
  };
  const events = [];
  const thinking = [];
  const references = [];
  const collapsed = collapseVersions(conversation.messages || []);
  // --keep-all：不合并编辑前的旧版本，按原顺序全部保留（会看到同一处多个提问/回答）
  const active = o.keepAll ? (conversation.messages || []) : collapsed.active;
  const versions = o.keepAll ? [] : collapsed.versions;
  let seq = 0;
  // G（0.5.0）：时间语义跟官方一致——基准时间取最早的消息时间（没有时间戳就用当前时间），
  // 之后按消息自带时间向前走、单调不减；header.createdAt 用首条事件的时间（见 main）。
  const knownTimes = (conversation.messages || [])
    .map((message) => message.time)
    .filter((time) => typeof time === 'number' && Number.isFinite(time) && time >= 0);
  let clock = knownTimes.length ? Math.min(...knownTimes) : Date.now();
  const push = (type, data, extra) => events.push({ type, seq: seq++, time: clock, data, ...extra });

  // 旁挂文件的索引：写进第一条用户消息，模型按需读取时知道去哪找。
  // 0.6 起调用方可以传 noteParts（含 memory.md / manifest.json 链接）；否则退回 0.5 的旧拼法。
  let sidecarParts;
  if (Array.isArray(o.noteParts)) {
    sidecarParts = o.noteParts.filter((part) => typeof part === 'string' && part.length > 0);
  } else {
    sidecarParts = [];
    const sidecarLabel = sidecarLabelFor(workspacePath, sessionId);
    const thinkingCount = (conversation.messages || []).filter((m) => m.thinking && m.thinking.trim()).length;
    const attachmentCount = (conversation.messages || []).reduce((sum, m) => sum + (m.files || []).length, 0);
    if (thinkingCount) sidecarParts.push(`思考 ${thinkingCount} 段 → ${sidecarLabel}/thinking.md`);
    if (versions.length) sidecarParts.push(`多版本 ${versions.length} 处 → ${sidecarLabel}/revisions.md`);
    if (attachmentCount) sidecarParts.push(`附件 → ${sidecarLabel}/`);
    const referenceCount = (conversation.messages || []).reduce((sum, m) => sum + (m.references?.length || 0), 0);
    if (referenceCount) sidecarParts.push(`联网引用 ${referenceCount} 条 → ${sidecarLabel}/references.md`);
  }
  const sidecarNote =
    sidecarParts.length || o.tailNote
      ? `\n\n[导入存档（需要时可直接读取）：${sidecarParts.join('；')}]${o.tailNote}`
      : '';

  push('permission/preset', { preset: 'workspace-write' });
  push('sandbox/mode', { mode: 'workspace-write' });
  push('approval/policy', { policy: 'ask' });
  // 磁盘格式保留开头的 session/end-seed（0.5 起的位置不变）；宿主 seed 不写，由 Session 在尾部追加。
  if (!o.hostSeed) push('session/end-seed', {});

  let turn = 0;
  let step = 0;
  let open = false;
  let firstUserSeq;
  let interruptedCount = 0;

  const attachmentLinesFor = (messageIndex) => {
    if (o.attachmentLines === null || o.attachmentLines === undefined) return [];
    const key = `${conversation.id}:${messageIndex}`;
    let lines;
    if (o.attachmentLines instanceof Map) lines = o.attachmentLines.get(key);
    else if (typeof o.attachmentLines === 'object') lines = o.attachmentLines[key];
    return Array.isArray(lines) ? lines.filter((line) => typeof line === 'string' && line.length > 0) : [];
  };
  const modelSource = () => ({ kind: 'model', provider: o.provider || 'deepseek-account', model: o.model || 'deepseek-flash' });

  for (let messageIndex = 0; messageIndex < active.length; messageIndex += 1) {
    const message = active[messageIndex];
    if (typeof message.time === 'number' && Number.isFinite(message.time) && message.time >= 0) {
      clock = Math.max(clock, message.time);
    }
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    // 附件行由 Phase A/B 预先算好（--text-only 时为空）；这里不再碰磁盘。
    const attachments = attachmentLinesFor(messageIndex);
    let text = typeof message.content === 'string' ? message.content.trim() : '';

    // 「搜索到 N 个网页」是搜索状态文案；末尾那句是固定免责声明，都不属于回答
    text = text.replace(/^(?:搜索到\s*\d+\s*个网页)+/, '').trim();
    text = text
      .replace(/\s*本回答由\s*AI\s*生成[，,、\s]*内容仅供参考[，,、\s]*请仔细甄别[。.!！]?\s*$/i, '')
      .replace(/\s*本回答由\s*AI\s*生成[，,、\s]*内容仅供参考[，,、\s]*请仔细甄别[。.!！]?/gi, '')
      .trim();

    // [reference:N] → 可点击的编号链接，并把完整清单收进 references.md
    if (Array.isArray(message.references) && message.references.length) {
      text = text.replace(/\[reference:(\d+)\]/g, (whole, raw) => {
        const ref = message.references[Number(raw)];
        return ref?.url ? `[${Number(raw) + 1}](${ref.url})` : `[${raw}]`;
      });
      references.push({ messageIndex: references.length + 1, role, messageId: message.messageId ?? null, references: message.references });
    }

    if (attachments.length) text += `${text ? '\n\n' : ''}${attachments.join('\n')}`;
    if (message.thinking) {
      thinking.push({ index: thinking.length + 1, role, time: message.time, thinking: message.thinking });
    }

    // 0.6 C：官方导出的回复可能带有序步骤（文本 / 搜索 / 抓取 / 链接）。只有真正可呈现的
    // 步骤（文本、或开启 --thinking 时的 reasoning、或工具调用）才算有内容。
    const rawSteps = role === 'assistant' && Array.isArray(message.steps) && message.steps.length ? message.steps : null;
    const emitSteps = rawSteps
      ? rawSteps.filter(
          (stepData) =>
            (Array.isArray(stepData.calls) && stepData.calls.length > 0) ||
            (Array.isArray(stepData.content) &&
              stepData.content.some(
      (block) => (block?.type === 'text' && block.text) || (o.thinking && block?.type === 'reasoning' && block.text)
              ))
        )
      : [];
    const hasSteps = emitSteps.length > 0;

    // 被手动中止的输出：默认只留一个带编号的占位符，正文/思考另存；
    // 加 --keep-interrupted 才保留原始（可能不完整的）正文。
    const looksInterrupted =
      role === 'assistant' &&
      ((message.status && message.status !== 'FINISHED') || message.incomplete === true || (!text && !hasSteps));
    let useSteps = hasSteps;
    if (looksInterrupted && (!o.keepInterrupted || (!text && !hasSteps))) {
      interruptedCount += 1;
      const id = message.messageId === null || message.messageId === undefined ? '' : ` #${message.messageId}`;
      text = `[中断输出${id}：未产生完整正文${message.thinking ? '，思考过程见 thinking.md' : ''}]`;
      useSteps = false;
    }

    if (!text && !useSteps) continue;

    if (role === 'user') {
      if (!text) continue;
      if (open) {
        push('turn/end', { turn, reason: { kind: 'completed' } });
        open = false;
      }
      turn += 1;
      step = 1;
      push('turn/start', { turn });
      // 第一轮就写上路由与容量：上下文圆环靠它显示容量，
      // 用量由 token-meter 回放日志估算，不需要伪造 usage。
      if (turn === 1) {
        push('request/context', {
          provider: o.provider || 'deepseek-account',
          model: o.model || 'deepseek-flash',
          // 只在显式指定时写容量，否则交给路由自己解析，避免写死错数字
          ...(Number(o.contextWindow) ? { contextWindow: Number(o.contextWindow) } : {}),
        });
      }
      push('step/start', { turn, step });
      // v4 不变量：surface 的第 0 个节点必须是受保护的 system 头。
      // 导入的历史前面没有 system/message 时，会话能打开，但一旦继续对话、
      // 运行时追加自己的 system/message 就会被校验器判为损坏。
      if (turn === 1 && !o.noSystemHead) {
        // A（0.5.0）：空的 system 头。它只占住受保护的 surface 节点 0，恢复会话时
        // 由真实的系统提示替换，不产生可见行、也不把一句说明塞进模型上下文。
        push('system/message', {
          turn,
          step,
          message: {
            role: 'system',
            content: [],
            source: { kind: 'system-prompt' },
            id: crypto.randomUUID(),
          },
        }, { surfaceOp: 'append' });
      }
      const seqNow = seq;
      // 只在第一条用户消息尾部附上存档索引
      if (sidecarNote && firstUserSeq === undefined) text += sidecarNote;
      push(
        'user/message',
        {
          content: [{ type: 'text', text }],
          source: { kind: 'user', rpcId: crypto.randomUUID(), clientTimeZone: 'Asia/Shanghai' },
          role: 'user',
          id: crypto.randomUUID(),
        },
        { surfaceOp: 'append' }
      );
      if (firstUserSeq === undefined) firstUserSeq = seqNow;
      push('step/end', { turn, step });
      open = true;
    } else if (useSteps) {
      // C：官方回复可能拆成多个 step：assistant/message（text / reasoning / tool-call 块）
      // → 每个 web_search / web_fetch 的 tool/call → tool/result（surfaceOp=append，
      // sourceEventSeqs 指回调用），然后 step/end。
      if (!open) {
        turn += 1;
        push('turn/start', { turn });
        open = true;
      }
      for (const [position, stepData] of emitSteps.entries()) {
        step += 1;
        push('step/start', { turn, step });
        const elapsed = Math.max(0, Number(stepData.elapsedMs) || 0);
        if (elapsed) clock += elapsed;
        const blocks = [];
        for (const block of Array.isArray(stepData.content) ? stepData.content : []) {
          if (block?.type === 'reasoning') {
            if (o.thinking && block.text) blocks.push({ type: 'reasoning', text: String(block.text) });
          } else if (block?.type === 'text') {
            if (block.text) blocks.push({ type: 'text', text: String(block.text) });
          }
        }
        // 兼容旧行为：--thinking 且 steps 里没有 reasoning 块（或来自不提供 steps 的来源）时，
        // 把思考以引用块放进首步。
        if (o.thinking && message.thinking && position === 0 && !blocks.some((b) => b.type === 'reasoning')) {
          const quoted = String(message.thinking)
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n');
          blocks.unshift({ type: 'text', text: `> 思考过程\n${quoted}\n` });
        }
        const calls = Array.isArray(stepData.calls) ? stepData.calls : [];
        for (const call of calls) {
          if (call?.block) {
            blocks.push({
              type: 'tool-call',
              id: call.block.id,
              name: call.block.name,
              arguments: call.block.arguments,
            });
          }
        }
        push(
          'assistant/message',
          {
            turn,
            step,
            message: {
              role: 'assistant',
              content: blocks,
              source: modelSource(),
              id: crypto.randomUUID(),
            },
            stream: [],
          },
          { surfaceOp: 'append' }
        );
        for (const call of calls) {
          if (!call?.block) continue;
          push('tool/call', {
            turn,
            step,
            callId: call.block.id,
            name: call.block.name,
            arguments: call.block.arguments,
          });
          const callSeq = events[events.length - 1].seq;
          const result = call.result || { content: [], isError: false };
          push(
            'tool/result',
            {
              turn,
              step,
              message: {
                id: crypto.randomUUID(),
                role: 'tool',
                content: Array.isArray(result.content) ? result.content : [],
                isError: result.isError === true,
                source: { kind: 'tool', callId: call.block.id },
                toolCallId: call.block.id,
              },
              ...(call.meta !== undefined ? { meta: call.meta } : {}),
            },
            { surfaceOp: 'append', sourceEventSeqs: [callSeq] }
          );
        }
        push('step/end', { turn, step });
      }
    } else {
      if (!open) {
        turn += 1;
        push('turn/start', { turn });
        open = true;
      }
      step += 1;
      push('step/start', { turn, step });
      const blocks = [{ type: 'text', text }];
      // 思考过程不进上下文，统一写到 thinking.md 旁挂文件
      if (o.thinking && message.thinking) {
        const quoted = String(message.thinking)
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n');
        blocks.unshift({ type: 'text', text: `> 思考过程\n${quoted}\n` });
      }
      push(
        'assistant/message',
        {
          turn,
          step,
          message: {
            role: 'assistant',
            content: blocks,
            source: modelSource(),
            id: crypto.randomUUID(),
          },
          stream: [],
        },
        { surfaceOp: 'append' }
      );
      push('step/end', { turn, step });
    }
  }
  if (open) push('turn/end', { turn, reason: { kind: 'completed' } });

  if (firstUserSeq !== undefined) {
    const titleText = String(conversation.title || '导入的对话');
    events.push({
      type: 'session/title',
      seq: seq++,
      time: clock++,
      data: {
        // 磁盘格式保持 0.5 的 60 字符；宿主 seed 按 profile 的 80 字节上限截断（中文不能超 UTF-8 字节）。
        title: o.hostSeed ? truncateUtf8(titleText, 80) : titleText.slice(0, 60),
        messageSeqs: [firstUserSeq],
        source: { kind: 'fallback' },
      },
    });
  }
  if (o.hostSeed) {
    // 宿主校验要求 time 是非负安全整数且单调不减（磁盘格式不动，保持 0.5 原样）。
    let previous = 0;
    for (const event of events) {
      const raw = Number(event.time);
      let value = Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 0;
      if (value < previous) value = previous;
      event.time = value;
      previous = value;
    }
  }
  return { events, thinking, versions, interruptedCount, references };
}

/** 按 UTF-8 字节数截断（不切坏多字节字符）。宿主 session/title 上限 80 字节。 */
function truncateUtf8(text, maxBytes) {
  const value = String(text ?? '');
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let out = '';
  for (const ch of value) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break;
    out += ch;
  }
  return out || value.slice(0, 1);
}

function encodeSession(events, header) {
  const frames = [zlib.zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n', 'utf8'))];
  for (const event of events) {
    frames.push(zlib.zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n', 'utf8')));
  }
  return Buffer.concat(frames);
}

function verifyFile(file) {
  const buf = fs.readFileSync(file);
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const offsets = [];
  for (let i = -1; (i = buf.indexOf(magic, i + 1)) !== -1;) offsets.push(i);
  let text = '';
  for (let k = 0; k < offsets.length; k++) {
    text += zlib.zstdDecompressSync(buf.slice(offsets[k], offsets[k + 1] ?? buf.length)).toString('utf8');
  }
  const rows = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const header = rows[0];
  const events = rows.slice(1);
  const dense = events.every((event, index) => event.seq === index);
  return { header, events, dense };
}

/**
 * 会话目录名必须和 DSH 的 projectKey 完全一致：它不只把分隔符换成 `-`，
 * 还会把空格、中文等非 [A-Za-z0-9._-] 字符转义成 `~XXXX`。
 * 算错了 DSH 打开时会报 `corrupt session log: header id and cwd identify ...`，
 * 所以统一走 session-core.mjs 里那份照抄自 DSH 的实现，不在这里另写一遍。
 */
function projectDir(workspacePath) {
  return projectKey(workspacePath);
}

/** 只保留最后 N 轮；还可以给一个字符预算，从最后一条往前累加到超预算为止 */
function trimToTail(messages, turns, maxChars = 0) {
  const userIndexes = messages.map((message, index) => (message.role === 'user' ? index : -1)).filter((i) => i >= 0);
  if (userIndexes.length <= 1 && !maxChars) return { messages, trimmed: 0 };

  const turnStarts = userIndexes.slice(-turns);
  let start = turnStarts[0] ?? 0;

  if (maxChars > 0) {
    let used = 0;
    let budgetStart = messages.length;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      used += (message.content || '').length + (message.thinking || '').length;
      budgetStart = i;
      // 至少保留最后一轮，避免预算太小把整段裁空
      if (used >= maxChars && message.role === 'user') break;
    }
    start = Math.max(start, budgetStart);
  }

  if (start === 0) return { messages, trimmed: 0 };
  return { messages: messages.slice(start), trimmed: start };
}

/** 完整对话记录（旁挂），截断导入时用来兜底查阅；文首带索引便于 grep */
function writeTranscript(conversation, workspacePath, sessionId) {
  if (opts.dryRun) return null;
  const dir = sidecarDir(workspacePath, sessionId);
  const file = path.join(dir, 'transcript.md');
  const messages = conversation.messages || [];

  const firstLineOf = (text) => {
    const line = String(text || '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !/^#{1,6}\s/.test(l));
    return (line || '（空）').slice(0, 40);
  };

  const index = messages.map((message, i) => {
    const role = message.role === 'assistant' ? '助手' : '用户';
    const chars = (message.content || '').length;
    return `- #${i + 1} ${role} ${chars} 字 — ${firstLineOf(message.content)}`;
  });

  const head = [
    '# 完整对话记录',
    '',
    `- 会话：${conversation.title || '未命名对话'}`,
    `- 消息数：${messages.length}`,
    `- 导出时间：${new Date().toISOString()}`,
    '',
    '> 这是未截断的原文，供检索用；会话正文可能只包含最后若干轮。',
    '> 用法：用 `## #N` 定位单条（例如 grep "## #123"），索引里的编号与之对应。',
    '',
    '## 索引',
    '',
    ...index,
    '',
  ].join('\n');

  const body = messages
    .map((message, index2) => {
      const role = message.role === 'assistant' ? '助手' : '用户';
      const time = message.time ? new Date(message.time).toLocaleString('zh-CN') : '';
      const parts = [`## #${index2 + 1} ${role}${time ? ` · ${time}` : ''}`, ''];
      if (message.thinking) {
        parts.push('> 思考：', ...String(message.thinking).split('\n').map((line) => `> ${line}`), '');
      }
      parts.push(String(message.content || '').trim() || '（空）', '');
      return parts.join('\n');
    })
    .join('\n');

  fs.writeFileSync(file, `${head}${body}`);
  return file;
}

// ---------------------------------------------------------------- 主流程

/**
 * 确保当前用户在目标工作区上拥有「完全控制」。
 *
 * 为什么需要：DSH 沙箱每次运行都要往工作区写一条针对本次受限 SID 的授权，
 * 这要求目录本身带 WRITE_DAC / WRITE_OWNER。而新建的目录通常只从父目录继承
 * 「Authenticated Users: 修改」——不含这两项——于是授权写入直接失败
 * （SetNamedSecurityInfoW Win32 5），表现为打开会话后所有命令都报 grantWrite。
 *
 * 导入时顺手补一条可继承的完全控制，用户就不必先撞一次错误再回来修。
 * 这是用户自己的进程在跑，不是受限令牌，所以能改（目录 owner 有隐式 WRITE_DAC）。
 */
function ensureWorkspaceAcl(dir) {
  if (process.platform !== 'win32' || opts.noAclFix) return;
  try {
    const user = runCapture('whoami', []).trim();
    if (!user) return;
    const listing = runCapture('icacls', [dir]);
    const already = listing
      .split('\n')
      .some((line) => line.toUpperCase().includes(user.toUpperCase()) && /\(F\)/.test(line));
    if (already) return;
    runCapture('icacls', [dir, '/grant', `${user}:(OI)(CI)F`]);
    console.log(`  已为工作区补写完全控制权限（DSH 沙箱需要）：${dir}`);
  } catch (error) {
    console.warn(`  无法自动补写工作区权限：${error.message}`);
    console.warn(`  若打开会话时报 grantWrite，请手动执行：`);
    console.warn(`    icacls "${dir}" /grant "${process.env.USERNAME}:(OI)(CI)F"`);
  }
}

// ---------------------------------------------------------------- 0.6 导入辅助

/** 从 import.config.json 取归档上限覆盖（未配置就交给模块默认值 5 GiB / 256 MiB）。 */
function archiveLimits() {
  const cfg = getConfig();
  const limits = {};
  const archiveBytes = Number(cfg.maxArchiveBytes);
  const entryBytes = Number(cfg.maxEntryBytes);
  if (Number.isFinite(archiveBytes) && archiveBytes > 0) limits.maxArchiveBytes = archiveBytes;
  if (Number.isFinite(entryBytes) && entryBytes > 0) limits.maxEntryBytes = entryBytes;
  return limits;
}

/** 解析重复导入策略：--allow-duplicate 等价于 --dedupe=all；其余值一律 invalid-argument。 */
function resolveDedupeMode() {
  const raw = opts.dedupe === undefined || opts.dedupe === null ? 'skip' : String(opts.dedupe).trim().toLowerCase();
  if (opts.allowDuplicate === true || raw === 'all') return 'all';
  if (raw === 'skip') return 'skip';
  throw new ImportError(EC.INVALID_ARGUMENT, `--dedupe 只接受 skip 或 all，收到：${opts.dedupe === '' ? '(空)' : opts.dedupe}`);
}

function validateImportOptions() {
  if (opts.tail !== undefined && opts.tail !== null) {
    if (!Number.isInteger(opts.tail) || opts.tail < 1) {
      throw new ImportError(EC.INVALID_ARGUMENT, `--tail 需要正整数，收到：${opts.tail}`);
    }
    if (opts.fromIndex != null || opts.fromMatch) {
      throw new ImportError(EC.INVALID_ARGUMENT, '--tail 和 --from-index/--from-match 不能同时用：前者取最后 N 轮，后者从指定消息开始。');
    }
  }
  if (opts.fromIndex != null && (!Number.isInteger(opts.fromIndex) || opts.fromIndex < 0)) {
    throw new ImportError(EC.INVALID_ARGUMENT, `--from-index 需要非负整数，收到：${opts.fromIndex}`);
  }
  if (opts.fromMatch !== undefined && opts.fromMatch !== null && !String(opts.fromMatch).trim()) {
    throw new ImportError(EC.INVALID_ARGUMENT, '--from-match 需要一个非空关键词。');
  }
  if (opts.branch !== null && opts.branch !== undefined) {
    if (!String(opts.branch).trim()) {
      throw new ImportError(EC.INVALID_ARGUMENT, '--branch 需要一个值：current / latest / longest / <分支序号> / <叶子消息 id>');
    }
    if (opts.fromIndex != null || opts.fromMatch) {
      throw new ImportError(EC.INVALID_ARGUMENT, '--branch 和 --from-index/--from-match 不能同时用：前者选官方导出的分支叶子，后者从某条消息开始。');
    }
  }
  if (opts.branchLeafId !== null && opts.branchLeafId !== undefined) {
    if (!String(opts.branchLeafId).trim()) {
      throw new ImportError(EC.INVALID_ARGUMENT, 'branchLeafId 需要一个叶子消息 id');
    }
    if (opts.fromIndex != null || opts.fromMatch) {
      throw new ImportError(EC.INVALID_ARGUMENT, '--branch 和 --from-index/--from-match 不能同时用：前者选官方导出的分支叶子，后者从某条消息开始。');
    }
  }
  resolveDedupeMode();
  if (opts.stopMode !== undefined && typeof opts.stopMode !== 'function' && !['keep', 'discard'].includes(opts.stopMode)) {
    throw new ImportError(EC.INVALID_ARGUMENT, `stopMode 只接受 keep 或 discard，收到：${opts.stopMode}`);
  }
  if (opts.hostWriter !== null && opts.hostWriter !== undefined && typeof opts.hostWriter.createSession !== 'function') {
    throw new ImportError(EC.INVALID_ARGUMENT, 'hostWriter.createSession 必须是函数');
  }
}

/** 精确按叶子消息 id 选分支（branchLeafId 别名；不受「数字优先当序号」影响）。 */
function resolveLeafBranch(file, leafId) {
  const branches = listOfficialBranches(file);
  const row = branches.find((b) => String(b.leafId) === String(leafId));
  if (!row) {
    throw new ImportError(
      EC.INVALID_ARGUMENT,
      `找不到分支叶子 ${leafId}（可用：${branches.map((b) => `${b.index}=#${b.leafId}`).join(' / ') || '无'}）`
    );
  }
  return { leafId: row.leafId, rule: 'leaf-id', chain: selectChainForLeaf(file, row.leafId), branches };
}

/** 从 raw 会话文件按叶子取出消息链（与 official-export.selectOfficialBranch 等价，走 resolveOfficialBranch）。 */
function selectChainForLeaf(file, leafId) {
  // resolveOfficialBranch 的 '1' 可能被当成序号；这里直接复用其分支结果：叶子 id 已确认属于列表，
  // 用序号定位可避免「叶子 id 恰好等于另一个序号」的歧义。
  const branches = listOfficialBranches(file);
  const index = branches.findIndex((b) => b.leafId === leafId);
  const resolved = resolveOfficialBranch(file, String(index + 1));
  return resolved.chain;
}

/**
 * 把已解析出的叶子转成「1 基分支序号」再交给 convertOfficialSession。
 *
 * official-export 的 resolveOfficialBranch 对纯数字 token 优先当序号（1 基），
 * 直接传叶子 id（如 2）在存在多个分支时可能被误读成第 2 个分支。这里先算出叶子在
 * listOfficialBranches 里的序号，保证选中的一定是想要的那条链。
 */
function branchOrdinalFor(resolved) {
  const branches = Array.isArray(resolved?.branches) ? resolved.branches : [];
  const index = branches.findIndex((b) => String(b.leafId) === String(resolved.leafId));
  return index >= 0 ? index + 1 : resolved.leafId;
}

/** 读取已导入标记（只读；损坏账本等只警告不失败）。 */
function readMarksSafe(workspacePaths) {
  try {
    return readImportedMarks({
      dshHome: DSH_HOME,
      workspacePaths,
      onWarning: (message) => console.warn(`  [导入记录] ${message}`),
    });
  } catch (error) {
    console.warn(`  [导入记录] 读取已导入标记失败：${error?.message ?? error}`);
    return { byConversation: {}, bySession: {}, warnings: [], stale: [], ledgerPath: ledgerPath(DSH_HOME) };
  }
}

/** 官方 ZIP 附件条目读取：在本次打开的所有归档里找第一个有该条目的读出来。 */
function makeReadEntry(archives) {
  return async (exportPath) => {
    for (const { archive } of archives) {
      let has = true;
      if (typeof archive.has === 'function') {
        try {
          has = archive.has(exportPath);
        } catch {
          has = true;
        }
      }
      if (!has) continue;
      try {
        const bytes = await archive.read(exportPath);
        if (bytes !== null && bytes !== undefined) return bytes;
      } catch (error) {
        // 条目级错误（过大/损坏/加密）交给 saveAttachments 记成该附件的失败；没有别的归档再试时才确定失败。
        let fallback = null;
        for (const other of archives) {
          if (other.archive === archive) continue;
          if (typeof other.archive.has === 'function' && !other.archive.has(exportPath)) continue;
          try {
            fallback = await other.archive.read(exportPath);
            if (fallback !== null && fallback !== undefined) break;
          } catch {
            /* 继续找 */
          }
        }
        if (fallback !== null && fallback !== undefined) return fallback;
        throw error;
      }
    }
    return null;
  };
}

function emptyAttachmentSummary(textOnly) {
  return { mode: textOnly ? 'text-only' : 'metadata', saved: 0, omitted: 0, failed: [], items: [] };
}

// ---------------------------------------------------------------- 列表 / 会话清单

function printOfficialSessions(report, zipFile) {
  console.log(`\n官方导出：${zipFile}`);
  console.log(`共 ${report.sessions.length} 个会话：`);
  for (const session of report.sessions) {
    const flag = session.readable ? '' : `  [读取失败：${session.error}]`;
    const branches =
      typeof session.branches === 'number' && session.branches > 1 ? `  ·  ${session.branches} 个分支` : '';
    const imported = session.imported
      ? `  [已导入 → ${session.imported.sessionId}${session.imported.workspacePath ? ` @ ${session.imported.workspacePath}` : ''}]`
      : '';
    console.log(
      `  [${String(session.number).padStart(2, ' ')}] ${session.title || '(无标题)'}  ·  更新 ${officialWhen(session.updatedAt)}  ·  ${session.messageCount} 条消息${branches}${flag}${imported}`
    );
  }
}

/** `--list-sessions`：列出官方 ZIP 会话 + 分支数 + 已导入标记（只读；不写任何东西）。 */
async function listSessionsCommand(workspaces) {
  const zips = expandFiles(opts.files).filter((file) => /\.zip$/i.test(file));
  if (!zips.length) {
    throw new ImportError(EC.INVALID_ARGUMENT, '--list-sessions 需要指定官方导出的 deepseek_data-*.zip 文件');
  }
  const workspacePaths = workspaces.map((ws) => ws.path).filter(Boolean);
  const marks = readMarksSafe(workspacePaths);
  const reports = [];
  for (const zipFile of zips) {
    const limits = archiveLimits();
    const report = inspectOfficialExport(zipFile, limits);
    const archive = openExportArchive(zipFile, limits);
    try {
      const sessions = report.sessions.map((session) => {
        let branchCount = null;
        if (session.readable) {
          try {
            branchCount = listOfficialBranches(readOfficialSessionFile(archive, session.id)).length;
          } catch {
            branchCount = null;
          }
        }
        const mark = marks.byConversation?.[session.id] ?? null;
        const imported = mark
          ? { sessionId: mark.sessionId, workspacePath: mark.workspacePath || null, importedAt: mark.importedAt || null }
          : null;
        return { ...session, ...(branchCount !== null ? { branches: branchCount } : {}), imported };
      });
      const enriched = { ...report, sessions };
      printOfficialSessions(enriched, zipFile);
      reports.push({ file: zipFile, sessions });
    } finally {
      try {
        archive.close?.();
      } catch {
        /* 忽略关闭失败 */
      }
    }
  }
  return { officialSessions: reports };
}

/**
 * 决定导入哪些官方会话：--pick <编号或 id,...>（或 all）；没给就列出来让用户挑。
 * 宿主 / --json / 非 TTY 一律不提示（需要显式 --pick）。
 * @returns {Promise<Array>} 选中的报告行
 */
async function chooseOfficialRows(report, zipFile) {
  const all = report.sessions;
  if (opts.pick?.length) {
    if (opts.pick.length === 1 && opts.pick[0].toLowerCase() === 'all') {
      return all.filter((session) => session.readable);
    }
    const resolved = resolveOfficialPicks(all, opts.pick);
    if (resolved.error) {
      printOfficialSessions(report, zipFile);
      throw new ImportError(EC.NO_MATCH, resolved.error);
    }
    return resolved.rows;
  }

  printOfficialSessions(report, zipFile);
  if (opts.json || opts.hostWriter || !process.stdin.isTTY) {
    throw new ImportError(
      EC.INVALID_ARGUMENT,
      '官方导出 ZIP 需要 --pick <编号或 id,...> 指定要导入的会话（用 --list-sessions 可以先看列表）'
    );
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('输入要导入的编号（如 1,3,5；all 全部；直接回车取消）：');
  rl.close();
  const tokens = answer.split(',').map((s) => s.trim()).filter(Boolean);
  if (!tokens.length) throw new ImportError(EC.NO_CONVERSATIONS, '没有选择任何会话');
  if (tokens.length === 1 && tokens[0].toLowerCase() === 'all') return all.filter((session) => session.readable);
  const resolved = resolveOfficialPicks(all, tokens);
  if (resolved.error) throw new ImportError(EC.NO_MATCH, resolved.error);
  return resolved.rows;
}

/**
 * 载入本次选中的对话：官方 ZIP（按分支选择转换，记录 source/branch）与 JSON（扩展 / 原始响应）。
 * 打开过的归档留在 `archives` 里供 Phase B 读取附件字节，调用方负责 close。
 */
async function loadSources(files, archives) {
  const limits = archiveLimits();
  const items = [];
  let exportOptions = null;

  const zipFiles = files.filter((f) => isZipFile(f));
  const jsonFiles = files.filter((f) => !isZipFile(f));
  for (const file of zipFiles) {
    const report = inspectOfficialExport(file, limits);
    const rows = await chooseOfficialRows(report, file);
    const archive = openExportArchive(file, limits);
    archives.push({ file, archive });
    let loaded = 0;
    for (const row of rows) {
      try {
        const raw = readOfficialSessionFile(archive, row.id);
        if (!raw || !Array.isArray(raw.messages)) {
          throw new ImportError(EC.NO_CONVERSATIONS, `chat_sessions/${row.id}.json 结构不对（缺 messages）`);
        }
        const resolved =
          opts.branchLeafId !== null && opts.branchLeafId !== undefined
            ? resolveLeafBranch(raw, opts.branchLeafId)
            : resolveOfficialBranch(raw, opts.branch ?? 'current');
        const entry = `chat_sessions/${row.id}.json`;
        const exportedAt = report.manifest?.exported_at ?? report.manifest?.exportedAt ?? null;
        const conversation = convertOfficialSession(raw, {
          // branchId 是已解析好的叶子消息 id；不能传「分支序号」——序号 1 会被当成消息 id 1。
          branchId: resolved.leafId,
          sourcePath: file,
          entry,
          exportedAt,
          updatedAt: row.updatedAt,
        });
        if (!conversation.messages?.length) {
          console.warn(`跳过空对话：${conversation.title || row.title || row.id}（${file}）`);
          continue;
        }
        conversation.id = row.id;
        conversation.source = {
          type: 'official-zip',
          path: file,
          entry,
          ...(exportedAt ? { exportedAt } : {}),
          ...(row.insertedAt !== undefined ? { createdAt: row.insertedAt } : {}),
          ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}),
        };
        const otherBranches = Array.isArray(conversation.otherBranches) ? conversation.otherBranches : [];
        conversation.otherBranches = otherBranches;
        conversation.branch = {
          rule: resolved.rule,
          leafId: resolved.leafId ?? resolved.chain[resolved.chain.length - 1]?.id ?? null,
          currentMessageId: raw.current_message_id ?? null,
          selectedMessages: resolved.chain.length,
          totalMessages: Array.isArray(raw.messages) ? raw.messages.length : conversation.messages.length,
          versions: otherBranches.length,
          branches: resolved.branches ?? listOfficialBranches(raw),
        };
        items.push(conversation);
        loaded += 1;
      } catch (error) {
        // 分支参数错误（--branch / branchLeafId 非法）是调用方错误，不能吞成「没有可导入的对话」。
        if (error instanceof ImportError && error.code === EC.INVALID_ARGUMENT) throw error;
        console.error(`读取失败 ${file}#${row.id}：${error.message}`);
      }
    }
    console.log(`  官方导出选中 ${rows.length} 条，成功读出 ${loaded} 条`);
  }

  for (const file of jsonFiles) {
    try {
      const parsed = conversationsOf(file);
      if (!exportOptions && parsed.options) exportOptions = parsed.options;
      for (const conversation of parsed.list) {
        if (!conversation.messages?.length) {
          console.warn(`跳过空对话：${conversation.title || conversation.id}（${file}）`);
          continue;
        }
        items.push(conversation);
      }
    } catch (error) {
      console.error(`读取失败 ${file}：${error.message}`);
    }
  }
  return { items, exportOptions };
}

// ---------------------------------------------------------------- 导入主流程

async function runImportFlow({ target, hostMode, workspaces }) {
  const ledgerFile = ledgerPath(DSH_HOME);
  const dedupeMode = resolveDedupeMode();
  const cfg = getConfig();
  const pricing = cfg.pricing;
  const model = opts.model || cfg.model || 'deepseek-flash';
  const archiveOptions = {
    thinking: opts.thinking === true,
    keepAll: opts.keepAll === true,
    keepInterrupted: opts.keepInterrupted === true,
    textOnly: opts.textOnly === true,
  };

  const archives = [];
  const skipped = [];
  let created = [];
  let importCandidates = [];
  let plan = null;
  let outcomes = null;
  let estimate = null;
  let stopped = false;
  let stopResolved = null;
  let ignoreSignal = false;
  let stopPrompted = false;
  const written = [];
  const attemptedHostIds = new Set();
  const sidecarDirs = new Map();
  const sidecarPreExisting = new Set();

  // ---- 进度 / 停止 ----

  const emitProgress = async (event) => {
    if (typeof opts.onProgress !== 'function') return;
    try {
      await opts.onProgress(event);
    } catch {
      /* 进度回调出错不影响导入 */
    }
  };

  /**
   * 停止检测（检查点与 signal 共用）：
   * - 有 onStopRequest 时调用一次；返回 'continue' 则重置并继续（signal 的那次 abort 被忽略）；
   * - 返回 'keep'/'discard' 则采用；否则按 stopMode（函数或字符串，默认 keep）。
   * 已决定的停止会一直保持（之后不再询问）。
   */
  const detectStopDecision = async () => {
    if (stopResolved) return stopResolved;
    const signalStop = Boolean(opts.signal && opts.signal.aborted && !ignoreSignal);
    let flagStop = false;
    if (typeof opts.shouldStop === 'function') {
      try {
        flagStop = opts.shouldStop() === true;
      } catch {
        flagStop = false;
      }
    }
    if (!signalStop && !flagStop) return null;
    if (typeof opts.onStopRequest === 'function' && !stopPrompted) {
      stopPrompted = true;
      let answer = null;
      try {
        answer = await opts.onStopRequest();
      } catch {
        answer = null;
      }
      if (answer === 'continue') {
        if (signalStop) ignoreSignal = true;
        stopPrompted = false;
        return null;
      }
      if (answer === 'keep' || answer === 'discard') {
        stopResolved = answer;
        return stopResolved;
      }
    }
    let mode = 'keep';
    if (typeof opts.stopMode === 'function') {
      try {
        mode = opts.stopMode();
      } catch {
        mode = 'keep';
      }
    } else if (opts.stopMode === 'discard') {
      mode = 'discard';
    }
    stopResolved = mode === 'discard' ? 'discard' : 'keep';
    return stopResolved;
  };
  const checkpoint = () => detectStopDecision();

  const emptyEstimate = () => estimateImport([], { thinking: opts.thinking, textOnly: opts.textOnly, model, pricing });
  const currentAttachments = () => {
    if (!plan) return emptyAttachmentSummary(opts.textOnly);
    try {
      return attachmentSummary(plan, outcomes, { textOnly: opts.textOnly });
    } catch {
      return emptyAttachmentSummary(opts.textOnly);
    }
  };
  const currentEstimate = () => estimate || emptyEstimate();
  const baseResult = (extra = {}) => ({
    workspace: target,
    created,
    skipped,
    alreadyImported: skipped.filter((item) => item.reason === 'already-imported'),
    stopped,
    discarded: false,
    dryRun: opts.dryRun === true,
    attachments: currentAttachments(),
    estimate: currentEstimate(),
    ledger: { updated: false, path: ledgerFile },
    ...extra,
  });

  const cleanSidecarFor = (candidate) => {
    const dir = sidecarDirs.get(candidate) || candidate.sidecarDir;
    if (!dir) return false;
    if (sidecarPreExisting.has(candidate)) return false;
    if (!fs.existsSync(dir)) return false;
    try {
      removeTree(dir);
      return true;
    } catch (error) {
      console.warn(`  清理旁挂目录失败：${dir}（${error?.message ?? error}）`);
      return false;
    }
  };

  const cleanupUnwrittenSidecars = (keptCandidates) => {
    const kept = keptCandidates instanceof Set ? keptCandidates : new Set(keptCandidates || []);
    for (const candidate of importCandidates) {
      if (kept.has(candidate)) continue;
      cleanSidecarFor(candidate);
    }
  };

  /** 丢弃回滚：只删本次运行创建的会话与旁挂目录；不动 workspace.json、账本、预先存在的会话。 */
  const rollbackThisRun = async () => {
    const rolledBack = [];
    try {
      if (!hostMode) {
        for (const entry of written) {
          const item = { sessionId: entry.sessionId, removed: [] };
          const errors = [];
          try {
            if (entry.sessionDir && fs.existsSync(entry.sessionDir)) {
              removeTree(entry.sessionDir);
              item.removed.push('session');
            }
          } catch (error) {
            errors.push(`删除会话失败：${error?.message ?? error}`);
          }
          if (cleanSidecarFor(entry.candidate)) item.removed.push('sidecar');
          if (errors.length) {
            item.errors = errors;
            console.warn(`  回滚 ${entry.sessionId} 时出错：${errors.join('；')}`);
          }
          rolledBack.push(item);
        }
        for (const candidate of importCandidates) {
          if (written.some((entry) => entry.candidate === candidate)) continue;
          cleanSidecarFor(candidate);
        }
      } else {
        const discard = opts.hostWriter?.discardSession;
        for (const sessionId of attemptedHostIds) {
          const item = { sessionId, removed: [] };
          const errors = [];
          if (typeof discard === 'function') {
            try {
              await discard(sessionId);
              item.removed.push('session');
            } catch (error) {
              errors.push(`discardSession 失败：${error?.message ?? error}`);
            }
          } else {
            errors.push('hostWriter.discardSession 不可用');
          }
          const candidate = importCandidates.find((c) => c.sessionId === sessionId);
          if (candidate && cleanSidecarFor(candidate)) item.removed.push('sidecar');
          if (errors.length) {
            item.errors = errors;
            console.warn(`  回滚 ${sessionId} 时出错：${errors.join('；')}`);
          }
          rolledBack.push(item);
        }
        for (const candidate of importCandidates) {
          if (attemptedHostIds.has(candidate.sessionId)) continue;
          cleanSidecarFor(candidate);
        }
      }
    } catch (error) {
      console.warn(`  回滚过程出错：${error?.message ?? error}`);
    }
    return rolledBack;
  };

  const discardAndReturn = async () => {
    const rolledBack = await rollbackThisRun();
    stopped = true;
    created = [];
    console.log(`\n已停止并丢弃：本次创建的会话 / 旁挂已回滚（${rolledBack.length} 项；预先存在的会话、workspace.json 与账本未动）。`);
    return baseResult({ stopped: true, discarded: true, created: [], rolledBack, ledger: { updated: false, path: ledgerFile } });
  };

  try {
    // ---- 提前检查停止：还没开始就停就不读不写 ----
    const earlyStop = await checkpoint();
    if (earlyStop) {
      if (earlyStop === 'discard') return await discardAndReturn();
      stopped = true;
      console.log('\n已停止：保留已完成部分（尚未开始导入）。');
      return baseResult({ stopped: true });
    }

    const files = expandFiles(opts.files);
    if (!files.length) throw new ImportError(EC.NO_INPUT, '没有找到可导入的 .json/.zip 文件');

    const loaded = await loadSources(files, archives);
    let candidates = loaded.items;
    const exportOptions = loaded.exportOptions;

    if (opts.only?.length) {
      const wanted = new Set(opts.only.map(String));
      const before = candidates;
      candidates = candidates.filter((conversation) => wanted.has(String(conversation.id)));
      if (!candidates.length) {
        for (const conversation of before) {
          if (!wanted.has(String(conversation.id))) console.error(`  ${conversation.id}  ${conversation.title || ''}`);
        }
        throw new ImportError(EC.NO_MATCH, `--only 指定的对话一个都没匹配到：${opts.only.join(', ')}（可用 id 见上）`);
      }
    }

    candidates = candidates.map((conversation, index) => {
      const id = String(conversation.id ?? `anon-${index}`);
      conversation.id = id;
      if (!conversation.title) conversation.title = '未命名对话';
      if (!conversation.source || typeof conversation.source !== 'object') {
        conversation.source = { type: 'raw', path: opts.files?.[0] || '' };
      }
      return { index, id, conversation };
    });

    if (!candidates.length) {
      throw new ImportError(EC.NO_CONVERSATIONS, '没有可导入的对话（注意：DeepSeek 的 chat_messages 为空时无法重建）');
    }
    // 扩展里的「旁挂文件写到 DSH 目录」也随导出文件过来；命令行 --sidecar-dir 优先级更高
    if (!opts.noSidecar && !opts.sidecarDir && exportOptions?.sidecarExternal) opts.noSidecar = true;

    const uniqueIds = [...new Set(candidates.map((c) => c.id))];
    const branchRequested = opts.branch !== null && opts.branch !== undefined
      ? true
      : opts.branchLeafId !== null && opts.branchLeafId !== undefined;
    if (branchRequested && uniqueIds.length !== 1) {
      throw new ImportError(
        EC.INVALID_ARGUMENT,
        `--branch 只适用于单个官方 ZIP 对话，当前选中 ${uniqueIds.length} 个。先用 --pick / --only 指定一个，或分开导入。`
      );
    }
    if (branchRequested && !candidates.some((c) => c.id === uniqueIds[0] && c.conversation.source?.type === 'official-zip')) {
      throw new ImportError(EC.INVALID_ARGUMENT, '--branch 只适用于官方导出 ZIP；扩展 JSON 请用 --from-index / --from-match / --keep-all。');
    }
    if ((opts.fromIndex != null || opts.fromMatch) && uniqueIds.length > 1) {
      throw new ImportError(
        EC.INVALID_ARGUMENT,
        `--from-index / --from-match 只适用于单个对话，当前有 ${uniqueIds.length} 个。先用 --only <id> 指定其中一个，或分开导入。`
      );
    }

    console.log(`\n目标工作区：${target.title}  ${target.path}`);
    console.log(`待导入对话：${uniqueIds.length} 个\n`);

    // ---- 规划：分支起点 / 截断 / 指纹定义（在对数去重之前，只读） ----
    const totalToScan = candidates.length;
    const prepareCandidate = (candidate) => {
      const conversation = candidate.conversation;
      const fullMessages = conversation.messages || [];
      const sessionId = `session-${crypto.randomUUID()}`;
      candidate.sessionId = sessionId;

      // 分支点：从某条消息开始导入（只对选中分支的消息；--branch 选叶子已在载入时完成）
      let branchIndex = Number.isInteger(opts.fromIndex) ? opts.fromIndex : null;
      if (branchIndex === null && opts.fromMatch) {
        const needle = String(opts.fromMatch).toLowerCase();
        const found = fullMessages.findIndex(
          (m) => m.role === 'user' && String(m.content || '').toLowerCase().includes(needle)
        );
        if (found >= 0) branchIndex = found;
        else console.warn(`  没找到包含「${opts.fromMatch}」的用户消息，改为从头导入`);
      }
      let originalMessages = fullMessages;
      let branchNote = '';
      let branchStart = 0;
      const archiveLabel = sidecarLabelFor(target.path, sessionId);
      candidate.archiveLabel = archiveLabel;
      if (branchIndex !== null && branchIndex > 0 && branchIndex < fullMessages.length) {
        originalMessages = fullMessages.slice(branchIndex);
        const firstUser = originalMessages.findIndex((m) => m.role === 'user');
        if (firstUser > 0) originalMessages = originalMessages.slice(firstUser);
        branchStart = fullMessages.length - originalMessages.length;
        branchNote = `\n\n[导入说明：这是原对话的第 ${branchIndex + 1} 条之后的分支；完整原文见 ${archiveLabel}/transcript.md]`;
        console.log(`  从第 ${branchIndex + 1} 条开始分支（${originalMessages.length} 条）`);
      }

      // 优先级：命令行 > 导出时带的 options（扩展设置） > import.config.json
      const effective = {
        autoTrim: opts.autoTrim === false ? false : exportOptions?.autoTrim ?? cfg.autoTrim,
        chars: Number(exportOptions?.autoTrimChars) || cfg.autoTrimChars,
        turns: Number(exportOptions?.autoTrimTurns) || cfg.autoTrimTurns,
        budget: Number(exportOptions?.autoTrimBudget) || cfg.autoTrimBudget,
      };
      const totalChars = fullMessages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0);
      // 显式选了分支点就不再自动截断，尊重用户的选择
      const autoTrim = branchNote === '' && effective.autoTrim && !opts.tail && totalChars > effective.chars;
      const tailTurns = opts.tail || (autoTrim ? effective.turns : 0);
      const trimmed = tailTurns
        ? trimToTail(originalMessages, tailTurns, autoTrim ? effective.budget : 0)
        : { messages: originalMessages, trimmed: 0 };
      const branchConversation = { ...conversation, messages: originalMessages };
      const working = trimmed.trimmed ? { ...conversation, messages: trimmed.messages } : branchConversation;
      const tailNote = trimmed.trimmed
        ? `\n\n[导入说明：原对话共 ${fullMessages.length} 条，这里只导入了最后 ${tailTurns} 轮${
            autoTrim ? `（超过 ${effective.chars} 字的自动截断）` : ''
          }；完整原文见 ${archiveLabel}/transcript.md]`
        : branchNote;
      if (trimmed.trimmed) {
        console.log(
          `  原对话 ${fullMessages.length} 条（${totalChars} 字）→ 只取最后 ${tailTurns} 轮（${trimmed.messages.length} 条）${
            autoTrim ? ' [自动截断]' : ''
          }`
        );
      }

      const official = conversation.source?.type === 'official-zip';
      const fromRule = branchStart > 0 ? (Number.isInteger(opts.fromIndex) ? 'from-index' : 'from-match') : null;
      const defRule = fromRule ?? (official ? conversation.branch?.rule || 'current_message_id' : 'full');
      const defLeafId = official ? conversation.branch?.leafId ?? null : null;
      candidate.definition = {
        branch: defRule,
        branchLeafId: defLeafId,
        fromIndex: Number.isInteger(opts.fromIndex) ? opts.fromIndex : null,
        thinking: opts.thinking === true,
        keepAll: opts.keepAll === true,
        keepInterrupted: opts.keepInterrupted === true,
        textOnly: opts.textOnly === true,
        tail: tailTurns > 0 ? tailTurns : null,
        archive: 'full',
        autoTrim: autoTrim === true,
      };
      candidate.fullMessages = fullMessages;
      candidate.fullCollapsed = collapseVersions(fullMessages);
      candidate.originalMessages = originalMessages;
      candidate.branchConversation = branchConversation;
      candidate.working = working;
      candidate.trimmed = trimmed;
      candidate.branchStart = branchStart;
      candidate.branchIndex = branchIndex;
      candidate.branchNote = branchNote;
      candidate.tailNote = tailNote;
      candidate.autoTrim = autoTrim;
      candidate.tailTurns = tailTurns || 0;
      candidate.totalChars = totalChars;
      candidate.messageCount = originalMessages.length;
      candidate.sourceUpdatedAt = timeMs(conversation.source?.updatedAt) ?? 0;
      const collapsedWorking = collapseVersions(working.messages);
      candidate.activeMessages = opts.keepAll ? working.messages : collapsedWorking.active;
      candidate.workingVersions = opts.keepAll ? [] : collapsedWorking.versions;
      candidate.sidecarDir = sidecarDirPath(target.path, sessionId);
      if (fs.existsSync(candidate.sidecarDir)) sidecarPreExisting.add(candidate);
      sidecarDirs.set(candidate, candidate.sidecarDir);
      return candidate;
    };

    for (let i = 0; i < candidates.length; i += 1) {
      prepareCandidate(candidates[i]);
      await emitProgress({ phase: 'scan', done: i + 1, total: totalToScan });
    }

    // ---- 去重（同批始终生效；账本按 --dedupe / --allow-duplicate） ----
    const workspacePaths = hostMode
      ? [target.path]
      : [...new Set([...workspaces.map((ws) => ws.path), target.path].filter(Boolean))];
    const marks = readMarksSafe(workspacePaths);
    const dedupeCandidates = candidates.map((candidate) => ({
      index: candidate.index,
      conversationId: candidate.id,
      title: candidate.conversation.title || '未命名对话',
      conversation: candidate.branchConversation,
      source: candidate.conversation.source,
      sourceUpdatedAt: candidate.sourceUpdatedAt,
      messageCount: candidate.messageCount,
      branch: { rule: candidate.definition.branch, leafId: candidate.definition.branchLeafId },
      definitionOptions: candidate.definition,
      options: candidate.definition,
    }));
    const planResult = planDedupe({
      candidates: dedupeCandidates,
      marks,
      dedupe: dedupeMode,
      allowDuplicate: dedupeMode === 'all',
      workspacePaths,
    });
    for (const warning of planResult.warnings || []) console.warn(`  ⚠ ${warning}`);

    if (branchRequested) {
      const firstDecision = planResult.decisions.find((d) => d.reason !== 'duplicate-in-run');
      const firstCandidate = firstDecision ? candidates[firstDecision.index] : null;
      if (firstCandidate && firstCandidate.conversation.source?.type !== 'official-zip') {
        throw new ImportError(EC.INVALID_ARGUMENT, '--branch 只适用于官方导出 ZIP；扩展 JSON 请用 --from-index / --from-match / --keep-all。');
      }
    }

    for (const decision of planResult.decisions) {
      if (decision.action === 'import') continue;
      const item = {
        index: decision.index,
        conversationId: decision.conversationId,
        title: decision.title || '未命名对话',
        reason: decision.reason,
      };
      if (decision.detail) item.detail = decision.detail;
      if (decision.existingSessionId) item.existingSessionId = decision.existingSessionId;
      if (decision.existingWorkspacePath) item.existingWorkspacePath = decision.existingWorkspacePath;
      skipped.push(item);
      if (decision.reason === 'duplicate-in-run') {
        console.log(`  重复对话「${item.title}」：${decision.detail || '同批重复，仅保留更优/靠前的一份'}`);
      } else if (decision.reason === 'already-imported') {
        const why = decision.detail === 'identical' ? '已导入过相同内容' : `已有更优的导入（${decision.detail || 'existing'}）`;
        console.log(`  ↷ 跳过「${item.title}」：${why}${decision.existingSessionId ? ` · ${decision.existingSessionId}` : ''}`);
      }
    }

    importCandidates = planResult.decisions
      .filter((decision) => decision.action === 'import')
      .map((decision) => {
        const candidate = candidates[decision.index];
        candidate.decision = decision;
        candidate.dedupe = decision.dedupe || { action: 'import' };
        candidate.fingerprint = decision.fingerprint;
        return candidate;
      });

    // ---- 预算估算（按会话实际会发送的内容；不联网、不阻塞） ----
    const estimateConversations = importCandidates.map((candidate) => ({
      ...candidate.working,
      id: candidate.id,
      messages: candidate.activeMessages,
    }));
    estimate = estimateImport(estimateConversations, {
      thinking: opts.thinking,
      textOnly: opts.textOnly,
      model,
      pricing,
    });
    importCandidates.forEach((candidate, index) => {
      candidate.estimate =
        estimate.perConversation[index] ||
        estimateConversation(
          { ...candidate.working, id: candidate.id, messages: candidate.activeMessages },
          { thinking: opts.thinking, textOnly: opts.textOnly, model, pricing }
        );
    });

    // ---- 每条会话的分支 / 轮次元数据（manifest / 账本 / 输出） ----
    for (const candidate of importCandidates) {
      const conversation = candidate.conversation;
      const official = conversation.source?.type === 'official-zip';
      const otherBranches = Array.isArray(conversation.otherBranches) ? conversation.otherBranches : [];
      const fullVersions = candidate.fullCollapsed.versions;
      const totalMessages = official
        ? conversation.branch?.totalMessages ?? (conversation.messages?.length ?? 0) + otherBranches.length
        : conversation.messages?.length ?? 0;
      const selectedMessages = official
        ? conversation.branch?.selectedMessages ?? conversation.messages?.length ?? 0
        : conversation.messages?.length ?? 0;
      candidate.branchInfo = {
        rule: candidate.definition.branch,
        currentMessageId: official ? conversation.branch?.currentMessageId ?? null : null,
        leafId: official ? conversation.branch?.leafId ?? null : null,
        importedMessages: candidate.working.messages.length,
        selectedMessages,
        totalMessages,
        versions: official ? otherBranches.length : fullVersions.length,
      };
      candidate.manifestBranchOption = candidate.definition.branch === 'current_message_id' ? 'current' : candidate.definition.branch;
      const fullUserTurns = official
        ? (conversation.messages || []).filter((m) => m.role === 'user').length +
          otherBranches.filter((m) => m.role === 'user').length
        : candidate.fullCollapsed.active.filter((m) => m.role === 'user').length;
      candidate.totalTurns = Math.max(fullUserTurns, candidate.working.messages.filter((m) => m.role === 'user').length);
    }

    console.log(`  ${formatEstimate(estimate)}`);

    // ---- 附件 Phase A：只规划保留的消息（不读不写） ----
    const buildOmittedAttachments = () => {
      const omitted = [];
      for (const candidate of importCandidates) {
        const activeSet = new Set(candidate.activeMessages);
        for (const message of candidate.conversation.messages || []) {
          if (activeSet.has(message)) continue;
          for (const file of message.files || []) {
            omitted.push({
              conversationId: candidate.id,
              name: file && file.name ? file.name : '附件',
              ...(file && typeof file.size === 'number' ? { size: file.size } : {}),
            });
          }
        }
      }
      return omitted;
    };
    plan = planAttachments({
      conversations: importCandidates.map((candidate) => ({
        id: candidate.id,
        sessionId: candidate.sessionId,
        messages: candidate.activeMessages,
      })),
      sessionIds: importCandidates.map((candidate) => candidate.sessionId),
      workspacePath: target.path,
      sidecarRoot: sidecarRoot(target.path),
      textOnly: opts.textOnly,
      omitted: buildOmittedAttachments(),
    });
    for (const candidate of importCandidates) {
      candidate.sidecarDir = path.join(plan.sidecarRoot, candidate.sessionId);
      sidecarDirs.set(candidate, candidate.sidecarDir);
    }

    // ---- 干跑：只跑 Phase A + 去重/估算，不写任何东西 ----
    if (opts.dryRun) {
      const planned = planResult.decisions.map((decision) => {
        const base = {
          index: decision.index,
          conversationId: decision.conversationId,
          title: decision.title || '未命名对话',
          action: decision.action,
        };
        if (decision.action === 'skip') {
          return {
            ...base,
            reason: decision.reason,
            ...(decision.detail ? { detail: decision.detail } : {}),
            ...(decision.existingSessionId ? { existingSessionId: decision.existingSessionId } : {}),
            ...(decision.existingWorkspacePath ? { existingWorkspacePath: decision.existingWorkspacePath } : {}),
          };
        }
        const candidate = candidates[decision.index];
        return {
          ...base,
          ...(decision.reason && decision.reason !== 'new' ? { reason: decision.reason } : {}),
          ...(decision.dedupe?.previousSessionId ? { previousSessionId: decision.dedupe.previousSessionId } : {}),
          estimate: candidate.estimate,
        };
      });
      for (const item of planned) {
        if (item.action === 'import') {
          console.log(`[dry-run] ${item.title} → 将导入（${item.estimate?.label || '估算不可用'}）`);
        } else {
          console.log(`[dry-run] ${item.title} → 跳过（${item.reason}${item.detail ? ` / ${item.detail}` : ''}）`);
        }
      }
      if (opts.textOnly && plan.items.length) {
        console.warn(`--text-only：跳过 ${plan.items.length} 个附件（未写文件）`);
      }
      await emitProgress({ phase: 'attachments', done: 0, total: plan.items.length });
      await emitProgress({ phase: 'write', done: 0, total: importCandidates.length, imported: 0 });
      created = [];
      return baseResult({ dryRun: true, planned, created: [] });
    }

    // ---- Phase A 后的检查点 ----
    const afterPlanStop = await checkpoint();
    if (afterPlanStop) {
      if (afterPlanStop === 'discard') return await discardAndReturn();
      stopped = true;
      console.log('\n已停止：保留已完成部分（尚未写入会话）。');
      return baseResult({ stopped: true });
    }

    if (importCandidates.length === 0) {
      if (opts.textOnly && plan.items.length) {
        console.warn(`--text-only：跳过 ${plan.items.length} 个附件（未写文件）`);
      }
      await emitProgress({ phase: 'attachments', done: 0, total: opts.textOnly ? plan.items.length : 0 });
      await emitProgress({ phase: 'write', done: 0, total: 0, imported: 0 });
      console.log(`\n没有导入任何会话（${skipped.length} 个被跳过）。`);
      return baseResult({ stopped: false });
    }

    // ---- 附件 Phase B：落盘（--text-only 完全跳过；dry-run 已在上面返回） ----
    if (opts.textOnly) {
      outcomes = null;
      await emitProgress({ phase: 'attachments', done: 0, total: plan.items.length });
      if (plan.items.length) console.warn(`--text-only：跳过 ${plan.items.length} 个附件（未写文件）`);
    } else if (!plan.items.length) {
      outcomes = new Map();
      await emitProgress({ phase: 'attachments', done: 0, total: 0 });
    } else {
      const readEntry = makeReadEntry(archives);
      outcomes = await saveAttachments(plan, {
        readEntry,
        dryRun: false,
        signal: null,
        shouldStop: async () => {
          const decision = await detectStopDecision();
          return Boolean(decision);
        },
        onProgress: async (progress) => {
          await emitProgress({
            phase: 'attachments',
            done: progress.done,
            total: progress.total,
            conversationId: progress.conversationId,
            name: progress.name,
            status: progress.status,
          });
        },
      });
      if (outcomes.failed?.length) {
        for (const failure of outcomes.failed) {
          console.warn(`  附件失败：${failure.name}（${failure.conversationId}）：${failure.reason}`);
        }
      }
    }

    // ---- Phase B 后的检查点 ----
    const afterAttachmentsStop = await detectStopDecision();
    if (afterAttachmentsStop) {
      if (afterAttachmentsStop === 'discard') return await discardAndReturn();
      stopped = true;
      cleanupUnwrittenSidecars(new Set());
      console.log('\n已停止：保留已完成部分（附件已清理，尚未写入会话）。');
      return baseResult({ stopped: true });
    }

    // ---- Phase C：构建事件 / 写会话（或交宿主写入链）/ 写旁挂与 manifest / memory ----
    const writeTotal = importCandidates.length;
    let writeDone = 0;
    const linesMaps = new Map();
    for (const candidate of importCandidates) {
      const map = new Map();
      if (!opts.textOnly) {
        for (let messageIndex = 0; messageIndex < candidate.activeMessages.length; messageIndex += 1) {
          const lines = attachmentLinesForMessage(plan, outcomes, candidate.id, messageIndex);
          if (lines.length) map.set(`${candidate.id}:${messageIndex}`, lines);
        }
      }
      linesMaps.set(candidate, map);
    }

    const emitWrite = async (candidate) => {
      writeDone += 1;
      await emitProgress({
        phase: 'write',
        done: writeDone,
        total: writeTotal,
        imported: created.length,
        index: candidate.index,
        conversationId: candidate.id,
        title: candidate.conversation.title || '未命名对话',
      });
    };
    const emitItem = async (item) => {
      await emitProgress({ phase: 'item', ...item });
    };

    for (const candidate of importCandidates) {
      const beforeStop = await checkpoint();
      if (beforeStop) break;

      const conversation = candidate.conversation;
      const title = conversation.title || '未命名对话';
      const sessionId = candidate.sessionId;
      const label = candidate.archiveLabel;

      const buildBaseNoteParts = () => {
        const parts = [];
        const activeThinking = candidate.activeMessages.filter((m) => m.thinking && m.thinking.trim()).length;
        if (activeThinking) parts.push(`思考 ${activeThinking} 段 → ${label}/thinking.md`);
        if (candidate.workingVersions.length) parts.push(`多版本 ${candidate.workingVersions.length} 处 → ${label}/revisions.md`);
        const originalAttachments = (candidate.fullMessages || []).reduce((sum, m) => sum + (m.files || []).length, 0);
        if (originalAttachments) parts.push(`附件 → ${label}/`);
        const referenceCount = candidate.activeMessages.reduce((sum, m) => sum + (m.references?.length || 0), 0);
        if (referenceCount) parts.push(`联网引用 ${referenceCount} 条 → ${label}/references.md`);
        return parts;
      };
      const baseParts = [...buildBaseNoteParts(), `导入记录 → ${label}/manifest.json`];
      const hostSeed = hostMode;
      const buildOptions = (parts) => ({
        attachmentLines: linesMaps.get(candidate) || new Map(),
        noteParts: parts,
        tailNote: candidate.tailNote,
        hostSeed,
      });

      // 第一遍（不含 memory 链接）拿计数；需要 memory.md 时带链接重建一次（纯函数、无随机副作用到磁盘）。
      const probe = buildEvents(candidate.working, target.path, sessionId, buildOptions(baseParts));
      const fullOtherBranches = Array.isArray(conversation.otherBranches) ? conversation.otherBranches : [];
      const thinkingCountOriginal =
        (candidate.fullMessages || []).filter((m) => m.thinking && m.thinking.trim()).length +
        fullOtherBranches.filter((m) => m.thinking && m.thinking.trim()).length;
      let unsavedAttachments = 0;
      for (const item of plan.items) {
        if (item.conversationId !== candidate.id) continue;
        if (item.action === 'skip') continue;
        if (item.action === 'placeholder') {
          unsavedAttachments += 1;
          continue;
        }
        const outcome = outcomes && typeof outcomes.get === 'function' ? outcomes.get(item.key) : undefined;
        if (outcome?.status !== 'saved') unsavedAttachments += 1;
      }
      const attachmentCountOriginal = plan.items.filter((item) => item.conversationId === candidate.id).length;
      const memoryNeeded = archiveNeeded({
        trimmed: candidate.trimmed.trimmed,
        branchStart: candidate.branchStart,
        otherBranches: fullOtherBranches,
        versions: opts.keepAll ? 0 : candidate.fullCollapsed.versions.length,
        thinkingCount: thinkingCountOriginal,
        options: archiveOptions,
        attachmentCount: attachmentCountOriginal,
        unsavedAttachments,
        interruptedCount: probe.interruptedCount,
        totalChars: candidate.totalChars,
      });
      const finalParts = memoryNeeded
        ? [...buildBaseNoteParts(), `完整存档 → ${label}/memory.md`, `导入记录 → ${label}/manifest.json`]
        : baseParts;
      const built = memoryNeeded
        ? buildEvents(candidate.working, target.path, sessionId, buildOptions(finalParts))
        : probe;
      const events = built.events;

      if (!events.some((event) => event.type === 'user/message')) {
        console.warn(`跳过「${title}」：没有用户消息`);
        skipped.push({ index: candidate.index, conversationId: candidate.id, title, reason: 'no-user-message' });
        cleanSidecarFor(candidate);
        await emitItem({ index: candidate.index, conversationId: candidate.id, title, status: 'skipped', reason: 'no-user-message' });
        await emitWrite(candidate);
        if (await checkpoint()) break;
        continue;
      }

      const header = hostMode
        ? {
            version: 4,
            id: sessionId,
            createdAt: Number.isSafeInteger(events[0]?.time) ? events[0].time : Date.now(),
            cwd: target.path,
            isSeeded: false,
          }
        : {
            type: 'session',
            version: 4,
            id: sessionId,
            // G（0.5.0）：header.createdAt = 第一条事件的时间（与官方导入器一致）
            createdAt: typeof events[0]?.time === 'number' ? events[0].time : Date.now(),
            cwd: target.path,
            isSeeded: false,
            delegationDepth: 0,
            agentPreset: 'standard',
          };

      let hostResult = null;
      let sessionDir = null;
      let sessionFile = null;
      if (!hostMode) {
        const dir = path.join(SESSIONS_ROOT, projectDir(target.path), sessionId);
        const file = path.join(dir, 'session.v4.jsonl.zstd');
        try {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(file, encodeSession(events, header));
          const check = verifyFile(file);
          if (!check.dense) throw new Error(`生成的会话序号不连续：${file}`);
          sessionDir = dir;
          sessionFile = file;
        } catch (error) {
          try {
            if (fs.existsSync(dir)) removeTree(dir);
          } catch {
            /* 忽略清理失败 */
          }
          console.warn(`写入会话失败「${title}」：${error?.message ?? error}`);
          skipped.push({ index: candidate.index, conversationId: candidate.id, title, reason: 'write-failed', detail: String(error?.message ?? error) });
          cleanSidecarFor(candidate);
          await emitItem({ index: candidate.index, conversationId: candidate.id, title, status: 'skipped', reason: 'write-failed' });
          await emitWrite(candidate);
          if (await checkpoint()) break;
          continue;
        }
      } else {
        attemptedHostIds.add(sessionId);
        try {
          hostResult = await opts.hostWriter.createSession({
            sessionId,
            header,
            events,
            conversation,
            workspacePath: target.path,
            signal: opts.signal ?? null,
          });
        } catch (error) {
          const orphanId = error?.orphanSessionId;
          const failReason = typeof error?.code === 'string' && error.code ? error.code : 'write-failed';
          if (orphanId) {
            skipped.push({
              index: candidate.index,
              conversationId: candidate.id,
              title,
              reason: failReason,
              detail: String(error?.message ?? error),
              orphanSessionId: orphanId,
            });
            console.warn(`写入失败（会话已存储但未挂到工作区）：${title}（${error?.message ?? error}）`);
            cleanSidecarFor(candidate);
            await emitItem({
              index: candidate.index,
              conversationId: candidate.id,
              title,
              status: 'skipped',
              reason: failReason,
              orphanSessionId: orphanId,
            });
            await emitWrite(candidate);
            if (await checkpoint()) break;
            continue;
          }
          console.warn(`宿主写入会话失败「${title}」：${error?.message ?? error}`);
          skipped.push({ index: candidate.index, conversationId: candidate.id, title, reason: failReason, detail: String(error?.message ?? error) });
          cleanSidecarFor(candidate);
          await emitItem({ index: candidate.index, conversationId: candidate.id, title, status: 'skipped', reason: failReason });
          await emitWrite(candidate);
          if (await checkpoint()) break;
          continue;
        }
        if (hostResult && hostResult.orphanSessionId) {
          const orphanId = hostResult.orphanSessionId;
          skipped.push({
            index: candidate.index,
            conversationId: candidate.id,
            title,
            reason: 'write-failed',
            detail: '会话已存储但未挂到工作区',
            orphanSessionId: orphanId,
          });
          console.warn(`写入失败（会话已存储但未挂到工作区）：${title}`);
          cleanSidecarFor(candidate);
          await emitItem({ index: candidate.index, conversationId: candidate.id, title, status: 'skipped', reason: 'write-failed', orphanSessionId: orphanId });
          await emitWrite(candidate);
          if (await checkpoint()) break;
          continue;
        }
      }

      // ---- 旁挂文件 + manifest.json（总是）+ memory.md（需要时）+ 账本记录 ----
      const turns = events.filter((event) => event.type === 'turn/end').length;
      const needTranscript = candidate.trimmed.trimmed > 0 || candidate.branchNote !== '' || candidate.totalChars > 150000;
      const files = {};
      if (memoryNeeded) files.memory = 'memory.md';
      if (built.thinking.length) files.thinking = 'thinking.md';
      if (built.versions.length) files.revisions = 'revisions.md';
      if (needTranscript) files.transcript = 'transcript.md';
      if (built.references.length) files.references = 'references.md';
      let sidecarError = null;
      let memoryFile = null;
      let manifestFile = null;
      let thinkingFile = null;
      let revisionsFile = null;
      let referencesFile = null;
      let transcriptFile = null;
      let record = null;
      try {
        const dir = sidecarDir(target.path, sessionId);
        thinkingFile = writeThinking(conversation, target.path, sessionId, built.thinking);
        revisionsFile = writeRevisions(conversation, target.path, sessionId, built.versions);
        referencesFile = writeReferences(conversation, target.path, sessionId, built.references);
        transcriptFile = needTranscript ? writeTranscript(conversation, target.path, sessionId) : null;
        const memoryText = memoryNeeded
          ? renderMemoryMd({
              conversation,
              options: archiveOptions,
              importedInfo: {
                trimmed: candidate.trimmed.trimmed,
                branchStart: candidate.branchStart,
                ...(candidate.branchInfo.rule === 'full' && !candidate.branchStart
                  ? {}
                  : {
                      branch: {
                        rule: candidate.branchInfo.rule,
                        leafId: candidate.branchInfo.leafId,
                        currentMessageId: candidate.branchInfo.currentMessageId,
                      },
                    }),
              },
            })
          : null;
        const importedAt = new Date().toISOString();
        record = buildLedgerRecord({
          conversation: candidate.branchConversation,
          source: conversation.source,
          workspace: { id: target.id, path: target.path },
          sessionId,
          options: { ...candidate.definition },
          branch: { rule: candidate.definition.branch, leafId: candidate.definition.branchLeafId },
          importedAt,
          messageCount: candidate.branchConversation.messages.length,
        });
        const manifest = buildManifest({
          conversation,
          sessionId,
          title,
          workspace: { id: target.id, path: target.path },
          importedAt,
          source: conversation.source,
          branch: candidate.branchInfo,
          options: {
            thinking: opts.thinking === true,
            keepAll: opts.keepAll === true,
            keepInterrupted: opts.keepInterrupted === true,
            textOnly: opts.textOnly === true,
            tail: candidate.tailTurns || null,
            autoTrim: candidate.autoTrim === true,
            branch: candidate.manifestBranchOption,
            archive: 'full',
          },
          turns: { total: candidate.totalTurns, imported: turns, archived: Math.max(0, candidate.totalTurns - turns) },
          fingerprint: record.fingerprint,
          files,
          attachments: attachmentSummary(plan, outcomes, { conversationId: candidate.id, textOnly: opts.textOnly }),
          estimate: candidate.estimate,
        });
        writeSessionArchive({ sidecarDir: dir, manifest, memory: memoryText });
        if (memoryText !== null) memoryFile = path.join(dir, 'memory.md');
        manifestFile = path.join(dir, 'manifest.json');
      } catch (error) {
        sidecarError = error;
        console.warn(`写旁挂 / 清单失败「${title}」：${error?.message ?? error}`);
      }

      const createdItem = {
        index: candidate.index,
        sessionId,
        title,
        conversationId: candidate.id,
        turns,
        file: sessionFile,
        source: conversation.source,
        dedupe: candidate.dedupe,
        branch: candidate.branchInfo,
        archive: {
          files: Object.values(files),
          memory: memoryNeeded && !sidecarError,
          manifest: !sidecarError,
          ...(sidecarError ? { error: String(sidecarError?.message ?? sidecarError) } : {}),
        },
        attachments: attachmentSummary(plan, outcomes, { conversationId: candidate.id, textOnly: opts.textOnly }),
        estimate: candidate.estimate,
        ...(hostResult && hostResult.verified !== undefined ? { verified: hostResult.verified } : {}),
        ...(hostResult && hostResult.titleCached !== undefined ? { titleCached: hostResult.titleCached } : {}),
      };
      candidate.record = record;
      candidate.importedAt = record?.importedAt;
      created.push(createdItem);
      written.push({ candidate, sessionId, sessionDir, host: hostMode });

      console.log(`✓ ${title}  (${events.length} 事件, ${turns} 轮)`);
      if (thinkingFile) console.log(`  思考过程 → ${thinkingFile}`);
      if (referencesFile) console.log(`  联网引用 → ${referencesFile}`);
      if (built.interruptedCount) console.log(`  中断输出 ${built.interruptedCount} 条（只留编号占位符，加 --keep-interrupted 可保留原文）`);
      if (revisionsFile) console.log(`  多版本 → ${revisionsFile}`);
      if (transcriptFile) console.log(`  完整原文 → ${transcriptFile}`);
      if (memoryFile) console.log(`  完整存档 → ${memoryFile}`);
      if (manifestFile) console.log(`  导入记录 → ${manifestFile}`);

      await emitItem({
        index: candidate.index,
        conversationId: candidate.id,
        title,
        status: 'imported',
        sessionId,
      });
      await emitWrite(candidate);

      // 写完一条会话后的检查点：当前会话已原子完成，停在这里保留/丢弃它。
      if (await checkpoint()) break;
    }

    // ---- 收尾：停止判定 → 清理未写出的旁挂 → 注册 → 账本前检查点 → 写账本 ----
    const lateStop = await detectStopDecision();
    if (lateStop === 'discard') return await discardAndReturn();
    if (lateStop === 'keep') stopped = true;

    const keptCandidates = new Set(written.map((entry) => entry.candidate));
    cleanupUnwrittenSidecars(keptCandidates);

    const willRegister = created.length > 0 && !hostMode && opts.register;
    if (willRegister) {
      const backup = `${WORKSPACE_STORE}.bak-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`;
      fs.copyFileSync(WORKSPACE_STORE, backup);
      const fresh = readJson(WORKSPACE_STORE);
      const ws = fresh.tables.workspaces[target.id];
      ws.sessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
      for (const item of created) {
        if (!ws.sessionIds.includes(item.sessionId)) ws.sessionIds.push(item.sessionId);
      }
      ws.updatedAt = new Date().toISOString();
      commitWorkspaceStore(fresh, backup, `\n已注册到 workspace.json（备份：${path.basename(backup)}）`);
    }

    // 账本写入前的检查点：已注册就不能再丢弃（只保留）；未注册（--no-register / 宿主）仍可丢弃回滚。
    const ledgerStop = await detectStopDecision();
    if (ledgerStop === 'discard' && !willRegister) return await discardAndReturn();
    if (ledgerStop) stopped = true;

    let ledgerResult = { updated: false, path: ledgerFile };
    if (created.length && !opts.dryRun) {
      const records = written.map((entry) => entry.candidate.record).filter(Boolean);
      if (records.length) {
        const res = recordImports({
          records,
          dshHome: DSH_HOME,
          onWarning: (message) => console.warn(`  [导入记录] ${message}`),
        });
        ledgerResult = {
          updated: res.updated === true,
          path: res.path || ledgerFile,
          ...(res.error ? { error: res.error } : {}),
        };
        if (res.error) console.warn(`  写入导入记录失败（导入仍算成功）：${res.error}`);
      }
    }

    if (created.length) {
      if (hostMode) {
        console.log(`\n完成：${created.length} 个会话已通过宿主写入链写入（无需重启 DSH）。`);
      } else if (stopped) {
        console.log(`\n已停止：保留已完成的 ${created.length} 个会话（已登记并写入账本）。`);
      } else {
        console.log(`\n完成：${created.length} 个会话已写入 ${SESSIONS_ROOT}`);
        console.log('请完全退出并重启 DeepSeek Harness（它只在启动时读 workspace.json），然后到左侧该工作区的会话列表里查看。');
      }
    } else {
      console.log(`\n没有导入任何会话（${skipped.length} 个被跳过）。`);
    }
    return baseResult({ stopped: stopped === true, created, ledger: ledgerResult });
  } finally {
    for (const { archive } of archives) {
      try {
        archive.close?.();
      } catch {
        /* 忽略关闭失败 */
      }
    }
  }
}

/**
 * 主入口（CLI）：处理诊断 / 列表命令与工作区选择，然后跑导入流程。
 */
async function main() {
  refreshDshPaths();

  if (opts.doctor) {
    const { runDoctor } = await import('./doctor.mjs');
    const result = runDoctor({ json: opts.json === true });
    return { doctor: result };
  }

  if (opts.audit) {
    const { auditSessions } = await import('./repair-session.mjs');
    auditSessions({ dryRun: opts.dryRun, apply: opts.applyRepair === true });
    return { audited: true };
  }

  // ---------- 参数自检：互相排斥的组合直接拒绝 ----------
  validateImportOptions();

  if (opts.setDir) {
    const saved = saveConfig({ downloadDir: path.resolve(opts.setDir) });
    console.log(`已把下载目录记为：${saved.downloadDir}`);
  }
  if (opts.dir) config = { ...getConfig(), downloadDir: path.resolve(opts.dir) };
  if (opts.lang) config = { ...getConfig(), lang: opts.lang === 'en' ? 'en' : 'zh' };

  const hostMode = Boolean(opts.hostWriter);
  let target = null;
  let workspaces = [];

  if (!opts.files.length && !opts.list && (hostMode || !autoPickFile())) {
    throw new ImportError(EC.NO_INPUT, '没有指定导出文件，也没有找到可自动选择的导出（可用 --dir 指定下载目录）');
  }

  if (!hostMode) {
    const store = readWorkspaceStore();
    workspaces = listWorkspaces(store);
    if (opts.list) {
      console.log('DSH 工作区：');
      for (const ws of workspaces) console.log(`  ${ws.title}\t${ws.path}\t(${ws.sessionCount} 个会话)`);
      return { workspaces };
    }
    if (opts.listSessions) return listSessionsCommand(workspaces);
    assertWorkspaceWritable();
    if (!workspaces.length) {
      throw new ImportError(EC.WORKSPACE_NOT_FOUND, 'workspace.json 里没有任何工作区，请先在 DSH 里打开一个目录');
    }
    target = await pickWorkspace(workspaces);
    if (!fs.existsSync(target.path)) {
      throw new ImportError(EC.WORKSPACE_NOT_FOUND, `工作区目录不存在：${target.path}`);
    }
    ensureWorkspaceAcl(target.path);
  } else {
    if (opts.list || opts.listSessions) {
      throw new ImportError(EC.INVALID_ARGUMENT, '--list / --list-sessions 只能离线使用（不能与 hostWriter 一起用）');
    }
    if (!opts.files.length) throw new ImportError(EC.NO_INPUT, '没有指定导出文件');
    const wsPath = opts.workspace ? path.resolve(opts.workspace) : null;
    if (!wsPath) throw new ImportError(EC.WORKSPACE_NOT_FOUND, 'hostWriter 模式需要 workspacePath');
    if (!fs.existsSync(wsPath)) throw new ImportError(EC.WORKSPACE_NOT_FOUND, `工作区目录不存在：${wsPath}`);
    // 宿主模式：不读盘上 workspace.json、不探测宿主进程、不弹交互；目标工作区直接取传入路径。
    target = { id: wsPath, path: wsPath, title: path.basename(wsPath) };
  }

  // 0.6：拒绝把旁挂目录设成工作区根目录的 deepseek-memory/（多会话会互相覆盖；.dsh-imported 才是默认）。
  if (opts.sidecarDir && !opts.noSidecar) {
    const resolved = path.resolve(opts.sidecarDir);
    if (
      path.basename(resolved) === 'deepseek-memory' &&
      path.resolve(path.dirname(resolved)).toLowerCase() === path.resolve(target.path).toLowerCase()
    ) {
      throw new ImportError(
        EC.INVALID_ARGUMENT,
        '旁挂目录不能是工作区根目录的 deepseek-memory/（多个会话会互相覆盖）；请用默认的 <工作区>/.dsh-imported 或其它目录。'
      );
    }
  }

  return runImportFlow({ target, hostMode, workspaces });
}

// ---------------------------------------------------------------- 导出给 TUI / 宿主

/**
 * 导入入口（TUI / 插件 / 宿主 / 脚本调用）：不解析命令行，直接指定选项。
 *
 * 0.6 选项（全部可省略，省略时与 0.5 行为一致）：
 *   { files, workspacePath, dryRun, register, thinking, only, keepAll, keepInterrupted,
 *     fromIndex, fromMatch, tail, pick, insideHost, textOnly, dedupe, allowDuplicate,
 *     branch, branchLeafId, signal, shouldStop, stopMode, onStopRequest, onProgress,
 *     sidecarDir, noSidecar, hostWriter, noSystemHead, provider, model, contextWindow, autoTrim }
 *
 * 返回值是普通对象（不写 stdout、不是 NDJSON）：
 *   { workspace, created, skipped, alreadyImported, stopped, discarded, rolledBack?, dryRun,
 *     planned?, attachments, estimate, ledger }
 * 错误与 0.5 一样抛 ImportError。
 */
export async function runImport(options = {}) {
  const o = options && typeof options === 'object' ? options : {};
  // 重置全部每轮状态（修复 0.5 里 opts 全局字段跨调用泄漏的问题）。
  opts = createDefaultOpts();
  quiet = false;
  config = readConfigFile();

  opts.files = Array.isArray(o.files) ? o.files.map(String) : o.files ? [String(o.files)] : [];
  opts.workspace = o.workspacePath ?? o.workspace ?? null;
  opts.dryRun = o.dryRun === true;
  opts.register = o.register !== false;
  opts.insideHost = o.insideHost === true;
  opts.thinking = o.thinking === true;
  opts.keepAll = o.keepAll === true;
  opts.keepInterrupted = o.keepInterrupted === true;
  opts.fromIndex = o.fromIndex ?? null;
  opts.fromMatch = o.fromMatch ?? null;
  opts.tail = Number.isInteger(o.tail) && o.tail > 0 ? o.tail : undefined;
  opts.only = Array.isArray(o.only) ? o.only.map(String) : o.only ? [String(o.only)] : null;
  opts.pick = Array.isArray(o.pick)
    ? o.pick.map(String)
    : o.pick !== null && o.pick !== undefined && o.pick !== ''
      ? String(o.pick).split(',').map((s) => s.trim()).filter(Boolean)
      : null;
  opts.textOnly = o.textOnly === true;
  opts.dedupe = o.dedupe === undefined || o.dedupe === null ? 'skip' : String(o.dedupe);
  opts.allowDuplicate = o.allowDuplicate === true;
  opts.branch = o.branch === undefined ? null : o.branch;
  opts.branchLeafId = o.branchLeafId === undefined ? null : o.branchLeafId;
  opts.signal = o.signal ?? null;
  opts.shouldStop = typeof o.shouldStop === 'function' ? o.shouldStop : null;
  opts.stopMode = o.stopMode === undefined ? 'keep' : o.stopMode;
  opts.onStopRequest = typeof o.onStopRequest === 'function' ? o.onStopRequest : null;
  opts.onProgress = typeof o.onProgress === 'function' ? o.onProgress : null;
  opts.sidecarDir = o.sidecarDir ?? null;
  opts.noSidecar = o.noSidecar === true;
  opts.hostWriter = o.hostWriter ?? null;
  opts.noSystemHead = o.noSystemHead === true;
  opts.noAclFix = o.noAclFix === true;
  opts.provider = o.provider ?? null;
  opts.model = o.model ?? null;
  opts.contextWindow = o.contextWindow ?? null;
  opts.autoTrim = o.autoTrim === false ? false : undefined;

  // 明确关闭 CLI 专属行为（列表 / JSON / 诊断 / TUI）。
  opts.list = false;
  opts.listSessions = false;
  opts.json = false;
  opts.tui = false;
  opts.doctor = false;
  opts.audit = false;
  opts.applyRepair = false;
  opts.dir = null;
  opts.setDir = null;
  opts.lang = null;

  return main();
}

/**
 * 供宿主 `/inspect` 用：只读检查一个导出文件（JSON 或官方 ZIP），不写盘、不弹交互。
 *
 * @param {{file: string, dshHome?: string, workspacePaths?: string[]}} input
 * @returns {Promise<{kind: 'json'|'zip', rows: Array<object>, source: {file: string, kind: string}}>}
 *   rows[i] = { index(0-based), conversationId, title, messages, turns, characters,
 *               updatedAt?, createdAt?, branches?(zip), imported: mark|null, estimate }
 *   - zip 行：messages/turns/characters/estimate 按默认当前分支（与直接导入一致）；branches 为
 *     listOfficialBranches 的行；不可读的会话行带 readable:false + error，estimate:null。
 *   - json 行：全部会话；imported 来自账本 + manifest 回退（只读）；estimate 按默认选项。
 * 错误一律抛 ImportError（读不了 / 格式不对 / 归档损坏）。
 */
export async function inspectImportSource({ file, dshHome = null, workspacePaths = null } = {}) {
  if (!file) throw new ImportError(EC.NO_INPUT, 'inspectImportSource 需要 file');
  const abs = path.resolve(String(file));
  if (!fs.existsSync(abs)) throw new ImportError(EC.READ_FAILED, `读不了这个文件：${abs}`);
  // 暂存文件没有扩展名（.upload）：按 ZIP 魔数 PK\x03\x04 / PK\x05\x06 / PK\x07\x08 判断；
  // 扩展名为 .zip 的坏文件仍按 ZIP 处理（报 unreadable-archive / unsupported-version 而不是 JSON 解析错）。
  let kind = /\.zip$/i.test(abs) ? 'zip' : 'json';
  try {
    const fd = fs.openSync(abs, 'r');
    const head = Buffer.alloc(4);
    const n = fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    if (n >= 4 && head[0] === 0x50 && head[1] === 0x4b && [3, 5, 7].includes(head[2]) && [4, 6, 8].includes(head[3])) kind = 'zip';
  } catch {
    /* 保持按扩展名判断 */
  }
  const home = dshHome ? path.resolve(String(dshHome)) : process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const cfg = readConfigFile();
  const model = cfg.model || 'deepseek-flash';
  const pricing = cfg.pricing;

  let paths = workspacePaths;
  if (!Array.isArray(paths)) {
    paths = [];
    try {
      const storePath = path.join(home, 'storages', 'workspace.json');
      if (fs.existsSync(storePath)) {
        const store = JSON.parse(fs.readFileSync(storePath, 'utf8').replace(/^\uFEFF/, ''));
        for (const ws of Object.values(store?.tables?.workspaces ?? {})) {
          if (ws && typeof ws.path === 'string' && ws.path) paths.push(ws.path);
        }
      }
    } catch {
      /* workspace.json 不可读时只用 DSH_HOME/import-archive 回退 */
    }
  }
  let marks = { byConversation: {} };
  try {
    marks = readImportedMarks({ dshHome: home, workspacePaths: paths });
  } catch {
    marks = { byConversation: {} };
  }
  const estimateOf = (conversation, options = {}) => {
    try {
      return estimateConversation(conversation, { thinking: false, textOnly: false, model, pricing, ...options });
    } catch {
      return null;
    }
  };
  const rows = [];

  if (kind === 'json') {
    let parsed;
    try {
      parsed = conversationsOf(abs);
    } catch (error) {
      // 界面的「检查文件」把无法识别的内容报成 unsupported-file（CLI 导入仍用 read-failed）。
      throw new ImportError(EC.UNSUPPORTED_FILE, `无法识别的导出文件：${error?.message ?? error}`);
    }
    parsed.list.forEach((conversation, index) => {
      const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
      const id = String(conversation.id ?? `anon-${index}`);
      const updatedAt = timeMs(conversation.updatedAt ?? conversation.source?.updatedAt);
      const createdAt = timeMs(conversation.createdAt ?? conversation.source?.createdAt);
      rows.push({
        index,
        conversationId: id,
        title: conversation.title || '未命名对话',
        messages: messages.length,
        turns: messages.filter((m) => m.role === 'user').length,
        characters: messages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        ...(createdAt !== undefined ? { createdAt } : {}),
        imported: marks.byConversation?.[id] ?? null,
        estimate: estimateOf({ ...conversation, id }),
      });
    });
  } else {
    const limits = archiveLimits();
    const report = inspectOfficialExport(abs, limits);
    const archive = openExportArchive(abs, limits);
    try {
      for (const session of report.sessions) {
        const id = String(session.id);
        const mark = marks.byConversation?.[id] ?? null;
        const base = {
          index: rows.length,
          conversationId: id,
          title: session.title || id,
          ...(session.updatedAt !== undefined ? { updatedAt: session.updatedAt } : {}),
          ...(session.insertedAt !== undefined ? { createdAt: session.insertedAt } : {}),
          imported: mark,
        };
        if (!session.readable) {
          rows.push({ ...base, messages: session.messageCount || 0, turns: 0, characters: 0, estimate: null, readable: false, error: session.error });
          continue;
        }
        let conversation;
        let branchList = [];
        try {
          const raw = readOfficialSessionFile(archive, id);
          branchList = listOfficialBranches(raw);
          const resolved = resolveOfficialBranch(raw, 'current');
          const entry = `chat_sessions/${id}.json`;
          conversation = convertOfficialSession(raw, {
            branchId: resolved.leafId,
            sourcePath: abs,
            entry,
            exportedAt: report.manifest?.exported_at ?? report.manifest?.exportedAt ?? null,
            updatedAt: session.updatedAt,
          });
          conversation.id = id;
          conversation.source = {
            type: 'official-zip',
            path: abs,
            entry,
            ...(session.insertedAt !== undefined ? { createdAt: session.insertedAt } : {}),
            ...(session.updatedAt !== undefined ? { updatedAt: session.updatedAt } : {}),
          };
          const otherBranches = Array.isArray(conversation.otherBranches) ? conversation.otherBranches : [];
          conversation.branch = {
            rule: resolved.rule,
            leafId: resolved.leafId ?? resolved.chain[resolved.chain.length - 1]?.id ?? null,
            currentMessageId: raw.current_message_id ?? null,
            selectedMessages: resolved.chain.length,
            totalMessages: Array.isArray(raw.messages) ? raw.messages.length : conversation.messages.length,
            versions: otherBranches.length,
            branches: resolved.branches ?? branchList,
          };
        } catch (error) {
          rows.push({ ...base, messages: session.messageCount || 0, turns: 0, characters: 0, estimate: null, readable: false, error: String(error?.message ?? error) });
          continue;
        }
        const messages = conversation.messages || [];
        rows.push({
          ...base,
          title: session.title || conversation.title || id,
          messages: messages.length,
          turns: messages.filter((m) => m.role === 'user').length,
          characters: messages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0),
          branches: branchList,
          estimate: estimateOf(conversation),
          estimatedTokens: estimateOf(conversation)?.tokens ?? 0,
        });
      }
    } finally {
      try {
        archive.close?.();
      } catch {
        /* 忽略关闭失败 */
      }
    }
  }
  return { kind, rows, source: { file: abs, kind } };
}

/** 供 TUI 复用：读取工作区列表 */
export function getWorkspaces() {
  refreshDshPaths();
  return listWorkspaces(readWorkspaceStore());
}

export { getConfig, saveConfig };

/**
 * 供 TUI 复用：扫描下载目录里所有导出文件（新的在前）。
 * 0.6 起同时包含官方 ZIP（kind:'zip'）与扩展 JSON（kind:'json'）；newestExport/autoPickFile 仍只自动选 JSON。
 */
export function listExports() {
  const results = [];
  for (const dir of downloadDirs()) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      let kind = null;
      if (/\.zip$/i.test(name)) kind = 'zip';
      else if (looksLikeExport(full)) kind = 'json';
      if (!kind) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.isFile()) results.push({ file: full, size: stat.size, mtime: stat.mtimeMs, kind });
      } catch {
        /* 跳过读不到的文件 */
      }
    }
  }
  return results.sort((a, b) => b.mtime - a.mtime);
}

/** 只解析导出文件的元信息，不写盘（TUI 预览用；JSON） */
export function peekExport(files) {
  const conversations = [];
  for (const file of expandFiles(files)) {
    try {
      const parsed = conversationsOf(file);
      for (const conversation of parsed.list) {
        const messages = conversation.messages || [];
        const firstUser = messages.find((m) => m.role === 'user')?.content || '';
        const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')?.content || '';
        const shorten = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, 40);
        conversations.push({
          file,
          id: conversation.id ?? null,
          title: conversation.title ?? '未命名对话',
          messages: messages.length,
          messageList: messages,
          chars: messages.reduce((sum, m) => sum + (m.content || '').length, 0),
          thinking: messages.filter((m) => m.thinking && m.thinking.trim()).length,
          attachments: messages.reduce((sum, m) => sum + (m.files || []).length, 0),
          firstUser: shorten(firstUser),
          lastAssistant: shorten(lastAssistant),
        });
      }
    } catch (error) {
      conversations.push({ file, error: String(error?.message ?? error) });
    }
  }
  return conversations;
}

// ---------------------------------------------------------------- 入口

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

/**
 * 用子进程启动 TUI，而不是在本文件里 import 它。
 *
 * TUI 静态 import 了本模块；如果这里反过来动态 import TUI，ESM 会形成
 * 循环等待（本模块尚未求值完，TUI 无法求值）。子进程最简单，也保留了
 * TUI 自己的退出码与 Ctrl+C 行为。
 */
function runTui() {
  const tuiFile = fileURLToPath(new URL('./dsh-import-tui.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [tuiFile], { stdio: 'inherit' });
  if (result.error) {
    console.error(`启动交互式导入失败：${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status ?? 1;
}

/**
 * CLI 运行期接线（只在直接执行本文件时调用；runImport 不装任何进程处理器）：
 * - `--json`：进度事件 → NDJSON progress 行（只转发 scan/attachments/write）；人类日志已在 quiet 下只进 import.log。
 * - 交互式 TTY + 非 JSON + 非干跑：Ctrl+C 触发停止检查点；onStopRequest 询问 1=继续 2=保留并停止 3=停止并丢弃；
 *   第二次 Ctrl+C 直接退出（OS 强退）；`--json`/非 TTY 不提示，默认 keep。
 */
function setupCliRuntime() {
  if (opts.json) {
    opts.onProgress = (event) => {
      if (!event || !['scan', 'attachments', 'write'].includes(event.phase)) return;
      const payload = { phase: event.phase, done: event.done, total: event.total };
      if (event.imported !== undefined) payload.imported = event.imported;
      if (event.conversationId !== undefined) payload.conversationId = event.conversationId;
      if (event.title !== undefined && event.phase === 'write') payload.title = event.title;
      writeLine(process.stdout, progressLine(payload));
    };
  }
  const interactive =
    !opts.json && !opts.tui && !opts.dryRun && process.stdin.isTTY === true && process.stdout.isTTY === true;
  if (!interactive) return;
  let sigints = 0;
  let stopRequested = false;
  process.on('SIGINT', () => {
    sigints += 1;
    if (sigints >= 2) {
      process.exit(130);
    }
    stopRequested = true;
    console.error('\n收到 Ctrl+C：将在当前步骤完成后停止（再按一次 Ctrl+C 强制退出）…');
  });
  opts.shouldStop = () => stopRequested;
  opts.onStopRequest = async () => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question('\n停止导入？ 1=继续 2=保留已完成部分并停止 3=停止并丢弃 [2]：');
      const text = String(answer || '').trim().toLowerCase();
      if (text === '1' || text === 'continue') return 'continue';
      if (text === '3' || text === 'discard') return 'discard';
      return 'keep';
    } catch {
      return 'keep';
    } finally {
      rl.close();
    }
  };
}

if (invokedDirectly) {
  const cliArgs = process.argv.slice(2);
  parseArgs(cliArgs);
  if (opts.tui) {
    // --tui 是「启动交互式流程」而不是一个可叠加的导入开关；与 --dry-run、
    // --workspace、文件参数等并用时，静默忽略会让人误以为参数生效（--dry-run
    // 反而写盘）。这里直接拒绝，把参数交给 dsh-import-tui 或非交互模式。
    if (cliArgs.length !== 1 || cliArgs[0] !== '--tui') {
      console.error('--tui 只能单独使用（交互式导入不接受其它参数）；非交互导入请去掉 --tui，或直接运行 dsh-import-tui。');
      process.exitCode = 2;
    } else {
      runTui();
    }
  } else {
    setupCliRuntime();
    main()
      .then((result) => {
        // --json：stdout 只输出 NDJSON；import 走 progress* → outcome，非导入命令输出单行 outcome（value = 旧结果体）。
        if (opts.json) writeLine(process.stdout, outcomeSuccess(result));
      })
      .catch((error) => {
        // H（0.5.0）：错误带上稳定 code；--json 输出单行 outcome { reason, code, message, details? }
        console.error(`\n${formatImportError(error)}`);
        if (!(error instanceof ImportError)) console.error(error?.stack || error);
        if (opts.json) {
          const info = describeImportError(error);
          writeLine(
            process.stdout,
            outcomeFailure(info.code, info.message, info.details !== undefined ? { details: info.details } : {})
          );
        }
        process.exitCode = 1;
      });
  }
}
