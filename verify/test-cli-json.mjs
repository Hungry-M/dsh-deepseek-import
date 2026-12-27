#!/usr/bin/env node
/**
 * test-cli-json.mjs — 0.6 E：`dsh-import --json` NDJSON 行协议（progress → 唯一 outcome）。
 *
 * 覆盖：成功导入 / 重复导入跳过 / --allow-duplicate / dry-run / 错误 outcome / --text-only /
 * --list-sessions 标记 / 非 --json 人类输出回归。全部在隔离 DSH_HOME 下跑真实子进程。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { removeTree } from '../session-core.mjs';
import { parseLines } from '../ndjson.mjs';
import { officialMessage, officialSession, writeOfficialZip } from './lib/official-fixture.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const cli = path.join(repo, 'dsh-import.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cli-json-'));
const stamp = new Date().toISOString();

let envCounter = 0;
function freshEnv(tag) {
  envCounter += 1;
  const base = path.join(root, `env-${envCounter}-${tag}`);
  const home = path.join(base, 'home');
  const ws = path.join(base, 'ws');
  fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'storages', 'workspace.json'),
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: 'ws', workspaceIds: ['ws'], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: { ws: { path: ws, title: 'ws-json', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
    }),
    'utf8'
  );
  return { base, home, ws };
}

function run(args, home, extraEnv = {}) {
  const outFile = path.join(root, `out-${Math.random().toString(36).slice(2)}.txt`);
  const errFile = `${outFile}.err`;
  const fds = [fs.openSync(outFile, 'w'), fs.openSync(errFile, 'w')];
  let result;
  try {
    result = spawnSync(process.execPath, [cli, ...args], {
      cwd: repo,
      env: { ...process.env, DSH_HOME: home, ...extraEnv },
      stdio: ['ignore', fds[0], fds[1]],
      timeout: 120000,
    });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  const stdout = fs.readFileSync(outFile, 'utf8');
  const stderr = fs.readFileSync(errFile, 'utf8');
  return { status: result.status, stdout, stderr, lines: parseLines(stdout) };
}

const fixture = path.join(root, 'two.json');
fs.writeFileSync(
  fixture,
  JSON.stringify({
    format: 'dsh-deepseek-export',
    version: 1,
    exportedAt: stamp,
    source: 'test',
    conversations: [
      { id: 'j1', title: '甲对话', updatedAt: '2025-11-01T00:00:00Z', messages: [{ role: 'user', content: '甲问' }, { role: 'assistant', content: '甲答' }] },
      { id: 'j2', title: '乙对话', updatedAt: '2025-11-02T00:00:00Z', messages: [{ role: 'user', content: '乙问' }, { role: 'assistant', content: '乙答' }] },
    ],
  })
);

// ---------------------------------------------------------------- 1) 成功导入：NDJSON 协议
{
  const { home, ws } = freshEnv('ok');
  const r = run([fixture, '--workspace', ws, '--json'], home);
  check('成功：退出码 0', r.status === 0, r.stderr.slice(0, 300));
  check('成功：所有行都是合法 JSON，恰好一行 outcome 且在最后', r.lines.errors.length === 0 && r.lines.outcomes.length === 1 && r.lines.lines.at(-1)?.type === 'outcome', JSON.stringify({ errors: r.lines.errors, outcomes: r.lines.outcomes.length, types: r.lines.lines.map((x) => x.type) }));
  const outcome = r.lines.outcome.outcome;
  check('成功：outcome.ok=true，value 含 workspace/created/dryRun', outcome.ok === true && outcome.value.workspace?.path === ws && outcome.value.created?.length === 2 && outcome.value.dryRun === false, JSON.stringify(outcome.value && { created: outcome.value.created?.length, dryRun: outcome.value.dryRun }));
  check('成功：created 项含 sessionId/title/conversationId/turns/file/source/dedupe/archive/attachments/estimate', (() => {
    const item = outcome.value.created[0];
    return item.sessionId?.startsWith('session-') && item.title === '甲对话' && item.conversationId === 'j1' && item.turns === 1 && typeof item.file === 'string' && item.source?.type === 'extension-json' && item.dedupe?.action === 'import' && item.archive?.manifest === true && item.attachments?.mode && item.estimate?.tokens > 0;
  })(), JSON.stringify(outcome.value.created[0]));
  const progress = r.lines.lines.filter((x) => x.type === 'progress');
  check('成功：progress 覆盖 scan/attachments/write 且 done≤total 单调', (() => {
    const phases = new Set(progress.map((p) => p.phase));
    return phases.has('scan') && phases.has('write') && progress.every((p) => Number.isFinite(p.done) && Number.isFinite(p.total) && p.done >= 0 && p.done <= p.total)
      && progress.filter((p) => p.phase === 'scan').every((p, i, arr) => i === 0 || p.done >= arr[i - 1].done)
      && progress.filter((p) => p.phase === 'write').every((p, i, arr) => i === 0 || p.done >= arr[i - 1].done);
  })(), JSON.stringify(progress));
  check('成功：stdout 没有人类日志', !r.stdout.includes('待导入对话') && !r.stdout.includes('完成：') && !r.stdout.includes('官方导出选中'), r.stdout.slice(0, 160));
  check('成功：磁盘有 2 个会话与 manifest', (() => {
    const dirs = fs.readdirSync(path.join(home, 'sessions'), { recursive: true }).filter((n) => n.endsWith('session.v4.jsonl.zstd'));
    const side = path.join(ws, '.dsh-imported', outcome.value.created[0].sessionId, 'manifest.json');
    return dirs.length === 2 && fs.existsSync(side);
  })());
}

// ---------------------------------------------------------------- 2) 重复导入：identical → already-imported
{
  const { home, ws } = freshEnv('dup');
  run([fixture, '--workspace', ws, '--json'], home);
  const r = run([fixture, '--workspace', ws, '--json'], home);
  const outcome = r.lines.outcome?.outcome;
  check('重复：退出码 0、ok=true、created 空', r.status === 0 && outcome?.ok === true && outcome.value.created.length === 0, r.stderr.slice(0, 200));
  check('重复：skipped 2 条 already-imported + alreadyImported 2', outcome?.value.skipped?.length === 2 && outcome.value.skipped.every((s) => s.reason === 'already-imported' && s.detail === 'identical') && outcome.value.alreadyImported.length === 2, JSON.stringify(outcome?.value.skipped));
  const r2 = run([fixture, '--workspace', ws, '--allow-duplicate', '--json'], home);
  const o2 = r2.lines.outcome?.outcome;
  check('--allow-duplicate：再导入 2 条（dedupe=duplicate-allowed）', r2.status === 0 && o2?.value.created.length === 2 && o2.value.created.every((c) => c.dedupe?.action === 'duplicate-allowed'), JSON.stringify(o2?.value.created?.map((c) => c.dedupe)));
}

// ---------------------------------------------------------------- 3) dry-run
{
  const { home, ws } = freshEnv('dry');
  const r = run([fixture, '--workspace', ws, '--dry-run', '--json'], home);
  const outcome = r.lines.outcome?.outcome;
  check('dry-run：outcome.value.dryRun=true、created 空、planned 2 条', r.status === 0 && outcome?.ok === true && outcome.value.dryRun === true && outcome.value.created.length === 0 && outcome.value.planned?.length === 2 && outcome.value.planned.every((p) => p.action === 'import'), JSON.stringify(outcome?.value?.planned?.map((p) => p.action)));
  check('dry-run：没有写会话/账本', !fs.existsSync(path.join(home, 'sessions')) || fs.readdirSync(path.join(home, 'sessions'), { recursive: true }).filter((n) => n.endsWith('.zstd')).length === 0);
  check('dry-run：stdout 仍只有 NDJSON', r.lines.outcomes.length === 1 && r.lines.lines.at(-1).type === 'outcome');
}

// ---------------------------------------------------------------- 4) 错误：单行 outcome + 非零退出
{
  const { home, ws } = freshEnv('err');
  const r = run([path.join(root, 'missing.json'), '--workspace', ws, '--json'], home);
  check('错误：退出码 1，stdout 恰好一行 outcome（ok=false, reason=code, message）', r.status === 1 && r.lines.lines.length === 1 && r.lines.outcome?.type === 'outcome' && r.lines.outcome.outcome.ok === false && r.lines.outcome.outcome.error.reason === r.lines.outcome.outcome.error.code && typeof r.lines.outcome.outcome.error.message === 'string' && r.lines.outcome.outcome.error.message.length > 0, r.stdout.slice(0, 300));
  check('错误：stdout 没有 stack / 人类日志（只有一行 outcome）', !r.stdout.includes('    at ') && r.stdout.trim().split(/\r?\n/).length === 1, r.stdout.slice(0, 260));

  const bad = run([fixture, '--workspace', ws, '--dedupe=nope', '--json'], home);
  check('错误：非法 --dedupe → invalid-argument 单行 outcome', bad.status === 1 && bad.lines.lines.length === 1 && bad.lines.outcome?.outcome?.error?.reason === 'invalid-argument', bad.stdout.slice(0, 260));
}

// ---------------------------------------------------------------- 5) --text-only（JSON 附件）
{
  const { home, ws } = freshEnv('textonly');
  const attached = path.join(root, 'attached.json');
  fs.writeFileSync(
    attached,
    JSON.stringify({
      format: 'dsh-deepseek-export',
      version: 1,
      source: 'test',
      conversations: [
        {
          id: 'att',
          title: '带附件',
          messages: [
            { role: 'user', content: '看附件', files: [{ name: 'note.txt', mime: 'text/plain', dataUrl: `data:text/plain;base64,${Buffer.from('attachment-body').toString('base64')}` }] },
            { role: 'assistant', content: '收到' },
          ],
        },
      ],
    })
  );
  const r = run([attached, '--workspace', ws, '--text-only', '--json'], home);
  const outcome = r.lines.outcome?.outcome;
  const created = outcome?.value?.created?.[0];
  check('--text-only：outcome attachments.mode=text-only、saved=0', r.status === 0 && outcome?.ok === true && created?.attachments?.mode === 'text-only' && created.attachments.saved === 0 && created.attachments.omitted === 1, JSON.stringify(created?.attachments));
  check('--text-only：不写附件文件与附件行；memory.md 列名字', (() => {
    const dir = path.join(ws, '.dsh-imported', created.sessionId);
    const files = fs.readdirSync(dir);
    const memory = fs.existsSync(path.join(dir, 'memory.md')) ? fs.readFileSync(path.join(dir, 'memory.md'), 'utf8') : '';
    return !files.some((name) => /note\.txt$/.test(name)) && memory.includes('note.txt') && !files.includes('note.txt');
  })());
  // 会话事件里不应出现附件行
  const zlib = await import('node:zlib');
  const buf = fs.readFileSync(created.file);
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const offs = [];
  for (let i = -1; (i = buf.indexOf(magic, i + 1)) !== -1;) offs.push(i);
  let all = '';
  for (let k = 0; k < offs.length; k++) all += zlib.zstdDecompressSync(buf.subarray(offs[k], offs[k + 1] ?? buf.length)).toString('utf8');
  check('--text-only：会话事件不含 [附件已保存]/[附件未下载]', !all.includes('[附件已保存') && !all.includes('[附件未下载'));
}

// ---------------------------------------------------------------- 6) --list-sessions --json + 已导入标记
{
  const { home, ws } = freshEnv('list');
  const zipDir = path.join(root, 'zip-list');
  fs.mkdirSync(zipDir, { recursive: true });
  const { zipPath } = writeOfficialZip(zipDir, {
    sessions: [
      officialSession({
        id: 'z1',
        title: '官方一',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-12-01T00:00:01Z', [{ type: 'REQUEST', content: '问一' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-12-01T00:00:02Z', [{ type: 'RESPONSE', content: '答一' }]),
        ],
      }),
      officialSession({
        id: 'z2',
        title: '官方二',
        current: 2,
        messages: [
          officialMessage(1, null, 'USER', '2025-12-02T00:00:01Z', [{ type: 'REQUEST', content: '问二' }]),
          officialMessage(2, 1, 'ASSISTANT', '2025-12-02T00:00:02Z', [{ type: 'RESPONSE', content: '答二' }]),
        ],
      }),
    ],
  });
  const first = run([zipPath, '--workspace', ws, '--pick', '1', '--json'], home);
  check('官方 ZIP --json：导入 1 条', first.status === 0 && first.lines.outcome?.outcome?.value?.created?.length === 1, first.stderr.slice(0, 200));
  const listed = run([zipPath, '--list-sessions', '--json'], home);
  const value = listed.lines.outcome?.outcome?.value;
  const rows = value?.officialSessions?.[0]?.sessions ?? [];
  check('--list-sessions --json：单行 outcome，2 条，含分支数与 imported 标记', listed.status === 0 && listed.lines.outcomes.length === 1 && rows.length === 2 && rows[0].id === 'z1' && rows[0].imported?.sessionId && rows[1].imported === null, JSON.stringify(rows.map((x) => [x.id, x.imported ? 'imported' : null])));
  const human = run([zipPath, '--list-sessions'], home);
  check('--list-sessions 人类输出仍可用且显示已导入', human.status === 0 && human.stdout.includes('官方导出：') && human.stdout.includes('[已导入'), human.stdout.slice(0, 200));
}

// ---------------------------------------------------------------- 7) 非 --json 回归
{
  const { home, ws } = freshEnv('human');
  const r = run([fixture, '--workspace', ws], home);
  check('非 --json：人类输出不变、不是 NDJSON', r.status === 0 && r.stdout.includes('完成：') && r.stdout.includes('✓ 甲对话') && !r.stdout.includes('"type":"outcome"'), r.stdout.slice(0, 200));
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
