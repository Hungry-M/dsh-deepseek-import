#!/usr/bin/env node
/**
 * test-dedupe.mjs — 0.6 去重 v2（同批去重 + 账本 skip/replace/allowDuplicate + dry-run + 历史）。
 *
 * 覆盖：
 * - 同批重复（同 conversationId 多份）：保留更优/靠前的一份，其余 skipped duplicate-in-run；allowDuplicate 也生效；
 * - 账本：相同内容 → already-imported/identical（不写账本）；allowDuplicate / --dedupe=all → duplicate-allowed（顶层保持最优）；
 * - 较新/更全的候选 → 替换记录（旧会话与旧旁挂保留，不自动删除）；较旧/更少/来源优先级低/平局 → already-imported 对应 detail；
 * - 来源优先级：official-zip > extension-json；平局 existing 胜；
 * - dry-run 只读（planned / skipped / 不写会话 / 不写账本 / 不建旁挂）；
 * - 账本 schema + history + options + 指纹；manifest 回退标记；过期标记（会话被删）被忽略。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { removeTree } from '../session-core.mjs';
import { loadLedger, readImportedMarks } from '../import-ledger.mjs';
import { officialMessage, officialSession, writeOfficialZip } from './lib/official-fixture.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dedupe-'));
const stamp = new Date().toISOString();
const { runImport } = await import('../dsh-import.mjs');

const bases = [];
let envCounter = 0;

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
      tables: { workspaces: { ws: { path: ws, title: 'ws-dedupe', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
    }),
    'utf8'
  );
  bases.push(base);
  process.env.DSH_HOME = home;
  return { base, home, ws };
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

let fileCounter = 0;
function writeExport(dir, tag, conversations) {
  fileCounter += 1;
  const file = path.join(dir, `${String(fileCounter).padStart(2, '0')}-${tag}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ format: 'dsh-deepseek-export', version: 1, exportedAt: stamp, source: 'test', conversations }, null, 2),
    'utf8'
  );
  return file;
}

function msgs(pairs) {
  return pairs.map(([role, content]) => ({ role, content }));
}

function ledgerOf(home) {
  return loadLedger({ dshHome: home });
}

function sessionDirs(home) {
  const sessionsRoot = path.join(home, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return [];
  const out = [];
  for (const project of fs.readdirSync(sessionsRoot)) {
    const dir = path.join(sessionsRoot, project);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('session-')) out.push(path.join(dir, name));
    }
  }
  return out;
}

function sidecarDir(ws, sessionId) {
  return path.join(ws, '.dsh-imported', sessionId);
}

// ---------------------------------------------------------------- 1) 同批重复（默认 & allowDuplicate）
{
  const { home, ws } = freshEnv('same-run');
  const file = writeExport(root, 'dups', [
    { id: 'dup', title: '短文', updatedAt: '2025-01-01T00:00:00Z', messages: msgs([['user', '短问'], ['assistant', '短答']]) },
    { id: 'dup', title: '长文', updatedAt: '2025-01-01T00:00:00Z', messages: msgs([['user', '长问'], ['assistant', '长答1'], ['user', '长问2'], ['assistant', '长答2']]) },
  ]);
  const result = await importQuiet({ files: [file], workspacePath: ws });
  check('同批重复：只导入 1 个会话（保留更全的长文）', result.created.length === 1 && result.created[0].title === '长文', JSON.stringify(result.created.map((c) => c.title)));
  const dupSkip = result.skipped.find((s) => s.reason === 'duplicate-in-run');
  check('同批重复：另一个进 skipped(duplicate-in-run) 且带 detail', Boolean(dupSkip) && dupSkip.conversationId === 'dup' && typeof dupSkip.detail === 'string', JSON.stringify(result.skipped));
  check('同批重复：alreadyImported 不含 duplicate-in-run', result.alreadyImported.length === 0);
  check('同批重复：只写 1 个会话目录', sessionDirs(home).length === 1, String(sessionDirs(home).length));

  const file2 = writeExport(root, 'dups-allow', [
    { id: 'dup2', title: '同批A', messages: msgs([['user', '甲问'], ['assistant', '甲答']]) },
    { id: 'dup2', title: '同批B', messages: msgs([['user', '乙问'], ['assistant', '乙答']]) },
  ]);
  const allow = await importQuiet({ files: [file2], workspacePath: ws, allowDuplicate: true });
  check('同批重复在 allowDuplicate 下仍只保留一份', allow.created.length === 1 && allow.skipped.filter((s) => s.reason === 'duplicate-in-run').length === 1, JSON.stringify(allow.skipped));
}

// ---------------------------------------------------------------- 2) 相同内容 skip / allowDuplicate / 历史
{
  const { home, ws } = freshEnv('identical');
  const file = writeExport(root, 'a', [{ id: 'a', title: 'A 对话', updatedAt: '2025-01-01T00:00:00Z', messages: msgs([['user', '你好 A'], ['assistant', '回答 A']]) }]);
  const first = await importQuiet({ files: [file], workspacePath: ws });
  const firstId = first.created[0]?.sessionId;
  check('首次导入成功', Boolean(firstId) && first.dedupe === undefined && first.created[0].dedupe?.action === 'import', JSON.stringify(first.created[0]?.dedupe));
  const ledgerFile = path.join(home, 'storages', 'dsh-deepseek-import', 'imports.json');
  check('账本文件写在 $DSH_HOME/storages/dsh-deepseek-import/imports.json', fs.existsSync(ledgerFile));

  const second = await importQuiet({ files: [file], workspacePath: ws });
  check('再次导入相同内容：created 为空', second.created.length === 0, JSON.stringify(second.created));
  const skip = second.skipped[0];
  check(
    '相同内容 → skipped already-imported / identical / existingSessionId',
    skip?.reason === 'already-imported' && skip?.detail === 'identical' && skip?.existingSessionId === firstId && skip?.existingWorkspacePath === ws,
    JSON.stringify(second.skipped)
  );
  check('alreadyImported 单独列出', second.alreadyImported.length === 1 && second.alreadyImported[0].existingSessionId === firstId, JSON.stringify(second.alreadyImported));
  check('跳过时不写账本（updated:false / 历史仍 1 条）', second.ledger?.updated === false && ledgerOf(home).imports.a.history.length === 1, JSON.stringify(second.ledger));
  check('跳过后没有新增会话目录', sessionDirs(home).length === 1, String(sessionDirs(home).length));

  // allowDuplicate：再导入一份，账本顶层保持原会话（平局 existing 胜）
  const dup = await importQuiet({ files: [file], workspacePath: ws, allowDuplicate: true });
  const dupId = dup.created[0]?.sessionId;
  check('allowDuplicate：再导入一份新会话', dup.created.length === 1 && dupId && dupId !== firstId, JSON.stringify(dup.created.map((c) => c.sessionId)));
  check('allowDuplicate：created[].dedupe.action=duplicate-allowed', dup.created[0]?.dedupe?.action === 'duplicate-allowed', JSON.stringify(dup.created[0]?.dedupe));
  check('allowDuplicate：两个会话目录都在', sessionDirs(home).length === 2 && fs.existsSync(sidecarDir(ws, firstId)) && fs.existsSync(sidecarDir(ws, dupId)));
  const ledgerDup = ledgerOf(home);
  check('allowDuplicate：账本顶层仍是原会话（最优/平局保留原有）', ledgerDup.imports.a.sessionId === firstId && ledgerDup.imports.a.history.length === 2, JSON.stringify({ top: ledgerDup.imports.a.sessionId, history: ledgerDup.imports.a.history.map((h) => h.sessionId) }));
  check('allowDuplicate：history 含两份导入', ledgerDup.imports.a.history.some((h) => h.sessionId === firstId) && ledgerDup.imports.a.history.some((h) => h.sessionId === dupId));

  // --dedupe=all 等价于 allowDuplicate
  const fileB = writeExport(root, 'b', [{ id: 'b', title: 'B 对话', updatedAt: '2025-01-02T00:00:00Z', messages: msgs([['user', 'B 问'], ['assistant', 'B 答']]) }]);
  const b1 = await importQuiet({ files: [fileB], workspacePath: ws });
  const b2 = await importQuiet({ files: [fileB], workspacePath: ws, dedupe: 'all' });
  check('dedupe=all 等价 allowDuplicate', b2.created.length === 1 && b2.created[0].dedupe?.action === 'duplicate-allowed' && b2.created[0].sessionId !== b1.created[0].sessionId);
  check('dedupe=all 账本顶层仍是第一次导入', ledgerOf(home).imports.b.sessionId === b1.created[0].sessionId && ledgerOf(home).imports.b.history.length === 2);
}

// ---------------------------------------------------------------- 3) 较新替换（旧会话/旧旁挂保留）→ 较旧跳过
{
  const { home, ws } = freshEnv('replace');
  const oldFile = writeExport(root, 'c-old', [{ id: 'c', title: 'C 旧版', updatedAt: '2025-01-01T00:00:00Z', messages: msgs([['user', '旧问'], ['assistant', '旧答']]) }]);
  const newFile = writeExport(root, 'c-new', [{ id: 'c', title: 'C 新版', updatedAt: '2025-02-01T00:00:00Z', messages: msgs([['user', '新问'], ['assistant', '新答1'], ['user', '新问2'], ['assistant', '新答2']]) }]);
  const first = await importQuiet({ files: [oldFile], workspacePath: ws });
  const oldId = first.created[0].sessionId;
  const second = await importQuiet({ files: [newFile], workspacePath: ws });
  const newId = second.created[0]?.sessionId;
  check('较新候选：导入成功并替换记录', second.created.length === 1 && newId !== oldId, String(newId));
  check('created[].dedupe：replaced + previousSessionId', second.created[0]?.dedupe?.action === 'replaced' && second.created[0]?.dedupe?.previousSessionId === oldId, JSON.stringify(second.created[0]?.dedupe));
  check('替换：旧会话目录仍在（不自动删除）', fs.existsSync(path.join(home, 'sessions', fs.readdirSync(path.join(home, 'sessions'))[0], oldId)) && fs.readdirSync(path.join(home, 'sessions', fs.readdirSync(path.join(home, 'sessions'))[0])).length === 2);
  check('替换：旧旁挂目录仍在', fs.existsSync(sidecarDir(ws, oldId)) && fs.existsSync(sidecarDir(ws, newId)));
  const ledger = ledgerOf(home);
  check('替换：账本顶层换成新会话，旧导入进 history', ledger.imports.c.sessionId === newId && ledger.imports.c.title === 'C 新版' && ledger.imports.c.history.length === 2 && ledger.imports.c.history.some((h) => h.sessionId === oldId), JSON.stringify({ top: ledger.imports.c.sessionId, history: ledger.imports.c.history.map((h) => h.sessionId) }));
  check('替换：messageCount=当前选中分支消息数（4）', ledger.imports.c.messageCount === 4 && ledger.imports.c.turnCount === 2, JSON.stringify({ mc: ledger.imports.c.messageCount, tc: ledger.imports.c.turnCount }));

  const older = await importQuiet({ files: [oldFile], workspacePath: ws });
  const skip = older.skipped[0];
  check('较旧候选：skip / already-imported / existing-newer', older.created.length === 0 && skip?.reason === 'already-imported' && skip?.detail === 'existing-newer' && skip?.existingSessionId === newId, JSON.stringify(older.skipped));
  check('较旧候选：alreadyImported 含它', older.alreadyImported.length === 1 && older.alreadyImported[0].detail === 'existing-newer');
  check('较旧候选：不写账本', older.ledger?.updated === false && ledgerOf(home).imports.c.sessionId === newId);
}

// ---------------------------------------------------------------- 4) 更少消息 → existing-more-complete
{
  const { ws } = freshEnv('more-complete');
  const full = writeExport(root, 'd-full', [{ id: 'd', title: 'D 完整', updatedAt: '2025-03-01T00:00:00Z', messages: msgs([['user', '问1'], ['assistant', '答1'], ['user', '问2'], ['assistant', '答2']]) }]);
  const short = writeExport(root, 'd-short', [{ id: 'd', title: 'D 精简', updatedAt: '2025-03-01T00:00:00Z', messages: msgs([['user', '另一个问'], ['assistant', '另一个答']]) }]);
  const first = await importQuiet({ files: [full], workspacePath: ws });
  const second = await importQuiet({ files: [short], workspacePath: ws });
  check('较少消息且同时间：existing-more-complete 跳过', second.created.length === 0 && second.skipped[0]?.detail === 'existing-more-complete' && second.skipped[0]?.existingSessionId === first.created[0].sessionId, JSON.stringify(second.skipped));
}

// ---------------------------------------------------------------- 5) 来源优先级
{
  const zipDir = path.join(root, 'src-zip');
  fs.mkdirSync(zipDir, { recursive: true });
  const official = officialSession({
    id: 'chat-src',
    title: '来源优先级',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2025-04-01T00:00:01Z', [{ type: 'REQUEST', content: '官方新内容' }]),
      officialMessage(2, 1, 'ASSISTANT', '2025-04-01T00:00:02Z', [{ type: 'RESPONSE', content: '官方新回答' }]),
    ],
  });
  const { zipPath } = writeOfficialZip(zipDir, {
    sessions: [official],
    index: [{ id: 'chat-src', inserted_at: '2025-04-01T00:00:00Z', updated_at: '2025-04-01T00:00:00Z' }],
    zipName: 'deepseek_data-src.zip',
  });
  const jsonFile = writeExport(root, 'src-json', [{ id: 'chat-src', title: '来源优先级 JSON', updatedAt: '2025-04-01T00:00:00Z', messages: msgs([['user', '网页旧内容'], ['assistant', '网页旧回答']]) }]);

  // 官方先导入 → 扩展 JSON（更晚/同级但来源低）被 existing-source-priority 跳过
  {
    const { ws } = freshEnv('src-priority');
    const first = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'] });
    const second = await importQuiet({ files: [jsonFile], workspacePath: ws });
    check('来源优先级：已导入官方后，同时间同消息数的扩展 JSON 被跳过', second.created.length === 0 && second.skipped[0]?.detail === 'existing-source-priority' && second.skipped[0]?.existingSessionId === first.created[0].sessionId, JSON.stringify(second.skipped));
  }
  // 扩展先导入 → 官方更优 → 替换
  {
    const { ws } = freshEnv('src-replace');
    const first = await importQuiet({ files: [jsonFile], workspacePath: ws });
    const second = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'] });
    check('来源优先级：官方候选更优 → 替换扩展导入', second.created.length === 1 && second.created[0].dedupe?.action === 'replaced' && second.created[0].dedupe?.previousSessionId === first.created[0].sessionId, JSON.stringify(second.created[0]?.dedupe));
  }
}

// ---------------------------------------------------------------- 6) 平局 → existing-tie
{
  const dir = path.join(root, 'tie-zip');
  fs.mkdirSync(dir, { recursive: true });
  const make = (content) =>
    officialSession({
      id: 'chat-tie',
      title: '平局',
      current: 2,
      messages: [
        officialMessage(1, null, 'USER', '2025-05-01T00:00:01Z', [{ type: 'REQUEST', content: content[0] }]),
        officialMessage(2, 1, 'ASSISTANT', '2025-05-01T00:00:02Z', [{ type: 'RESPONSE', content: content[1] }]),
      ],
    });
  const { zipPath } = writeOfficialZip(dir, {
    sessions: [make(['平局问甲', '平局答甲'])],
    index: [{ id: 'chat-tie', inserted_at: '2025-05-01T00:00:00Z', updated_at: '2025-05-01T00:00:00Z' }],
    zipName: 'deepseek_data-tie1.zip',
  });
  const { zipPath: zipPath2 } = writeOfficialZip(dir, {
    sessions: [make(['平局问乙', '平局答乙'])],
    index: [{ id: 'chat-tie', inserted_at: '2025-05-01T00:00:00Z', updated_at: '2025-05-01T00:00:00Z' }],
    zipName: 'deepseek_data-tie2.zip',
  });
  const { ws } = freshEnv('tie');
  const first = await importQuiet({ files: [zipPath], workspacePath: ws, pick: ['1'] });
  const second = await importQuiet({ files: [zipPath2], workspacePath: ws, pick: ['1'] });
  check('同时间/同消息数/同来源且内容不同：existing-tie 跳过', second.created.length === 0 && second.skipped[0]?.detail === 'existing-tie' && second.skipped[0]?.existingSessionId === first.created[0].sessionId, JSON.stringify(second.skipped));
}

// ---------------------------------------------------------------- 7) 相同内容不同选项：按 content 指纹跳过 identical
{
  const { ws } = freshEnv('options');
  const file = writeExport(root, 'opt', [{ id: 'opt', title: '选项', messages: [{ role: 'user', content: '带思考的问题' }, { role: 'assistant', content: '回答', thinking: '一段思考' }] }]);
  const first = await importQuiet({ files: [file], workspacePath: ws });
  const second = await importQuiet({ files: [file], workspacePath: ws, thinking: true });
  check('内容相同、仅选项不同 → identical 跳过（内容指纹优先）', second.created.length === 0 && second.skipped[0]?.detail === 'identical' && second.skipped[0]?.existingSessionId === first.created[0].sessionId, JSON.stringify(second.skipped));
}

// ---------------------------------------------------------------- 8) dry-run 只读
{
  const { home, ws } = freshEnv('dry-run');
  const file = writeExport(root, 'dry', [{ id: 'dry', title: '干跑对话', updatedAt: '2025-06-01T00:00:00Z', messages: msgs([['user', '干跑问'], ['assistant', '干跑答']]) }]);
  const ledgerFile = path.join(home, 'storages', 'dsh-deepseek-import', 'imports.json');
  const dry = await importQuiet({ files: [file], workspacePath: ws, dryRun: true });
  check('dry-run：created 为空，planned 标 import', dry.created.length === 0 && dry.dryRun === true && dry.planned?.length === 1 && dry.planned[0].action === 'import' && dry.planned[0].conversationId === 'dry', JSON.stringify(dry.planned));
  check('dry-run：带 estimate（tokens > 0）', dry.planned[0]?.estimate?.tokens > 0 && typeof dry.planned[0]?.estimate?.label === 'string', JSON.stringify(dry.planned[0]?.estimate));
  check('dry-run：不写会话/旁挂/账本，workspace.json 不变', sessionDirs(home).length === 0 && !fs.existsSync(path.join(ws, '.dsh-imported')) && !fs.existsSync(ledgerFile));
  check('dry-run：outcome attachments/ledger 不虚报', dry.attachments?.saved === 0 && dry.ledger?.updated === false && dry.ledger?.path === ledgerFile);

  const real = await importQuiet({ files: [file], workspacePath: ws });
  const ledgerBefore = fs.readFileSync(ledgerFile, 'utf8');
  const dry2 = await importQuiet({ files: [file], workspacePath: ws, dryRun: true });
  check('dry-run 已导入：planned 标 skip/already-imported，skipped 含它', dry2.created.length === 0 && dry2.planned[0]?.action === 'skip' && dry2.planned[0]?.reason === 'already-imported' && dry2.skipped[0]?.reason === 'already-imported' && dry2.skipped[0]?.existingSessionId === real.created[0].sessionId, JSON.stringify(dry2.planned));
  check('dry-run 已导入：不改账本、不新增会话', fs.readFileSync(ledgerFile, 'utf8') === ledgerBefore && sessionDirs(home).length === 1 && dry2.alreadyImported.length === 1);
}

// ---------------------------------------------------------------- 9) 账本 schema / 指纹 / options
{
  const { home, ws } = freshEnv('schema');
  const file = writeExport(root, 'schema', [{ id: 'schema', title: '账本结构', updatedAt: '2025-07-01T00:00:00Z', createdAt: '2025-06-01T00:00:00Z', messages: msgs([['user', '结构问'], ['assistant', '结构答']]) }]);
  const result = await importQuiet({ files: [file], workspacePath: ws, thinking: true, tail: 5 });
  const ledger = ledgerOf(home);
  const record = ledger.imports.schema;
  check('账本 version=1 / imports 按 conversationId', ledger.version === 1 && record?.conversationId === 'schema');
  check('账本 record：sessionId/title/workspace/source/importedAt', record?.sessionId === result.created[0].sessionId && record?.title === '账本结构' && record?.workspace?.id === 'ws' && record?.workspace?.path === ws && record?.source?.type === 'extension-json' && record?.source?.path === file && typeof record?.importedAt === 'string' && !Number.isNaN(Date.parse(record.importedAt)), JSON.stringify(record && { s: record.sessionId, title: record.title, ws: record.workspace, src: record.source, at: record.importedAt }));
  check('账本 record：source.updatedAt 来自会话 updatedAt', record?.source?.updatedAt === Date.parse('2025-07-01T00:00:00Z') && record?.source?.createdAt === Date.parse('2025-06-01T00:00:00Z'), JSON.stringify(record?.source));
  check('账本 record：content/definition 指纹都是 sha256:', /^sha256:[0-9a-f]{64}$/.test(record?.fingerprint?.content || '') && /^sha256:[0-9a-f]{64}$/.test(record?.fingerprint?.definition || ''), JSON.stringify(record?.fingerprint));
  check('账本 record：messageCount/turnCount 为选中分支（截断前）2/1', record?.messageCount === 2 && record?.turnCount === 1, JSON.stringify([record?.messageCount, record?.turnCount]));
  check('账本 record：options 记录导入选项', record?.options?.thinking === true && record?.options?.tail === 5 && record?.options?.archive === 'full' && record?.options?.branch === 'full' && record?.options?.keepAll === false && record?.options?.textOnly === false, JSON.stringify(record?.options));
  check('账本 record：history 含本次导入', Array.isArray(record?.history) && record.history.length === 1 && record.history[0].sessionId === record.sessionId);
  check('outcome.ledger 报 updated:true 与路径', result.ledger?.updated === true && result.ledger?.path?.endsWith('imports.json'), JSON.stringify(result.ledger));
  check('outcome 顶层字段兼容 0.5：workspace/created/dryRun', Boolean(result.workspace?.path === ws && result.created[0]?.file && result.dryRun === false));
  check('created[] 含 source/dedupe/archive/attachments/estimate/turns', result.created[0]?.conversationId === 'schema' && result.created[0]?.source?.type === 'extension-json' && result.created[0]?.dedupe?.action === 'import' && typeof result.created[0]?.archive?.manifest === 'boolean' && result.created[0]?.attachments?.mode && result.created[0]?.estimate?.tokens > 0 && result.created[0]?.turns === 1, JSON.stringify({ keys: Object.keys(result.created[0] || {}) }));
}

// ---------------------------------------------------------------- 10) manifest 回退标记 & 过期标记
{
  const { home, ws } = freshEnv('manifest-fallback');
  const file = writeExport(root, 'fallback', [{ id: 'fallback', title: '清单回退', updatedAt: '2025-08-01T00:00:00Z', messages: msgs([['user', '回退问'], ['assistant', '回退答']]) }]);
  const first = await importQuiet({ files: [file], workspacePath: ws });
  const sessionId = first.created[0].sessionId;
  const manifestFile = path.join(sidecarDir(ws, sessionId), 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  check('manifest 始终写出且 schema 正确', manifest.format === 'dsh-deepseek-import/manifest' && manifest.version === 1 && manifest.conversationId === 'fallback' && manifest.sessionId === sessionId && manifest.fingerprint?.content === ledgerOf(home).imports.fallback.fingerprint.content && manifest.files && manifest.attachments && manifest.estimate, JSON.stringify({ format: manifest.format, fp: manifest.fingerprint }));
  // 删掉账本 → 靠 manifest 回退识别已导入
  fs.rmSync(path.join(home, 'storages', 'dsh-deepseek-import', 'imports.json'), { force: true });
  fs.rmSync(path.join(home, 'storages', 'dsh-deepseek-import', 'imports.json.bak'), { force: true });
  const marks = readImportedMarks({ dshHome: home, workspacePaths: [ws] });
  check('manifest 回退标记：from=manifest 且内容指纹一致', marks.byConversation.fallback?.from === 'manifest' && marks.byConversation.fallback?.sessionId === sessionId && marks.byConversation.fallback?.contentFingerprint === manifest.fingerprint.content, JSON.stringify(marks.byConversation.fallback));
  const second = await importQuiet({ files: [file], workspacePath: ws });
  check('账本丢失后仍按 manifest 标记跳过 identical', second.created.length === 0 && second.skipped[0]?.reason === 'already-imported' && second.skipped[0]?.detail === 'identical' && second.skipped[0]?.existingSessionId === sessionId, JSON.stringify(second.skipped));
  check('全部跳过时不重建账本', !fs.existsSync(path.join(home, 'storages', 'dsh-deepseek-import', 'imports.json')));

  // 删除会话目录 → 标记过期 → 允许重新导入（账本/清单里的旧标记被忽略）
  const projectDir = path.join(home, 'sessions', fs.readdirSync(path.join(home, 'sessions'))[0]);
  removeTree(path.join(projectDir, sessionId));
  const third = await importQuiet({ files: [file], workspacePath: ws });
  check('会话被删后过期标记被忽略，重新导入成功', third.created.length === 1 && third.created[0].sessionId !== sessionId, JSON.stringify(third.skipped));
  const ledger = ledgerOf(home);
  check('重新导入后账本记录指向新会话并清理过期会话', ledger.imports.fallback.sessionId === third.created[0].sessionId && ledger.imports.fallback.history.every((h) => h.sessionId === third.created[0].sessionId), JSON.stringify(ledger.imports.fallback.history?.map((h) => h.sessionId)));
}

// ---------------------------------------------------------------- 11) 两次导入多对话：部分替换 / 部分跳过
{
  const { home, ws } = freshEnv('mixed');
  const file1 = writeExport(root, 'mix1', [
    { id: 'm1', title: 'M1', updatedAt: '2025-09-01T00:00:00Z', messages: msgs([['user', 'M1 问'], ['assistant', 'M1 答']]) },
    { id: 'm2', title: 'M2', updatedAt: '2025-09-01T00:00:00Z', messages: msgs([['user', 'M2 问'], ['assistant', 'M2 答']]) },
  ]);
  const file2 = writeExport(root, 'mix2', [
    { id: 'm1', title: 'M1 新', updatedAt: '2025-09-02T00:00:00Z', messages: msgs([['user', 'M1 新问'], ['assistant', 'M1 新答']]) },
    { id: 'm2', title: 'M2', updatedAt: '2025-09-01T00:00:00Z', messages: msgs([['user', 'M2 问'], ['assistant', 'M2 答']]) },
  ]);
  const first = await importQuiet({ files: [file1], workspacePath: ws });
  const second = await importQuiet({ files: [file2], workspacePath: ws });
  check('混合：m1 较新 → 替换导入；m2 相同 → 跳过', second.created.length === 1 && second.created[0].conversationId === 'm1' && second.created[0].dedupe?.action === 'replaced' && second.created[0].dedupe?.previousSessionId === first.created.find((c) => c.conversationId === 'm1')?.sessionId, JSON.stringify(second.created.map((c) => [c.conversationId, c.dedupe])));
  check('混合：skipped 只含 m2（already-imported identical），alreadyImported=1', second.skipped.length === 1 && second.skipped[0].conversationId === 'm2' && second.skipped[0].detail === 'identical' && second.alreadyImported.length === 1, JSON.stringify(second.skipped));
  const ledger = ledgerOf(home);
  check('混合：账本 m1 顶层为新会话（history 2 条）、m2 顶层仍为旧会话', ledger.imports.m1.sessionId === second.created[0].sessionId && ledger.imports.m1.history.length === 2 && ledger.imports.m2.sessionId === first.created.find((c) => c.conversationId === 'm2')?.sessionId, JSON.stringify({ m1: ledger.imports.m1.sessionId, m1h: ledger.imports.m1.history.length, m2: ledger.imports.m2.sessionId }));
}

for (const base of bases) {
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
