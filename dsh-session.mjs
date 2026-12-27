#!/usr/bin/env node
/**
 * dsh-session.mjs — 会话一致性命令行：一个会话的四份状态一起处理
 *
 *   dsh-session list                            # 每个工作区有哪些会话
 *   dsh-session doctor [--json]                 # 只读体检
 *   dsh-session move <id...> --to <工作区>       # 跨工作区迁移（支持多选）
 *   dsh-session workspace-move <工作区> --to <新路径> [--move-dir] [--title <新标题>]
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
  applyWorkspaceCopy,
  applyWorkspaceMove,
  assertStandaloneWrite,
  dshPaths,
  loadStore,
  loadWorkspaces,
  planDelete,
  planMove,
  planRepair,
  planWorkspaceCopy,
  planWorkspaceMove,
  removeOldWorkspaceDir,
  verifyWorkspaceMove,
} from './session-core.mjs';

const HELP = `dsh-session — DeepSeek Harness 会话一致性工具 / session consistency CLI

用法 / usage:
  dsh-session list [--json]
  dsh-session doctor [--json]
  dsh-session move <会话 id...> --to <工作区路径|标题|id> [--apply] [--json]
  dsh-session workspace-move <工作区路径|标题|id> --to <新路径> [--move-dir|--relocate]
      [--title <新标题>] [--remove-old] [--apply] [--json] [--clear-cache]
  dsh-session delete <会话 id...> [--apply] [--json]
  dsh-session repair [<会话目录>...] [--apply] [--json]

workspace-move 选项 / options:
  --move-dir, --relocate  先复制工作区目录 <旧> → <新>（含 .git、.dsh-imported、隐藏与未跟踪文件），
                          再迁移 DSH 状态（登记路径 + 跟随会话）并校验；不带 --apply 只打印复制 + 迁移计划。
                          目标必须不存在或为空目录（非空一律拒绝）；旧工作区路径是 Junction/重解析点时拒绝。
  --title <新标题>        同步 workspace.json 里的工作区标题（非空；与路径同一次写入、先备份、无 BOM）。
                          可与 --move-dir 同用，也可在手工复制目录后只迁移状态时使用。
  --remove-old            校验通过后删除旧工作区目录。只能和 --move-dir 同用（确认本次复制过完整副本）；
                          旧路径是 Junction/重解析点时拒绝。不带它时保留旧目录。
  --clear-cache           迁移后删除跟随会话的投影缓存（默认保留，DSH 会按新 cwd 重建）
  旧目录默认保留到校验通过；校验失败不会删除旧目录。DSH 运行中 --apply 会被拒绝（host-running），
  复制/删除在检查通过之后才发生；dry-run 只打印计划，不复制也不写盘。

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
  // 这些选项后面一定跟一个值；其余 `--xxx` 是布尔开关
  const VALUE_FLAGS = new Set(['to', 'ws', 'title']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) values.set(arg.slice(2, eq), arg.slice(eq + 1));
      else if (VALUE_FLAGS.has(arg.slice(2)) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        values.set(arg.slice(2), argv[++i]);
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
    case 'workspace-title':
      return '工作区标题';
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
    const title = plan.title && plan.title.to !== plan.title.from ? `${plan.title.from} → ${plan.title.to}` : plan.workspace.title;
    return `工作区 / workspace: ${title}`;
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
  if (plan.title) view.title = plan.title;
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
  for (const hint of result.hints ?? []) io.log(`  建议：${hint}`);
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

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function printCopyPlan(copy, log) {
  log('\n  复制工作区目录 / copy workspace dir [dry-run]:');
  log(`    从 / from: ${copy.from}`);
  log(`    到 / to:   ${copy.to}  （${copy.targetState === 'empty' ? '目标已存在且为空目录' : '目标不存在，将创建'}）`);
  log(`    内容 / content: ${copy.files} 个文件、${copy.dirs} 个目录（${formatBytes(copy.bytes)}）`);
  if (copy.links) log(`    链接 / links: ${copy.links} 个（按内容复制，不复制链接本身）`);
  log('    范围：全量复制，包含隐藏文件、.git、.dsh-imported 与未跟踪文件；目标非空会直接拒绝');
}

function cmdWorkspaceMove({ positionals, flags, values }, io) {
  const log = io.log;
  const logError = io.logError ?? io.log;
  const apply = flags.has('apply');
  const json = flags.has('json');
  const workspace = positionals[0] || values.get('ws');
  if (!workspace) throw new CoreError('workspace-move 需要工作区（路径 / 标题 / id）');
  if (positionals.length > 1) {
    throw new CoreError(`workspace-move 只接受一个工作区参数，多出的参数：${positionals.slice(1).join(' ')}`, [
      '带空格的工作区路径或 --title 请用引号括起来（PowerShell 里用双引号）',
    ]);
  }
  const to = values.get('to');
  if (!to) throw new CoreError('缺少 --to <新路径>');

  const moveDir = flags.has('move-dir') || flags.has('relocate');
  const removeOld = flags.has('remove-old');
  const clearCache = flags.has('clear-cache');
  const hasTitleValue = values.has('title');
  if (flags.has('title') && !hasTitleValue) {
    throw new CoreError('缺少 --title <新标题>', ['用法：--title "新标题"（标题不能为空；带空格时请加引号）']);
  }
  const title = hasTitleValue ? values.get('title') : undefined;
  if (removeOld && !moveDir) {
    throw new CoreError('--remove-old 只能和 --move-dir 一起使用', [
      '只有本次复制过工作区目录，才能确认新路径有一份完整副本后再删旧目录',
      '手工复制目录的流程：确认 DSH 在新路径正常后自行删除旧目录（见 docs/WORKSPACE-MIGRATION.md）',
    ]);
  }

  const home = dshPaths().home;
  // DSH 运行中一律拒绝 --move-dir 的 --apply，且复制/删除必须发生在这次检查之后
  if (apply && moveDir) {
    try {
      assertStandaloneWrite(home);
    } catch (error) {
      const hints = error?.hints ?? [];
      if (json) {
        log(JSON.stringify({ op: 'workspace-move', ok: false, dryRun: false, stage: 'host-running', error: error.message, hints }, null, 2));
      } else {
        logError(`✗ ${error.message}`);
        for (const hint of hints) logError(`  · ${hint}`);
      }
      return { ok: false, exitCode: 1 };
    }
  }

  // 计划全部只读：先做 DSH 状态计划，再验证复制条件（旧目录是 Junction / 目标非空等都在这里拒绝）
  const planOptions = {
    workspace,
    to,
    clearCache,
    title,
    allowMissingTarget: moveDir,
    sidecarsCopied: moveDir,
  };
  const plan = planWorkspaceMove(planOptions);
  const oldPath = plan.workspace.oldPath;
  const newPath = plan.workspace.newPath;
  const copyPlan = moveDir ? planWorkspaceCopy({ from: oldPath, to: newPath, home }) : null;

  // ---- dry-run
  if (!apply) {
    if (json) {
      const view = jsonView(plan, { op: 'workspace-move', ok: true, dryRun: true });
      if (copyPlan) view.copy = { ...copyPlan, copied: false };
      view.removeOld = removeOld;
      log(JSON.stringify(view, null, 2));
      return { ok: true, exitCode: 0 };
    }
    log(`\n[dry-run] 计划 / plan  ${summarize(plan)}`);
    if (copyPlan) printCopyPlan(copyPlan, log);
    if (!plan.sessions.length) log('\n  没有会话跟着迁移（cwd 都不等于当前工作区路径）');
    renderChanges(plan, log);
    for (const line of plan.warnings) log(`\n  ${warnMark} ${line}`);
    if (plan.title && plan.title.to !== plan.title.from) {
      log(`\n  标题会同步为「${plan.title.to}」（与路径同一次写入 workspace.json，写前备份、无 BOM）`);
    } else if (plan.workspace.title === path.basename(oldPath)) {
      log(
        `\n  提示：工作区标题现在还是旧目录名「${plan.workspace.title}」，标题不会自动跟着改；需要的话加 --title "新标题"（或在界面里重命名）`
      );
    }
    if (moveDir) {
      if (removeOld) log(`\n  --remove-old：复制 + 状态迁移 + 校验全部通过后会删除旧目录：${oldPath}`);
      else log(`\n  旧目录默认保留：${oldPath}（确认 DSH 在新路径正常后再删；或加 --remove-old 在校验通过后自动删除）`);
      log('\n[dry-run] 没有复制或写入任何文件；加 --apply 执行（copy + state migration；no changes written; add --apply）');
    } else {
      log('\n[dry-run] 没有写入任何文件；加 --apply 执行（no changes written; add --apply）');
    }
    return { ok: true, exitCode: 0 };
  }

  // ---- apply：复制（可选）→ 状态迁移 → 标题（同一次写入）→ 校验 → 删旧目录（可选）
  let statePlan = plan;
  let copyResult = null;

  const reportFailure = (stage, error, { extraRecovery = [] } = {}) => {
    const message = error?.message ?? String(error);
    const hints = error?.hints ?? [];
    const rerun = `dsh-session workspace-move "${oldPath}" --to "${newPath}" --apply${
      plan.title ? ` --title "${plan.title.to}"` : ''
    }${copyResult ? '（目录已复制好，不要带 --move-dir）' : ''}`;
    const recovery = [
      ...extraRecovery,
      `DSH 状态没有完整迁移；旧目录没有被删除${moveDir ? `：${oldPath}` : ''}`,
      ...(copyResult ? [`复制好的新目录保留：${newPath}`] : []),
      `修复原因后重新运行：${rerun}`,
      '需要回滚 workspace.json 时用 ~/.dsh/storages/workspace.json.bak-* 覆盖（先备份当前文件）',
      '确认 DSH 在新路径正常后再删除旧目录；详见 docs/WORKSPACE-MIGRATION.md',
    ];
    if (json) {
      log(
        JSON.stringify(
          {
            op: 'workspace-move',
            ok: false,
            dryRun: false,
            stage,
            error: message,
            hints,
            workspace: statePlan?.workspace ?? plan.workspace,
            title: statePlan?.title ?? plan.title ?? null,
            copy: copyPlan ? { ...copyPlan, ...(copyResult ?? {}), copied: Boolean(copyResult) } : null,
            removeOld,
            warnings: [...(plan.warnings ?? []), ...hints],
            recovery,
          },
          null,
          2
        )
      );
    } else {
      logError(`\n✗ 迁移失败（${stage}）：${message}`);
      for (const hint of hints) logError(`  · ${hint}`);
      logError('\n恢复建议 / recovery:');
      for (const line of recovery) logError(`  · ${line}`);
    }
    return { ok: false, exitCode: 1 };
  };

  if (moveDir) {
    try {
      copyResult = applyWorkspaceCopy(copyPlan);
    } catch (error) {
      return reportFailure('copy', error, {
        extraRecovery: [
          `DSH 状态没有改动；旧目录保留：${oldPath}`,
          `目标目录可能只复制了一部分：${newPath}；确认后删除它，再修复原因重试`,
          '修复原因（权限 / 磁盘空间 / 文件被占用 / 链接循环）后重新运行同一条命令',
        ],
      });
    }
    // 复制完成后重新计划：此时目标已存在、旁挂文件已随目录复制到新路径（sidecarsCopied）
    try {
      statePlan = planWorkspaceMove(planOptions);
    } catch (error) {
      return reportFailure('state-plan', error);
    }
  }

  let result;
  try {
    result = applyWorkspaceMove(statePlan);
  } catch (error) {
    return reportFailure('state-apply', error);
  }
  const verify = verifyWorkspaceMove(statePlan);

  // 只有校验通过 + 本次确实复制过目录（--move-dir）才允许删旧目录
  let oldRemoved = false;
  let oldAlreadyGone = false;
  let oldRemoveError = null;
  if (verify.ok && removeOld) {
    try {
      const removal = removeOldWorkspaceDir(oldPath, { newPath, home });
      oldRemoved = removal.removed;
      oldAlreadyGone = !removal.removed;
    } catch (error) {
      oldRemoveError = error;
    }
  }
  const backup = result.applied.find((entry) => entry.kind === 'store')?.to ?? null;
  const failedChecks = verify.checks.filter((item) => !item.ok);
  const warnings = [...result.warnings];
  if (oldAlreadyGone) warnings.push(`旧目录已不存在，无需删除：${oldPath}`);
  let recovery = [];
  if (!verify.ok) {
    recovery = [
      `校验没通过，旧目录保留：${oldPath}`,
      ...(copyResult ? [`新目录与复制内容保留：${newPath}`] : []),
      '先看失败的校验项；必要时用 workspace.json.bak-* 恢复登记，再按 docs/WORKSPACE-MIGRATION.md 检查',
      '不要先删旧目录：它是回退用的副本',
    ];
  } else if (oldRemoveError) {
    recovery = [
      `状态迁移与校验已通过，但旧目录未删除：${oldPath}`,
      ...(oldRemoveError.hints ?? []),
      `确认新路径无误后可手动删除旧目录：Remove-Item -LiteralPath "${oldPath}" -Recurse -Force`,
    ];
  }
  const finalOk = result.ok && verify.ok && !oldRemoveError;

  if (json) {
    const view = jsonView(statePlan, { op: 'workspace-move', ok: finalOk, dryRun: false });
    view.warnings = warnings;
    view.applied = result.applied;
    if (copyPlan) view.copy = { ...copyPlan, ...(copyResult ?? {}), copied: Boolean(copyResult) };
    view.removeOld = removeOld;
    view.oldRemoved = oldRemoved;
    if (backup) view.backup = backup;
    view.verify = verify;
    if (oldRemoveError) view.oldRemoveError = { message: oldRemoveError.message, hints: oldRemoveError.hints ?? [] };
    if (recovery.length) view.recovery = recovery;
    log(JSON.stringify(view, null, 2));
  } else {
    log('');
    if (copyResult) {
      log(
        `${okMark} 已复制工作区目录：${oldPath} → ${newPath}（${copyResult.files} 个文件 / ${copyResult.dirs} 个目录 / ${formatBytes(copyResult.bytes)}）`
      );
    }
    log(`${finalOk ? okMark : '✗'} 工作区路径已迁移：${oldPath} → ${newPath}`);
    if (statePlan.title && statePlan.title.to !== statePlan.title.from) {
      log(`  工作区标题已同步：${statePlan.title.from} → ${statePlan.title.to}`);
    }
    log(`  跟着迁移的会话：${statePlan.sessions.length} 个`);
    if (backup) log(`  登记已写回（备份：${backup}）`);
    for (const line of warnings) log(`  ${warnMark} ${line}`);
    if (verify.ok) {
      log(`${okMark} 校验通过：${verify.checks.length} 项（登记路径 / 标题 / 会话目录 / header.cwd / 旁挂文件）`);
    } else {
      log(`✗ 校验未通过（${failedChecks.length} 项）：`);
      for (const item of failedChecks) log(`  ✗ ${item.name}${item.detail ? `  ${item.detail}` : ''}`);
    }
    for (const line of recovery) log(`  ${warnMark} ${line}`);
    if (removeOld) {
      if (oldRemoved) log(`${okMark} 已删除旧目录：${oldPath}`);
      else if (oldAlreadyGone) log(`  旧目录已不存在，无需删除：${oldPath}`);
      else if (oldRemoveError) log(`✗ 旧目录未删除：${oldPath}（${oldRemoveError.message}）`);
    } else if (moveDir && verify.ok) {
      log(`  旧目录已保留：${oldPath}`);
      log('  确认 DSH 在新路径打开正常后再删除旧目录；旧目录在删除前可作为兜底副本。');
      log('  下次想自动删除时带 --remove-old（只在校验通过后删除；旧路径是 Junction 时会拒绝）。');
    }
    if (finalOk) {
      log('重启 DeepSeek Harness 后生效（它只在启动时读 workspace.json）。');
    } else {
      log('未完成全部步骤：按上面的恢复建议处理；不要先删旧目录。');
    }
  }
  return { ok: finalOk, exitCode: finalOk ? 0 : 1 };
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
        return cmdMove(context, { log, logError });
      case 'workspace-move':
        return cmdWorkspaceMove(context, { log, logError });
      case 'delete':
        return cmdDelete(context, { log, logError });
      case 'repair':
        return cmdRepair(context, { log, logError });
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
