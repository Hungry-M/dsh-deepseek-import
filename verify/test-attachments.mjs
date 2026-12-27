#!/usr/bin/env node
/**
 * test-attachments.mjs — 0.6 F：两阶段附件（attachment-plan.mjs）。
 *
 * 覆盖（docs/misc/0.6-spec-core.md §2.2–2.3）：
 * - 扩展 JSON：dataUrl → 落盘；仅 url → 占位（带原链接）；仅元数据 → 占位；图标过滤 → skip；
 * - 官方 ZIP 条目：export_image/export_path 非空 → 通过 readEntry 读字节落盘（图片与任意文件）；
 *   export_path:null → 仅元数据占位；条目缺失/过大/损坏 → failed + 占位行，其余附件继续；
 * - 确定性命名：`${nn}-${base}.${ext}`，跨消息不撞名、占位/图标不占号、重放一致；
 * - base 清洗/截断、MIME 映射、dataUrl MIME 覆盖、路径穿越不可逃出旁挂目录；
 * - `--text-only`：actions=skip(text-only)，不读不写，无正文行，summary=text-only 保留名字/大小；
 * - dry-run：不读不写、不建目录，save 条目记为 skipped(dry-run)，summary 不虚报 saved；
 * - 失败汇总：dataUrl 解码失败 / 写盘失败 / readEntry 缺失或抛错，均进 failed 与 summary；
 * - 停止：shouldStop / AbortSignal（含读取中被中止）后剩余条目 skipped(stopped)；
 * - 旁挂目录：默认 `<ws>/.dsh-imported`，可覆盖 sidecarRoot；没有存下文件时不建目录；
 * - attachmentSummary 的 scoped（manifest）与 global（outcome）两种形态；omitted 额外计数；
 * - attachmentLinesForMessage 的顺序、图标无行、未知消息空数组、text-only 空数组。
 *
 * 纯单元测试 + 临时目录：官方条目用 readEntry 桩（异步、返回 Uint8Array / null / ImportError），
 * 不依赖 official-archive.mjs 或 dsh-import.mjs，因此可与并行任务独立运行。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { IMPORT_ERROR_CODES, ImportError } from '../import-errors.mjs';
import {
  planAttachments,
  saveAttachments,
  attachmentLinesForMessage,
  attachmentSummary,
} from '../attachment-plan.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail: String(detail ?? '') });
const deepEq = (actual, expected) => {
  try {
    assert.deepStrictEqual(actual, expected);
    return true;
  } catch {
    return false;
  }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-attachments-'));
const newWorkspace = (name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]); // 13 bytes
const PNG_B64 = PNG_BYTES.toString('base64');
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

const linesOf = (plan, outcomes, conversationId, messageIndex) =>
  attachmentLinesForMessage(plan, outcomes, conversationId, messageIndex);

// ---------------------------------------------------------------- A. 扩展 JSON：save / url 占位 / 元数据占位 / 图标过滤 / 跨消息命名
{
  const ws = newWorkspace('ws-a');
  const conversations = [
    {
      id: 'chat-1',
      messages: [
        {
          role: 'user',
          files: [
            { name: 'screenshot 1.png', mime: 'image/png', size: PNG_BYTES.length, dataUrl: PNG_DATA_URL },
            { name: 'note.txt', size: 12, url: 'https://example.com/note.txt' },
            { name: 'image', mime: 'binary/octet-stream', size: 100, url: 'https://example.com/icon.png' },
            { name: 'meta.docx', size: 2048 },
          ],
        },
        { role: 'assistant', files: [] },
        { role: 'assistant', files: [{ name: 'chart.png', mime: 'image/png', size: PNG_BYTES.length, dataUrl: PNG_DATA_URL }] },
        { role: 'user', files: [{ name: 'screenshot 1.png', mime: 'image/png', size: PNG_BYTES.length, dataUrl: PNG_DATA_URL }] },
      ],
    },
  ];
  const sessionIds = ['session-aaa'];
  const plan = planAttachments({ conversations, sessionIds, workspacePath: ws });
  const sidecar = path.join(ws, '.dsh-imported');
  const dir = path.join(sidecar, 'session-aaa');

  check('A 默认旁挂根为 <ws>/.dsh-imported', plan.sidecarRoot === sidecar && plan.workspacePath === ws, plan.sidecarRoot);
  check('A counts 正确', deepEq(plan.counts, { total: 6, save: 3, placeholder: 2, skip: 1 }), JSON.stringify(plan.counts));
  check('A item 顺序/键', deepEq(plan.items.map((i) => i.key), ['chat-1:0:0', 'chat-1:0:1', 'chat-1:0:2', 'chat-1:0:3', 'chat-1:2:0', 'chat-1:3:0']), JSON.stringify(plan.items.map((i) => i.key)));

  const [shot0, note, icon, meta, chart, shot2] = plan.items;
  check('A dataUrl 条目形状/目标', deepEq(shot0, {
    key: 'chat-1:0:0',
    conversationId: 'chat-1',
    messageIndex: 0,
    fileIndex: 0,
    sessionId: 'session-aaa',
    name: 'screenshot 1.png',
    size: 13,
    mime: 'image/png',
    source: 'data-url',
    dataUrl: PNG_DATA_URL,
    targetRel: 'session-aaa/01-screenshot_1.png',
    targetAbs: path.join(dir, '01-screenshot_1.png'),
    action: 'save',
  }), JSON.stringify(shot0));
  check('A 仅 url 条目为 placeholder 且保留 url', note.action === 'placeholder' && note.source === 'url-only' && note.url === 'https://example.com/note.txt' && note.targetAbs === null && note.mime === null, JSON.stringify(note));
  check('A 图标条目形状（skip/icon，无 target）', deepEq(icon, {
    key: 'chat-1:0:2',
    conversationId: 'chat-1',
    messageIndex: 0,
    fileIndex: 2,
    sessionId: 'session-aaa',
    name: 'image',
    size: 100,
    mime: 'binary/octet-stream',
    source: 'url-only',
    targetRel: null,
    targetAbs: null,
    action: 'skip',
    skipReason: 'icon',
  }), JSON.stringify(icon));
  check('A 仅元数据条目为 metadata-only placeholder', meta.action === 'placeholder' && meta.source === 'metadata-only' && meta.url === undefined && meta.size === 2048, JSON.stringify(meta));
  check('A 跨消息确定性命名（01/02/03，同名不撞）', chart.targetRel === 'session-aaa/02-chart.png' && shot2.targetRel === 'session-aaa/03-screenshot_1.png' && shot2.targetAbs === path.join(dir, '03-screenshot_1.png'), `${chart.targetRel} / ${shot2.targetRel}`);

  // 重放：再规划一次，items 完全一致
  const planAgain = planAttachments({ conversations, sessionIds, workspacePath: ws });
  check('A 重放规划结果一致', deepEq(planAgain.items, plan.items) && deepEq(planAgain.counts, plan.counts));

  const readCalls = [];
  const progress = [];
  const saved = await saveAttachments(plan, {
    readEntry: (name) => {
      readCalls.push(name);
      return null;
    },
    onProgress: (p) => progress.push(p),
  });

  check('A dataUrl 计划不调用 readEntry', readCalls.length === 0, JSON.stringify(readCalls));
  check('A save 统计', saved.saved === 3 && saved.omitted === 3 && saved.failed.length === 0 && saved.stopped === false && saved.dryRun === false && saved.textOnly === false, JSON.stringify({ saved: saved.saved, omitted: saved.omitted, failed: saved.failed, stopped: saved.stopped }));

  const out0 = saved.outcomes.get('chat-1:0:0');
  check('A saved outcome 带绝对路径', deepEq(out0, { status: 'saved', path: path.join(dir, '01-screenshot_1.png') }), JSON.stringify(out0));
  check('A placeholder outcome', deepEq(saved.outcomes.get('chat-1:0:1'), { status: 'placeholder' }) && deepEq(saved.outcomes.get('chat-1:0:3'), { status: 'placeholder' }), JSON.stringify([...saved.outcomes]));
  check('A icon outcome skipped(icon)', deepEq(saved.outcomes.get('chat-1:0:2'), { status: 'skipped', reason: 'icon' }), JSON.stringify(saved.outcomes.get('chat-1:0:2')));

  check('A 磁盘文件与字节正确', fs.readdirSync(dir).sort().join(',') === '01-screenshot_1.png,02-chart.png,03-screenshot_1.png' && fs.readFileSync(shot0.targetAbs).equals(PNG_BYTES) && fs.readFileSync(chart.targetAbs).equals(PNG_BYTES) && fs.readFileSync(shot2.targetAbs).equals(PNG_BYTES), fs.readdirSync(dir).join(','));

  const lines0 = linesOf(plan, saved.outcomes, 'chat-1', 0);
  check('A 消息 0 正文行顺序（已保存 / url 占位 / 图标无行 / 元数据占位）', deepEq(lines0, [
    `[附件已保存：${shot0.targetAbs}]`,
    '[附件未下载：note.txt（12 B） 原链接：https://example.com/note.txt]',
    '[附件未下载：meta.docx（2.0 KB）]',
  ]), JSON.stringify(lines0));
  check('A 消息 2 正文行', deepEq(linesOf(plan, saved.outcomes, 'chat-1', 2), [`[附件已保存：${chart.targetAbs}]`]), JSON.stringify(linesOf(plan, saved.outcomes, 'chat-1', 2)));
  check('A 消息 3 正文行', deepEq(linesOf(plan, saved.outcomes, 'chat-1', 3), [`[附件已保存：${shot2.targetAbs}]`]));
  check('A 无附件消息/未知消息/未知对话返回空数组', linesOf(plan, saved.outcomes, 'chat-1', 1).length === 0 && linesOf(plan, saved.outcomes, 'chat-1', 99).length === 0 && linesOf(plan, saved.outcomes, 'other', 0).length === 0);

  const summary = attachmentSummary(plan, saved.outcomes);
  check('A global summary 汇总', summary.mode === 'saved' && summary.saved === 3 && summary.omitted === 3 && summary.failed.length === 0 && summary.items.length === 6, JSON.stringify({ ...summary, items: summary.items.length }));
  check('A global summary items 带 conversationId/文件名', deepEq(summary.items[0], { conversationId: 'chat-1', name: 'screenshot 1.png', size: 13, status: 'saved', file: '01-screenshot_1.png' }) && deepEq(summary.items[2], { conversationId: 'chat-1', name: 'image', size: 100, status: 'skipped' }), JSON.stringify(summary.items.slice(0, 3)));
  check('A global summary 状态序列', deepEq(summary.items.map((i) => i.status), ['saved', 'placeholder', 'skipped', 'placeholder', 'saved', 'saved']), JSON.stringify(summary.items.map((i) => i.status)));

  const scoped = attachmentSummary(plan, saved.outcomes, { conversationId: 'chat-1' });
  check('A scoped summary 对齐 manifest 形状（无 conversationId）', scoped.mode === 'saved' && scoped.saved === 3 && scoped.omitted === 3 && deepEq(scoped.items[0], { name: 'screenshot 1.png', size: 13, status: 'saved', file: '01-screenshot_1.png' }) && deepEq(scoped.items[2], { name: 'image', size: 100, status: 'skipped' }), JSON.stringify(scoped.items.slice(0, 3)));
  check('A summary 字符串参数等价 conversationId', deepEq(attachmentSummary(plan, saved.outcomes, 'chat-1'), scoped));
  check('A summary 未知对话为空汇总', deepEq(attachmentSummary(plan, saved.outcomes, { conversationId: 'nope' }), { mode: 'metadata', saved: 0, omitted: 0, failed: [], items: [] }));

  check('A onProgress 逐条上报', progress.length === 6 && progress.every((p, i) => p.done === i + 1 && p.total === 6) && deepEq(progress.map((p) => p.status), ['saved', 'placeholder', 'skipped', 'placeholder', 'saved', 'saved']), JSON.stringify(progress.map((p) => `${p.done}:${p.status}`)));
}

// ---------------------------------------------------------------- B. 全是占位/图标：不建旁挂目录
{
  const ws = newWorkspace('ws-b');
  const plan = planAttachments({
    conversations: [
      {
        id: 'chat-b',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'a.pdf', size: 500, url: 'https://x.test/a.pdf' },
              { name: 'b.bin', size: 0 },
              { name: 'icon', mime: 'application/octet-stream', size: 10 },
            ],
          },
        ],
      },
    ],
    sessionIds: ['session-b'],
    workspacePath: ws,
  });
  check('B counts', deepEq(plan.counts, { total: 3, save: 0, placeholder: 2, skip: 1 }), JSON.stringify(plan.counts));
  const res = await saveAttachments(plan, {});
  check('B 没有存下文件', res.saved === 0 && res.omitted === 3 && res.failed.length === 0, JSON.stringify({ saved: res.saved, omitted: res.omitted }));
  check('B 不创建旁挂目录', !fs.existsSync(path.join(ws, '.dsh-imported')), path.join(ws, '.dsh-imported'));
  const lines = linesOf(plan, res.outcomes, 'chat-b', 0);
  check('B 占位行（含 0 B 与无大小不写括号）', deepEq(lines, [
    '[附件未下载：a.pdf（500 B） 原链接：https://x.test/a.pdf]',
    '[附件未下载：b.bin（0 B）]',
  ]), JSON.stringify(lines));
  const summary = attachmentSummary(plan, res.outcomes);
  check('B summary=metadata', summary.mode === 'metadata' && summary.saved === 0 && summary.omitted === 3 && deepEq(summary.items.map((i) => i.status), ['placeholder', 'placeholder', 'skipped']), JSON.stringify(summary));
  check('B 占位/跳过条目无 file 字段', summary.items.every((i) => !Object.hasOwn(i, 'file')));
}

// ---------------------------------------------------------------- C. 图标过滤边界
{
  const iconRoot = path.join(root, 'icon-sidecar');
  const plan = planAttachments({
    conversations: [
      {
        id: 'chat-icon',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'image', mime: 'binary/octet-stream', size: 100, url: 'https://x.test/a' }, // skip
              { name: 'icon', size: 100 }, // skip（无 mime）
              { name: '', size: 50 }, // skip（无名字）
              { name: 'icon', mime: 'binary/octet-stream', size: 4095, url: 'https://x.test/b' }, // skip（<4096）
              { name: 'icon', mime: 'image/png', size: 100, url: 'https://x.test/c' }, // 非二进制类型 → 占位
              { name: 'image', mime: 'binary/octet-stream', size: 4096, url: 'https://x.test/d' }, // 4096 不算小 → 占位
              { name: 'image', mime: 'text/plain', size: 10, url: 'https://x.test/e' }, // 非二进制类型 → 占位
              { name: 'photo.png', mime: 'binary/octet-stream', size: 100, dataUrl: PNG_DATA_URL }, // 有具体名字 → save
              { name: 'image', mime: 'image/png', size: 100, dataUrl: PNG_DATA_URL }, // 非二进制类型 → save
            ],
          },
        ],
      },
    ],
    sessionIds: ['icon-session'],
    sidecarRoot: iconRoot,
  });
  check('C sidecarRoot 覆盖时 workspacePath 为 null', plan.sidecarRoot === path.resolve(iconRoot) && plan.workspacePath === null, `${plan.sidecarRoot} / ${plan.workspacePath}`);
  check('C counts', deepEq(plan.counts, { total: 9, save: 2, placeholder: 3, skip: 4 }), JSON.stringify(plan.counts));
  check('C 图标条目 skip/icon', plan.items.slice(0, 4).every((i) => i.action === 'skip' && i.skipReason === 'icon' && i.targetAbs === null), JSON.stringify(plan.items.slice(0, 4).map((i) => i.skipReason)));
  check('C 非图标条目不被过滤', plan.items.slice(4).map((i) => `${i.action}:${i.source}`).join(',') === 'placeholder:url-only,placeholder:url-only,placeholder:url-only,save:data-url,save:data-url', plan.items.slice(4).map((i) => `${i.action}:${i.source}`).join(','));
  check('C 通过过滤的条目按序号落盘（01-photo / 02-image）', plan.items[7].name === 'photo.png' && plan.items[7].targetRel === 'icon-session/01-photo.png' && plan.items[8].targetRel === 'icon-session/02-image.png', `${plan.items[7].name} / ${plan.items[7].targetRel} / ${plan.items[8].targetRel}`);
  const res = await saveAttachments(plan, {});
  check('C 只落盘两张图', res.saved === 2 && res.omitted === 7 && fs.readdirSync(path.join(iconRoot, 'icon-session')).sort().join(',') === '01-photo.png,02-image.png', fs.readdirSync(path.join(iconRoot, 'icon-session')).join(','));
  check('C icon-sidecar 下没有默认 .dsh-imported', !fs.existsSync(path.join(iconRoot, '.dsh-imported')));
  const lines = linesOf(plan, res.outcomes, 'chat-icon', 0);
  check('C 消息 0 行数（3 占位 + 2 已保存）', lines.length === 5 && lines[0] === '[附件未下载：icon（100 B） 原链接：https://x.test/c]' && lines[1] === '[附件未下载：image（4.0 KB） 原链接：https://x.test/d]' && lines[2] === '[附件未下载：image（10 B） 原链接：https://x.test/e]' && lines[3].startsWith('[附件已保存：') && lines[4].startsWith('[附件已保存：'), JSON.stringify(lines));
}

// ---------------------------------------------------------------- D. 官方导出 entry：exportPath 落盘 / 缺失/过大/损坏失败 / exportPath:null
{
  const ws = newWorkspace('ws-d');
  const OFFICIAL_IMAGE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x07]); // 9 bytes
  const officialFile = (over) => ({
    name: 'x',
    size: undefined,
    mime: undefined,
    fileId: undefined,
    exportPath: null,
    isImage: false,
    ...over,
  });
  const conversations = [
    {
      id: 'official-1',
      messages: [
        {
          role: 'user',
          files: [
            officialFile({ name: 'image.png', size: 9, mime: 'image/*', fileId: 'f-img', exportPath: 'chat_sessions/official-1_files/f-img_image.png', isImage: true }),
            officialFile({ name: 'report.pdf', size: 4, fileId: 'f-pdf', exportPath: 'chat_sessions/official-1_files/f-pdf_report.pdf' }),
            officialFile({ name: 'missing.png', size: 10, mime: 'image/*', fileId: 'f-miss', exportPath: 'chat_sessions/official-1_files/f-miss_missing.png', isImage: true }),
            officialFile({ name: 'huge.bin', size: 2 * 1024 * 1024, fileId: 'f-huge', exportPath: 'chat_sessions/official-1_files/f-huge_huge.bin' }),
            officialFile({ name: 'broken.dat', size: 20, fileId: 'f-broken', exportPath: 'chat_sessions/official-1_files/f-broken_broken.dat' }),
            officialFile({ name: 'gone.pdf', size: 30, fileId: 'f-gone', exportPath: null }),
            officialFile({ name: 'icon', size: 10, fileId: 'f-icon', exportPath: 'chat_sessions/official-1_files/f-icon_icon' }),
          ],
        },
      ],
    },
  ];
  const plan = planAttachments({ conversations, sessionIds: ['session-off'], workspacePath: ws });
  const dir = path.join(ws, '.dsh-imported', 'session-off');

  check('D counts（官方导出附件不套图标过滤）', deepEq(plan.counts, { total: 7, save: 6, placeholder: 1, skip: 0 }), JSON.stringify(plan.counts));
  check('D 官方图片条目形状', deepEq(plan.items[0], {
    key: 'official-1:0:0',
    conversationId: 'official-1',
    messageIndex: 0,
    fileIndex: 0,
    sessionId: 'session-off',
    name: 'image.png',
    size: 9,
    mime: 'image/*',
    source: 'official-entry',
    exportPath: 'chat_sessions/official-1_files/f-img_image.png',
    targetRel: 'session-off/01-image.png',
    targetAbs: path.join(dir, '01-image.png'),
    action: 'save',
  }), JSON.stringify(plan.items[0]));
  check('D 文件名/序号（含 exportPath:null 不占号、官方 icon 不被过滤）', plan.items.map((i) => i.targetRel ?? 'null').join(',') === [
    'session-off/01-image.png',
    'session-off/02-report.pdf',
    'session-off/03-missing.png',
    'session-off/04-huge.bin',
    'session-off/05-broken.dat',
    'null',
    'session-off/06-icon.bin',
  ].join(','), plan.items.map((i) => i.targetRel).join(','));
  check('D exportPath:null 为 metadata-only 占位', deepEq(plan.items[5], {
    key: 'official-1:0:5',
    conversationId: 'official-1',
    messageIndex: 0,
    fileIndex: 5,
    sessionId: 'session-off',
    name: 'gone.pdf',
    size: 30,
    mime: null,
    source: 'metadata-only',
    targetRel: null,
    targetAbs: null,
    action: 'placeholder',
  }), JSON.stringify(plan.items[5]));

  const readLog = [];
  const readEntry = async (name, ctx) => {
    readLog.push({ name, hasSignal: Boolean(ctx && Object.hasOwn(ctx, 'signal')) });
    switch (name) {
      case 'chat_sessions/official-1_files/f-img_image.png':
        return OFFICIAL_IMAGE;
      case 'chat_sessions/official-1_files/f-pdf_report.pdf':
        return Buffer.from('%PDF');
      case 'chat_sessions/official-1_files/f-miss_missing.png':
        return null;
      case 'chat_sessions/official-1_files/f-huge_huge.bin':
        throw new ImportError(IMPORT_ERROR_CODES.TOO_LARGE, '条目过大：f-huge（2 MiB，上限 256 MiB）');
      case 'chat_sessions/official-1_files/f-broken_broken.dat':
        throw new ImportError(IMPORT_ERROR_CODES.UNREADABLE_ARCHIVE, '解压失败：f-broken');
      case 'chat_sessions/official-1_files/f-icon_icon':
        return new Uint8Array([1, 2, 3]); // 支持 Uint8Array
      default:
        throw new Error(`unexpected entry ${name}`);
    }
  };
  const res = await saveAttachments(plan, { readEntry });

  check('D readEntry 按 exportPath 调用（6 次，跳过 exportPath:null），并传 {signal}', readLog.length === 6 && readLog.every((r) => r.hasSignal) && readLog[0].name === 'chat_sessions/official-1_files/f-img_image.png' && readLog[5].name === 'chat_sessions/official-1_files/f-icon_icon' && !readLog.some((r) => r.name.includes('f-gone')), JSON.stringify(readLog));
  check('D 统计：3 成功 / 3 失败 / 1 占位', res.saved === 3 && res.omitted === 4 && res.failed.length === 3 && res.stopped === false, JSON.stringify({ saved: res.saved, omitted: res.omitted, failed: res.failed }));
  check('D 官方图片字节落盘', fs.readFileSync(path.join(dir, '01-image.png')).equals(OFFICIAL_IMAGE));
  check('D 官方非图片文件字节也落盘', fs.readFileSync(path.join(dir, '02-report.pdf')).equals(Buffer.from('%PDF')));
  check('D Uint8Array 返回值落盘', fs.readFileSync(path.join(dir, '06-icon.bin')).equals(Buffer.from([1, 2, 3])));
  check('D 失败条目不产生文件', fs.readdirSync(dir).sort().join(',') === '01-image.png,02-report.pdf,06-icon.bin', fs.readdirSync(dir).join(','));
  check('D 失败明细（缺失/过大/损坏，带 code 与 conversationId）', deepEq(res.failed, [
    { conversationId: 'official-1', name: 'missing.png', reason: '压缩包里没有附件条目：chat_sessions/official-1_files/f-miss_missing.png', code: 'read-failed' },
    { conversationId: 'official-1', name: 'huge.bin', reason: '读取附件条目失败：条目过大：f-huge（2 MiB，上限 256 MiB）', code: 'too-large' },
    { conversationId: 'official-1', name: 'broken.dat', reason: '读取附件条目失败：解压失败：f-broken', code: 'unreadable-archive' },
  ]), JSON.stringify(res.failed));

  const lines = linesOf(plan, res.outcomes, 'official-1', 0);
  check('D 正文行：已保存 / 失败占位 / metadata 占位', deepEq(lines, [
    `[附件已保存：${path.join(dir, '01-image.png')}]`,
    `[附件已保存：${path.join(dir, '02-report.pdf')}]`,
    '[附件未下载：missing.png（10 B）]',
    '[附件未下载：huge.bin（2.0 MB）]',
    '[附件未下载：broken.dat（20 B）]',
    '[附件未下载：gone.pdf（30 B）]',
    `[附件已保存：${path.join(dir, '06-icon.bin')}]`,
  ]), JSON.stringify(lines));

  const scoped = attachmentSummary(plan, res.outcomes, { conversationId: 'official-1' });
  check('D scoped summary 失败进 failed/items（manifest 形状）', scoped.mode === 'saved' && scoped.saved === 3 && scoped.omitted === 4 && scoped.failed.length === 3 && deepEq(scoped.failed, [
    { name: 'missing.png', reason: '压缩包里没有附件条目：chat_sessions/official-1_files/f-miss_missing.png', code: 'read-failed' },
    { name: 'huge.bin', reason: '读取附件条目失败：条目过大：f-huge（2 MiB，上限 256 MiB）', code: 'too-large' },
    { name: 'broken.dat', reason: '读取附件条目失败：解压失败：f-broken', code: 'unreadable-archive' },
  ]), JSON.stringify(scoped.failed));
  check('D scoped summary items 状态与 file', deepEq(scoped.items.map((i) => i.status), ['saved', 'saved', 'failed', 'failed', 'failed', 'placeholder', 'saved']) && deepEq(scoped.items[0], { name: 'image.png', size: 9, status: 'saved', file: '01-image.png' }) && deepEq(scoped.items[6], { name: 'icon', size: 10, status: 'saved', file: '06-icon.bin' }), JSON.stringify(scoped.items));
  check('D scoped summary 失败 item 带 reason/code', deepEq(scoped.items[2], { name: 'missing.png', size: 10, status: 'failed', reason: '压缩包里没有附件条目：chat_sessions/official-1_files/f-miss_missing.png', code: 'read-failed' }), JSON.stringify(scoped.items[2]));
  const global = attachmentSummary(plan, res.outcomes);
  check('D global summary 失败项带 conversationId，总量一致', global.mode === 'saved' && global.saved === 3 && global.omitted === 4 && global.failed.length === 3 && global.failed.every((f) => f.conversationId === 'official-1') && global.items.every((i) => i.conversationId === 'official-1'), JSON.stringify(global.failed));
  check('D 字符串参数等价 scoped', deepEq(attachmentSummary(plan, res.outcomes, 'official-1'), scoped));
}

// ---------------------------------------------------------------- E. 失败收集：dataUrl 解码失败 / 写盘失败 / 缺 readEntry / 空载荷 / 换行 base64
{
  // E1：解码失败不阻断其它附件；空载荷失败；带换行的 base64 正常
  const ws = newWorkspace('ws-e1');
  const wrapped = `data:image/png;base64,${PNG_B64.slice(0, 8)}\n${PNG_B64.slice(8)}`;
  const plan = planAttachments({
    conversations: [
      {
        id: 'chat-e1',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'bad.png', mime: 'image/png', size: 5, dataUrl: 'data:image/png;base64,@@@not-base64@@@' },
              { name: 'good.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
              { name: 'empty.png', mime: 'image/png', size: 0, dataUrl: 'data:image/png;base64,' },
              { name: 'wrapped.png', mime: 'image/png', size: 13, dataUrl: wrapped },
            ],
          },
        ],
      },
    ],
    sessionIds: ['session-e1'],
    workspacePath: ws,
  });
  const dir = path.join(ws, '.dsh-imported', 'session-e1');
  const res = await saveAttachments(plan, {});
  check('E1 解码失败/空载荷进 failed，其余继续', res.saved === 2 && res.omitted === 2 && res.failed.length === 2 && res.stopped === false, JSON.stringify(res.failed));
  check('E1 dataUrl 失败 code=read-failed', deepEq(res.failed, [
    { conversationId: 'chat-e1', name: 'bad.png', reason: 'data URL 不是合法 base64', code: 'read-failed' },
    { conversationId: 'chat-e1', name: 'empty.png', reason: 'data URL 没有数据', code: 'read-failed' },
  ]), JSON.stringify(res.failed));
  check('E1 换行 base64 正常解码落盘', fs.readFileSync(path.join(dir, '02-good.png')).equals(PNG_BYTES) && fs.readFileSync(path.join(dir, '04-wrapped.png')).equals(PNG_BYTES));
  check('E1 失败条目不落盘', fs.readdirSync(dir).sort().join(',') === '02-good.png,04-wrapped.png', fs.readdirSync(dir).join(','));
  check('E1 失败也有占位行', deepEq(linesOf(plan, res.outcomes, 'chat-e1', 0), [
    '[附件未下载：bad.png（5 B）]',
    `[附件已保存：${path.join(dir, '02-good.png')}]`,
    '[附件未下载：empty.png（0 B）]',
    `[附件已保存：${path.join(dir, '04-wrapped.png')}]`,
  ]), JSON.stringify(linesOf(plan, res.outcomes, 'chat-e1', 0)));
  const e1Summary = attachmentSummary(plan, res.outcomes, { conversationId: 'chat-e1' });
  check('E1 summary 失败列表与 items', e1Summary.failed.length === 2 && e1Summary.mode === 'saved' && e1Summary.saved === 2 && e1Summary.omitted === 2 && deepEq(e1Summary.items[0], { name: 'bad.png', size: 5, status: 'failed', reason: 'data URL 不是合法 base64', code: 'read-failed' }), JSON.stringify(e1Summary.items[0]));

  // E2：写盘失败（目标目录被同名文件占住）→ failed + write-failed，不抛异常
  const ws2 = newWorkspace('ws-e2');
  const sidecar2 = path.join(ws2, '.dsh-imported');
  fs.mkdirSync(sidecar2, { recursive: true });
  fs.writeFileSync(path.join(sidecar2, 'session-e2'), '占位文件，阻止创建目录');
  const plan2 = planAttachments({
    conversations: [{ id: 'chat-e2', messages: [{ role: 'user', files: [{ name: 'a.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL }] }] }],
    sessionIds: ['session-e2'],
    workspacePath: ws2,
  });
  const res2 = await saveAttachments(plan2, {});
  check('E2 写盘失败收集为 failed(write-failed)', res2.saved === 0 && res2.omitted === 1 && res2.failed.length === 1 && res2.failed[0].name === 'a.png' && res2.failed[0].code === 'write-failed' && String(res2.failed[0].reason).startsWith('写入附件失败：'), JSON.stringify(res2.failed));
  check('E2 写盘失败给占位行', deepEq(linesOf(plan2, res2.outcomes, 'chat-e2', 0), ['[附件未下载：a.png（13 B）]']));
  check('E2 阻碍文件未被破坏', fs.statSync(path.join(sidecar2, 'session-e2')).isFile());

  // E3：官方条目但没给 readEntry → failed(read-failed)，不建目录
  const ws3 = newWorkspace('ws-e3');
  const plan3 = planAttachments({
    conversations: [
      {
        id: 'chat-e3',
        messages: [
          {
            role: 'user',
            files: [{ name: 'x.png', size: 5, mime: 'image/*', fileId: 'f-x', exportPath: 'chat_sessions/e3_files/f-x_x.png', isImage: true }],
          },
        ],
      },
    ],
    sessionIds: ['session-e3'],
    workspacePath: ws3,
  });
  const res3 = await saveAttachments(plan3, {});
  check('E3 缺 readEntry 记 failed 且不建目录', res3.saved === 0 && res3.failed.length === 1 && res3.failed[0].code === 'read-failed' && String(res3.failed[0].reason).includes('readEntry') && !fs.existsSync(path.join(ws3, '.dsh-imported')), JSON.stringify(res3.failed));
  check('E3 缺 readEntry 仍给占位行', deepEq(linesOf(plan3, res3.outcomes, 'chat-e3', 0), ['[附件未下载：x.png（5 B）]']));
}

// ---------------------------------------------------------------- F. 停止：shouldStop / AbortSignal / 读取中被中止
{
  // F1：shouldStop 在第一条写完后为真 → 剩余待落盘条目 skipped(stopped)，占位照常
  const ws = newWorkspace('ws-f1');
  const plan = planAttachments({
    conversations: [
      {
        id: 'chat-f1',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'one.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
              { name: 'meta.pdf', size: 10 },
              { name: 'two.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            ],
          },
        ],
      },
    ],
    sessionIds: ['session-f1'],
    workspacePath: ws,
  });
  const dir = path.join(ws, '.dsh-imported', 'session-f1');
  let stop = false;
  const progress = [];
  const res = await saveAttachments(plan, {
    shouldStop: () => stop,
    onProgress: (p) => {
      progress.push(p);
      if (progress.length === 1) stop = true;
    },
  });
  check('F1 shouldStop：已写 1 个后停止并补齐剩余状态', res.stopped === true && res.saved === 1 && res.omitted === 2 && res.failed.length === 0 && progress.length === 1, JSON.stringify({ stopped: res.stopped, saved: res.saved, omitted: res.omitted, progress: progress.length }));
  check('F1 剩余 outcome：placeholder / skipped(stopped)', deepEq(res.outcomes.get('chat-f1:0:0'), { status: 'saved', path: path.join(dir, '01-one.png') }) && deepEq(res.outcomes.get('chat-f1:0:1'), { status: 'placeholder' }) && deepEq(res.outcomes.get('chat-f1:0:2'), { status: 'skipped', reason: 'stopped' }), JSON.stringify([...res.outcomes]));
  check('F1 停止后不再写文件', fs.readdirSync(dir).join(',') === '01-one.png' && !fs.existsSync(path.join(dir, '02-two.png')), fs.readdirSync(dir).join(','));
  check('F1 未落盘条目给占位行', deepEq(linesOf(plan, res.outcomes, 'chat-f1', 0), [
    `[附件已保存：${path.join(dir, '01-one.png')}]`,
    '[附件未下载：meta.pdf（10 B）]',
    '[附件未下载：two.png（13 B）]',
  ]), JSON.stringify(linesOf(plan, res.outcomes, 'chat-f1', 0)));

  // F2：AbortSignal 触发（onProgress 里 abort）→ 与 shouldStop 同样停止
  const ws2 = newWorkspace('ws-f2');
  const plan2 = planAttachments({
    conversations: [
      {
        id: 'chat-f2',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'a.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
              { name: 'b.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            ],
          },
        ],
      },
    ],
    sessionIds: ['session-f2'],
    workspacePath: ws2,
  });
  const ac = new AbortController();
  const res2 = await saveAttachments(plan2, {
    signal: ac.signal,
    onProgress: () => ac.abort(),
  });
  check('F2 AbortSignal：写 1 个后停止', res2.stopped === true && res2.saved === 1 && res2.omitted === 1 && deepEq(res2.outcomes.get('chat-f2:0:1'), { status: 'skipped', reason: 'stopped' }), JSON.stringify({ stopped: res2.stopped, saved: res2.saved, outcomes: [...res2.outcomes] }));

  // F3：开始前已 abort → 什么都不写、不建目录
  const ws3 = newWorkspace('ws-f3');
  const plan3 = planAttachments({
    conversations: [{ id: 'chat-f3', messages: [{ role: 'user', files: [{ name: 'a.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL }] }] }],
    sessionIds: ['session-f3'],
    workspacePath: ws3,
  });
  const ac3 = new AbortController();
  ac3.abort();
  const res3 = await saveAttachments(plan3, { signal: ac3.signal });
  check('F3 已 abort：saved=0/omitted=1/stopped=true，不建目录', res3.stopped === true && res3.saved === 0 && res3.omitted === 1 && !fs.existsSync(path.join(ws3, '.dsh-imported')), JSON.stringify({ stopped: res3.stopped, saved: res3.saved }));

  // F4：readEntry 期间 abort 抛错 → 不算 failed，当前及剩余条目 skipped(stopped)
  const ws4 = newWorkspace('ws-f4');
  const plan4 = planAttachments({
    conversations: [
      {
        id: 'chat-f4',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'a.png', size: 5, mime: 'image/*', fileId: 'f-a', exportPath: 'chat_sessions/f4_files/f-a_a.png', isImage: true },
              { name: 'b.png', size: 5, mime: 'image/*', fileId: 'f-b', exportPath: 'chat_sessions/f4_files/f-b_b.png', isImage: true },
            ],
          },
        ],
      },
    ],
    sessionIds: ['session-f4'],
    workspacePath: ws4,
  });
  const ac4 = new AbortController();
  let reads = 0;
  const res4 = await saveAttachments(plan4, {
    signal: ac4.signal,
    readEntry: () => {
      reads += 1;
      ac4.abort();
      throw new Error('aborted during read');
    },
  });
  check('F4 读取中被中止：不算失败，不落盘，不建目录', res4.stopped === true && res4.saved === 0 && res4.failed.length === 0 && reads === 1 && deepEq(res4.outcomes.get('chat-f4:0:0'), { status: 'skipped', reason: 'stopped' }) && deepEq(res4.outcomes.get('chat-f4:0:1'), { status: 'skipped', reason: 'stopped' }) && !fs.existsSync(path.join(ws4, '.dsh-imported')), JSON.stringify({ stopped: res4.stopped, failed: res4.failed, reads }));
}

// ---------------------------------------------------------------- G. --text-only：只记名字/大小，不读不写、无正文行
{
  const ws = newWorkspace('ws-g');
  const conversations = [
    {
      id: 'chat-t',
      messages: [
        {
          role: 'user',
          files: [
            { name: 'shot.png', mime: 'image/png', size: PNG_BYTES.length, dataUrl: PNG_DATA_URL },
            { name: 'doc.pdf', size: 100, url: 'https://x.test/doc.pdf' },
            { name: 'meta.txt', size: 20 },
            { name: 'image', mime: 'binary/octet-stream', size: 50, url: 'https://x.test/i' },
            { name: 'photo.jpg', size: 30, mime: 'image/*', fileId: 'f1', exportPath: 'chat_sessions/t_files/f1_photo.jpg', isImage: true },
          ],
        },
      ],
    },
  ];
  const plan = planAttachments({ conversations, sessionIds: ['session-t'], workspacePath: ws, textOnly: true });
  check('G text-only plan：全部 skip(text-only)，不分配目标', plan.textOnly === true && deepEq(plan.counts, { total: 5, save: 0, placeholder: 0, skip: 5 }) && plan.items.every((i) => i.action === 'skip' && i.skipReason === 'text-only' && i.targetAbs === null && i.targetRel === null), JSON.stringify(plan.counts));
  check('G text-only：图标不过滤、来源仍保留、名字/大小保留', deepEq(plan.items.map((i) => i.source), ['data-url', 'url-only', 'metadata-only', 'url-only', 'official-entry']) && deepEq(plan.items.map((i) => i.name), ['shot.png', 'doc.pdf', 'meta.txt', 'image', 'photo.jpg']) && deepEq(plan.items.map((i) => i.size), [13, 100, 20, 50, 30]) && plan.items.every((i) => !Object.hasOwn(i, 'dataUrl') && !Object.hasOwn(i, 'exportPath') && !Object.hasOwn(i, 'url')), JSON.stringify(plan.items));

  let readCalled = false;
  const res = await saveAttachments(plan, {
    readEntry: () => {
      readCalled = true;
      throw new Error('text-only 不应读取 ZIP 条目');
    },
  });
  check('G text-only 不读入口、不写文件、不建目录', readCalled === false && res.saved === 0 && res.omitted === 5 && res.failed.length === 0 && res.textOnly === true && !fs.existsSync(path.join(ws, '.dsh-imported')), JSON.stringify({ readCalled, saved: res.saved, omitted: res.omitted }));
  check('G text-only outcomes 全部 skipped(text-only)', [...res.outcomes.values()].every((o) => o.status === 'skipped' && o.reason === 'text-only'));
  check('G text-only 正文无附件行', linesOf(plan, res.outcomes, 'chat-t', 0).length === 0);

  const summary = attachmentSummary(plan, res.outcomes);
  check('G summary=text-only（名字/大小/无 file）', summary.mode === 'text-only' && summary.saved === 0 && summary.omitted === 5 && summary.failed.length === 0 && summary.items.length === 5 && deepEq(summary.items[0], { conversationId: 'chat-t', name: 'shot.png', size: 13, status: 'text-only' }) && summary.items.every((i) => i.status === 'text-only' && !Object.hasOwn(i, 'file')), JSON.stringify(summary));
  const scoped = attachmentSummary(plan, res.outcomes, { conversationId: 'chat-t' });
  check('G scoped summary=text-only（manifest 形状）', scoped.mode === 'text-only' && scoped.saved === 0 && scoped.omitted === 5 && deepEq(scoped.items[0], { name: 'shot.png', size: 13, status: 'text-only' }) && scoped.items.every((i) => !Object.hasOwn(i, 'conversationId')), JSON.stringify(scoped.items[0]));
  check('G outcomes 缺失也按 text-only 汇总', deepEq(attachmentSummary(plan, null), summary));

  // G2：text-only + omitted 额外条目（被截断前缀的附件）也计入 N
  const plan2 = planAttachments({
    conversations: [conversations[0]],
    sessionIds: ['session-t'],
    workspacePath: ws,
    textOnly: true,
    omitted: [{ conversationId: 'chat-t', name: 'old.png', size: 77 }],
  });
  const res2 = await saveAttachments(plan2, {});
  check('G2 text-only 含 omitted 额外条目', deepEq(plan2.counts, { total: 6, save: 0, placeholder: 0, skip: 6 }) && plan2.items[5].action === 'skip' && plan2.items[5].skipReason === 'text-only' && res2.omitted === 6 && !fs.existsSync(path.join(ws, '.dsh-imported')), JSON.stringify(plan2.counts));
  const summary2 = attachmentSummary(plan2, res2.outcomes);
  check('G2 text-only summary 计入 old.png', summary2.omitted === 6 && deepEq(summary2.items[5], { conversationId: 'chat-t', name: 'old.png', size: 77, status: 'text-only' }), JSON.stringify(summary2.items[5]));
}

// ---------------------------------------------------------------- H. dry-run：只跑 Phase A，不读不写
{
  const ws = newWorkspace('ws-h');
  const plan = planAttachments({
    conversations: [
      {
        id: 'chat-h',
        messages: [
          {
            role: 'user',
            files: [
              { name: 'shot.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
              { name: 'doc.pdf', size: 100, url: 'https://x.test/doc.pdf' },
              { name: 'image', mime: 'binary/octet-stream', size: 50, url: 'https://x.test/i' },
            ],
          },
        ],
      },
    ],
    sessionIds: ['session-h'],
    workspacePath: ws,
  });
  let readCalled = false;
  const res = await saveAttachments(plan, {
    dryRun: true,
    readEntry: () => {
      readCalled = true;
      return Buffer.from([1]);
    },
  });
  check('H dry-run 不读不写不建目录', readCalled === false && res.saved === 0 && res.omitted === 3 && res.failed.length === 0 && res.dryRun === true && res.stopped === false && !fs.existsSync(path.join(ws, '.dsh-imported')), JSON.stringify({ readCalled, saved: res.saved, omitted: res.omitted }));
  check('H dry-run outcomes：save→skipped(dry-run)、placeholder、icon skipped', deepEq(res.outcomes.get('chat-h:0:0'), { status: 'skipped', reason: 'dry-run' }) && deepEq(res.outcomes.get('chat-h:0:1'), { status: 'placeholder' }) && deepEq(res.outcomes.get('chat-h:0:2'), { status: 'skipped', reason: 'icon' }), JSON.stringify([...res.outcomes]));
  const lines = linesOf(plan, res.outcomes, 'chat-h', 0);
  check('H dry-run 不给「已保存」行，只给占位行', lines.length === 2 && lines.every((l) => l.startsWith('[附件未下载：')) && lines[0] === '[附件未下载：shot.png（13 B）]' && lines[1] === '[附件未下载：doc.pdf（100 B） 原链接：https://x.test/doc.pdf]', JSON.stringify(lines));
  const summary = attachmentSummary(plan, res.outcomes);
  check('H dry-run summary 不虚报 saved', summary.mode === 'metadata' && summary.saved === 0 && summary.omitted === 3 && deepEq(summary.items.map((i) => i.status), ['skipped', 'placeholder', 'skipped']), JSON.stringify(summary));
  check('H outcomes 缺失与 dry-run outcomes 汇总一致', deepEq(attachmentSummary(plan, null), summary));

  // H2：dry-run 官方条目也不读 ZIP、不建目录
  const plan2 = planAttachments({
    conversations: [
      {
        id: 'chat-h2',
        messages: [
          {
            role: 'user',
            files: [{ name: 'x.png', size: 5, mime: 'image/*', fileId: 'f-x', exportPath: 'chat_sessions/h2_files/f-x_x.png', isImage: true }],
          },
        ],
      },
    ],
    sessionIds: ['session-h2'],
    workspacePath: ws,
  });
  let readCalled2 = false;
  const res2 = await saveAttachments(plan2, {
    dryRun: true,
    readEntry: () => {
      readCalled2 = true;
      return null;
    },
  });
  check('H2 dry-run 官方条目不读 ZIP、不建目录', readCalled2 === false && res2.saved === 0 && res2.omitted === 1 && res2.failed.length === 0 && !fs.existsSync(path.join(ws, '.dsh-imported')), JSON.stringify({ readCalled2, saved: res2.saved }));
  check('H2 dry-run 官方条目给占位行', deepEq(linesOf(plan2, res2.outcomes, 'chat-h2', 0), ['[附件未下载：x.png（5 B）]']));
}

// ---------------------------------------------------------------- I. 命名规则：清洗/截断/MIME 映射/dataUrl MIME 覆盖/防穿越
{
  const ws = newWorkspace('ws-i');
  const pdfDataUrl = `data:application/pdf;base64,${Buffer.from('%PDF').toString('base64')}`;
  const jpegDataUrl = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64')}`;
  const longName = `${'x'.repeat(80)}.png`;
  const conversations = [
    {
      id: 'chat-i',
      messages: [
        {
          role: 'user',
          files: [
            { name: '我的 截图(1).png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            { name: '../../evil.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            { name: 'report', mime: 'application/pdf', size: 4, dataUrl: pdfDataUrl },
            { name: 'photo.png', mime: 'image/png', size: 4, dataUrl: jpegDataUrl },
          ],
        },
        {
          role: 'user',
          files: [
            { mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            { mime: 'text/plain', size: 5 },
          ],
        },
        {
          role: 'user',
          files: [{ name: longName, mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL }],
        },
      ],
    },
  ];
  const plan = planAttachments({ conversations, sessionIds: ['session-i'], workspacePath: ws });
  const sidecar = path.join(ws, '.dsh-imported');
  const dir = path.join(sidecar, 'session-i');
  const saveNames = plan.items.filter((i) => i.action === 'save').map((i) => i.targetRel.slice('session-i/'.length));
  const res = await saveAttachments(plan, {});

  check('I base 清洗（中文/空格/括号）', saveNames[0] === '01-我的_截图_1_.png', saveNames[0]);
  check('I 路径穿越被压平到旁挂目录内', saveNames[1] === '02-.._.._evil.png' && plan.items[1].targetAbs === path.join(dir, '02-.._.._evil.png') && !saveNames[1].split('/').includes('..'), `${saveNames[1]} @ ${plan.items[1].targetAbs}`);
  check('I MIME 映射补扩展名（report → .pdf）', saveNames[2] === '03-report.pdf', saveNames[2]);
  check('I dataUrl MIME 覆盖文件名后缀（photo.png + image/jpeg → .jpg）', saveNames[3] === '04-photo.jpg', saveNames[3]);
  const lines1 = linesOf(plan, res.outcomes, 'chat-i', 1);
  check('I 无名条目 name=附件、base 回退 attachment-1 且 dataUrl 保存', plan.items[4].name === '附件' && saveNames[4] === '05-attachment-1.png' && lines1.length === 2 && lines1[0] === `[附件已保存：${plan.items[4].targetAbs}]`, `${plan.items[4].name} / ${saveNames[4]} / ${JSON.stringify(lines1)}`);
  check('I 无名元数据占位行', lines1[1] === '[附件未下载：附件（5 B）]', JSON.stringify(lines1));
  check('I 长 base 截到 60 字', saveNames[5] === `06-${'x'.repeat(60)}.png`, saveNames[5]);
  check('I 所有保存条目都在同一会话目录内', plan.items.filter((i) => i.action === 'save').every((i) => path.dirname(i.targetAbs) === dir && i.targetRel.startsWith('session-i/') && !i.targetRel.split('/').includes('..')), JSON.stringify(plan.items.filter((i) => i.action === 'save').map((i) => i.targetAbs)));

  const savedFiles = fs.readdirSync(dir).sort();
  check('I 落盘文件与预期一致，穿越未逃出目录', savedFiles.length === 6 && savedFiles.every((n) => n.match(/^0[1-6]-/)) && !fs.existsSync(path.join(dir, 'evil.png')) && !fs.existsSync(path.join(ws, 'evil.png')) && !fs.existsSync(path.join(sidecar, 'evil.png')), savedFiles.join(','));
  check('I 写入字节正确（png/pdf/jpeg）', fs.readFileSync(plan.items[0].targetAbs).equals(PNG_BYTES) && fs.readFileSync(plan.items[2].targetAbs).equals(Buffer.from('%PDF')) && fs.readFileSync(plan.items[3].targetAbs).equals(Buffer.from([0xff, 0xd8, 0xff, 0xe0])));
}

// ---------------------------------------------------------------- J. 多会话汇总 / 会话内序号独立 / Map 形式 sessionIds / omitted 额外条目
{
  const ws = newWorkspace('ws-j');
  const external = path.join(root, 'external-sidecar');
  const conversations = [
    {
      id: 'chat-a',
      messages: [
        {
          role: 'user',
          files: [
            { name: 'a.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            { name: 'a-note.pdf', size: 10, url: 'https://x.test/a-note.pdf' },
          ],
        },
      ],
    },
    {
      id: 'chat-b',
      messages: [
        {
          role: 'user',
          files: [
            { name: 'b.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL },
            { name: 'b-meta.txt', size: 20 },
          ],
        },
      ],
    },
    { id: 'chat-c', messages: [{ role: 'user', files: [{ name: 'c.txt', size: 3, url: 'https://x.test/c.txt' }] }] },
  ];
  const sessionIds = ['session-a', 'session-b', 'session-c'];
  const plan = planAttachments({ conversations, sessionIds, workspacePath: ws, sidecarRoot: external });
  check('J 覆盖 sidecarRoot 后不写默认目录', plan.sidecarRoot === path.resolve(external) && plan.items[0].targetRel === 'session-a/01-a.png' && plan.items[2].targetRel === 'session-b/01-b.png', JSON.stringify(plan.items.map((i) => i.targetRel)));
  check('J counts', deepEq(plan.counts, { total: 5, save: 2, placeholder: 3, skip: 0 }), JSON.stringify(plan.counts));
  check('J sessionIds 用 Map 形式结果一致', deepEq(planAttachments({
    conversations,
    sessionIds: new Map([['chat-a', 'session-a'], ['chat-b', 'session-b'], ['chat-c', 'session-c']]),
    workspacePath: ws,
    sidecarRoot: external,
  }).items, plan.items));

  const res = await saveAttachments(plan, {});
  check('J 两个会话各自从 01 开始编号并落盘', res.saved === 2 && res.omitted === 3 && fs.readFileSync(path.join(external, 'session-a', '01-a.png')).equals(PNG_BYTES) && fs.readFileSync(path.join(external, 'session-b', '01-b.png')).equals(PNG_BYTES) && !fs.existsSync(path.join(ws, '.dsh-imported')), JSON.stringify({ saved: res.saved, omitted: res.omitted }));

  const global = attachmentSummary(plan, res.outcomes);
  check('J global summary（跨会话）', global.mode === 'saved' && global.saved === 2 && global.omitted === 3 && global.failed.length === 0 && deepEq(global.items.map((i) => i.status), ['saved', 'placeholder', 'saved', 'placeholder', 'placeholder']) && global.items.every((i) => i.conversationId), JSON.stringify(global.items.map((i) => i.status)));
  const scopedA = attachmentSummary(plan, res.outcomes, { conversationId: 'chat-a' });
  const scopedB = attachmentSummary(plan, res.outcomes, { conversationId: 'chat-b' });
  const scopedC = attachmentSummary(plan, res.outcomes, { conversationId: 'chat-c' });
  check('J scoped chat-a', scopedA.mode === 'saved' && scopedA.saved === 1 && scopedA.omitted === 1 && deepEq(scopedA.items, [{ name: 'a.png', size: 13, status: 'saved', file: '01-a.png' }, { name: 'a-note.pdf', size: 10, status: 'placeholder' }]), JSON.stringify(scopedA));
  check('J scoped chat-b', scopedB.mode === 'saved' && scopedB.saved === 1 && scopedB.omitted === 1 && deepEq(scopedB.items[1], { name: 'b-meta.txt', size: 20, status: 'placeholder' }), JSON.stringify(scopedB.items));
  check('J scoped chat-c=metadata', scopedC.mode === 'metadata' && scopedC.saved === 0 && scopedC.omitted === 1 && deepEq(scopedC.items, [{ name: 'c.txt', size: 3, status: 'placeholder' }]) && deepEq(scopedC.failed, []), JSON.stringify(scopedC));

  // J2：omitted 额外条目（被截断前缀里的附件）只记名字/大小/计数，不落盘、不进正文行
  const plan2 = planAttachments({
    conversations: [{ ...conversations[0], messages: [conversations[0].messages[0]] }],
    sessionIds: ['session-a2'],
    workspacePath: ws,
    omitted: [{ conversationId: 'chat-a', name: 'trimmed.png', size: 42 }],
  });
  check('J2 omitted 条目形状（skip/not-kept，无 target）', deepEq(plan2.counts, { total: 3, save: 1, placeholder: 1, skip: 1 }) && deepEq(plan2.items[2], {
    key: 'chat-a:omitted:0',
    conversationId: 'chat-a',
    messageIndex: null,
    fileIndex: null,
    sessionId: 'session-a2',
    name: 'trimmed.png',
    size: 42,
    mime: null,
    source: 'metadata-only',
    targetRel: null,
    targetAbs: null,
    action: 'skip',
    skipReason: 'not-kept',
  }), JSON.stringify(plan2.items[2]));
  const res2 = await saveAttachments(plan2, {});
  check('J2 omitted 不进正文、不落盘', res2.saved === 1 && res2.omitted === 2 && deepEq(res2.outcomes.get('chat-a:omitted:0'), { status: 'skipped', reason: 'not-kept' }) && deepEq(linesOf(plan2, res2.outcomes, 'chat-a', 0), [`[附件已保存：${path.join(ws, '.dsh-imported', 'session-a2', '01-a.png')}]`, '[附件未下载：a-note.pdf（10 B） 原链接：https://x.test/a-note.pdf]']), JSON.stringify(linesOf(plan2, res2.outcomes, 'chat-a', 0)));
  const summary2 = attachmentSummary(plan2, res2.outcomes, { conversationId: 'chat-a' });
  check('J2 manifest 汇总记录被省略的名字/计数', summary2.mode === 'saved' && summary2.saved === 1 && summary2.omitted === 2 && summary2.failed.length === 0 && deepEq(summary2.items.map((i) => i.name), ['a.png', 'a-note.pdf', 'trimmed.png']) && deepEq(summary2.items.map((i) => i.status), ['saved', 'placeholder', 'skipped']), JSON.stringify(summary2));
}

// ---------------------------------------------------------------- K. 参数校验与边界
{
  let errNoWs = null;
  try {
    planAttachments({ conversations: [], sessionIds: [] });
  } catch (error) {
    errNoWs = error;
  }
  check('K 缺 workspacePath 与 sidecarRoot 时报错', errNoWs instanceof Error && String(errNoWs.message).includes('workspacePath'), String(errNoWs?.message));

  let errNoSession = null;
  try {
    planAttachments({
      conversations: [{ id: 'no-sess', messages: [{ role: 'user', files: [{ name: 'x.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL }] }] }],
      sessionIds: [null],
      workspacePath: path.join(root, 'ws-k'),
    });
  } catch (error) {
    errNoSession = error;
  }
  check('K 待落盘附件缺 sessionId 时报错', errNoSession instanceof Error && String(errNoSession.message).includes('sessionId'), String(errNoSession?.message));

  // 空对话 / 无附件：空计划，summary 为空，不建目录
  const emptyPlan = planAttachments({ conversations: [{ id: 'empty', messages: [{ role: 'user', content: 'hi' }] }], sessionIds: ['session-empty'], workspacePath: path.join(root, 'ws-k2') });
  const emptyRes = await saveAttachments(emptyPlan, {});
  check('K 无附件：空计数/summary/不建目录', deepEq(emptyPlan.counts, { total: 0, save: 0, placeholder: 0, skip: 0 }) && emptyRes.saved === 0 && emptyRes.omitted === 0 && emptyRes.failed.length === 0 && deepEq(attachmentSummary(emptyPlan, emptyRes.outcomes), { mode: 'metadata', saved: 0, omitted: 0, failed: [], items: [] }) && !fs.existsSync(path.join(root, 'ws-k2', '.dsh-imported')), JSON.stringify(emptyPlan.counts));

  // saveAttachments 未给 plan / outcomes 缺失时也稳健
  const bare = await saveAttachments(undefined, {});
  check('K saveAttachments(undefined) 稳健', bare.saved === 0 && bare.omitted === 0 && bare.outcomes instanceof Map && bare.failed.length === 0);
  check('K attachmentLinesForMessage(text-only) 恒为空', linesOf({ textOnly: true, items: [{ key: 'a:0:0', conversationId: 'a', messageIndex: 0, action: 'save', targetAbs: '/x' }] }, new Map(), 'a', 0).length === 0);

  // 非对象 files 条目被忽略，不影响其它条目序号
  const planSkip = planAttachments({
    conversations: [{ id: 'weird', messages: [{ role: 'user', files: [null, 'str', { name: 'ok.png', mime: 'image/png', size: 13, dataUrl: PNG_DATA_URL }] }] }],
    sessionIds: ['session-weird'],
    workspacePath: path.join(root, 'ws-k3'),
  });
  check('K 非对象 files 条目被忽略', planSkip.items.length === 1 && planSkip.items[0].key === 'weird:0:2' && planSkip.items[0].targetRel === 'session-weird/01-ok.png', JSON.stringify(planSkip.items.map((i) => i.key)));
}

fs.rmSync(root, { recursive: true, force: true });

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail && !item.ok ? ` (${item.detail})` : ''}`);
}
const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log(`\n全部通过（${checks.length} 项）`);
