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
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CoreError,
  applyWorkspaceMove,
  cacheFileFor,
  dshPaths,
  planWorkspaceMove,
  projectKey,
  readSessionLog,
  removeTree,
  sidecarDirFor,
  validateStore,
  writeSessionLog,
} from '../session-core.mjs';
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

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
