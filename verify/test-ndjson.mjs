#!/usr/bin/env node
/**
 * test-ndjson.mjs — 0.6 E：`--json` 的 NDJSON 行协议单元测试。
 *
 * 校验：
 * - progressLine：type/phase/done/total 形状，done/total 恒为数字，imported/current/额外字段保留；
 * - outcomeSuccess / outcomeFailure：成功/失败 shape；失败 error.reason === error.code === reason，
 *   extra 只作为附加字段（不能覆盖 reason/code/message）；也接受 ImportError 风格对象；
 * - writeLine：可注入 stream；对象/字符串都写一行，单个 \n 结尾（不重复加）；返回写入文本；非法 stream 抛错；
 * - parseLines：空行忽略、CRLF 兼容、坏行进 errors、outcomes/outcome/ok（恰好一个 outcome）判定；
 * - 协议模拟：progress*（单调）→ 恰好一个 outcome；JSON 行内无裸换行；解析后可完整还原。
 */

import { PROGRESS_PHASES, OUTCOME_TYPE, progressLine, outcomeSuccess, outcomeFailure, writeLine, parseLines } from '../ndjson.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- progressLine
{
  const line = progressLine({ phase: 'scan', done: 1, total: 3 });
  check('progress 基础形状', same(line, { type: 'progress', phase: 'scan', done: 1, total: 3 }), JSON.stringify(line));
  check('progress type 为 progress 且不是 outcome', line.type === 'progress' && OUTCOME_TYPE === 'outcome');
  check('PROGRESS_PHASES = scan/attachments/write', same(PROGRESS_PHASES, ['scan', 'attachments', 'write']));

  const empty = progressLine();
  check('progress 缺省：phase=scan、done/total=0', same(empty, { type: 'progress', phase: 'scan', done: 0, total: 0 }), JSON.stringify(empty));

  const withExtra = progressLine({
    phase: 'write',
    done: 2,
    total: 4,
    imported: 1,
    current: { conversationId: 'chat-1', title: '第一篇' },
    conversationId: 'chat-1',
    title: '第一篇',
    ignored: undefined,
  });
  check(
    'progress 保留 imported/current/conversationId/title，丢弃 undefined',
    withExtra.type === 'progress' &&
      withExtra.phase === 'write' &&
      withExtra.done === 2 &&
      withExtra.total === 4 &&
      withExtra.imported === 1 &&
      withExtra.current.conversationId === 'chat-1' &&
      withExtra.conversationId === 'chat-1' &&
      withExtra.title === '第一篇' &&
      !('ignored' in withExtra),
    JSON.stringify(withExtra)
  );

  const coerced = progressLine({ phase: 'attachments', done: '3', total: '7', imported: '2.9' });
  check(
    'progress done/total/imported 归一为数字（字符串/小数）',
    coerced.done === 3 && coerced.total === 7 && coerced.imported === 2,
    JSON.stringify(coerced)
  );
  const bad = progressLine({ phase: 'scan', done: 'x', total: NaN, imported: -5 });
  check('progress 非法数字归 0、负数归 0', bad.done === 0 && bad.total === 0 && bad.imported === 0, JSON.stringify(bad));
  const noImported = progressLine({ phase: 'scan', done: 0, total: 2, imported: undefined });
  check('progress imported 未给出时不写该字段', !('imported' in noImported));
  check('progress current 为 null 时不写该字段', !('current' in progressLine({ phase: 'scan', done: 0, total: 1, current: null })));

  const input = { phase: 'scan', done: 1, total: 1 };
  progressLine(input);
  check('progressLine 不修改入参', same(input, { phase: 'scan', done: 1, total: 1 }));
}

// ---------------------------------------------------------------- outcomeSuccess
{
  const value = { workspace: { id: 'ws', path: 'D:/work', title: 'ws', sessionCount: 1 }, created: [], skipped: [], alreadyImported: [], stopped: false, discarded: false, dryRun: false, estimate: { tokens: 12 } };
  const ok = outcomeSuccess(value);
  check('outcomeSuccess 形状', same(ok, { type: 'outcome', outcome: { ok: true, value } }), JSON.stringify(ok).slice(0, 120));
  check('outcomeSuccess 序列化后只有一个 outcome 行', parseLines(JSON.stringify(ok)).outcomes.length === 1);

  const withExtra = outcomeSuccess({ a: 1 }, { stopped: 'keep', extra: true });
  check(
    'outcomeSuccess extra 合并进 outcome',
    withExtra.outcome.ok === true && withExtra.outcome.value.a === 1 && withExtra.outcome.stopped === 'keep' && withExtra.outcome.extra === true,
    JSON.stringify(withExtra)
  );
  const guard = outcomeSuccess({ a: 1 }, { ok: false, value: 'hack', kept: 1 });
  check('outcomeSuccess extra 不能覆盖 ok/value', guard.outcome.ok === true && same(guard.outcome.value, { a: 1 }) && guard.outcome.kept === 1, JSON.stringify(guard));
  const undef = outcomeSuccess(undefined);
  check('outcomeSuccess(undefined) value 为 null（保留 value 字段）', undef.outcome.value === null && 'value' in undef.outcome);
  const nullExtra = outcomeSuccess(0, null);
  check('outcomeSuccess 非对象 extra 忽略', nullExtra.outcome.ok === true && nullExtra.outcome.value === 0);
}

// ---------------------------------------------------------------- outcomeFailure
{
  const fail = outcomeFailure('too-large', '文件太大，超过 5 GiB');
  check(
    'outcomeFailure 形状：reason === code，error.message 保留',
    same(fail, { type: 'outcome', outcome: { ok: false, error: { reason: 'too-large', code: 'too-large', message: '文件太大，超过 5 GiB' } } }),
    JSON.stringify(fail)
  );
  check('outcomeFailure 位于 outcome 行内', fail.type === 'outcome' && fail.outcome.ok === false);

  const withDetails = outcomeFailure('unreadable-archive', '压缩包损坏', { details: { entry: 'chat_sessions/a.json' }, reason: 'hack', code: 'hack', message: 'hack' });
  check(
    'outcomeFailure extra 合并进 error 且不能覆盖 reason/code/message',
    withDetails.outcome.error.details.entry === 'chat_sessions/a.json' &&
      withDetails.outcome.error.reason === 'unreadable-archive' &&
      withDetails.outcome.error.code === 'unreadable-archive' &&
      withDetails.outcome.error.message === '压缩包损坏',
    JSON.stringify(withDetails)
  );

  const noMessage = outcomeFailure('no-input');
  check('outcomeFailure 缺省 message = reason', noMessage.outcome.error.message === 'no-input' && noMessage.outcome.error.reason === 'no-input');

  const fromError = outcomeFailure({ code: 'workspace-not-found', message: '目标工作区不存在', details: { path: 'D:/x' } });
  check(
    'outcomeFailure 接受 ImportError 风格对象',
    fromError.outcome.error.reason === 'workspace-not-found' &&
      fromError.outcome.error.code === 'workspace-not-found' &&
      fromError.outcome.error.message === '目标工作区不存在',
    JSON.stringify(fromError)
  );
  const fromReason = outcomeFailure({ reason: 'busy', message: '另一个导入正在运行' });
  check('outcomeFailure 接受 {reason, message}', fromReason.outcome.error.reason === 'busy' && fromReason.outcome.error.code === 'busy' && fromReason.outcome.error.message === '另一个导入正在运行');
  const fallback = outcomeFailure(null, '');
  check('outcomeFailure 空 reason 归 internal-error', fallback.outcome.error.reason === 'internal-error' && fallback.outcome.error.code === 'internal-error');

  // 0.5 消费方读 code；6.x 读 reason
  const err = fail.outcome.error;
  check('失败 outcome 兼容 0.5：error.code 与 reason 一致', err.code === err.reason && err.reason === 'too-large');
}

// ---------------------------------------------------------------- writeLine
function makeStream() {
  const chunks = [];
  return { chunks, write(chunk) { chunks.push(chunk); return true; }, text() { return chunks.join(''); } };
}
{
  const stream = makeStream();
  const written = writeLine(stream, { type: 'progress', phase: 'scan', done: 0, total: 1 });
  const expected = `${JSON.stringify({ type: 'progress', phase: 'scan', done: 0, total: 1 })}\n`;
  check('writeLine 对象 → JSON + 单个 \\n', stream.chunks.length === 1 && stream.chunks[0] === expected && written === expected, JSON.stringify(stream.chunks));

  const stream2 = makeStream();
  writeLine(stream2, 'plain line');
  check('writeLine 字符串 → 原样 + \\n', stream2.chunks[0] === 'plain line\n', JSON.stringify(stream2.chunks));
  const stream3 = makeStream();
  writeLine(stream3, 'already\n');
  check('writeLine 字符串已带 \\n 时不重复加', stream3.chunks[0] === 'already\n', JSON.stringify(stream3.chunks));
  const stream4 = makeStream();
  writeLine(stream4, 'blank\n\n');
  check('writeLine 只保证至少一个结尾换行（不裁剪已有换行）', stream4.chunks[0] === 'blank\n\n');

  const stream5 = makeStream();
  writeLine(stream5, outcomeFailure('write-failed', '写入失败'));
  writeLine(stream5, outcomeSuccess({ created: [] }));
  const parsed5 = parseLines(stream5.text());
  check(
    'writeLine 连续写多行可被 parseLines 完整还原',
    parsed5.errors.length === 0 && parsed5.lines.length === 2 && parsed5.progress.length === 0 && parsed5.outcomes.length === 2,
    JSON.stringify({ lines: parsed5.lines.length, errors: parsed5.errors.length })
  );

  let threw = false;
  try {
    writeLine(null, 'x');
  } catch (error) {
    threw = error instanceof TypeError;
  }
  check('writeLine 非法 stream 抛 TypeError', threw);
  let threwNoWrite = false;
  try {
    writeLine({}, 'x');
  } catch (error) {
    threwNoWrite = error instanceof TypeError;
  }
  check('writeLine 无 write 方法抛 TypeError', threwNoWrite);
}

// ---------------------------------------------------------------- parseLines
{
  const good = parseLines('{"type":"progress","phase":"scan","done":1,"total":2}\n{"type":"outcome","outcome":{"ok":true,"value":{"created":[]}}}\n');
  check(
    'parseLines 正常两行：ok、progress、outcome',
    good.ok === true &&
      good.lines.length === 2 &&
      good.progress.length === 1 &&
      good.outcomes.length === 1 &&
      good.outcome.outcome.ok === true &&
      good.errors.length === 0,
    JSON.stringify({ ok: good.ok, lines: good.lines.length, outcomes: good.outcomes.length })
  );

  const messy = parseLines('\n{"type":"progress","phase":"scan","done":0,"total":1}\r\n\r\nnot json\n[1,2,3]\n{"type":"outcome","outcome":{"ok":false,"error":{"reason":"x","code":"x","message":"m"}}}\n');
  check(
    'parseLines 忽略空行、兼容 CRLF、坏行进 errors（不抛错）',
    messy.lines.length === 2 && messy.progress.length === 1 && messy.outcomes.length === 1 && messy.errors.length === 2 && messy.ok === false,
    JSON.stringify({ lines: messy.lines.length, errors: messy.errors.length, ok: messy.ok })
  );
  check(
    'parseLines 坏行带行号与原因',
    messy.errors[0].index === 3 &&
      messy.errors[0].line === 'not json' &&
      /JSON/.test(messy.errors[0].error) &&
      messy.errors[1].index === 4 &&
      messy.errors[1].line === '[1,2,3]' &&
      /对象/.test(messy.errors[1].error),
    JSON.stringify(messy.errors.map((item) => item.index))
  );

  const twoOutcomes = parseLines([JSON.stringify(outcomeSuccess({ a: 1 })), JSON.stringify(outcomeSuccess({ a: 2 }))]);
  check('parseLines 两个 outcome → ok:false，outcome 取最后一个', twoOutcomes.ok === false && twoOutcomes.outcomes.length === 2 && twoOutcomes.outcome.outcome.value.a === 2);

  const noOutcome = parseLines([JSON.stringify(progressLine({ phase: 'scan', done: 0, total: 1 }))]);
  check('parseLines 缺 outcome → ok:false、outcome:null', noOutcome.ok === false && noOutcome.outcome === null && noOutcome.progress.length === 1);

  const empty = parseLines('');
  check('parseLines 空输入', empty.ok === false && empty.lines.length === 0 && empty.outcome === null && empty.errors.length === 0);
  const objects = parseLines([JSON.stringify({ type: 'other', x: 1 }), JSON.stringify(outcomeFailure('read-failed', '读不到'))]);
  check('parseLines 保留未知 type 行，且不影响 outcome 计数', objects.lines.length === 2 && objects.outcomes.length === 1 && objects.ok === true && objects.outcome.outcome.ok === false);
}

// ---------------------------------------------------------------- 协议模拟：progress* → 恰好一个 outcome
{
  const stream = makeStream();
  writeLine(stream, progressLine({ phase: 'scan', done: 0, total: 3 }));
  writeLine(stream, progressLine({ phase: 'scan', done: 1, total: 3, current: { conversationId: 'chat-1', title: '第一篇' } }));
  writeLine(stream, progressLine({ phase: 'scan', done: 3, total: 3 }));
  writeLine(stream, progressLine({ phase: 'attachments', done: 0, total: 2 }));
  writeLine(stream, progressLine({ phase: 'attachments', done: 2, total: 2 }));
  writeLine(stream, progressLine({ phase: 'write', done: 0, total: 3, imported: 0 }));
  writeLine(stream, progressLine({ phase: 'write', done: 3, total: 3, imported: 2 }));
  writeLine(
    stream,
    outcomeSuccess({
      workspace: { id: 'ws', path: 'D:/work', title: 'ws', sessionCount: 1 },
      created: [{ sessionId: 'session-1', title: '第一篇', conversationId: 'chat-1', turns: 4, file: 'x', source: { type: 'official-zip' }, dedupe: { action: 'import' }, archive: { memory: true }, attachments: { mode: 'saved', saved: 1, omitted: 0 } }],
      skipped: [],
      alreadyImported: [],
      stopped: false,
      discarded: false,
      dryRun: false,
      estimate: { tokens: 1234, cost: 0.0025, currency: 'CNY', model: 'deepseek-flash' },
      ledger: { updated: true, path: 'D:/home/storages/dsh-deepseek-import/imports.json' },
    })
  );
  const text = stream.text();
  const parsed = parseLines(text);
  check('协议：恰好一个 outcome 且 ok:true', parsed.ok === true && parsed.outcomes.length === 1 && parsed.outcome.outcome.ok === true, JSON.stringify({ lines: parsed.lines.length, outcomes: parsed.outcomes.length }));
  check('协议：progress 行数 = 7，最后一行是 outcome', parsed.progress.length === 7 && parsed.lines[parsed.lines.length - 1].type === 'outcome');
  const phases = parsed.progress.map((line) => line.phase);
  check('协议：阶段顺序 scan → attachments → write', same(phases, ['scan', 'scan', 'scan', 'attachments', 'attachments', 'write', 'write']), phases.join(','));
  const perPhaseMonotonic = ['scan', 'attachments', 'write'].every((phase) => {
    const rows = parsed.progress.filter((line) => line.phase === phase);
    return rows.every((line, index) => index === 0 || line.done >= rows[index - 1].done) && rows.every((line) => line.total === rows[rows.length - 1].total);
  });
  check('协议：各阶段 done 单调不减、total 稳定', perPhaseMonotonic);
  check('协议：scan done 从 0 走到 total，attachments/write 同样收尾', parsed.progress.filter((line) => line.phase === 'scan').pop().done === 3 && parsed.progress.filter((line) => line.phase === 'attachments').pop().done === 2 && parsed.progress.filter((line) => line.phase === 'write').pop().done === 3);
  check('协议：write 行带 imported 计数', parsed.progress.filter((line) => line.phase === 'write').pop().imported === 2 && parsed.progress.filter((line) => line.phase === 'write')[0].imported === 0);
  check('协议：value 里保留 0.5 的 workspace/created/dryRun 字段名', parsed.outcome.outcome.value.created[0].sessionId === 'session-1' && parsed.outcome.outcome.value.workspace.id === 'ws' && parsed.outcome.outcome.value.dryRun === false);
  check('协议：每个物理行都是一个完整 JSON 对象（行内无裸换行）', text.split('\n').filter(Boolean).every((row) => row.startsWith('{') && row.endsWith('}') && JSON.parse(row)) && text.endsWith('\n'));
  check('协议：不含 pretty print / 多行 JSON', text.split('\n').filter(Boolean).length === 8);
}

// ---------------------------------------------------------------- 失败协议
{
  const stream = makeStream();
  writeLine(stream, progressLine({ phase: 'scan', done: 0, total: 1 }));
  writeLine(stream, outcomeFailure('unreadable-archive', '压缩包损坏，无法读取', { details: { file: 'x.zip' } }));
  const parsed = parseLines(stream.text());
  check(
    '失败协议：progress + 单条 outcome（ok:false, reason/code/message）',
    parsed.ok === true &&
      parsed.outcomes.length === 1 &&
      parsed.outcome.outcome.ok === false &&
      parsed.outcome.outcome.error.reason === 'unreadable-archive' &&
      parsed.outcome.outcome.error.code === 'unreadable-archive' &&
      parsed.outcome.outcome.error.message === '压缩包损坏，无法读取' &&
      parsed.outcome.outcome.error.details.file === 'x.zip',
    JSON.stringify(parsed.outcome)
  );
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
