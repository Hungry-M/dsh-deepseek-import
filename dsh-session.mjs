#!/usr/bin/env node
/**
 * dsh-session.mjs — 会话一致性命令行：一个会话的四份状态一起处理
 *
 *   dsh-session list                            # 每个工作区有哪些会话
 *   dsh-session doctor [--json]                 # 只读体检
 *   dsh-session move <id...> --to <工作区>       # 跨工作区迁移（支持多选）
 *   dsh-session workspace-move <工作区> --to <新路径>
 *   dsh-session delete <id...>                  # 永久删除（不是归档）
 *   dsh-session repair [<会话目录>...]           # 补 system 头 / 重排序号
 *
 * 两条通用约定：
 *   - 破坏性操作默认 dry-run，只打印计划；加 --apply 才写盘
 *   - 加 --json 输出机器可读结果（同样的 changes / warnings 结构）
 *
 * 逻辑都在 session-core.mjs；这里只负责「解析参数 → 调核心 → 排版输出」，
 * 所以 TUI 与 Host 插件要复用时直接 import 核心，不必再抄一遍。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runDoctor } from './doctor.mjs';
import {
  CoreError,
  applyDelete,
  applyMove,
  applyRepair,
  applyWorkspaceMove,
  dshPaths,
  loadStore,
  loadWorkspaces,
  planDelete,
  planMove,
  planRepair,
  planWorkspaceMove,
} from './session-core.mjs';

const HELP = `dsh-session — DeepSeek Harness 会话一致性工具 / session consistency CLI

用法 / usage:
  dsh-session list [--json]
  dsh-session doctor [--json]
  dsh-session move <会话 id...> --to <工作区路径|标题|id> [--apply] [--json]
  dsh-session workspace-move <工作区路径|标题|id> --to <新路径> [--apply] [--json] [--clear-cache]
  dsh-session delete <会话 id...> [--apply] [--json]
  dsh-session repair [<会话目录>...] [--apply] [--json]

环境 / environment:
  DSH_HOME     默认 ~/.dsh

约定 / conventions:
  破坏性命令默认 dry-run，加 --apply 才写盘（destructive ops are dry-run unless --apply）
  写 workspace.json 前先做 schema 自检，失败一个字节都不改
  运行中的 DSH 下 --apply 会被拒绝（host-running）；请先完全退出 DSH（临时 DSH_HOME 除外）
  改完需要重启 DSH 才在界面里生效（DSH 只在启动时读 workspace.json）`;

/** 极简参数解析：位置参数 + `--flag` + `--key value` */
export function parseArgs(argv) {
  const positionals = [];
  const flags = new Set();
  const values = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) values.set(arg.slice(2, eq), arg.slice(eq + 1));
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        // `--to` 一定带值；其余布尔开关不带值
        if (arg === '--to' || arg === '--ws') values.set(arg.slice(2), argv[++i]);
        else flags.add(arg.slice(2));
      } else flags.add(arg.slice(2));
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags, values };
}

// ---------------------------------------------------------------- 排版

const okMark = '✓';
const warnMark = '!';

function renderChanges(plan, log) {
  const grouped = new Map();
  for (const change of plan.changes) {
    const key = change.id ?? '·';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(change);
  }
  for (const [key, changes] of grouped) {
    if (key !== '·') log(`\n  ${key}`);
    for (const change of changes) {
      const label = `    ${labelOf(change.kind).padEnd(13, ' ')}`;
      const arrow = change.from && change.to ? `${change.from}\n    ${' '.repeat(17)}→ ${change.to}` : change.from ?? '';
      log(`${label}${arrow}${change.detail ? `  ${change.detail}` : ''}`);
    }
  }
}

function labelOf(kind) {
  switch (kind) {
    case 'header-cwd':
      return '头部 cwd';
    case 'session-dir':
      return '会话目录';
    case 'sidecar':
      return '旁挂文件';
    case 'registry':
      return '归属登记';
    case 'workspace-path':
      return '工作区路径';
    case 'remove-empty-dir':
      return '清理空目录';
    case 'delete-session-dir':
      return '删除会话目录';
    case 'delete-sidecar':
      return '删除旁挂文件';
    case 'delete-cache':
      return '删除投影缓存';
    case 'unregister':
      return '取消登记';
    case 'unarchive':
      return '移出归档';
    case 'unpin':
      return '取消置顶';
    case 'repair':
      return '修补 system';
    case 'child-session':
      return '子会话跟随';
    case 'cache':
      return '投影缓存';
    case 'store':
      return '写回登记';
    default:
      return kind;
  }
}

function summarize(plan) {
  if (plan.op === 'move') {
    return `目标工作区 / target: ${plan.target.title}  ${plan.target.path}`;
  }
  if (plan.op === 'workspace-move') {
    return `工作区 / workspace: ${plan.workspace.title}`;
  }
  if (plan.op === 'delete') {
    return `将永久删除 / permanently delete: ${plan.sessions.length} 个会话`;
  }
  return '';
}

function jsonView(plan, { op, ok, dryRun }) {
  const view = { op, ok, dryRun, changes: plan.changes, warnings: plan.warnings };
  if (plan.target) view.target = plan.target;
  if (plan.workspace) view.workspace = plan.workspace;
  if (plan.sessions) view.sessions = plan.sessions.map((item) => item.id);
  if (plan.op === 'repair') {
    view.scanned = plan.scanned;
    view.skipped = plan.skipped;
  }
  return view;
}

// ---------------------------------------------------------------- 子命令

function cmdList({ flags, json }, io) {
  const paths = dshPaths();
  const store = loadStore(paths);
  const workspaces = loadWorkspaces(store);
  if (json) {
    io.log(JSON.stringify({ op: 'list', ok: true, workspaces }, null, 2));
    return { ok: true, exitCode: 0 };
  }
  for (const ws of workspaces) {
    io.log(`\n[${ws.title}]  ${ws.path}  (${ws.sessionIds.length})`);
    for (const id of ws.sessionIds) io.log(`  ${id}`);
  }
  io.log('');
  return { ok: true, exitCode: 0 };
}

function cmdDoctor({ flags, json }, io) {
  const result = runDoctor({ json: true });
  if (json) {
    io.log(JSON.stringify(result, null, 2));
    return { ok: result.ok, exitCode: result.ok ? 0 : 1 };
  }
  let section = '';
  for (const item of result.results) {
    if (item.section !== section) {
      section = item.section;
      io.log(`\n${section}`);
    }
    io.log(`  ${item.ok ? okMark : '✗'} ${item.name}${item.detail ? `  ${item.detail}` : ''}`);
  }
  io.log(`\n${result.failed ? `${result.failed} 项需要注意` : '全部通过'}`);
  if (result.results.some((item) => item.section === '会话' && item.name.startsWith('system 头') && !item.ok)) {
    io.log('  建议：dsh-session repair --apply');
  }
  return { ok: result.ok, exitCode: result.ok ? 0 : 1 };
}

function cmdMove({ positionals, flags, values }, io) {
  const apply = flags.has('apply');
  const json = flags.has('json');
  if (!positionals.length) throw new CoreError('move 需要至少一个会话 id');
  const to = values.get('to');
  if (!to) throw new CoreError('缺少 --to <工作区路径|标题|id>');

  const plan = planMove({ ids: positionals, to });
  if (json && !apply) {
    io.log(JSON.stringify(jsonView(plan, { op: 'move', ok: plan.ok, dryRun: true }), null, 2));
    return { ok: plan.ok, exitCode: plan.ok ? 0 : 1 };
  }
  if (!json) {
    io.log(`\n${apply ? '计划 / plan' : '[dry-run] 计划 / plan'}  ${summarize(plan)}`);
    if (!plan.sessions.length) io.log('\n  没有可迁移的会话');
    renderChanges(plan, io.log);
    for (const line of plan.warnings) io.log(`\n  ${warnMark} ${line}`);
  }
  if (!apply) {
    if (!json) io.log('\n[dry-run] 没有写入任何文件；加 --apply 执行（no changes written; add --apply）');
    return { ok: plan.ok, exitCode: plan.ok ? 0 : 1 };
  }
  if (!plan.sessions.length) {
    if (json) io.log(JSON.stringify(jsonView(plan, { op: 'move', ok: false, dryRun: false }), null, 2));
    return { ok: false, exitCode: 1 };
  }

  const result = applyMove(plan);
  if (json) {
    io.log(JSON.stringify({ ...jsonView(plan, { op: 'move', ok: result.ok, dryRun: false }), applied: result.applied }, null, 2));
  } else {
    io.log(`\n${okMark} 已迁移 ${plan.sessions.length} 个会话（moved ${plan.sessions.length} sessions）`);
    for (const line of result.warnings) io.log(`  ${warnMark} ${line}`);
    io.log('重启 DeepSeek Harness 后生效（它只在启动时读 workspace.json）。');
  }
  return { ok: result.ok, exitCode: result.ok ? 0 : 1 };
}

function cmdWorkspaceMove({ positionals, flags, values }, io) {
  const apply = flags.has('apply');
  const json = flags.has('json');
  const workspace = positionals[0] || values.get('ws');
  if (!workspace) throw new CoreError('workspace-move 需要工作区（路径 / 标题 / id）');
  const to = values.get('to');
  if (!to) throw new CoreError('缺少 --to <新路径>');

  const plan = planWorkspaceMove({ workspace, to, clearCache: flags.has('clear-cache') });
  if (json && !apply) {
    io.log(JSON.stringify(jsonView(plan, { op: 'workspace-move', ok: true, dryRun: true }), null, 2));
    return { ok: true, exitCode: 0 };
  }
  if (!json) {
    io.log(`\n${apply ? '计划 / plan' : '[dry-run] 计划 / plan'}  ${summarize(plan)}`);
    if (!plan.sessions.length) io.log('\n  没有会话跟着迁移（cwd 都不等于当前工作区路径）');
    renderChanges(plan, io.log);
    for (const line of plan.warnings) io.log(`\n  ${warnMark} ${line}`);
    if (plan.workspace.title === path.basename(plan.workspace.oldPath)) {
      io.log(
        `\n  提示：工作区标题现在还是旧目录名「${plan.workspace.title}」，标题不会自动跟着改，需要的话在界面里重命名`
      );
    }
  }
  if (!apply) {
    if (!json) io.log('\n[dry-run] 没有写入任何文件；加 --apply 执行（no changes written; add --apply）');
    return { ok: true, exitCode: 0 };
  }

  const result = applyWorkspaceMove(plan);
  if (json) {
    io.log(
      JSON.stringify(
        { ...jsonView(plan, { op: 'workspace-move', ok: result.ok, dryRun: false }), applied: result.applied },
        null,
        2
      )
    );
  } else {
    io.log(`\n${okMark} 工作区路径已迁移：${plan.workspace.oldPath} → ${plan.workspace.newPath}`);
    io.log(`  跟着迁移的会话：${plan.sessions.length} 个`);
    for (const line of result.warnings) io.log(`  ${warnMark} ${line}`);
    io.log('重启 DeepSeek Harness 后生效（它只在启动时读 workspace.json）。');
  }
  return { ok: result.ok, exitCode: result.ok ? 0 : 1 };
}

function cmdDelete({ positionals, flags }, io) {
  const apply = flags.has('apply');
  const json = flags.has('json');
  if (!positionals.length) throw new CoreError('delete 需要至少一个会话 id');

  const plan = planDelete({ ids: positionals });
  if (json && !apply) {
    io.log(JSON.stringify(jsonView(plan, { op: 'delete', ok: plan.ok, dryRun: true }), null, 2));
    return { ok: plan.ok, exitCode: plan.ok ? 0 : 1 };
  }
  if (!json) {
    io.log(`\n${apply ? '计划 / plan' : '[dry-run] 计划 / plan'}  ${summarize(plan)}`);
    if (!plan.sessions.length) io.log('\n  没有找到可删除的会话');
    renderChanges(plan, io.log);
    for (const line of plan.warnings) io.log(`\n  ${warnMark} ${line}`);
  }
  if (!apply) {
    if (!json) io.log('\n[dry-run] 没有删除任何文件；加 --apply 执行（no changes written; add --apply）');
    return { ok: plan.ok, exitCode: plan.ok ? 0 : 1 };
  }
  if (!plan.sessions.length) {
    if (json) io.log(JSON.stringify(jsonView(plan, { op: 'delete', ok: false, dryRun: false }), null, 2));
    return { ok: false, exitCode: 1 };
  }

  const result = applyDelete(plan);
  if (json) {
    io.log(JSON.stringify({ ...jsonView(plan, { op: 'delete', ok: result.ok, dryRun: false }), applied: result.applied }, null, 2));
  } else {
    io.log(`\n${result.ok ? okMark : '✗'} 已删除 ${plan.sessions.length} 个会话（deleted ${plan.sessions.length} sessions）`);
    for (const line of result.warnings) io.log(`  ${warnMark} ${line}`);
    io.log('重启 DeepSeek Harness 后列表才会刷新。');
  }
  return { ok: result.ok, exitCode: result.ok ? 0 : 1 };
}

function cmdRepair({ positionals, flags }, io) {
  const apply = flags.has('apply');
  const json = flags.has('json');
  const plan = planRepair({ targets: positionals });

  if (json && !apply) {
    io.log(JSON.stringify(jsonView(plan, { op: 'repair', ok: true, dryRun: true }), null, 2));
    return { ok: true, exitCode: 0 };
  }
  if (!json) {
    io.log(
      `\n${apply ? '计划 / plan' : '[dry-run] 计划 / plan'}  会话总数 ${plan.scanned}，需要修补 ${plan.sessions.length}，空会话跳过 ${plan.skipped}`
    );
    renderChanges(plan, io.log);
    for (const line of plan.warnings) io.log(`\n  ${warnMark} ${line}`);
  }
  if (!apply) {
    if (!json) io.log('\n[dry-run] 没有写入任何文件；加 --apply 执行（no changes written; add --apply）');
    return { ok: true, exitCode: 0 };
  }

  const result = applyRepair(plan);
  if (json) {
    io.log(JSON.stringify({ ...jsonView(plan, { op: 'repair', ok: result.ok, dryRun: false }), applied: result.applied }, null, 2));
  } else {
    io.log(`\n${okMark} 已修补 ${plan.sessions.length} 个会话（repaired ${plan.sessions.length}）`);
  }
  return { ok: result.ok, exitCode: 0 };
}

/**
 * 可编程入口：CLI 与测试共用。
 * @param {string[]} argv 不含 node / 脚本名
 * @param {{log?: (line: string) => void, logError?: (line: string) => void}} [io]
 * @returns {{ok: boolean, exitCode: number}}
 */
export function runCli(argv, io = {}) {
  const log = io.log ?? ((line) => console.log(line));
  const logError = io.logError ?? ((line) => console.error(line));
  const { positionals, flags, values } = parseArgs(argv);
  const [command, ...rest] = positionals;

  if (!command || flags.has('help') || command === 'help') {
    log(HELP);
    return { ok: true, exitCode: command ? 0 : 1 };
  }

  const context = { positionals: rest, flags, values };
  try {
    switch (command) {
      case 'list':
        return cmdList({ flags, json: flags.has('json') }, { log });
      case 'doctor':
        return cmdDoctor({ flags, json: flags.has('json') }, { log });
      case 'move':
        return cmdMove(context, { log });
      case 'workspace-move':
        return cmdWorkspaceMove(context, { log });
      case 'delete':
        return cmdDelete(context, { log });
      case 'repair':
        return cmdRepair(context, { log });
      default:
        throw new CoreError(`不认识的子命令：${command}`, ['可用：list / doctor / move / workspace-move / delete / repair']);
    }
  } catch (error) {
    if (error instanceof CoreError) {
      logError(`✗ ${error.message}`);
      for (const hint of error.hints ?? []) logError(`  · ${hint}`);
      return { ok: false, exitCode: 1 };
    }
    logError(`✗ ${error?.stack ?? error}`);
    return { ok: false, exitCode: 1 };
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const result = runCli(process.argv.slice(2));
  process.exit(result.exitCode);
}
