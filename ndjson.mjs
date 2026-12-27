/**
 * ndjson.mjs — 0.6 E：`--json` 的 NDJSON 行构造/写入/解析。
 *
 * 对应 docs/misc/0.6-spec-core.md §3.7：
 *   stdout = 每行一个 JSON（UTF-8 + `\n`），没有人类日志、没有 pretty print；
 *   进度行 `{type:'progress', phase:'scan'|'attachments'|'write', done, total, ...}`（单调递增）；
 *   最后恰好一行 `{type:'outcome', outcome:{ok:true, value:{...}}}` 或
 *   `{type:'outcome', outcome:{ok:false, error:{reason, code, message, ...}}}`（reason === code，兼容 0.5）。
 *
 * 本模块只造行、写行、解析行，不写 stdout：core 通过注入的 stream（如 process.stdout）输出，
 * 测试用内存流即可。不抛业务错误。
 *
 * 导出：progressLine, outcomeSuccess, outcomeFailure, writeLine, parseLines,
 *       PROGRESS_PHASES, OUTCOME_TYPE
 */

/** 核心导入的三个阶段（顺序即进度顺序；非核心调用方可传其它 phase，原样保留）。 */
export const PROGRESS_PHASES = Object.freeze(['scan', 'attachments', 'write']);

export const OUTCOME_TYPE = 'outcome';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function count(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.trunc(n));
}

/**
 * 构造进度行（返回对象，不写流）。
 * 形如 `{type:'progress', phase:'scan', done:1, total:3, imported?, current?, conversationId?, title?, ...}`。
 * `done` / `total` 始终是数字（非法值归 0）；`imported` 若给出也归一为数字；
 * 其余额外字段（如 `current`、`conversationId`、`title`）原样保留（undefined 丢弃）。
 *
 * @param {{phase:string, done:number, total:number, imported?:number, current?:*, conversationId?:string, title?:string, [key:string]:*}} input
 * @returns {{type:'progress', phase:string, done:number, total:number, [key:string]:*}}
 */
export function progressLine(input = {}) {
  const data = isPlainObject(input) ? input : {};
  const phase = typeof data.phase === 'string' && data.phase.trim() ? data.phase.trim() : PROGRESS_PHASES[0];
  const line = { type: 'progress', phase, done: count(data.done), total: count(data.total) };
  if (data.imported !== undefined && data.imported !== null) line.imported = count(data.imported);
  if (data.current !== undefined && data.current !== null) line.current = data.current;
  for (const [key, value] of Object.entries(data)) {
    if (['phase', 'done', 'total', 'imported', 'current'].includes(key)) continue;
    if (value === undefined) continue;
    line[key] = value;
  }
  return line;
}

/**
 * 构造成功 outcome 行：`{type:'outcome', outcome:{ok:true, value, ...extra}}`。
 * extra 合并进 outcome（不能覆盖 ok / value；保留 value 原值，缺省 null）。
 *
 * @param {*} value 结果体（如 runImport 的返回：{workspace, created, skipped, ...}）
 * @param {object} [extra] 附加到 outcome 的字段
 * @returns {{type:'outcome', outcome:{ok:true, value:*}}}
 */
export function outcomeSuccess(value, extra = {}) {
  const ex = isPlainObject(extra) ? { ...extra } : {};
  delete ex.ok;
  delete ex.value;
  return { type: OUTCOME_TYPE, outcome: { ok: true, value: value === undefined ? null : value, ...ex } };
}

/**
 * 构造失败 outcome 行：
 *   `{type:'outcome', outcome:{ok:false, error:{reason, code:reason, message, ...extra}}}`。
 * reason === code（5.x 消费方读 code，6.x 读 reason）；extra 合并进 error，
 * 但不能覆盖 reason / code / message（保持三者一致）。也接受传入 ImportError 风格对象。
 *
 * @param {string|{reason?:string, code?:string, message?:string, [key:string]:*}} reason 错误原因（稳定 code）
 * @param {string} [message] 人读说明；缺省用 reason 对象里的 message 或 reason 本身
 * @param {object} [extra] 附加到 error 的字段（如 details）
 * @returns {{type:'outcome', outcome:{ok:false, error:{reason:string, code:string, message:string, [key:string]:*}}}}
 */
export function outcomeFailure(reason, message, extra = {}) {
  let normalizedReason;
  let fallbackMessage;
  if (isPlainObject(reason)) {
    normalizedReason = String(reason.reason ?? reason.code ?? 'internal-error');
    fallbackMessage = typeof reason.message === 'string' ? reason.message : normalizedReason;
  } else {
    normalizedReason = reason === null || reason === undefined || reason === '' ? 'internal-error' : String(reason);
    fallbackMessage = normalizedReason;
  }
  const normalizedMessage =
    message === null || message === undefined || message === '' ? fallbackMessage : String(message);
  const ex = isPlainObject(extra) ? { ...extra } : {};
  delete ex.reason;
  delete ex.code;
  delete ex.message;
  delete ex.ok;
  return {
    type: OUTCOME_TYPE,
    outcome: {
      ok: false,
      error: { reason: normalizedReason, code: normalizedReason, message: normalizedMessage, ...ex },
    },
  };
}

/**
 * 写一行 NDJSON 到可注入的流（如 process.stdout 或测试里的内存流）。
 * line 可以是对象（JSON.stringify）或字符串；保证以单个 `\n` 结尾（已带换行则不重复加）。
 *
 * @param {{write:(chunk:string)=>*}} stream 任何有 write(string) 的对象
 * @param {object|string} line
 * @returns {string} 实际写入的文本（含换行；便于测试/日志）
 */
export function writeLine(stream, line) {
  if (!stream || typeof stream.write !== 'function') {
    throw new TypeError('writeLine: stream 必须提供 write(string) 方法');
  }
  let text;
  if (typeof line === 'string') text = line;
  else if (line === null || line === undefined) text = '';
  else {
    text = JSON.stringify(line);
    if (text === undefined) throw new TypeError('writeLine: line 无法序列化为 JSON');
  }
  if (!text.endsWith('\n')) text += '\n';
  stream.write(text);
  return text;
}

/**
 * 解析 NDJSON 文本（或行数组），供测试 / 客户端复用。
 * 忽略空行；非 JSON 行或不是对象的行记入 errors（不抛错）。
 * 返回 {lines, progress, outcomes, outcome, errors, ok}：
 *   - lines: 所有解析成功的行对象（保持顺序）；
 *   - progress: type==='progress' 的行；
 *   - outcomes: type==='outcome' 的行；outcome = 最后一个 outcome（没有则 null）；
 *   - ok: 无解析错误且恰好一个 outcome（客户端期望的协议完成态）。
 *
 * @param {string|string[]} input
 * @returns {{lines:object[], progress:object[], outcomes:object[], outcome:object|null,
 *   errors:Array<{index:number, line:string, error:string}>, ok:boolean}}
 */
export function parseLines(input) {
  const text = Array.isArray(input)
    ? input.join('\n')
    : typeof input === 'string'
      ? input
      : input === null || input === undefined
        ? ''
        : String(input);
  const lines = [];
  const progress = [];
  const outcomes = [];
  const errors = [];
  const rows = text.split(/\r?\n/);
  rows.forEach((raw, index) => {
    if (!raw.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      errors.push({ index, line: raw, error: `JSON 解析失败：${error.message}` });
      return;
    }
    if (!isPlainObject(parsed)) {
      errors.push({ index, line: raw, error: '不是 JSON 对象' });
      return;
    }
    lines.push(parsed);
    if (parsed.type === 'progress') progress.push(parsed);
    else if (parsed.type === OUTCOME_TYPE) outcomes.push(parsed);
  });
  return {
    lines,
    progress,
    outcomes,
    outcome: outcomes.length > 0 ? outcomes[outcomes.length - 1] : null,
    errors,
    ok: errors.length === 0 && outcomes.length === 1,
  };
}
