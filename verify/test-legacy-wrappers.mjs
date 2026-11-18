#!/usr/bin/env node
/**
 * test-legacy-wrappers.mjs — 旧的三个脚本仍然能跑（README 这么写着，就要有东西守着）
 *
 * 0.4.0 把 move/remove/repair 的逻辑搬进 session-core.mjs，三个脚本变成薄封装。
 * 它们与 `dsh-session` 的唯一区别是**默认直接写盘**（历史行为），所以这里按子进程真正跑一遍，
 * 只校验磁盘结果和退出码：不读它们的 stdout，避免依赖排版措辞。
 *
 * 子进程用 stdio: 'ignore'：DSH 沙箱里的受限进程打不开命名管道，捕获输出会 EPERM。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fileURLToPath } from 'node:url';

import { projectKey, readSessionLog, removeTree, writeSessionLog } from '../session-core.mjs';

// 用 fileURLToPath 而不是 url.pathname：pathname 在 Windows 上是 `/D:/...`、在 Linux 上是
// `/home/...`，slice(1) 那种老写法只在 Windows 碰巧成立，CI（ubuntu）上会把路径解析错。
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wrappers-'));
const home = path.join(root, 'home');
const wsA = path.join(root, '工作区 A');
const wsB = path.join(root, '工作区 B');
for (const dir of [wsA, wsB]) fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.join(home, 'storages'), { recursive: true });

const stamp = new Date().toISOString();
fs.writeFileSync(
  path.join(home, 'storages', 'workspace.json'),
  JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'ws-a', workspaceIds: ['ws-a', 'ws-b'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: {
        'ws-a': { path: wsA, title: 'workspace-a', sessionIds: [], createdAt: stamp, updatedAt: stamp },
        'ws-b': { path: wsB, title: 'workspace-b', sessionIds: [], createdAt: stamp, updatedAt: stamp },
      },
    },
  }),
  'utf8'
);
process.env.DSH_HOME = home;

/** 跑一个旧脚本；stdio 全部忽略，只看退出码与磁盘结果 */
function runWrapper(script, args) {
  try {
    execFileSync(process.execPath, [script, ...args], {
      cwd: repo,
      env: { ...process.env, DSH_HOME: home },
      stdio: 'ignore',
    });
    return 0;
  } catch (error) {
    return error.status ?? 1;
  }
}

const readStore = () => JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'));
const sessionsRoot = path.join(home, 'sessions');
const logInto = (cwd, id) => path.join(sessionsRoot, projectKey(cwd), id, 'session.v4.jsonl.zstd');

// ---- 造一个会话（直接写日志，不依赖导入器）
const id = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const dir = path.join(sessionsRoot, projectKey(wsA), id);
fs.mkdirSync(dir, { recursive: true });
writeSessionLog(
  path.join(dir, 'session.v4.jsonl.zstd'),
  { type: 'session', version: 4, id, createdAt: Date.now(), cwd: wsA, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
  [
    { type: 'user/message', seq: 0, time: Date.now(), data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '你好' }], id: 'u' } }, surfaceOp: 'append' },
    { type: 'assistant/message', seq: 1, time: Date.now(), data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '收到' }], id: 'a' } }, surfaceOp: 'append' },
  ]
);
const store = readStore();
store.tables.workspaces['ws-a'].sessionIds.push(id);
fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), JSON.stringify(store, null, 2), 'utf8');

// ---- 1) move-session.mjs（默认写盘）
const moveCode = runWrapper('move-session.mjs', [id, '--to', wsB]);
check('move-session 退出码 0', moveCode === 0, String(moveCode));
check('move-session 把目录搬过去了', fs.existsSync(logInto(wsB, id)) && !fs.existsSync(logInto(wsA, id)));
check('move-session 改了 header.cwd', readSessionLog(logInto(wsB, id)).header.cwd === wsB);
check('move-session 改了登记', readStore().tables.workspaces['ws-b'].sessionIds.includes(id) && !readStore().tables.workspaces['ws-a'].sessionIds.includes(id));

// ---- 2) repair-session.mjs --all（那条会话没有 system 头，正好给它修）
const repairCode = runWrapper('repair-session.mjs', ['--all']);
check('repair-session 退出码 0', repairCode === 0, String(repairCode));
const repaired = readSessionLog(logInto(wsB, id)).events;
check('repair-session 补上了 system 头', repaired[0]?.type === 'system/message', repaired.map((e) => e.type).join(','));
check('repair-session 后 seq 连续', repaired.every((event, index) => event.seq === index));
check('repair-session 保留了原来的消息', repaired.filter((e) => e.type === 'user/message').length === 1);

// ---- 3) dsh-import.mjs --audit（复用同一个体检实现）
const auditCode = runWrapper('dsh-import.mjs', ['--audit']);
check('dsh-import --audit 退出码 0', auditCode === 0, String(auditCode));

// ---- 4) remove-session.mjs（默认就删）
const removeCode = runWrapper('remove-session.mjs', [id]);
check('remove-session 退出码 0', removeCode === 0, String(removeCode));
check('remove-session 删掉了会话目录', !fs.existsSync(logInto(wsB, id)));
check('remove-session 清掉了登记', readStore().tables.workspaces['ws-b'].sessionIds.length === 0, JSON.stringify(readStore().tables.workspaces['ws-b'].sessionIds));

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}

removeTree(root);

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
