#!/usr/bin/env node
/**
 * test-official-branch.mjs — 0.6 官方 ZIP 分支选择（--branch / branchLeafId / --list-sessions）。
 *
 * 造一份带 3 个叶子的官方会话：
 *   - 当前分支（current_message_id=4）：根 → 分叉A（4 条消息）
 *   - 最新分支（叶子 10，时间最晚）：根 → 分叉C（4 条消息）
 *   - 最长分支（叶子 8，6 条消息）：根 → 分叉B → 分叉B续
 * 验证：listOfficialBranches 顺序/标记；默认分支不变；latest/longest/序号/叶子 id/branchLeafId；
 * 无效值、多选、与 from-index 互斥、扩展 JSON 一律 invalid-argument；otherBranches 进 memory.md；
 * manifest/outcome 的分支元数据；CLI --branch --json；--list-sessions 的分支数与已导入标记。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { readSessionLog, removeTree } from '../session-core.mjs';
import { listOfficialBranches } from '../official-export.mjs';
import { parseLines } from '../ndjson.mjs';
import { officialMessage, officialSession, writeOfficialZip } from './lib/official-fixture.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-official-branch-'));
const stamp = new Date().toISOString();

// ---------------------------------------------------------------- 夹具：三分支官方会话
const branchSession = officialSession({
  id: 'chat-branch',
  title: '分支测试',
  current: 4,
  messages: [
    officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '根问题' }]),
    officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: '根回答' }]),
    officialMessage(3, 2, 'USER', '2025-01-01T00:00:03Z', [{ type: 'REQUEST', content: '分叉A问题' }]),
    officialMessage(4, 3, 'ASSISTANT', '2025-01-01T00:00:04Z', [{ type: 'RESPONSE', content: '回答A' }]),
    officialMessage(5, 2, 'USER', '2025-01-01T00:00:05Z', [{ type: 'REQUEST', content: '分叉B问题' }]),
    officialMessage(6, 5, 'ASSISTANT', '2025-01-01T00:00:06Z', [{ type: 'RESPONSE', content: '回答B1' }]),
    officialMessage(7, 6, 'USER', '2025-01-01T00:00:07Z', [{ type: 'REQUEST', content: '分叉B续问' }]),
    officialMessage(8, 7, 'ASSISTANT', '2025-01-01T00:00:08Z', [{ type: 'RESPONSE', content: '回答B2' }]),
    officialMessage(9, 2, 'USER', '2025-01-01T00:00:09Z', [{ type: 'REQUEST', content: '分叉C问题' }]),
    officialMessage(10, 9, 'ASSISTANT', '2025-01-01T00:00:10Z', [{ type: 'RESPONSE', content: '回答C' }]),
  ],
});
const simpleSession = officialSession({
  id: 'chat-simple',
  title: '简单会话',
  current: 2,
  messages: [
    officialMessage(1, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: '简单问题' }]),
    officialMessage(2, 1, 'ASSISTANT', '2025-01-02T00:00:02Z', [{ type: 'RESPONSE', content: '简单回答' }]),
  ],
});
const { zipPath } = writeOfficialZip(root, {
  sessions: [branchSession, simpleSession],
  index: [
    { id: 'chat-branch', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-05T00:00:00Z' },
    { id: 'chat-simple', inserted_at: '2025-01-02T00:00:00Z', updated_at: '2025-01-04T00:00:00Z' },
  ],
});

// ---------------------------------------------------------------- 单元：listOfficialBranches
const branches = listOfficialBranches(branchSession);
check('3 个分支叶子', branches.length === 3, JSON.stringify(branches.map((b) => b.leafId)));
check(
  '顺序：当前 → 最新 → 最长',
  branches.map((b) => b.leafId).join(',') === '4,10,8',
  branches.map((b) => `${b.leafId}:${b.index}`).join(',')
);
check(
  '标记：当前=4 最新=10 最长=8',
  branches[0].isCurrent && !branches[0].isLatest && !branches[0].isLongest &&
    branches[1].isLatest && !branches[1].isCurrent && !branches[1].isLongest &&
    branches[2].isLongest && !branches[2].isCurrent && !branches[2].isLatest,
  JSON.stringify(branches.map((b) => [b.leafId, b.isCurrent, b.isLatest, b.isLongest]))
);
check(
  '消息数 / 轮数 / 末条时间 / 最后提问预览',
  branches[0].messageCount === 4 && branches[0].turnCount === 2 && branches[2].messageCount === 6 && branches[2].turnCount === 3 &&
    branches[0].lastTime === Date.parse('2025-01-01T00:00:04Z') && branches[2].lastTime === Date.parse('2025-01-01T00:00:08Z') &&
    branches[0].lastUserPreview === '分叉A问题' && branches[1].lastUserPreview === '分叉C问题' && branches[2].lastUserPreview === '分叉B续问',
  JSON.stringify(branches.map((b) => [b.messageCount, b.turnCount, b.lastUserPreview]))
);

// ---------------------------------------------------------------- 运行辅助
const { runImport } = await import('../dsh-import.mjs');

const createdRoots = [];
let envCounter = 0;

/** 建一个隔离的临时 DSH_HOME + 工作区，并把 process.env.DSH_HOME 指过去。 */
function freshEnv(tag) {
  envCounter += 1;
  const base = path.join(root, `env-${envCounter}-${tag || 'run'}`);
  const home = path.join(base, 'home');
  const ws = path.join(base, 'ws');
  fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'storages', 'workspace.json'),
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: 'ws', workspaceIds: ['ws'], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: { ws: { path: ws, title: 'ws-branch', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
    }),
    'utf8'
  );
  createdRoots.push(base);
  process.env.DSH_HOME = home;
  return { base, home, ws };
}

function readWorkspaceIds(home) {
  return JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8')).tables.workspaces.ws.sessionIds;
}

async function importQuiet(options) {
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

function eventsText(file) {
  return JSON.stringify(readSessionLog(file).events);
}

function readManifest(ws, sessionId) {
  const file = path.join(ws, '.dsh-imported', sessionId, 'manifest.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

// ---------------------------------------------------------------- 1) 默认 current 分支不变
{
  const { home, ws } = freshEnv('current');
  const result = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'] });
  const created = result.created[0];
  const text = eventsText(created.file);
  check('默认导入当前分支（分叉A）', text.includes('分叉A问题') && text.includes('回答A') && !text.includes('分叉B') && !text.includes('分叉C'));
  check(
    'outcome.branch：current_message_id / leaf 4 / 4→10 / versions 6',
    created.branch?.rule === 'current_message_id' && created.branch?.leafId === 4 && created.branch?.currentMessageId === 4 &&
      created.branch?.selectedMessages === 4 && created.branch?.totalMessages === 10 && created.branch?.importedMessages === 4 &&
      created.branch?.versions === 6,
    JSON.stringify(created.branch)
  );
  const manifest = readManifest(ws, created.sessionId);
  check(
    'manifest.branch 与 outcome 一致',
    manifest?.branch?.rule === 'current_message_id' && manifest?.branch?.leafId === 4 && manifest?.branch?.currentMessageId === 4 &&
      manifest?.branch?.totalMessages === 10 && manifest?.branch?.selectedMessages === 4 && manifest?.branch?.importedMessages === 4 &&
      manifest?.branch?.versions === 6,
    JSON.stringify(manifest?.branch)
  );
  const memoryFile = path.join(ws, '.dsh-imported', created.sessionId, 'memory.md');
  const memory = fs.existsSync(memoryFile) ? fs.readFileSync(memoryFile, 'utf8') : '';
  check('其他分支触发 memory.md 并列出附录', memory.includes('未导入的其他分支') && memory.includes('分叉B问题') && memory.includes('分叉C问题'));
  check('memory.md 正文含当前分支', memory.includes('回答A'));
  check('其他分支消息不进会话事件', !text.includes('回答B1') && !text.includes('回答C'));
  check('登记了当前分支会话', readWorkspaceIds(home).includes(created.sessionId));
}

// ---------------------------------------------------------------- 2) latest → 叶子 10
{
  const { ws } = freshEnv('latest');
  const result = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'], branch: 'latest' });
  const created = result.created[0];
  const text = eventsText(created.file);
  check('latest 选中分叉C', text.includes('分叉C问题') && text.includes('回答C') && !text.includes('分叉A问题') && !text.includes('分叉B'));
  check('latest 元数据：rule=latest leaf=10', created.branch?.rule === 'latest' && created.branch?.leafId === 10, JSON.stringify(created.branch));
  const manifest = readManifest(ws, created.sessionId);
  check('latest manifest.branch.rule=latest, leafId=10', manifest?.branch?.rule === 'latest' && manifest?.branch?.leafId === 10 && manifest?.options?.branch === 'latest', JSON.stringify(manifest?.branch));
  const memory = fs.readFileSync(path.join(ws, '.dsh-imported', created.sessionId, 'memory.md'), 'utf8');
  check('latest memory.md 附录含 A/B 分支', memory.includes('分叉A问题') && memory.includes('分叉B问题') && memory.includes('分叉C问题'));
}

// ---------------------------------------------------------------- 3) longest → 叶子 8
{
  const { ws } = freshEnv('longest');
  const result = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'], branch: 'longest' });
  const created = result.created[0];
  const text = eventsText(created.file);
  check('longest 选中分叉B（两条提问）', text.includes('分叉B问题') && text.includes('分叉B续问') && text.includes('回答B2') && !text.includes('分叉A问题') && !text.includes('分叉C问题'));
  check('longest 元数据：rule=longest leaf=8 / 6→10', created.branch?.rule === 'longest' && created.branch?.leafId === 8 && created.branch?.selectedMessages === 6 && created.branch?.importedMessages === 6, JSON.stringify(created.branch));
  const manifest = readManifest(ws, created.sessionId);
  check('longest manifest.branch.rule=longest', manifest?.branch?.rule === 'longest' && manifest?.branch?.leafId === 8 && manifest?.options?.branch === 'longest', JSON.stringify(manifest?.branch));
}

// ---------------------------------------------------------------- 4) 序号 2 → 叶子 10；叶子 id 8 → 叶子 8
{
  const { ws } = freshEnv('ordinal');
  const result = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'], branch: '2' });
  const created = result.created[0];
  check('序号 2 选中第 2 个分支（最新=叶子 10）', created.branch?.rule === 'leaf-id' && created.branch?.leafId === 10 && eventsText(created.file).includes('分叉C问题'), JSON.stringify(created.branch));
}
{
  const { ws } = freshEnv('leafid');
  const result = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'], branch: '8' });
  const created = result.created[0];
  check('叶子 id 8（超出序号范围）选中分叉B', created.branch?.rule === 'leaf-id' && created.branch?.leafId === 8 && eventsText(created.file).includes('分叉B续问'), JSON.stringify(created.branch));
}
{
  const { ws } = freshEnv('branchLeafId');
  const result = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'], branchLeafId: 10 });
  const created = result.created[0];
  check('branchLeafId=10 精确选中分叉C', created.branch?.leafId === 10 && eventsText(created.file).includes('分叉C问题'), JSON.stringify(created.branch));
}

// ---------------------------------------------------------------- 5) 无效 / 互斥 / 多选 / 扩展 JSON
async function expectInvalid(label, options) {
  let error = null;
  try {
    await importQuiet(options);
  } catch (caught) {
    error = caught;
  }
  check(label, error?.code === 'invalid-argument', error ? `${error.code}: ${error.message}` : '没有报错');
}
{
  const { home, ws } = freshEnv('invalid');
  await expectInvalid('无效分支名 → invalid-argument', { files: [zipPath], workspacePath: ws, pick: ['1'], branch: 'nope' });
  await expectInvalid('不存在的分支序号/叶子 → invalid-argument', { files: [zipPath], workspacePath: ws, pick: ['1'], branch: '99' });
  await expectInvalid('branch + fromIndex 互斥', { files: [zipPath], workspacePath: ws, pick: ['1'], branch: 'latest', fromIndex: 0 });
  await expectInvalid('branch + fromMatch 互斥', { files: [zipPath], workspacePath: ws, pick: ['1'], branch: 'latest', fromMatch: '问题' });
  await expectInvalid('多选会话时 --branch 拒绝', { files: [zipPath], workspacePath: ws, pick: ['1', '2'], branch: 'latest' });
  await expectInvalid('扩展 JSON 使用 --branch 拒绝', {
    files: [path.resolve(repo, 'samples/fixture-references.json')],
    workspacePath: ws,
    branch: 'latest',
  });
  await expectInvalid('无效的 --dedupe 值 → invalid-argument', { files: [zipPath], workspacePath: ws, pick: ['1'], dedupe: 'nope' });
  check('出错时没有写任何会话', readWorkspaceIds(home).length === 0);
}

// ---------------------------------------------------------------- 6) CLI：--branch + --json、--list-sessions（含分支数 / 已导入）
function runCli(args, env) {
  const inFile = path.join(root, `cli-${Math.random().toString(36).slice(2)}.in`);
  const outFile = `${inFile}.out`;
  const errFile = `${inFile}.err`;
  fs.writeFileSync(inFile, '');
  const fds = [fs.openSync(inFile, 'r'), fs.openSync(outFile, 'w'), fs.openSync(errFile, 'w')];
  let result;
  try {
    result = spawnSync(process.execPath, [path.join(repo, 'dsh-import.mjs'), ...args], {
      cwd: repo,
      env: { ...process.env, ...env },
      stdio: fds,
      timeout: 60000,
    });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  return {
    status: result.status,
    stdout: fs.readFileSync(outFile, 'utf8'),
    stderr: fs.readFileSync(errFile, 'utf8'),
  };
}

{
  const { home, ws } = freshEnv('cli');
  const env = { DSH_HOME: home };
  const cli = runCli(['--json', '--pick', '1', '--branch', 'longest', zipPath, '--workspace', ws], env);
  const parsed = parseLines(cli.stdout);
  check('CLI --branch longest --json 退出码 0', cli.status === 0, `${cli.status} ${cli.stderr}`);
  check('CLI --branch longest --json 恰好一行 outcome 且合法', parsed.ok && parsed.outcome?.outcome?.ok === true, cli.stdout.slice(0, 300));
  const value = parsed.outcome?.outcome?.value;
  check('CLI outcome.created[0].branch.rule=longest / leaf 8', value?.created?.[0]?.branch?.rule === 'longest' && value?.created?.[0]?.branch?.leafId === 8, JSON.stringify(value?.created?.[0]?.branch));

  const human = runCli(['--list-sessions', zipPath], env);
  check('--list-sessions 人类输出显示分支数与已导入标记', human.status === 0 && human.stdout.includes('3 个分支') && human.stdout.includes('[已导入 → session-'), human.stdout.slice(0, 400));
  const json = runCli(['--json', '--list-sessions', zipPath], env);
  const listed = parseLines(json.stdout);
  const rows = listed.outcome?.outcome?.value?.officialSessions?.[0]?.sessions ?? [];
  check('--list-sessions --json：单行 outcome，sessions[].branches=3', listed.ok && listed.outcome?.outcome?.ok === true && rows[0]?.branches === 3, JSON.stringify(rows.map((r) => [r.id, r.branches])));
  check('--list-sessions --json：已导入会话带 imported 标记，未导入为 null', rows[0]?.imported?.sessionId && rows[1]?.imported === null, JSON.stringify(rows.map((r) => [r.id, r.imported])));
  check('--list-sessions --json：只输出 NDJSON（无人类日志）', !json.stdout.includes('官方导出：') && !json.stdout.includes('PASS'));
}

for (const base of createdRoots) {
  try {
    removeTree(base);
  } catch {
    /* 忽略清理失败 */
  }
}
removeTree(root);

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}
const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
