#!/usr/bin/env node
/**
 * test-search-links.mjs — 0.6 C：官方 ZIP 的搜索 / 打开网页 / 链接映射。
 *
 * 校验：
 * - TOOL_SEARCH → web_search（queries / sources / snippet / published_at → meta）；
 * - TOOL_OPEN → web_fetch（url / title / 页面正文说明 / meta）；
 * - READ_LINK → Markdown 链接文本块；失败搜索/打开 → isError 结果且不带 meta；
 * - WIP、无地址打开、空查询搜索、图搜、页内查找、部分读取、TIP 都被略去；
 * - 步骤切分：工具调用后正文另起一步；stage 变化另起一步；只调用工具的回答也生成 step；
 * - 事件契约：assistant/message 带 tool-call 块、tool/call 无 surfaceOp、tool/result 带
 *   surfaceOp:'append' 与 sourceEventSeqs；meta 通过 web-card 契约校验；
 * - 默认不把 reasoning 写进事件（思考只进 thinking.md），扩展 JSON 路径不产生 tool 事件。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectKey, readSessionLog, removeTree } from '../session-core.mjs';
import { mapReplySteps, linkLines, formatFetchOutput } from '../search-links.mjs';
import { makeZip, officialMessage, officialSession, searchSession, toolOnlySession, writeOfficialZip } from './lib/official-fixture.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

// ---------------------------------------------------------------- 单元：mapReplySteps 的跳过与切分
{
  let n = 0;
  const steps = mapReplySteps(
    [
      { type: 'TOOL_SEARCH', queries: ['a'], results: [{ url: 'https://a.test', title: 'A' }], status: 'FINISHED', stage_id: 1 },
      { type: 'TOOL_SEARCH', queries: ['', '  '], results: [], status: 'FINISHED', stage_id: 1 }, // 空查询 → 跳过
      { type: 'TOOL_OPEN', status: 'FINISHED', url: 'https://a.test', title: 'A', stage_id: 1 },
      { type: 'TOOL_SEARCH', queries: ['b'], results: [], status: 'FINISHED', stage_id: 2 }, // stage 变化 → 新步
      { type: 'TOOL_OPEN', status: 'FAILED', url: 'https://bad.test', title: null, stage_id: 2 },
      { type: 'RESPONSE', content: '后文' }, // 调用之后正文 → 新步
      { type: 'TOOL_FIND', status: 'FINISHED', pattern: 'x' },
      { type: 'TOOL_IMAGE_SEARCH', status: 'FINISHED', results: [{}] },
      { type: 'PARTIAL_FILE_READ', ratio: 0.5 },
      { type: 'TIP', content: 'tip' },
      { type: 'TOOL_OPEN', status: 'WIP', url: 'https://wip.test' },
      { type: 'TOOL_OPEN', status: 'FINISHED', url: null, title: '无地址' },
      { type: 'TOOL_SEARCH', queries: ['wip'], results: [], status: 'WIP' },
    ],
    { createId: () => `call-${++n}` }
  );
  // 官方规则：新步由文本打开时，第一个带 stage 的调用会「认领」该步（stage 从 null 采用），
  // 所以 stage=2 的失败调用与「后文」后续的文本会拆开：step0=stage1 调用；step1=stage2 失败调用；step2=后文。
  check('步骤切分：stage 变化与调用后正文各起新步', steps.length === 3, `steps=${steps.length}`);
  check('空查询搜索被跳过', steps[0].calls.length === 2 && steps[0].calls[1].block.name === 'web_fetch', JSON.stringify(steps[0].calls.map((c) => c.block.name)));
  check('stage 2 的调用独立成步', steps[1].calls.length === 2 && steps[1].calls[1].result.isError === true, JSON.stringify(steps[1].calls.map((c) => c.block.name)));
  check('调用后正文另起一步', steps[2].content.length === 1 && steps[2].content[0].text === '后文' && steps[2].calls.length === 0);
  check('被忽略的片段不留痕迹', steps.every((s) => s.calls.every((c) => ['web_search', 'web_fetch'].includes(c.block.name))) && JSON.stringify(steps).indexOf('WIP') === -1);
  check('失败搜索即使 queries 为空也生成错误调用', mapReplySteps([{ type: 'TOOL_SEARCH', queries: [], results: [], status: 'FAILED' }], { createId: () => 'id' })[0].calls[0].result.isError === true);
  check('READ_LINK 空结果不产生文本块', linkLines([{ url: null, title: null }]) === undefined && linkLines([{ url: 'u', title: 'T' }]) === '[T](u)');
  check('formatFetchOutput 超长时截断并带 footer', (() => {
    const out = formatFetchOutput(
      { url: 'https://x.test', statusCode: 200, truncated: false, body: { kind: 'text', content: 'x'.repeat(5000) } },
      4000
    );
    return out.length <= 4000 && out.endsWith('(Content truncated. Fetch a more specific URL or section for the full text.)');
  })());
}

// ---------------------------------------------------------------- 集成：真实官方 ZIP → DSH 会话
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-search-links-'));
const home = path.join(root, 'home');
const ws = path.join(root, '工作区 搜索');
fs.mkdirSync(ws, { recursive: true });
fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
process.env.DSH_HOME = home;
const stamp = new Date().toISOString();
fs.writeFileSync(
  path.join(home, 'storages', 'workspace.json'),
  JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'ws', workspaceIds: ['ws'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: { ws: { path: ws, title: 'ws-search', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
  }),
  'utf8'
);

const { zipPath } = writeOfficialZip(root, {
  sessions: [searchSession(), toolOnlySession()],
  index: [
    { id: 'chat-search', inserted_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-05T00:00:00Z' },
    { id: 'chat-tool-only', inserted_at: '2025-01-02T00:00:00Z', updated_at: '2025-01-04T00:00:00Z' },
  ],
});

const { runImport } = await import('../dsh-import.mjs');
const logs = { log: console.log, warn: console.warn };
console.log = () => {};
console.warn = () => {};
let result;
try {
  result = await runImport({ files: [zipPath], workspacePath: ws, pick: ['1', '2'] });
} finally {
  console.log = logs.log;
  console.warn = logs.warn;
}

check('导入 2 条官方会话', result.created?.length === 2, String(result.created?.length));
const search = result.created.find((c) => c.title === '搜索与链接');
const toolOnly = result.created.find((c) => c.title === '只调用工具');
check('已生成搜索与链接会话', Boolean(search));

const log = readSessionLog(search.file);
const events = log.events;
check('seq 连续', events.every((e, i) => e.seq === i));
const firstSurface = events.find((e) => ['system/message', 'user/message', 'assistant/message', 'tool/result'].includes(e.type));
check('system 头仍是 surface 第一个节点', firstSurface?.type === 'system/message', firstSurface?.type);
check('时间单调不减', events.every((e, i) => i === 0 || e.time >= events[i - 1].time));

const calls = events.filter((e) => e.type === 'tool/call');
check('4 个工具调用（2 搜索 + 2 抓取）', calls.length === 4, JSON.stringify(calls.map((c) => c.data.name)));
check('web_search 参数为 {queries}', calls[0]?.data.name === 'web_search' && calls[0].data.arguments === JSON.stringify({ queries: ['deepseek harness'] }), calls[0]?.data.arguments);
check('web_fetch 参数为 {url}', calls[1]?.data.name === 'web_fetch' && calls[1].data.arguments === JSON.stringify({ url: 'https://example.com/a' }), calls[1]?.data.arguments);
check('失败搜索/打开也各有一个调用', calls[2]?.data.name === 'web_search' && calls[3]?.data.name === 'web_fetch', JSON.stringify(calls.map((c) => c.data.name)));
check('失败搜索保留原始 queries', calls[2]?.data.arguments === JSON.stringify({ queries: ['失败查询'] }));
check('tool/call 不带 surfaceOp', calls.every((c) => c.surfaceOp === undefined));

const results = events.filter((e) => e.type === 'tool/result');
check('4 个 tool/result', results.length === 4, String(results.length));
check('tool/result 都带 surfaceOp=append', results.every((r) => r.surfaceOp === 'append'));
check('tool/result 的 sourceEventSeqs 指回各自调用', results.every((r, i) => Array.isArray(r.sourceEventSeqs) && r.sourceEventSeqs.length === 1 && r.sourceEventSeqs[0] === calls[i].seq), JSON.stringify(results.map((r) => r.sourceEventSeqs)));
check('tool/result 消息形状：role=tool / toolCallId / source.kind=tool', results.every((r) => r.data.message.role === 'tool' && r.data.message.toolCallId === calls[results.indexOf(r)].data.callId && r.data.message.source?.kind === 'tool'));
check('tool/result 不带 data.error', results.every((r) => r.data.error === undefined));

const [searchOk, fetchOk, searchFail, fetchFail] = results;
check('成功搜索 meta：sources + truncated=false，含 snippet/publishedAt', (() => {
  const meta = searchOk.data.meta;
  return meta?.truncated === false && Array.isArray(meta.sources) && meta.sources.length === 2
    && meta.sources[0].url === 'https://example.com/a' && meta.sources[0].title === 'Example A'
    && meta.sources[0].snippet === '摘要 A' && meta.sources[0].publishedAt === '2026-01-01'
    && meta.sources[1].url === 'https://example.org/b' && meta.sources[1].title === undefined;
})(), JSON.stringify(searchOk.data.meta));
check('成功搜索正文含 notice / Sources / cite 行', (() => {
  const text = searchOk.data.message.content[0].text;
  return text.includes('External web content follows.') && text.includes('Sources:\n- [Example A](https://example.com/a) — 摘要 A (2026-01-01)')
    && text.includes('- [example.org](https://example.org/b)') && text.includes('Cite the relevant URLs above');
})(), searchOk.data.message.content[0].text);
check('成功抓取 meta：{url,statusCode:200,truncated:false}', fetchOk.data.meta?.url === 'https://example.com/a' && fetchOk.data.meta?.statusCode === 200 && fetchOk.data.meta?.truncated === false, JSON.stringify(fetchOk.data.meta));
check('成功抓取正文含标题与“不含页面正文”说明', (() => {
  const text = fetchOk.data.message.content[0].text;
  return text.startsWith('Fetched https://example.com/a (HTTP 200)') && text.includes('页面 A') && text.includes('The page content is not included in the DeepSeek chat export.');
})(), fetchOk.data.message.content[0].text);
check('失败搜索 isError=true、无 meta、错误文案固定', searchFail.data.message.isError === true && searchFail.data.meta === undefined && searchFail.data.message.content[0].text === 'Error: the export records this search as failed.');
check('失败抓取 isError=true、无 meta、错误文案固定', fetchFail.data.message.isError === true && fetchFail.data.meta === undefined && fetchFail.data.message.content[0].text === 'Error: the page could not be opened.');
check('失败结果仍然 surfaceOp=append', searchFail.surfaceOp === 'append' && fetchFail.surfaceOp === 'append');

const assistants = events.filter((e) => e.type === 'assistant/message');
// 官方切分：stepA = reasoning + 成功搜索/抓取；stepB = 第一段回答 + READ_LINK + 失败调用（文本步认领 stage 2）；
// stepC = 第二段回答。用户消息是 step 1，所以助手步骤是 2..4。
check('3 个 assistant/message（3 步）', assistants.length === 3, String(assistants.length));
check('步骤号为 2..4（用户为 step 1）', assistants.map((a) => a.data.step).join(',') === '2,3,4', assistants.map((a) => a.data.step).join(','));
check('第一步 content 是 2 个 tool-call 块且 id/name/arguments 对齐', (() => {
  const blocks = assistants[0].data.message.content;
  return blocks.length === 2 && blocks.every((b) => b.type === 'tool-call')
    && blocks[0].id === calls[0].data.callId && blocks[0].name === 'web_search' && blocks[0].arguments === calls[0].data.arguments
    && blocks[1].id === calls[1].data.callId && blocks[1].name === 'web_fetch';
})(), JSON.stringify(assistants[0].data.message.content));
check('第一步 assistant/message 带 surfaceOp=append 与 stream:[]', assistants[0].surfaceOp === 'append' && Array.isArray(assistants[0].data.stream));
check('默认不把 reasoning 写进事件', JSON.stringify(events).indexOf('先想想怎么搜') === -1);
check('step3 含第一段回答 + READ_LINK Markdown 行 + 2 个失败调用的 tool-call 块', (() => {
  const texts = assistants[1].data.message.content.filter((b) => b.type === 'text').map((b) => b.text);
  const blocks = assistants[1].data.message.content.filter((b) => b.type === 'tool-call');
  return texts[0] === '第一段回答。' && texts[1] === '[链接 X](https://example.com/x)\n[https://example.com/y](https://example.com/y)\n只有标题'
    && blocks.length === 2 && blocks[0].name === 'web_search' && blocks[1].name === 'web_fetch';
})(), JSON.stringify(assistants[1].data.message.content));
check('最后一步正文为第二段回答', assistants[2].data.message.content[0]?.text === '第二段回答。');
check('WIP/空查询/无地址/图搜/页内查找/TIP 都未进入事件', (() => {
  const all = JSON.stringify(events);
  return !all.includes('进行中') && !all.includes('https://wip.example') && !all.includes('无地址')
    && !all.includes('find-sentinel') && !all.includes('tip-sentinel') && !all.includes('TOOL_IMAGE_SEARCH');
})());
check('旁支消息未导入', !JSON.stringify(events).includes('旁支问题'));

const starts = events.filter((e) => e.type === 'step/start').map((e) => e.data.step);
const ends = events.filter((e) => e.type === 'step/end').map((e) => e.data.step);
check('step/start 与 step/end 成对（1..4）', starts.join(',') === '1,2,3,4' && ends.join(',') === '1,2,3,4', `${starts} / ${ends}`);
const toolCallBeforeResult = calls.every((c) => {
  const r = results.find((x) => x.data.message.toolCallId === c.data.callId);
  return r && r.seq > c.seq && r.seq - c.seq <= 2;
});
check('每个 tool/result 紧随其后（同一步内）', toolCallBeforeResult);

check('思考仍进 thinking.md', (() => {
  const f = path.join(ws, '.dsh-imported', search.sessionId, 'thinking.md');
  return fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('先想想怎么搜');
})());

// 只调用工具、没有正文的回复
const tlog = readSessionLog(toolOnly.file);
const tcalls = tlog.events.filter((e) => e.type === 'tool/call');
const tresults = tlog.events.filter((e) => e.type === 'tool/result');
check('工具专用回复也生成 tool/call + tool/result', tcalls.length === 1 && tcalls[0].data.name === 'web_search' && tresults.length === 1 && tresults[0].data.message.isError === false);
check('工具专用回复有 assistant/message（tool-call 块）', tlog.events.some((e) => e.type === 'assistant/message' && e.data.message.content.some((b) => b.type === 'tool-call')));

// 扩展 JSON 路径（fixture-references）：不产生任何 tool 事件
const extRoot = path.join(root, 'ext');
fs.mkdirSync(extRoot, { recursive: true });
const extHome = path.join(extRoot, 'home');
const extWs = path.join(extRoot, 'workspace');
fs.mkdirSync(path.join(extHome, 'storages'), { recursive: true });
fs.mkdirSync(extWs, { recursive: true });
const extStore = path.join(extHome, 'storages', 'workspace.json');
fs.writeFileSync(extStore, JSON.stringify({
  unit: { name: 'workspace', version: 2 },
  global: { initialized: true, defaultWorkspaceId: 'ws', workspaceIds: ['ws'], archivedSessionIds: [], pinnedSessionIds: [] },
  tables: { workspaces: { ws: { path: extWs, title: 'ws-ext', sessionIds: [], createdAt: stamp, updatedAt: stamp } } },
}), 'utf8');
const prevHome = process.env.DSH_HOME;
process.env.DSH_HOME = extHome;
console.log = () => {};
let extResult;
try {
  extResult = await runImport({ files: [path.resolve('samples/fixture-references.json')], workspacePath: extWs });
} finally {
  console.log = logs.log;
  process.env.DSH_HOME = prevHome;
}
const extLog = readSessionLog(extResult.created[0].file);
check('扩展 JSON 路径不合成 tool 事件', !extLog.events.some((e) => e.type === 'tool/call' || e.type === 'tool/result'));
check('扩展 JSON 的 [reference:N] 仍改写为 Markdown 链接', JSON.stringify(extLog.events).includes('[1](http'));
check('扩展 JSON 的 system 头/标题仍正常', extLog.events.some((e) => e.type === 'user/message') && extLog.events.some((e) => e.type === 'session/title'));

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
