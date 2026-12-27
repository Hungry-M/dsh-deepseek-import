#!/usr/bin/env node
/**
 * test-estimate.mjs — 0.6 D+：成本估算（estimate.mjs）单元测试。
 *
 * 校验：
 * - token 启发式：CJK×0.6 + 其它非空白×0.3 向上取整；+4/消息 +8/工具调用；
 * - 计入正文文本、READ_LINK、工具结果文本、--thinking 的引用思考、附件行；
 *   不计入只写旁挂文件的 thinking / memory，不计入工具参数/名字；
 * - 官方 steps 路径：reasoning 只在 thinking 时计；无 reasoning 时用引用思考兜底；
 * - 附件行：已保存/未下载/图标过滤/--text-only；文件名变化影响估算；
 * - 价格：默认表、逐模型/整表/单模型覆盖、currency、四舍五入 4 位、未知模型回退 + note；
 * - estimateImport 聚合 + perConversation；formatEstimate 单行/明细；
 * - label 明确写「估算」与「导入不调用模型」；空/异常输入不抛错。
 */

import {
  DEFAULT_MODEL,
  DEFAULT_PRICING,
  resolvePricing,
  estimateTokens,
  estimateConversation,
  estimateImport,
  formatEstimate,
} from '../estimate.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const msg = (role, content, extra = {}) => ({ role, content, ...extra });
const conv = (messages, extra = {}) => ({ id: 'chat-test', title: '测试会话', messages, ...extra });

// ---------------------------------------------------------------- estimateTokens 启发式
{
  check('estimateTokens：CJK×0.6 向上取整', estimateTokens('你好') === 2 && estimateTokens('你好') === Math.ceil(2 * 0.6), String(estimateTokens('你好')));
  check('estimateTokens：CJK + 其它非空白混合', estimateTokens('汉字abc') === 3, String(estimateTokens('汉字abc')));
  check('estimateTokens：空白不计', estimateTokens('a b\n') === 1 && estimateTokens('   \n\t  ') === 0 && estimateTokens('') === 0);
  check('estimateTokens：纯英文×0.3 向上取整', estimateTokens('DeepSeek') === 3, String(estimateTokens('DeepSeek')));
  check('estimateTokens：混合串', estimateTokens('中文English 123') === 5, String(estimateTokens('中文English 123')));
  check('estimateTokens：扩展 A / 兼容区 CJK 也按 CJK 计', estimateTokens('\u3400\uf900') === 2 && estimateTokens('\u3400\uf900') === Math.ceil(2 * 0.6));
  check('estimateTokens：null/undefined 当空串', estimateTokens(null) === 0 && estimateTokens(undefined) === 0);
  check('estimateTokens：长文本按同一公式', estimateTokens('a'.repeat(4100)) === 1230, String(estimateTokens('a'.repeat(4100))));
}

// ---------------------------------------------------------------- 基础会话估算
{
  const simple = conv([msg('user', '你好世界'), msg('assistant', 'abcd')]);
  // 4 CJK×0.6=2.4 + 4 ASCII×0.3=1.2 = 3.6 → 4；+4×2 消息 = 12
  const est = estimateConversation(simple);
  check('简单会话 tokens = ceil(文本) + 4/消息', est.tokens === 12, JSON.stringify(est));
  check('简单会话 messageCount/toolCallCount', est.messageCount === 2 && est.toolCallCount === 0);
  check('简单会话 cost 四舍五入 4 位（12×2/1e6≈0）', est.cost === 0 && est.currency === 'CNY' && est.model === 'deepseek-flash');
  check('简单会话字段齐全', ['tokens', 'cost', 'currency', 'model', 'label'].every((key) => key in est) && est.label === '≈ 12 tokens · 约 ¥0.0000（按 deepseek-flash 估算，导入不调用模型）', est.label);

  // 规格示例：4100 个 ASCII 字符 + 1 条消息 = 1230 + 4 = 1234 tokens；1234×2/1e6=0.002468 → 0.0025
  const specConv = conv([msg('user', 'a'.repeat(4100))]);
  const specEst = estimateConversation(specConv);
  check('规格示例 tokens=1234', specEst.tokens === 1234, String(specEst.tokens));
  check('规格示例 cost=0.0025', specEst.cost === 0.0025, String(specEst.cost));
  check('规格示例 label 精确匹配', specEst.label === '≈ 1,234 tokens · 约 ¥0.0025（按 deepseek-flash 估算，导入不调用模型）', specEst.label);
  check('label 明确写「估算」与「导入不调用模型」', /估算/.test(specEst.label) && /导入不调用模型/.test(specEst.label));

  const emptyConv = estimateConversation({});
  check('空会话：0 tokens / 0 cost，不抛错', emptyConv.tokens === 0 && emptyConv.cost === 0 && emptyConv.messageCount === 0 && /0 tokens/.test(emptyConv.label), emptyConv.label);
  const weird = estimateConversation(null, null);
  check('null 会话：不抛错', weird.tokens === 0 && weird.cost === 0);
  const emptyMsg = estimateConversation(conv([msg('assistant', ''), msg('assistant', '   ')]));
  check('没有可发送内容的消息不计数', emptyMsg.tokens === 0 && emptyMsg.messageCount === 0, JSON.stringify({ tokens: emptyMsg.tokens, messageCount: emptyMsg.messageCount }));
  const onlyThinking = estimateConversation(conv([msg('assistant', '正文', { thinking: '把思考写进侧文件' })]));
  const plain = estimateConversation(conv([msg('assistant', '正文')]));
  check('thinking:false 时 message.thinking 不计（只进 thinking.md）', onlyThinking.tokens === plain.tokens && onlyThinking.tokens === Math.ceil(2 * 0.6) + 4, JSON.stringify({ onlyThinking: onlyThinking.tokens, plain: plain.tokens }));
  const withThinking = estimateConversation(conv([msg('assistant', '正文', { thinking: '把思考写进侧文件' })]), { thinking: true });
  // 正文 2 CJK=1.2；引用块 `> 思考过程\n> 把思考写进侧文件\n`：CJK 4+8=12 → 7.2，其它 '>'×2=0.6 → 7.8；合计 9.0 → ceil 9；+4 = 13
  check('thinking:true 时引用思考计入', withThinking.tokens === 13, String(withThinking.tokens));
}

// ---------------------------------------------------------------- 官方 steps 路径
{
  const official = conv([
    msg('user', '查一下'),
    msg('assistant', '', {
      thinking: '思考内容',
      steps: [
        {
          content: [
            { type: 'reasoning', text: 'Reasoning 1' },
            { type: 'text', text: '回答' },
          ],
          calls: [
            {
              block: { type: 'tool-call', id: 'call-1', name: 'web_search', arguments: '{"queries":["hello world"]}' },
              result: { content: [{ type: 'text', text: '搜索结果文本' }], isError: false },
              meta: { sources: [{ url: 'https://x.test' }], truncated: false },
            },
            {
              block: { type: 'tool-call', id: 'call-2', name: 'web_fetch', arguments: '{"url":"https://x.test"}' },
              result: { content: [{ type: 'text', text: 'Fetched page' }], isError: false },
              meta: { url: 'https://x.test', statusCode: 200, truncated: false },
            },
          ],
          elapsedMs: 0,
        },
      ],
    }),
  ]);
  // thinking:false：'查一下'1.8 + '回答'1.2 + '搜索结果文本'3.6 + 'Fetched page'3.3 = 9.9 → 10；+4×2 +8×2 = 34
  const estNoThink = estimateConversation(official);
  check('官方 steps（thinking:false）：文本+工具结果 计入，reasoning 不计', estNoThink.tokens === 34, JSON.stringify(estNoThink));
  check('官方 steps：2 条消息 + 2 次工具调用', estNoThink.messageCount === 2 && estNoThink.toolCallCount === 2);
  check('官方 steps cost = 34×2/1e6 → 0.0001', estNoThink.cost === 0.0001, String(estNoThink.cost));
  // thinking:true：+ 'Reasoning 1' (10×0.3=3.0) → 12.9 → 13；+8+16 = 37
  const estThink = estimateConversation(official, { thinking: true });
  check('官方 steps（thinking:true）：reasoning 块计入', estThink.tokens === 37, String(estThink.tokens));

  // 工具调用参数/名称不计入 token（只按 +8/次）；改参数不影响 tokens
  const longArgs = conv([
    msg('user', '查一下'),
    msg('assistant', '', {
      steps: [
        {
          content: [{ type: 'text', text: '回答' }],
          calls: [
            {
              block: { type: 'tool-call', id: 'call-x', name: 'web_search', arguments: JSON.stringify({ queries: ['x'.repeat(5000)] }) },
              result: { content: [{ type: 'text', text: '结果' }], isError: false },
            },
          ],
        },
      ],
    }),
  ]);
  const shortArgs = conv([
    msg('user', '查一下'),
    msg('assistant', '', {
      steps: [
        {
          content: [{ type: 'text', text: '回答' }],
          calls: [
            {
              block: { type: 'tool-call', id: 'call-y', name: 'web_search', arguments: '{"queries":["x"]}' },
              result: { content: [{ type: 'text', text: '结果' }], isError: false },
            },
          ],
        },
      ],
    }),
  ]);
  check('工具参数/名字文本不计入（+8/次 固定开销）', estimateConversation(longArgs).tokens === estimateConversation(shortArgs).tokens, `${estimateConversation(longArgs).tokens} vs ${estimateConversation(shortArgs).tokens}`);

  // 失败的工具结果也计入（isError 结果同样发送）
  const errorResult = conv([
    msg('user', '查一下'),
    msg('assistant', '', {
      steps: [
        {
          content: [{ type: 'text', text: '回答' }],
          calls: [
            {
              block: { type: 'tool-call', id: 'call-e', name: 'web_search', arguments: '{"queries":["x"]}' },
              result: { content: [{ type: 'text', text: 'Error: the export records this search as failed.' }], isError: true },
            },
          ],
        },
      ],
    }),
  ]);
  check('工具失败结果文本同样计入', estimateConversation(errorResult).tokens > estimateConversation(shortArgs).tokens && estimateConversation(errorResult).toolCallCount === 1);

  // 无 reasoning 块但带 message.thinking：--thinking 走引用块兜底
  const fallback = conv([
    msg('assistant', '回答', {
      thinking: '想一想',
      steps: [{ content: [{ type: 'text', text: '回答' }], calls: [] }],
    }),
  ]);
  const fallbackNoThink = estimateConversation(fallback);
  // '回答' 2 CJK → 1.2 → ceil 2；+4 = 6
  check('steps 无 reasoning、thinking:false 时不计 thinking', fallbackNoThink.tokens === 6, String(fallbackNoThink.tokens));
  // thinking:true：'回答'1.2 + `> 思考过程\n> 想一想\n` (CJK 7=4.2 + '>'×2=0.6 = 4.8) = 6.0 → ceil 6；+4 = 10
  check('steps 无 reasoning 时 --thinking 用引用块兜底', estimateConversation(fallback, { thinking: true }).tokens === 10, String(estimateConversation(fallback, { thinking: true }).tokens));

  // READ_LINK 在官方路径里是 text 块 → 计入
  // '回答' 2 CJK → 1.2；'[链接 X](https://example.com/x)'：CJK 2 → 1.2，其它非空白 26 → 7.8；
  // 合计 10.2 → ceil 11；+4 = 15
  const withLink = conv([
    msg('assistant', '', {
      steps: [{ content: [{ type: 'text', text: '回答' }, { type: 'text', text: '[链接 X](https://example.com/x)' }], calls: [] }],
    }),
  ]);
  check('READ_LINK 文本块计入', estimateConversation(withLink).tokens === 15, String(estimateConversation(withLink).tokens));
}

// ---------------------------------------------------------------- 附件行
{
  const saved = { name: 'a.png', size: 2048, mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA' };
  const placeholder = { name: 'b.txt', size: 100, mime: 'text/plain', url: 'https://file.test/b.txt' };
  const icon = { name: 'image', size: 100, mime: 'binary/octet-stream' };

  const savedOnly = estimateConversation(conv([msg('user', '', { files: [saved] })]));
  const savedLine = `[附件已保存：${saved.name}]`;
  check('已保存附件行计入（按 [附件已保存：name] 估算）', savedOnly.tokens === estimateTokens(savedLine) + 4, `${savedOnly.tokens} vs ${estimateTokens(savedLine) + 4}`);

  const placeholderLine = `[附件未下载：${placeholder.name}（100 B） 原链接：${placeholder.url}]`;
  const placeholderOnly = estimateConversation(conv([msg('user', '', { files: [placeholder] })]));
  check('未下载附件行计入（含大小/原链接，与导入格式一致）', placeholderOnly.tokens === estimateTokens(placeholderLine) + 4, `${placeholderOnly.tokens} vs ${estimateTokens(placeholderLine) + 4}`);

  check('未下载行比已保存行估算更高', placeholderOnly.tokens > savedOnly.tokens);
  const iconOnly = estimateConversation(conv([msg('user', '', { files: [icon] })]));
  check('图标过滤（通用名+二进制 MIME+<4KB）不计入', iconOnly.tokens === 0 && iconOnly.messageCount === 0, JSON.stringify(iconOnly));

  const withText = conv([msg('user', '看附件', { files: [saved, placeholder, icon] })]);
  const textOnly = estimateConversation(withText, { textOnly: true });
  const noFiles = estimateConversation(conv([msg('user', '看附件')]), { textOnly: true });
  check('--text-only：附件行不计（附件名只进 memory.md/清单）', textOnly.tokens === noFiles.tokens && textOnly.tokens === Math.ceil(3 * 0.6) + 4, JSON.stringify({ textOnly: textOnly.tokens, noFiles: noFiles.tokens }));
  const withFiles = estimateConversation(withText);
  check('默认模式附件行计入正文', withFiles.tokens > textOnly.tokens && withFiles.messageCount === 1, `${withFiles.tokens} vs ${textOnly.tokens}`);

  const renamed = estimateConversation(conv([msg('user', '', { files: [{ ...saved, name: 'longer-attachment-name.png' }] })]));
  check('附件名长度变化会改变估算', renamed.tokens > savedOnly.tokens, `${renamed.tokens} vs ${savedOnly.tokens}`);
}

// ---------------------------------------------------------------- 价格与配置
{
  const first = () => conv([msg('user', 'a'.repeat(4100))]); // 1234 tokens

  const p = resolvePricing();
  check('默认价格表：deepseek-flash {2, 0.04, 8}', p.models['deepseek-flash'].inputMiss === 2 && p.models['deepseek-flash'].inputHit === 0.04 && p.models['deepseek-flash'].output === 8);
  check('默认价格表：deepseek-v4-pro {9, 0.30, 27}', p.models['deepseek-v4-pro'].inputMiss === 9 && p.models['deepseek-v4-pro'].inputHit === 0.3 && p.models['deepseek-v4-pro'].output === 27);
  check('默认币种 CNY、默认模型名', p.currency === 'CNY' && DEFAULT_MODEL === 'deepseek-flash');
  check('DEFAULT_PRICING 为冻结常量', Object.isFrozen(DEFAULT_PRICING) && Object.isFrozen(DEFAULT_PRICING['deepseek-flash']));

  const v4 = estimateConversation(first(), { model: 'deepseek-v4-pro' });
  check('deepseek-v4-pro：tokens 1234，cost 1234×9/1e6=0.011106→0.0111', v4.tokens === 1234 && v4.cost === 0.0111 && v4.model === 'deepseek-v4-pro', JSON.stringify({ cost: v4.cost, model: v4.model }));
  check('v4-pro label 含模型名与金额', v4.label === '≈ 1,234 tokens · 约 ¥0.0111（按 deepseek-v4-pro 估算，导入不调用模型）', v4.label);

  // 逐模型覆盖
  const overrideOne = estimateConversation(first(), { pricing: { 'deepseek-flash': { inputMiss: 10 } } });
  check('pricing 逐模型覆盖 inputMiss（其它字段沿用默认）', overrideOne.cost === 0.0123 && overrideOne.model === 'deepseek-flash', JSON.stringify({ cost: overrideOne.cost }));
  const overrideOne2 = resolvePricing({ 'deepseek-flash': { inputMiss: 10 } });
  check('逐模型覆盖不影响其它模型', overrideOne2.models['deepseek-v4-pro'].inputMiss === 9 && overrideOne2.models['deepseek-flash'].inputHit === 0.04 && overrideOne2.models['deepseek-flash'].output === 8);

  // 配置格式 {models, currency}
  const configured = estimateConversation(first(), {
    model: 'my-model',
    pricing: { currency: 'USD', models: { 'my-model': { inputMiss: 100, inputHit: 1, output: 200 } } },
  });
  check('pricing.models + currency：自定义模型按配置计价（USD）', configured.model === 'my-model' && configured.currency === 'USD' && configured.cost === 0.1234 && configured.label.includes('$0.1234'), JSON.stringify({ cost: configured.cost, currency: configured.currency, label: configured.label }));
  const configuredDefault = estimateConversation(first(), { pricing: { models: { 'deepseek-flash': { inputMiss: 20, inputHit: 0.1, output: 8 } } } });
  check('pricing.models 覆盖默认模型', configuredDefault.cost === 0.0247, String(configuredDefault.cost)); // 1234×20/1e6=0.02468→0.0247

  // 单模型价格对象直接覆盖默认模型
  const singlePrice = estimateConversation(first(), { pricing: { inputMiss: 20, inputHit: 0.1, output: 8 } });
  check('pricing 单模型对象覆盖 deepseek-flash', singlePrice.cost === 0.0247 && singlePrice.model === 'deepseek-flash', String(singlePrice.cost));

  // 无效字段忽略
  const invalid = estimateConversation(first(), { pricing: { 'deepseek-flash': { inputMiss: 'bad', inputHit: -1, output: null } } });
  check('无效价格字段忽略、保留默认', invalid.cost === 0.0025, String(invalid.cost));
  check('覆盖不污染默认价格表', DEFAULT_PRICING['deepseek-flash'].inputMiss === 2 && resolvePricing({ 'deepseek-flash': { inputMiss: 99 } }).models['deepseek-flash'].inputMiss === 99 && DEFAULT_PRICING['deepseek-flash'].inputMiss === 2);

  // 未知模型回退
  const unknown = estimateConversation(first(), { model: 'gpt-unknown' });
  check('未知模型回退 deepseek-flash + note', unknown.model === 'deepseek-flash' && unknown.requestedModel === 'gpt-unknown' && typeof unknown.note === 'string' && unknown.note.includes('gpt-unknown') && unknown.tokens === 1234 && unknown.cost === 0.0025, JSON.stringify({ note: unknown.note, model: unknown.model }));
  check('未知模型 label 写按 deepseek-flash 估算并带 note', /按 deepseek-flash 估算/.test(unknown.label) && unknown.label.includes('gpt-unknown') && /导入不调用模型/.test(unknown.label), unknown.label);
}

// ---------------------------------------------------------------- estimateImport 聚合
{
  const c1 = { id: 'chat-1', title: '第一篇', messages: [msg('user', 'a')] }; // ceil(0.3)=1 + 4 = 5
  const c2 = { id: 'chat-2', title: '第二篇', messages: [msg('user', 'b')] }; // 5
  const agg = estimateImport([c1, c2]);
  check('estimateImport：perConversation 数量与字段', agg.perConversation.length === 2 && agg.conversationCount === 2 && agg.perConversation[0].conversationId === 'chat-1' && agg.perConversation[0].title === '第一篇' && agg.perConversation[1].index === 1);
  check('estimateImport：单项 tokens = 1+4 = 5', agg.perConversation[0].tokens === 5 && agg.perConversation[1].tokens === 5, JSON.stringify(agg.perConversation.map((i) => i.tokens)));
  // 聚合：raw 0.3+0.3=0.6 → ceil 1；+4×2 = 9（≤ 各单项之和 10，差异只来自取整）
  check('estimateImport：聚合 tokens ≤ 单项之和（合并取整）', agg.tokens === 9 && agg.tokens <= agg.perConversation.reduce((n, item) => n + item.tokens, 0), `${agg.tokens} vs ${agg.perConversation.reduce((n, i) => n + i.tokens, 0)}`);
  check('estimateImport：聚合 messageCount/cost/label', agg.messageCount === 2 && agg.cost === 0 && agg.label === '≈ 9 tokens · 约 ¥0.0000（按 deepseek-flash 估算，导入不调用模型）', agg.label);
  check('estimateImport：perConversation 每项带 label', agg.perConversation.every((item) => /估算/.test(item.label) && /导入不调用模型/.test(item.label)));

  // 大对话聚合成本
  const big1 = { id: 'b1', title: '大', messages: [msg('user', 'a'.repeat(4100))] }; // 1234
  const big2 = { id: 'b2', title: '小', messages: [msg('user', '好')] }; // ceil(1.2)=2 + 4 = 6
  const agg2 = estimateImport([big1, big2]);
  // 聚合 raw: other 4100→1230, cjk 1→0.6 = 1230.6 → ceil 1231; +4×2 = 1239
  check('estimateImport：大对话聚合 tokens', agg2.tokens === 1239, String(agg2.tokens));
  check('estimateImport：聚合 cost = 1239×2/1e6=0.002478→0.0025', agg2.cost === 0.0025, String(agg2.cost));
  check('estimateImport：perConversation[].cost', agg2.perConversation[0].cost === 0.0025 && agg2.perConversation[1].cost === 0, JSON.stringify(agg2.perConversation.map((i) => i.cost)));

  // 选项透传
  const thinkConv = { id: 't', title: '思考', messages: [msg('assistant', '正文', { thinking: '想一下' })] };
  const aggThink = estimateImport([thinkConv], { thinking: true });
  check('estimateImport：thinking 选项透传', aggThink.tokens === estimateConversation(thinkConv, { thinking: true }).tokens && aggThink.tokens === 10, `${aggThink.tokens}`);
  const aggModel = estimateImport([big1], { model: 'deepseek-v4-pro', pricing: { 'deepseek-v4-pro': { inputMiss: 9 } } });
  check('estimateImport：model/pricing 透传', aggModel.model === 'deepseek-v4-pro' && aggModel.cost === 0.0111);
  const aggTextOnly = estimateImport([{ id: 'f', title: '附件', messages: [msg('user', '看', { files: [{ name: 'a.png', size: 100, mime: 'image/png', dataUrl: 'data:image/png;base64,AA' }] })] }], { textOnly: true });
  const aggFiles = estimateImport([{ id: 'f', title: '附件', messages: [msg('user', '看', { files: [{ name: 'a.png', size: 100, mime: 'image/png', dataUrl: 'data:image/png;base64,AA' }] })] }]);
  check('estimateImport：textOnly 透传（附件行不计）', aggTextOnly.tokens < aggFiles.tokens);

  // picker item 兼容（{conversation}）与空数组
  const aggWrapped = estimateImport([{ conversation: c1, id: 'chat-1', title: '第一篇' }]);
  check('estimateImport：接受 picker item（{conversation}）', aggWrapped.tokens === 5 && aggWrapped.perConversation[0].conversationId === 'chat-1' && aggWrapped.perConversation[0].title === '第一篇');
  const aggEmpty = estimateImport([]);
  check('estimateImport：空数组', aggEmpty.tokens === 0 && aggEmpty.cost === 0 && aggEmpty.conversationCount === 0 && aggEmpty.perConversation.length === 0 && /0 tokens/.test(aggEmpty.label));
  const aggNull = estimateImport(null);
  check('estimateImport：null 不抛错', aggNull.tokens === 0 && aggNull.conversationCount === 0);
  check('estimateConversation 也接受 {conversation} 包装', estimateConversation({ conversation: c1 }).tokens === 5);
}

// ---------------------------------------------------------------- formatEstimate
{
  const c1 = { id: 'chat-1', title: '第一篇', messages: [msg('user', 'a'.repeat(4100))] };
  const c2 = { id: 'chat-2', title: '第二篇', messages: [msg('user', '你好')] };
  const agg = estimateImport([c1, c2]);
  check('formatEstimate(agg) 默认返回 label', formatEstimate(agg) === agg.label);
  const detailed = formatEstimate(agg, { detailed: true });
  check(
    'formatEstimate detailed 追加每个会话一行',
    detailed.startsWith(agg.label) &&
      detailed.includes('\n  1. 第一篇：') &&
      detailed.includes('\n  2. 第二篇：') &&
      detailed.includes(agg.perConversation[0].label) &&
      detailed.includes(agg.perConversation[1].label) &&
      detailed.split('\n').length === 3,
    detailed
  );
  check('formatEstimate list:true 等同 detailed', formatEstimate(agg, { list: true }) === detailed);
  check('formatEstimate 自定义 indent', formatEstimate(agg, { detailed: true, indent: '\t' }).includes('\n\t1. 第一篇：'));
  const single = estimateConversation(c1);
  check('formatEstimate(单会话结果) = label', formatEstimate(single) === single.label);
  check('formatEstimate 字符串/空值', formatEstimate(null) === '' && formatEstimate(undefined) === '' && formatEstimate('自定义') === '自定义');
  const built = formatEstimate({ tokens: 1234, cost: 0.0025, currency: 'CNY', model: 'deepseek-flash' });
  check('formatEstimate 缺 label 时现场构造', built === '≈ 1,234 tokens · 约 ¥0.0025（按 deepseek-flash 估算，导入不调用模型）', built);
  const singleDetailed = formatEstimate(single, { detailed: true });
  check('formatEstimate 单会话结果（无 perConversation）detailed 仍只返回 label', singleDetailed === single.label, singleDetailed);
  check('formatEstimate 不修改入参', same(agg.perConversation.map((i) => i.title), ['第一篇', '第二篇']) && agg.label === formatEstimate(agg));
}

// ---------------------------------------------------------------- 确定性 / 不联网
{
  const c = conv([msg('user', '重复计算'), msg('assistant', '结果一致', { files: [{ name: 'a.txt', size: 10, mime: 'text/plain' }] })]);
  const a = estimateConversation(c, { thinking: false, textOnly: false });
  const b = estimateConversation(c, { thinking: false, textOnly: false });
  check('同输入重复调用结果一致（无随机/无网络）', same(a, b));
  const value = estimateConversation(c);
  check('返回值全部为普通可 JSON 序列化值（可进 outcome/manifest）', same(JSON.parse(JSON.stringify(value)), value));
  check('估算不修改会话对象', same(c.messages[0], { role: 'user', content: '重复计算' }) && c.messages[1].files.length === 1);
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
