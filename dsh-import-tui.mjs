#!/usr/bin/env node
/**
 * 导入 TUI：选文件 → 预览 → 选对话（可搜索筛选）→ 选分支 → 选工作区 → 确认 → 导入。
 *
 * 用法：
 *   dsh-import-tui                  （npm 全局安装后，推荐）
 *   dsh-import --tui                （等价；不必记两个命令）
 *   node dsh-import-tui.mjs         （源码运行）
 *
 * 0.6 起：
 *   - 支持扩展导出 JSON（dsh-deepseek-*.json）与官方导出 ZIP（deepseek_data-*.zip）；
 *   - 列表显示 [已导入] 标记与成本估算（估算只是上下文成本参考，导入本身不调用模型）；
 *   - 多选提示支持 /关键词 或 s:关键词 筛选（all = 当前筛选结果；/ 清空）；
 *   - 选中已导入的对话会额外确认一次，确认后按「允许重复导入」新建会话；
 *   - 单条官方 ZIP 有多个分支时可选分支（回车 = 当前分支）；
 *   - 导入中 Ctrl+C 走三选项：1=继续 2=保留已完成部分并停止 3=停止并丢弃。
 *
 * 设置（下载目录 / 语言）写在 import.config.json，与 dsh-import.mjs 共用；
 * 扩展的「保存子目录」也是同一个约定：<下载目录>/<子目录>/dsh-deepseek-*.json
 *
 * 给 AI / 程序调用请用 dsh-import.mjs（--json / --dry-run / --workspace / --dir）。
 */

import fs from 'node:fs';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import path from 'node:path';
import { listExports, peekExport, getWorkspaces, runImport, getConfig, saveConfig } from './dsh-import.mjs';
import { formatImportError } from './import-errors.mjs';
import { parseSelection } from './selection.mjs';
import {
  buildPickerModel,
  filterPickerItems,
  branchChoicesFor,
  resolveBranchChoice,
  pickerImportArgs,
} from './picker-model.mjs';
import { estimateImport, formatEstimate } from './estimate.mjs';

const rl = readline.createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY === true });

// 自己排队读行：一次性灌入多行（管道 / 粘贴）时不会丢
const pendingLines = [];
const waiting = [];
let inputClosed = false;

// 停止（导入期间 SIGINT）状态
let importing = false;
let stopRequested = false;
let stopAnswering = false;
let sigintCount = 0;
let lastProgressPhase = null;

rl.on('line', (text) => {
  if (waiting.length) waiting.shift()(text);
  else pendingLines.push(text);
});
rl.on('close', () => {
  inputClosed = true;
  // 交互终端里 Ctrl+D（EOF）也视作停止请求；管道 / 测试输入在导入开始前就 EOF，不能触发。
  if (importing && stdin.isTTY === true) stopRequested = true;
  while (waiting.length) waiting.shift()(null);
});

function readLine() {
  if (pendingLines.length) return Promise.resolve(pendingLines.shift());
  if (inputClosed) return Promise.resolve(null);
  return new Promise((resolve) => waiting.push(resolve));
}

async function ask(question) {
  stdout.write(question);
  const answer = await readLine();
  if (answer === null) {
    stdout.write('\n');
    return '';
  }
  return answer.trim();
}

// ---------------------------------------------------------------- 文案

const TEXT = {
  zh: {
    title: 'DeepSeek → DSH 导入',
    sub: '选择文件 → 预览对话 → 选工作区 → 导入',
    recent: '最近的导出文件',
    pickFile: '选择序号（回车=1），或输入文件路径，s=设置：',
    noExports: '下载目录里没有 dsh-deepseek-*.json 或官方导出 *.zip',
    preview: '预览',
    pickConvs: '要导入哪些？（all / 1,3 / 1-2；直接回车取消）：',
    nonePicked: '没有选中任何对话',
    noConvs: '这个文件里没有对话',
    pickWs: '导入到哪个工作区',
    wsIndex: '序号（回车=1）：',
    noWs: 'workspace.json 里没有工作区，请先在 DSH 里打开一个目录',
    aboutImport: '即将导入',
    to: '到',
    confirm: '确认导入？(Y/n)：',
    canceled: '已取消',
    done: (ws) => `完成。重启 DeepSeek Harness 后可在「${ws}」里看到。`,
    settings: '设置',
    dirPrompt: (dir) => `下载目录（当前：${dir || '未设置'}，回车不改）：`,
    langPrompt: '语言 1=中文 2=English（回车不改）：',
    saved: '已保存',
    thinkingN: (n) => `思考 ${n}`,
    attachN: (n) => `附件 ${n}`,
    head: (m, c) => `${m} 条 · ${c} 字`,
    branchTitle: '从哪条消息开始导入？',
    branchHint: (n) => `直接回车 = 从头开始（共 ${n} 条用户消息）`,
    branchPrompt: '输入关键词全文匹配（回车跳过）：',
    branchNoMatch: '没有匹配的消息，改为从头导入',
    branchPick: (n) => `选择序号（回车=1，共 ${n} 条匹配）：`,
    branchChosen: (n) => `已选第 ${n} 条作为分支起点`,
    dupMark: (n) => `（另有 ${n - 1} 份相同导出）`,
    firstAsk: '首问：',
    lastAnswer: '末答：',
    // 0.6 新增
    searchHint: '搜索：/关键词 或 s:关键词；/ 清空（all = 当前筛选结果）',
    filterState: (shown, total, q) => `筛选「${q}」：${shown} / ${total} 条`,
    filterCleared: '已清空筛选',
    noMatch: '（没有匹配的对话）',
    importedTag: '[已导入]',
    importedInfo: (where, when) => `已导入${where ? `：${where}` : ''}${when ? ` · ${when}` : ''}`,
    branchN: (n) => `分支 ${n}`,
    estimateShort: (est) => `≈ ${formatInt(est.tokens)} tokens · 约 ${money(est)}`,
    estimateTotal: (label) => `估算：${label}`,
    estimateUnavailable: '估算不可用',
    archiveNote: '完整存档（manifest.json / memory.md / 附件）自动生成；导入不调用模型生成摘要。',
    dupConfirm: '已选中已导入的对话，重复导入会新建会话；继续？(y/N)：',
    dupDeclined: '未确认重复导入，已取消',
    zipBranchTitle: '选择要导入的分支',
    zipBranchHint: (n) => `共 ${n} 个分支；直接回车 = 当前分支（current）`,
    branchTagCurrent: '当前',
    branchTagLatest: '最新',
    branchTagLongest: '最长',
    branchRow: (msgs, turns) => `${msgs} 条消息 / ${turns} 轮`,
    branchLeaf: (leafId) => `叶子 ${leafId}`,
    zipBranchPrompt: '输入序号（或 current / latest / longest / #叶子id；回车=当前）：',
    zipBranchChosenRule: (label, leafId, msgs) => `已选分支：${label}（叶子 ${leafId}，${msgs} 条消息）`,
    zipBranchChosenLeaf: (leafId, msgs) => `已选分支：叶子 ${leafId}（${msgs} 条消息）`,
    zipBranchInvalid: (raw) => `无法识别分支「${raw}」，请重新输入`,
    stopTitle: '收到停止请求',
    stopPrompt: '1=继续 2=保留已完成部分并停止 3=停止并丢弃（清掉本次已写入）：',
    stopSignal: '收到 Ctrl+C：将在安全点暂停（再按一次强制退出）…',
    stopInvalid: '请输入 1、2 或 3',
    outcomeStopped: (n) => `已停止：保留已完成部分（${n} 个会话）。`,
    outcomeDiscarded: (n) => `已停止：本次写入已丢弃并回滚（${n} 项）。`,
    outcomeAttachFailed: (n) => `注意：${n} 个附件未能保存（详见上方警告）。`,
    nothingImported: '没有导入任何会话。',
    progressPhase: (phase) => (phase === 'scan' ? '扫描对话…' : phase === 'attachments' ? '保存附件…' : phase === 'write' ? '写入会话…' : String(phase)),
  },
  en: {
    title: 'DeepSeek → DSH Import',
    sub: 'Pick a file → preview → pick workspace → import',
    recent: 'Recent exports',
    pickFile: 'Index (Enter=1), a file path, or s=settings: ',
    noExports: 'No dsh-deepseek-*.json or official *.zip in the download folder',
    preview: 'Preview',
    pickConvs: 'Which ones? (all / 1,3 / 1-2; Enter cancels): ',
    nonePicked: 'Nothing selected',
    noConvs: 'No conversations in this file',
    pickWs: 'Target workspace',
    wsIndex: 'Index (Enter=1): ',
    noWs: 'No workspace in workspace.json; open a folder in DSH first',
    aboutImport: 'About to import',
    to: 'to',
    confirm: 'Proceed? (Y/n): ',
    canceled: 'Cancelled',
    done: (ws) => `Done. Restart DeepSeek Harness to see it under "${ws}".`,
    settings: 'Settings',
    dirPrompt: (dir) => `Download folder (current: ${dir || 'unset'}, Enter to keep): `,
    langPrompt: 'Language 1=中文 2=English (Enter to keep): ',
    saved: 'Saved',
    thinkingN: (n) => `thinking ${n}`,
    attachN: (n) => `files ${n}`,
    head: (m, c) => `${m} msgs · ${c} chars`,
    branchTitle: 'Start from which message?',
    branchHint: (n) => `Enter = from the beginning (${n} user messages)`,
    branchPrompt: 'Keyword to match in messages (Enter to skip): ',
    branchNoMatch: 'No match; importing from the beginning',
    branchPick: (n) => `Index (Enter=1, ${n} matches): `,
    branchChosen: (n) => `Branch starts at message #${n}`,
    dupMark: (n) => `(${n - 1} duplicate exports)`,
    firstAsk: 'First ask: ',
    lastAnswer: 'Last answer: ',
    // new in 0.6
    searchHint: 'Search: /keyword or s:keyword; / clears (all = current filtered list)',
    filterState: (shown, total, q) => `Filter "${q}": ${shown} / ${total}`,
    filterCleared: 'Filter cleared',
    noMatch: '(no matching conversations)',
    importedTag: '[imported]',
    importedInfo: (where, when) => `Imported${where ? `: ${where}` : ''}${when ? ` · ${when}` : ''}`,
    branchN: (n) => `branches ${n}`,
    estimateShort: (est) => `≈ ${formatInt(est.tokens)} tokens · ~${money(est)}`,
    estimateTotal: (label) => `Estimate: ${label}`,
    estimateUnavailable: 'estimate unavailable',
    archiveNote: 'Full archive (manifest.json / memory.md / attachments) is written automatically; import does not call a model to summarize.',
    dupConfirm: 'Selected conversations were already imported; importing again creates new sessions. Continue? (y/N): ',
    dupDeclined: 'Duplicate import not confirmed; cancelled',
    zipBranchTitle: 'Pick a branch to import',
    zipBranchHint: (n) => `${n} branches; Enter = current branch`,
    branchTagCurrent: 'current',
    branchTagLatest: 'latest',
    branchTagLongest: 'longest',
    branchRow: (msgs, turns) => `${msgs} msgs / ${turns} turns`,
    branchLeaf: (leafId) => `leaf ${leafId}`,
    zipBranchPrompt: 'Index (or current / latest / longest / #leafId; Enter=current): ',
    zipBranchChosenRule: (label, leafId, msgs) => `Branch: ${label} (leaf ${leafId}, ${msgs} msgs)`,
    zipBranchChosenLeaf: (leafId, msgs) => `Branch: leaf ${leafId} (${msgs} msgs)`,
    zipBranchInvalid: (raw) => `Unknown branch "${raw}", try again`,
    stopTitle: 'Stop requested',
    stopPrompt: '1=continue 2=keep completed & stop 3=stop & discard (remove what this run wrote): ',
    stopSignal: 'Ctrl+C received: stopping at the next safe point (press again to force quit)…',
    stopInvalid: 'Please enter 1, 2 or 3',
    outcomeStopped: (n) => `Stopped: kept the completed part (${n} sessions).`,
    outcomeDiscarded: (n) => `Stopped: this run was discarded and rolled back (${n} items).`,
    outcomeAttachFailed: (n) => `Note: ${n} attachment(s) could not be saved (see warnings above).`,
    nothingImported: 'Nothing imported.',
    progressPhase: (phase) => (phase === 'scan' ? 'scanning conversations…' : phase === 'attachments' ? 'saving attachments…' : phase === 'write' ? 'writing sessions…' : String(phase)),
  },
};

let config = getConfig();
// 测试 / 脚本可用 DSH_IMPORT_LANG 固定语言，避免依赖仓库根目录（或用户目录）的 import.config.json。
let lang = (process.env.DSH_IMPORT_LANG || config.lang) === 'en' ? 'en' : 'zh';
const t = (key, ...args) => {
  const value = TEXT[lang][key] ?? TEXT.zh[key] ?? key;
  return typeof value === 'function' ? value(...args) : value;
};

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
};

function rule(char = '─', width = 64) {
  return char.repeat(width);
}

function banner() {
  console.log('');
  console.log(`${C.bold}┌${rule()}┐${C.reset}`);
  console.log(`${C.bold}│${C.reset}  ${t('title')}${' '.repeat(Math.max(0, 62 - t('title').length))}${C.bold}│${C.reset}`);
  console.log(`${C.bold}└${rule()}┘${C.reset}`);
  console.log(`${C.dim}  ${t('sub')}${C.reset}\n`);
}

function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fmtTime(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0';
}

function money(est) {
  const cost = Number(est?.cost);
  const amount = Number.isFinite(cost) ? cost.toFixed(4) : '0.0000';
  return est?.currency === 'USD' ? `$${amount}` : `¥${amount}`;
}

// ---------------------------------------------------------------- 设置

async function settingsMenu() {
  console.log(`\n${C.bold}${t('settings')}${C.reset}`);
  const dir = await ask(t('dirPrompt', config.downloadDir));
  if (dir) config = saveConfig({ downloadDir: path.resolve(dir.replace(/^["']|["']$/g, '')) });
  const which = await ask(t('langPrompt'));
  if (which === '1' || which === '2') {
    lang = which === '2' ? 'en' : 'zh';
    config = saveConfig({ lang });
  }
  console.log(`${C.green}${t('saved')}${C.reset}\n`);
}

// ---------------------------------------------------------------- 文件列表 / 建模辅助

function safeWorkspacePaths() {
  try {
    return getWorkspaces()
      .map((ws) => ws.path)
      .filter((value) => typeof value === 'string' && value);
  } catch {
    // workspace.json 缺失/损坏时不影响预览；只少了 .dsh-imported 回退标记的扫描路径
    return [];
  }
}

function estimateOptionsFromConfig() {
  const cfg = getConfig();
  const out = { thinking: false, textOnly: false };
  if (cfg.pricing) out.pricing = cfg.pricing;
  if (cfg.model) out.model = cfg.model;
  return out;
}

/**
 * 最近的导出文件（JSON + 官方 ZIP）。
 * 优先用 listExports()（0.6 已含 kind:'zip'）；若运行在旧版 dsh-import 上未包含 ZIP，则补扫配置的下载目录。
 */
function recentExports() {
  const byFile = new Map();
  try {
    for (const item of listExports()) {
      if (!item?.file) continue;
      const kind = item.kind || (/\.zip$/i.test(item.file) ? 'zip' : 'json');
      byFile.set(path.resolve(item.file), { ...item, kind });
    }
  } catch {
    /* listExports 失败时仍尝试补扫 */
  }
  try {
    const cfg = getConfig();
    const dirs = [];
    if (cfg.downloadDir) {
      dirs.push(cfg.downloadDir);
      if (cfg.subdir) dirs.push(path.join(cfg.downloadDir, cfg.subdir));
    }
    for (const dir of dirs) {
      let names = [];
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/\.zip$/i.test(name)) continue;
        const full = path.resolve(path.join(dir, name));
        if (byFile.has(full)) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.isFile()) byFile.set(full, { file: full, size: stat.size, mtime: stat.mtimeMs, kind: 'zip' });
        } catch {
          /* 跳过 */
        }
      }
    }
  } catch {
    /* 忽略补扫失败 */
  }
  return [...byFile.values()].sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
}

// ---------------------------------------------------------------- 步骤

async function chooseFile() {
  const exports = recentExports().slice(0, 12);
  if (exports.length) {
    console.log(`${C.bold}${t('recent')}${C.reset}`);
    exports.forEach((item, index) => {
      const kind = item.kind || (/\.zip$/i.test(item.file) ? 'zip' : 'json');
      const tag = kind === 'zip' ? ' · 官方 ZIP' : '';
      console.log(`  ${C.cyan}${String(index + 1).padStart(2)}${C.reset}  ${path.basename(item.file)}  ${C.dim}${fmtSize(item.size)} · ${fmtTime(item.mtime)}${tag}${C.reset}`);
    });
    console.log('');
  } else {
    console.log(`${C.yellow}${t('noExports')}${C.reset}\n`);
  }

  const answer = await ask(t('pickFile'));
  if (answer.toLowerCase() === 's') {
    await settingsMenu();
    return chooseFile();
  }
  if (!answer) {
    if (!exports.length) return null;
    return exports[0].file;
  }
  const index = Number(answer);
  if (Number.isInteger(index) && index >= 1 && index <= exports.length) return exports[index - 1].file;
  return path.resolve(answer.replace(/^["']|["']$/g, ''));
}

/** 选一个分支点：在用户消息里全文匹配，多条时按时间顺序编号选（扩展 JSON 的既有流程） */
async function chooseBranch(item) {
  const messages = item.messageList || item.conversation?.messages || [];
  const users = messages.map((m, index) => ({ m, index })).filter((entry) => entry.m.role === 'user');
  if (users.length < 2) return null;

  console.log(`\n${C.bold}${t('branchTitle')}${C.reset}  ${C.dim}${t('branchHint', users.length)}${C.reset}`);
  const keyword = await ask(t('branchPrompt'));
  if (!keyword) return null;

  const needle = keyword.toLowerCase();
  const matches = users.filter((entry) => String(entry.m.content || '').toLowerCase().includes(needle));
  if (!matches.length) {
    console.log(`${C.yellow}${t('branchNoMatch')}${C.reset}`);
    return null;
  }

  matches.forEach((entry, i) => {
    const text = String(entry.m.content || '').replace(/\s+/g, ' ').slice(0, 60);
    console.log(`  ${C.cyan}${String(i + 1).padStart(2)}${C.reset}  #${entry.index + 1}  ${text}${text.length >= 60 ? '…' : ''}`);
  });

  const pick = await ask(`\n${t('branchPick', matches.length)}`);
  const chosen = Math.min(Math.max(Number(pick || '1') - 1, 0), matches.length - 1);
  const startIndex = matches[chosen].index;
  console.log(`${C.green}${t('branchChosen', startIndex + 1)}${C.reset}`);
  return startIndex;
}

/** 官方 ZIP 分支列表（单条、多分支时） */
async function chooseZipBranch(item) {
  const branches = branchChoicesFor(item);
  if (!Array.isArray(branches) || branches.length <= 1) return null;

  console.log(`\n${C.bold}${t('zipBranchTitle')}${C.reset}  ${C.dim}${t('zipBranchHint', branches.length)}${C.reset}`);
  branches.forEach((branch, index) => {
    const tags = [
      branch.isCurrent ? t('branchTagCurrent') : null,
      branch.isLatest ? t('branchTagLatest') : null,
      branch.isLongest ? t('branchTagLongest') : null,
    ].filter(Boolean);
    const preview = branch.lastUserPreview ? `  ${C.dim}${branch.lastUserPreview}${C.reset}` : '';
    const tagText = tags.length ? `${C.green}[${tags.join('/')}]${C.reset} ` : '';
    console.log(
      `  ${C.cyan}${String(index + 1).padStart(2)}${C.reset}  ${tagText}${t('branchRow', branch.messageCount, branch.turnCount)}  ${C.dim}${t('branchLeaf', branch.leafId)}${C.reset}${preview}`
    );
  });

  while (true) {
    const answer = await ask(`\n${t('zipBranchPrompt')}`);
    const choice = resolveBranchChoice(item, answer);
    if (choice.ok) {
      console.log(`${C.green}${describeZipBranch(item, choice)}${C.reset}`);
      return choice;
    }
    console.log(`${C.yellow}${t('zipBranchInvalid', answer)}${C.reset}`);
  }
}

function describeZipBranch(item, choice) {
  if (!choice) return '';
  const row = choice.row ?? null;
  const leafId = choice.leafId ?? row?.leafId ?? item.branchDefault ?? '-';
  const msgs = row?.messageCount ?? item.messageCount;
  if (choice.rule === 'current' || choice.branch === 'current') {
    return t('zipBranchChosenRule', t('branchTagCurrent'), leafId, msgs);
  }
  if (choice.branch === 'latest') return t('zipBranchChosenRule', t('branchTagLatest'), leafId, msgs);
  if (choice.branch === 'longest') return t('zipBranchChosenRule', t('branchTagLongest'), leafId, msgs);
  return t('zipBranchChosenLeaf', leafId, msgs);
}

function importedWhere(mark) {
  if (!mark) return '';
  if (typeof mark.workspacePath === 'string' && mark.workspacePath) return path.basename(mark.workspacePath) || mark.workspacePath;
  return mark.workspaceId || '';
}

function importedWhen(mark) {
  const ms = mark?.importedAt ? Date.parse(mark.importedAt) : NaN;
  return Number.isFinite(ms) ? fmtTime(ms) : '';
}

/** 多选提示里的搜索指令：/关键词、s:关键词（空关键词 = 清空筛选）；不是指令返回 null */
function parseFilterCommand(answer) {
  const text = String(answer ?? '').trim();
  if (text.startsWith('/')) return text.slice(1).trim();
  if (/^s:/i.test(text)) return text.slice(2).trim();
  return null;
}

function renderPreview(file, items, allItems, query) {
  const head = `${C.bold}${t('preview')}${C.reset}  ${C.dim}${path.basename(file)}${C.reset}`;
  const filterText = query ? `  ${C.yellow}${t('filterState', items.length, allItems.length, query)}${C.reset}` : '';
  console.log(`\n${head}${filterText}`);

  // 同一个对话在不同导出里可能重复出现：按 id 计数，标出来
  const idCount = new Map();
  for (const item of allItems) {
    if (item.conversationId === null || item.conversationId === undefined || item.conversationId === '') continue;
    const id = String(item.conversationId);
    idCount.set(id, (idCount.get(id) || 0) + 1);
  }

  items.forEach((item, index) => {
    if (item.error) {
      const label = item.conversationId ? `${item.title || item.conversationId}：` : '';
      console.log(`  ${C.red}${index + 1}. ${label}${item.error}${C.reset}`);
      return;
    }
    const extras = [
      item.thinking ? t('thinkingN', item.thinking) : null,
      item.attachments ? t('attachN', item.attachments) : null,
      Array.isArray(item.branches) && item.branches.length > 1 ? t('branchN', item.branches.length) : null,
      item.estimate ? t('estimateShort', item.estimate) : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const dup =
      item.conversationId !== null && item.conversationId !== undefined && idCount.get(String(item.conversationId)) > 1
        ? ` ${C.yellow}${t('dupMark', idCount.get(String(item.conversationId)))}${C.reset}`
        : '';
    const importedTag = item.imported ? `  ${C.yellow}${t('importedTag')}${C.reset}` : '';
    console.log(`  ${C.cyan}${String(index + 1).padStart(2)}${C.reset}  ${item.title}${dup}${importedTag}`);
    console.log(`      ${C.dim}${t('head', item.messageCount, item.characters)}${extras ? ' · ' + extras : ''}${C.reset}`);
    if (item.imported) {
      console.log(`      ${C.yellow}${t('importedInfo', importedWhere(item.imported), importedWhen(item.imported))}${C.reset}`);
    }
    if (item.firstUser) console.log(`      ${C.dim}${t('firstAsk')}${item.firstUser}${C.reset}`);
    if (item.lastAssistant) console.log(`      ${C.dim}${t('lastAnswer')}${item.lastAssistant}${C.reset}`);
  });
  if (!items.length) console.log(`  ${C.dim}${t('noMatch')}${C.reset}`);
  console.log(`  ${C.dim}${t('searchHint')}${C.reset}`);
}

/**
 * 预览 + 选对话。
 * 返回 { file, kind, items, allowDuplicate, model } 或 null（取消 / 空选 / 未确认重复导入）。
 */
async function chooseConversations(file) {
  const kind = /\.zip$/i.test(file) ? 'zip' : 'json';
  const workspacePaths = safeWorkspacePaths();
  const estimateOptions = estimateOptionsFromConfig();

  // JSON 预览沿用 peekExport（与 dsh-import 的解析/容错完全一致），交给 picker-model 统一建模；
  // ZIP 由 picker-model 直接读官方归档（不整包读入内存，转换/分支/估算都在里面完成）。
  let previews;
  if (kind === 'json') {
    try {
      previews = { [path.resolve(file)]: peekExport([file]) };
    } catch {
      previews = undefined;
    }
  }

  const model = buildPickerModel({
    files: [file],
    dshHome: process.env.DSH_HOME || undefined,
    workspacePaths,
    previews,
    estimateOptions,
  });
  for (const warning of model.warnings ?? []) console.error(`${C.yellow}${warning}${C.reset}`);
  if (!model.items.length) {
    console.log(`\n${C.red}${t('noConvs')}${C.reset}`);
    return null;
  }

  let query = '';
  while (true) {
    const filtered = filterPickerItems(model.items, query);
    renderPreview(file, filtered, model.items, query);
    const answer = await ask(`\n${t('pickConvs')}`);

    const filterCmd = parseFilterCommand(answer);
    if (filterCmd !== null) {
      query = filterCmd;
      if (!query) console.log(`${C.dim}${t('filterCleared')}${C.reset}`);
      continue;
    }

    const picked = parseSelection(answer, filtered.length);
    const selected = picked.map((i) => filtered[i - 1]).filter((item) => item && !item.error && item.readable !== false);
    if (!selected.length) {
      console.log(`${C.red}${t('nonePicked')}${C.reset}`);
      return null;
    }

    // 选中了已导入的对话：额外确认一次（旧测试夹具没有已导入标记 → 不出现这个提示）
    let allowDuplicate = false;
    const importedSelected = selected.filter((item) => item.imported);
    if (importedSelected.length) {
      for (const item of importedSelected) {
        console.log(`  ${C.yellow}${item.title} · ${t('importedInfo', importedWhere(item.imported), importedWhen(item.imported))}${C.reset}`);
      }
      const confirmDup = (await ask(`\n${t('dupConfirm')}`)).trim().toLowerCase();
      if (confirmDup === 'y' || confirmDup === 'yes') {
        allowDuplicate = true;
      } else {
        console.log(`${C.yellow}${t('dupDeclined')}${C.reset}`);
        return null;
      }
    }

    return { file, kind, items: selected, allowDuplicate, model };
  }
}

async function chooseWorkspace() {
  const workspaces = getWorkspaces();
  if (!workspaces.length) {
    console.log(`${C.red}${t('noWs')}${C.reset}`);
    return null;
  }
  console.log(`\n${C.bold}${t('pickWs')}${C.reset}`);
  workspaces.forEach((ws, index) => {
    console.log(`  ${C.cyan}${String(index + 1).padStart(2)}${C.reset}  ${ws.title}  ${C.dim}${ws.path} (${ws.sessionCount})${C.reset}`);
  });
  const answer = await ask(`\n${t('wsIndex')}`);
  const index = Math.min(Math.max(Number(answer || '1') - 1, 0), workspaces.length - 1);
  return workspaces[index];
}

// ---------------------------------------------------------------- 停止 / 进度 / 导入

function handleSigint() {
  if (!importing) return;
  sigintCount += 1;
  if (sigintCount >= 2) {
    // 第二次 Ctrl+C：恢复默认行为并强制退出
    process.removeListener('SIGINT', handleSigint);
    process.kill(process.pid, 'SIGINT');
    return;
  }
  stopRequested = true;
  stdout.write(`\n${C.yellow}${t('stopSignal')}${C.reset}\n`);
}

async function askStopChoice() {
  stopAnswering = true;
  try {
    while (true) {
      const answer = (await ask(`\n${C.yellow}${t('stopTitle')}${C.reset}\n${t('stopPrompt')}`)).trim();
      const text = answer.toLowerCase();
      stopRequested = false;
      sigintCount = 0;
      if (text === '' || text === '2' || text === 'k' || text === 'keep' || text === 'stop') return 'keep';
      if (text === '1' || text === 'c' || text === 'continue') return 'continue';
      if (text === '3' || text === 'd' || text === 'discard') return 'discard';
      console.log(`${C.yellow}${t('stopInvalid')}${C.reset}`);
    }
  } finally {
    stopAnswering = false;
  }
}

function handleProgress(event) {
  // 只在 TTY 打印简要进度；管道 / 测试保持安静，避免打断已有输出断言。
  if (!event || process.stdout.isTTY !== true || stopAnswering) return;
  if (event.phase === lastProgressPhase) return;
  lastProgressPhase = event.phase;
  stdout.write(`${C.dim}  ${t('progressPhase', event.phase)}${C.reset}\n`);
}

async function runImportWithStop(args) {
  importing = true;
  stopRequested = false;
  stopAnswering = false;
  sigintCount = 0;
  lastProgressPhase = null;
  process.on('SIGINT', handleSigint);
  try {
    return await runImport({
      ...args,
      shouldStop: () => stopRequested,
      onStopRequest: askStopChoice,
      stopMode: 'keep',
      onProgress: handleProgress,
    });
  } finally {
    importing = false;
    stopRequested = false;
    process.removeListener('SIGINT', handleSigint);
  }
}

function selectionEstimate(selected, estimateOptions) {
  try {
    const conversations = selected.map(
      (item) => item.conversation || { id: item.conversationId || '', title: item.title, messages: item.messageList || [] }
    );
    return estimateImport(conversations, estimateOptions);
  } catch {
    // 兜底：按每条估算求和
    const per = selected.map((item) => item.estimate).filter(Boolean);
    if (!per.length) return null;
    const tokens = per.reduce((sum, item) => sum + (Number(item.tokens) || 0), 0);
    const cost = per.reduce((sum, item) => sum + (Number(item.cost) || 0), 0);
    return { tokens, cost, currency: per[0].currency || 'CNY', model: per[0].model || 'deepseek-flash', label: '' };
  }
}

// ---------------------------------------------------------------- 主流程

async function main() {
  banner();

  const file = await chooseFile();
  if (!file) return;

  const selection = await chooseConversations(file);
  if (!selection) return;
  const selected = selection.items;

  // 分支：只在单条对话时有意义（单条 ZIP → 分支列表；单条 JSON → 既有起始消息关键词）
  const branchByItem = {};
  let branchIndex = null;
  let branchSummary = null;
  if (selected.length === 1) {
    const item = selected[0];
    if (item.kind === 'zip') {
      const choice = await chooseZipBranch(item);
      if (choice) {
        branchByItem[item.key] = choice;
        branchSummary = describeZipBranch(item, choice);
      }
    } else {
      branchIndex = await chooseBranch(item);
      if (branchIndex !== null) branchSummary = t('branchChosen', branchIndex + 1);
    }
  }

  const workspace = await chooseWorkspace();
  if (!workspace) return;

  const estimateOptions = estimateOptionsFromConfig();
  console.log(`\n${C.bold}${t('aboutImport')}${C.reset}`);
  for (const item of selected) {
    const estimateShort = item.estimate ? `  ${C.dim}${t('estimateShort', item.estimate)}${C.reset}` : '';
    console.log(`  · ${item.title}  ${C.dim}(${item.messageCount})${C.reset}${estimateShort}`);
  }
  console.log(`  ${t('to')}：${workspace.title}  ${C.dim}${workspace.path}${C.reset}`);
  if (branchSummary) console.log(`  ${branchSummary}`);
  const totalEstimate = selectionEstimate(selected, estimateOptions);
  if (totalEstimate) {
    console.log(`  ${t('estimateTotal', formatEstimate(totalEstimate))}`);
  } else if (selected.some((item) => item.estimate)) {
    console.log(`  ${t('estimateTotal', t('estimateUnavailable'))}`);
  }
  console.log(`  ${C.dim}${t('archiveNote')}${C.reset}`);

  const confirm = (await ask(`\n${t('confirm')}`)).toLowerCase();
  if (confirm === 'n' || confirm === 'no') {
    console.log(`${C.yellow}${t('canceled')}${C.reset}`);
    return;
  }

  // 组装 runImport 参数：JSON → only（+ fromIndex）；ZIP → pick + only（+ branch/branchLeafId）；
  // dedupe 固定 skip，只有确认过重复导入时 allowDuplicate:true。
  const args = pickerImportArgs({
    selected,
    workspace,
    branchByItem,
    fromIndex: branchIndex,
    allowDuplicate: selection.allowDuplicate,
  });

  console.log('');
  const outcome = await runImportWithStop(args);
  printOutcomeSummary(outcome);

  const created = Array.isArray(outcome?.created) ? outcome.created : [];
  if (outcome?.discarded) {
    console.log(`\n${C.yellow}${t('outcomeDiscarded', outcome.rolledBack?.length ?? 0)}${C.reset}`);
  } else if (outcome?.stopped) {
    console.log(`\n${C.yellow}${t('outcomeStopped', created.length)}${C.reset}`);
    if (created.length) console.log(`${C.green}${t('done', workspace.title)}${C.reset}`);
  } else if (created.length) {
    console.log(`\n${C.green}${t('done', workspace.title)}${C.reset}`);
  } else {
    console.log(`\n${C.yellow}${t('nothingImported')}${C.reset}`);
  }
}

/**
 * 结果补充摘要。
 * runImport 自己会打印 待导入对话 / 估算 / ↷ 跳过（已导入或同批重复）/ ✓ 标题 / 停止与回滚 / 附件失败明细；
 * 这里只补 TUI 层面的提示（附件失败计数），避免重复刷屏。
 */
function printOutcomeSummary(outcome) {
  if (!outcome || typeof outcome !== 'object') return;
  const failed = Array.isArray(outcome.attachments?.failed) ? outcome.attachments.failed : [];
  if (failed.length) console.log(`${C.yellow}${t('outcomeAttachFailed', failed.length)}${C.reset}`);
}

main()
  .catch((error) => {
    console.error(`\n${C.red}${formatImportError(error)}${C.reset}`);
    if (!error?.code) console.error(`\n${C.red}${error?.stack || error}${C.reset}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
