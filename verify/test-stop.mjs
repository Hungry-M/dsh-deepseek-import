#!/usr/bin/env node
/**
 * test-stop.mjs — 0.6 停止导入三选项 / 回滚（keep / continue / discard / signal）。
 *
 * 用隔离的 DSH_HOME 与临时工作区；不触碰真实 profile。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectKey, readSessionLog, removeTree } from '../session-core.mjs';
import { ledgerPath } from '../import-ledger.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-stop-'));
const stamp = new Date().toISOString();

function writeExport(name, conversations) {
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ format: 'dsh-deepseek-export', version: 1, exportedAt: stamp, source: 'test', conversations })
  );
  return file;
}

function conversation(id, title) {
  return {
    id,
    title,
    updatedAt: '2025-10-01T00:00:00Z',
    messages: [
      { role: 'user', content: `${title} 的问题` },
      { role: 'assistant', content: `${title} 的回答` },
    ],
  };
}

const three = writeExport('three', [conversation('s1', '甲'), conversation('s2', '乙'), conversation('s3', '丙')]);
const withAttachment = writeExport('attached', [
  {
    id: 'att-1',
    title: '带附件',
    updatedAt: '2025-10-02T00:00:00Z',
    messages: [
      {
        role: 'user',
        content: '看这个文件',
        files: [{ name: 'note.txt', mime: 'text/plain', dataUrl: `data:text/plain;base64,${Buffer.from('hello attachment').toString('base64')}` }],
      },
      { role: 'assistant', content: '好的' },
    ],
  },
]);

let envCounter = 0;
function freshEnv(tag) {
  envCounter += 1;
  const base = path.join(root, `env-${envCounter}-${tag}`);
  const home = path.join(base, 'home');
  const ws = path.join(base, 'ws');
  fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  const storePath = path.join(home, 'storages', 'workspace.json');
  fs.writeFileSync(
    storePath,
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: 'ws', workspaceIds: ['ws'], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: { ws: { path: ws, title: 'ws-stop', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
    }),
    'utf8'
  );
  process.env.DSH_HOME = home;
  return { base, home, ws, storePath };
}

const { runImport } = await import('../dsh-import.mjs');

async function quiet(options) {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  try {
    return await runImport(options);
  } finally {
    console.log = saved.log;
    console.warn = saved.warn;
    console.error = saved.error;
  }
}

function sessionDirs(home) {
  const sessionsRoot = path.join(home, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return [];
  const out = [];
  for (const proj of fs.readdirSync(sessionsRoot)) {
    const p = path.join(sessionsRoot, proj);
    if (!fs.statSync(p).isDirectory()) continue;
    for (const id of fs.readdirSync(p)) out.push({ proj, id, dir: path.join(p, id) });
  }
  return out;
}

function readIds(storePath) {
  return JSON.parse(fs.readFileSync(storePath, 'utf8')).tables.workspaces.ws.sessionIds;
}

function sidecarDirs(ws) {
  const base = path.join(ws, '.dsh-imported');
  return fs.existsSync(base) ? fs.readdirSync(base).filter((name) => fs.statSync(path.join(base, name)).isDirectory()) : [];
}

// ---------------------------------------------------------------- 1) keep：保留已完成并停止
{
  const { home, ws, storePath } = freshEnv('keep');
  let wrote = 0;
  const result = await quiet({
    files: [three],
    workspacePath: ws,
    shouldStop: () => wrote >= 1,
    onStopRequest: async () => 'keep',
    onProgress: (event) => {
      if (event.phase === 'write' && Number(event.done) >= 1) wrote = 1;
    },
  });
  check('keep：只写入 1 条并标记 stopped', result.created.length === 1 && result.stopped === true && result.discarded === false, JSON.stringify({ created: result.created.length, stopped: result.stopped, discarded: result.discarded }));
  const dirs = sessionDirs(home);
  check('keep：磁盘 1 个会话目录', dirs.length === 1, String(dirs.length));
  check('keep：只登记 1 条', readIds(storePath).length === 1 && readIds(storePath)[0] === result.created[0].sessionId, JSON.stringify(readIds(storePath)));
  check('keep：只保留已写会话的旁挂目录', sidecarDirs(ws).length === 1 && sidecarDirs(ws)[0] === result.created[0].sessionId, JSON.stringify(sidecarDirs(ws)));
  check('keep：已写会话有 manifest/memory（memory 因有 3 条中只导 1 条而需要）', (() => {
    const dir = path.join(ws, '.dsh-imported', result.created[0].sessionId);
    return fs.existsSync(path.join(dir, 'manifest.json'));
  })());
  check('keep：账本记录了已完成的 1 条', fs.existsSync(ledgerPath(home)) && Object.keys(JSON.parse(fs.readFileSync(ledgerPath(home), 'utf8')).imports).length === 1);
}

// ---------------------------------------------------------------- 2) continue：询问一次继续后照常导入
{
  const { home, ws, storePath } = freshEnv('continue');
  let flagged = false;
  let prompts = 0;
  const result = await quiet({
    files: [three],
    workspacePath: ws,
    shouldStop: () => flagged,
    onStopRequest: async () => {
      prompts += 1;
      flagged = false;
      return 'continue';
    },
    onProgress: (event) => {
      if (event.phase === 'write' && Number(event.done) === 1) flagged = true;
    },
  });
  check('continue：询问 1 次后继续，导入全部 3 条', prompts === 1 && result.created.length === 3 && result.stopped === false, JSON.stringify({ prompts, created: result.created.length, stopped: result.stopped }));
  check('continue：全部登记、无残留', readIds(storePath).length === 3 && sessionDirs(home).length === 3 && sidecarDirs(ws).length === 3);
}

// ---------------------------------------------------------------- 3) discard：停止并丢弃（只回滚本次）
{
  const { home, ws, storePath } = freshEnv('discard');
  // 预先存在的会话 + 旁挂：不能被丢弃误删
  const projDir = path.join(home, 'sessions', projectKey(ws));
  const preDir = path.join(projDir, 'session-preexisting');
  fs.mkdirSync(preDir, { recursive: true });
  fs.writeFileSync(path.join(preDir, 'session.v4.jsonl.zstd'), 'pre-existing');
  const preSidecar = path.join(ws, '.dsh-imported', 'session-preexisting');
  fs.mkdirSync(preSidecar, { recursive: true });
  fs.writeFileSync(path.join(preSidecar, 'keep.txt'), 'keep me');
  const beforeStore = fs.readFileSync(storePath, 'utf8');

  let wrote = 0;
  const result = await quiet({
    files: [three],
    workspacePath: ws,
    shouldStop: () => wrote >= 1,
    onStopRequest: async () => 'discard',
    onProgress: (event) => {
      if (event.phase === 'write' && Number(event.done) >= 1) wrote = 1;
    },
  });
  check('discard：outcome 标记 discarded、created 空、rolledBack 含已写会话', result.discarded === true && result.stopped === true && result.created.length === 0 && result.rolledBack?.length === 1 && result.rolledBack[0].removed.includes('session') && result.rolledBack[0].removed.includes('sidecar'), JSON.stringify({ discarded: result.discarded, created: result.created.length, rolledBack: result.rolledBack }));
  const dirs = sessionDirs(home);
  check('discard：磁盘只剩预先存在的会话', dirs.length === 1 && dirs[0].id === 'session-preexisting', JSON.stringify(dirs.map((d) => d.id)));
  check('discard：workspace.json 未改', fs.readFileSync(storePath, 'utf8') === beforeStore);
  check('discard：预先存在的旁挂未动、本次旁挂清空', fs.existsSync(path.join(preSidecar, 'keep.txt')) && sidecarDirs(ws).join(',') === 'session-preexisting', JSON.stringify({ keep: fs.existsSync(path.join(preSidecar, 'keep.txt')), dirs: sidecarDirs(ws) }));
  check('discard：账本未写入', !fs.existsSync(ledgerPath(home)) && result.ledger?.updated === false, JSON.stringify(result.ledger));
}

// ---------------------------------------------------------------- 4) discard：本次附件落盘后停止也要清理
{
  const { home, ws } = freshEnv('discard-attach');
  let wrote = 0;
  const result = await quiet({
    files: [withAttachment],
    workspacePath: ws,
    shouldStop: () => wrote >= 1,
    onStopRequest: async () => 'discard',
    onProgress: (event) => {
      if (event.phase === 'write' && Number(event.done) >= 1) wrote = 1;
    },
  });
  check('discard（带附件）：附件与旁挂一起回滚', result.discarded === true && sidecarDirs(ws).length === 0 && sessionDirs(home).length === 0 && result.rolledBack?.[0]?.removed.includes('sidecar'), JSON.stringify({ rolledBack: result.rolledBack, sidecars: sidecarDirs(ws) }));
}

// ---------------------------------------------------------------- 5) signal abort：默认 keep
{
  const { home, ws, storePath } = freshEnv('signal');
  const ac = new AbortController();
  let wrote = 0;
  const result = await quiet({
    files: [three],
    workspacePath: ws,
    signal: ac.signal,
    stopMode: 'keep',
    onProgress: (event) => {
      if (event.phase === 'write' && Number(event.done) >= 1) {
        wrote = 1;
        ac.abort();
      }
    },
  });
  check('signal：默认 keep，保留已完成的 1 条并照常登记/记账', wrote === 1 && result.stopped === true && result.discarded === false && result.created.length === 1 && readIds(storePath).length === 1 && fs.existsSync(ledgerPath(home)), JSON.stringify({ created: result.created.length, stopped: result.stopped, registered: readIds(storePath).length }));
  check('signal：未写出的会话旁挂已清理', sessionDirs(home).length === 1 && sidecarDirs(ws).length === 1);
}

// ---------------------------------------------------------------- 6) 开始前就停止
{
  const { home, ws, storePath } = freshEnv('early');
  const keep = await quiet({ files: [three], workspacePath: ws, shouldStop: () => true, onStopRequest: async () => 'keep' });
  check('提前 keep：不读不写，created 空、stopped', keep.stopped === true && keep.created.length === 0 && sessionDirs(home).length === 0 && readIds(storePath).length === 0 && !fs.existsSync(ledgerPath(home)));

  const discard = await quiet({ files: [three], workspacePath: ws, shouldStop: () => true, onStopRequest: async () => 'discard' });
  check('提前 discard：无副作用，discarded/rolledBack 空', discard.discarded === true && discard.created.length === 0 && discard.rolledBack.length === 0 && sessionDirs(home).length === 0 && !fs.existsSync(ledgerPath(home)));
}

// ---------------------------------------------------------------- 7) 参数校验
{
  const { ws } = freshEnv('invalid');
  let threw = null;
  try {
    await quiet({ files: [three], workspacePath: ws, stopMode: 'nope' });
  } catch (error) {
    threw = error;
  }
  check('非法 stopMode → invalid-argument', threw?.code === 'invalid-argument', threw?.message);
}

for (const base of fs.readdirSync(root)) {
  try {
    removeTree(path.join(root, base));
  } catch {
    /* ignore */
  }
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
