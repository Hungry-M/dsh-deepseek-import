/**
 * 导入防误选 / 防覆盖的回归测试（隔离 DSH_HOME，不触碰真实 profile）。
 *
 * 事故背景：
 * - 多选时空回车曾等于 all；用户以为「默认只选一个」，实际整份导出都被导入。
 * - 独立导入器曾在 DSH 运行时写 workspace.json；DSH 之后从内存整份写回，
 *   抹掉新会话登记，会话显示为「未分组」。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

import { parseSelection } from '../selection.mjs';
import {
  findRunningDsh,
  isHostCommand,
  isHostProcessName,
  parseHostPidOutput,
  shouldProbeHost,
  workspaceWriteBlockers,
} from '../host-process.mjs';
import { IMPORT_ERROR_CODES } from '../import-errors.mjs';
import { readSessionLog } from '../session-core.mjs';

console.log('PASS  多选空回车不再隐式全选：', JSON.stringify(parseSelection('', 2)));
assert.deepEqual(parseSelection('', 2), []);
assert.deepEqual(parseSelection('   ', 2), []);
assert.deepEqual(parseSelection('2', 2), [2]);
assert.deepEqual(parseSelection('1,2', 2), [1, 2]);
assert.deepEqual(parseSelection('all', 2), [1, 2]);
assert.deepEqual(parseSelection('*', 2), [1, 2]);
assert.deepEqual(parseSelection('1-2', 2), [1, 2]);
assert.deepEqual(parseSelection('1，2', 2), [1, 2]);
assert.deepEqual(parseSelection('3', 2), []);
console.log('PASS  显式编号、区间、all 仍可用');

assert.equal(IMPORT_ERROR_CODES.HOST_RUNNING, 'host-running');
assert.deepEqual(parseHostPidOutput('27656\r\n49084\r\n'), ['27656', '49084']);
assert.deepEqual(parseHostPidOutput(' 27656 \n27656\nnot-a-pid\n'), ['27656']);
assert.ok(Array.isArray(findRunningDsh()), '进程探测不应抛错');
console.log('PASS  运行中宿主错误码与进程输出解析');

// Linux /proc/<pid>/comm 只留 15 个字符；Windows 进程名与 node 启动的 dsh CLI 都要认。
for (const name of ['DeepSeek Harness', 'DeepSeek Harne', 'deepseek-harness', 'deepseek-harnes', 'dsh', 'dsh.exe']) {
  assert.equal(isHostProcessName(name), true, `应识别为 DSH：${name}`);
}
for (const name of ['node', 'dsh-import', 'dsh-session', 'notepad.exe']) {
  assert.equal(isHostProcessName(name), false, `不应识别为 DSH：${name}`);
}
assert.equal(isHostCommand(['node', '/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', 'web']), true);
assert.equal(isHostCommand(['node', '/opt/other-tool/bin.js']), false);
console.log('PASS  进程名匹配覆盖 15 字符截断、.exe 与 node 启动的 dsh CLI');

// 写入保护决策：只有「非临时 DSH_HOME + 非 dry-run + 非 insideHost」才需要探测 / 拦截。
const probeTmp = path.join(os.tmpdir(), 'dsh-probe-root');
const homeInsideTmp = path.join(probeTmp, 'home');
const homeOutsideTmp = path.resolve(os.tmpdir(), '..', 'dsh-outside-home');
assert.equal(shouldProbeHost({ dshHome: homeInsideTmp, tmpDir: probeTmp }), false);
assert.equal(shouldProbeHost({ dshHome: homeOutsideTmp, tmpDir: probeTmp }), true);
assert.equal(shouldProbeHost({ dshHome: homeOutsideTmp, tmpDir: probeTmp, insideHost: true }), false);
assert.equal(shouldProbeHost({ dshHome: homeOutsideTmp, tmpDir: probeTmp, dryRun: true }), false);
assert.equal(shouldProbeHost({ dshHome: homeOutsideTmp, tmpDir: probeTmp, register: false }), false);
assert.equal(
  shouldProbeHost({ dshHome: `${probeTmp}2`, tmpDir: probeTmp }),
  true,
  '同前缀的兄弟目录不能被当成临时目录'
);
assert.deepEqual(workspaceWriteBlockers({ dshHome: homeOutsideTmp, tmpDir: probeTmp, pids: ['11', '22'] }), ['11', '22']);
assert.deepEqual(workspaceWriteBlockers({ dshHome: homeInsideTmp, tmpDir: probeTmp, pids: ['11'] }), []);
console.log('PASS  写入保护只在非临时 DSH_HOME 生效，临时目录 / dry-run / insideHost 放行');

const extensionSandbox = {};
vm.createContext(extensionSandbox);
vm.runInContext(fs.readFileSync(path.resolve(import.meta.dirname, '../edge-extension/popup-selection.js'), 'utf8'), extensionSandbox);
const checkedAfterRender = extensionSandbox.DshPopupSelection.checkedAfterRender;
assert.equal(checkedAfterRender(new Set(), 'a', false), false);
assert.equal(checkedAfterRender(new Set(['a']), 'a', false), false, '首次打开不应沿用旧勾选');
assert.equal(checkedAfterRender(new Set(), 'a', true), false, '空勾选在重绘后仍为空');
assert.equal(checkedAfterRender(new Set(['a']), 'a', true), true);
assert.equal(checkedAfterRender(new Set(['a']), 'b', true), false, '新捕获默认不勾选');
console.log('PASS  扩展首次不预选，自动重绘保留当前勾选（含空集）');

const repo = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-import-safety-'));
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

  function runTui(answers, tag) {
    const input = path.join(tmp, `${tag}.in`);
    const output = path.join(tmp, `${tag}.out`);
    const errors = path.join(tmp, `${tag}.err`);
    fs.writeFileSync(input, answers);
    const fds = [fs.openSync(input, 'r'), fs.openSync(output, 'w'), fs.openSync(errors, 'w')];
    let result;
    try {
      result = spawnSync(process.execPath, [path.join(repo, 'dsh-import-tui.mjs')], {
        cwd: repo,
        env,
        stdio: fds,
        timeout: 60000,
      });
    } finally {
      for (const fd of fds) fs.closeSync(fd);
    }
    assert.equal(result.error, undefined, `TUI 子进程出错：${result.error}`);
    return {
      status: result.status,
      stdout: fs.readFileSync(output, 'utf8').replace(/\x1b\[[0-9;]*m/g, ''),
      stderr: fs.readFileSync(errors, 'utf8'),
    };
  }

  function sessionFiles() {
    return fs.readdirSync(path.join(home, 'sessions'), { recursive: true }).filter((name) => name.endsWith('session.v4.jsonl.zstd'));
  }

  // 1) 预览后直接回车：取消，不写会话也不登记。
  const canceled = runTui(`${fixture}\n\n`, 'cancel');
  assert.equal(canceled.status, 0, canceled.stderr || canceled.stdout);
  assert.match(canceled.stdout, /直接回车取消/);
  assert.match(canceled.stdout, /没有选中任何对话/);
  assert.equal(sessionFiles().length, 0);
  assert.equal(JSON.parse(fs.readFileSync(storePath, 'utf8')).tables.workspaces['ws-default'].sessionIds.length, 0);
  console.log('PASS  TUI 多选空回车取消，不写任何会话');

  // 2) 明确选第 2 条：只创建它；选中的对话 -> 选默认工作区（回车）仍照常工作。
  const selected = runTui(`${fixture}\n2\n\n\n`, 'second');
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
  console.log('PASS  明确选 2 只导入第二篇，并登记到回车选中的默认工作区');
  console.log('\n全部通过');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
