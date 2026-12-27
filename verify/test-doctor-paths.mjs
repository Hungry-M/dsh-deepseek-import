#!/usr/bin/env node
/**
 * test-doctor-paths.mjs — doctor 的「路径一致性」体检：工作区路径缺失 + 会话 header.cwd 异常
 *
 * 钉死的几条：
 *   1. 工作区登记路径不存在 → 「路径存在：<标题>」失败，doctor 退出码非 0
 *   2. 会话 header.cwd 缺失 → 「header.cwd 有效」失败（并点名会话 id）
 *   3. 会话 header.cwd 指向的目录不存在（stale）→ 「header.cwd 目录存在」失败
 *   4. 会话目录名 != projectKey(header.cwd) → 「项目目录与 cwd 一致」失败（DSH 会报会话损坏）
 *   5. 登记的会话 header.cwd 与工作区路径不符 → 原有「归属与 cwd 一致」仍生效
 *   6. workspace-root/change 把当前目录切到 header.cwd 树之外 → 「header.cwd 与当前目录一致」失败；
 *      worktree 落在 header.cwd 子目录里属于正常情况，不报
 *   7. 健康 fixture：全部通过，退出码 0（Unix 上跳过权限检查，Windows 上临时目录当前用户有完全控制）
 *   8. 只读：doctor 跑完不修改 workspace.json / 会话日志
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  cacheFileFor,
  dshPaths,
  projectKey,
  removeTree,
  writeSessionLog,
} from '../session-core.mjs';
import { runCli } from '../dsh-session.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const runJson = (argv) => {
  const lines = [];
  const result = runCli(argv, { log: (line) => lines.push(line), logError: (line) => lines.push(line) });
  const text = lines.join('\n');
  const start = text.indexOf('{');
  let json = null;
  try {
    json = start >= 0 ? JSON.parse(text.slice(start)) : null;
  } catch {
    json = null;
  }
  return { ...result, json, text };
};

/** 造一个结构合法（可被 doctor 逐帧解析）的 v4 会话；可缺 cwd、可带 workspace-root/change 事件 */
function makeSession(home, { id, cwd, projectDir, changeDirs = [], omitCwd = false, cache = true }) {
  const dir = path.join(home, 'sessions', projectDir ?? projectKey(cwd), id);
  fs.mkdirSync(dir, { recursive: true });
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: Date.now(),
    ...(omitCwd ? {} : { cwd }),
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'standard',
  };
  const events = [
    {
      type: 'system/message',
      seq: 0,
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        message: { role: 'system', content: [{ type: 'text', text: '历史来自导入。' }], source: { kind: 'system-prompt' }, id: `${id}-sys` },
      },
      surfaceOp: 'append',
    },
    {
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '你好' }], id: `${id}-u` } },
      surfaceOp: 'append',
    },
    {
      type: 'assistant/message',
      seq: 2,
      time: Date.now(),
      data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '收到' }], id: `${id}-a` } },
      surfaceOp: 'append',
    },
    ...changeDirs.map((nextCwd, index) => ({
      type: 'workspace-root/change',
      seq: 3 + index,
      time: Date.now(),
      data: { cwd: nextCwd },
    })),
  ];
  writeSessionLog(path.join(dir, 'session.v4.jsonl.zstd'), header, events);
  if (cache) {
    const cached = cacheFileFor(dshPaths(home), id);
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(
      cached,
      JSON.stringify({ version: 7, identity: { formatVersion: 4, createdAt: header.createdAt, cwd: cwd ?? null }, rows: {} }),
      'utf8'
    );
  }
}

function writeStore(home, workspaces) {
  const stamp = new Date().toISOString();
  const table = {};
  const ids = [];
  for (const [index, ws] of workspaces.entries()) {
    const id = `ws-${index}`;
    ids.push(id);
    table[id] = { path: ws.path, title: ws.title, sessionIds: ws.sessionIds ?? [], createdAt: stamp, updatedAt: stamp };
  }
  fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
  const storePath = path.join(home, 'storages', 'workspace.json');
  fs.writeFileSync(
    storePath,
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: ids[0], workspaceIds: ids, archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: table },
    }),
    'utf8'
  );
  return storePath;
}

const itemNamed = (doc, name) => (doc.json?.results ?? []).find((item) => item.name === name);
const itemsStarting = (doc, prefix) => (doc.json?.results ?? []).filter((item) => item.name.startsWith(prefix));

// ================================================================ 场景 A：多种路径异常
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doctor-paths-'));
const home = path.join(root, 'home');
process.env.DSH_HOME = home;

const wsExisting = path.join(root, '工作区 存在');
const wsOther = path.join(root, '别的 工作区');
const wsMissing = path.join(root, '被删的工作区');
const wsDeleted = path.join(root, '已删除的旧目录');
const wsWorktree = path.join(wsExisting, 'worktree-temp');
for (const dir of [wsExisting, wsOther, wsWorktree]) fs.mkdirSync(dir, { recursive: true });

const healthyId = 'session-10000000-1000-4000-8000-100000000001';
const missingPathId = 'session-20000000-2000-4000-8000-200000000002';
const staleId = 'session-30000000-3000-4000-8000-300000000003';
const mismatchId = 'session-40000000-4000-4000-8000-400000000004';
const noCwdId = 'session-50000000-5000-4000-8000-500000000005';
const currentDirId = 'session-60000000-6000-4000-8000-600000000006';
const worktreeId = 'session-70000000-7000-4000-8000-700000000007';

const storePath = writeStore(home, [
  { path: wsExisting, title: '存在的工作区', sessionIds: [healthyId, staleId, mismatchId, noCwdId, currentDirId, worktreeId] },
  { path: wsOther, title: '别的工作区', sessionIds: [] },
  { path: wsMissing, title: '消失的工作区', sessionIds: [missingPathId] },
]);

makeSession(home, { id: healthyId, cwd: wsExisting });
// 登记的工作区路径不存在：header.cwd 与登记一致，但目录已经不在了
makeSession(home, { id: missingPathId, cwd: wsMissing });
// stale header.cwd：目录被删/被移走（登记在 wsExisting，cwd 却是已删除的旧目录）
makeSession(home, { id: staleId, cwd: wsDeleted });
// 项目目录名与 projectKey(header.cwd) 不符：日志放在别的项目目录下，DSH 会报 corrupt session log
makeSession(home, { id: mismatchId, cwd: wsExisting, projectDir: projectKey(wsOther) });
// header 里完全没有 cwd
makeSession(home, { id: noCwdId, cwd: wsExisting, omitCwd: true });
// 当前目录被 workspace-root/change 切到了别的工作区（header.cwd 还是旧路径 → 归属错位）
makeSession(home, { id: currentDirId, cwd: wsExisting, changeDirs: [wsOther] });
// 当前目录只是 header.cwd 下面的 worktree：正常情况，不应报路径异常
makeSession(home, { id: worktreeId, cwd: wsExisting, changeDirs: [wsWorktree] });

const storeBefore = fs.readFileSync(storePath, 'utf8');
const doc = runJson(['doctor', '--json']);
const docText = runJson(['doctor']);

// ---- 退出码与总览
check('A doctor --json 退出码非 0', doc.exitCode === 1, String(doc.exitCode));
check('A doctor 判定不通过', doc.json?.ok === false && (doc.json?.failed ?? 0) > 0, String(doc.json?.failed));
check('A 文本模式退出码非 0 且列出失败项', docText.exitCode === 1 && /路径存在：消失的工作区/.test(docText.text), docText.text.slice(0, 200));

// ---- 工作区路径缺失（原有「路径存在」检查）
const missingWsItem = itemNamed(doc, '路径存在：消失的工作区');
check('A 缺失的工作区路径被「路径存在」判为失败', missingWsItem?.ok === false, JSON.stringify(missingWsItem));
check('A 失败项带出缺失路径', missingWsItem?.detail === wsMissing, missingWsItem?.detail);
check('A 存在的路径仍通过', itemNamed(doc, '路径存在：存在的工作区')?.ok === true);
check(
  'A 提示里点名缺失的工作区目录',
  (doc.json?.hints ?? []).some((line) => line.includes('工作区的目录不存在') && line.includes(wsMissing)),
  (doc.json?.hints ?? []).join(' / ')
);

// ---- header.cwd 缺失
check('A 汇总「header.cwd 有效」失败', itemNamed(doc, 'header.cwd 有效')?.ok === false, JSON.stringify(itemNamed(doc, 'header.cwd 有效')));
const noCwdItem = itemNamed(doc, `header.cwd 有效：${noCwdId.slice(0, 12)}`);
check('A 缺 cwd 的会话被单独列出', noCwdItem?.ok === false && noCwdItem.detail.includes('cwd'), JSON.stringify(noCwdItem));
check('A 健康会话不被算作缺 cwd', itemsStarting(doc, 'header.cwd 有效：').every((item) => item.name.includes(noCwdId.slice(0, 12))));

// ---- stale header.cwd（目录不存在）
check('A 汇总「header.cwd 目录存在」失败', itemNamed(doc, 'header.cwd 目录存在')?.ok === false);
const missingCwdItem = itemNamed(doc, `header.cwd 目录存在：${missingPathId.slice(0, 12)}`);
const staleCwdItem = itemNamed(doc, `header.cwd 目录存在：${staleId.slice(0, 12)}`);
check('A 工作区路径缺失的会话 cwd 也判为 stale', missingCwdItem?.ok === false && missingCwdItem.detail.includes(wsMissing), JSON.stringify(missingCwdItem));
check('A 已删除旧目录的 stale header.cwd 被列出', staleCwdItem?.ok === false && staleCwdItem.detail.includes(wsDeleted), JSON.stringify(staleCwdItem));
check(
  'A 健康会话 / worktree 会话不报 stale cwd',
  !itemNamed(doc, `header.cwd 目录存在：${healthyId.slice(0, 12)}`) && !itemNamed(doc, `header.cwd 目录存在：${worktreeId.slice(0, 12)}`)
);
check(
  'A stale 提示建议 workspace-move / Junction',
  (doc.json?.hints ?? []).some((line) => line.includes('header.cwd 目录不存在') && line.includes('workspace-move')),
  (doc.json?.hints ?? []).join(' / ')
);

// ---- 会话目录名与 projectKey(header.cwd) 不符
check('A 汇总「项目目录与 cwd 一致」失败', itemNamed(doc, '项目目录与 cwd 一致')?.ok === false);
const mismatchItem = itemNamed(doc, `项目目录与 cwd 一致：${mismatchId.slice(0, 12)}`);
check(
  'A 项目目录与 projectKey(header.cwd) 不符被列出',
  mismatchItem?.ok === false &&
    mismatchItem.detail.includes(projectKey(wsOther)) &&
    mismatchItem.detail.includes(projectKey(wsExisting)) &&
    /corrupt session log/.test(mismatchItem.detail),
  JSON.stringify(mismatchItem)
);
check(
  'A 目录名正确的会话不报项目目录错误',
  itemsStarting(doc, '项目目录与 cwd 一致：').every((item) => item.name.includes(mismatchId.slice(0, 12)))
);
check(
  'A 项目目录不一致的提示说明 DSH 会报会话损坏',
  (doc.json?.hints ?? []).some((line) => line.includes('projectKey(header.cwd)') && line.includes('会话损坏')),
  (doc.json?.hints ?? []).join(' / ')
);

// ---- 当前目录（workspace-root/change）离开 header.cwd 所在目录树
check('A 汇总「header.cwd 与当前目录一致」失败', itemNamed(doc, 'header.cwd 与当前目录一致')?.ok === false);
const currentDirItem = itemNamed(doc, `header.cwd 与当前目录一致：${currentDirId.slice(0, 12)}`);
check(
  'A 当前目录切到别的工作区被列出',
  currentDirItem?.ok === false && currentDirItem.detail.includes(wsOther) && currentDirItem.detail.includes(wsExisting),
  JSON.stringify(currentDirItem)
);
check(
  'A header.cwd 子目录里的 worktree 不算当前目录异常',
  !itemNamed(doc, `header.cwd 与当前目录一致：${worktreeId.slice(0, 12)}`) &&
    itemsStarting(doc, 'header.cwd 与当前目录一致：').every((item) => item.name.includes(currentDirId.slice(0, 12)))
);

// ---- 原有「归属与 cwd 一致」检查保持兼容，且 stale 会话也被它抓到
const driftItems = itemsStarting(doc, '归属与 cwd 一致');
check('A 原有「归属与 cwd 一致」单列出 stale 会话（汇总 + 明细）', driftItems.length === 2, JSON.stringify(driftItems.map((item) => item.name)));
check(
  'A stale 会话同时被原有归属检查判为失败',
  driftItems.some((item) => !item.ok && item.name.includes(staleId.slice(0, 12))),
  JSON.stringify(driftItems)
);

// ---- 其它检查不应被误伤
check('A 登记与磁盘一致仍通过', itemNamed(doc, '登记与磁盘一致')?.ok === true, itemNamed(doc, '登记与磁盘一致')?.detail);
check('A 日志均可解析仍通过', itemNamed(doc, '日志均可解析')?.ok === true);
check('A system 头不缺仍通过', itemNamed(doc, 'system 头不缺')?.ok === true);
check('A 侧栏标题缓存仍通过（fixture 都给建了缓存）', itemNamed(doc, '侧栏标题缓存')?.ok === true, itemNamed(doc, '侧栏标题缓存')?.detail);
check('A 会话总数是 7', /^7 个/.test(itemNamed(doc, '会话总数')?.detail ?? ''), itemNamed(doc, '会话总数')?.detail);

// ---- 只读：doctor 不改任何文件
check('A doctor 只读，不改 workspace.json', fs.readFileSync(storePath, 'utf8') === storeBefore);

removeTree(root);

// ================================================================ 场景 B：健康 fixture 全部通过、退出码 0
const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doctor-healthy-'));
const homeB = path.join(rootB, 'home');
process.env.DSH_HOME = homeB;
const wsHealthy = path.join(rootB, '健康 工作区');
fs.mkdirSync(wsHealthy, { recursive: true });
const healthyBId = 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
writeStore(homeB, [{ path: wsHealthy, title: 'healthy', sessionIds: [healthyBId] }]);
makeSession(homeB, { id: healthyBId, cwd: wsHealthy });

const healthy = runJson(['doctor', '--json']);
const healthyText = runJson(['doctor']);
check('B 健康 fixture 退出码 0', healthy.exitCode === 0, String(healthy.exitCode));
check('B 健康 fixture doctor.ok=true', healthy.json?.ok === true && healthy.json?.failed === 0, JSON.stringify((healthy.json?.results ?? []).filter((i) => !i.ok)));
check(
  'B 健康 fixture 新增路径检查全部通过',
  ['header.cwd 有效', '项目目录与 cwd 一致', 'header.cwd 目录存在', 'header.cwd 与当前目录一致'].every(
    (name) => itemNamed(healthy, name)?.ok === true
  ),
  ['header.cwd 有效', '项目目录与 cwd 一致', 'header.cwd 目录存在', 'header.cwd 与当前目录一致']
    .map((name) => `${name}=${itemNamed(healthy, name)?.ok}`)
    .join(' ')
);
check('B 健康 fixture 文本模式显示「全部通过」', healthyText.exitCode === 0 && /全部通过/.test(healthyText.text));
removeTree(rootB);

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
