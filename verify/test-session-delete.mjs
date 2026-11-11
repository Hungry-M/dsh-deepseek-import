#!/usr/bin/env node
/**
 * test-session-delete.mjs — 「永久删除」端到端：四份状态一起清，删不动就整单不动
 *
 * 删除是本工具唯一不可逆的操作，所以这条测试盯的是「删干净」和「不许删一半」：
 *   1. dry-run 只列计划，磁盘一个字节都不动
 *   2. --apply 之后：会话目录、旁挂文件、投影缓存、sessionIds 登记、归档/置顶残留全部消失
 *   3. 其它会话不受牵连，workspace.json 仍通过自检，并且留下了 .bak 备份
 *   4. 找不到的 id 只算警告，不误伤别的东西
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  cacheFileFor,
  dshPaths,
  projectKey,
  removeTree,
  sidecarDirFor,
  validateStore,
  writeSessionLog,
} from '../session-core.mjs';
import { runCli } from '../dsh-session.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-delete-'));
const home = path.join(root, 'home');
const wsA = path.join(root, '工作区 A');
const wsB = path.join(root, '工作区 B');
for (const dir of [wsA, wsB]) fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
process.env.DSH_HOME = home;

const targetId = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherId = 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const stamp = new Date().toISOString();
fs.writeFileSync(
  path.join(home, 'storages', 'workspace.json'),
  JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      defaultWorkspaceId: 'ws-a',
      workspaceIds: ['ws-a', 'ws-b'],
      archivedSessionIds: [targetId],
      pinnedSessionIds: [targetId],
    },
    tables: {
      workspaces: {
        'ws-a': { path: wsA, title: 'workspace-a', sessionIds: [targetId, otherId], createdAt: stamp, updatedAt: stamp },
        'ws-b': { path: wsB, title: 'workspace-b', sessionIds: [], createdAt: stamp, updatedAt: stamp },
      },
    },
  }),
  'utf8'
);

function makeSession(cwd, id) {
  const dir = path.join(home, 'sessions', projectKey(cwd), id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const header = { type: 'session', version: 4, id, createdAt: Date.now(), cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' };
  const events = [
    {
      type: 'system/message',
      seq: 0,
      time: Date.now(),
      data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: '导入说明' }], source: { kind: 'system-prompt' }, id: `${id}-sys` } },
      surfaceOp: 'append',
    },
    {
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '你好' }], id: `${id}-u` } },
      surfaceOp: 'append',
    },
  ];
  writeSessionLog(file, header, events);
  return { dir, file };
}

const target = makeSession(wsA, targetId);
const other = makeSession(wsA, otherId);

// 旁挂文件 + 投影缓存
const sidecar = sidecarDirFor(wsA, targetId);
fs.mkdirSync(sidecar, { recursive: true });
fs.writeFileSync(path.join(sidecar, 'thinking.md'), '# 思考\n', 'utf8');
const cache = cacheFileFor(dshPaths(home), targetId);
fs.mkdirSync(path.dirname(cache), { recursive: true });
fs.writeFileSync(cache, JSON.stringify({ version: 7, identity: {}, rows: {} }), 'utf8');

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

const readStore = () => JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'));

// ---- 1) dry-run
const dry = runJson(['delete', targetId.slice(8, 16), '--json']);
const kinds = new Set((dry.json?.changes ?? []).map((change) => change.kind));
check('dry-run 退出码 0', dry.exitCode === 0, String(dry.exitCode));
check('dry-run 标记了 dryRun', dry.json?.dryRun === true);
check('计划里有删除会话目录', kinds.has('delete-session-dir'));
check('计划里有删除旁挂文件', kinds.has('delete-sidecar'));
check('计划里有删除投影缓存', kinds.has('delete-cache'));
check('计划里有取消登记', kinds.has('unregister'));
check('计划里有移出归档', kinds.has('unarchive'));
check('计划里有取消置顶', kinds.has('unpin'));
check('dry-run 没动磁盘', fs.existsSync(target.file) && fs.existsSync(sidecar) && fs.existsSync(cache));

// ---- 2) 真删（两个会话 + 一个不存在的 id）
const applied = runJson(['delete', targetId.slice(8, 16), otherId.slice(8, 16), '--apply', '--json']);
check('apply 退出码 0', applied.exitCode === 0, String(applied.exitCode));

check('会话目录已删', !fs.existsSync(target.dir) && !fs.existsSync(target.file));
check('旁挂文件已删', !fs.existsSync(sidecar));
check('投影缓存已删', !fs.existsSync(cache));
check('另一个会话也删掉了', !fs.existsSync(other.dir));

const store = readStore();
check('sessionIds 已清空', store.tables.workspaces['ws-a'].sessionIds.length === 0, JSON.stringify(store.tables.workspaces['ws-a'].sessionIds));
check('归档残留已清', store.global.archivedSessionIds.length === 0, JSON.stringify(store.global.archivedSessionIds));
check('置顶残留已清', store.global.pinnedSessionIds.length === 0, JSON.stringify(store.global.pinnedSessionIds));
check('workspace.json 通过自检', validateStore(store).length === 0, validateStore(store).join(' / '));

const backups = fs.readdirSync(path.join(home, 'storages')).filter((name) => name.startsWith('workspace.json.bak-'));
check('留下了 workspace.json 备份', backups.length === 1, backups.join(', '));

// ---- 3) 找不到的 id：非零退出，但不碰别的东西
const missing = runJson(['delete', 'nosuchsession', '--json']);
check('找不到的 id 退出码 1', missing.exitCode === 1, String(missing.exitCode));
check('找不到时说明原因', (missing.json?.warnings ?? []).some((line) => line.includes('找不到会话')), (missing.json?.warnings ?? []).join(' / '));

// ---- 4) 父子会话：DSH 0.2.2-rc.3 起子 agent 会话用裸 UUID、不登记工作区，但不该被无脑删
const parentId = 'session-dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const childId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const parent = { dir: path.join(home, 'sessions', projectKey(wsA), parentId), id: parentId };
const child = { dir: path.join(home, 'sessions', projectKey(wsA), childId), id: childId };
for (const item of [parent, child]) {
  fs.mkdirSync(item.dir, { recursive: true });
  writeSessionLog(
    path.join(item.dir, 'session.v4.jsonl.zstd'),
    {
      type: 'session',
      version: 4,
      id: item.id,
      createdAt: Date.now(),
      cwd: wsA,
      isSeeded: false,
      delegationDepth: item.id === childId ? 1 : 0,
      agentPreset: 'standard',
      ...(item.id === childId ? { origin: 'subagent', parentSession: parentId } : {}),
    },
    [
      {
        type: 'system/message',
        seq: 0,
        time: Date.now(),
        data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' }, id: `${item.id}-sys` } },
        surfaceOp: 'append',
      },
    ]
  );
}

const delParent = runJson(['delete', parentId, '--json']);
check('删父会话时提示子会话', (delParent.json?.warnings ?? []).some((line) => line.includes('子会话')), (delParent.json?.warnings ?? []).join(' / '));
check('子会话没被登记也能被识别', (delParent.json?.sessions ?? []).includes(parentId), JSON.stringify(delParent.json?.sessions));

const delChild = runJson(['delete', childId.slice(0, 8), '--json']);
check('删子会话时提示它是子会话', (delChild.json?.warnings ?? []).some((line) => line.includes('是子会话')), (delChild.json?.warnings ?? []).join(' / '));
check('裸 UUID 会话能被前缀解析', (delChild.json?.sessions ?? []).includes(childId), JSON.stringify(delChild.json?.sessions));
check('父子会话都还在磁盘上（dry-run）', fs.existsSync(parent.dir) && fs.existsSync(child.dir));

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}

// 清理用 removeTree 而不是 fs.rmSync：工作区路径带中文时 rmSync 会硬崩（见 session-core 注释）
removeTree(root);

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
