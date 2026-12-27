#!/usr/bin/env node
/**
 * doctor.mjs — 一条命令体检「导入 → DSH 能打开」这条链路上的所有关键点
 *
 * 检查项：
 *   1. workspace.json 结构（字段齐全、路径存在、登记与磁盘一致）
 *   2. 会话日志结构（帧、seq 连续、system 头位置）
 *   3. 会话路径一致性：header.cwd 缺失 / 目录不存在（stale）/ 与登记工作区不符 /
 *      与 sessions/<projectKey(header.cwd)> 目录名不符 / 当前目录（workspace-root/change）已离开 header.cwd
 *   4. 投影缓存（缺缓存的会话在侧栏会显示「未命名」，直到被打开一次）
 *   5. 工作区写权限（Windows：当前用户是否有完全控制）
 *   6. 环境（Node 版本、DSH_HOME、配置文件）
 *
 * 用法：
 *   node doctor.mjs            # 人读
 *   node doctor.mjs --json     # 机器可读
 *   node dsh-import.mjs --doctor
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 路径比较（Windows 不分大小写、跟随符号链接）与 DSH 保持一致，避免各写一份；
// eachFrame 逐帧读日志，大日志体检不再把整份文本留在内存里
import { canonicalPath, eachFrame, projectKey, samePath } from './session-core.mjs';

// 每次调用时才解析家目录：模块加载时定死的话，「先 import 再设 DSH_HOME」的调用方
// （测试、TUI、未来的插件）会去检查真实 ~/.dsh，检查结果和手上的数据对不上。
const resolveHome = () => process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const sessionsRoot = () => path.join(resolveHome(), 'sessions');
const storePath = () => path.join(resolveHome(), 'storages', 'workspace.json');
const cacheRoot = () => path.join(resolveHome(), 'storages', 'session_projcache', 'sessions');

const REQUIRED_WORKSPACE_FIELDS = ['path', 'title', 'sessionIds', 'createdAt', 'updatedAt'];
const SURFACE_TYPES = new Set(['system/message', 'user/message', 'assistant/message', 'developer/message', 'tool/result']);

// 检查结果是每次 runDoctor 的一份快照：同一个进程里跑两次不能把结果累加在一起
let results = [];
const record = (section, name, ok, detail = '') => results.push({ section, name, ok, detail });

function checkEnvironment() {
  record('环境', 'Node 版本 >= 22', Number(process.versions.node.split('.')[0]) >= 22, process.versions.node);
  record('环境', 'DSH_HOME 存在', fs.existsSync(resolveHome()), resolveHome());
  record('环境', 'workspace.json 存在', fs.existsSync(storePath()), storePath());
}

function checkWorkspaces() {
  if (!fs.existsSync(storePath())) return { registered: new Set(), workspaces: [] };
  let store;
  try {
    store = JSON.parse(fs.readFileSync(storePath(), 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    record('工作区', 'workspace.json 可解析', false, error.message);
    return { registered: new Set(), workspaces: [] };
  }
  record('工作区', 'workspace.json 可解析', true);

  const workspaces = Object.entries(store?.tables?.workspaces ?? {});
  record('工作区', '至少有一个工作区', workspaces.length > 0, `${workspaces.length} 个`);

  const registered = new Set();
  for (const [id, ws] of workspaces) {
    const missing = REQUIRED_WORKSPACE_FIELDS.filter((key) => !(key in ws));
    record('工作区', `字段齐全：${ws.title || id.slice(0, 8)}`, missing.length === 0, missing.join(', ') || 'ok');
    if (ws.path) {
      record('工作区', `路径存在：${ws.title || id.slice(0, 8)}`, fs.existsSync(ws.path), ws.path);
    }
    for (const sessionId of ws.sessionIds || []) registered.add(sessionId);
  }
  return { registered, workspaces };
}

function checkSessions(registered, workspaces) {
  const onDisk = new Map();
  if (fs.existsSync(sessionsRoot())) {
    for (const project of fs.readdirSync(sessionsRoot())) {
      const dir = path.join(sessionsRoot(), project);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const entry of fs.readdirSync(dir)) {
        // 不按 `session-` 前缀过滤：0.2.2-rc.3 起子 agent 的会话用裸 UUID 作 id，
        // 只认「目录里有 session.v4.jsonl.zstd」这个事实。
        const file = path.join(dir, entry, 'session.v4.jsonl.zstd');
        if (!fs.existsSync(file)) continue;
        // 记下所在项目目录名：DSH 读日志时要求它就是 projectKey(header.cwd)
        onDisk.set(entry, { file, project });
      }
    }
  }

  let broken = 0;
  let headless = 0;
  let empty = 0;
  let noCache = 0;
  let children = 0;
  let missingCwd = 0;
  let dirMismatch = 0;
  let staleCwd = 0;
  let currentDirMismatch = 0;
  const cwds = new Map();
  const parents = new Map();

  for (const [id, info] of onDisk) {
    const file = info.file;
    const projectName = info.project;
    if (!fs.existsSync(file)) {
      record('会话', `日志存在：${id.slice(0, 12)}`, false, file);
      broken += 1;
      continue;
    }

    // 逐帧解压、逐行解析、只保留判断需要的几个值：不再把整份日志（解开后几十 MB）
    // 拼成一个大字符串再摊平成 rows。0.3 的大会话（29MB 文本、4747 帧）会让
    // Node 24 zstd 整份解压偶发 `Allocation error : not enough memory`。
    let header;
    let eventIndex = 0;
    let seqOk = true;
    let firstSurfaceType = null;
    let hasSystem = false;
    let failure = null;
    // 会话当前目录 = header.cwd，或之后的 workspace-root/change 事件（DSH 的 workingDirectory 投影规则）
    let currentDir = null;
    // 一行 JSON 理论上可能跨帧：只解析完整的行，尾巴留到下一帧拼上
    let pending = '';

    const iterator = eachFrame(file)[Symbol.iterator]();
    for (;;) {
      let step;
      try {
        step = iterator.next();
      } catch (error) {
        failure = { stage: 'unzip', message: error.message };
        break;
      }
      if (step.done) {
        if (pending.trim()) {
          try {
            const row = JSON.parse(pending);
            if (header === undefined) header = row;
            else {
              if (row?.seq !== eventIndex) seqOk = false;
              eventIndex += 1;
              if (firstSurfaceType === null && SURFACE_TYPES.has(row?.type)) firstSurfaceType = row.type;
              if (row?.type === 'system/message') hasSystem = true;
              if (row?.type === 'workspace-root/change' && typeof row?.data?.cwd === 'string' && row.data.cwd) {
                currentDir = row.data.cwd;
              }
            }
          } catch (error) {
            failure = { stage: 'json', message: error.message };
          }
        }
        break;
      }
      pending += step.value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch (error) {
          failure = { stage: 'json', message: error.message };
          break;
        }
        if (header === undefined) {
          header = row;
          continue;
        }
        if (row?.seq !== eventIndex) seqOk = false;
        eventIndex += 1;
        if (firstSurfaceType === null && SURFACE_TYPES.has(row?.type)) firstSurfaceType = row.type;
        if (row?.type === 'system/message') hasSystem = true;
        if (row?.type === 'workspace-root/change' && typeof row?.data?.cwd === 'string' && row.data.cwd) {
          currentDir = row.data.cwd;
        }
      }
      if (failure) break;
    }

    if (failure) {
      record('会话', failure.stage === 'unzip' ? `可解压：${id.slice(0, 12)}` : `JSON 可解析：${id.slice(0, 12)}`, false, failure.message);
      broken += 1;
      continue;
    }

    // header.cwd 决定会话属于哪个工作区（DSH 用它的 realpath 比对工作区 path），
    // 和 workspace.json 的登记是两件事——两者不一致时 DSH 会把会话从列表里悄悄过滤掉，
    // 只在日志里留一条 warn，所以这里必须单独查。
    const headerCwd = typeof header?.cwd === 'string' && header.cwd.trim() !== '' ? header.cwd : null;
    if (headerCwd) cwds.set(id, headerCwd);
    if (!headerCwd) {
      missingCwd += 1;
      record('会话', `header.cwd 有效：${id.slice(0, 12)}`, false, 'header 缺少可用的 cwd（会话日志无法定位工作区）');
    } else {
      // 会话目录名必须是 projectKey(header.cwd)：不一致时 DSH 的 assertStoredIdentity 会直接报会话损坏
      let expectedKey = null;
      try {
        expectedKey = projectKey(headerCwd);
      } catch {
        expectedKey = null;
      }
      // 与 DSH 的 assertStoredIdentity 对齐：它用 sameFile（realpath）比较，Windows 上大小写别名不算错；
      // 这里同样用 samePath 比较两个项目目录，只有真正不同的目录才算 corrupt。
      if (
        expectedKey !== null &&
        !samePath(path.join(sessionsRoot(), projectName), path.join(sessionsRoot(), expectedKey))
      ) {
        dirMismatch += 1;
        record(
          '会话',
          `项目目录与 cwd 一致：${id.slice(0, 12)}`,
          false,
          `目录在 sessions/${projectName}，但 projectKey(header.cwd) 是 ${expectedKey}（DSH 读日志会报 corrupt session log）`
        );
      }
      // stale header.cwd：指向的目录已经被移走/删除。旧目录不存在时 DSH 只能回退到当前目录，
      // 两者同时失效就会报 working-directory 错误（见 docs/WORKSPACE-MIGRATION.md）。
      let cwdIsDir = false;
      try {
        cwdIsDir = fs.statSync(headerCwd).isDirectory();
      } catch {
        cwdIsDir = false;
      }
      if (!cwdIsDir) {
        staleCwd += 1;
        record(
          '会话',
          `header.cwd 目录存在：${id.slice(0, 12)}`,
          false,
          `header.cwd 指向的目录不存在或不是目录：${headerCwd}（移走旧目录后可用 dsh-session workspace-move 或 Junction 对齐）`
        );
      }
      // 当前目录（workspace-root/change）已经离开 header.cwd 所在的目录树：
      // 典型是手工移走/切过 cwd 但 header.cwd 仍是旧路径；worktree 在 header.cwd 子目录里属于正常情况，不报。
      if (currentDir && !samePath(currentDir, headerCwd)) {
        const rel = path.relative(canonicalPath(headerCwd), canonicalPath(currentDir));
        const nested = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
        if (!nested) {
          currentDirMismatch += 1;
          let currentExists = false;
          try {
            currentExists = fs.statSync(currentDir).isDirectory();
          } catch {
            currentExists = false;
          }
          record(
            '会话',
            `header.cwd 与当前目录一致：${id.slice(0, 12)}`,
            false,
            currentExists
              ? `当前目录是 ${currentDir}（workspace-root/change），header.cwd 仍是 ${headerCwd}；DSH 列表按 header.cwd 归属、工作目录却已离开（退出 DSH 后用 workspace-move 对齐）`
              : `当前目录已不存在：${currentDir}（workspace-root/change），header.cwd 是 ${headerCwd}；DSH 会回退到 header.cwd，但日志里的当前目录仍指向旧路径（迁移后常见；确认后重新切换 cwd 或清理旧路径）`
          );
        }
      }
    }
    // 子 agent 的会话不登记到工作区，它是「磁盘上有、登记里没有」的合法情况
    if (typeof header?.parentSession === 'string') {
      children += 1;
      parents.set(id, header.parentSession);
    }
    if (!seqOk) {
      record('会话', `seq 连续：${id.slice(0, 12)}`, false);
      broken += 1;
    }
    if (firstSurfaceType === null) {
      empty += 1;
      continue;
    }
    if (firstSurfaceType !== 'system/message' || !hasSystem) {
      record('会话', `system 头在首位：${id.slice(0, 12)}`, false, `首个 surface 是 ${firstSurfaceType}`);
      headless += 1;
    }
    if (!fs.existsSync(path.join(cacheRoot(), `${id}.json`))) noCache += 1;
  }

  record('会话', '日志均可解析', broken === 0, broken ? `${broken} 个有问题` : 'ok');
  record('会话', 'system 头不缺', headless === 0, headless ? `${headless} 个缺（可 --repair）` : 'ok');

  // 子会话本身不进工作区登记，所以「未登记」只统计非子会话
  const unregistered = [...onDisk.keys()].filter((id) => !registered.has(id) && !parents.has(id));
  const missingDirs = [...registered].filter((id) => !onDisk.has(id));
  record('会话', '登记与磁盘一致', unregistered.length === 0 && missingDirs.length === 0,
    `未登记 ${unregistered.length} / 目录缺失 ${missingDirs.length}`);

  if (children) {
    const orphans = [...parents].filter(([, parentId]) => !onDisk.has(parentId));
    record('会话', '子会话的父会话都在', orphans.length === 0,
      orphans.length ? `${orphans.length} 个子会话的父会话已不在磁盘上` : `${children} 个子会话，父会话都在`);
  }

  // 登记对了、但 header.cwd 指的是别处：DSH 打开时按 cwd 过滤，会话不会出现在这个工作区里。
  // 典型来源：手工搬过目录、只改了一半的迁移、或者用户自己把工作区目录改了名却没用 workspace-move。
  let drifted = 0;
  for (const [, ws] of workspaces ?? []) {
    if (!ws.path) continue;
    for (const sessionId of ws.sessionIds ?? []) {
      const cwd = cwds.get(sessionId);
      if (cwd === undefined) continue;
      if (samePath(cwd, ws.path)) continue;
      drifted += 1;
      record(
        '会话',
        `归属与 cwd 一致：${sessionId.slice(0, 12)}`,
        false,
        `登记在「${ws.title || ws.path}」，但 header.cwd 是 ${cwd}（DSH 会把它从该工作区过滤掉）`
      );
    }
  }
  record('会话', '归属与 cwd 一致', drifted === 0, drifted ? `${drifted} 个登记的 cwd 与工作区路径不符` : 'ok');

  record('会话', 'header.cwd 有效', missingCwd === 0, missingCwd ? `${missingCwd} 个会话缺少 header.cwd` : 'ok');
  record(
    '会话',
    '项目目录与 cwd 一致',
    dirMismatch === 0,
    dirMismatch ? `${dirMismatch} 个会话目录名与 projectKey(header.cwd) 不符` : 'ok'
  );
  record('会话', 'header.cwd 目录存在', staleCwd === 0, staleCwd ? `${staleCwd} 个会话的 header.cwd 目录不存在` : 'ok');
  record(
    '会话',
    'header.cwd 与当前目录一致',
    currentDirMismatch === 0,
    currentDirMismatch ? `${currentDirMismatch} 个会话的当前目录已离开 header.cwd` : 'ok'
  );

  record('会话', '侧栏标题缓存', noCache === 0,
    noCache ? `${noCache} 个会话没有投影缓存（侧栏先显示「未命名」，打开一次即恢复）` : 'ok');
  record('会话', '会话总数', true, `${onDisk.size} 个（子会话 ${children} 个，空会话 ${empty} 个）`);

  return { unregistered, missingDirs, headless, noCache, drifted, children, missingCwd, dirMismatch, staleCwd, currentDirMismatch };
}

function checkPermissions(workspaces) {
  if (process.platform !== 'win32') {
    record('权限', '平台检查', true, '非 Windows，跳过');
    return;
  }
  // 不直接用 execFileSync 的默认管道：DSH 沙箱里的受限进程打不开命名管道（EPERM）
  const runCapture = (command, args) => {
    const tmp = path.join(os.tmpdir(), `dsh-doctor-${process.pid}-${Math.floor(Math.random() * 1e6)}.txt`);
    let fd;
    let text = '';
    try {
      fd = fs.openSync(tmp, 'w');
      execFileSync(command, args, { stdio: ['ignore', fd, 'ignore'] });
    } catch {
      /* 失败也读回已写出的内容 */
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
  };

  let user = '';
  try {
    user = runCapture('whoami', []).trim();
  } catch {
    /* 下面统一处理 */
  }
  if (!user) {
    record('权限', '获取当前用户', false, '无法执行 whoami');
    return;
  }
  for (const [, ws] of workspaces) {
    if (!ws.path || !fs.existsSync(ws.path)) continue;
    let listing = '';
    try {
      listing = runCapture('icacls', [ws.path]);
    } catch {
      record('权限', `可读取权限：${ws.title}`, false);
      continue;
    }
    const hasFull = listing
      .split('\n')
      .some((line) => line.toUpperCase().includes(user.toUpperCase()) && /\(F\)/.test(line));
    record('权限', `完全控制：${ws.title}`, hasFull, hasFull ? 'ok' : '缺（DSH 沙箱可能报 grantWrite）');
  }
}

export function runDoctor({ json = false } = {}) {
  results = [];
  checkEnvironment();
  const { registered, workspaces } = checkWorkspaces();
  const sessions = checkSessions(registered, workspaces);
  checkPermissions(workspaces);
  const snapshot = [...results];

  const failed = snapshot.filter((item) => !item.ok);
  const missingWorkspaces = workspaces
    .filter(([, ws]) => ws.path && !fs.existsSync(ws.path))
    .map(([id, ws]) => ({ id, title: ws.title || id.slice(0, 8), path: ws.path }));
  const hints = [];
  if (sessions.headless) hints.push('dsh-session repair --apply');
  if (sessions.unregistered.length) hints.push(`${sessions.unregistered.length} 个会话未登记到任何工作区`);
  if (sessions.drifted) hints.push(`${sessions.drifted} 个会话的 cwd 与登记的工作区不符，用 dsh-session workspace-move / move 对齐`);
  if (missingWorkspaces.length) {
    hints.push(
      `${missingWorkspaces.length} 个工作区的目录不存在（${missingWorkspaces
        .map((ws) => `${ws.title}: ${ws.path}`)
        .join('；')}）；恢复目录或用 dsh-session workspace-move 改登记路径`
    );
  }
  if (sessions.missingCwd) hints.push(`${sessions.missingCwd} 个会话缺少 header.cwd，DSH 无法按工作区归属它们`);
  if (sessions.staleCwd) {
    hints.push(`${sessions.staleCwd} 个会话的 header.cwd 目录不存在；退出 DSH 后用 workspace-move / Junction 对齐（见 docs/WORKSPACE-MIGRATION.md）`);
  }
  if (sessions.dirMismatch) {
    hints.push(`${sessions.dirMismatch} 个会话目录名与 projectKey(header.cwd) 不符，DSH 会报会话损坏；退出 DSH 后核对/迁移`);
  }
  if (sessions.currentDirMismatch) {
    hints.push(
      `${sessions.currentDirMismatch} 个会话的当前目录已离开 header.cwd；确认后用 workspace-move 对齐登记与 header.cwd（迁移后旧目录已删则 DSH 会回退到 header.cwd）`
    );
  }
  if (failed.some((item) => item.section === '权限' && !item.ok)) {
    hints.push('icacls "<工作区>" /grant "<用户>:(OI)(CI)F"');
  }
  if (json) {
    return { ok: failed.length === 0, results: snapshot, failed: failed.length, hints };
  }

  let section = '';
  for (const item of snapshot) {
    if (item.section !== section) {
      section = item.section;
      console.log(`\n${section}`);
    }
    console.log(`  ${item.ok ? '✓' : '✗'} ${item.name}${item.detail ? `  ${item.detail}` : ''}`);
  }

  console.log(`\n${failed.length ? `${failed.length} 项需要注意` : '全部通过'}`);
  for (const hint of hints) console.log(`  建议：${hint}`);
  return { ok: failed.length === 0, results: snapshot, failed: failed.length, hints };
}

// 直接执行 `node doctor.mjs` 时才跑；用 fileURLToPath 而不是 url.pathname，
// 后者在 Linux 上是 `/home/...`、Windows 上是 `/D:/...`，`slice(1)` 的写法只在 Windows 成立。
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const json = process.argv.includes('--json');
  const result = runDoctor({ json });
  if (json) console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
