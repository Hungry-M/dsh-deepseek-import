/**
 * estimate.mjs — 0.6 D+：导入成本估算（启发式、不联网、不阻塞）。
 *
 * 对应 docs/misc/0.6-spec-core.md §3.5。
 * 只是「模型读一遍这段历史大概要多少 token / 多少钱」的估算：
 *   - 导入本身不调用任何模型，实际成本为 0；label 里明确写「估算」「导入不调用模型」；
 *   - 不联网、不做限额/拦截，纯同步计算，可在 TUI / inspect / dry-run / outcome 里随时调用。
 *
 * token 启发式：
 *   CJK 字符（[\u3400-\u9fff\uf900-\ufaff]）× 0.6 + 其它非空白字符 × 0.3，向上取整，
 *   再加 4 tokens/条消息 + 8 tokens/次工具调用。
 *   计入「会话会发给模型的东西」：文本块（含 READ_LINK 文本）、工具结果文本、
 *   --thinking 时的引用思考、附件行；不计入只写旁挂文件的 thinking.md / memory.md。
 *
 * 价格（默认人民币 CNY / 1M tokens，来自社区文档 2026-11-25；价格会变，以配置为准）：
 *   deepseek-flash   { inputMiss: 2,  inputHit: 0.04, output: 8 }
 *   deepseek-v4-pro  { inputMiss: 9,  inputHit: 0.30, output: 27 }
 *   成本 = tokens × inputMiss / 1e6，保留 4 位小数（inputHit/output 目前只随配置保留，
 *   估算按「全部未命中缓存」的输入价计算，偏保守）。
 *   配置覆盖（import.config.json 的 pricing / pricing.models）：
 *     pricing: { currency?: 'CNY', models: { 'deepseek-flash': { inputMiss, inputHit, output } } }
 *   或直接传表 { 'deepseek-flash': {...} }，或单模型覆盖 { inputMiss, inputHit, output }。
 *   未列出的模型沿用默认表；未知模型（opts.model 不在表里）回退 deepseek-flash 并在 note 说明。
 *
 * 导出：DEFAULT_MODEL, DEFAULT_PRICING, resolvePricing, estimateTokens,
 *       estimateConversation, estimateImport, formatEstimate
 */

export const DEFAULT_MODEL = 'deepseek-flash';

/** 默认价格表（CNY / 1M tokens）。 */
export const DEFAULT_PRICING = Object.freeze({
  'deepseek-flash': Object.freeze({ inputMiss: 2, inputHit: 0.04, output: 8 }),
  'deepseek-v4-pro': Object.freeze({ inputMiss: 9, inputHit: 0.3, output: 27 }),
});

const DEFAULT_CURRENCY = 'CNY';
const PRICE_FIELDS = ['inputMiss', 'inputHit', 'output'];
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const MSG_OVERHEAD_TOKENS = 4;
const TOOL_CALL_OVERHEAD_TOKENS = 8;
const CJK_TOKEN_WEIGHT = 0.6;
const OTHER_TOKEN_WEIGHT = 0.3;
const CURRENCY_SYMBOLS = Object.freeze({ CNY: '¥', USD: '$', EUR: '€', JPY: '¥', GBP: '£' });

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formatInt(value) {
  const n = Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function roundCost(cost) {
  return Math.round(cost * 1e4) / 1e4;
}

function formatMoney(cost, currency) {
  const amount = (Number.isFinite(cost) ? cost : 0).toFixed(4);
  const symbol = CURRENCY_SYMBOLS[currency];
  return symbol ? `${symbol}${amount}` : `${amount} ${currency}`;
}

/**
 * 解析价格配置：默认表 + 覆盖（表 / {models} / 单模型三字段），返回 {models, currency}。
 * 无效字段忽略；不会修改 DEFAULT_PRICING。
 *
 * @param {object} [pricing]
 * @returns {{models:Object<string,{inputMiss:number,inputHit:number,output:number}>, currency:string}}
 */
export function resolvePricing(pricing) {
  const models = {};
  for (const [name, entry] of Object.entries(DEFAULT_PRICING)) models[name] = { ...entry };
  let currency = DEFAULT_CURRENCY;
  const source = isPlainObject(pricing) ? pricing : null;
  if (source) {
    if (typeof source.currency === 'string' && source.currency.trim()) currency = source.currency.trim();
    const mergeInto = (name, entry) => {
      if (!isPlainObject(entry)) return;
      const base = models[name] ?? models[DEFAULT_MODEL];
      const next = { ...base };
      for (const field of PRICE_FIELDS) {
        const raw = entry[field];
        if (raw === undefined || raw === null || raw === '') continue;
        const n = Number(raw);
        if (Number.isFinite(n) && n >= 0) next[field] = n;
      }
      models[name] = next;
    };
    if (isPlainObject(source.models)) {
      for (const [name, entry] of Object.entries(source.models)) mergeInto(name, entry);
    } else if (PRICE_FIELDS.some((field) => field in source)) {
      // 单模型价格对象：覆盖默认模型
      mergeInto(DEFAULT_MODEL, source);
    } else {
      for (const [name, entry] of Object.entries(source)) {
        if (name === 'currency' || name === 'models') continue;
        mergeInto(name, entry);
      }
    }
  }
  return { models, currency };
}

function pickModel(model, resolved) {
  const requested = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
  if (resolved.models[requested]) {
    return { model: requested, prices: resolved.models[requested], note: null, requestedModel: requested };
  }
  return {
    model: DEFAULT_MODEL,
    prices: resolved.models[DEFAULT_MODEL],
    note: `未知模型 ${requested}，已按 ${DEFAULT_MODEL} 估算`,
    requestedModel: requested,
  };
}

function buildLabel({ tokens, cost, currency, model, note }) {
  const notePart = note ? `；${note}` : '';
  return `≈ ${formatInt(tokens)} tokens · 约 ${formatMoney(cost, currency)}（按 ${model} 估算${notePart}，导入不调用模型）`;
}

function countChars(text) {
  const s = typeof text === 'string' ? text : text === null || text === undefined ? '' : String(text);
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    if (CJK_RE.test(ch)) cjk += 1;
    else if (!/\s/.test(ch)) other += 1;
  }
  return { cjk, other };
}

/**
 * 估算一段文本的 token 数（CJK×0.6 + 其它非空白×0.3，向上取整）；不含每消息/每工具调用开销。
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  const counts = countChars(text);
  return Math.ceil(counts.cjk * CJK_TOKEN_WEIGHT + counts.other * OTHER_TOKEN_WEIGHT);
}

function humanSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function quotedThinking(thinking) {
  const quoted = String(thinking)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `> 思考过程\n${quoted}\n`;
}

/**
 * 估算一条消息会出现在正文里的附件行（与 dsh-import 的格式一致）。
 * 已保存的附件在估算里只按 `[附件已保存：<name>]` 计（真实绝对路径更长，属保守低估）；
 * 图标过滤规则与导入一致（通用名 + 二进制 MIME + <4KB 跳过）。
 */
function attachmentLine(file) {
  if (!isPlainObject(file)) return '';
  const name =
    typeof file.name === 'string' && file.name
      ? file.name
      : typeof file.file_name === 'string' && file.file_name
        ? file.file_name
        : '附件';
  const rawSize = file.size ?? file.file_size;
  const size = rawSize !== undefined && rawSize !== null && Number.isFinite(Number(rawSize)) ? Number(rawSize) : undefined;
  const mime = typeof file.mime === 'string' ? file.mime : '';
  const genericName = !name || name === 'image' || name === 'icon';
  const binaryMime = !mime || mime === 'binary/octet-stream' || mime === 'application/octet-stream';
  if (genericName && binaryMime && (size ?? 0) < 4096) return '';
  const saved =
    (typeof file.dataUrl === 'string' && file.dataUrl.length > 0) ||
    (typeof file.exportPath === 'string' && file.exportPath.length > 0);
  if (saved) return `[附件已保存：${name}]`;
  const sizeLabel = size !== undefined ? `（${humanSize(size)}）` : '';
  const urlPart = typeof file.url === 'string' && file.url ? ` 原链接：${file.url}` : '';
  return `[附件未下载：${name}${sizeLabel}${urlPart}]`;
}

function collectResultText(result) {
  let blocks = [];
  if (Array.isArray(result)) blocks = result;
  else if (isPlainObject(result) && Array.isArray(result.content)) blocks = result.content;
  else if (typeof result === 'string') return result;
  let text = '';
  for (const block of blocks) {
    let piece = '';
    if (typeof block === 'string') piece = block;
    else if (isPlainObject(block) && typeof block.text === 'string') piece = block.text;
    if (piece) text = text ? `${text}\n${piece}` : piece;
  }
  return text;
}

/** 允许直接传 picker item（{conversation:{...}}）或中间模型 conversation。 */
function unwrapConversation(conversation) {
  if (isPlainObject(conversation) && !Array.isArray(conversation.messages) && isPlainObject(conversation.conversation)) {
    return conversation.conversation;
  }
  return conversation;
}

function countConversationChars(rawConversation, options = {}) {
  const conversation = unwrapConversation(rawConversation);
  const messages = Array.isArray(conversation)
    ? conversation
    : Array.isArray(conversation?.messages)
      ? conversation.messages
      : [];
  const thinking = options.thinking === true;
  const textOnly = options.textOnly === true;
  let cjk = 0;
  let other = 0;
  let messageCount = 0;
  let toolCallCount = 0;
  const addText = (value) => {
    if (typeof value !== 'string' || !value) return;
    const counts = countChars(value);
    cjk += counts.cjk;
    other += counts.other;
  };
  for (const message of messages) {
    if (!isPlainObject(message)) continue;
    let contributed = false;
    const steps = Array.isArray(message.steps) ? message.steps : null;
    if (steps && steps.length > 0) {
      // 官方路径：按步骤（文本块 / READ_LINK 文本 / 工具结果 / --thinking 的 reasoning 块）
      let hasReasoning = false;
      for (const step of steps) {
        const blocks = Array.isArray(step?.content) ? step.content : [];
        for (const block of blocks) {
          if (!isPlainObject(block)) continue;
          if (block.type === 'reasoning') {
            if (typeof block.text === 'string' && block.text) {
              hasReasoning = true;
              if (thinking) {
                addText(block.text);
                contributed = true;
              }
            }
          } else if (typeof block.text === 'string' && block.text) {
            addText(block.text);
            contributed = true;
          }
        }
        const calls = Array.isArray(step?.calls) ? step.calls : [];
        for (const call of calls) {
          toolCallCount += 1;
          const resultText = collectResultText(call?.result ?? call?.resultText ?? '');
          if (resultText) {
            addText(resultText);
            contributed = true;
          }
          if (isPlainObject(call?.block) || typeof call?.name === 'string') contributed = true;
        }
      }
      // 兼容旧行为：steps 里没有 reasoning 块时，--thinking 会把 message.thinking 作为引用块放进首步
      const fallbackThinking = typeof message.thinking === 'string' ? message.thinking.trim() : '';
      if (thinking && !hasReasoning && fallbackThinking) {
        addText(quotedThinking(fallbackThinking));
        contributed = true;
      }
    } else {
      // 扩展 JSON / 旧路径：正文 + 可选引用思考（空白正文与导入一样被跳过）
      const text = typeof message.content === 'string' ? message.content.trim() : '';
      if (text) {
        addText(text);
        contributed = true;
      }
      const thinkingText = typeof message.thinking === 'string' ? message.thinking.trim() : '';
      if (thinking && thinkingText) {
        addText(quotedThinking(thinkingText));
        contributed = true;
      }
    }
    // 附件行（两种路径都追加在正文里；--text-only 不写附件行，只进 memory.md/清单 → 不计）
    if (!textOnly && Array.isArray(message.files)) {
      for (const file of message.files) {
        const line = attachmentLine(file);
        if (line) {
          addText(line);
          contributed = true;
        }
      }
    }
    if (contributed) messageCount += 1;
  }
  return { cjk, other, messageCount, toolCallCount };
}

function tokensFromCounts(counts) {
  const textTokens = Math.ceil(counts.cjk * CJK_TOKEN_WEIGHT + counts.other * OTHER_TOKEN_WEIGHT);
  return textTokens + counts.messageCount * MSG_OVERHEAD_TOKENS + counts.toolCallCount * TOOL_CALL_OVERHEAD_TOKENS;
}

/**
 * 估算单个会话导入后的模型上下文成本（启发式，不联网、不阻塞）。
 *
 * @param {object} conversation 中间模型会话（{id,title,messages}；messages 里可有 steps / files / thinking）
 * @param {object} [options]
 * @param {boolean} [options.thinking=false] 是否 --thinking（引用思考进上下文）
 * @param {boolean} [options.textOnly=false] 是否 --text-only（不写附件，会话里无附件行）
 * @param {string} [options.model='deepseek-flash'] 模型名（未知模型回退 deepseek-flash + note）
 * @param {object} [options.pricing] 价格覆盖（见文件头）
 * @returns {{tokens:number, cost:number, currency:string, model:string, label:string,
 *   messageCount:number, toolCallCount:number, note?:string, requestedModel?:string}}
 *   label 形如 `≈ 1,234 tokens · 约 ¥0.0025（按 deepseek-flash 估算，导入不调用模型）`
 */
export function estimateConversation(conversation, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const resolved = resolvePricing(opts.pricing);
  const picked = pickModel(opts.model, resolved);
  const counts = countConversationChars(conversation, opts);
  const tokens = tokensFromCounts(counts);
  const cost = roundCost((tokens * picked.prices.inputMiss) / 1e6);
  const result = {
    tokens,
    cost,
    currency: resolved.currency,
    model: picked.model,
    label: '',
    messageCount: counts.messageCount,
    toolCallCount: counts.toolCallCount,
  };
  result.label = buildLabel({ ...result, note: picked.note });
  if (picked.note) {
    result.note = picked.note;
    result.requestedModel = picked.requestedModel;
  }
  return result;
}

/**
 * 估算一批会话的总成本：聚合 tokens/成本 + 每个会话的明细。
 * 聚合 tokens 用所有会话合并后的字符数一次性取整（≤ 各会话 tokens 之和，差异只来自取整），
 * 聚合成本按聚合 tokens × inputMiss / 1e6 四舍五入到 4 位小数。
 *
 * @param {Array<object>} conversations
 * @param {object} [options] 同 estimateConversation（thinking/textOnly/model/pricing）
 * @returns {{tokens:number, cost:number, currency:string, model:string, label:string,
 *   conversationCount:number, messageCount:number, toolCallCount:number,
 *   perConversation:Array<{index:number, conversationId:string, title:string, tokens:number,
 *     cost:number, currency:string, model:string, label:string, messageCount:number, toolCallCount:number}>,
 *   note?:string, requestedModel?:string}}
 */
export function estimateImport(conversations, options = {}) {
  const list = Array.isArray(conversations) ? conversations : [];
  const opts = isPlainObject(options) ? options : {};
  const resolved = resolvePricing(opts.pricing);
  const picked = pickModel(opts.model, resolved);
  let totalCjk = 0;
  let totalOther = 0;
  let totalMessages = 0;
  let totalCalls = 0;
  const perConversation = [];
  list.forEach((rawConversation, index) => {
    const conversation = unwrapConversation(rawConversation);
    const counts = countConversationChars(conversation, opts);
    totalCjk += counts.cjk;
    totalOther += counts.other;
    totalMessages += counts.messageCount;
    totalCalls += counts.toolCallCount;
    const tokens = tokensFromCounts(counts);
    const cost = roundCost((tokens * picked.prices.inputMiss) / 1e6);
    const item = {
      index,
      conversationId: String(conversation?.id ?? rawConversation?.id ?? ''),
      title: String(conversation?.title ?? rawConversation?.title ?? ''),
      tokens,
      cost,
      currency: resolved.currency,
      model: picked.model,
      label: '',
      messageCount: counts.messageCount,
      toolCallCount: counts.toolCallCount,
    };
    item.label = buildLabel({ ...item, note: picked.note });
    if (picked.note) {
      item.note = picked.note;
      item.requestedModel = picked.requestedModel;
    }
    perConversation.push(item);
  });
  const tokens = tokensFromCounts({ cjk: totalCjk, other: totalOther, messageCount: totalMessages, toolCallCount: totalCalls });
  const cost = roundCost((tokens * picked.prices.inputMiss) / 1e6);
  const total = {
    tokens,
    cost,
    currency: resolved.currency,
    model: picked.model,
    label: '',
    conversationCount: list.length,
    messageCount: totalMessages,
    toolCallCount: totalCalls,
    perConversation,
  };
  total.label = buildLabel({ ...total, note: picked.note });
  if (picked.note) {
    total.note = picked.note;
    total.requestedModel = picked.requestedModel;
  }
  return total;
}

/**
 * 把估算结果格式化成展示文本（单行 label；detailed 时附带每个会话一行）。
 * 接受 estimateConversation / estimateImport 的结果，或直接字符串；空值返回 ''。
 *
 * @param {object|string|null|undefined} estimate
 * @param {{detailed?:boolean, list?:boolean, indent?:string}} [options]
 *   detailed（或 list）为 true 且 estimate.perConversation 非空时追加 `  N. 标题：label` 行
 * @returns {string}
 */
export function formatEstimate(estimate, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  if (estimate === null || estimate === undefined) return '';
  if (typeof estimate === 'string') return estimate;
  if (!isPlainObject(estimate)) return '';
  let label = typeof estimate.label === 'string' && estimate.label ? estimate.label : '';
  if (!label) {
    const tokens = Number.isFinite(Number(estimate.tokens)) ? Number(estimate.tokens) : 0;
    const cost = Number.isFinite(Number(estimate.cost)) ? Number(estimate.cost) : 0;
    label = buildLabel({
      tokens,
      cost,
      currency: typeof estimate.currency === 'string' && estimate.currency ? estimate.currency : DEFAULT_CURRENCY,
      model: typeof estimate.model === 'string' && estimate.model ? estimate.model : DEFAULT_MODEL,
      note: typeof estimate.note === 'string' ? estimate.note : '',
    });
  }
  const detailed = opts.detailed === true || opts.list === true;
  if (!detailed) return label;
  const items = Array.isArray(estimate.perConversation) ? estimate.perConversation : [];
  if (items.length === 0) return label;
  const indent = typeof opts.indent === 'string' ? opts.indent : '  ';
  const lines = [label];
  items.forEach((item, index) => {
    const name = item.title || item.conversationId || '(无标题)';
    lines.push(`${indent}${index + 1}. ${name}：${formatEstimate(item)}`);
  });
  return lines.join('\n');
}
