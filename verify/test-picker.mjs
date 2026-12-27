/**
 * picker-model 单元测试（0.6，TUI / UI 可选列表纯模型）。
 *
 * 覆盖：
 *   - 扩展 JSON + 官方 ZIP 混合建模（标题/条数/轮数/字数/首问/末答/分支/估算）
 *   - 已导入标记：账本优先、清单回退、会话已删的过期标记被忽略、marks 预传
 *   - previews（peekExport 结果）路径与自带 JSON 解析路径对齐；坏文件 → error 条目
 *   - filterPickerItems / selectAllFiltered（all = 当前筛选结果）与大小写/id 匹配
 *   - branchChoicesFor / resolveBranchChoice（回车=current、序号、latest/longest、#叶子id、非法输入）
 *   - pickerImportArgs：JSON only、ZIP pick+only、单 ZIP 分支、多选忽略分支、fromIndex、allowDuplicate、异常
 *   - estimate 存在且聚合可用；picker-model 不 import dsh-import.mjs（避免循环依赖）
 *
 * 隔离 DSH_HOME 临时目录，不触碰真实 profile。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildPickerModel,
  filterPickerItems,
  selectAllFiltered,
  branchChoicesFor,
  resolveBranchChoice,
  pickerImportArgs,
  readJsonExport,
} from '../picker-model.mjs';
import { estimateImport } from '../estimate.mjs';
import { parseSelection } from '../selection.mjs';
import { officialMessage, officialSession, writeOfficialZip } from './lib/official-fixture.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-picker-'));
let passed = 0;
const pass = (label) => {
  passed += 1;
  console.log(`PASS  ${label}`);
};

try {
  // ---------------------------------------------------------------- 夹具
  const home = path.join(tmp, 'home');
  const ws1 = path.join(tmp, 'ws-one');
  const ws2 = path.join(tmp, 'ws-two');
  fs.mkdirSync(path.join(home, 'storages', 'dsh-deepseek-import'), { recursive: true });
  fs.mkdirSync(path.join(home, 'sessions', 'project-1'), { recursive: true });
  fs.mkdirSync(ws1, { recursive: true });
  fs.mkdirSync(path.join(ws2, '.dsh-imported', 'session-mark-branch'), { recursive: true });

  const extensionConversations = [
    {
      id: 'json-alpha',
      title: '部署方案讨论',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      messages: [
        { role: 'user', content: '怎么部署到生产环境？' },
        { role: 'assistant', content: '先构建，再发布。', thinking: '先想一下', files: [] },
      ],
    },
    {
      id: 'json-beta',
      title: '周末计划',
      messages: [
        { role: 'user', content: '周末做什么？' },
        {
          role: 'assistant',
          content: '去爬山。',
          files: [{ name: 'map.png', mime: 'image/png', size: 2048, dataUrl: 'data:image/png;base64,AAAA' }],
        },
      ],
    },
  ];
  const jsonFile = path.join(tmp, 'extension-export.json');
  fs.writeFileSync(
    jsonFile,
    JSON.stringify({
      format: 'dsh-deepseek-export',
      version: 1,
      exportedAt: '2026-01-03T00:00:00.000Z',
      source: 'test',
      conversations: extensionConversations,
    })
  );

  const chatFirst = officialSession({
    id: 'chat-first',
    title: '第一篇官方对话',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2026-02-01T00:00:01Z', [{ type: 'REQUEST', content: '你好官方' }]),
      officialMessage(2, 1, 'ASSISTANT', '2026-02-01T00:00:02Z', [{ type: 'RESPONSE', content: '你好，我是官方回答' }]),
    ],
  });
  const chatBranch = officialSession({
    id: 'chat-branch',
    title: '分支对话',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2026-02-02T00:00:01Z', [{ type: 'REQUEST', content: '起始问题' }]),
      officialMessage(2, 1, 'ASSISTANT', '2026-02-02T00:00:02Z', [{ type: 'RESPONSE', content: '默认回答' }]),
      officialMessage(3, 1, 'ASSISTANT', '2026-02-02T00:00:03Z', [{ type: 'RESPONSE', content: '分支回答' }]),
      officialMessage(4, 3, 'USER', '2026-02-02T00:00:04Z', [{ type: 'REQUEST', content: '继续追问' }]),
      officialMessage(5, 4, 'ASSISTANT', '2026-02-02T00:00:05Z', [{ type: 'RESPONSE', content: '分支回答二' }]),
    ],
  });
  const { zipPath } = writeOfficialZip(tmp, {
    sessions: [chatFirst, chatBranch],
    zipName: 'deepseek_data-picker.zip',
  });

  const chatOther = officialSession({
    id: 'chat-other',
    title: '另一个官方对话',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2026-02-03T00:00:01Z', [{ type: 'REQUEST', content: '另一包的问题' }]),
      officialMessage(2, 1, 'ASSISTANT', '2026-02-03T00:00:02Z', [{ type: 'RESPONSE', content: '另一包的回答' }]),
    ],
  });
  const { zipPath: zipPath2 } = writeOfficialZip(tmp, {
    sessions: [chatOther],
    zipName: 'deepseek_data-picker2.zip',
  });
  const zipAbs = path.resolve(zipPath);
  const zip2Abs = path.resolve(zipPath2);

  // 账本：json-alpha 有效、chat-first 有效、json-beta 会话已删（过期标记应被忽略）
  const sessionDir = (id) => {
    const dir = path.join(home, 'sessions', 'project-1', id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  sessionDir('session-mark-json');
  sessionDir('session-mark-first');
  sessionDir('session-mark-branch');
  const ledgerFile = path.join(home, 'storages', 'dsh-deepseek-import', 'imports.json');
  const ledgerRecord = (conversationId, title, sessionId, source, extra = {}) => ({
    conversationId,
    title,
    fingerprint: { content: `sha256:${conversationId}`, definition: `sha256:${conversationId}-def` },
    source,
    workspace: { id: 'ws-default', path: ws1 },
    sessionId,
    importedAt: '2026-12-28T00:00:00.000Z',
    messageCount: 2,
    turnCount: 1,
    ...extra,
  });
  fs.writeFileSync(
    ledgerFile,
    JSON.stringify({
      version: 1,
      updatedAt: '2026-12-28T00:00:00.000Z',
      imports: {
        'json-alpha': ledgerRecord('json-alpha', '部署方案讨论', 'session-mark-json', {
          type: 'extension-json',
          path: jsonFile,
          updatedAt: 0,
        }),
        'chat-first': ledgerRecord('chat-first', '第一篇官方对话', 'session-mark-first', {
          type: 'official-zip',
          path: zipPath,
          updatedAt: 1735689600000,
        }),
        'json-beta': ledgerRecord('json-beta', '周末计划', 'session-gone', {
          type: 'extension-json',
          path: jsonFile,
          updatedAt: 0,
        }),
      },
    })
  );

  // chat-branch 没有账本记录 → 走 .dsh-imported/<session>/manifest.json 回退标记
  fs.writeFileSync(
    path.join(ws2, '.dsh-imported', 'session-mark-branch', 'manifest.json'),
    JSON.stringify({
      format: 'dsh-deepseek-import/manifest',
      version: 1,
      conversationId: 'chat-branch',
      sessionId: 'session-mark-branch',
      title: '分支对话',
      workspace: { id: 'ws-two', path: ws2 },
      importedAt: '2026-12-27T00:00:00.000Z',
      source: { type: 'official-zip', path: zipPath, updatedAt: 1735689600000 },
      fingerprint: { content: 'sha256:chat-branch', definition: 'sha256:chat-branch-def' },
      messageCount: 2,
      turnCount: 1,
    })
  );

  // ---------------------------------------------------------------- 建模
  const model = buildPickerModel({
    files: [jsonFile, zipPath],
    dshHome: home,
    workspacePaths: [ws1, ws2],
  });
  assert.equal(model.files.length, 2);
  assert.deepEqual(model.warnings, []);
  assert.equal(model.items.length, 4, `应得到 4 条：${model.items.map((i) => i.title).join(', ')}`);
  assert.deepEqual(
    model.items.map((i) => [i.kind, i.index, i.conversationId]),
    [
      ['json', 1, 'json-alpha'],
      ['json', 2, 'json-beta'],
      ['zip', 1, 'chat-first'],
      ['zip', 2, 'chat-branch'],
    ]
  );
  assert.equal(new Set(model.items.map((i) => i.key)).size, 4, 'key 必须唯一');
  assert.equal(
    model.items.every((i) => i.file === path.resolve(i.file)),
    true,
    'item.file 应为绝对路径'
  );
  pass('JSON + 官方 ZIP 混合建模：4 条、顺序/类型/序号/唯一 key 正确');

  const [alpha, beta, first, branch] = model.items;
  assert.equal(alpha.title, '部署方案讨论');
  assert.equal(alpha.messageCount, 2);
  assert.equal(alpha.turns, 1);
  assert.equal(alpha.characters, 18);
  assert.equal(alpha.firstUser, '怎么部署到生产环境？');
  assert.equal(alpha.lastAssistant, '先构建，再发布。');
  assert.equal(alpha.branches, null, 'JSON 条目 branches 为 null');
  assert.equal(alpha.sourceType, 'extension-json');
  assert.equal(alpha.thinking, 1);
  assert.equal(alpha.attachments, 0);
  assert.ok(Array.isArray(alpha.messageList) && alpha.messageList.length === 2, 'JSON 条目保留 messageList');
  assert.ok(alpha.conversation && Array.isArray(alpha.conversation.messages), '保留中间模型 conversation');
  assert.equal(alpha.conversation.source?.type, 'extension-json');
  assert.equal(alpha.imported?.sessionId, 'session-mark-json');
  assert.equal(alpha.imported?.from, 'ledger');
  assert.equal(alpha.imported?.workspacePath, ws1);

  assert.equal(beta.title, '周末计划');
  assert.equal(beta.messageCount, 2);
  assert.equal(beta.turns, 1);
  assert.equal(beta.characters, 10);
  assert.equal(beta.attachments, 1);
  assert.equal(beta.imported, null, '会话已被删除的过期标记不应显示为已导入');

  assert.equal(first.title, '第一篇官方对话');
  assert.equal(first.messageCount, 2);
  assert.equal(first.turns, 1);
  assert.equal(first.characters, 13);
  assert.equal(first.firstUser, '你好官方');
  assert.equal(first.lastAssistant, '你好，我是官方回答');
  assert.equal(first.sourceType, 'official-zip');
  assert.equal(first.branches.length, 1);
  assert.equal(first.branchDefault, 2);
  assert.equal(first.imported?.sessionId, 'session-mark-first');
  assert.equal(first.imported?.from, 'ledger');

  assert.equal(branch.title, '分支对话');
  assert.equal(branch.messageCount, 2, '默认分支（current=2）为 2 条消息');
  assert.equal(branch.totalMessages, 5, '保留原始消息总数');
  assert.equal(branch.turns, 1);
  assert.equal(branch.characters, 8);
  assert.equal(branch.firstUser, '起始问题');
  assert.equal(branch.lastAssistant, '默认回答');
  assert.equal(branch.branchDefault, 2);
  assert.equal(branch.imported?.sessionId, 'session-mark-branch');
  assert.equal(branch.imported?.from, 'manifest', '无账本记录时从 manifest 回退标记');
  assert.equal(branch.imported?.workspacePath, ws2);
  assert.deepEqual(
    branch.branches.map((b) => [b.index, b.leafId, b.messageCount, b.turnCount, b.isCurrent, b.isLatest, b.isLongest]),
    [
      [1, 2, 2, 1, true, false, false],
      [2, 5, 4, 2, false, true, true],
    ]
  );
  assert.equal(branch.branches[1].lastUserPreview, '继续追问');
  pass('条目字段：标题/条数/轮数/字数/首问/末答/分支/附件/已导入（账本 + manifest 回退 + 过期忽略）');

  for (const item of model.items) {
    assert.ok(item.estimate, `${item.title} 应有估算`);
    assert.ok(Number.isFinite(item.estimate.tokens) && item.estimate.tokens > 0, 'tokens 应为正数');
    assert.ok(item.estimate.label.includes('导入不调用模型'), `label 应注明不调用模型：${item.estimate.label}`);
    assert.equal(item.estimate.currency, 'CNY');
    assert.equal(typeof item.estimate.cost, 'number');
  }
  assert.ok(alpha.estimate.tokens > 0 && beta.estimate.tokens > 0);
  const aggregate = estimateImport(model.items.map((i) => i.conversation));
  assert.equal(aggregate.conversationCount, 4);
  assert.ok(aggregate.tokens >= Math.max(...model.items.map((i) => i.estimate.tokens)));
  assert.equal(aggregate.perConversation.length, 4);
  pass('每条目带成本估算（含「导入不调用模型」说明），estimateImport 可聚合 item.conversation');

  assert.deepEqual(
    Object.keys(model.marks).sort(),
    ['chat-branch', 'chat-first', 'json-alpha'],
    'marks 只含有效标记'
  );

  // 构建选项
  const noEstimate = buildPickerModel({ files: [jsonFile], dshHome: home, estimate: false });
  assert.equal(noEstimate.items.length, 2);
  assert.equal(noEstimate.items.every((i) => i.estimate === null), true);
  const noConv = buildPickerModel({ files: [zipPath], dshHome: home, keepConversations: false });
  assert.equal(noConv.items.every((i) => i.conversation === null && i.estimate !== null), true);
  const preMarks = buildPickerModel({ files: [jsonFile], marks: { byConversation: {} } });
  assert.equal(preMarks.items.every((i) => i.imported === null), true, '显式 marks 应覆盖账本读取');
  const customMarks = buildPickerModel({
    files: [zipPath],
    marks: { 'chat-first': { conversationId: 'chat-first', sessionId: 's-x', from: 'ledger' } },
  });
  assert.equal(customMarks.items[0].imported?.sessionId, 's-x');
  const priced = buildPickerModel({
    files: [jsonFile],
    dshHome: home,
    estimateOptions: { model: 'deepseek-v4-pro' },
  });
  assert.equal(priced.items[0].estimate.model, 'deepseek-v4-pro');
  pass('构建选项：estimate=false / keepConversations=false / marks 预传 / estimateOptions.model');

  // ---------------------------------------------------------------- previews（peekExport 结果）
  const peekFixtures = [
    {
      file: jsonFile,
      id: 'json-alpha',
      title: '部署方案讨论',
      messages: 2,
      messageList: extensionConversations[0].messages,
      chars: 18,
      thinking: 1,
      attachments: 0,
      firstUser: '怎么部署到生产环境？',
      lastAssistant: '先构建，再发布。',
    },
    {
      file: jsonFile,
      id: 'json-beta',
      title: '周末计划',
      messages: 2,
      messageList: extensionConversations[1].messages,
      chars: 10,
      thinking: 0,
      attachments: 1,
      firstUser: '周末做什么？',
      lastAssistant: '去爬山。',
    },
  ];
  const fromPeek = buildPickerModel({
    files: [jsonFile, zipPath],
    dshHome: home,
    workspacePaths: [ws1, ws2],
    previews: peekFixtures,
  });
  assert.equal(fromPeek.items.length, 4);
  assert.deepEqual(
    fromPeek.items.map((i) => [i.kind, i.conversationId, i.title, i.imported?.sessionId ?? null]),
    [
      ['json', 'json-alpha', '部署方案讨论', 'session-mark-json'],
      ['json', 'json-beta', '周末计划', null],
      ['zip', 'chat-first', '第一篇官方对话', 'session-mark-first'],
      ['zip', 'chat-branch', '分支对话', 'session-mark-branch'],
    ],
    'previews 只替换 JSON 路径，ZIP 仍正常建模'
  );
  assert.equal(fromPeek.items[0].messageList.length, 2);
  assert.equal(fromPeek.items[0].turns, 1);
  assert.equal(fromPeek.items[1].attachments, 1);
  assert.ok(fromPeek.items[0].estimate?.tokens > 0);
  const fromPeekMap = buildPickerModel({
    files: [jsonFile],
    previews: { [jsonFile]: peekFixtures },
  });
  assert.equal(fromPeekMap.items.length, 2);
  pass('previews 选项（peekExport 结果数组 / 按文件映射）与自带解析对齐，错误条目保留');

  // 坏文件 / 缺文件 → error 条目，不抛出
  const badJson = path.join(tmp, 'bad.json');
  fs.writeFileSync(badJson, '{not json');
  const badZip = path.join(tmp, 'bad.zip');
  fs.writeFileSync(badZip, 'this is not a zip file at all');
  const unknownJson = path.join(tmp, 'unknown.json');
  fs.writeFileSync(unknownJson, JSON.stringify({ hello: 'world' }));
  const errors = buildPickerModel({ files: [badJson, badZip, unknownJson, path.join(tmp, 'missing.json')], dshHome: home });
  assert.equal(errors.items.length, 4);
  assert.equal(errors.items.every((i) => i.readable === false && typeof i.error === 'string' && i.error.length > 0), true);
  assert.deepEqual(errors.items.map((i) => i.kind), ['json', 'zip', 'json', 'json']);
  assert.equal(errors.items.every((i) => i.imported === null && i.estimate === null), true);
  assert.equal(fs.existsSync(path.join(tmp, 'missing.json')), false, '建模只读，不应创建文件');
  const peekError = buildPickerModel({
    files: [jsonFile],
    previews: [{ file: jsonFile, error: '预览失败' }],
  });
  assert.equal(peekError.items.length, 1);
  assert.equal(peekError.items[0].readable, false);
  assert.equal(peekError.items[0].error, '预览失败');
  pass('坏 JSON / 坏 ZIP / 无法识别格式 / 缺文件 / 预览错误 → 单条 error 条目，不抛出');

  // ---------------------------------------------------------------- 筛选 / all
  const titles = (list) => list.map((i) => i.title);
  assert.deepEqual(titles(filterPickerItems(model.items, '部署')), ['部署方案讨论']);
  assert.deepEqual(titles(filterPickerItems(model.items, 'JSON-BETA')), ['周末计划'], '按 id 大小写不敏感匹配');
  assert.deepEqual(titles(filterPickerItems(model.items, 'chat-branch')), ['分支对话'], '按 conversationId 匹配');
  assert.deepEqual(titles(filterPickerItems(model.items, '官方')), ['第一篇官方对话']);
  assert.deepEqual(titles(filterPickerItems(model.items, '分支')), ['分支对话']);
  assert.deepEqual(filterPickerItems(model.items, '不存在的关键词'), []);
  assert.equal(filterPickerItems(model.items, '').length, 4);
  assert.equal(filterPickerItems(model.items, '   ').length, 4);
  assert.equal(filterPickerItems(model.items, undefined).length, 4);
  const filteredCopy = filterPickerItems(model.items, '');
  assert.notEqual(filteredCopy, model.items, '空筛选返回浅拷贝');
  assert.equal(model.items.length, 4, '筛选不修改原数组');
  assert.equal(filterPickerItems(null, 'x').length, 0);
  pass('filterPickerItems：标题/id 大小写不敏感、空 query 返回全部、无匹配为空');

  assert.equal(selectAllFiltered(model.items, '').length, 4, 'all（无筛选）= 全部可读条目');
  assert.deepEqual(titles(selectAllFiltered(model.items, '官方')), ['第一篇官方对话']);
  assert.deepEqual(
    selectAllFiltered(model.items, '官方').map((i) => i.key),
    filterPickerItems(model.items, '官方').map((i) => i.key)
  );
  const withErrors = [...errors.items, ...model.items];
  assert.equal(selectAllFiltered(withErrors, '').length, 4, 'all 必须排除 error 条目');
  assert.equal(selectAllFiltered(withErrors, '部署').length, 1);
  assert.equal(selectAllFiltered(withErrors, 'missing').length, 0);
  // 与 selection.mjs 的 all 语义对齐：all = 当前筛选结果的全部序号
  const filteredOfficial = filterPickerItems(model.items, '对话');
  const allPicked = parseSelection('all', filteredOfficial.length).map((n) => filteredOfficial[n - 1]);
  assert.deepEqual(allPicked.map((i) => i.key), selectAllFiltered(model.items, '对话').map((i) => i.key));
  pass('selectAllFiltered：all = 当前筛选结果中全部可读条目（排除 error），与 parseSelection("all") 对齐');

  // ---------------------------------------------------------------- 分支
  assert.equal(branchChoicesFor(alpha), null, 'JSON 条目无分支');
  assert.equal(branchChoicesFor(beta), null);
  assert.equal(branchChoicesFor(first).length, 1);
  assert.equal(branchChoicesFor(branch).length, 2);
  assert.equal(branchChoicesFor(null), null);
  const lazyBranches = branchChoicesFor({ kind: 'zip', file: zipPath, conversationId: 'chat-branch' });
  assert.deepEqual(lazyBranches.map((b) => b.leafId), [2, 5], '条目缺 branches 时懒读 ZIP');
  assert.equal(branchChoicesFor({ kind: 'zip', file: path.join(tmp, 'missing.zip'), conversationId: 'x' }), null);
  pass('branchChoicesFor：ZIP 返回 listOfficialBranches（含懒加载），JSON 返回 null');

  const b1 = resolveBranchChoice(branch, '');
  assert.equal(b1.ok, true);
  assert.equal(b1.branch, 'current');
  assert.equal(b1.rule, 'current');
  assert.equal(b1.leafId, 2);
  assert.equal(b1.row?.isCurrent, true);
  assert.equal(b1.branchLeafId, undefined);

  const b2 = resolveBranchChoice(branch, '2');
  assert.equal(b2.ok, true);
  assert.equal(b2.branchLeafId, 5, '序号 2 = 第 2 个分支（叶子 5）');
  assert.equal(b2.leafId, 5);
  assert.equal(b2.row?.messageCount, 4);

  const b3 = resolveBranchChoice(branch, '1');
  assert.equal(b3.branchLeafId, 2);
  assert.equal(b3.row?.messageCount, 2);

  const bLatest = resolveBranchChoice(branch, 'latest');
  assert.equal(bLatest.ok, true);
  assert.equal(bLatest.branch, 'latest');
  assert.equal(bLatest.leafId, 5);
  const bLongest = resolveBranchChoice(branch, 'longest');
  assert.equal(bLongest.branch, 'longest');
  assert.equal(bLongest.leafId, 5);
  const bCurrent = resolveBranchChoice(branch, 'current');
  assert.equal(bCurrent.branch, 'current');
  assert.equal(bCurrent.leafId, 2);

  const bHash = resolveBranchChoice(branch, '#2');
  assert.equal(bHash.ok, true);
  assert.equal(bHash.branchLeafId, 2, '#2 明确按叶子 id');
  const bIdPrefix = resolveBranchChoice(branch, 'id:5');
  assert.equal(bIdPrefix.branchLeafId, 5);
  const bLeafOnly = resolveBranchChoice(branch, '5');
  assert.equal(bLeafOnly.branchLeafId, 5, '超出序号范围的数字按叶子 id 匹配');
  assert.equal(resolveBranchChoice(branch, '99').ok, false);
  assert.equal(resolveBranchChoice(branch, 'nope').ok, false);
  assert.match(resolveBranchChoice(branch, 'nope').error, /找不到分支/);

  const firstDefault = resolveBranchChoice(first, '');
  assert.equal(firstDefault.leafId, 2);
  const firstOne = resolveBranchChoice(first, '1');
  assert.equal(firstOne.branchLeafId, 2);
  assert.equal(resolveBranchChoice(first, 'current').leafId, 2);
  assert.equal(resolveBranchChoice(alpha, '2').ok, false, 'JSON 条目没有分支可选');
  pass('resolveBranchChoice：回车=current、序号、latest/longest、#叶子id、id:前缀、越界/非法报错');

  // ---------------------------------------------------------------- pickerImportArgs
  const wsObj = { id: 'ws-default', path: ws1, title: 'workspace-one' };

  const jsonOnly = pickerImportArgs({ selected: [beta], workspace: wsObj });
  assert.deepEqual(jsonOnly.files, [jsonFile]);
  assert.equal(jsonOnly.workspacePath, ws1);
  assert.deepEqual(jsonOnly.only, ['json-beta']);
  assert.equal(jsonOnly.pick, null);
  assert.equal(jsonOnly.branch, null);
  assert.equal(jsonOnly.branchLeafId, null);
  assert.equal(jsonOnly.fromIndex, null);
  assert.equal(jsonOnly.allowDuplicate, false);
  assert.equal(jsonOnly.dedupe, 'skip');

  const jsonBranch = pickerImportArgs({ selected: [alpha], workspace: wsObj, fromIndex: 1 });
  assert.equal(jsonBranch.fromIndex, 1);
  const jsonFromMap = pickerImportArgs({ selected: [alpha], workspace: wsObj, fromIndexByItem: { [alpha.key]: 0 } });
  assert.equal(jsonFromMap.fromIndex, 0);
  const jsonBranchNoIdx = pickerImportArgs({ selected: [alpha], workspace: ws1, fromIndex: 1 });
  assert.equal(jsonBranchNoIdx.workspacePath, ws1, 'workspace 可为路径字符串');

  const zipFirst = pickerImportArgs({ selected: [first], workspace: wsObj });
  assert.deepEqual(zipFirst.files, [zipAbs]);
  assert.deepEqual(zipFirst.only, ['chat-first']);
  assert.deepEqual(zipFirst.pick, ['1']);
  assert.equal(zipFirst.branch, 'current', '单 ZIP 默认 current');
  assert.equal(zipFirst.branchLeafId, null);
  assert.equal(zipFirst.fromIndex, null);

  const zipBranchPick = pickerImportArgs({
    selected: [branch],
    workspace: wsObj,
    branchByItem: { [branch.key]: resolveBranchChoice(branch, '2') },
  });
  assert.deepEqual(zipBranchPick.pick, ['2']);
  assert.deepEqual(zipBranchPick.only, ['chat-branch']);
  assert.equal(zipBranchPick.branch, null);
  assert.equal(zipBranchPick.branchLeafId, 5, '选具体分支时传精确叶子 id，避免序号/叶子歧义');

  const zipLatest = pickerImportArgs({
    selected: [branch],
    workspace: wsObj,
    branchByItem: { [branch.key]: 'latest' },
  });
  assert.equal(zipLatest.branch, 'latest');
  assert.equal(zipLatest.branchLeafId, null);

  const zipLeafObj = pickerImportArgs({
    selected: [branch],
    workspace: wsObj,
    branchByItem: { [branch.key]: { leafId: 2 } },
  });
  assert.equal(zipLeafObj.branch, null);
  assert.equal(zipLeafObj.branchLeafId, 2);

  const zipCurrentToken = pickerImportArgs({
    selected: [branch],
    workspace: wsObj,
    branchByItem: { [branch.key]: 'current' },
  });
  assert.equal(zipCurrentToken.branch, 'current');
  assert.equal(zipCurrentToken.branchLeafId, null);

  const zipTwo = pickerImportArgs({
    selected: [first, branch],
    workspace: wsObj,
    branchByItem: { [branch.key]: resolveBranchChoice(branch, '2') },
  });
  assert.deepEqual(zipTwo.files, [zipAbs]);
  assert.deepEqual(zipTwo.pick, ['1', '2']);
  assert.deepEqual(zipTwo.only, ['chat-first', 'chat-branch']);
  assert.equal(zipTwo.branch, null, '多选时不传分支');
  assert.equal(zipTwo.branchLeafId, null);

  const mixed = pickerImportArgs({
    selected: [alpha, first],
    workspace: wsObj,
    fromIndex: 1,
    branchByItem: { [first.key]: 'latest' },
  });
  assert.deepEqual(mixed.files, [jsonFile, zipAbs]);
  assert.deepEqual(mixed.only, ['json-alpha', 'chat-first']);
  assert.deepEqual(mixed.pick, ['1']);
  assert.equal(mixed.branch, null, 'JSON + ZIP 混选时不传分支');
  assert.equal(mixed.fromIndex, null, '混选时不传 fromIndex');

  const dup = pickerImportArgs({ selected: [beta], workspace: wsObj, allowDuplicate: true });
  assert.equal(dup.allowDuplicate, true);
  assert.equal(dup.dedupe, 'skip');

  // 跨多个 ZIP：pick:['all'] + only 过滤
  const model2 = buildPickerModel({ files: [zipPath2], dshHome: home });
  assert.equal(model2.items.length, 1);
  const other = model2.items[0];
  assert.equal(other.conversationId, 'chat-other');
  const twoZips = pickerImportArgs({ selected: [first, other], workspace: wsObj });
  assert.deepEqual(twoZips.files, [zipAbs, zip2Abs]);
  assert.deepEqual(twoZips.pick, ['all'], '跨 ZIP 退化为 pick all + only');
  assert.deepEqual(twoZips.only, ['chat-first', 'chat-other']);

  assert.throws(() => pickerImportArgs({ selected: [], workspace: wsObj }), /没有选中/);
  assert.throws(() => pickerImportArgs({ selected: [beta], workspace: null }), /缺少目标工作区/);
  assert.throws(
    () => pickerImportArgs({ selected: [errors.items[0]], workspace: wsObj }),
    /不能导入读取失败的对话/
  );
  assert.throws(
    () =>
      pickerImportArgs({
        selected: [{ kind: 'json', file: jsonFile, index: 1, conversationId: null, title: '无 id 对话' }],
        workspace: wsObj,
      }),
    /缺少 id/
  );
  assert.throws(
    () => pickerImportArgs({ selected: [branch], workspace: wsObj, branchByItem: { [branch.key]: 'nope' } }),
    /找不到分支/
  );
  pass('pickerImportArgs：JSON only / ZIP pick+only / 单 ZIP 分支 / 多选忽略分支 / fromIndex / allowDuplicate / 跨 ZIP / 异常');

  // ---------------------------------------------------------------- readJsonExport 兼容格式
  const rawMessagesFile = path.join(tmp, 'raw-messages.json');
  fs.writeFileSync(rawMessagesFile, JSON.stringify([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]));
  const raw = readJsonExport(rawMessagesFile);
  assert.equal(raw.conversations.length, 1);
  assert.equal(raw.conversations[0].id, 'raw-messages');
  assert.equal(raw.conversations[0].source.type, 'raw');
  assert.equal(raw.conversations[0].messages.length, 2);

  const rawObjFile = path.join(tmp, 'raw-object.json');
  fs.writeFileSync(rawObjFile, JSON.stringify({ messages: [{ role: 'user', content: 'q' }] }));
  assert.equal(readJsonExport(rawObjFile).conversations[0].source.type, 'raw');

  const webFile = path.join(tmp, 'deepseek-web.json');
  fs.writeFileSync(
    webFile,
    JSON.stringify({
      data: {
        biz_data: {
          chat_session: { id: 'web-1', title: '网页对话', inserted_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' },
          chat_messages: [
            { role: 'USER', content: '网页问题', thinking_content: '网页思考' },
            { role: 'ASSISTANT', content: '网页回答', files: [{ file_name: 'a.txt', url: 'https://example.com/a.txt' }] },
          ],
        },
      },
    })
  );
  const web = readJsonExport(webFile);
  assert.equal(web.conversations[0].id, 'web-1');
  assert.equal(web.conversations[0].source.type, 'deepseek-web');
  assert.equal(web.conversations[0].messages[0].role, 'user');
  assert.equal(web.conversations[0].messages[0].thinking, '网页思考');
  assert.deepEqual(web.conversations[0].messages[1].files[0], { name: 'a.txt', url: 'https://example.com/a.txt' });

  const webModel = buildPickerModel({ files: [webFile], dshHome: home });
  assert.equal(webModel.items.length, 1);
  assert.equal(webModel.items[0].conversationId, 'web-1');
  assert.equal(webModel.items[0].title, '网页对话');
  assert.equal(webModel.items[0].turns, 1);
  pass('readJsonExport：裸 messages 数组 / {messages} / DeepSeek 网页原始响应（生成 picker 条目）');

  // ---------------------------------------------------------------- 无循环依赖
  const pickerSource = fs.readFileSync(path.join(repo, 'picker-model.mjs'), 'utf8');
  assert.doesNotMatch(pickerSource, /from\s+['"]\.\/dsh-import\.mjs['"]|import\(\s*['"]\.\/dsh-import\.mjs['"]\s*\)/, 'picker-model 不得 import dsh-import.mjs');
  assert.doesNotMatch(pickerSource, /writeFileSync|mkdirSync|appendFileSync/, 'picker-model 不应写盘');
  pass('picker-model 不 import dsh-import.mjs（无循环依赖）且不写盘');

  console.log(`\n全部通过（${passed} 组断言）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
