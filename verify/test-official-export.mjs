#!/usr/bin/env node
/**
 * test-official-export.mjs — 0.5.0 的 D：从官方 deepseek_data-*.zip 里挑会话导入
 *
 * 官方导出的结构（export_format_version 3）：
 *   manifest.json / chat_session_index.json / chat_sessions/<id>.json
 * 这里在临时 DSH_HOME 里造一份这样的 ZIP（自己写 ZIP，不依赖第三方库），
 * 验证：列得出来（标题/更新时间/消息数）、--pick 只导入选中的、未选中的不写、
 * 官方分支（current_message_id）选得对、A 空 system 头、G 时间语义。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { projectKey, readSessionLog, removeTree } from '../session-core.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

// ---------------------------------------------------------------- 最小 ZIP 写入器（stored/deflate）
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  // entries: Array<[name, string|Buffer, 'deflate'|'stored'?]>
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content, how = 'deflate'] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const method = how === 'stored' ? 0 : 8;
    const body = method === 0 ? data : zlib.deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    chunks.push(local, nameBuf, body);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}

function sessionFile({ id, title, messages, current = null }) {
  return JSON.stringify({
    id,
    title,
    inserted_at: '2025-02-01T00:00:00.000Z',
    current_message_id: current,
    messages,
  });
}

const msg = (id, parent, role, when, fragments, status = 'FINISHED') => ({
  id,
  parent_id: parent,
  role,
  status,
  inserted_at: when,
  fragments,
});

// ---------------------------------------------------------------- 造一份官方 ZIP
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-official-'));
const home = path.join(root, 'home');
const ws = path.join(root, '工作区 官方');
fs.mkdirSync(ws, { recursive: true });
fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
process.env.DSH_HOME = home;

const stamp = new Date().toISOString();
fs.writeFileSync(
  path.join(home, 'storages', 'workspace.json'),
  JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'ws', workspaceIds: ['ws'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: { ws: { path: ws, title: 'ws-official', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
  }),
  'utf8'
);

const index = [
  { id: 'chat-1', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-05T00:00:00Z' },
  { id: 'chat-2', inserted_at: '2025-01-02T00:00:00Z', updated_at: '2025-01-04T00:00:00Z' },
  { id: 'chat-3', inserted_at: '2025-01-03T00:00:00Z', updated_at: '2025-01-03T00:00:00Z' },
  { id: 'chat-4', inserted_at: '2025-01-04T00:00:00Z', updated_at: '2025-01-02T00:00:00Z' }, // 文件缺失
  { id: 'chat-5', inserted_at: '2025-01-05T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
];

const sessions = {
  'chat-1': {
    id: 'chat-1',
    title: '第一篇',
    messages: [
      msg(1, null, 'USER', '2025-01-01T00:00:01Z', [{ type: 'REQUEST', content: '问题一' }]),
      msg(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [
        { type: 'THINK', content: '想一想一', elapsed_secs: 1 },
        { type: 'RESPONSE', content: '回答一' },
      ]),
    ],
    current: 2,
  },
  'chat-2': {
    id: 'chat-2',
    title: '第二篇',
    messages: [
      msg(10, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: '问题二' }]),
      msg(11, 10, 'ASSISTANT', '2025-01-02T00:00:02Z', [{ type: 'RESPONSE', content: '回答二' }]),
    ],
    current: 11,
  },
  'chat-3': {
    id: 'chat-3',
    title: '第三篇',
    messages: [
      msg(20, null, 'USER', '2025-01-03T00:00:01Z', [{ type: 'REQUEST', content: '问题三甲' }]),
      msg(21, 20, 'ASSISTANT', '2025-01-03T00:00:02Z', [{ type: 'RESPONSE', content: '回答三甲' }]),
      msg(22, 20, 'USER', '2025-01-03T00:00:03Z', [{ type: 'REQUEST', content: '问题三乙（分支）' }]),
      msg(23, 21, 'USER', '2025-01-03T00:00:04Z', [
        { type: 'REQUEST', content: '问题三乙（当前）' },
        { type: 'FILE', files: [{ id: 'f1', file_name: 'report.pdf', file_size: 123, is_image: false, export_path: null }] },
      ]),
      msg(24, 23, 'ASSISTANT', '2025-01-03T00:00:09Z', [{ type: 'RESPONSE', content: '回答三乙' }]),
    ],
    current: 24,
  },
  'chat-5': {
    id: 'chat-5',
    title: '第五篇',
    messages: [
      msg(30, null, 'USER', '2025-01-05T00:00:01Z', [{ type: 'REQUEST', content: '问题五' }]),
      msg(31, 30, 'ASSISTANT', '2025-01-05T00:00:02Z', [{ type: 'RESPONSE', content: '回答五' }]),
    ],
    current: 31,
  },
};

const zipEntries = [
  ['manifest.json', JSON.stringify({ export_format_version: 3 }), 'stored'],
  ['chat_session_index.json', JSON.stringify(index)],
];
for (const [id, file] of Object.entries(sessions)) zipEntries.push([`chat_sessions/${id}.json`, sessionFile(file)]);
const zipPath = path.join(root, 'deepseek_data-2026.zip');
fs.writeFileSync(zipPath, makeZip(zipEntries));

const { inspectOfficialExport, openExportArchive, loadOfficialConversation } = await import('../official-export.mjs');
const { runImport } = await import('../dsh-import.mjs');

// ---------------------------------------------------------------- 列表
const report = inspectOfficialExport(zipPath);
check('列表有 5 条索引', report.sessions.length === 5, String(report.sessions.length));
check('列表读得到标题', report.sessions[0].title === '第一篇' && report.sessions[2].title === '第三篇');
check('列表读得到更新时间和消息数', report.sessions[2].messageCount === 5 && report.sessions[2].updatedAt === Date.parse('2025-01-03T00:00:00Z'));
check('缺会话文件的条目被标为不可读', report.sessions[3].readable === false && report.sessions[3].error.includes('缺少会话文件'), report.sessions[3].error ?? '');

// ---------------------------------------------------------------- 官方分支选择
const archive = openExportArchive(zipPath);
const conv3 = loadOfficialConversation(archive, 'chat-3');
const texts3 = conv3.messages.map((m) => m.role + ':' + m.content.split('\n')[0]);
check('分支按 current_message_id 选：不含旁支', !JSON.stringify(texts3).includes('分支'), texts3.join(' | '));
check('分支选中当前那条用户消息', texts3.some((t) => t.includes('问题三乙（当前）')), texts3.join(' | '));
const conv1 = loadOfficialConversation(archive, 'chat-1');
check('官方转换保留 thinking', conv1.messages.some((m) => m.role === 'assistant' && m.thinking.includes('想一想')), JSON.stringify(conv1.messages.map((m) => m.thinking)));
check('官方转换保留 FILE 附件名', conv3.messages.some((m) => m.files?.some((f) => f.name === 'report.pdf')), JSON.stringify(conv3.messages.map((m) => m.files)));

// ---------------------------------------------------------------- 只挑 1、3、5 导入
const logs = { log: console.log };
console.log = () => {};
const result = await runImport({ files: [zipPath], workspacePath: ws, pick: ['1', '3', '5'] });
console.log = logs.log;

check('只导入选中的 3 条', result.created?.length === 3, String(result.created?.length));
check('选中的标题正确', result.created.map((c) => c.title).join(',') === '第一篇,第三篇,第五篇', result.created.map((c) => c.title).join(','));
check('没有导入未选中的第二篇', !result.created.some((c) => c.title === '第二篇'));

const store = JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'));
const ids = store.tables.workspaces.ws.sessionIds;
check('workspace.json 只登记了 3 条', ids.length === 3, String(ids.length));

const sessionsRoot = path.join(home, 'sessions');
const dirs = fs.readdirSync(path.join(sessionsRoot, projectKey(ws)));
check('磁盘上只写了 3 个会话目录', dirs.length === 3, String(dirs.length));

const logA = readSessionLog(result.created[0].file);
const sys = logA.events.find((e) => e.type === 'system/message');
check('A：system 头内容为空', sys && Array.isArray(sys.data.message.content) && sys.data.message.content.length === 0, JSON.stringify(sys?.data?.message?.content));
check('A：system 头仍在 surface 首位', logA.events.find((e) => ['system/message', 'user/message', 'assistant/message'].includes(e.type))?.type === 'system/message');
check('G：header.createdAt = 第一条事件的时间', logA.header.createdAt === logA.events[0].time, `${logA.header.createdAt} vs ${logA.events[0].time}`);
check('G：事件时间单调不减', logA.events.every((e, i) => i === 0 || e.time >= logA.events[i - 1].time));
check('G：createdAt 来自消息时间而不是导入时刻', logA.header.createdAt === Date.parse('2025-01-01T00:00:01Z'), new Date(logA.header.createdAt).toISOString());
check('正文来自官方 REQUEST/RESPONSE', JSON.stringify(logA.events).includes('问题一') && JSON.stringify(logA.events).includes('回答一'));

// ---------------------------------------------------------------- 错误的 code（H）
const badZip = path.join(root, 'deepseek_data-bad.zip');
fs.writeFileSync(badZip, makeZip([['manifest.json', JSON.stringify({ export_format_version: 2 })], ['chat_session_index.json', '[]']]));
let badErr = null;
try {
  inspectOfficialExport(badZip);
} catch (error) {
  badErr = error;
}
check('不支持的导出格式报 unsupported-version', badErr?.code === 'unsupported-version', badErr?.code ?? String(badErr));

let pickErr = null;
try {
  await runImport({ files: [zipPath], workspacePath: ws, pick: ['99'] });
} catch (error) {
  console.log = () => {};
  pickErr = error;
}
console.log = logs.log;
check('--pick 找不到报 no-match', pickErr?.code === 'no-match', pickErr?.code ?? String(pickErr));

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
