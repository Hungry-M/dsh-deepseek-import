#!/usr/bin/env node
/**
 * remove-session.mjs — 兼容入口，逻辑已并入 `dsh-session delete`（session-core.mjs）
 *
 * 保留这个文件只为不打断已有的脚本/文档用法；新写法：
 *   npx dsh-session delete <id> [<id>...] --apply
 *
 * 与 `dsh-session delete` 的唯一区别：这里**默认就删**（历史行为），
 * 加 --dry-run 才只看不动。
 *
 * 用法：
 *   node remove-session.mjs <session-id> [<session-id>...] [--dry-run]
 *   node remove-session.mjs --list-imported      # 列出 .dsh-imported 下的会话
 */

import fs from 'node:fs';
import path from 'node:path';

import { CoreError, applyDelete, dshPaths, loadStore, loadWorkspaces, planDelete } from './session-core.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const ids = args.filter((arg) => !arg.startsWith('--'));

if (args[0] === '--list-imported') {
  for (const ws of loadWorkspaces(loadStore(dshPaths()))) {
    if (!ws.path) continue;
    const root = path.join(ws.path, '.dsh-imported');
    if (!fs.existsSync(root)) continue;
    // 只认会话目录：.gitignore 之类同级的杂项不算
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue;
      console.log(`${entry.name}\t${root}`);
    }
  }
  process.exit(0);
}

if (!ids.length) {
  console.error('用法：node remove-session.mjs <session-id> [--dry-run]');
  console.error('（新写法：dsh-session delete <id...> --apply）');
  process.exit(1);
}

const plan = planDelete({ ids });
for (const item of plan.sessions) {
  console.log(`\n${item.id}`);
  console.log(`  会话目录 : ${item.dirs.length ? item.dirs.join(', ') : '（无）'}`);
  console.log(`  附件目录 : ${item.sidecars.length ? item.sidecars.join(', ') : '（无）'}`);
  console.log(`  投影缓存 : ${item.cache ?? '（无）'}`);
  console.log(`  登记于   : ${item.registered.length ? item.registered.map((ws) => ws.title).join(', ') : '（无）'}`);
}
for (const line of plan.warnings) console.log(`  ! ${line}`);

if (dryRun) {
  console.log('\n[dry-run] 没有修改任何文件');
  process.exit(0);
}
if (!plan.sessions.length) {
  console.error('\n没有找到可删除的会话');
  process.exit(1);
}

try {
  const result = applyDelete(plan);
  const backup = result.applied.find((item) => item.kind === 'store');
  if (backup) console.log(`\nworkspace.json 已更新（备份：${backup.to.split(/[\\/]/).pop()}）`);
  for (const line of result.warnings) console.error(`  ! ${line}`);
  console.log('请完全退出并重启 DeepSeek Harness，列表才会刷新。');
  console.error('提示：remove-session.mjs 已并入 dsh-session，新写法 dsh-session delete <id...> --apply');
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  if (error instanceof CoreError) {
    console.error(`✗ ${error.message}`);
    for (const hint of error.hints ?? []) console.error(`  · ${hint}`);
    process.exit(1);
  }
  throw error;
}
