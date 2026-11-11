#!/usr/bin/env node
/**
 * repair-session.mjs — 兼容入口，逻辑已并入 `dsh-session repair`（session-core.mjs）
 *
 * 背景：DSH 会话格式 v4 要求 surface 的第 0 个节点是 system/message。
 * 早期的导入器没写这一条，会话能打开，但一旦继续对话、运行时追加自己的
 * system/message，就会报 `system/message requires a protected first surface head`。
 *
 * 新写法：
 *   npx dsh-session repair --apply              # 修全部需要修的
 *   npx dsh-session repair <会话目录> --apply    # 只修指定目录
 *
 * 这里保留旧入口与旧导出（dsh-import.mjs 的 --audit 还在用）。
 *
 * 用法：
 *   node repair-session.mjs --audit              # 体检所有会话
 *   node repair-session.mjs <session-dir> --dry-run
 *   node repair-session.mjs <session-dir>
 *   node repair-session.mjs --all [--dry-run]
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyRepair, planRepair } from './session-core.mjs';

/**
 * 体检（可选直接修）：给 dsh-import --audit 复用。
 * @param {{dryRun?: boolean, apply?: boolean}} options
 */
export function auditSessions({ dryRun = false, apply = false } = {}) {
  const plan = planRepair({});
  console.log(`会话总数 ${plan.scanned}，需要处理 ${plan.sessions.length}，空会话跳过 ${plan.skipped}`);
  for (const item of plan.sessions) {
    console.log(`  ${item.id}  ${item.action === 'insert' ? '缺 system 头' : 'system 头不在最前'}`);
    if (dryRun || !apply) continue;
    applyRepair({ ...plan, sessions: [item] });
    console.log('    → 已修补');
  }
  for (const line of plan.warnings) console.log(`  ! ${line}`);
  if (dryRun) console.log('\n[dry-run] 没有修改任何文件');
  return plan.sessions;
}

/**
 * 修补指定目录：给老脚本/脚本化调用复用。
 * @param {string[]} targets 会话目录或日志文件
 * @param {{dryRun?: boolean}} options
 */
export function repairSessions(targets, { dryRun = false } = {}) {
  const plan = planRepair({ targets });
  for (const item of plan.sessions) {
    console.log(`${item.id}: ${item.action}`);
    if (dryRun) continue;
    console.log('  → 已修补');
  }
  for (const line of plan.warnings) console.log(`  ! ${line}`);
  if (dryRun) {
    console.log('\n[dry-run] 没有修改任何文件');
    return plan;
  }
  if (plan.sessions.length) applyRepair(plan);
  return plan;
}

// ---------------------------------------------------------------- 入口

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const audit = args.includes('--audit');
  const all = args.includes('--all');
  const targets = args.filter((arg) => !arg.startsWith('--'));

  if (audit || all) {
    auditSessions({ dryRun, apply: all });
    process.exit(0);
  }
  if (!targets.length) {
    console.error('用法：node repair-session.mjs --audit | <session-dir> [--dry-run] | --all');
    console.error('（新写法：dsh-session repair --apply）');
    process.exit(1);
  }
  repairSessions(targets, { dryRun });
}
