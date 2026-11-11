#!/usr/bin/env node
/**
 * test-session-repair.mjs — 「补 system 头」端到端
 *
 * 背景：v4 要求 surface 的第一个节点是 system/message。早期导入的会话没有，
 * 能打开、但一旦继续对话运行时追加自己的 system 就报
 * `system/message requires a protected first surface head`。
 *
 * 这条测试要的是「修完还是一条正常会话」：
 *   1. 缺 system 头 → 插到 surface 最前面，原来的消息一条不丢、顺序不变
 *   2. seq 重排后仍然连续，`session/title` 里引用的 messageSeqs 跟着改写
 *   3. system 头不在最前（被别的事件挤开）→ 挪到最前，不重复插入
 *   4. 已经是好的会话 → 不动它（幂等）
 *   5. 投影缓存被清掉（序号变了，旧的行对不上）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cacheFileFor, dshPaths, projectKey, readSessionLog, removeTree, writeSessionLog } from '../session-core.mjs';
import { runCli } from '../dsh-session.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-repair-'));
const home = path.join(root, 'home');
const ws = path.join(root, '工作区 R');
fs.mkdirSync(ws, { recursive: true });
fs.mkdirSync(path.join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true });
process.env.DSH_HOME = home;

const stamp = new Date().toISOString();
fs.writeFileSync(
  path.join(home, 'storages', 'workspace.json'),
  JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'ws-r', workspaceIds: ['ws-r'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: { 'ws-r': { path: ws, title: 'workspace-r', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
  }),
  'utf8'
);

const userEvent = (seq, text) => ({
  type: 'user/message',
  seq,
  time: Date.now(),
  data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text }], id: `u-${seq}` } },
  surfaceOp: 'append',
});
const assistantEvent = (seq, text) => ({
  type: 'assistant/message',
  seq,
  time: Date.now(),
  data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text }], id: `a-${seq}` } },
  surfaceOp: 'append',
});

function makeSession(id, events) {
  const dir = path.join(home, 'sessions', projectKey(ws), id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const header = { type: 'session', version: 4, id, createdAt: Date.now(), cwd: ws, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' };
  writeSessionLog(file, header, events);
  return { dir, file };
}

// 缺 system 头 + 标题引用了事件 seq（1 = 第一条 user/message）
const noHeadId = 'session-11111111-1111-4111-8111-111111111111';
const noHead = makeSession(noHeadId, [
  { type: 'turn/start', seq: 0, time: Date.now(), data: { turn: 1 } },
  userEvent(1, '第一个问题'),
  assistantEvent(2, '第一个回答'),
  { type: 'session/title', seq: 3, time: Date.now(), data: { title: '旧标题', messageSeqs: [1] } },
]);

// system 头存在但被挤到中间
const midHeadId = 'session-22222222-2222-4222-8222-222222222222';
const midHead = makeSession(midHeadId, [
  userEvent(0, '先说话'),
  {
    type: 'system/message',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: '被挤开的 system' }], source: { kind: 'system-prompt' }, id: 'mid-sys' } },
    surfaceOp: 'append',
  },
  assistantEvent(2, '回答'),
]);

// 已经是好的会话
const goodId = 'session-33333333-3333-4333-8333-333333333333';
const good = makeSession(goodId, [
  {
    type: 'system/message',
    seq: 0,
    time: Date.now(),
    data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: '正常 system 头' }], source: { kind: 'system-prompt' }, id: 'good-sys' } },
    surfaceOp: 'append',
  },
  userEvent(1, '你好'),
]);

// 都写一条投影缓存，确认修补后被清掉
for (const id of [noHeadId, midHeadId, goodId]) {
  const cache = cacheFileFor(dshPaths(home), id);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ version: 7, identity: {}, rows: {} }), 'utf8');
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

const surfaceTypes = new Set(['system/message', 'user/message', 'assistant/message', 'developer/message', 'tool/result']);
const surfacesOf = (events) => events.filter((event) => surfaceTypes.has(event.type)).map((event) => event.type);

// ---- 1) dry-run 只列计划
const noHeadBefore = JSON.stringify(readSessionLog(noHead.file).events);
const dry = runJson(['repair', '--json']);
check('dry-run 退出码 0', dry.exitCode === 0, String(dry.exitCode));
check('只报两条要修（好的那条不动）', (dry.json?.sessions ?? []).length === 2, JSON.stringify(dry.json?.sessions));
check('dry-run 没动磁盘', JSON.stringify(readSessionLog(noHead.file).events) === noHeadBefore);
check('dry-run 后日志里仍没有 system 头', !readSessionLog(noHead.file).events.some((event) => event.type === 'system/message'));

// ---- 2) 真修
const applied = runJson(['repair', '--apply', '--json']);
check('apply 退出码 0', applied.exitCode === 0, String(applied.exitCode));
check('apply 报了两条', (applied.json?.applied ?? []).filter((item) => item.kind === 'repair').length === 2);

const fixed = readSessionLog(noHead.file);
check('插入后 surface 第一个是 system', surfacesOf(fixed.events)[0] === 'system/message', surfacesOf(fixed.events).join(','));
check('seq 连续', fixed.events.every((event, index) => event.seq === index), fixed.events.map((e) => e.seq).join(','));
check('原有消息一条不丢', fixed.events.filter((e) => e.type === 'user/message' || e.type === 'assistant/message').length === 2);
check('消息顺序未变', fixed.events.filter((e) => e.type === 'user/message').length === 1 && fixed.events.findIndex((e) => e.type === 'user/message') > 0);
const title = fixed.events.find((event) => event.type === 'session/title');
check('标题的 messageSeqs 跟着重排', JSON.stringify(title?.data?.messageSeqs) === '[2]', JSON.stringify(title?.data?.messageSeqs));
check('system 头只有一条', fixed.events.filter((e) => e.type === 'system/message').length === 1);

const mid = readSessionLog(midHead.file);
check('被挤开的 system 被挪到最前', surfacesOf(mid.events)[0] === 'system/message' && mid.events[0].type === 'system/message', surfacesOf(mid.events).join(','));
check('挪动后 system 仍然只有一条', mid.events.filter((e) => e.type === 'system/message').length === 1);
check('挪动后 seq 连续', mid.events.every((event, index) => event.seq === index));
check('挪动时保留原 system 文本', mid.events[0]?.data?.message?.content?.[0]?.text === '被挤开的 system', String(mid.events[0]?.data?.message?.content?.[0]?.text));

const goodLog = readSessionLog(good.file);
check('本来正常的会话保持原样', goodLog.events.length === 2 && JSON.stringify(surfacesOf(goodLog.events)) === '["system/message","user/message"]');

check('投影缓存被清掉（序号变了）', !fs.existsSync(cacheFileFor(dshPaths(home), noHeadId)) && !fs.existsSync(cacheFileFor(dshPaths(home), midHeadId)));

// ---- 3) 幂等：再跑一遍什么都不做
const again = runJson(['repair', '--json']);
check('再跑一遍没有待修项', (again.json?.sessions ?? []).length === 0, JSON.stringify(again.json?.sessions));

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
