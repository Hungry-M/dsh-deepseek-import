#!/usr/bin/env node
/**
 * test-ledger.mjs — 0.6 D+：导入账本 / 指纹 / 去重（import-ledger.mjs）测试。
 *
 * 覆盖：
 * - 路径与 DSH_HOME 每次调用解析；会话目录存在性判断；
 * - 指纹：标题/id/时间/状态变化不影响；正文/思考/附件/引用/steps（文本、思考、参数、结果、
 *   isError、meta、调用顺序）变化可检出；CRLF+trim；工具参数与 meta 键排序；空消息保留；
 *   两种 steps 调用形状等价；definitionFingerprint 随分支/选项变化、忽略无关字段；
 * - compareCandidates：sourceUpdatedAt → messageCount → 来源优先级 → existing 平局胜；
 * - buildLedgerRecord：字段/默认值/options.branch/分支信息/history；报错；
 * - load/save：原子写（无残留临时文件）、.bak 上一份好副本、损坏→bak/空+warning、
 *   下次写入保留 imports.json.corrupt-<ts>、版本不合法、无效条目、锁占用超时、陈旧锁回收、
 *   过期会话清理（含 history 清理与顶层提升）、pruneStale:false；
 * - readImportedMarks：ledger 标记、manifest 回退（工作区 .dsh-imported 与 import-archive）、
 *   账本优先、过期会话忽略、history 提升、工作区路径不匹配仍有效、多个 manifest 取最优、
 *   坏 manifest 警告、默认/显式 workspacePaths、ledger 参数、DSH_HOME 环境变量、损坏账本警告；
 * - planDedupe：同批去重（始终生效/allowDuplicate 仍生效/平局靠前胜）、新导入、identical、
 *   更新/更全/来源优先替换、旧/少/来源低/平局跳过、allowDuplicate（同内容/更优/别名）、
 *   同批胜者再比对账本、dry-run 只读（不改盘/不改对象）、manifest 回退、显式 marks、
 *   候选形状与定义指纹；
 * - recordImports：新增、同内容追加 history 且顶层保持最优、替换顶层（旧会话仍在）、
 *   allowDuplicate 更优时顶层换新、同 sessionId 重记不重复、单次多记录、过期/不存在会话、
 *   锁失败返回 updated:false 不抛错、损坏账本恢复并保留 corrupt；
 * - forgetSessions：删顶层→提升最优历史、删历史项、删整条、无变化不写盘、无账本不创建、
 *   过期记录顺带清理、锁失败、位置参数；
 * - updateWorkspacePath：顶层+history 路径同步、非匹配不动、等价路径/尾斜杠、同路径 no-op、
 *   缺参数报错、无账本不创建、锁失败、过期清理、位置参数。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  LEDGER_VERSION,
  SOURCE_RANK,
  buildLedgerRecord,
  canonicalJson,
  compareCandidates,
  conversationFingerprint,
  definitionFingerprint,
  forgetSessions,
  ledgerPath,
  loadLedger,
  planDedupe,
  readImportedMarks,
  recordImports,
  resolveDshHome,
  saveLedger,
  sessionDirExists,
  updateWorkspacePath,
} from '../import-ledger.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail: String(detail) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (value) => JSON.parse(JSON.stringify(value));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-'));
const originalEnvHome = process.env.DSH_HOME;
// 整个测试期间把默认 DSH_HOME 指到临时目录，避免误触真实 ~/.dsh
const envHome = path.join(root, 'env-home');
process.env.DSH_HOME = envHome;

const T = (n) => 1700000000000 + n * 1000;
const ISO = (n) => new Date(T(n)).toISOString();

function makeSession(home, sessionId, project = '--test-project--') {
  const dir = path.join(home, 'sessions', project, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeConversation(id, title, userTexts, { assistantText = '回答', source = null } = {}) {
  const messages = [];
  for (const text of userTexts) {
    messages.push({ role: 'user', content: text });
    messages.push({ role: 'assistant', content: assistantText });
  }
  return { id, title, messages, ...(source ? { source } : {}) };
}

function makeRecord({ conversation, sessionId, workspace, source, importedAt = '2026-01-01T00:00:00.000Z', options = {} }) {
  return buildLedgerRecord({ conversation, sessionId, workspace, source, options, importedAt });
}

const listDir = (dir) => {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
};

try {
  // ================================================================ 1. 路径 / DSH_HOME / 会话目录
  {
    const homeA = path.join(root, 'homeA');
    const homeB = path.join(root, 'homeB');
    check('LEDGER_VERSION = 1', LEDGER_VERSION === 1);
    check('SOURCE_RANK 默认优先级', SOURCE_RANK['official-zip'] === 3 && SOURCE_RANK['extension-json'] === 2 && SOURCE_RANK['deepseek-web'] === 1 && SOURCE_RANK.raw === 1);

    process.env.DSH_HOME = homeA;
    check('ledgerPath 读环境变量 DSH_HOME（目录结构）', ledgerPath() === path.join(homeA, 'storages', 'dsh-deepseek-import', 'imports.json'), ledgerPath());
    process.env.DSH_HOME = homeB;
    check('ledgerPath 每次调用重新解析（换 env 立即生效）', ledgerPath() === path.join(homeB, 'storages', 'dsh-deepseek-import', 'imports.json'));
    check('ledgerPath 显式 dshHome 优先于 env', ledgerPath({ dshHome: homeA }) === path.join(homeA, 'storages', 'dsh-deepseek-import', 'imports.json') && ledgerPath(homeB) === path.join(homeB, 'storages', 'dsh-deepseek-import', 'imports.json'));
    check('resolveDshHome 支持字符串/对象/默认', resolveDshHome(homeA) === path.resolve(homeA) && resolveDshHome({ dshHome: homeB }) === path.resolve(homeB) && resolveDshHome() === path.resolve(homeB));

    delete process.env.DSH_HOME;
    check('ledgerPath 无 env 时默认 ~/.dsh', ledgerPath() === path.join(os.homedir(), '.dsh', 'storages', 'dsh-deepseek-import', 'imports.json'), ledgerPath());
    process.env.DSH_HOME = envHome;

    // 会话目录存在性：任意项目目录下都算
    const homeS = path.join(root, 'home-sessions');
    makeSession(homeS, 'session-1', '--proj-a--');
    makeSession(homeS, 'session-2', '--proj-b--');
    check('sessionDirExists：任意项目目录下找到', sessionDirExists(homeS, 'session-1') === true && sessionDirExists(homeS, 'session-2') === true);
    check('sessionDirExists：不存在返回 false', sessionDirExists(homeS, 'session-nope') === false && sessionDirExists(homeS, '') === false);
    check('sessionDirExists：sessions 根不存在返回 false', sessionDirExists(path.join(root, 'no-such-home'), 'session-1') === false);
    check('sessionDirExists 支持 {dshHome}', sessionDirExists({ dshHome: homeS }, 'session-1') === true);
  }

  // ================================================================ 2. 内容指纹
  {
    const base = {
      id: 'chat-fp',
      title: '标题 A',
      source: { type: 'extension-json', path: 'D:/exports/a.json', updatedAt: 1000 },
      branch: { rule: 'current', leafId: 2, currentMessageId: 2, selectedMessages: 2, totalMessages: 2 },
      otherBranches: [{ messageId: 9, role: 'USER', text: '旁支' }],
      messages: [
        {
          role: 'user',
          content: '你好 世界',
          thinking: '思考甲',
          files: [{ name: 'a.png', size: 12, mime: 'image/png', url: 'https://x.test/a.png' }],
          references: [{ index: 1, url: 'https://e.test', title: 'E' }],
          time: 100,
          messageId: 'm1',
          parentId: null,
          status: 'FINISHED',
        },
        { role: 'assistant', content: '回答[reference:1]', thinking: '', files: [], time: 200, messageId: 'm2', parentId: 'm1', status: 'FINISHED' },
      ],
    };
    const fp = conversationFingerprint(base);
    check('contentFingerprint 以 sha256: 开头且为 64 位十六进制', /^sha256:[0-9a-f]{64}$/.test(fp), fp);
    check('contentFingerprint 稳定（同输入同结果）', fp === conversationFingerprint(clone(base)));

    // 元数据变化不应改变内容指纹
    const metaChanged = clone(base);
    metaChanged.id = 'chat-other';
    metaChanged.title = '完全不同的标题';
    metaChanged.source = { type: 'official-zip', path: 'D:/b.zip', updatedAt: 99999 };
    metaChanged.branch = { rule: 'latest', leafId: 99 };
    metaChanged.otherBranches = [{ messageId: 8, text: '另一个旁支' }];
    metaChanged.messages[0].time = 111;
    metaChanged.messages[0].messageId = 'x1';
    metaChanged.messages[0].parentId = 'px';
    metaChanged.messages[0].status = 'FAILED';
    metaChanged.messages[0].incomplete = true;
    metaChanged.messages[1].time = 222;
    metaChanged.messages[1].messageId = 'x2';
    metaChanged.messages[1].template = '模板';
    check('标题/id/来源/分支/时间/messageId/parentId/status/incomplete/template/旁支 变化不影响内容指纹', conversationFingerprint(metaChanged) === fp);

    // CRLF → LF + trim
    const crlf = { id: 'c', messages: [{ role: 'user', content: '第一行\r\n第二行  ' }, { role: 'assistant', content: '  回答  ' }] };
    const lf = { id: 'c', messages: [{ role: 'user', content: '第一行\n第二行' }, { role: 'assistant', content: '回答' }] };
    check('CRLF→LF + trim 归一化后指纹一致', conversationFingerprint(crlf) === conversationFingerprint(lf));
    const loneCr = { id: 'c', messages: [{ role: 'user', content: '第一行\r第二行' }] };
    check('单独 CR 也归一为 LF', conversationFingerprint(loneCr) === conversationFingerprint({ id: 'c', messages: [{ role: 'user', content: '第一行\n第二行' }] }));

    // 内容变化检出
    const mutations = [
      ['正文变化', (c) => (c.messages[0].content = '你好 世界！')],
      ['思考变化', (c) => (c.messages[0].thinking = '思考乙')],
      ['附件名变化', (c) => (c.messages[0].files[0].name = 'b.png')],
      ['附件大小变化', (c) => (c.messages[0].files[0].size = 13)],
      ['附件数量变化', (c) => c.messages[0].files.push({ name: 'c.txt', size: 1 })],
      ['引用 url 变化', (c) => (c.messages[0].references[0].url = 'https://other.test')],
      ['引用 title 变化', (c) => (c.messages[0].references[0].title = 'E2')],
      ['引用数量变化', (c) => c.messages[0].references.push({ url: 'https://f.test', title: 'F' })],
      ['[reference:N] 标记内容变化', (c) => (c.messages[1].content = '回答[reference:2]')],
      ['消息顺序变化', (c) => c.messages.reverse()],
    ];
    for (const [label, mutate] of mutations) {
      const changed = clone(base);
      mutate(changed);
      check(`内容指纹检出：${label}`, conversationFingerprint(changed) !== fp);
    }

    // steps：形状 A（block/result/meta）与形状 B（name/arguments/result 数组/isError/meta）等价
    const stepConv = (call, { text = '回答', reasoning = '想一下', elapsedMs = 0, stage = null } = {}) => ({
      id: 'chat-step',
      messages: [
        {
          role: 'assistant',
          content: '',
          thinking: reasoning,
          steps: [
            {
              content: [
                { type: 'reasoning', text: reasoning },
                { type: 'text', text },
                { type: 'text', text: '[链接](https://e.test)' },
              ],
              calls: [call],
              elapsedMs,
              stage,
            },
          ],
        },
      ],
    });
    const callA = {
      block: { type: 'tool-call', id: 'call-1', name: 'web_search', arguments: '{"queries":["a"],"limit":3}' },
      result: { content: [{ type: 'text', text: '结果一\n结果二  ' }], isError: false },
      meta: { sources: [{ url: 'https://e.test', title: 'E' }], truncated: false },
    };
    const callB = {
      name: 'web_search',
      arguments: { limit: 3, queries: ['a'] },
      result: [{ type: 'text', text: '结果一\n结果二' }],
      isError: false,
      meta: { truncated: false, sources: [{ title: 'E', url: 'https://e.test' }] },
    };
    const stepFpA = conversationFingerprint(stepConv(callA));
    check('steps：两种调用形状（block/result vs name/arguments）指纹一致', stepFpA === conversationFingerprint(stepConv(callB)));
    check('steps：调用 id 变化不影响指纹', stepFpA === conversationFingerprint(stepConv({ ...callA, block: { ...callA.block, id: 'call-999' } })));
    check('steps：elapsedMs / stage 变化不影响指纹', stepFpA === conversationFingerprint(stepConv(callA, { elapsedMs: 5000, stage: 7 })));
    check('steps：参数键顺序不同不影响指纹', stepFpA === conversationFingerprint(stepConv({ ...callA, block: { ...callA.block, arguments: '{"limit":3,"queries":["a"]}' } })));
    check('steps：meta 键顺序不同不影响指纹', stepFpA === conversationFingerprint(stepConv({ ...callA, meta: { truncated: false, sources: [{ title: 'E', url: 'https://e.test' }] } })));

    const stepMutations = [
      ['文本块变化', (c) => (c.messages[0].steps[0].content[1].text = '回答2')],
      ['思考块变化', (c) => (c.messages[0].steps[0].content[0].text = '想别的')],
      ['链接文本块变化', (c) => (c.messages[0].steps[0].content[2].text = '[链接2](https://e.test)')],
      ['块顺序变化', (c) => c.messages[0].steps[0].content.reverse()],
      ['工具参数值变化', (c) => (c.messages[0].steps[0].calls[0].block.arguments = '{"queries":["b"],"limit":3}')],
      ['工具参数键增减', (c) => (c.messages[0].steps[0].calls[0].block.arguments = '{"queries":["a"],"limit":3,"extra":1}')],
      ['工具名变化', (c) => (c.messages[0].steps[0].calls[0].block.name = 'web_fetch')],
      ['工具结果文本变化', (c) => (c.messages[0].steps[0].calls[0].result.content[0].text = '结果三')],
      ['工具 isError 变化', (c) => (c.messages[0].steps[0].calls[0].result.isError = true)],
      ['工具 meta 变化', (c) => (c.messages[0].steps[0].calls[0].meta.sources[0].url = 'https://other.test')],
      ['工具 meta truncated 变化', (c) => (c.messages[0].steps[0].calls[0].meta.truncated = true)],
      ['工具调用顺序变化（两个调用）', (c) => c.messages[0].steps[0].calls.push({ ...clone(callA), block: { ...callA.block, id: 'call-2', name: 'web_fetch', arguments: '{"url":"https://e.test"}' } })],
      ['步骤内容增加', (c) => c.messages[0].steps.push({ content: [{ type: 'text', text: '第二步' }], calls: [] })],
    ];
    for (const [label, mutate] of stepMutations) {
      const changed = stepConv(callA);
      mutate(changed);
      check(`steps 指纹检出：${label}`, conversationFingerprint(changed) !== stepFpA);
    }

    // 空消息保留
    const onlyUser = { id: 'c', messages: [{ role: 'user', content: '你好' }] };
    const withEmpty = { id: 'c', messages: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '' }] };
    const withTwoEmpty = { id: 'c', messages: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '' }, { role: 'assistant', content: '' }] };
    check('空消息保留（少一条空消息指纹不同）', conversationFingerprint(onlyUser) !== conversationFingerprint(withEmpty));
    check('空消息数量不同指纹不同', conversationFingerprint(withEmpty) !== conversationFingerprint(withTwoEmpty));
    check('空思考 vs 无 thinking 等价', conversationFingerprint({ id: 'c', messages: [{ role: 'user', content: '' }] }) === conversationFingerprint({ id: 'c', messages: [{ role: 'user', content: '', thinking: undefined }] }));

    // {branch} 选项
    const messagesX = [{ role: 'user', content: 'X 分支' }];
    const messagesY = [{ role: 'user', content: 'Y 分支' }];
    check('{branch: conversation.branch 对象} 不影响消息来源', conversationFingerprint(base, { branch: base.branch }) === fp);
    check('{branch: 消息数组} 作为消息来源', conversationFingerprint(base, { branch: messagesX }) === conversationFingerprint({ id: 'x', messages: messagesX }));
    check('{messages: [...]} 覆盖消息来源', conversationFingerprint(base, { messages: messagesY }) === conversationFingerprint({ id: 'y', messages: messagesY }));
    check('不同消息来源指纹不同', conversationFingerprint(base, { branch: messagesX }) !== conversationFingerprint(base, { branch: messagesY }));
  }

  // ================================================================ 3. definitionFingerprint
  {
    const conv = {
      id: 'chat-def',
      title: '定义',
      messages: [{ role: 'user', content: '问题' }, { role: 'assistant', content: '回答' }],
    };
    const contentFp = conversationFingerprint(conv);
    const def = definitionFingerprint(conv);
    check('definitionFingerprint 以 sha256: 开头、64 位十六进制', /^sha256:[0-9a-f]{64}$/.test(def), def);
    check('definitionFingerprint 与 contentFingerprint 不同', def !== contentFp);
    const explicitDefaults = definitionFingerprint(conv, {
      contentFingerprint: contentFp,
      branch: 'current',
      branchLeafId: null,
      fromIndex: null,
      thinking: false,
      keepAll: false,
      keepInterrupted: false,
      textOnly: false,
      tail: null,
      archive: 'full',
    });
    check('definitionFingerprint 默认值 = 显式默认字段', def === explicitDefaults);
    check('definitionFingerprint 可复用已算 contentFingerprint', definitionFingerprint(conv, { contentFingerprint: contentFp, branch: 'current' }) === def);

    const variants = [
      ['branch', { branch: 'latest' }],
      ['branchLeafId', { branchLeafId: 24 }],
      ['fromIndex', { fromIndex: 3 }],
      ['thinking', { thinking: true }],
      ['keepAll', { keepAll: true }],
      ['keepInterrupted', { keepInterrupted: true }],
      ['textOnly', { textOnly: true }],
      ['tail', { tail: 20 }],
      ['archive', { archive: 'from-index' }],
    ];
    for (const [label, options] of variants) {
      check(`definitionFingerprint 随 ${label} 变化`, definitionFingerprint(conv, options) !== def);
    }
    check('definitionFingerprint 随内容变化', definitionFingerprint({ ...conv, messages: [{ role: 'user', content: '别的问题' }] }) !== def);
    check('definitionFingerprint 忽略无关字段（title/id/source/workspace/未知选项）', definitionFingerprint({ ...conv, id: 'other', title: 'X', source: { type: 'official-zip', updatedAt: 5 } }, { workspace: 'D:/w', unknown: 1, foo: 'bar' }) === def);
    check('branch 对象 {rule, leafId} 等价于 branch + branchLeafId', definitionFingerprint(conv, { branch: { rule: 'leaf-id', leafId: 24 } }) === definitionFingerprint(conv, { branch: 'leaf-id', branchLeafId: 24 }));
    const withBranch = { ...conv, branch: { rule: 'current', leafId: 24 } };
    check('未显式传分支时沿用 conversation.branch', definitionFingerprint(withBranch) === definitionFingerprint(conv, { branch: 'current', branchLeafId: 24 }) && definitionFingerprint(withBranch) !== def);
    check('definitionFingerprint 不修改入参', same(conv, { id: 'chat-def', title: '定义', messages: [{ role: 'user', content: '问题' }, { role: 'assistant', content: '回答' }] }));
  }

  // ================================================================ 4. compareCandidates
  {
    const cmp = (incoming, existing) => compareCandidates(incoming, existing);

    let r = cmp({ sourceUpdatedAt: 200, messageCount: 5, sourceType: 'extension-json' }, { sourceUpdatedAt: 100, messageCount: 9, sourceType: 'official-zip' });
    check('comparator 1：sourceUpdatedAt 高者胜（压过消息数与来源）', r.winner === 'incoming' && r.reason === 'incoming-newer' && r.field === 'sourceUpdatedAt', JSON.stringify(r.reason));
    r = cmp({ sourceUpdatedAt: 100, messageCount: 9, sourceType: 'official-zip' }, { sourceUpdatedAt: 200, messageCount: 5, sourceType: 'extension-json' });
    check('comparator 1：旧者 → existing-newer', r.winner === 'existing' && r.reason === 'existing-newer');

    r = cmp({ sourceUpdatedAt: 100, messageCount: 10, sourceType: 'extension-json' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'official-zip' });
    check('comparator 2：updatedAt 相同 → 消息多者胜（压过来源）', r.winner === 'incoming' && r.reason === 'incoming-more-complete' && r.field === 'messageCount');
    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'official-zip' }, { sourceUpdatedAt: 100, messageCount: 10, sourceType: 'extension-json' });
    check('comparator 2：消息少者 → existing-more-complete', r.winner === 'existing' && r.reason === 'existing-more-complete');

    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'official-zip' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'extension-json' });
    check('comparator 3：official-zip > extension-json → incoming-source-priority', r.winner === 'incoming' && r.reason === 'incoming-source-priority' && r.field === 'sourcePriority');
    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'extension-json' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'official-zip' });
    check('comparator 3：来源较低 → existing-source-priority', r.winner === 'existing' && r.reason === 'existing-source-priority');
    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'extension-json' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'deepseek-web' });
    check('comparator 3：extension-json > deepseek-web', r.winner === 'incoming' && r.reason === 'incoming-source-priority');
    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'deepseek-web' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'raw' });
    check('comparator 3：deepseek-web 与 raw 同档 → existing 平局胜', r.winner === 'existing' && r.reason === 'existing-tie');
    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'raw' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'deepseek-web' });
    check('comparator 3：raw vs deepseek-web 同档 → existing 平局胜', r.winner === 'existing' && r.reason === 'existing-tie');

    r = cmp({ sourceUpdatedAt: 100, messageCount: 5, sourceType: 'official-zip' }, { sourceUpdatedAt: 100, messageCount: 5, sourceType: 'official-zip' });
    check('comparator 4：全部相同 → existing-tie', r.winner === 'existing' && r.reason === 'existing-tie' && r.field === 'tie');
    check('comparator 返回值含 incoming/existing 指标', r.incoming.sourceUpdatedAt === 100 && r.incoming.messageCount === 5 && r.existing.sourceType === 'official-zip' && r.incoming.sourceRank === 3);

    // 缺失值：sourceUpdatedAt 缺失 = 0；messageCount 缺失 = 0
    r = cmp({}, { sourceUpdatedAt: 1 });
    check('缺失 sourceUpdatedAt 视为 0（existing 更新）', r.winner === 'existing' && r.reason === 'existing-newer');
    r = cmp({ messageCount: 1 }, { messageCount: 1 });
    check('两者都缺 sourceUpdatedAt/相同消息数 → existing-tie', r.winner === 'existing' && r.reason === 'existing-tie');

    // 多种输入形状
    const convSmall = makeConversation('c', '小', ['一']);
    const convBig = makeConversation('c', '大', ['一', '二']);
    r = cmp({ conversation: convBig, source: { type: 'official-zip', updatedAt: 100 } }, { conversation: convSmall, source: { type: 'extension-json', updatedAt: 100 } });
    check('候选形状 {conversation, source}：按 messages.length 与 source.type/updatedAt 比较', r.winner === 'incoming' && r.reason === 'incoming-more-complete' && r.incoming.messageCount === 4 && r.existing.messageCount === 2);
    r = cmp(
      { conversationId: 'c', sessionId: 's1', source: { type: 'official-zip', updatedAt: 500 }, messageCount: 8, title: 't' },
      { conversationId: 'c', sessionId: 's2', source: { type: 'extension-json', updatedAt: 400 }, messageCount: 8, title: 't' }
    );
    check('账本 record / history 形状可直接比较', r.winner === 'incoming' && r.reason === 'incoming-newer' && r.incoming.sourceType === 'official-zip' && r.existing.sourceType === 'extension-json');
    r = cmp(
      { conversationId: 'c', sessionId: 's1', sourceUpdatedAt: 500, messageCount: 8, sourceType: 'extension-json' },
      { conversationId: 'c', sessionId: 's2', sourceUpdatedAt: 500, messageCount: 8, sourceType: 'extension-json' }
    );
    check('mark 形状可直接比较（sourceUpdatedAt/sourceType/messageCount）', r.winner === 'existing' && r.reason === 'existing-tie');
    r = cmp({ conversation: convSmall, sourceUpdatedAt: 900, messageCount: 6 }, { conversation: convBig, source: { type: 'official-zip', updatedAt: 100 } });
    check('显式 sourceUpdatedAt/messageCount 覆盖候选默认值', r.winner === 'incoming' && r.reason === 'incoming-newer' && r.incoming.messageCount === 6);
    check('compareCandidates 不修改入参', same(convBig.messages.length, 4) && same(convSmall.messages.length, 2));
  }

  // ================================================================ 5. buildLedgerRecord
  {
    const conv = {
      id: 'chat-record',
      title: '记录测试',
      source: { type: 'official-zip', path: 'D:/exports/deepseek.zip', entry: 'chat_sessions/chat-record.json', updatedAt: T(5), exportedAt: '2025-02-01T00:00:00.000Z', createdAt: T(1) },
      branch: { rule: 'latest', leafId: 24, currentMessageId: 24, selectedMessages: 4, totalMessages: 8, versions: 2 },
      otherBranches: [{ messageId: 9 }],
      messages: [
        { role: 'user', content: '问题一' },
        { role: 'assistant', content: '回答一' },
        { role: 'user', content: '问题二' },
        { role: 'assistant', content: '回答二' },
      ],
    };
    const ws = { id: 'ws', path: path.join(root, 'ws-record') };
    const options = {
      thinking: true,
      keepAll: false,
      keepInterrupted: false,
      textOnly: false,
      tail: 20,
      autoTrim: false,
      branch: 'latest',
      branchLeafId: 24,
      fromIndex: null,
      archive: 'full',
      // 无关选项不应进 record.options
      workspacePath: 'D:/ignored',
      dryRun: true,
    };
    const rec = buildLedgerRecord({ conversation: conv, workspace: ws, sessionId: 'session-rec', options, branch: conv.branch, importedAt: ISO(10) });

    check('record 基本字段', rec.conversationId === 'chat-record' && rec.title === '记录测试' && rec.sessionId === 'session-rec' && rec.importedAt === ISO(10));
    check('record.messageCount = 分支选择后消息数（未截断）', rec.messageCount === 4 && rec.turnCount === 2);
    check('record.workspace', rec.workspace.id === 'ws' && rec.workspace.path === ws.path);
    check(
      'record.source 含 type/path/entry/updatedAt/exportedAt/createdAt',
      rec.source.type === 'official-zip' &&
        rec.source.path === 'D:/exports/deepseek.zip' &&
        rec.source.entry === 'chat_sessions/chat-record.json' &&
        rec.source.updatedAt === T(5) &&
        rec.source.exportedAt === '2025-02-01T00:00:00.000Z' &&
        rec.source.createdAt === T(1),
      JSON.stringify(rec.source)
    );
    check('record.fingerprint.content 与 conversationFingerprint 一致', rec.fingerprint.content === conversationFingerprint(conv));
    check(
      'record.fingerprint.definition 与 definitionFingerprint（同选项）一致',
      rec.fingerprint.definition ===
        definitionFingerprint(conv, {
          branch: 'latest',
          branchLeafId: 24,
          fromIndex: null,
          thinking: true,
          keepAll: false,
          keepInterrupted: false,
          textOnly: false,
          tail: 20,
          autoTrim: false,
          archive: 'full',
          contentFingerprint: rec.fingerprint.content,
        })
    );
    check(
      'record.options 规范化（只含规定字段、autoTrim、fromIndex:null、archive）',
      same(rec.options, {
        thinking: true,
        keepAll: false,
        keepInterrupted: false,
        textOnly: false,
        tail: 20,
        autoTrim: false,
        branch: 'latest',
        branchLeafId: 24,
        fromIndex: null,
        archive: 'full',
      }) && !('workspacePath' in rec.options),
      JSON.stringify(rec.options)
    );
    check('record.history 初始只含本次导入（与顶层一致）', rec.history.length === 1 && rec.history[0].sessionId === 'session-rec' && rec.history[0].title === '记录测试' && rec.history[0].workspace.path === ws.path && rec.history[0].importedAt === ISO(10) && same(rec.history[0].fingerprint, rec.fingerprint) && rec.history[0].source.type === 'official-zip' && rec.history[0].messageCount === 4 && rec.history[0].turnCount === 2 && same(rec.history[0].options, rec.options));

    // 默认值 + 显式 source + string workspace + branch token 'longest'
    const simple = makeConversation('chat-simple', '简单', ['问']);
    const rec2 = buildLedgerRecord({ conversation: simple, workspace: path.join(root, 'ws-simple'), sessionId: 'session-simple', source: 'extension-json', options: { thinking: false, branch: 'longest', autoTrim: true } });
    check('默认 source 类型 / workspace 字符串 / 默认 options', rec2.source.type === 'extension-json' && rec2.workspace.path === path.join(root, 'ws-simple') && rec2.workspace.id === '' && rec2.options.branch === 'longest' && rec2.options.thinking === false && rec2.options.autoTrim === true && rec2.options.tail === null && rec2.options.fromIndex === null && rec2.options.branchLeafId === null && rec2.options.archive === 'full', JSON.stringify(rec2.options));
    check('默认 messageCount/turnCount 由 messages 推导', rec2.messageCount === 2 && rec2.turnCount === 1);
    check('默认 importedAt 为当前 ISO 时间', typeof rec2.importedAt === 'string' && Math.abs(Date.parse(rec2.importedAt) - Date.now()) < 10000, rec2.importedAt);

    // source 缺省继承 conversation.source；branch 缺省继承 conversation.branch；显式 messageCount/turnCount 覆盖
    const rec3 = buildLedgerRecord({ conversation: conv, workspace: ws, sessionId: 'session-rec3', messageCount: 3, turnCount: 1, importedAt: ISO(11) });
    check('source 缺省继承 conversation.source', rec3.source.type === 'official-zip' && rec3.source.updatedAt === T(5));
    check('branch 缺省继承 conversation.branch', rec3.options.branch === 'latest' && rec3.options.branchLeafId === 24);
    check('显式 messageCount/turnCount 覆盖', rec3.messageCount === 3 && rec3.turnCount === 1);

    // 定义指纹随选项变化，内容指纹不变
    const recThink = buildLedgerRecord({ conversation: conv, workspace: ws, sessionId: 'session-rec4', options: { thinking: true, tail: 20, branch: 'latest', branchLeafId: 24 }, importedAt: ISO(12) });
    const recNoThink = buildLedgerRecord({ conversation: conv, workspace: ws, sessionId: 'session-rec5', options: { thinking: false, tail: 20, branch: 'latest', branchLeafId: 24 }, importedAt: ISO(12) });
    check('同一内容、不同选项：内容指纹相同、定义指纹不同', recThink.fingerprint.content === recNoThink.fingerprint.content && recThink.fingerprint.definition !== recNoThink.fingerprint.definition);
    const recTrim = buildLedgerRecord({ conversation: conv, workspace: ws, sessionId: 'session-rec6', options: { thinking: true, tail: 10, branch: 'latest', branchLeafId: 24 }, importedAt: ISO(12) });
    check('tail 不同 → 定义指纹不同、内容指纹相同', recTrim.fingerprint.content === recThink.fingerprint.content && recTrim.fingerprint.definition !== recThink.fingerprint.definition);

    // 报错
    let threwNoConv = false;
    try {
      buildLedgerRecord({ sessionId: 's' });
    } catch (error) {
      threwNoConv = error instanceof TypeError;
    }
    let threwNoSession = false;
    try {
      buildLedgerRecord({ conversation: simple });
    } catch (error) {
      threwNoSession = error instanceof TypeError;
    }
    check('buildLedgerRecord 缺 conversation/sessionId 抛 TypeError', threwNoConv && threwNoSession);
  }

  // ================================================================ 6. loadLedger / saveLedger / 备份 / 损坏 / 锁 / 过期清理
  {
    const home = path.join(root, 'home-io');
    const ws = { id: 'ws', path: path.join(root, 'ws-io') };
    makeSession(home, 'session-a');
    makeSession(home, 'session-b');
    makeSession(home, 'session-c');
    makeSession(home, 'session-d');
    makeSession(home, 'session-e');
    const convA = makeConversation('chat-a', 'A', ['甲']);
    const convB = makeConversation('chat-b', 'B', ['乙']);
    const convC = makeConversation('chat-c', 'C', ['丙']);
    const recA = makeRecord({ conversation: convA, sessionId: 'session-a', workspace: ws, source: { type: 'official-zip', updatedAt: T(1) } });
    const recB = makeRecord({ conversation: convB, sessionId: 'session-b', workspace: ws, source: { type: 'extension-json', updatedAt: T(2) } });
    const recC = makeRecord({ conversation: convC, sessionId: 'session-c', workspace: ws, source: { type: 'raw', updatedAt: T(3) } });
    const ledgerFile = ledgerPath({ dshHome: home });
    const ledgerDir = path.dirname(ledgerFile);

    // 空账本
    const fresh = loadLedger({ dshHome: home });
    check('loadLedger 空：exists:false、空 imports、无 warning', fresh.exists === false && fresh.recoveredFrom === 'empty' && fresh.version === 1 && same(fresh.imports, {}) && fresh.warnings.length === 0 && fresh.updatedAt === null && fresh.corrupt === false);
    check('loadLedger 只读：不创建目录/文件', !fs.existsSync(ledgerFile) && !fs.existsSync(ledgerDir));

    // 第一次保存
    const save1 = saveLedger({ imports: { 'chat-a': recA } }, { dshHome: home, now: T(10) });
    check('saveLedger 返回 ok/path/无旧备份', save1.ok === true && save1.path === ledgerFile && save1.backupPath === null && save1.corruptPreserved === null && save1.updatedAt === ISO(10));
    const text1 = fs.readFileSync(ledgerFile, 'utf8');
    const json1 = JSON.parse(text1);
    check('账本文件：version 1 + updatedAt + imports（UTF-8 无 BOM、带结尾换行）', json1.version === 1 && json1.updatedAt === ISO(10) && json1.imports['chat-a'].sessionId === 'session-a' && text1.endsWith('\n') && !text1.startsWith('\uFEFF'));
    check('saveLedger 后无残留临时文件/锁文件', same(listDir(ledgerDir), ['imports.json']), listDir(ledgerDir).join(','));

    // 读取
    const loaded1 = loadLedger({ dshHome: home });
    check('loadLedger 读取已保存账本：recoveredFrom:file、无 warning', loaded1.exists === true && loaded1.recoveredFrom === 'file' && loaded1.corrupt === false && loaded1.warnings.length === 0 && loaded1.imports['chat-a'].title === 'A' && loaded1.updatedAt === ISO(10));

    // 第二次保存 → .bak = 第一份
    const save2 = saveLedger({ imports: { 'chat-a': recA, 'chat-b': recB } }, { dshHome: home, now: T(11) });
    const text2 = fs.readFileSync(ledgerFile, 'utf8');
    check('第二次保存：backupPath = imports.json.bak，内容 = 上一份好账本', save2.backupPath === `${ledgerFile}.bak` && fs.readFileSync(save2.backupPath, 'utf8') === text1);
    check('第二次保存：目标含新内容、无临时/锁残留', same(Object.keys(JSON.parse(text2).imports).sort(), ['chat-a', 'chat-b']) && same(listDir(ledgerDir), ['imports.json', 'imports.json.bak']), listDir(ledgerDir).join(','));

    // 第三次保存 → .bak = 第二份
    const save3 = saveLedger({ imports: { 'chat-a': recA, 'chat-b': recB, 'chat-c': recC } }, { dshHome: home, now: T(12) });
    const text3 = fs.readFileSync(ledgerFile, 'utf8');
    check('第三次保存：.bak 更新为第二份，目标为第三份', fs.readFileSync(save3.backupPath, 'utf8') === text2 && fs.readFileSync(ledgerFile, 'utf8') === text3 && Object.keys(JSON.parse(text3).imports).length === 3);

    // 锁占用：fresh lock → 超时抛 LEDGER_LOCKED，目标不变，不偷锁
    const lockFile = `${ledgerFile}.lock`;
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, at: new Date().toISOString() }), 'utf8');
    let lockError = null;
    const lockStart = Date.now();
    try {
      saveLedger({ imports: { 'chat-a': recA } }, { dshHome: home, lockRetryMs: 140, lockPollMs: 20 });
    } catch (error) {
      lockError = error;
    }
    const lockElapsed = Date.now() - lockStart;
    check('锁占用：重试超时抛 LEDGER_LOCKED', lockError && lockError.code === 'LEDGER_LOCKED' && /占用/.test(lockError.message), lockError?.message);
    check('锁占用：等待时间受 lockRetryMs 限制（≤2s）', lockElapsed >= 100 && lockElapsed < 1500, `${lockElapsed}ms`);
    check('锁占用：目标账本未被改动、未生成 .bak/临时文件', fs.readFileSync(ledgerFile, 'utf8') === text3 && !fs.existsSync(`${ledgerFile}.bak.tmp`) && !fs.existsSync(`${ledgerFile}.tmp`) && listDir(ledgerDir).filter((n) => n.includes('.tmp-')).length === 0);
    check('锁占用：他人的锁没有被删除', fs.existsSync(lockFile));

    // 陈旧锁：mtime 超过 30s → 自动回收并成功写入
    const staleDate = new Date(Date.now() - 31000);
    fs.utimesSync(lockFile, staleDate, staleDate);
    const saveStale = saveLedger({ imports: { 'chat-a': recA, 'chat-b': recB } }, { dshHome: home, now: T(13) });
    check('陈旧锁（>30s）自动回收，写入成功、锁文件被清理', saveStale.ok === true && !fs.existsSync(lockFile) && Object.keys(JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).imports).length === 2);
    check('陈旧锁回收后无残留临时文件', listDir(ledgerDir).filter((n) => n.includes('.tmp-')).length === 0, listDir(ledgerDir).join(','));

    // 自定义 staleLockMs：锁龄 10ms + staleLockMs:5 → 视为陈旧（验证可配置）
    fs.writeFileSync(lockFile, 'x', 'utf8');
    const almostStale = new Date(Date.now() - 10);
    fs.utimesSync(lockFile, almostStale, almostStale);
    const staleZero = saveLedger({ imports: { 'chat-a': recA } }, { dshHome: home, now: T(14), staleLockMs: 5 });
    check('staleLockMs 可配置（锁龄 > staleLockMs 即回收）', staleZero.ok === true && !fs.existsSync(lockFile));

    // ---- 损坏账本：回退 .bak → 下次写入保留 corrupt ----
    // 当前 ledger 有效；先造 .bak = 含 chat-a/chat-b 的上一份（先恢复两份，再保存一份制造 .bak）
    saveLedger({ imports: { 'chat-a': recA, 'chat-b': recB, 'chat-c': recC } }, { dshHome: home, now: T(20) }); // .bak = chat-a only (previous)
    saveLedger({ imports: { 'chat-a': recA, 'chat-b': recB, 'chat-c': recC, 'chat-d': makeRecord({ conversation: makeConversation('chat-d', 'D', ['丁']), sessionId: 'session-d', workspace: ws, source: { type: 'raw', updatedAt: T(4) } }) } }, { dshHome: home, now: T(21) });
    const goodTarget = fs.readFileSync(ledgerFile, 'utf8');
    const goodBak = fs.readFileSync(`${ledgerFile}.bak`, 'utf8');
    const corruptText = '{"version":1,"imports":{"chat-a":';
    fs.writeFileSync(ledgerFile, corruptText, 'utf8');

    const corruptLoad = loadLedger({ dshHome: home });
    check('损坏账本：回退到 .bak（recoveredFrom:bak、corrupt:true）', corruptLoad.recoveredFrom === 'bak' && corruptLoad.corrupt === true && corruptLoad.exists === true);
    check('损坏账本：从 .bak 读出内容（3 个会话，不含最新的 chat-d）', Object.keys(corruptLoad.imports).sort().join(',') === 'chat-a,chat-b,chat-c', Object.keys(corruptLoad.imports).sort().join(','));
    check('损坏账本：产生警告并说明回退备份', corruptLoad.warnings.length === 1 && /损坏/.test(corruptLoad.warnings[0]) && /备份/.test(corruptLoad.warnings[0]), corruptLoad.warnings[0]);
    const loadWarnCalls = [];
    loadLedger({ dshHome: home, onWarning: (m) => loadWarnCalls.push(m) });
    check('loadLedger 支持 onWarning 回调', loadWarnCalls.length === 1 && loadWarnCalls[0] === corruptLoad.warnings[0]);

    // 再次写入：保留 corrupt、不覆盖 .bak、写新账本
    const recE = makeRecord({ conversation: makeConversation('chat-e', 'E', ['戊']), sessionId: 'session-e', workspace: ws, source: { type: 'official-zip', updatedAt: T(5) } });
    const saveCorrupt = saveLedger({ imports: { ...corruptLoad.imports, 'chat-e': recE } }, { dshHome: home, now: T(22) });
    check('损坏后写入：corruptPreserved 指向 imports.json.corrupt-<ts>', typeof saveCorrupt.corruptPreserved === 'string' && path.basename(saveCorrupt.corruptPreserved).startsWith('imports.json.corrupt-'), saveCorrupt.corruptPreserved);
    check('损坏后写入：corrupt 文件内容 = 原损坏文本', fs.readFileSync(saveCorrupt.corruptPreserved, 'utf8') === corruptText);
    check('损坏后写入：.bak 保持上一份好副本（不被损坏内容覆盖）', fs.readFileSync(`${ledgerFile}.bak`, 'utf8') === goodBak);
    const afterCorrupt = loadLedger({ dshHome: home });
    check('损坏后写入：账本恢复有效且包含回退内容 + 新记录', afterCorrupt.recoveredFrom === 'file' && afterCorrupt.corrupt === false && Object.keys(afterCorrupt.imports).sort().join(',') === 'chat-a,chat-b,chat-c,chat-e', Object.keys(afterCorrupt.imports).sort().join(','));
    check('损坏后写入：backupPath 为 null（未把损坏文件当旧好副本）', saveCorrupt.backupPath === null);
    check('损坏后写入：警告包含保留 corrupt 文件', saveCorrupt.warnings.some((w) => /保留为/.test(w) && /corrupt/.test(w)), saveCorrupt.warnings.join(' | '));
    check('损坏后写入：无临时/锁残留', listDir(ledgerDir).filter((n) => n.includes('.tmp-') || n.endsWith('.lock')).length === 0, listDir(ledgerDir).join(','));

    // ---- 损坏且无备份 ----
    const home2 = path.join(root, 'home-corrupt-nobak');
    makeSession(home2, 'session-x');
    const file2 = ledgerPath({ dshHome: home2 });
    fs.mkdirSync(path.dirname(file2), { recursive: true });
    fs.writeFileSync(file2, 'not json at all', 'utf8');
    const load2 = loadLedger({ dshHome: home2 });
    check('损坏且无 .bak：空账本 + corrupt:true + 警告', load2.exists === true && load2.corrupt === true && load2.recoveredFrom === 'empty' && same(load2.imports, {}) && load2.warnings.length === 1 && /没有可用备份/.test(load2.warnings[0]) && /空记录/.test(load2.warnings[0]), load2.warnings[0]);
    const recX = makeRecord({ conversation: makeConversation('chat-x', 'X', ['叉']), sessionId: 'session-x', workspace: { id: 'ws', path: path.join(root, 'ws-x') }, source: { type: 'raw', updatedAt: T(1) } });
    const saveNoBak = saveLedger({ imports: { 'chat-x': recX } }, { dshHome: home2, now: T(23) });
    check('损坏无备份后写入：保留 corrupt、写新账本、无 .bak', typeof saveNoBak.corruptPreserved === 'string' && fs.readFileSync(saveNoBak.corruptPreserved, 'utf8') === 'not json at all' && saveNoBak.backupPath === null && !fs.existsSync(`${file2}.bak`) && Object.keys(loadLedger({ dshHome: home2 }).imports).join(',') === 'chat-x', listDir(path.dirname(file2)).join(','));

    // ---- 损坏且 .bak 也损坏 ----
    const home3 = path.join(root, 'home-corrupt-both');
    makeSession(home3, 'session-y');
    const file3 = ledgerPath({ dshHome: home3 });
    fs.mkdirSync(path.dirname(file3), { recursive: true });
    fs.writeFileSync(file3, '{broken', 'utf8');
    fs.writeFileSync(`${file3}.bak`, '{also broken', 'utf8');
    const load3 = loadLedger({ dshHome: home3 });
    check('损坏且 .bak 也损坏：空账本 + 两条线索的警告', load3.corrupt === true && load3.recoveredFrom === 'empty' && same(load3.imports, {}) && load3.warnings.some((w) => /备份.*无法使用/.test(w)), load3.warnings.join(' | '));
    const saveBadBak = saveLedger({ imports: {} }, { dshHome: home3, now: T(24) });
    check('损坏且 .bak 也损坏：写入时保留 corrupt、不覆盖 .bak', typeof saveBadBak.corruptPreserved === 'string' && fs.readFileSync(saveBadBak.corruptPreserved, 'utf8') === '{broken' && fs.readFileSync(`${file3}.bak`, 'utf8') === '{also broken' && saveBadBak.backupPath === null);

    // ---- 版本/结构不合法 ----
    const home4 = path.join(root, 'home-invalid');
    const file4 = ledgerPath({ dshHome: home4 });
    fs.mkdirSync(path.dirname(file4), { recursive: true });
    fs.writeFileSync(file4, JSON.stringify({ version: 2, imports: {} }), 'utf8');
    const load4 = loadLedger({ dshHome: home4 });
    check('不支持的账本版本 → 视为损坏（空 + 警告）', load4.corrupt === true && load4.recoveredFrom === 'empty' && load4.warnings.length === 1 && /版本/.test(load4.warnings[0]), load4.warnings[0]);
    fs.writeFileSync(file4, JSON.stringify({ version: 1, imports: [] }), 'utf8');
    const load4b = loadLedger({ dshHome: home4 });
    check('imports 非对象 → 视为损坏', load4b.corrupt === true && load4b.recoveredFrom === 'empty' && /imports/.test(load4b.warnings[0]));
    // 无效条目被忽略 + 警告，好条目保留
    const goodEntry = makeRecord({ conversation: makeConversation('chat-good', '好', ['好']), sessionId: 'session-good', workspace: { id: 'ws', path: path.join(root, 'ws-good') }, source: { type: 'raw', updatedAt: 1 } });
    fs.writeFileSync(file4, JSON.stringify({ version: 1, updatedAt: ISO(30), imports: { 'chat-good': goodEntry, 'chat-bad': null, 'chat-bad2': { sessionId: '' } } }), 'utf8');
    const load4c = loadLedger({ dshHome: home4 });
    check('账本中无效条目忽略并警告、有效条目保留', load4c.corrupt === false && load4c.recoveredFrom === 'file' && Object.keys(load4c.imports).join(',') === 'chat-good' && load4c.warnings.length === 1 && /无效条目/.test(load4c.warnings[0]), load4c.warnings.join(' | '));

    // ---- 过期清理（save 时 prune）----
    const home5 = path.join(root, 'home-prune');
    makeSession(home5, 'session-live-1');
    makeSession(home5, 'session-live-2');
    makeSession(home5, 'session-promo-live');
    const ws5 = { id: 'ws', path: path.join(root, 'ws-prune') };
    const liveRec = makeRecord({ conversation: makeConversation('chat-live', '活', ['活']), sessionId: 'session-live-1', workspace: ws5, source: { type: 'raw', updatedAt: 10 } });
    // 手工构造带过期历史/过期顶层/待提升的记录
    const staleHistory = {
      ...liveRec,
      sessionId: 'session-gone-top',
      history: [
        { sessionId: 'session-gone-old', workspace: ws5, importedAt: '2025-01-01T00:00:00.000Z', fingerprint: { content: 'sha256:gone' }, source: { type: 'raw', updatedAt: 1 }, messageCount: 2, turnCount: 1 },
        { sessionId: 'session-live-1', workspace: ws5, importedAt: '2026-01-01T00:00:00.000Z', fingerprint: liveRec.fingerprint, source: liveRec.source, messageCount: 2, turnCount: 1 },
      ],
    };
    const staleEntry = {
      conversationId: 'chat-stale',
      title: '全过期',
      fingerprint: { content: 'sha256:stale' },
      source: { type: 'raw', updatedAt: 1 },
      workspace: ws5,
      sessionId: 'session-gone-1',
      importedAt: '2025-01-01T00:00:00.000Z',
      messageCount: 2,
      turnCount: 1,
      history: [
        { sessionId: 'session-gone-1', workspace: ws5, importedAt: '2025-01-01T00:00:00.000Z', fingerprint: { content: 'sha256:stale' }, source: { type: 'raw', updatedAt: 1 }, messageCount: 2, turnCount: 1 },
        { sessionId: 'session-gone-2', workspace: ws5, importedAt: '2025-01-02T00:00:00.000Z', fingerprint: { content: 'sha256:stale2' }, source: { type: 'raw', updatedAt: 2 }, messageCount: 2, turnCount: 1 },
      ],
    };
    const promoEntry = {
      conversationId: 'chat-promo',
      title: '提升',
      fingerprint: { content: 'sha256:promo-old' },
      source: { type: 'raw', updatedAt: 100 },
      workspace: ws5,
      sessionId: 'session-promo-dead',
      importedAt: '2025-01-01T00:00:00.000Z',
      messageCount: 2,
      turnCount: 1,
      history: [
        { sessionId: 'session-promo-dead', workspace: ws5, importedAt: '2025-01-01T00:00:00.000Z', fingerprint: { content: 'sha256:promo-old' }, source: { type: 'raw', updatedAt: 100 }, messageCount: 2, turnCount: 1 },
        { sessionId: 'session-promo-live', workspace: ws5, importedAt: '2026-01-01T00:00:00.000Z', fingerprint: { content: 'sha256:promo-live' }, source: { type: 'official-zip', updatedAt: 200 }, messageCount: 4, turnCount: 2 },
      ],
    };
    // 先用 pruneStale:false 种入过期记录
    const seeded = saveLedger({ imports: { 'chat-live': staleHistory, 'chat-stale': staleEntry, 'chat-promo': promoEntry } }, { dshHome: home5, now: T(40), pruneStale: false });
    check('pruneStale:false 可保留过期记录（便于读取侧测试）', seeded.pruned.length === 0 && Object.keys(JSON.parse(fs.readFileSync(ledgerPath({ dshHome: home5 }), 'utf8')).imports).length === 3);
    const prunedSave = saveLedger({ imports: { 'chat-live': staleHistory, 'chat-stale': staleEntry, 'chat-promo': promoEntry } }, { dshHome: home5, now: T(41) });
    const prunedLedger = loadLedger({ dshHome: home5 });
    check('过期清理：全过期记录被删除、过期历史被剔除', !prunedLedger.imports['chat-stale'] && prunedLedger.imports['chat-live'].history.length === 1 && prunedLedger.imports['chat-live'].history[0].sessionId === 'session-live-1');
    check('过期清理：顶层会话不存在但历史存活 → 提升最优历史项', prunedLedger.imports['chat-promo'] && prunedLedger.imports['chat-promo'].sessionId === 'session-promo-live' && prunedLedger.imports['chat-promo'].title === '提升' && prunedLedger.imports['chat-promo'].fingerprint.content === 'sha256:promo-live' && prunedLedger.imports['chat-promo'].messageCount === 4 && prunedLedger.imports['chat-promo'].source.type === 'official-zip' && prunedLedger.imports['chat-promo'].history.length === 1 && prunedLedger.imports['chat-promo'].history[0].sessionId === 'session-promo-live', JSON.stringify({ sessionId: prunedLedger.imports['chat-promo']?.sessionId, history: prunedLedger.imports['chat-promo']?.history?.length }));
    check('过期清理：pruned 报告 dropped/历史清理/提升', prunedSave.pruned.some((p) => p.conversationId === 'chat-stale' && p.dropped === true && p.sessionIds.includes('session-gone-1') && p.sessionIds.includes('session-gone-2')) && prunedSave.pruned.some((p) => p.conversationId === 'chat-live' && p.dropped === false && p.sessionIds.includes('session-gone-old')) && prunedSave.pruned.some((p) => p.conversationId === 'chat-promo' && p.promotedFrom === 'session-promo-dead' && p.promotedTo === 'session-promo-live'), JSON.stringify(prunedSave.pruned));
    check('过期清理：给出警告（全过期清理 / 顶层失效提升）', prunedSave.warnings.some((w) => /清理过期导入记录/.test(w) && /chat-stale/.test(w)) && prunedSave.warnings.some((w) => /原会话已不存在/.test(w) && /chat-live/.test(w)) && prunedSave.warnings.some((w) => /原会话已不存在/.test(w) && /chat-promo/.test(w)), prunedSave.warnings.join(' | '));

    // 自定义 file 路径（不依赖 dshHome 布局）
    const customFile = path.join(root, 'custom', 'my-ledger.json');
    const customSave = saveLedger({ imports: {} }, { file: customFile, dshHome: home, now: T(50) });
    check('saveLedger 支持自定义 file 路径（锁/bak 同目录派生）', customSave.path === customFile && fs.existsSync(customFile) && !fs.existsSync(`${customFile}.lock`));
    check('loadLedger 支持自定义 file 路径', loadLedger({ file: customFile }).recoveredFrom === 'file');
  }

  // ================================================================ 7. readImportedMarks
  {
    const home = path.join(root, 'home-marks');
    const wsM = path.join(root, 'ws-marks');
    const wsM2 = path.join(root, 'ws-marks2');
    const oldMissingPath = path.join(root, 'ws-old-missing');
    for (const sid of [
      'session-ledger-1',
      'session-ledger-wsm',
      'session-ledger-win',
      'session-manifest-win',
      'session-history-live',
      'session-manifest-1',
      'session-corrupt',
      'session-nofields',
      'session-foreign',
      'session-multi-old',
      'session-multi-new',
      'session-archive-1',
      'session-win',
    ]) {
      makeSession(home, sid);
    }

    const rawRecord = (over) => ({
      conversationId: 'chat-x',
      title: '标题',
      fingerprint: { content: 'sha256:ledger-x', definition: 'sha256:def-x' },
      source: { type: 'official-zip', path: 'D:/e.zip', entry: 'chat_sessions/x.json', updatedAt: 1000 },
      workspace: { id: 'ws', path: wsM },
      sessionId: 'session-ledger-1',
      importedAt: '2026-01-01T00:00:00.000Z',
      messageCount: 4,
      turnCount: 2,
      options: {},
      ...over,
    });

    const histTop = rawRecord({
      conversationId: 'chat-hist',
      title: '历史提升',
      sessionId: 'session-hist-dead',
      fingerprint: { content: 'sha256:hist-top' },
      source: { type: 'official-zip', updatedAt: 1500 },
      messageCount: 5,
    });
    const histEntry = (sid, content, updatedAt, messageCount) => ({
      sessionId: sid,
      title: '历史提升',
      workspace: { id: 'ws', path: wsM },
      importedAt: '2026-01-02T00:00:00.000Z',
      fingerprint: { content },
      source: { type: 'official-zip', updatedAt },
      messageCount,
      turnCount: 2,
    });
    histTop.history = [histEntry('session-hist-dead', 'sha256:hist-top', 1500, 5), histEntry('session-history-live', 'sha256:hist-live', 2000, 7)];

    const ledgerSeed = {
      'chat-1': rawRecord({ conversationId: 'chat-1', title: '账本一', sessionId: 'session-ledger-1', source: { type: 'official-zip', path: 'D:/e.zip', entry: 'chat_sessions/chat-1.json', updatedAt: 1000 }, messageCount: 4, importedAt: '2026-01-01T00:00:00.000Z' }),
      'chat-ledger-wsm': rawRecord({ conversationId: 'chat-ledger-wsm', title: '路径变了', sessionId: 'session-ledger-wsm', workspace: { id: 'ws', path: oldMissingPath }, source: { type: 'extension-json', updatedAt: 1200 }, messageCount: 3 }),
      'chat-hist': histTop,
      'chat-dead': rawRecord({ conversationId: 'chat-dead', title: '已删除', sessionId: 'session-dead-not-exist', fingerprint: { content: 'sha256:dead' }, source: { type: 'raw', updatedAt: 1 }, messageCount: 2 }),
      'chat-win': rawRecord({ conversationId: 'chat-win', title: '账本优先', sessionId: 'session-ledger-win', source: { type: 'extension-json', updatedAt: 1300 }, messageCount: 6 }),
    };
    saveLedger({ imports: ledgerSeed }, { dshHome: home, now: T(60), pruneStale: false });

    const writeManifest = (sidecarRoot, sessionId, manifest) => {
      const dir = path.join(sidecarRoot, sessionId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2), 'utf8');
    };
    const manifestOk = (over) => ({
      format: 'dsh-deepseek-import/manifest',
      version: 1,
      conversationId: 'chat-m1',
      sessionId: 'session-manifest-1',
      title: '清单一',
      workspace: { id: 'ws', path: wsM },
      importedAt: '2026-02-01T00:00:00.000Z',
      source: { type: 'extension-json', path: 'D:/m1.json', updatedAt: 5000 },
      branch: { rule: 'current', selectedMessages: 6, importedMessages: 6 },
      fingerprint: { content: 'sha256:manifest1', definition: 'sha256:manifest1-def' },
      ...over,
    });
    // wsM 清单
    writeManifest(path.join(wsM, '.dsh-imported'), 'session-manifest-1', manifestOk());
    writeManifest(path.join(wsM, '.dsh-imported'), 'session-manifest-dead', manifestOk({ conversationId: 'chat-md', sessionId: 'session-manifest-dead', title: '过期清单' }));
    writeManifest(path.join(wsM, '.dsh-imported'), 'session-corrupt', '{ not valid json');
    writeManifest(path.join(wsM, '.dsh-imported'), 'session-nofields', { format: 'dsh-deepseek-import/manifest', version: 1, sessionId: 'session-nofields', title: '缺字段' });
    writeManifest(path.join(wsM, '.dsh-imported'), 'session-foreign', { format: 'some-other-tool/manifest', version: 1, conversationId: 'chat-foreign', sessionId: 'session-foreign', fingerprint: { content: 'sha256:f' } });
    writeManifest(path.join(wsM, '.dsh-imported'), 'session-win', manifestOk({ conversationId: 'chat-win', sessionId: 'session-manifest-win', title: '清单里的账本一', source: { type: 'official-zip', updatedAt: 9000 }, branch: { selectedMessages: 9 }, fingerprint: { content: 'sha256:manifest-win' } }));
    // 0.5 风格旁挂目录：只有 thinking.md，无 manifest
    fs.mkdirSync(path.join(wsM, '.dsh-imported', 'session-05-sidecar'), { recursive: true });
    fs.writeFileSync(path.join(wsM, '.dsh-imported', 'session-05-sidecar', 'thinking.md'), '# 0.5 旁挂\n', 'utf8');
    // 其他非目录文件
    fs.writeFileSync(path.join(wsM, '.dsh-imported', '.gitignore'), '*\n', 'utf8');
    // wsM2 清单（同会话两个清单：取最优）
    writeManifest(path.join(wsM2, '.dsh-imported'), 'session-multi-old', manifestOk({ conversationId: 'chat-multi', sessionId: 'session-multi-old', title: '多清单旧', workspace: { id: 'ws2', path: wsM2 }, source: { type: 'extension-json', updatedAt: 7000 }, branch: { selectedMessages: 4 }, fingerprint: { content: 'sha256:multi-old' } }));
    writeManifest(path.join(wsM2, '.dsh-imported'), 'session-multi-new', manifestOk({ conversationId: 'chat-multi', sessionId: 'session-multi-new', title: '多清单新', workspace: { id: 'ws2', path: wsM2 }, source: { type: 'official-zip', updatedAt: 8000 }, branch: { selectedMessages: 6 }, fingerprint: { content: 'sha256:multi-new' } }));
    // import-archive 清单
    writeManifest(path.join(home, 'import-archive'), 'session-archive-1', manifestOk({ conversationId: 'chat-archive', sessionId: 'session-archive-1', title: '归档', workspace: { id: 'ws2', path: wsM2 }, source: { type: 'official-zip', updatedAt: 6000 }, branch: { selectedMessages: 8 }, fingerprint: { content: 'sha256:archive1' } }));
    writeManifest(path.join(home, 'import-archive'), 'session-archive-dead', manifestOk({ conversationId: 'chat-archive-dead', sessionId: 'session-archive-dead', title: '归档过期' }));

    const marks = readImportedMarks({ dshHome: home, workspacePaths: [wsM, wsM2] });
    const byConv = marks.byConversation;
    const bySess = marks.bySession;

    check('marks：返回形状 {byConversation, bySession, warnings, stale, ledgerPath}', typeof byConv === 'object' && typeof bySess === 'object' && Array.isArray(marks.warnings) && Array.isArray(marks.stale) && marks.ledgerPath === ledgerPath({ dshHome: home }));

    // 账本标记
    const m1 = byConv['chat-1'];
    check(
      'marks（账本）：字段齐全',
      m1 &&
        m1.conversationId === 'chat-1' &&
        m1.sessionId === 'session-ledger-1' &&
        m1.title === '账本一' &&
        m1.workspaceId === 'ws' &&
        m1.workspacePath === wsM &&
        m1.importedAt === '2026-01-01T00:00:00.000Z' &&
        m1.sourceUpdatedAt === 1000 &&
        m1.messageCount === 4 &&
        m1.contentFingerprint === 'sha256:ledger-x' &&
        m1.from === 'ledger' &&
        m1.sourceType === 'official-zip',
      JSON.stringify(m1)
    );
    check('marks：bySession 与 byConversation 一致（同一对象）', bySess['session-ledger-1'] === m1);
    check('marks：importedAt 为 ISO 字符串、sourceUpdatedAt 为 epoch ms 数字', typeof m1.importedAt === 'string' && !Number.isNaN(Date.parse(m1.importedAt)) && typeof m1.sourceUpdatedAt === 'number' && typeof m1.messageCount === 'number');

    // 工作区路径不匹配不影响有效性
    const mWsm = byConv['chat-ledger-wsm'];
    check('marks：工作区路径不匹配（旧路径已不存在）仍有效', mWsm && mWsm.sessionId === 'session-ledger-wsm' && mWsm.workspacePath === oldMissingPath && mWsm.from === 'ledger' && mWsm.sourceUpdatedAt === 1200 && mWsm.messageCount === 3, JSON.stringify(mWsm));

    // 顶层已删 → 用存活且最优的历史项
    const mHist = byConv['chat-hist'];
    check('marks：顶层会话删除但 history 存活 → 使用存活历史项（sessionId/sourceUpdatedAt/messageCount/内容指纹）', mHist && mHist.sessionId === 'session-history-live' && mHist.sourceUpdatedAt === 2000 && mHist.messageCount === 7 && mHist.contentFingerprint === 'sha256:hist-live' && mHist.importedAt === '2026-01-02T00:00:00.000Z' && mHist.from === 'ledger', JSON.stringify(mHist));
    check('marks：被删顶层会话不进 bySession', bySess['session-hist-dead'] === undefined && bySess['session-history-live'] === mHist);

    // 过期账本标记被忽略
    check('marks：过期账本标记（会话目录不存在）被忽略', byConv['chat-dead'] === undefined && bySess['session-dead-not-exist'] === undefined);
    check('marks：过期账本标记进 stale（source:ledger）', marks.stale.some((s) => s.source === 'ledger' && s.conversationId === 'chat-dead' && s.sessionIds.includes('session-dead-not-exist')));

    // manifest 回退
    const mM1 = byConv['chat-m1'];
    check(
      'marks（清单）：.dsh-imported manifest → mark 字段',
      mM1 &&
        mM1.from === 'manifest' &&
        mM1.sessionId === 'session-manifest-1' &&
        mM1.title === '清单一' &&
        mM1.workspaceId === 'ws' &&
        mM1.workspacePath === wsM &&
        mM1.importedAt === '2026-02-01T00:00:00.000Z' &&
        mM1.sourceUpdatedAt === 5000 &&
        mM1.messageCount === 6 &&
        mM1.contentFingerprint === 'sha256:manifest1' &&
        mM1.sourceType === 'extension-json',
      JSON.stringify(mM1)
    );
    check('marks（清单）：bySession 包含清单会话', bySess['session-manifest-1'] === mM1);

    const mArchive = byConv['chat-archive'];
    check(
      'marks（清单）：$DSH_HOME/import-archive manifest → mark 字段',
      mArchive && mArchive.from === 'manifest' && mArchive.sessionId === 'session-archive-1' && mArchive.workspacePath === wsM2 && mArchive.workspaceId === 'ws2' && mArchive.sourceUpdatedAt === 6000 && mArchive.messageCount === 8 && mArchive.contentFingerprint === 'sha256:archive1' && mArchive.sourceType === 'official-zip' && mArchive.title === '归档',
      JSON.stringify(mArchive)
    );

    // 同一会话多个 manifest：取最优（sourceUpdatedAt 高者）
    const mMulti = byConv['chat-multi'];
    check('marks（清单）：同会话多清单取最优（新的/更全的胜）', mMulti && mMulti.sessionId === 'session-multi-new' && mMulti.sourceUpdatedAt === 8000 && mMulti.messageCount === 6 && mMulti.contentFingerprint === 'sha256:multi-new' && mMulti.title === '多清单新', JSON.stringify(mMulti));

    // 账本优先于清单
    const mWin = byConv['chat-win'];
    check('marks：账本优先于清单（同 conversationId）', mWin && mWin.from === 'ledger' && mWin.sessionId === 'session-ledger-win' && mWin.sourceUpdatedAt === 1300 && mWin.messageCount === 6, JSON.stringify(mWin));
    check('marks：被账本覆盖的清单会话不进 bySession', bySess['session-manifest-win'] === undefined && !Object.values(byConv).some((m) => m.sessionId === 'session-manifest-win'));

    // 过期/异常清单
    check('marks：过期清单（会话不存在）被忽略并进 stale', byConv['chat-md'] === undefined && marks.stale.some((s) => s.source === 'manifest' && s.conversationId === 'chat-md'));
    check('marks：过期归档清单被忽略并进 stale', byConv['chat-archive-dead'] === undefined && marks.stale.some((s) => s.source === 'manifest' && s.conversationId === 'chat-archive-dead'));
    check('marks：坏 manifest JSON 产生警告（含文件路径），不影响其它标记', marks.warnings.length === 1 && /不是合法 JSON/.test(marks.warnings[0]) && marks.warnings[0].includes('session-corrupt') && byConv['chat-nofields'] === undefined && byConv['chat-foreign'] === undefined);
    check('marks：缺字段/外来格式 manifest 静默忽略、不产生额外警告', !marks.warnings.some((w) => /nofields|foreign/.test(w)));
    check('marks：0.5 风格无 manifest 的旁挂目录不产生标记/警告', !Object.values(byConv).some((m) => m.sessionId === 'session-05-sidecar') && !marks.warnings.some((w) => /session-05-sidecar/.test(w)));

    const expectedConvs = ['chat-1', 'chat-archive', 'chat-hist', 'chat-ledger-wsm', 'chat-m1', 'chat-multi', 'chat-win'];
    check('marks：byConversation 集合 = 账本有效 + 清单回退（无过期/无效）', same(Object.keys(byConv).sort(), expectedConvs), Object.keys(byConv).sort().join(','));
    check('marks：bySession 集合 = 最终标记的会话（7 个）', Object.keys(bySess).length === 7 && bySess['session-ledger-1'] && bySess['session-history-live'] && bySess['session-manifest-1'] && bySess['session-multi-new'] && bySess['session-archive-1'], Object.keys(bySess).join(','));

    // 默认 workspacePaths：只扫归档目录 + 账本，不扫工作区 .dsh-imported
    const defaultWsMarks = readImportedMarks({ dshHome: home });
    check('marks：缺省 workspacePaths=[] → 只含账本 + import-archive 清单', defaultWsMarks.byConversation['chat-1'] && defaultWsMarks.byConversation['chat-archive'] && defaultWsMarks.byConversation['chat-hist'] && defaultWsMarks.byConversation['chat-ledger-wsm'] && defaultWsMarks.byConversation['chat-win'] && !defaultWsMarks.byConversation['chat-m1'] && !defaultWsMarks.byConversation['chat-multi'], Object.keys(defaultWsMarks.byConversation).sort().join(','));

    // workspacePaths 支持 {path} 对象、去重、相对不存在的目录忽略
    const objWsMarks = readImportedMarks({ dshHome: home, workspacePaths: [{ path: wsM, id: 'ws' }, wsM, wsM2, path.join(root, 'no-such-ws')] });
    check('marks：workspacePaths 支持 {path} 对象并去重、忽略不存在目录', same(Object.keys(objWsMarks.byConversation).sort(), expectedConvs), Object.keys(objWsMarks.byConversation).sort().join(','));

    // workspacePath 单数参数兼容
    const singularWs = readImportedMarks({ dshHome: home, workspacePath: wsM });
    check('marks：workspacePath（单数）兼容', Boolean(singularWs.byConversation['chat-m1']) && !singularWs.byConversation['chat-multi']);
    // 数组位置参数兼容（dshHome 取 DSH_HOME 环境变量）
    process.env.DSH_HOME = home;
    const arrayArgs = readImportedMarks([wsM, wsM2]);
    process.env.DSH_HOME = envHome;
    check('marks：readImportedMarks([ws...]) 位置参数（dshHome 取 env）', same(Object.keys(arrayArgs.byConversation).sort(), expectedConvs) && Boolean(arrayArgs.byConversation['chat-1']) && Boolean(arrayArgs.byConversation['chat-m1']) && Boolean(arrayArgs.byConversation['chat-multi']), Object.keys(arrayArgs.byConversation).sort().join(','));

    // 显式 ledger 参数
    const loadedLedger = loadLedger({ dshHome: home });
    const withLedger = readImportedMarks({ dshHome: home, workspacePaths: [wsM, wsM2], ledger: loadedLedger });
    check('marks：显式传 ledger 结果等价于自动读取', same(Object.keys(withLedger.byConversation).sort(), expectedConvs));
    const noLedger = readImportedMarks({ dshHome: home, workspacePaths: [wsM, wsM2], ledger: null });
    check('marks：ledger:null 忽略账本，仅清单回退', !noLedger.byConversation['chat-1'] && Boolean(noLedger.byConversation['chat-m1']) && Boolean(noLedger.byConversation['chat-multi']) && Boolean(noLedger.byConversation['chat-archive']));

    // 损坏账本 + 清单回退 同时工作，警告透传
    const homeCM = path.join(root, 'home-marks-corrupt');
    makeSession(homeCM, 'session-cm');
    const fileCM = ledgerPath({ dshHome: homeCM });
    fs.mkdirSync(path.dirname(fileCM), { recursive: true });
    fs.writeFileSync(fileCM, '{"version":1,"imports":', 'utf8');
    writeManifest(path.join(homeCM, 'import-archive'), 'session-cm', manifestOk({ conversationId: 'chat-cm', sessionId: 'session-cm', title: '损坏回退', workspace: { id: 'ws', path: path.join(root, 'ws-cm') } }));
    const cmWarn = [];
    const cmMarks = readImportedMarks({ dshHome: homeCM, onWarning: (m) => cmWarn.push(m) });
    check('marks：账本损坏时清单回退仍可用 + 损坏警告透传', Boolean(cmMarks.byConversation['chat-cm']) && cmMarks.byConversation['chat-cm'].from === 'manifest' && cmMarks.warnings.some((w) => /损坏/.test(w) || /不可用/.test(w)), cmMarks.warnings.join(' | '));

    // DSH_HOME 环境变量
    process.env.DSH_HOME = home;
    const envMarks = readImportedMarks({ workspacePaths: [wsM, wsM2] });
    check('marks：dshHome 缺省走 DSH_HOME 环境变量', same(Object.keys(envMarks.byConversation).sort(), expectedConvs));
    process.env.DSH_HOME = envHome;

    // dshHome 字符串位置参数兼容
    const homeStrMarks = readImportedMarks(home);
    check('marks：readImportedMarks(home) 字符串位置参数', Boolean(homeStrMarks.byConversation['chat-1']));
    check('marks：不修改传入的 ledger 对象', same(Object.keys(loadedLedger.imports).sort(), ['chat-1', 'chat-dead', 'chat-hist', 'chat-ledger-wsm', 'chat-win']));
  }

  // ================================================================ 8. planDedupe
  {
    const homeP = path.join(root, 'home-plan');
    const wsP = { id: 'ws', path: path.join(root, 'ws-plan') };
    const sessionIds = [
      'session-p-ident',
      'session-p-rep',
      'session-p-more',
      'session-p-older',
      'session-p-fewer',
      'session-p-src-old',
      'session-p-src-new',
      'session-p-tie',
      'session-p-dupallow',
      'session-p-dupallow-better',
      'session-p-dup-run',
    ];
    for (const sid of sessionIds) makeSession(homeP, sid);

    const srco = (updatedAt, type = 'official-zip', extra = {}) => ({ type, path: 'D:/exports/plan.zip', entry: 'chat_sessions/x.json', updatedAt, ...extra });
    const convs = {
      ident: makeConversation('chat-ident', '同内容', ['同一个问题']),
      repOld: makeConversation('chat-rep-newer', '替换旧', ['旧问题']),
      moreOld: makeConversation('chat-rep-more', '更全旧', ['旧问题']),
      olderStored: makeConversation('chat-older', '已存新', ['已存的新问题']),
      fewerStored: makeConversation('chat-fewer', '已存多', ['多消息一', '多消息二']),
      srcOldStored: makeConversation('chat-src-old', '官方已存', ['来源问题']),
      srcNewStored: makeConversation('chat-src-new', '扩展已存', ['来源问题']),
      tieStored: makeConversation('chat-tie', '平局已存', ['平局问题']),
      dupAllowStored: makeConversation('chat-dupallow', '副本已存', ['副本问题']),
      dupAllowBetterStored: makeConversation('chat-dupallow-better', '副本更优已存', ['副本旧问题']),
      dupRunStored: makeConversation('chat-dup-run-ledger', '同批长', ['同批问题', '同批第二问']),
    };
    const seed = {
      'chat-ident': makeRecord({ conversation: convs.ident, sessionId: 'session-p-ident', workspace: wsP, source: srco(T(1)) }),
      'chat-rep-newer': makeRecord({ conversation: convs.repOld, sessionId: 'session-p-rep', workspace: wsP, source: srco(T(1)) }),
      'chat-rep-more': makeRecord({ conversation: convs.moreOld, sessionId: 'session-p-more', workspace: wsP, source: srco(T(1)) }),
      'chat-older': makeRecord({ conversation: convs.olderStored, sessionId: 'session-p-older', workspace: wsP, source: srco(T(2)) }),
      'chat-fewer': makeRecord({ conversation: convs.fewerStored, sessionId: 'session-p-fewer', workspace: wsP, source: srco(T(1)) }),
      'chat-src-old': makeRecord({ conversation: convs.srcOldStored, sessionId: 'session-p-src-old', workspace: wsP, source: srco(T(1), 'official-zip') }),
      'chat-src-new': makeRecord({ conversation: convs.srcNewStored, sessionId: 'session-p-src-new', workspace: wsP, source: srco(T(1), 'extension-json') }),
      'chat-tie': makeRecord({ conversation: convs.tieStored, sessionId: 'session-p-tie', workspace: wsP, source: srco(T(1), 'raw') }),
      'chat-dupallow': makeRecord({ conversation: convs.dupAllowStored, sessionId: 'session-p-dupallow', workspace: wsP, source: srco(T(1)) }),
      'chat-dupallow-better': makeRecord({ conversation: convs.dupAllowBetterStored, sessionId: 'session-p-dupallow-better', workspace: wsP, source: srco(T(1)) }),
      'chat-dup-run-ledger': makeRecord({ conversation: convs.dupRunStored, sessionId: 'session-p-dup-run', workspace: wsP, source: srco(T(1)) }),
    };
    saveLedger({ imports: seed }, { dshHome: homeP, now: T(70) });
    const ledgerP = loadLedger({ dshHome: homeP });
    const seedSnapshot = canonicalJson(ledgerP.imports);
    const planOpts = { ledger: ledgerP, dshHome: homeP };
    const cand = (conversation, source) => ({ conversation, source });

    // (a) 新导入
    {
      const c = cand(makeConversation('chat-new', '新会话', ['新问题']), srco(T(1)));
      const plan = planDedupe({ candidates: [c], ...planOpts });
      const d = plan.decisions[0];
      check('plan (a) 无标记 → import/new/dedupe.action=import', plan.decisions.length === 1 && d.action === 'import' && d.reason === 'new' && same(d.dedupe, { action: 'import' }) && d.conversationId === 'chat-new' && d.title === '新会话' && d.candidate === c);
      check('plan (a) importable/skipped/warnings', plan.importable.length === 1 && plan.importable[0] === c && plan.skipped.length === 0 && plan.warnings.length === 0);
      check('plan (a) 决策带指纹与指标', /^sha256:/.test(d.fingerprint.content) && /^sha256:/.test(d.fingerprint.definition) && d.messageCount === 2 && d.sourceUpdatedAt === T(1) && d.sourceType === 'official-zip');
    }

    // (b)(c)(d) 同批去重
    {
      const convA = makeConversation('chat-dup', '少', ['一']);
      const convB = makeConversation('chat-dup', '多', ['一', '二']);
      const candA = cand(convA, srco(T(1)));
      const candB = cand(convB, srco(T(1)));
      const plan = planDedupe({ candidates: [candA, candB], ledger: { version: 1, imports: {} }, dshHome: homeP });
      const [dA, dB] = plan.decisions;
      check('plan (b) 同批重复：更全者胜，另一个 skip duplicate-in-run', dA.action === 'skip' && dA.reason === 'duplicate-in-run' && dB.action === 'import' && dB.reason === 'new', JSON.stringify([dA.reason, dB.reason]));
      check('plan (b) duplicate-in-run detail 含胜者标题与消息数，duplicateOf 指向胜者', dA.detail.includes('多') && dA.detail.includes('4 条消息') && dA.duplicateOf.index === 1 && dA.duplicateOf.title === '多' && dA.duplicateOf.messageCount === 4, dA.detail);
      check('plan (b) skipped 为 outcome 形状（无 candidate/指纹）', plan.skipped.length === 1 && same(plan.skipped[0], { conversationId: 'chat-dup', title: '少', reason: 'duplicate-in-run', detail: dA.detail }));
      check('plan (b) importable = [胜者候选]', plan.importable.length === 1 && plan.importable[0] === candB && dA.candidate === candA);
      check('plan (b) dedupe 字段对 skip 也给出', same(dA.dedupe, { action: 'skip', reason: 'duplicate-in-run', detail: dA.detail }));

      const planAllow = planDedupe({ candidates: [candA, candB], allowDuplicate: true, ledger: { version: 1, imports: {} }, dshHome: homeP });
      check('plan (c) allowDuplicate 仍执行同批去重', planAllow.importable.length === 1 && planAllow.importable[0] === candB && planAllow.decisions[0].reason === 'duplicate-in-run');

      // 平局：保留靠前者
      const tieA = cand(makeConversation('chat-dup-tie', '先', ['甲']), srco(T(1)));
      const tieB = cand(makeConversation('chat-dup-tie', '后', ['乙']), srco(T(1)));
      const planTie = planDedupe({ candidates: [tieA, tieB], ledger: { version: 1, imports: {} }, dshHome: homeP });
      check('plan (d) 同批平局（同 updatedAt/消息数/来源）靠前者胜', planTie.importable.length === 1 && planTie.importable[0] === tieA && planTie.decisions[1].reason === 'duplicate-in-run' && planTie.decisions[1].detail.includes('先') && planTie.decisions[1].detail.includes('2 条消息'), planTie.decisions[1].detail);
    }

    // (e) identical
    {
      const c = cand(convs.ident, srco(T(9))); // 来源更新但内容相同 → 仍 identical
      const plan = planDedupe({ candidates: [c], ...planOpts });
      const d = plan.decisions[0];
      check('plan (e) 内容相同 → skip already-imported/identical（即使来源更新）', d.action === 'skip' && d.reason === 'already-imported' && d.detail === 'identical' && plan.importable.length === 0, JSON.stringify({ action: d.action, detail: d.detail }));
      check('plan (e) 决策含 existing 信息', d.existingSessionId === 'session-p-ident' && d.existingWorkspacePath === wsP.path && d.existingImportedAt === '2026-01-01T00:00:00.000Z' && d.existingFrom === 'ledger', JSON.stringify(d));
      check('plan (e) skipped 条目含 existingSessionId/existingWorkspacePath', same(plan.skipped[0], { conversationId: 'chat-ident', title: '同内容', reason: 'already-imported', detail: 'identical', existingSessionId: 'session-p-ident', existingWorkspacePath: wsP.path }));
      check('plan (e) dedupe = skip', same(d.dedupe, { action: 'skip', reason: 'already-imported', detail: 'identical' }) && plan.warnings.length === 0);
    }

    // (f) 更新替换
    {
      const c = cand(makeConversation('chat-rep-newer', '替换新', ['新问题']), srco(T(2)));
      const plan = planDedupe({ candidates: [c], ...planOpts });
      const d = plan.decisions[0];
      check('plan (f) 来源更新 → import/replaced', d.action === 'import' && d.reason === 'replaced' && d.detail === 'incoming-newer' && d.replacesTopLevel === true && plan.importable.length === 1 && plan.importable[0] === c && plan.skipped.length === 0, JSON.stringify({ action: d.action, reason: d.reason, detail: d.detail }));
      check('plan (f) dedupe = replaced + previousSessionId', same(d.dedupe, { action: 'replaced', previousSessionId: 'session-p-rep' }) && d.previousSessionId === 'session-p-rep' && d.existingSessionId === 'session-p-rep');
      check('plan (f) 警告说明旧会话保留、不自动删除', plan.warnings.length === 1 && plan.warnings[0].includes('session-p-rep') && /保留/.test(plan.warnings[0]) && /不自动删除/.test(plan.warnings[0]), plan.warnings[0]);
      check('plan (f) 账本/候选均未被修改（只读）', canonicalJson(ledgerP.imports) === seedSnapshot && ledgerP.imports['chat-rep-newer'].sessionId === 'session-p-rep');
    }

    // (g) 更全替换
    {
      const c = cand(makeConversation('chat-rep-more', '更全新', ['旧问题', '追加问题']), srco(T(1)));
      const plan = planDedupe({ candidates: [c], ...planOpts });
      const d = plan.decisions[0];
      check('plan (g) updatedAt 相同、消息更多 → replaced/incoming-more-complete', d.action === 'import' && d.reason === 'replaced' && d.detail === 'incoming-more-complete' && d.dedupe.previousSessionId === 'session-p-more' && plan.warnings.length === 1, JSON.stringify({ reason: d.reason, detail: d.detail }));
    }

    // (h) 旧候选跳过
    {
      const c = cand(makeConversation('chat-older', '旧候选', ['旧候选问题']), srco(T(1)));
      const plan = planDedupe({ candidates: [c], ...planOpts });
      const d = plan.decisions[0];
      check('plan (h) 来源更新但候选更旧 → skip existing-newer', d.action === 'skip' && d.reason === 'already-imported' && d.detail === 'existing-newer' && d.existingSessionId === 'session-p-older' && plan.importable.length === 0 && plan.warnings.length === 0, JSON.stringify({ detail: d.detail }));
      check('plan (h) skipped 条目含 existingSessionId/WorkspacePath', plan.skipped[0].reason === 'already-imported' && plan.skipped[0].detail === 'existing-newer' && plan.skipped[0].existingSessionId === 'session-p-older' && plan.skipped[0].existingWorkspacePath === wsP.path);
    }

    // (i) 已有更多消息
    {
      const c = cand(makeConversation('chat-fewer', '少消息', ['多消息一']), srco(T(1)));
      const plan = planDedupe({ candidates: [c], ...planOpts });
      check('plan (i) updatedAt 相同、消息更少 → skip existing-more-complete', plan.decisions[0].reason === 'already-imported' && plan.decisions[0].detail === 'existing-more-complete' && plan.importable.length === 0, plan.decisions[0].detail);
    }

    // (j)(k) 来源优先级
    {
      const cOld = cand(makeConversation('chat-src-old', '扩展候选', ['来源问题改']), srco(T(1), 'extension-json'));
      const planJ = planDedupe({ candidates: [cOld], ...planOpts });
      check('plan (j) 来源较低（extension vs official）→ skip existing-source-priority', planJ.decisions[0].reason === 'already-imported' && planJ.decisions[0].detail === 'existing-source-priority' && planJ.importable.length === 0, planJ.decisions[0].detail);

      const cNew = cand(makeConversation('chat-src-new', '官方候选', ['来源问题改']), srco(T(1), 'official-zip'));
      const planK = planDedupe({ candidates: [cNew], ...planOpts });
      check('plan (k) 来源更高（official vs extension）→ replaced/incoming-source-priority', planK.decisions[0].action === 'import' && planK.decisions[0].reason === 'replaced' && planK.decisions[0].detail === 'incoming-source-priority' && planK.decisions[0].dedupe.previousSessionId === 'session-p-src-new' && planK.warnings.length === 1, planK.decisions[0].detail);
    }

    // (l) 平局
    {
      const c = cand(makeConversation('chat-tie', '平局候选', ['平局问题改']), srco(T(1), 'raw'));
      const plan = planDedupe({ candidates: [c], ...planOpts });
      check('plan (l) 全部相同 → skip existing-tie', plan.decisions[0].reason === 'already-imported' && plan.decisions[0].detail === 'existing-tie' && plan.importable.length === 0 && plan.warnings.length === 0, plan.decisions[0].detail);
    }

    // (m) allowDuplicate
    {
      const cSame = cand(convs.dupAllowStored, srco(T(1), 'official-zip')); // 与账本内容、来源、时间都相同
      const plan = planDedupe({ candidates: [cSame], allowDuplicate: true, ...planOpts });
      const d = plan.decisions[0];
      check('plan (m) allowDuplicate：即使内容相同也 import/duplicate-allowed', d.action === 'import' && d.reason === 'duplicate-allowed' && same(d.dedupe, { action: 'duplicate-allowed' }) && d.existingSessionId === 'session-p-dupallow' && plan.importable.length === 1 && plan.skipped.length === 0, JSON.stringify({ action: d.action, reason: d.reason }));
      check('plan (m) allowDuplicate 同内容时 replacesTopLevel=false（existing 平局胜）', d.replacesTopLevel === false && d.compare.winner === 'existing' && d.detail === 'existing-tie', JSON.stringify({ replacesTopLevel: d.replacesTopLevel, detail: d.detail }));
      const planAlias = planDedupe({ candidates: [cSame], dedupe: 'all', ...planOpts });
      check('plan (m) dedupe:"all" 与 allowDuplicate:true 等价', planAlias.decisions[0].reason === 'duplicate-allowed' && planAlias.decisions[0].action === 'import' && planAlias.importable.length === 1);

      const cBetter = cand(makeConversation('chat-dupallow-better', '更优副本', ['副本新问题']), srco(T(2), 'official-zip'));
      const planBetter = planDedupe({ candidates: [cBetter], allowDuplicate: true, ...planOpts });
      const dB = planBetter.decisions[0];
      check('plan (m) allowDuplicate 且候选更优 → replacesTopLevel=true（顶层换新）', dB.action === 'import' && dB.reason === 'duplicate-allowed' && dB.replacesTopLevel === true && dB.detail === 'incoming-newer' && planBetter.warnings.length === 0, JSON.stringify({ replacesTopLevel: dB.replacesTopLevel, detail: dB.detail }));
    }

    // (n) 同批胜者再与账本比较
    {
      const candA = cand(makeConversation('chat-dup-run-ledger', '同批短', ['同批问题']), srco(T(1)));
      const candB = cand(makeConversation('chat-dup-run-ledger', '同批长', ['同批问题', '同批第二问']), srco(T(1)));
      const plan = planDedupe({ candidates: [candA, candB], ...planOpts });
      const [dA, dB] = plan.decisions;
      check('plan (n) 同批 loser skip duplicate-in-run；胜者再与账本比 → identical 跳过', dA.reason === 'duplicate-in-run' && dB.reason === 'already-imported' && dB.detail === 'identical' && dB.existingSessionId === 'session-p-dup-run' && plan.importable.length === 0 && plan.skipped.length === 2, JSON.stringify([dA.reason, dB.reason, dB.detail]));
      check('plan (n) skipped 顺序按输入顺序', plan.skipped[0].title === '同批短' && plan.skipped[1].title === '同批长' && plan.skipped[0].reason === 'duplicate-in-run' && plan.skipped[1].reason === 'already-imported');
    }

    // (o) dry-run 只读：不改盘、不改对象、决策一致
    {
      const homeDry = path.join(root, 'home-dry');
      const wsDry = { id: 'ws', path: path.join(root, 'ws-dry') };
      makeSession(homeDry, 'session-dry');
      const convDryOld = makeConversation('chat-dry', '干跑', ['干跑问题']);
      saveLedger({ imports: { 'chat-dry': makeRecord({ conversation: convDryOld, sessionId: 'session-dry', workspace: wsDry, source: srco(T(1)) }) } }, { dshHome: homeDry, now: T(80) });
      const dryFile = ledgerPath({ dshHome: homeDry });
      const beforeText = fs.readFileSync(dryFile, 'utf8');
      const beforeBak = fs.existsSync(`${dryFile}.bak`) ? fs.readFileSync(`${dryFile}.bak`, 'utf8') : null;
      const loadedDry = loadLedger({ dshHome: homeDry });
      const loadedSnapshot = canonicalJson(loadedDry.imports);
      const candSame = cand(convDryOld, srco(T(5))); // identical
      const candNewer = cand(makeConversation('chat-dry', '干跑新', ['干跑新问题']), srco(T(9))); // replaced
      const planDrySame = planDedupe({ candidates: [candSame], dshHome: homeDry, dryRun: true });
      const planDryNewer = planDedupe({ candidates: [candNewer], dshHome: homeDry, dryRun: true });
      const planDryLedger = planDedupe({ candidates: [candNewer], ledger: loadedDry, dshHome: homeDry, dryRun: true });
      check('plan (o) dry-run 决策正常（identical 跳过 / 更新替换）', planDrySame.decisions[0].detail === 'identical' && planDryNewer.decisions[0].action === 'import' && planDryNewer.decisions[0].reason === 'replaced' && planDryNewer.decisions[0].dedupe.previousSessionId === 'session-dry');
      check('plan (o) dry-run 不写盘：账本内容/.bak/文件列表不变', fs.readFileSync(dryFile, 'utf8') === beforeText && (fs.existsSync(`${dryFile}.bak`) ? fs.readFileSync(`${dryFile}.bak`, 'utf8') : null) === beforeBak && same(listDir(path.dirname(dryFile)), ['imports.json']) && same(JSON.parse(beforeText).imports['chat-dry'].sessionId, 'session-dry'));
      check('plan (o) dry-run 不修改传入的 ledger 对象', canonicalJson(loadedDry.imports) === loadedSnapshot && loadedDry.imports['chat-dry'].sessionId === 'session-dry');
      check('plan (o) dry-run 与不带 dryRun 的决策一致', same(planDryNewer.decisions.map((d) => ({ action: d.action, reason: d.reason, dedupe: d.dedupe })), planDryLedger.decisions.map((d) => ({ action: d.action, reason: d.reason, dedupe: d.dedupe }))));
    }

    // (q) 显式 marks 参数（不读盘）
    {
      const mark = { conversationId: 'chat-marks-only', sessionId: 'session-marks-only', title: '显式标记', workspaceId: 'ws', workspacePath: '/x', importedAt: '2026-01-01T00:00:00.000Z', sourceUpdatedAt: T(1), messageCount: 2, contentFingerprint: conversationFingerprint(convs.ident), from: 'ledger', sourceType: 'official-zip' };
      const c = cand({ ...clone(convs.ident), id: 'chat-marks-only' }, srco(T(1)));
      const plan = planDedupe({ candidates: [c], marks: { byConversation: { 'chat-marks-only': mark }, bySession: {}, warnings: ['自定义警告'] }, dshHome: path.join(root, 'does-not-exist') });
      check('plan (q) 显式 marks 生效（不读盘）：identical 跳过 + 透传 marks.warnings', plan.decisions[0].reason === 'already-imported' && plan.decisions[0].detail === 'identical' && plan.decisions[0].existingSessionId === 'session-marks-only' && plan.warnings.includes('自定义警告') && plan.importable.length === 0);
    }

    // (r) 候选形状 / 定义指纹
    {
      const convRaw = makeConversation('chat-shape', '形状', ['形状问题']);
      const planRaw = planDedupe({ candidates: [convRaw], ledger: { version: 1, imports: {} }, dshHome: homeP });
      check('plan (r) 直接传 conversation 对象也可作候选', planRaw.decisions[0].conversationId === 'chat-shape' && planRaw.decisions[0].reason === 'new' && planRaw.importable[0] === convRaw);

      const withMeta = { conversation: convRaw, source: srco(T(1)), messageCount: 6, sourceUpdatedAt: T(7), sourceType: 'official-zip' };
      const planMeta = planDedupe({ candidates: [withMeta], ledger: { version: 1, imports: {} }, dshHome: homeP });
      check('plan (r) 候选显式 messageCount/sourceUpdatedAt/sourceType 生效', planMeta.decisions[0].messageCount === 6 && planMeta.decisions[0].sourceUpdatedAt === T(7) && planMeta.decisions[0].sourceType === 'official-zip');

      const planThink = planDedupe({ candidates: [{ conversation: convRaw, source: srco(T(1)), options: { thinking: true } }], ledger: { version: 1, imports: {} }, dshHome: homeP });
      const planNoThink = planDedupe({ candidates: [{ conversation: convRaw, source: srco(T(1)), options: { thinking: false } }], ledger: { version: 1, imports: {} }, dshHome: homeP });
      check('plan (r) 候选选项影响定义指纹、不影响内容指纹', planThink.decisions[0].fingerprint.content === planNoThink.decisions[0].fingerprint.content && planThink.decisions[0].fingerprint.definition !== planNoThink.decisions[0].fingerprint.definition);

      const convBranch = makeConversation('chat-shape', '形状', ['形状问题']);
      convBranch.branch = { rule: 'latest', leafId: 24, selectedMessages: 2, totalMessages: 4 };
      const planBranch = planDedupe({ candidates: [{ conversation: convBranch, source: srco(T(1)) }], ledger: { version: 1, imports: {} }, dshHome: homeP });
      const expectedDef = definitionFingerprint(convBranch, { branch: 'latest', branchLeafId: 24, contentFingerprint: conversationFingerprint(convBranch) });
      check('plan (r) 候选分支信息进入定义指纹', planBranch.decisions[0].fingerprint.definition === expectedDef, planBranch.decisions[0].fingerprint.definition);
    }

    // (p) manifest 回退参与 dedupe
    {
      const homePM = path.join(root, 'home-plan-manifest');
      const wsPM = path.join(root, 'ws-plan-manifest');
      makeSession(homePM, 'session-pm-1');
      const convPM = makeConversation('chat-m', '清单去重', ['清单问题']);
      const fpPM = conversationFingerprint(convPM);
      const manifestDir = path.join(wsPM, '.dsh-imported', 'session-pm-1');
      fs.mkdirSync(manifestDir, { recursive: true });
      fs.writeFileSync(
        path.join(manifestDir, 'manifest.json'),
        JSON.stringify({
          format: 'dsh-deepseek-import/manifest',
          version: 1,
          conversationId: 'chat-m',
          sessionId: 'session-pm-1',
          title: '清单去重',
          workspace: { id: 'ws', path: wsPM },
          importedAt: '2026-03-01T00:00:00.000Z',
          source: { type: 'extension-json', updatedAt: T(1) },
          branch: { selectedMessages: 2 },
          fingerprint: { content: fpPM, definition: 'sha256:d' },
        }),
        'utf8'
      );
      const planPM = planDedupe({ candidates: [{ conversation: convPM, source: { type: 'extension-json', updatedAt: T(1) } }], dshHome: homePM, workspacePaths: [wsPM] });
      const dPM = planPM.decisions[0];
      check('plan (p) manifest 回退标记参与 dedupe：identical 跳过且 existingFrom=manifest', dPM.action === 'skip' && dPM.detail === 'identical' && dPM.existingSessionId === 'session-pm-1' && dPM.existingWorkspacePath === wsPM && dPM.existingFrom === 'manifest', JSON.stringify(dPM));
      const cNewPM = { conversation: makeConversation('chat-m', '清单去重新', ['清单新问题']), source: { type: 'official-zip', updatedAt: T(2) } };
      const planPM2 = planDedupe({ candidates: [cNewPM], dshHome: homePM, workspacePaths: [wsPM] });
      check('plan (p) manifest 回退 + 更新内容 → replaced', planPM2.decisions[0].action === 'import' && planPM2.decisions[0].reason === 'replaced' && planPM2.decisions[0].dedupe.previousSessionId === 'session-pm-1' && planPM2.warnings.length === 1);
    }

    // 空候选 / 非数组
    {
      const empty = planDedupe({ candidates: [] });
      check('plan 空候选返回空决策', same(empty, { decisions: [], importable: [], skipped: [], warnings: [] }));
      const weird = planDedupe({});
      check('plan 缺 candidates 参数不抛错', weird.decisions.length === 0 && weird.importable.length === 0);
    }
  }

  // ================================================================ 9. recordImports
  {
    const homeR = path.join(root, 'home-record');
    const wsR = { id: 'ws', path: path.join(root, 'ws-record') };
    const sessions = ['session-r1', 'session-r2', 'session-r3', 'session-r4', 'session-r5', 'session-r6', 'session-r7', 'session-r8'];
    for (const sid of sessions) makeSession(homeR, sid);
    const src = (updatedAt, type = 'official-zip') => ({ type, path: 'D:/exports/r.zip', entry: 'chat_sessions/x.json', updatedAt });
    const recFor = (conv, sessionId, updatedAt, type = 'official-zip', importedAt = '2026-01-01T00:00:00.000Z') => makeRecord({ conversation: conv, sessionId, workspace: wsR, source: src(updatedAt, type), importedAt });
    const fileR = ledgerPath({ dshHome: homeR });

    const conv1 = makeConversation('chat-r1', '记录一', ['问题一']);
    const r1 = recFor(conv1, 'session-r1', T(1));
    const res1 = recordImports({ dshHome: homeR, records: [r1], now: T(100) });
    check('recordImports 新增：updated:true、changes 标记 added/appended、无 error', res1.updated === true && res1.path === fileR && !res1.error && res1.changes.length === 1 && res1.changes[0].conversationId === 'chat-r1' && res1.changes[0].sessionId === 'session-r1' && res1.changes[0].topSessionId === 'session-r1' && res1.changes[0].replaced === false && res1.changes[0].appended === true, JSON.stringify(res1));
    check('recordImports 新增：账本落盘（顶层 + history 各 1 条）、无 .bak', (() => {
      const loaded = loadLedger({ dshHome: homeR });
      return loaded.imports['chat-r1']?.sessionId === 'session-r1' && loaded.imports['chat-r1'].history.length === 1 && loaded.imports['chat-r1'].history[0].sessionId === 'session-r1' && !fs.existsSync(`${fileR}.bak`) && loaded.updatedAt === ISO(100);
    })(), listDir(path.dirname(fileR)).join(','));

    // 同内容副本（allow-duplicate 场景）：顶层保持、history 追加、.bak 为上一份
    const r2 = recFor(conv1, 'session-r2', T(1), 'official-zip', '2026-01-02T00:00:00.000Z');
    const res2 = recordImports({ dshHome: homeR, records: [r2], now: T(101) });
    let loadedR = loadLedger({ dshHome: homeR });
    check('recordImports 同内容新会话：顶层保持最优（平局 existing 胜）、history 追加', res2.updated === true && res2.changes[0].replaced === false && res2.changes[0].appended === true && res2.changes[0].topSessionId === 'session-r1' && loadedR.imports['chat-r1'].sessionId === 'session-r1' && same(loadedR.imports['chat-r1'].history.map((h) => h.sessionId), ['session-r1', 'session-r2']), JSON.stringify(res2.changes));
    check('recordImports 第二次写入：.bak = 上一份（只含 r1）', res2.backupPath === `${fileR}.bak` && Object.keys(JSON.parse(fs.readFileSync(`${fileR}.bak`, 'utf8')).imports['chat-r1'].history).length === 1 && fs.readFileSync(`${fileR}.bak`, 'utf8').includes('session-r1') && !fs.readFileSync(`${fileR}.bak`, 'utf8').includes('session-r2'));

    // 替换：新内容 + 更新时间更高 → 顶层换新，旧会话仍在 history，会话目录未被删
    const conv1New = makeConversation('chat-r1', '记录一新', ['问题一', '追加问题']);
    const r3 = recFor(conv1New, 'session-r3', T(2), 'official-zip', '2026-01-03T00:00:00.000Z');
    const res3 = recordImports({ dshHome: homeR, records: [r3], now: T(102) });
    loadedR = loadLedger({ dshHome: homeR });
    check('recordImports 替换：顶层换新、history 保留全部 3 次', res3.changes[0].replaced === true && res3.changes[0].appended === false && res3.changes[0].topSessionId === 'session-r3' && loadedR.imports['chat-r1'].sessionId === 'session-r3' && loadedR.imports['chat-r1'].title === '记录一新' && loadedR.imports['chat-r1'].messageCount === 4 && loadedR.imports['chat-r1'].source.updatedAt === T(2) && same(loadedR.imports['chat-r1'].history.map((h) => h.sessionId), ['session-r1', 'session-r2', 'session-r3']), JSON.stringify(res3.changes));
    check('recordImports 替换：旧会话目录未被删除', ['session-r1', 'session-r2', 'session-r3'].every((sid) => sessionDirExists(homeR, sid)));

    // allow-duplicate 且更优 → 顶层换新
    const conv1Best = makeConversation('chat-r1', '记录一最优', ['问题一', '追加问题', '再追加']);
    const r4 = recFor(conv1Best, 'session-r4', T(3), 'official-zip', '2026-01-04T00:00:00.000Z');
    const res4 = recordImports({ dshHome: homeR, records: [r4], now: T(103) });
    loadedR = loadLedger({ dshHome: homeR });
    check('recordImports allowDuplicate 更优：顶层换新（最优）、history 4 条', res4.changes[0].replaced === true && res4.changes[0].topSessionId === 'session-r4' && loadedR.imports['chat-r1'].sessionId === 'session-r4' && loadedR.imports['chat-r1'].messageCount === 6 && loadedR.imports['chat-r1'].history.length === 4);

    // 较弱重复（更旧）→ 顶层保持、仅追加 history
    const conv1Weak = makeConversation('chat-r1', '记录一弱', ['问题一']);
    const r5 = recFor(conv1Weak, 'session-r5', T(0), 'raw', '2026-01-05T00:00:00.000Z');
    const res5 = recordImports({ dshHome: homeR, records: [r5], now: T(104) });
    loadedR = loadLedger({ dshHome: homeR });
    check('recordImports 较弱副本：顶层保持最优、history 追加 5 条', res5.changes[0].replaced === false && res5.changes[0].appended === true && res5.changes[0].topSessionId === 'session-r4' && loadedR.imports['chat-r1'].sessionId === 'session-r4' && same(loadedR.imports['chat-r1'].history.map((h) => h.sessionId), ['session-r1', 'session-r2', 'session-r3', 'session-r4', 'session-r5']));

    // 同 sessionId 重记：覆盖而不重复
    const res6 = recordImports({ dshHome: homeR, records: [r4], now: T(105) });
    loadedR = loadLedger({ dshHome: homeR });
    check('recordImports 同 sessionId 重记：不重复追加 history', res6.updated === true && res6.changes[0].topSessionId === 'session-r4' && loadedR.imports['chat-r1'].history.length === 5 && loadedR.imports['chat-r1'].history.filter((h) => h.sessionId === 'session-r4').length === 1, JSON.stringify(res6.changes));

    // 单次调用多条记录（同一会话两份）：一次写入、合并后顶层取最优
    const conv2a = makeConversation('chat-r2', '记录二旧', ['二问题']);
    const conv2b = makeConversation('chat-r2', '记录二新', ['二问题', '二追加']);
    const r6a = recFor(conv2a, 'session-r6', T(1), 'extension-json', '2026-01-06T00:00:00.000Z');
    const r6b = recFor(conv2b, 'session-r7', T(2), 'official-zip', '2026-01-06T00:00:00.000Z');
    const bakBefore = fs.readFileSync(`${fileR}.bak`, 'utf8');
    const targetBefore = fs.readFileSync(fileR, 'utf8');
    const res7 = recordImports({ dshHome: homeR, records: [r6a, r6b], now: T(106) });
    loadedR = loadLedger({ dshHome: homeR });
    check('recordImports 单次多记录：合并为一次写入，顶层取最优（r7）', res7.updated === true && res7.changes.length === 2 && res7.changes[0].conversationId === 'chat-r2' && res7.changes[1].topSessionId === 'session-r7' && loadedR.imports['chat-r2'].sessionId === 'session-r7' && loadedR.imports['chat-r2'].title === '记录二新' && same(loadedR.imports['chat-r2'].history.map((h) => h.sessionId), ['session-r6', 'session-r7']), JSON.stringify(res7.changes));
    check('recordImports 单次多记录：只写一次 .bak（= 调用前账本）且无临时残留', fs.readFileSync(`${fileR}.bak`, 'utf8') === targetBefore && targetBefore !== bakBefore && listDir(path.dirname(fileR)).filter((n) => n.includes('.tmp-') || n.endsWith('.lock')).length === 0, listDir(path.dirname(fileR)).join(','));

    // 位置参数形式 recordImports(records, opts)
    const conv3 = makeConversation('chat-r3', '位置参数', ['位置问题']);
    const r8 = recFor(conv3, 'session-r8', T(1));
    const resPos = recordImports([r8], { dshHome: homeR, now: T(107) });
    check('recordImports(records, opts) 位置参数兼容', resPos.updated === true && loadLedger({ dshHome: homeR }).imports['chat-r3'].sessionId === 'session-r8');

    // 不存在的会话目录：不写入该记录，给出警告
    const rGone = makeRecord({ conversation: makeConversation('chat-gone', '无目录', ['消失']), sessionId: 'session-gone', workspace: wsR, source: src(T(1)) });
    const resGone = recordImports({ dshHome: homeR, records: [rGone], now: T(108) });
    check('recordImports 会话目录不存在：跳过该记录并警告（整体仍 updated）', resGone.updated === true && !loadLedger({ dshHome: homeR }).imports['chat-gone'] && resGone.warnings.some((w) => /会话目录不存在/.test(w)), resGone.warnings.join(' | '));
    check('recordImports 会话目录不存在：changes 标记 appended:false/replaced:false', resGone.changes.length === 1 && resGone.changes[0].conversationId === 'chat-gone' && resGone.changes[0].appended === false && resGone.changes[0].replaced === false);

    // 空记录
    const resEmpty = recordImports({ dshHome: homeR, records: [] });
    check('recordImports 空 records：updated:false + error，不写盘', resEmpty.updated === false && /没有要记录的导入/.test(resEmpty.error) && resEmpty.changes.length === 0);

    // 锁占用：返回 updated:false + error（不抛错），账本不变，onWarning 被调用
    const beforeLockText = fs.readFileSync(fileR, 'utf8');
    const lockR = `${fileR}.lock`;
    fs.writeFileSync(lockR, '{"pid":123}', 'utf8');
    const warnCalls = [];
    const convLock = makeConversation('chat-lock', '锁', ['锁问题']);
    const resLock = recordImports({ dshHome: homeR, records: [recFor(convLock, 'session-r1', T(1))], now: T(109), lockRetryMs: 90, lockPollMs: 15, onWarning: (m) => warnCalls.push(m) });
    check('recordImports 锁占用：不抛错，返回 updated:false + error + warning', resLock.updated === false && typeof resLock.error === 'string' && /占用/.test(resLock.error) && resLock.warnings.length >= 1 && warnCalls.length >= 1 && /写入导入记录失败/.test(resLock.warnings[0]), resLock.error);
    check('recordImports 锁占用：账本未变、他人锁未删', fs.readFileSync(fileR, 'utf8') === beforeLockText && fs.existsSync(lockR));
    fs.unlinkSync(lockR);
    check('recordImports 锁释放后恢复正常', recordImports({ dshHome: homeR, records: [recFor(convLock, 'session-r1', T(1))], now: T(110) }).updated === true && loadLedger({ dshHome: homeR }).imports['chat-lock'].sessionId === 'session-r1');

    // 损坏账本 + recordImports：回退 bak/空，保留 corrupt，写新账本
    const homeRC = path.join(root, 'home-record-corrupt');
    const wsRC = { id: 'ws', path: path.join(root, 'ws-record-corrupt') };
    makeSession(homeRC, 'session-rc-live');
    const fileRC = ledgerPath({ dshHome: homeRC });
    fs.mkdirSync(path.dirname(fileRC), { recursive: true });
    fs.writeFileSync(fileRC, '{bad ledger', 'utf8');
    const convRC = makeConversation('chat-rc', '损坏恢复', ['恢复问题']);
    const recRC = makeRecord({ conversation: convRC, sessionId: 'session-rc-live', workspace: wsRC, source: src(T(1)) });
    const resRC = recordImports({ dshHome: homeRC, records: [recRC], now: T(111) });
    const corruptFiles = listDir(path.dirname(fileRC)).filter((n) => n.startsWith('imports.json.corrupt-'));
    const loadedRC = loadLedger({ dshHome: homeRC });
    check('recordImports 损坏账本：回退空账本 + 保留 corrupt + 写入新记录', resRC.updated === true && loadedRC.recoveredFrom === 'file' && loadedRC.imports['chat-rc'].sessionId === 'session-rc-live' && corruptFiles.length === 1 && fs.readFileSync(path.join(path.dirname(fileRC), corruptFiles[0]), 'utf8') === '{bad ledger', listDir(path.dirname(fileRC)).join(','));
    check('recordImports 损坏账本：警告含回退与保留 corrupt', resRC.warnings.some((w) => /不可用/.test(w) || /损坏/.test(w)) && resRC.warnings.some((w) => /保留为/.test(w)), resRC.warnings.join(' | '));

    // DSH_HOME 环境变量缺省
    process.env.DSH_HOME = homeR;
    const convEnv = makeConversation('chat-env', '环境变量', ['环境问题']);
    const resEnv = recordImports({ records: [recFor(convEnv, 'session-r8', T(1))] });
    check('recordImports 缺省 dshHome 走 DSH_HOME 环境变量', resEnv.updated === true && resEnv.path === fileR && loadLedger().imports['chat-env'].sessionId === 'session-r8');
    process.env.DSH_HOME = envHome;

    // 不修改传入的 record 对象
    const immutConv = makeConversation('chat-immut', '不可变', ['不可变问题']);
    const immutRec = recFor(immutConv, 'session-r8', T(1));
    const immutSnapshot = canonicalJson(immutRec);
    recordImports({ dshHome: homeR, records: [immutRec], now: T(112) });
    check('recordImports 不修改传入的 record 对象', canonicalJson(immutRec) === immutSnapshot);
  }

  // ================================================================ 10. forgetSessions
  {
    const homeF = path.join(root, 'home-forget');
    const wsF = { id: 'ws', path: path.join(root, 'ws-forget') };
    for (const sid of ['session-f1', 'session-f2', 'session-f3', 'session-f4', 'session-f5', 'session-f6', 'session-f7']) makeSession(homeF, sid);
    const srcF = (updatedAt, type = 'official-zip') => ({ type, path: 'D:/exports/f.zip', entry: 'chat_sessions/f.json', updatedAt });
    const recF = (conv, sessionId, updatedAt, type = 'official-zip', importedAt = '2026-01-01T00:00:00.000Z') => makeRecord({ conversation: conv, sessionId, workspace: wsF, source: srcF(updatedAt, type), importedAt });
    const fileF = ledgerPath({ dshHome: homeF });

    // convF：f1 首导（updatedAt T(1), 2 条）；f2 同内容副本（allow-duplicate）；f3 替换（更新 T(2), 4 条）
    const convOld = makeConversation('conv-f', '忘记录', ['旧问题']);
    const convNew = makeConversation('conv-f', '忘记录新', ['旧问题', '新问题']);
    recordImports({ dshHome: homeF, records: [recF(convOld, 'session-f1', T(1))], now: T(200) });
    recordImports({ dshHome: homeF, records: [recF(convOld, 'session-f2', T(1), 'official-zip', '2026-01-02T00:00:00.000Z')], now: T(201) });
    recordImports({ dshHome: homeF, records: [recF(convNew, 'session-f3', T(2), 'official-zip', '2026-01-03T00:00:00.000Z')], now: T(202) });
    let state = loadLedger({ dshHome: homeF });
    check('forget 前置：顶层 f3、history [f1, f2, f3]', state.imports['conv-f'].sessionId === 'session-f3' && same(state.imports['conv-f'].history.map((h) => h.sessionId), ['session-f1', 'session-f2', 'session-f3']), JSON.stringify(state.imports['conv-f']?.history?.map((h) => h.sessionId)));

    // 忘掉顶层 f3 → 提升最优历史项：f1 vs f2 平局 → 靠前的 f1
    const f1 = forgetSessions({ dshHome: homeF, sessionIds: ['session-f3'], now: T(203) });
    state = loadLedger({ dshHome: homeF });
    check('forget 删顶层：ok、changed、updated，提升最优历史项', f1.ok === true && f1.changed === true && f1.updated === true && same(f1.promoted, [{ conversationId: 'conv-f', fromSessionId: 'session-f3', toSessionId: 'session-f1' }]) && same(f1.forgotten, ['session-f3']) && f1.removed.length === 0, JSON.stringify({ promoted: f1.promoted, forgotten: f1.forgotten, removed: f1.removed }));
    check('forget 删顶层后：顶层 = f1、history [f1, f2]、内容回到旧指纹', state.imports['conv-f'].sessionId === 'session-f1' && same(state.imports['conv-f'].history.map((h) => h.sessionId), ['session-f1', 'session-f2']) && state.imports['conv-f'].title === '忘记录' && state.imports['conv-f'].messageCount === 2 && state.imports['conv-f'].fingerprint.content === conversationFingerprint(convOld), JSON.stringify({ top: state.imports['conv-f'].sessionId, history: state.imports['conv-f'].history.map((h) => h.sessionId) }));

    // 忘掉历史项 f2 → 顶层仍 f1
    const f2 = forgetSessions({ dshHome: homeF, sessionIds: 'session-f2', now: T(204) });
    state = loadLedger({ dshHome: homeF });
    check('forget 删历史项：顶层不变、history 只剩 f1', f2.ok === true && f2.changed === true && same(f2.forgotten, ['session-f2']) && f2.promoted.length === 0 && state.imports['conv-f'].sessionId === 'session-f1' && same(state.imports['conv-f'].history.map((h) => h.sessionId), ['session-f1']), JSON.stringify({ removed: f2.removed, history: state.imports['conv-f']?.history?.map((h) => h.sessionId) }));

    // 无匹配：不写盘（.bak 不变、无新备份）
    const bakBeforeNoChange = fs.readFileSync(`${fileF}.bak`, 'utf8');
    const fileBeforeNoChange = fs.readFileSync(fileF, 'utf8');
    const fNone = forgetSessions({ dshHome: homeF, sessionIds: ['session-nope'], now: T(205) });
    check('forget 无匹配：changed:false、updated:false、不写盘', fNone.ok === true && fNone.changed === false && fNone.updated === false && fNone.removed.length === 0 && fNone.forgotten.length === 0 && fNone.promoted.length === 0 && fs.readFileSync(fileF, 'utf8') === fileBeforeNoChange && fs.readFileSync(`${fileF}.bak`, 'utf8') === bakBeforeNoChange, JSON.stringify({ changed: fNone.changed, updated: fNone.updated }));

    // 忘掉最后一个会话 → 整条记录删除
    const fLast = forgetSessions({ dshHome: homeF, sessionIds: ['session-f1'], now: T(206) });
    state = loadLedger({ dshHome: homeF });
    check('forget 删最后会话：整条记录移除', fLast.ok === true && fLast.changed === true && same(fLast.removed, ['conv-f']) && state.imports['conv-f'] === undefined && same(state.imports, {}), JSON.stringify({ removed: fLast.removed, imports: Object.keys(state.imports) }));

    // 一次忘掉一个会话的多条导入（history 与顶层全命中）→ 整条删除
    const convMulti = makeConversation('conv-g', '多副本', ['多副本问题']);
    recordImports({ dshHome: homeF, records: [recF(convMulti, 'session-f4', T(1)), recF(convMulti, 'session-f5', T(1), 'official-zip', '2026-01-02T00:00:00.000Z')], now: T(207) });
    state = loadLedger({ dshHome: homeF });
    check('forget 前置：conv-g history 2 条', state.imports['conv-g'] && state.imports['conv-g'].history.length === 2);
    const fBoth = forgetSessions({ dshHome: homeF, sessionIds: ['session-f4', 'session-f5'], now: T(208) });
    state = loadLedger({ dshHome: homeF });
    check('forget 同会话所有导入：整条删除、forgotten 含两个 session', fBoth.ok === true && fBoth.changed === true && same(fBoth.removed, ['conv-g']) && same([...fBoth.forgotten].sort(), ['session-f4', 'session-f5']) && state.imports['conv-g'] === undefined, JSON.stringify({ removed: fBoth.removed, forgotten: fBoth.forgotten }));

    // 位置参数 forgetSessions(sessionIds, opts)
    const convPos = makeConversation('conv-pos', '位置忘', ['位置问题']);
    recordImports({ dshHome: homeF, records: [recF(convPos, 'session-f6', T(1))], now: T(209) });
    const fPos = forgetSessions('session-f6', { dshHome: homeF, now: T(210) });
    check('forgetSessions(sessionIds, opts) 位置参数兼容', fPos.ok === true && same(fPos.removed, ['conv-pos']) && loadLedger({ dshHome: homeF }).imports['conv-pos'] === undefined);

    // 过期记录顺带清理：忘掉一个活会话时，另一个已删会话的记录被 prune
    const homeF2 = path.join(root, 'home-forget-stale');
    for (const sid of ['session-h1', 'session-live-keep']) makeSession(homeF2, sid);
    const wsF2 = { id: 'ws', path: path.join(root, 'ws-forget-stale') };
    const convH = makeConversation('conv-h', '活', ['活']);
    const recH = makeRecord({ conversation: convH, sessionId: 'session-live-keep', workspace: wsF2, source: srcF(T(1)) });
    const recS = makeRecord({ conversation: makeConversation('conv-s', '过期', ['过期']), sessionId: 'session-h1', workspace: wsF2, source: srcF(T(1)) });
    recordImports({ dshHome: homeF2, records: [recH, recS], now: T(211) });
    fs.rmSync(path.join(homeF2, 'sessions', '--test-project--', 'session-h1'), { recursive: true, force: true });
    const fStale = forgetSessions({ dshHome: homeF2, sessionIds: ['session-live-keep'], now: T(212) });
    const stateF2 = loadLedger({ dshHome: homeF2 });
    check('forget 顺带清理过期记录：活会话记录删除 + 过期记录 prune', fStale.ok === true && fStale.changed === true && same(stateF2.imports, {}) && same(fStale.removed.sort(), ['conv-h', 'conv-s']) && fStale.pruned.some((p) => p.conversationId === 'conv-s' && p.dropped === true), JSON.stringify({ removed: fStale.removed, pruned: fStale.pruned }));

    // 无账本：不创建文件
    const homeF3 = path.join(root, 'home-forget-empty');
    const fEmpty = forgetSessions({ dshHome: homeF3, sessionIds: ['session-x'] });
    check('forget 无账本：ok:true、不创建文件', fEmpty.ok === true && fEmpty.updated === false && fEmpty.changed === false && !fs.existsSync(ledgerPath({ dshHome: homeF3 })));

    // 空 sessionIds
    const fNoIds = forgetSessions({ dshHome: homeF, sessionIds: [] });
    check('forget 空 sessionIds：ok:false + error，不写盘', fNoIds.ok === false && /sessionIds/.test(fNoIds.error) && fNoIds.updated === false);

    // 锁占用：不抛错、ok:false、账本不变（先种一条活记录，确保 forget 会触发写入）
    const convLockF = makeConversation('conv-lock-f', '锁忘', ['锁问题']);
    recordImports({ dshHome: homeF, records: [recF(convLockF, 'session-f7', T(1))], now: T(213) });
    const beforeF = fs.readFileSync(fileF, 'utf8');
    const lockF = `${fileF}.lock`;
    fs.writeFileSync(lockF, 'x', 'utf8');
    const fLock = forgetSessions({ dshHome: homeF, sessionIds: ['session-f7'], lockRetryMs: 80, lockPollMs: 15 });
    check('forget 锁占用：ok:false + error、不抛错、账本不变', fLock.ok === false && typeof fLock.error === 'string' && /占用/.test(fLock.error) && fLock.updated === false && fs.readFileSync(fileF, 'utf8') === beforeF && fs.existsSync(lockF), fLock.error);
    fs.unlinkSync(lockF);
  }

  // ================================================================ 11. updateWorkspacePath
  {
    const homeU = path.join(root, 'home-update');
    const wsOld = path.join(root, 'ws-old');
    const wsNew = path.join(root, 'ws-new');
    const wsNew2 = path.join(root, 'ws-new2');
    const wsOther = path.join(root, 'ws-other');
    for (const sid of ['session-u1', 'session-u2', 'session-u3', 'session-u4']) makeSession(homeU, sid);
    const srcU = (updatedAt) => ({ type: 'official-zip', path: 'D:/exports/u.zip', updatedAt });
    const recU = (conv, sessionId, workspace, updatedAt, importedAt = '2026-01-01T00:00:00.000Z') => makeRecord({ conversation: conv, sessionId, workspace, source: srcU(updatedAt), importedAt });
    const fileU = ledgerPath({ dshHome: homeU });

    const convU1Old = makeConversation('conv-u1', '换路径旧', ['旧']);
    const convU1New = makeConversation('conv-u1', '换路径新', ['新', '追加']);
    const convU2 = makeConversation('conv-u2', '不动', ['不动']);
    recordImports({ dshHome: homeU, records: [recU(convU1Old, 'session-u3', { id: 'ws', path: wsOld }, T(1))], now: T(300) });
    recordImports({ dshHome: homeU, records: [recU(convU1New, 'session-u1', { id: 'ws', path: wsOld }, T(2))], now: T(301) });
    recordImports({ dshHome: homeU, records: [recU(convU2, 'session-u2', { id: 'ws2', path: wsOther }, T(1))], now: T(302) });
    let stateU = loadLedger({ dshHome: homeU });
    check('update 前置：conv-u1 顶层 u1、history [u3, u1]，路径 wsOld', stateU.imports['conv-u1'].sessionId === 'session-u1' && same(stateU.imports['conv-u1'].history.map((h) => h.sessionId), ['session-u3', 'session-u1']) && stateU.imports['conv-u1'].workspace.path === wsOld && stateU.imports['conv-u1'].history.every((h) => h.workspace.path === wsOld));

    const u1 = updateWorkspacePath({ dshHome: homeU, oldPath: wsOld, newPath: wsNew, now: T(303) });
    stateU = loadLedger({ dshHome: homeU });
    check('updateWorkspacePath：changes 报告 + updated', u1.ok === true && u1.changed === true && u1.updated === true && same(u1.changedConversations, ['conv-u1']), JSON.stringify({ changed: u1.changedConversations, pruned: u1.pruned }));
    check('updateWorkspacePath：顶层与 history 的 workspace.path 全部更新', stateU.imports['conv-u1'].workspace.path === wsNew && stateU.imports['conv-u1'].history.every((h) => h.workspace.path === wsNew) && stateU.imports['conv-u1'].history.length === 2, JSON.stringify(stateU.imports['conv-u1'].history.map((h) => h.workspace.path)));
    check('updateWorkspacePath：非匹配工作区不动', stateU.imports['conv-u2'].workspace.path === wsOther && stateU.imports['conv-u2'].history[0].workspace.path === wsOther);
    const marksU = readImportedMarks({ dshHome: homeU });
    check('updateWorkspacePath 后 readImportedMarks 返回新路径', marksU.byConversation['conv-u1'].workspacePath === wsNew && marksU.byConversation['conv-u2'].workspacePath === wsOther);

    // 尾斜杠等价匹配
    const u2 = updateWorkspacePath({ dshHome: homeU, oldPath: `${wsNew}${path.sep}`, newPath: wsNew2, now: T(304) });
    stateU = loadLedger({ dshHome: homeU });
    check('updateWorkspacePath：尾斜杠/等价路径匹配', u2.changed === true && same(u2.changedConversations, ['conv-u1']) && stateU.imports['conv-u1'].workspace.path === wsNew2 && stateU.imports['conv-u2'].workspace.path === wsOther);

    // Windows 大小写不敏感匹配
    if (process.platform === 'win32') {
      const wsNew3 = path.join(root, 'ws-new3');
      const uCase = updateWorkspacePath({ dshHome: homeU, oldPath: wsNew2.toUpperCase(), newPath: wsNew3, now: T(305) });
      stateU = loadLedger({ dshHome: homeU });
      check('updateWorkspacePath：Windows 路径大小写不敏感匹配', uCase.changed === true && stateU.imports['conv-u1'].workspace.path === wsNew3, JSON.stringify({ matched: uCase.changed, changed: uCase.changedConversations }));
      // 还原路径供后续断言（后续只用 wsNew3）
    }

    // 同路径 no-op
    const currentPath = process.platform === 'win32' ? path.join(root, 'ws-new3') : wsNew2;
    const bakBeforeNoop = fs.readFileSync(`${fileU}.bak`, 'utf8');
    const textBeforeNoop = fs.readFileSync(fileU, 'utf8');
    const uNoop = updateWorkspacePath({ dshHome: homeU, oldPath: currentPath, newPath: currentPath, now: T(306) });
    check('updateWorkspacePath 同路径：ok:true、changed:false、不写盘', uNoop.ok === true && uNoop.changed === false && uNoop.updated === false && uNoop.changedConversations.length === 0 && fs.readFileSync(fileU, 'utf8') === textBeforeNoop && fs.readFileSync(`${fileU}.bak`, 'utf8') === bakBeforeNoop);

    // 非匹配路径：不写盘
    const uMiss = updateWorkspacePath({ dshHome: homeU, oldPath: path.join(root, 'ws-nothing'), newPath: path.join(root, 'ws-nothing2'), now: T(307) });
    check('updateWorkspacePath 非匹配：changed:false、不写盘', uMiss.ok === true && uMiss.changed === false && uMiss.updated === false && fs.readFileSync(fileU, 'utf8') === textBeforeNoop && fs.readFileSync(`${fileU}.bak`, 'utf8') === bakBeforeNoop);

    // 缺参数
    const uNoArgs = updateWorkspacePath({ dshHome: homeU, oldPath: '', newPath: wsNew });
    check('updateWorkspacePath 空参数：ok:false + error', uNoArgs.ok === false && /oldPath/.test(uNoArgs.error) && uNoArgs.updated === false);

    // 无账本：不创建
    const homeU2 = path.join(root, 'home-update-empty');
    const uEmpty = updateWorkspacePath({ dshHome: homeU2, oldPath: wsOld, newPath: wsNew });
    check('updateWorkspacePath 无账本：ok:true、不创建文件', uEmpty.ok === true && uEmpty.changed === false && uEmpty.updated === false && !fs.existsSync(ledgerPath({ dshHome: homeU2 })));

    // 位置参数 updateWorkspacePath(oldPath, newPath, opts)
    const wsFinal = path.join(root, 'ws-final');
    const uPos = updateWorkspacePath(currentPath, wsFinal, { dshHome: homeU, now: T(308) });
    stateU = loadLedger({ dshHome: homeU });
    check('updateWorkspacePath(oldPath, newPath, opts) 位置参数兼容', uPos.ok === true && uPos.changed === true && stateU.imports['conv-u1'].workspace.path === wsFinal && stateU.imports['conv-u1'].history.every((h) => h.workspace.path === wsFinal));

    // 过期记录顺带清理
    const homeU3 = path.join(root, 'home-update-stale');
    for (const sid of ['session-k1', 'session-k2']) makeSession(homeU3, sid);
    const convK = makeConversation('conv-k', '活', ['活']);
    const recK = makeRecord({ conversation: convK, sessionId: 'session-k1', workspace: { id: 'ws', path: wsOld }, source: srcU(T(1)) });
    const recKDead = makeRecord({ conversation: makeConversation('conv-kdead', '挂', ['挂']), sessionId: 'session-k2', workspace: { id: 'ws', path: wsOld }, source: srcU(T(1)) });
    recordImports({ dshHome: homeU3, records: [recK, recKDead], now: T(309) });
    fs.rmSync(path.join(homeU3, 'sessions', '--test-project--', 'session-k2'), { recursive: true, force: true });
    const uStale = updateWorkspacePath({ dshHome: homeU3, oldPath: wsOld, newPath: wsNew, now: T(310) });
    const stateU3 = loadLedger({ dshHome: homeU3 });
    check('updateWorkspacePath 顺带清理过期记录', uStale.ok === true && uStale.changed === true && stateU3.imports['conv-k'].workspace.path === wsNew && stateU3.imports['conv-kdead'] === undefined && uStale.pruned.some((p) => p.conversationId === 'conv-kdead' && p.dropped === true), JSON.stringify({ pruned: uStale.pruned, changed: uStale.changedConversations }));

    // 锁占用：ok:false、不抛错、账本不变
    const beforeU = fs.readFileSync(fileU, 'utf8');
    const lockU = `${fileU}.lock`;
    fs.writeFileSync(lockU, 'x', 'utf8');
    const uLock = updateWorkspacePath({ dshHome: homeU, oldPath: wsFinal, newPath: path.join(root, 'ws-locked'), lockRetryMs: 80, lockPollMs: 15 });
    check('updateWorkspacePath 锁占用：ok:false + error、不抛错、账本不变', uLock.ok === false && /占用/.test(uLock.error) && uLock.updated === false && fs.readFileSync(fileU, 'utf8') === beforeU && fs.existsSync(lockU), uLock.error);
    fs.unlinkSync(lockU);
  }
} finally {
  if (originalEnvHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalEnvHome;
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows 清理失败不掩盖测试结果 */
  }
}

// ---------------------------------------------------------------- 汇总
for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}
const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
