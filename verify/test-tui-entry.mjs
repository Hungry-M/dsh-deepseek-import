/**
 * 0.5.2 入口回归：`dsh-import-tui` bin、`dsh-import --tui`、扩展的「复制导入命令」。
 *
 * 入口可发现性是 0.5.2 的主题：用户导出后不应该再靠猜工作区里的 cmd。
 * 这里用隔离的 DSH_HOME 跑真实子进程，不碰用户的真实 profile。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';

import { readSessionLog } from '../session-core.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));

assert.equal(pkg.bin['dsh-import'], './dsh-import.mjs');
assert.equal(pkg.bin['dsh-import-tui'], './dsh-import-tui.mjs');
assert.ok(pkg.files.includes('dsh-import-tui.mjs'));
assert.ok(pkg.files.includes('selection.mjs'));
assert.ok(pkg.files.includes('host-process.mjs'));
assert.match(fs.readFileSync(path.join(repo, 'dsh-import-tui.mjs'), 'utf8'), /^#!\/usr\/bin\/env node\r?\n/);
console.log('PASS  package.json 暴露 dsh-import-tui，TUI 带 shebang 且在发布清单里');

const help = spawnSync(process.execPath, [path.join(repo, 'dsh-import.mjs'), '--help'], {
  cwd: repo,
  encoding: 'utf8',
  timeout: 30000,
});
assert.equal(help.status, 0, help.stderr);
assert.match(help.stdout, /--tui/);
assert.match(help.stdout, /dsh-import-tui/);
console.log('PASS  dsh-import --help 列出 --tui 与 dsh-import-tui');

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(repo, 'edge-extension/popup-selection.js'), 'utf8'), sandbox);
const popupSelection = sandbox.DshPopupSelection;
assert.equal(popupSelection.IMPORT_COMMAND, 'dsh-import-tui');
assert.equal(typeof popupSelection.checkedAfterRender, 'function');
const popupHtml = fs.readFileSync(path.join(repo, 'edge-extension/popup.html'), 'utf8');
const popupJs = fs.readFileSync(path.join(repo, 'edge-extension/popup.js'), 'utf8');
assert.match(popupHtml, /id="copyCommand"/);
assert.match(popupJs, /DshPopupSelection\.IMPORT_COMMAND/);
assert.match(popupHtml, /dsh-import-tui/);
assert.match(popupJs, /dsh-import-tui/);
console.log('PASS  扩展提供「复制导入命令」并指向 dsh-import-tui');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tui-entry-'));
try {
  const home = path.join(tmp, 'home');
  const ws = path.join(tmp, 'workspace');
  fs.mkdirSync(path.join(home, 'storages'), { recursive: true });
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  fs.mkdirSync(ws, { recursive: true });

  const store = {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'ws-default', workspaceIds: ['ws-default'] },
    tables: {
      workspaces: {
        'ws-default': {
          path: ws,
          title: 'default-workspace',
          sessionIds: [],
          createdAt: '2026-12-19T00:00:00.000Z',
          updatedAt: '2026-12-19T00:00:00.000Z',
        },
      },
    },
  };
  const storePath = path.join(home, 'storages', 'workspace.json');
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2) + '\n');

  const fixture = path.join(tmp, 'two-conversations.json');
  fs.writeFileSync(
    fixture,
    JSON.stringify({
      format: 'dsh-deepseek-export',
      version: 1,
      exportedAt: '2026-12-19T00:00:00.000Z',
      source: 'test',
      conversations: [
        { id: 'first-id', title: '第一篇', messages: [{ role: 'user', content: 'first-question-sentinel' }] },
        { id: 'second-id', title: '第二篇', messages: [{ role: 'user', content: 'second-question-sentinel' }] },
      ],
    })
  );
  // 固定 TUI 语言，避免依赖仓库根目录 / 用户目录的 import.config.json
  const env = { ...process.env, DSH_HOME: home, DSH_IMPORT_LANG: 'zh' };

  function runCliTui(answers, tag, args = ['--tui']) {
    const input = path.join(tmp, `${tag}.in`);
    const output = path.join(tmp, `${tag}.out`);
    const errors = path.join(tmp, `${tag}.err`);
    fs.writeFileSync(input, answers);
    const fds = [fs.openSync(input, 'r'), fs.openSync(output, 'w'), fs.openSync(errors, 'w')];
    let result;
    try {
      result = spawnSync(process.execPath, [path.join(repo, 'dsh-import.mjs'), ...args], {
        cwd: repo,
        env,
        stdio: fds,
        timeout: 60000,
      });
    } finally {
      for (const fd of fds) fs.closeSync(fd);
    }
    assert.equal(result.error, undefined, `--tui 子进程出错：${result.error}`);
    return {
      status: result.status,
      stdout: fs.readFileSync(output, 'utf8').replace(/\x1b\[[0-9;]*m/g, ''),
      stderr: fs.readFileSync(errors, 'utf8'),
    };
  }

  function sessionFiles() {
    return fs.readdirSync(path.join(home, 'sessions'), { recursive: true }).filter((name) => name.endsWith('session.v4.jsonl.zstd'));
  }

  // 1) `dsh-import --tui` 确实进了 TUI；空回车取消，不写任何会话。
  const canceled = runCliTui(`${fixture}\n\n`, 'cancel');
  assert.equal(canceled.status, 0, canceled.stderr || canceled.stdout);
  assert.match(canceled.stdout, /直接回车取消/);
  assert.match(canceled.stdout, /没有选中任何对话/);
  assert.equal(sessionFiles().length, 0);
  assert.equal(JSON.parse(fs.readFileSync(storePath, 'utf8')).tables.workspaces['ws-default'].sessionIds.length, 0);
  console.log('PASS  dsh-import --tui 进入 TUI；空回车取消不写盘');

  // 1b) --tui 与其它导入参数并用必须被拒绝，不能静默忽略 --dry-run 后写盘。
  const conflict = runCliTui(`${fixture}\n2\n\n\n`, 'tui-conflict', ['--tui', '--dry-run']);
  assert.equal(conflict.status, 2, conflict.stderr || conflict.stdout);
  assert.match(conflict.stderr, /--tui 只能单独使用/);
  assert.equal(sessionFiles().length, 0);
  assert.equal(JSON.parse(fs.readFileSync(storePath, 'utf8')).tables.workspaces['ws-default'].sessionIds.length, 0);
  console.log('PASS  --tui 与 --dry-run 等参数并用被拒绝，不写任何会话');

  // 2) 明确选第 2 条：只导入它，并登记到回车选中的默认工作区。
  const selected = runCliTui(`${fixture}\n2\n\n\n`, 'second');
  assert.equal(selected.status, 0, selected.stderr || selected.stdout);
  assert.match(selected.stdout, /待导入对话：1 个/);
  assert.match(selected.stdout, /✓ 第二篇/);
  assert.doesNotMatch(selected.stdout, /✓ 第一篇/);
  const files = sessionFiles();
  assert.equal(files.length, 1);
  const session = readSessionLog(path.join(home, 'sessions', files[0]));
  const userText = session.events
    .filter((event) => event.type === 'user/message')
    .map((event) => (event.data?.content || []).map((part) => part.text || '').join(''))
    .join('\n');
  assert.match(userText, /second-question-sentinel/);
  assert.doesNotMatch(userText, /first-question-sentinel/);
  const registered = JSON.parse(fs.readFileSync(storePath, 'utf8')).tables.workspaces['ws-default'].sessionIds;
  assert.deepEqual(registered, [session.header.id]);
  console.log('PASS  dsh-import --tui 选 2 只导入第二篇并登记');

  console.log('\n全部通过');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
