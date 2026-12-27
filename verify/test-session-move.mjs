#!/usr/bin/env node
/**
 * test-session-move.mjs — 「会话换工作区」端到端：导入 → 计划 → 应用 → 逐项校验四份状态
 *
 * 钉死的几条不变量：
 *   1. 会话目录名 == projectKey(header.cwd)（含空格/中文时会被 `~XXXX` 转义，
 *      这是 0.4.0 修掉的真实 bug：以前用 replace(/[\\/:]/g,'-') 近似，DSH 会报会话损坏）
 *   2. header.cwd 改成新工作区路径；除首帧外的其它帧一个字节都不变、seq 仍然连续
 *   3. workspace.json：旧工作区移除、新工作区登记，且没有重复登记
 *   4. 旁挂文件 .dsh-imported/<id> 跟着搬
 *   5. dry-run 不写任何东西
 *   6. 多会话一次迁移
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectKey, readSessionLog, removeTree, validateStore, writeSessionLog } from '../session-core.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

// ---- 环境：临时 DSH_HOME + 两个路径带空格与中文的工作区（专门用来暴露目录名转义问题）
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-move-'));
const home = path.join(root, 'home');
const wsA = path.join(root, '工作区 A');
const wsB = path.join(root, '工作区 B');
fs.mkdirSync(wsA, { recursive: true });
fs.mkdirSync(wsB, { recursive: true });
fs.mkdirSync(path.join(home, 'storages'), { recursive: true });

const storePath = path.join(home, 'storages', 'workspace.json');
const stamp = new Date().toISOString();
fs.writeFileSync(
  storePath,
  JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      defaultWorkspaceId: 'ws-a',
      workspaceIds: ['ws-a', 'ws-b'],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    },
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

const { runImport } = await import('../dsh-import.mjs');
const { runCli } = await import('../dsh-session.mjs');
const { CoreError, planMove } = await import('../session-core.mjs');

const originals = { log: console.log, error: console.error };

/** 跑一次 CLI 并把 --json 输出解析回来（同时覆盖参数解析与排版） */
function runJson(argv) {
  const lines = [];
  const result = runCli(argv, {
    log: (line) => lines.push(line),
    logError: (line) => lines.push(line),
  });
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

// ---- 用真实的导入器造两个会话（顺带覆盖 .dsh-imported 旁挂文件）
console.log = () => {};
const first = await runImport({ files: ['samples/fixture-references.json'], workspacePath: wsA });
const second = await runImport({ files: ['samples/fixture-references.json'], workspacePath: wsA, allowDuplicate: true });
console.log = originals.log;

const ids = [...first.created, ...second.created].map((item) => item.sessionId);
check('导入产出两个会话', ids.length === 2, ids.join(', '));

const readStore = () => JSON.parse(fs.readFileSync(storePath, 'utf8'));
const sessionsRoot = path.join(home, 'sessions');
const logInto = (cwd, id) => path.join(sessionsRoot, projectKey(cwd), id, 'session.v4.jsonl.zstd');

const originalEvents = new Map();
for (const id of ids) {
  const log = readSessionLog(logInto(wsA, id));
  originalEvents.set(id, JSON.stringify(log.events));
  check(`导入后落在 ${projectKey(wsA)}`, fs.existsSync(logInto(wsA, id)));
}

// ---- 目录名转义：这条路径必须带 `~XXXX`，否则说明我们用错了 DSH 的算法
check('projectKey 会转义中文与空格', projectKey(wsA).includes('~'), projectKey(wsA));

// ---- 子 agent 会话（裸 UUID、不登记工作区、parentSession 指向第一个会话）
const childId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const childDir = path.join(sessionsRoot, projectKey(wsA), childId);
fs.mkdirSync(childDir, { recursive: true });
writeSessionLog(
  path.join(childDir, 'session.v4.jsonl.zstd'),
  {
    type: 'session',
    version: 4,
    id: childId,
    createdAt: Date.now(),
    cwd: wsA,
    isSeeded: false,
    delegationDepth: 1,
    agentPreset: 'standard',
    origin: 'subagent',
    parentSession: ids[0],
  },
  [
    {
      type: 'system/message',
      seq: 0,
      time: Date.now(),
      data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' }, id: 'child-sys' } },
      surfaceOp: 'append',
    },
  ]
);

// ---- 1) dry-run
const dry = runJson(['move', ids[0].slice(0, 16), '--to', wsB, '--json']);
check('dry-run 退出码 0', dry.exitCode === 0, String(dry.exitCode));
check('dry-run 标记了 dryRun', dry.json?.dryRun === true);
check('dry-run 计划里有会话目录变更', (dry.json?.changes ?? []).some((c) => c.kind === 'session-dir'));
check('dry-run 带上子会话', (dry.json?.sessions ?? []).includes(childId), JSON.stringify(dry.json?.sessions));
check('dry-run 没动磁盘', fs.existsSync(logInto(wsA, ids[0])) && !fs.existsSync(logInto(wsB, ids[0])));

// ---- 2) 一次迁移两个会话（短前缀也认），子会话自动跟随
const moved = runJson(['move', ids[0].slice(0, 16), ids[1].slice(0, 16), '--to', wsB, '--apply', '--json']);
check('apply 退出码 0', moved.exitCode === 0, String(moved.exitCode));
check('apply 报告了两个会话 + 一个子会话', (moved.json?.sessions ?? []).length === 3, JSON.stringify(moved.json?.sessions));
check('子会话跟着父会话迁走', fs.existsSync(logInto(wsB, childId)) && !fs.existsSync(logInto(wsA, childId)));
check('子会话的 cwd 也更新了', readSessionLog(logInto(wsB, childId)).header.cwd === wsB);
check('子会话未被登记到工作区', !readStore().tables.workspaces['ws-b'].sessionIds.includes(childId));

for (const id of ids) {
  const toFile = logInto(wsB, id);
  check(`会话目录迁到 ${projectKey(wsB)}：${id.slice(8, 16)}`, fs.existsSync(toFile));
  check(`旧目录已消失：${id.slice(8, 16)}`, !fs.existsSync(logInto(wsA, id)));
  if (!fs.existsSync(toFile)) continue;

  const log = readSessionLog(toFile);
  check(`header.cwd 指向新工作区：${id.slice(8, 16)}`, log.header.cwd === wsB, String(log.header.cwd));
  check(`header.id 未变：${id.slice(8, 16)}`, log.header.id === id);
  check(`事件未改写：${id.slice(8, 16)}`, JSON.stringify(log.events) === originalEvents.get(id));
  check(`seq 仍连续：${id.slice(8, 16)}`, log.events.every((event, index) => event.seq === index));

  // DSH 的 assertStoredIdentity：物理路径必须等于 projectKey(header.cwd)
  check(
    `目录名与 header.cwd 自洽：${id.slice(8, 16)}`,
    path.dirname(toFile) === path.join(sessionsRoot, projectKey(log.header.cwd), id)
  );

  check(`旁挂文件跟着搬家：${id.slice(8, 16)}`, fs.existsSync(path.join(wsB, '.dsh-imported', id)));
  check(`旧旁挂文件已清理：${id.slice(8, 16)}`, !fs.existsSync(path.join(wsA, '.dsh-imported', id)));
}

// ---- 3) 登记表
const store = readStore();
check('旧工作区不再登记', store.tables.workspaces['ws-a'].sessionIds.length === 0, JSON.stringify(store.tables.workspaces['ws-a'].sessionIds));
for (const id of ids) check(`新工作区登记了 ${id.slice(8, 16)}`, store.tables.workspaces['ws-b'].sessionIds.includes(id));
check('没有重复登记', new Set(store.tables.workspaces['ws-b'].sessionIds).size === 2);
check('workspace.json 通过自检', validateStore(store).length === 0, validateStore(store).join(' / '));

// ---- 4) 拒绝不存在的目标工作区
let rejected = null;
try {
  planMove({ home, ids: [ids[0]], to: path.join(root, '不存在的目录') });
} catch (error) {
  rejected = error;
}
check('目标工作区不存在时拒绝', rejected instanceof CoreError, rejected ? rejected.message : '没有报错');
check('拒绝时给出可选列表', (rejected?.hints ?? []).length === 2, String((rejected?.hints ?? []).length));

// ---- 5) 工作区登记还在、但目录被删了：仍然规划，但要警告「迁过去列表里看不到」
const gonePath = path.join(root, '已被删除的工作区');
const withGone = readStore();
withGone.tables.workspaces['ws-c'] = {
  path: gonePath,
  title: 'workspace-c',
  sessionIds: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
withGone.global.workspaceIds.push('ws-c');
fs.writeFileSync(storePath, JSON.stringify(withGone), 'utf8');

const toGone = runJson(['move', ids[0].slice(8, 16), '--to', gonePath, '--json']);
check('目标目录不存在时给出警告', (toGone.json?.warnings ?? []).some((line) => line.includes('目录不存在')), (toGone.json?.warnings ?? []).join(' / '));
check('警告里点明后果', (toGone.json?.warnings ?? []).some((line) => line.includes('不会显示')), (toGone.json?.warnings ?? []).join(' / '));
check('仍然给出了迁移计划（父 + 子）', (toGone.json?.sessions ?? []).length === 2, JSON.stringify(toGone.json?.sessions));
check('dry-run 没动磁盘', fs.existsSync(logInto(wsB, ids[0])))

console.log(`home: ${path.relative(process.cwd(), home)}`);
for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}

// 清理用 removeTree 而不是 fs.rmSync：路径里有中文时 rmSync 会硬崩（见 session-core 注释）
removeTree(root);

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
