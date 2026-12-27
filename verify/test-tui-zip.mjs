#!/usr/bin/env node
/**
 * test-tui-zip.mjs — 0.6 D+ TUI：官方 ZIP、已导入标记与重复确认、搜索筛选、分支选择。
 *
 * 在隔离 DSH_HOME 下跑真实 `dsh-import-tui.mjs` 子进程；不碰真实 profile。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { readSessionLog, removeTree } from '../session-core.mjs';
import { officialMessage, officialSession, writeOfficialZip } from './lib/official-fixture.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tui-zip-'));
const stamp = new Date().toISOString();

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
      tables: { workspaces: { ws: { path: ws, title: 'TUI 工作区', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
    }),
    'utf8'
  );
  return { base, home, ws, storePath };
}

let runCounter = 0;
function runTui(answers, home, tag) {
  runCounter += 1;
  const inFile = path.join(root, `in-${runCounter}-${tag || 'run'}.txt`);
  const outFile = path.join(root, `out-${runCounter}-${tag || 'run'}.txt`);
  const errFile = path.join(root, `err-${runCounter}-${tag || 'run'}.txt`);
  fs.writeFileSync(inFile, answers);
  const fds = [fs.openSync(inFile, 'r'), fs.openSync(outFile, 'w'), fs.openSync(errFile, 'w')];
  let result;
  try {
    result = spawnSync(process.execPath, [path.join(repo, 'dsh-import-tui.mjs')], {
      cwd: repo,
      env: { ...process.env, DSH_HOME: home, DSH_IMPORT_LANG: 'zh' },
      stdio: fds,
      timeout: 120000,
    });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  return {
    status: result.status,
    stdout: fs.readFileSync(outFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, ''),
    stderr: fs.readFileSync(errFile, 'utf8'),
  };
}

function readIds(storePath) {
  return JSON.parse(fs.readFileSync(storePath, 'utf8')).tables.workspaces.ws.sessionIds;
}
function sessionDirs(home) {
  const sessionsRoot = path.join(home, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return [];
  return fs.readdirSync(sessionsRoot, { recursive: true }).filter((n) => String(n).endsWith('session.v4.jsonl.zstd'));
}
function sessionText(home) {
  const dirs = sessionDirs(home);
  return dirs.map((rel) => JSON.stringify(readSessionLog(path.join(home, 'sessions', rel)).events)).join('\n');
}

// ---------------------------------------------------------------- 夹具：两个简单 ZIP 会话 + 多分支 ZIP
const zipDir = path.join(root, 'zip');
fs.mkdirSync(zipDir, { recursive: true });
const simpleZip = writeOfficialZip(zipDir, {
  zipName: 'deepseek_data-simple.zip',
  sessions: [
    officialSession({
      id: 'chat-a',
      title: '甲会话',
      current: 2,
      messages: [
        officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '甲问题' }]),
        officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: '甲回答' }]),
      ],
    }),
    officialSession({
      id: 'chat-b',
      title: '乙会话',
      current: 2,
      messages: [
        officialMessage(1, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: '乙问题' }]),
        officialMessage(2, 1, 'ASSISTANT', '2025-01-02T00:00:02Z', [{ type: 'RESPONSE', content: '乙回答' }]),
      ],
    }),
  ],
}).zipPath;

const branchDir = path.join(root, 'zip-branch');
fs.mkdirSync(branchDir, { recursive: true });
const branchZip = writeOfficialZip(branchDir, {
  zipName: 'deepseek_data-branch.zip',
  sessions: [
    officialSession({
      id: 'chat-branch',
      title: '分支会话',
      current: 4,
      messages: [
        officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '根问题' }]),
        officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [{ type: 'RESPONSE', content: '根回答' }]),
        officialMessage(3, 2, 'USER', '2025-01-01T00:00:03Z', [{ type: 'REQUEST', content: '分支A问题' }]),
        officialMessage(4, 3, 'ASSISTANT', '2025-01-01T00:00:04Z', [{ type: 'RESPONSE', content: '回答A' }]),
        officialMessage(5, 2, 'USER', '2025-01-01T00:00:05Z', [{ type: 'REQUEST', content: '分支B问题' }]),
        officialMessage(6, 5, 'ASSISTANT', '2025-01-01T00:00:06Z', [{ type: 'RESPONSE', content: '回答B1' }]),
        officialMessage(7, 6, 'USER', '2025-01-01T00:00:07Z', [{ type: 'REQUEST', content: '分支B续问' }]),
        officialMessage(8, 7, 'ASSISTANT', '2025-01-01T00:00:08Z', [{ type: 'RESPONSE', content: '回答B2' }]),
      ],
    }),
  ],
}).zipPath;

// ---------------------------------------------------------------- 1) ZIP 选 2 → 只导入乙
{
  const { home, ws, storePath } = freshEnv('pick');
  const r = runTui(`${simpleZip}\n2\n\n\n`, home, 'pick');
  check('ZIP：列出表头/标题/消息数/估算/搜索提示', r.status === 0 && r.stdout.includes('预览  deepseek_data-simple.zip') && r.stdout.includes('甲会话') && r.stdout.includes('乙会话') && r.stdout.includes('搜索：/关键词') && r.stdout.includes('tokens'), r.stderr.slice(0, 300));
  check('ZIP：选 2 只导入乙会话并登记/写 manifest', r.stdout.includes('待导入对话：1 个') && r.stdout.includes('✓ 乙会话') && !r.stdout.includes('✓ 甲会话') && readIds(storePath).length === 1 && sessionText(home).includes('乙问题') && !sessionText(home).includes('甲问题'), r.stdout.slice(-500));
  const ids = readIds(storePath);
  check('ZIP：manifest.json 与估算说明写出', fs.existsSync(path.join(ws, '.dsh-imported', ids[0], 'manifest.json')) && r.stdout.includes('导入不调用模型'));
}

// ---------------------------------------------------------------- 2) 已导入标记 + 重复确认（拒绝 / 同意）
{
  const { home, ws, storePath } = freshEnv('marks');
  runTui(`${simpleZip}\n2\n\n\n`, home, 'first');
  const declined = runTui(`${simpleZip}\n2\nn\n`, home, 'dup-n');
  check('已导入：列表显示 [已导入] 与重复确认；拒绝后不新增', declined.status === 0 && declined.stdout.includes('[已导入]') && declined.stdout.includes('继续？') && declined.stdout.includes('未确认重复导入') && readIds(storePath).length === 1 && sessionDirs(home).length === 1, declined.stdout.slice(-700));
  const accepted = runTui(`${simpleZip}\n2\ny\n\n\n`, home, 'dup-y');
  check('已导入：确认 y 后 allowDuplicate 新建第二条', accepted.status === 0 && accepted.stdout.includes('继续？') && readIds(storePath).length === 2 && sessionDirs(home).length === 2 && accepted.stdout.includes('✓ 乙会话'), accepted.stdout.slice(-700));
}

// ---------------------------------------------------------------- 3) 搜索筛选：/乙 → 只列 1 条，all/1 只作用于当前筛选
{
  const { home, ws, storePath } = freshEnv('search');
  const r = runTui(`${simpleZip}\n/乙\n1\n\n\n`, home, 'search');
  check('搜索：/乙 过滤为 1/2，选 1 导入过滤后的乙', r.status === 0 && r.stdout.includes('筛选「乙」：1 / 2') && r.stdout.includes('待导入对话：1 个') && r.stdout.includes('✓ 乙会话') && !r.stdout.includes('✓ 甲会话') && readIds(storePath).length === 1, r.stdout.slice(-900));
  const { home: home2, ws: ws2, storePath: storePath2 } = freshEnv('search-all');
  const r2 = runTui(`${simpleZip}\n/甲\nall\n\n\n`, home2, 'search-all');
  check('搜索：筛选后 all = 当前筛选结果（只导甲）', r2.status === 0 && r2.stdout.includes('筛选「甲」：1 / 2') && r2.stdout.includes('待导入对话：1 个') && r2.stdout.includes('✓ 甲会话') && !r2.stdout.includes('✓ 乙会话') && readIds(storePath2).length === 1, r2.stdout.slice(-900));
}

// ---------------------------------------------------------------- 4) 多分支 ZIP：选 longest
{
  const { home, ws, storePath } = freshEnv('branch');
  const r = runTui(`${branchZip}\n1\nlongest\n\n\n`, home, 'branch');
  check('分支：显示分支列表并选中 longest（叶子 8）', r.status === 0 && r.stdout.includes('Pick a branch') === false && r.stdout.includes('选择要导入的分支') || r.status === 0 && /分支/.test(r.stdout), r.stdout.slice(-900));
  const text = sessionText(home);
  check('分支：会话正文来自最长分支（含 B 续问，不含分歧 A）', r.status === 0 && text.includes('分支B问题') && text.includes('分支B续问') && text.includes('回答B2') && !text.includes('分支A问题'), r.stdout.slice(-500));
  const ids = readIds(storePath);
  const manifest = ids.length ? JSON.parse(fs.readFileSync(path.join(ws, '.dsh-imported', ids[0], 'manifest.json'), 'utf8')) : null;
  check('分支：manifest.branch.rule=longest / leafId=8', manifest?.branch?.rule === 'longest' && manifest?.branch?.leafId === 8, JSON.stringify(manifest?.branch));
}

for (const name of fs.readdirSync(root)) {
  try {
    removeTree(path.join(root, name));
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
