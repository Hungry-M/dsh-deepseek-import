#!/usr/bin/env node
/**
 * move-session.mjs — 兼容入口，逻辑已并入 `dsh-session move`（session-core.mjs）
 *
 * 保留这个文件只为不打断已有的脚本/文档用法；新写法：
 *   npx dsh-session move <id> [<id>...] --to <工作区> --apply
 *
 * 与 `dsh-session move` 的唯一区别：这里**默认就写盘**（历史行为），
 * 加 --dry-run 才只看不动。新命令是反过来的（默认 dry-run），所以不要混用。
 *
 * 用法：
 *   node move-session.mjs --list
 *   node move-session.mjs <session-id> [<session-id>...] --to <工作区路径> [--dry-run]
 */

import {
  CoreError,
  applyMove,
  dshPaths,
  loadStore,
  loadWorkspaces,
  planMove,
} from './session-core.mjs';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const toIndex = argv.findIndex((arg) => arg === '--to');
const targetRef = toIndex >= 0 ? argv[toIndex + 1] : null;
const ids = argv.filter((arg, index) => !arg.startsWith('--') && (toIndex < 0 || index !== toIndex + 1));

function fail(message, hints = []) {
  console.error(`✗ ${message}`);
  for (const hint of hints) console.error(`  · ${hint}`);
  process.exit(1);
}

function listWorkspaces() {
  const workspaces = loadWorkspaces(loadStore(dshPaths()));
  for (const ws of workspaces) {
    console.log(`\n[${ws.title}]  ${ws.path}  (${ws.sessionIds.length})`);
    for (const id of ws.sessionIds) console.log(`   ${id}`);
  }
}

if (argv.includes('--list') || ids.length === 0) {
  listWorkspaces();
  if (ids.length === 0 && !argv.includes('--list')) {
    console.error('\n用法：node move-session.mjs <session-id> --to <工作区路径>');
    console.error('（新写法：dsh-session move <id...> --to <工作区> --apply）');
    process.exit(1);
  }
  process.exit(0);
}
if (!targetRef) {
  fail('缺少 --to <工作区路径>', loadWorkspaces(loadStore(dshPaths())).map((ws) => ws.path));
}

/* 兼容入口：默认写盘，只为保持老脚本的行为不变 */
const plan = planMove({ ids, to: targetRef });
console.log(`\n目标工作区：${plan.target.title}  ${plan.target.path}`);
for (const item of plan.sessions) {
  console.log(`\n${item.id}`);
  console.log(`  从：${item.fromWorkspace.title}  ${item.fromCwd}`);
  console.log(`  到：${plan.target.title}  ${item.toCwd}`);
  console.log(`  目录：${item.fromDir}`);
  console.log(`     → ${item.toDir}`);
  if (item.sidecar) console.log(`  附件：${item.sidecar.from}\n     → ${item.sidecar.to}`);
}
for (const line of plan.warnings) console.log(`  ! ${line}`);

if (dryRun) {
  console.log('\n[dry-run] 没有修改任何文件');
  process.exit(0);
}
if (!plan.sessions.length) {
  console.log('\n没有需要迁移的会话');
  process.exit(0);
}

try {
  const result = applyMove(plan);
  const backup = result.applied.find((item) => item.kind === 'store');
  console.log(`\n完成：移动 ${plan.sessions.length} 个会话${backup ? `（workspace.json 备份：${backup.to.split(/[\\/]/).pop()}）` : ''}`);
  console.log('重启 DeepSeek Harness 后生效（它只在启动时读 workspace.json）。');
  console.error('提示：move-session.mjs 已并入 dsh-session，新写法 dsh-session move <id...> --to <工作区> --apply');
} catch (error) {
  if (error instanceof CoreError) fail(error.message, error.hints);
  throw error;
}
