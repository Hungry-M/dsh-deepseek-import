#!/usr/bin/env node
/**
 * test-workspace-move.mjs — 「工作区换路径」端到端：改路径 → 会话跟着走 → 四份状态自洽
 *
 * 场景照真实用法摆：用户先在资源管理器里把工作区目录改了名，然后让命令把 DSH 侧改过来。
 *
 * 钉死的几条：
 *   1. 登记路径换成新路径，标题不动（DSH 没有改路径的 API，标题属于用户）
 *   2. header.cwd 等于旧路径的会话跟着走，目录名跟着变成 projectKey(新路径)
 *   3. header.cwd 在别处的会话不跟着走（已被单独迁走过），并给出警告
 *   4. 旧项目目录清空后删掉；里面有未登记的会话目录时保留并警告
 *   5. 目标路径被别的工作区占用时拒绝（DSH 启动要求路径唯一）
 *   6. 投影缓存默认保留（记录里的 cwd 只是 fold 身份，不匹配时 DSH 自己会重建）
 *   7. `--move-dir`（别名 `--relocate`）：先复制工作区目录（含隐藏文件/.git/.dsh-imported/未跟踪文件/
 *      空目录）再迁移 DSH 状态并校验；默认保留旧目录，`--remove-old` 只在校验通过后删旧目录；
 *      目标非空/旧路径是 Junction 时拒绝；DSH 运行中 `--apply` 在任何复制/删除之前被拒（host-running）
 *   8. `--title`：可与 `--move-dir` 同用，也可只配 `--to` 同步标题；dry-run 显示计划标题；
 *      与路径同一次写入 workspace.json（先备份、无 BOM）；空标题/空白标题拒绝
 *   9. 复制成功但状态迁移失败：保留复制好的新目录 + 旧目录 + 备份，输出恢复命令；按恢复命令去掉
 *      `--move-dir` 重跑即可收敛；同一秒重复写入不覆盖已有备份、失败后不留 `.tmp-*`
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CoreError,
  applyWorkspaceMove,
  cacheFileFor,
  copyTree,
  dshPaths,
  planWorkspaceMove,
  projectKey,
  readSessionLog,
  removeTree,
  sidecarDirFor,
  validateStore,
  writeStore,
  writeSessionLog,
} from '../session-core.mjs';
import { findRunningDsh } from '../host-process.mjs';
import { runCli } from '../dsh-session.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });
const SYSTEM_NOTE = '历史来自导入。';

/** 造一个结构合法的 v4 会话：header + system 头 + 一问一答 */
function makeSession(home, cwd, id, { sidecar = false, cache = false, extra = {} } = {}) {
  const dir = path.join(home, 'sessions', projectKey(cwd), id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'standard',
    ...extra,
  };
  const events = [
    {
      type: 'system/message',
      seq: 0,
      time: Date.now(),
      data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: SYSTEM_NOTE }], source: { kind: 'system-prompt' }, id: `${id}-sys` } },
      surfaceOp: 'append',
    },
    {
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '你好' }], id: `${id}-u` } },
      surfaceOp: 'append',
    },
    {
      type: 'assistant/message',
      seq: 2,
      time: Date.now(),
      data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '收到' }], id: `${id}-a` } },
      surfaceOp: 'append',
    },
  ];
  writeSessionLog(file, header, events);
  if (sidecar) {
    fs.mkdirSync(path.join(sidecarDirFor(cwd, id)), { recursive: true });
    fs.writeFileSync(path.join(sidecarDirFor(cwd, id), 'transcript.md'), '# 原文\n', 'utf8');
  }
  if (cache) {
    const cached = cacheFileFor(dshPaths(home), id);
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    // 只写一个占位记录：测试只关心「文件在不在」，不关心 rows 内容
    fs.writeFileSync(cached, JSON.stringify({ version: 7, identity: { formatVersion: 4, createdAt: header.createdAt, cwd }, rows: {} }), 'utf8');
  }
  return { dir, file };
}

function writeStoreFile(home, workspaces) {
  const stamp = new Date().toISOString();
  const table = {};
  const ids = [];
  for (const [index, ws] of workspaces.entries()) {
    const id = `ws-${index}`;
    ids.push(id);
    table[id] = { path: ws.path, title: ws.title, sessionIds: ws.sessionIds ?? [], createdAt: stamp, updatedAt: stamp };
  }
  fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'storages', 'workspace.json'),
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: ids[0], workspaceIds: ids, archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: table },
    }),
    'utf8'
  );
}

function readStoreFile(home) {
  return JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'));
}

function runJson(argv) {
  const lines = [];
  const result = runCli(argv, { log: (line) => lines.push(line), logError: (line) => lines.push(line) });
  const text = lines.join('\n');
  const start = text.indexOf('{');
  let json = null;
  try {
    json = start >= 0 ? JSON.parse(text.slice(start)) : null;
  } catch {
    json = null;
  }
  return { ...result, json, text };
}

/**
 * 起一个名为 `dsh` 的假宿主进程，让 host-running 检查在 CI（没有真实 DSH）上也可复现。
 * Windows 用 cmd.exe 的副本命名为 dsh.exe（Get-Process -Name dsh 能命中）；POSIX 用 /bin/sh 的副本。
 */
async function startFakeHost() {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fakehost-'));
  const shell = process.platform === 'win32' ? process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe' : '/bin/sh';
  const exe = path.join(binDir, process.platform === 'win32' ? 'dsh.exe' : 'dsh');
  fs.copyFileSync(shell, exe);
  try {
    fs.chmodSync(exe, 0o755);
  } catch {
    /* Windows 上忽略 */
  }
  const child =
    process.platform === 'win32'
      ? spawn(exe, ['/c', 'ping', '-n', '15', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
      : spawn(exe, ['-c', 'sleep 15'], { stdio: 'ignore' });
  child.on('error', () => {});
  let detected = false;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const pids = findRunningDsh();
    if (pids.includes(String(child.pid))) {
      detected = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return {
    detected,
    pid: child.pid,
    async stop() {
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
      // Windows 上进程刚被杀掉时 exe 句柄可能还没释放：等退出 + 重试删除，避免在 TEMP 留下 dsh-fakehost-*
      const exited = new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once('exit', resolve);
      });
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
      for (let attempt = 0; attempt < 15; attempt++) {
        try {
          removeTree(binDir);
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    },
  };
}

// ================================================================ 场景 A：常规迁移
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-'));
const home = path.join(root, 'home');
// CLI 从 DSH_HOME 取家目录；核心函数还可以直接传 home，两条路都要能用
process.env.DSH_HOME = home;
const wsOld = path.join(root, '工作区 老');
const wsNew = path.join(root, '工作区 新');
const wsOther = path.join(root, '别的 工作区');
for (const dir of [wsOld, wsOther]) fs.mkdirSync(dir, { recursive: true });

const followId = 'session-11111111-1111-4111-8111-111111111111';
const driftId = 'session-22222222-2222-4222-8222-222222222222';

writeStoreFile(home, [
  { path: wsOld, title: 'main', sessionIds: [followId, driftId] },
  { path: wsOther, title: 'other', sessionIds: [] },
]);
const follow = makeSession(home, wsOld, followId, { sidecar: true, cache: true });
const drift = makeSession(home, wsOther, driftId);
// 子 agent 会话：裸 UUID、不登记工作区、cwd 与父会话相同（DSH 0.2.2-rc.3 的形态）
const childId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const child = makeSession(home, wsOld, childId, { extra: { origin: 'subagent', parentSession: followId, delegationDepth: 1 } });
const followEvents = JSON.stringify(readSessionLog(follow.file).events);

// 用户在资源管理器里把目录改了名：旧路径已经不存在，旁挂文件跟着目录一起过去了
fs.renameSync(wsOld, wsNew);

// ---- A1: dry-run
const dry = runJson(['workspace-move', wsOld, '--to', wsNew, '--json']);
check('dry-run 退出码 0', dry.exitCode === 0, String(dry.exitCode));
check('dry-run 标记了 dryRun', dry.json?.dryRun === true);
check('dry-run 计划里有工作区路径变更', (dry.json?.changes ?? []).some((c) => c.kind === 'workspace-path'));
check('dry-run 计划了父会话 + 子会话', (dry.json?.sessions ?? []).length === 2, JSON.stringify(dry.json?.sessions));
check('dry-run 给出了「不跟随」警告', (dry.json?.warnings ?? []).some((line) => line.includes('不跟随')), (dry.json?.warnings ?? []).join(' / '));
check('dry-run 没动磁盘', fs.existsSync(follow.file) && !fs.existsSync(path.join(home, 'sessions', projectKey(wsNew), followId)));

// ---- A2: 真迁移
const applied = runJson(['workspace-move', wsOld, '--to', wsNew, '--apply', '--json']);
check('apply 退出码 0', applied.exitCode === 0, String(applied.exitCode));

const store = JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'));
const record = store.tables.workspaces['ws-0'];
check('登记路径换成新路径', record.path === wsNew, record.path);
check('标题保持不动', record.title === 'main', record.title);
check('updatedAt 是合法时间', !Number.isNaN(Date.parse(record.updatedAt)));
check('sessionIds 没变', record.sessionIds.length === 2, JSON.stringify(record.sessionIds));
check('workspace.json 通过自检', validateStore(store).length === 0, validateStore(store).join(' / '));

const newFile = path.join(home, 'sessions', projectKey(wsNew), followId, 'session.v4.jsonl.zstd');
check('跟随的会话搬到新项目目录', fs.existsSync(newFile), newFile);
check('旧项目目录里的会话已消失', !fs.existsSync(follow.file));
if (fs.existsSync(newFile)) {
  const log = readSessionLog(newFile);
  check('跟随的会话 cwd 已更新', log.header.cwd === wsNew, String(log.header.cwd));
  check('跟随的会话事件未改写', JSON.stringify(log.events) === followEvents);
  check('目录名与 header.cwd 自洽', path.dirname(newFile) === path.join(home, 'sessions', projectKey(log.header.cwd), followId));
}
check('旁挂文件跟着搬家', fs.existsSync(path.join(sidecarDirFor(wsNew, followId), 'transcript.md')));
check('投影缓存默认保留', fs.existsSync(cacheFileFor(dshPaths(home), followId)));
check('旧项目目录已清理', !fs.existsSync(path.join(home, 'sessions', projectKey(wsOld))));

check('不跟随的会话原地不动', fs.existsSync(drift.file));
check('不跟随的会话 cwd 未改', readSessionLog(drift.file).header.cwd === wsOther);

// doctor 应该把「登记在这儿、cwd 在别处」揪出来：DSH 会这种会话从列表里过滤掉
const doc = runJson(['doctor', '--json']);
const driftItems = (doc.json?.results ?? []).filter((item) => item.name.startsWith('归属与 cwd 一致'));
check('doctor 单列出 cwd 与登记不符的会话', driftItems.length === 2, JSON.stringify(driftItems.map((i) => i.name)));
check('doctor 把它判为异常', driftItems.some((item) => !item.ok && item.name.includes(driftId.slice(0, 12))), JSON.stringify(driftItems));

// ---- A2b: 子会话（裸 UUID、不登记工作区）应该跟着父会话一起走，也不该被当成「未登记」
check('子会话跟着父会话迁到新目录', fs.existsSync(path.join(home, 'sessions', projectKey(wsNew), childId, 'session.v4.jsonl.zstd')));
check('子会话的 cwd 也更新了', readSessionLog(path.join(home, 'sessions', projectKey(wsNew), childId, 'session.v4.jsonl.zstd')).header.cwd === wsNew);
const doc2 = runJson(['doctor', '--json']);
const itemOf = (name) => (doc2.json?.results ?? []).find((item) => item.name === name);
check('doctor 统计到会话总数含子会话', /子会话 1 个/.test(itemOf('会话总数')?.detail ?? ''), itemOf('会话总数')?.detail);
check('子会话不算「未登记」', itemOf('登记与磁盘一致')?.ok === true, itemOf('登记与磁盘一致')?.detail);
check('子会话的父会话检查通过', itemOf('子会话的父会话都在')?.ok === true, itemOf('子会话的父会话都在')?.detail);

// ---- A3: 目标路径被别的工作区占用 → 拒绝
let claimed = null;
try {
  planWorkspaceMove({ home, workspace: wsNew, to: wsOther });
} catch (error) {
  claimed = error;
}
check('目标被占用时拒绝', claimed instanceof CoreError, claimed ? claimed.message : '没有报错');

// ---- A4: 目标目录不存在 → 拒绝并提示
let missing = null;
try {
  planWorkspaceMove({ home, workspace: wsNew, to: path.join(root, '还没建的目录') });
} catch (error) {
  missing = error;
}
check('目标目录不存在时拒绝', missing instanceof CoreError, missing ? missing.message : '没有报错');
check('拒绝时说明不搬文件', (missing?.hints ?? []).some((line) => line.includes('不搬运')), (missing?.hints ?? []).join(' / '));

// 清理用 removeTree 而不是 fs.rmSync：路径里有中文时 rmSync 会硬崩（见 session-core 注释）
removeTree(root);

// ================================================================ 场景 B：旧项目目录里有孤儿 / 清缓存
const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-b-'));
const homeB = path.join(rootB, 'home');
const oldB = path.join(rootB, 'old');
const newB = path.join(rootB, 'new');
for (const dir of [oldB, newB]) fs.mkdirSync(dir, { recursive: true });

const keepId = 'session-33333333-3333-4333-8333-333333333333';
const strayId = 'session-44444444-4444-4444-8444-444444444444';
writeStoreFile(homeB, [{ path: oldB, title: 'b', sessionIds: [keepId] }]);
const keep = makeSession(homeB, oldB, keepId, { cache: true, sidecar: true });
const stray = makeSession(homeB, oldB, strayId);

const planB = planWorkspaceMove({ home: homeB, workspace: oldB, to: newB, clearCache: true });
check('有孤儿会话时警告', planB.warnings.some((line) => line.includes('没有登记')), planB.warnings.join(' / '));
check('计划里不删旧项目目录', planB.removeOldProject === false);
check('计划里带上了清缓存', planB.changes.some((c) => c.kind === 'cache'));

const resultB = applyWorkspaceMove(planB);
check('B 迁移成功', resultB.ok === true);
check('清缓存后投影缓存已删除', !fs.existsSync(cacheFileFor(dshPaths(homeB), keepId)));
check('B 的旁挂文件搬到了新目录', fs.existsSync(path.join(sidecarDirFor(newB, keepId), 'transcript.md')));
check('B 的旧旁挂文件已清理', !fs.existsSync(sidecarDirFor(oldB, keepId)));
check('孤儿会话留在原项目目录', fs.existsSync(stray.file), stray.file);
check('旧项目目录因为还有孤儿而保留', fs.existsSync(path.join(homeB, 'sessions', projectKey(oldB))));
check('跟随的会话已到新目录', fs.existsSync(path.join(homeB, 'sessions', projectKey(newB), keepId)) && !fs.existsSync(keep.file));

removeTree(rootB);

// ================================================================ 场景 C：--move-dir 一条命令复制目录 + 迁移 + 标题同步（默认保留旧目录）
const rootC = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-c-'));
const homeC = path.join(rootC, 'home');
const oldC = path.join(rootC, '工作区 C 旧');
const newC = path.join(rootC, '工作区 C 新');
const otherC = path.join(rootC, '别的 工作区 C');
process.env.DSH_HOME = homeC;
for (const dir of [oldC, otherC]) fs.mkdirSync(dir, { recursive: true });

const cId = 'session-55555555-5555-4555-8555-555555555555';
const cDriftId = 'session-66666666-6666-4666-8666-666666666666';
const cChildId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
writeStoreFile(homeC, [
  { path: oldC, title: 'c-old', sessionIds: [cId] },
  { path: otherC, title: 'c-other', sessionIds: [cDriftId] },
]);
const cFollow = makeSession(homeC, oldC, cId, { sidecar: true, cache: true });
const cDrift = makeSession(homeC, otherC, cDriftId);
const cChild = makeSession(homeC, oldC, cChildId, { extra: { origin: 'subagent', parentSession: cId, delegationDepth: 1 } });
// 工作区里的文件：普通文件、隐藏文件、假 .git、未跟踪文件、空目录；.dsh-imported 已由 makeSession 建好
fs.mkdirSync(path.join(oldC, 'src'), { recursive: true });
fs.writeFileSync(path.join(oldC, 'src', 'index.js'), 'export const answer = 42;\n', 'utf8');
fs.writeFileSync(path.join(oldC, '.env'), 'SECRET=1\n', 'utf8');
fs.writeFileSync(path.join(oldC, 'untracked.txt'), 'untracked\n', 'utf8');
fs.mkdirSync(path.join(oldC, '.git'), { recursive: true });
fs.writeFileSync(path.join(oldC, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8');
fs.mkdirSync(path.join(oldC, 'empty-dir'), { recursive: true });
const cOldSidecar = path.join(sidecarDirFor(oldC, cId), 'transcript.md');

// ---- C1: dry-run（--move-dir / --relocate 都只是计划，不复制不写盘）
const cDry = runJson(['workspace-move', oldC, '--to', newC, '--move-dir', '--title', '  工作区 C  ', '--json']);
check('C dry-run 退出码 0', cDry.exitCode === 0, cDry.text.slice(0, 200));
check('C dry-run 标记 dryRun', cDry.json?.dryRun === true);
check(
  'C dry-run 给出复制计划（源/目标/不存在）',
  path.resolve(cDry.json?.copy?.from ?? '') === path.resolve(oldC) &&
    path.resolve(cDry.json?.copy?.to ?? '') === path.resolve(newC) &&
    cDry.json?.copy?.targetState === 'missing' &&
    cDry.json?.copy?.targetExists === false,
  JSON.stringify(cDry.json?.copy)
);
check(
  'C dry-run 统计到文件数/字节数',
  (cDry.json?.copy?.files ?? 0) >= 5 && (cDry.json?.copy?.bytes ?? 0) > 0,
  JSON.stringify(cDry.json?.copy)
);
check('C dry-run 带的标题会 trim 并出现在计划和变更里',
  cDry.json?.title?.to === '工作区 C' &&
    cDry.json?.workspace?.newTitle === '工作区 C' &&
    (cDry.json?.changes ?? []).some((c) => c.kind === 'workspace-title' && c.to === '工作区 C'),
  JSON.stringify(cDry.json?.title)
);
check(
  'C dry-run 没复制目录、没写 workspace.json、没动会话',
  !fs.existsSync(newC) &&
    fs.existsSync(path.join(oldC, 'src', 'index.js')) &&
    fs.existsSync(cFollow.file) &&
    readStoreFile(homeC).tables.workspaces['ws-0'].path === oldC &&
    readStoreFile(homeC).tables.workspaces['ws-0'].title === 'c-old'
);
const cDryText = runJson(['workspace-move', oldC, '--to', newC, '--relocate', '--title', '工作区 C']);
check(
  'C --relocate 别名 + 文本 dry-run 展示复制计划与保留旧目录',
  cDryText.exitCode === 0 &&
    /复制工作区目录/.test(cDryText.text) &&
    /旧目录默认保留/.test(cDryText.text) &&
    /没有复制或写入任何文件/.test(cDryText.text) &&
    !fs.existsSync(newC),
  cDryText.text.slice(0, 160)
);

// ---- C2: 目标已存在且非空 → 拒绝，不覆盖、不迁移
const cNonEmpty = path.join(rootC, '目标 非空');
fs.mkdirSync(cNonEmpty, { recursive: true });
fs.writeFileSync(path.join(cNonEmpty, 'keep.txt'), 'keep-me\n', 'utf8');
const cNonEmptyRun = runJson(['workspace-move', oldC, '--to', cNonEmpty, '--move-dir', '--apply', '--json']);
check('C 目标非空时拒绝（退出码非 0）', cNonEmptyRun.exitCode !== 0, String(cNonEmptyRun.exitCode));
check('C 目标非空的报错点明非空', /非空/.test(cNonEmptyRun.text), cNonEmptyRun.text.slice(0, 240));
check(
  'C 目标非空时没覆盖也没迁移',
  fs.readFileSync(path.join(cNonEmpty, 'keep.txt'), 'utf8') === 'keep-me\n' &&
    !fs.existsSync(path.join(cNonEmpty, '.env')) &&
    fs.existsSync(cFollow.file) &&
    readStoreFile(homeC).tables.workspaces['ws-0'].path === oldC
);
const cInsideTarget = path.join(oldC, '子目录 新');
const cInside = runJson(['workspace-move', oldC, '--to', cInsideTarget, '--move-dir', '--apply', '--json']);
check(
  'C 目标路径在旧目录里面时拒绝（避免递归复制）',
  cInside.exitCode !== 0 && /里面/.test(cInside.text) && !fs.existsSync(cInsideTarget) && fs.existsSync(cFollow.file),
  cInside.text.slice(0, 200)
);

// ---- C3: 参数校验：--remove-old 必须搭配 --move-dir；--title 不能为空/缺值
const cRemoveAlone = runJson(['workspace-move', oldC, '--to', newC, '--remove-old', '--apply', '--json']);
check(
  'C --remove-old 不带 --move-dir 被拒绝',
  cRemoveAlone.exitCode !== 0 && /--remove-old/.test(cRemoveAlone.text) && !fs.existsSync(newC),
  cRemoveAlone.text.slice(0, 200)
);
const cEmptyTitle = runJson(['workspace-move', oldC, '--to', newC, '--move-dir', '--title', '', '--apply', '--json']);
check(
  'C 空标题被拒绝',
  cEmptyTitle.exitCode !== 0 && /标题不能为空/.test(cEmptyTitle.text) && !fs.existsSync(newC),
  cEmptyTitle.text.slice(0, 200)
);
const cNoTitleValue = runJson(['workspace-move', oldC, '--to', newC, '--move-dir', '--title', '--apply', '--json']);
check(
  'C --title 缺值被拒绝',
  cNoTitleValue.exitCode !== 0 && /--title/.test(cNoTitleValue.text) && !fs.existsSync(newC),
  cNoTitleValue.text.slice(0, 200)
);
const cExtraPositional = runJson(['workspace-move', oldC, '--to', newC, '--move-dir', '--apply', '--title', '工作区', 'C']);
check(
  'C 未加引号导致的多余位置参数被拒绝（避免标题被静默截断）',
  cExtraPositional.exitCode !== 0 &&
    /只接受一个工作区参数/.test(cExtraPositional.text) &&
    /引号/.test(cExtraPositional.text) &&
    !fs.existsSync(newC),
  cExtraPositional.text.slice(0, 200)
);

// ---- C4: 真执行：复制 → 状态迁移 → 标题同步 → 校验；默认保留旧目录
const cApplied = runJson([
  'workspace-move',
  oldC,
  '--to',
  newC,
  '--move-dir',
  '--apply',
  '--title',
  '工作区 C',
  '--clear-cache',
  '--json',
]);
check('C move-dir apply 退出码 0', cApplied.exitCode === 0, cApplied.text.slice(0, 500));
check(
  'C JSON 报告复制完成与文件数',
  cApplied.json?.copy?.copied === true && (cApplied.json?.copy?.files ?? 0) >= 5 && (cApplied.json?.copy?.bytes ?? 0) > 0,
  JSON.stringify(cApplied.json?.copy)
);
check(
  'C 校验通过（登记/标题/会话/header/旁挂）',
  cApplied.json?.verify?.ok === true &&
    (cApplied.json?.verify?.checks ?? []).some((c) => c.name === '工作区标题正确' && c.ok) &&
    (cApplied.json?.verify?.checks ?? []).some((c) => c.name.startsWith('header.cwd 已更新') && c.ok),
  JSON.stringify((cApplied.json?.verify?.checks ?? []).filter((c) => !c.ok))
);
check(
  'C JSON 含标题、备份与 oldRemoved=false',
  cApplied.json?.title?.to === '工作区 C' &&
    cApplied.json?.removeOld === false &&
    cApplied.json?.oldRemoved === false &&
    typeof cApplied.json?.backup === 'string' &&
    fs.existsSync(cApplied.json.backup),
  JSON.stringify({ title: cApplied.json?.title, backup: cApplied.json?.backup, oldRemoved: cApplied.json?.oldRemoved })
);
const storeC = readStoreFile(homeC);
check(
  'C 登记路径/标题更新且自检通过',
  storeC.tables.workspaces['ws-0'].path === newC &&
    storeC.tables.workspaces['ws-0'].title === '工作区 C' &&
    validateStore(storeC).length === 0,
  `${storeC.tables.workspaces['ws-0'].path} / ${storeC.tables.workspaces['ws-0'].title}`
);
const storeBytesC = fs.readFileSync(path.join(homeC, 'storages', 'workspace.json'));
check('C workspace.json 是 UTF-8 无 BOM', !storeBytesC.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
check(
  'C 全量复制：普通/隐藏/.git/未跟踪/空目录/旁挂都到了新路径',
  ['src/index.js', '.env', 'untracked.txt', '.git/config', '.dsh-imported/' + cId + '/transcript.md'].every((rel) =>
    fs.existsSync(path.join(newC, rel))
  ) && fs.statSync(path.join(newC, 'empty-dir')).isDirectory(),
  fs.readdirSync(newC).join(',')
);
check(
  'C 复制内容与源一致',
  fs.readFileSync(path.join(newC, 'src', 'index.js'), 'utf8') === 'export const answer = 42;\n' &&
    fs.readFileSync(path.join(newC, '.git', 'config'), 'utf8') === '[core]\n\trepositoryformatversion = 0\n' &&
    fs.readFileSync(path.join(newC, '.dsh-imported', cId, 'transcript.md'), 'utf8') === fs.readFileSync(cOldSidecar, 'utf8')
);
check(
  'C 默认保留旧目录与旧旁挂（兜底副本）',
  fs.existsSync(path.join(oldC, 'src', 'index.js')) &&
    fs.existsSync(path.join(oldC, '.git', 'config')) &&
    fs.existsSync(cOldSidecar)
);
const cNewFile = path.join(homeC, 'sessions', projectKey(newC), cId, 'session.v4.jsonl.zstd');
check('C 会话搬到新项目目录、旧目录清空', fs.existsSync(cNewFile) && !fs.existsSync(cFollow.file));
check('C header.cwd 是新路径', fs.existsSync(cNewFile) && readSessionLog(cNewFile).header.cwd === newC);
check(
  'C 子会话跟着走且 cwd 更新',
  readSessionLog(path.join(homeC, 'sessions', projectKey(newC), cChildId, 'session.v4.jsonl.zstd')).header.cwd === newC
);
check('C 旁挂文件在新路径存在', fs.existsSync(path.join(sidecarDirFor(newC, cId), 'transcript.md')));
check('C --clear-cache 生效', !fs.existsSync(cacheFileFor(dshPaths(homeC), cId)));
check('C 不跟随的会话原地不动', fs.existsSync(cDrift.file) && readSessionLog(cDrift.file).header.cwd === otherC);
const cDoc = runJson(['doctor', '--json']);
const cDocPathItems = (cDoc.json?.results ?? []).filter((item) => /^(header\.cwd|项目目录与 cwd|归属与 cwd 一致)/.test(item.name));
check(
  'C 迁移后 doctor 路径类检查全部通过',
  cDocPathItems.length >= 4 && cDocPathItems.every((item) => item.ok),
  cDocPathItems.filter((item) => !item.ok).map((item) => `${item.name}: ${item.detail}`).join(' / ')
);
removeTree(rootC);

// ================================================================ 场景 D：--remove-old 只在校验通过后删除旧目录
const rootD = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-d-'));
const homeD = path.join(rootD, 'home');
const oldD = path.join(rootD, '工作区 D 旧');
const newD = path.join(rootD, '工作区 D 新');
process.env.DSH_HOME = homeD;
// 目标目录已存在但为空：允许复制；dry-run 应标明 targetState=empty
fs.mkdirSync(newD, { recursive: true });
fs.mkdirSync(oldD, { recursive: true });
const dId = 'session-77777777-7777-4777-8777-777777777777';
writeStoreFile(homeD, [{ path: oldD, title: 'd-old', sessionIds: [dId] }]);
const dFollow = makeSession(homeD, oldD, dId, { sidecar: true, cache: true });
fs.writeFileSync(path.join(oldD, 'README.md'), '# D\n', 'utf8');
fs.mkdirSync(path.join(oldD, '.git'), { recursive: true });
fs.writeFileSync(path.join(oldD, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');

const dDry = runJson(['workspace-move', oldD, '--to', newD, '--move-dir', '--remove-old', '--json']);
check(
  'D dry-run 标明 removeOld 且没删旧目录/没建新目录',
  dDry.exitCode === 0 &&
    dDry.json?.removeOld === true &&
    dDry.json?.copy?.targetState === 'empty' &&
    dDry.json?.copy?.targetExists === true &&
    fs.readdirSync(newD).length === 0 &&
    fs.existsSync(oldD),
  dDry.text.slice(0, 200)
);
const dApplied = runJson(['workspace-move', oldD, '--to', newD, '--move-dir', '--apply', '--remove-old', '--json']);
check('D --remove-old apply 退出码 0', dApplied.exitCode === 0, dApplied.text.slice(0, 500));
check('D 报告 oldRemoved=true 且校验通过', dApplied.json?.oldRemoved === true && dApplied.json?.verify?.ok === true);
check(
  'D 新目录文件齐全、旧目录已删除',
  fs.existsSync(path.join(newD, 'README.md')) &&
    fs.existsSync(path.join(newD, '.git', 'HEAD')) &&
    fs.existsSync(path.join(sidecarDirFor(newD, dId), 'transcript.md')) &&
    !fs.existsSync(oldD) &&
    !fs.existsSync(dFollow.file)
);
const storeD = readStoreFile(homeD);
check(
  'D 登记路径更新、标题保持、会话已迁移',
  storeD.tables.workspaces['ws-0'].path === newD &&
    storeD.tables.workspaces['ws-0'].title === 'd-old' &&
    validateStore(storeD).length === 0 &&
    readSessionLog(path.join(homeD, 'sessions', projectKey(newD), dId, 'session.v4.jsonl.zstd')).header.cwd === newD
);
removeTree(rootD);

// ================================================================ 场景 E：Junction/重解析点与旧目录缺失的拒绝
const rootE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-e-'));
const homeE = path.join(rootE, 'home');
const junctionTarget = path.join(rootE, '链接目标 旧');
const junctionOld = path.join(rootE, '工作区 E 旧');
const newE = path.join(rootE, '工作区 E 新');
const missingOldE = path.join(rootE, '不存在的旧目录');
const existingNewE = path.join(rootE, '已存在的新目录');
process.env.DSH_HOME = homeE;
for (const dir of [junctionTarget, existingNewE]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(junctionTarget, 'data.txt'), 'junction-target-data\n', 'utf8');
fs.symlinkSync(junctionTarget, junctionOld, process.platform === 'win32' ? 'junction' : 'dir');
const eId = 'session-88888888-8888-4888-8888-888888888888';
writeStoreFile(homeE, [
  { path: junctionOld, title: 'e-junction', sessionIds: [eId] },
  { path: missingOldE, title: 'e-missing', sessionIds: [] },
]);
const eSession = makeSession(homeE, junctionOld, eId);

const eJunction = runJson([
  'workspace-move',
  junctionOld,
  '--to',
  newE,
  '--move-dir',
  '--apply',
  '--remove-old',
  '--json',
]);
check(
  'E 旧路径是 Junction 时拒绝 --move-dir（退出码非 0）',
  eJunction.exitCode !== 0 && /Junction|重解析点|符号链接/.test(eJunction.text),
  eJunction.text.slice(0, 260)
);
check(
  'E 拒绝后没有复制新目录、没删 Junction/目标、DSH 状态未改',
  !fs.existsSync(newE) &&
    fs.existsSync(junctionOld) &&
    fs.readFileSync(path.join(junctionTarget, 'data.txt'), 'utf8') === 'junction-target-data\n' &&
    fs.existsSync(eSession.file) &&
    readStoreFile(homeE).tables.workspaces['ws-0'].path === junctionOld
);
const eMissing = runJson(['workspace-move', missingOldE, '--to', existingNewE, '--move-dir', '--apply', '--json']);
check(
  'E 旧目录不存在时 --move-dir 拒绝并提示去掉 --move-dir',
  eMissing.exitCode !== 0 &&
    /旧工作区目录不存在/.test(eMissing.text) &&
    /去掉 --move-dir/.test(eMissing.text) &&
    fs.readdirSync(existingNewE).length === 0 &&
    readStoreFile(homeE).tables.workspaces['ws-1'].path === missingOldE,
  eMissing.text.slice(0, 260)
);
removeTree(rootE);

// ================================================================ 场景 F：手工复制目录后用 --title 同步标题（不带 --move-dir）
const rootF = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-f-'));
const homeF = path.join(rootF, 'home');
const oldF = path.join(rootF, '工作区 F 旧');
const newF = path.join(rootF, '工作区 F 新');
process.env.DSH_HOME = homeF;
fs.mkdirSync(oldF, { recursive: true });
const fId = 'session-99999999-9999-4999-8999-999999999999';
writeStoreFile(homeF, [{ path: oldF, title: 'f-old', sessionIds: [fId] }]);
const fFollow = makeSession(homeF, oldF, fId, { sidecar: true, cache: true });
fs.writeFileSync(path.join(oldF, 'app.txt'), 'v1\n', 'utf8');
// 用户按手工流程先把目录复制到新路径（含 .dsh-imported），保留旧目录
copyTree(oldF, newF);

const fTitleDry = runJson(['workspace-move', oldF, '--to', newF, '--title', '  工作区 F  ', '--json']);
check(
  'F 不带 --move-dir 的 --title dry-run 展示计划标题且不写盘',
  fTitleDry.exitCode === 0 &&
    fTitleDry.json?.title?.to === '工作区 F' &&
    (fTitleDry.json?.changes ?? []).some((c) => c.kind === 'workspace-title') &&
    readStoreFile(homeF).tables.workspaces['ws-0'].title === 'f-old' &&
    fs.existsSync(fFollow.file),
  JSON.stringify({ title: fTitleDry.json?.title, changes: fTitleDry.json?.changes?.map((c) => c.kind) })
);
const fApplied = runJson(['workspace-move', oldF, '--to', newF, '--apply', '--title', '  工作区 F  ', '--json']);
check('F 手工复制 + 标题同步 apply 退出码 0', fApplied.exitCode === 0, fApplied.text.slice(0, 500));
const storeF = readStoreFile(homeF);
check(
  'F 登记路径与标题一起更新（trim 后）、无 BOM、有备份',
  storeF.tables.workspaces['ws-0'].path === newF &&
    storeF.tables.workspaces['ws-0'].title === '工作区 F' &&
    validateStore(storeF).length === 0 &&
    !fs.readFileSync(path.join(homeF, 'storages', 'workspace.json')).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) &&
    fs.existsSync(fApplied.json?.backup ?? '')
);
check(
  'F 标题变更记入 applied/changes 且 verify.ok',
  (fApplied.json?.changes ?? []).some((c) => c.kind === 'workspace-title' && c.to === '工作区 F') &&
    (fApplied.json?.applied ?? []).some((c) => c.kind === 'workspace-title') &&
    fApplied.json?.verify?.ok === true &&
    fApplied.json?.oldRemoved === false,
  JSON.stringify({ verify: fApplied.json?.verify?.ok, applied: fApplied.json?.applied?.map((c) => c.kind) })
);
check(
  'F 新路径已有旁挂时保留新路径那份并给出提示，会话迁到新目录',
  fs.existsSync(path.join(sidecarDirFor(newF, fId), 'transcript.md')) &&
    fs.existsSync(path.join(sidecarDirFor(oldF, fId), 'transcript.md')) &&
    fs.existsSync(path.join(homeF, 'sessions', projectKey(newF), fId, 'session.v4.jsonl.zstd')) &&
    !fs.existsSync(fFollow.file) &&
    (fApplied.json?.warnings ?? []).some((line) => line.includes('旁挂目录在新路径已存在')),
  (fApplied.json?.warnings ?? []).join(' / ')
);
check('F 旧目录保留、旧项目目录清理', fs.existsSync(path.join(oldF, 'app.txt')) && !fs.existsSync(path.join(homeF, 'sessions', projectKey(oldF))));
removeTree(rootF);

// ================================================================ 场景 H：文本模式（非 --json）的完整成功输出
const rootH = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-h-'));
const homeH = path.join(rootH, 'home');
const oldH = path.join(rootH, '工作区 H 旧');
const newH = path.join(rootH, '工作区 H 新');
process.env.DSH_HOME = homeH;
fs.mkdirSync(oldH, { recursive: true });
const hId = 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
writeStoreFile(homeH, [{ path: oldH, title: 'h-old', sessionIds: [hId] }]);
makeSession(homeH, oldH, hId, { sidecar: true, cache: true });
fs.writeFileSync(path.join(oldH, 'notes.md'), '# H\n', 'utf8');
const hText = runJson(['workspace-move', oldH, '--to', newH, '--move-dir', '--apply', '--title', 'H 新标题', '--remove-old']);
check(
  'H 文本模式成功输出包含复制/迁移/标题/校验/删旧目录/重启提示',
  hText.exitCode === 0 &&
    hText.json === null &&
    /已复制工作区目录/.test(hText.text) &&
    /工作区路径已迁移/.test(hText.text) &&
    /工作区标题已同步：h-old → H 新标题/.test(hText.text) &&
    /校验通过/.test(hText.text) &&
    /已删除旧目录/.test(hText.text) &&
    /重启 DeepSeek Harness 后生效/.test(hText.text),
  hText.text.replace(/\s+/g, ' ').slice(0, 320)
);
check(
  'H 文本模式执行结果正确',
  fs.existsSync(path.join(newH, 'notes.md')) &&
    fs.existsSync(path.join(sidecarDirFor(newH, hId), 'transcript.md')) &&
    !fs.existsSync(oldH) &&
    readStoreFile(homeH).tables.workspaces['ws-0'].title === 'H 新标题'
);
removeTree(rootH);

// ================================================================ 场景 I：复制成功后状态迁移失败 → 保留副本/备份并给出恢复路径
const rootI = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-move-i-'));
const homeI = path.join(rootI, 'home');
const oldI = path.join(rootI, '工作区 I 旧');
const newI = path.join(rootI, '工作区 I 新');
process.env.DSH_HOME = homeI;
fs.mkdirSync(oldI, { recursive: true });
const iId = 'session-dddddddd-dddd-4ddd-8ddd-dddddddddddd';
writeStoreFile(homeI, [{ path: oldI, title: 'i-old', sessionIds: [iId] }]);
makeSession(homeI, oldI, iId, { sidecar: true, cache: true });
fs.writeFileSync(path.join(oldI, 'work.txt'), 'i-work\n', 'utf8');
const iStoragesDir = path.join(homeI, 'storages');
const iStorePath = path.join(iStoragesDir, 'workspace.json');
const iTempBlocker = path.join(iStoragesDir, `workspace.json.tmp-${process.pid}`);
let iLocked = null;
try {
  // 模拟「复制已成功、写 workspace.json 失败」：
  // Windows 用只读文件让 rename 失败（还能验证失败后清理 .tmp-*）；POSIX 在 rm 临时路径上放目录，让写临时文件失败。
  if (process.platform === 'win32') {
    fs.chmodSync(iStorePath, 0o444);
    iLocked = 'file';
  } else {
    fs.mkdirSync(iTempBlocker, { recursive: true });
    iLocked = 'tempdir';
  }
  const iFail = runJson([
    'workspace-move',
    oldI,
    '--to',
    newI,
    '--move-dir',
    '--apply',
    '--title',
    'I 新标题',
    '--json',
  ]);
  check(
    'I 复制成功后状态迁移失败：退出码非 0、stage=state-apply、copy.copied=true',
    iFail.exitCode !== 0 && iFail.json?.ok === false && iFail.json?.stage === 'state-apply' && iFail.json?.copy?.copied === true,
    `${iFail.exitCode} / ${iFail.json?.stage} / ${iFail.json?.copy?.copied}`
  );
  check(
    'I 失败后保留复制好的新目录、旧目录、旁挂副本与备份，并给出恢复命令',
    fs.readFileSync(path.join(newI, 'work.txt'), 'utf8') === 'i-work\n' &&
      fs.readFileSync(path.join(oldI, 'work.txt'), 'utf8') === 'i-work\n' &&
      fs.existsSync(path.join(sidecarDirFor(newI, iId), 'transcript.md')) &&
      fs.existsSync(path.join(sidecarDirFor(oldI, iId), 'transcript.md')) &&
      fs.readdirSync(iStoragesDir).some((name) => name.startsWith('workspace.json.bak-')) &&
      (iFail.json?.recovery ?? []).some((line) => line.includes('不要带 --move-dir')) &&
      (iFail.json?.recovery ?? []).some((line) => line.includes('bak-')) &&
      fs
        .readdirSync(iStoragesDir)
        .filter((name) => name.includes('.tmp-'))
        .every((name) => name === path.basename(iTempBlocker)),
    JSON.stringify({ recovery: iFail.json?.recovery, storages: fs.readdirSync(iStoragesDir) })
  );
  check(
    'I 失败时旧目录没被删、旧项目目录还在、登记仍是旧路径',
    fs.existsSync(path.join(oldI, 'work.txt')) &&
      fs.existsSync(path.join(homeI, 'sessions', projectKey(oldI))) &&
      readStoreFile(homeI).tables.workspaces['ws-0'].path === oldI &&
      readStoreFile(homeI).tables.workspaces['ws-0'].title === 'i-old'
  );
  // 修复写盘阻塞后，按恢复命令去掉 --move-dir 重跑（会话/标题已半迁移，重跑应能收敛并通过校验）
  if (iLocked === 'file') fs.chmodSync(iStorePath, 0o666);
  if (iLocked === 'tempdir') removeTree(iTempBlocker);
  iLocked = null;
  const iRecover = runJson(['workspace-move', oldI, '--to', newI, '--apply', '--title', 'I 新标题', '--json']);
  const storeI = readStoreFile(homeI);
  check(
    'I 去掉 --move-dir 重跑即可恢复（校验通过、登记/标题/会话收敛）',
    iRecover.exitCode === 0 &&
      iRecover.json?.verify?.ok === true &&
      storeI.tables.workspaces['ws-0'].path === newI &&
      storeI.tables.workspaces['ws-0'].title === 'I 新标题' &&
      readSessionLog(path.join(homeI, 'sessions', projectKey(newI), iId, 'session.v4.jsonl.zstd')).header.cwd === newI,
    iRecover.text.slice(0, 400)
  );
  check(
    'I 恢复后旧目录仍保留（旧项目目录已清理）',
    fs.existsSync(path.join(oldI, 'work.txt')) && !fs.existsSync(path.join(homeI, 'sessions', projectKey(oldI)))
  );
  check(
    'I 恢复后没有残留 .tmp-*，且失败与恢复各自留下备份（至少 2 份 bak-*）',
    fs.readdirSync(iStoragesDir).filter((name) => name.includes('.tmp-')).length === 0 &&
      fs.readdirSync(iStoragesDir).filter((name) => name.startsWith('workspace.json.bak-')).length >= 2,
    fs.readdirSync(iStoragesDir).join(', ')
  );
  // 同一秒重复写盘不能覆盖上一份备份（例如失败后立刻重试）
  const firstBackup = writeStore(dshPaths(homeI), storeI, '20260101000000');
  const secondBackup = writeStore(dshPaths(homeI), storeI, '20260101000000');
  check(
    'I 同一秒重复写入不会覆盖已有备份（自动加序号）',
    firstBackup.endsWith('workspace.json.bak-20260101000000') &&
      secondBackup.endsWith('workspace.json.bak-20260101000000-2') &&
      fs.existsSync(firstBackup) &&
      fs.existsSync(secondBackup),
    `${path.basename(firstBackup)} / ${path.basename(secondBackup)}`
  );
} finally {
  if (iLocked === 'file') {
    try {
      fs.chmodSync(iStorePath, 0o666);
    } catch {
      /* 忽略 */
    }
  }
  if (iLocked === 'tempdir') {
    try {
      removeTree(iTempBlocker);
    } catch {
      /* 忽略 */
    }
  }
  removeTree(rootI);
}

// ================================================================ 场景 G：DSH 运行中 --apply 在复制/删除之前被拒绝（host-running）
// 真实 DSH 可能正好在跑（本机），CI 没有；用假 dsh 进程保证可复现。
// DSH_HOME 必须放在 os.tmpdir() 之外，host 探测才会启用（临时 DSH_HOME 是测试豁免）。
const repoRoot = path.resolve(import.meta.dirname, '..');
const rootG = fs.mkdtempSync(path.join(repoRoot, '.tmp-host-running-'));
const homeG = path.join(rootG, 'home');
const oldG = path.join(rootG, '工作区 G 旧');
const newG = path.join(rootG, '工作区 G 新');
const newG2 = path.join(rootG, '工作区 G 新2');
const newG3 = path.join(rootG, '工作区 G 新3');
process.env.DSH_HOME = homeG;
for (const dir of [oldG, newG2, newG3]) fs.mkdirSync(dir, { recursive: true });
const gId = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
writeStoreFile(homeG, [{ path: oldG, title: 'g-old', sessionIds: [gId] }]);
const gFollow = makeSession(homeG, oldG, gId, { sidecar: true, cache: true });
fs.writeFileSync(path.join(oldG, 'code.txt'), 'g\n', 'utf8');

const fakeHost = await startFakeHost();
try {
  const gMoveDir = runJson([
    'workspace-move',
    oldG,
    '--to',
    newG,
    '--move-dir',
    '--apply',
    '--remove-old',
    '--title',
    'G 新标题',
    '--json',
  ]);
  check('G 测试用假 DSH 进程可被探测到', fakeHost.detected === true, `pid ${fakeHost.pid}`);
  check(
    'G DSH 运行中 --move-dir --apply 被 host-running 拒绝',
    gMoveDir.exitCode !== 0 && /正在运行|host-running/.test(gMoveDir.text),
    gMoveDir.text.slice(0, 300)
  );
  check(
    'G 拒绝发生在复制/删除之前：没建目标、没删旧目录、没改登记/标题/会话',
    !fs.existsSync(newG) &&
      fs.existsSync(path.join(oldG, 'code.txt')) &&
      fs.existsSync(gFollow.file) &&
      fs.existsSync(path.join(sidecarDirFor(oldG, gId), 'transcript.md')) &&
      readStoreFile(homeG).tables.workspaces['ws-0'].path === oldG &&
      readStoreFile(homeG).tables.workspaces['ws-0'].title === 'g-old'
  );
  check(
    'G --json 下 host-running 是结构化错误',
    gMoveDir.json?.ok === false && gMoveDir.json?.stage === 'host-running',
    JSON.stringify({ ok: gMoveDir.json?.ok, stage: gMoveDir.json?.stage })
  );
  const gPlain = runJson(['workspace-move', oldG, '--to', newG2, '--apply', '--title', 'G2', '--json']);
  check(
    'G 普通 workspace-move --apply 也被 host-running 拒绝且不动状态',
    gPlain.exitCode !== 0 &&
      /正在运行|host-running/.test(gPlain.text) &&
      readStoreFile(homeG).tables.workspaces['ws-0'].path === oldG &&
      readStoreFile(homeG).tables.workspaces['ws-0'].title === 'g-old' &&
      fs.existsSync(gFollow.file),
    gPlain.text.slice(0, 300)
  );
  const gPlainText = runJson(['workspace-move', oldG, '--to', newG3, '--apply']);
  check(
    'G 普通 --apply 文本模式报告失败阶段与恢复建议，且不动状态',
    gPlainText.exitCode !== 0 &&
      gPlainText.json === null &&
      /迁移失败（state-apply）/.test(gPlainText.text) &&
      /检测到 DeepSeek Harness 正在运行/.test(gPlainText.text) &&
      /恢复建议 \/ recovery/.test(gPlainText.text) &&
      /旧目录没有被删除/.test(gPlainText.text) &&
      readStoreFile(homeG).tables.workspaces['ws-0'].path === oldG &&
      fs.existsSync(gFollow.file),
    gPlainText.text.replace(/\s+/g, ' ').slice(0, 300)
  );
} finally {
  await fakeHost.stop();
  removeTree(rootG);
}

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
