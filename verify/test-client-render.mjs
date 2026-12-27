#!/usr/bin/env node
/**
 * test-client-render.mjs — 客户端组件的无浏览器渲染冒烟（0.6）。
 *
 * 用最小 hooks 驱动器在 vm 里执行 client.js 的真实组件函数：
 *   ImportSessionsRow → 点击打开 → ImportDialog 初始（idle）树，含 portal / 无 portal 两种；
 * 断言中文文案、拖放区、关闭/取消按钮、aria 与最小 props 不崩。
 * 这不是真实 DOM/视觉验收（渲染器/CSS 布局仍需在 DSH 界面确认）；它补的是「组件函数一调用就抛」的空白。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

let currentHooks = {
  useState: () => { throw new Error('hooks not installed'); },
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useMemo: (fn) => fn(),
  useId: () => 'r0',
};
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  Fragment: 'Fragment',
  useState: (...args) => currentHooks.useState(...args),
  useEffect: (...args) => currentHooks.useEffect(...args),
  useRef: (...args) => currentHooks.useRef(...args),
  useMemo: (...args) => currentHooks.useMemo(...args),
  useId: (...args) => currentHooks.useId(...args),
};

function makeHooks() {
  const ctx = { states: [], refs: [], idx: 0, effects: [] };
  return {
    reset() {
      ctx.idx = 0;
      ctx.effects.length = 0;
    },
    useState(init) {
      const i = ctx.idx++;
      if (!(i in ctx.states)) ctx.states[i] = typeof init === 'function' ? init() : init;
      return [ctx.states[i], (value) => { ctx.states[i] = typeof value === 'function' ? value(ctx.states[i]) : value; }];
    },
    useRef(init) {
      const i = ctx.idx++;
      if (!(i in ctx.refs)) ctx.refs[i] = { current: init };
      return ctx.refs[i];
    },
    useEffect(fn) {
      ctx.idx++;
      ctx.effects.push(fn);
    },
    useMemo(fn) {
      ctx.idx++;
      return fn();
    },
    useId() {
      return 'r0';
    },
  };
}

function withHooks(hooks, fn) {
  const prev = currentHooks;
  currentHooks = hooks;
  try { return fn(); } finally { currentHooks = prev; }
}

function walk(node, fn) {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, fn);
    return;
  }
  if (node.type) {
    fn(node);
    for (const child of node.children || []) walk(child, fn);
  }
}

function texts(tree) {
  const out = [];
  walk(tree, (node) => {
    for (const child of node.children || []) {
      if (typeof child === 'string' || typeof child === 'number') out.push(String(child));
    }
  });
  return out;
}

function find(tree, pred) {
  let found = null;
  walk(tree, (node) => { if (!found && pred(node)) found = node; });
  return found;
}

const sandbox = {
  window: {},
  document: undefined,
  console,
  setTimeout: () => 1,
  clearTimeout: () => {},
  Intl, URL, URLSearchParams, AbortController, TextDecoder, TextEncoder, Promise, Set, Map, WeakMap, JSON, Math, Number, String, Array, Object, Error, RegExp, Date,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
let captured = null;
sandbox.window.__ModuleLoader__ = { load: (mod) => { captured = mod; } };
vm.runInContext(source, sandbox, { filename: 'client.js' });

check('vm：捕获模块并装配', captured?.id === 'dsh-deepseek-import' && typeof captured.factory === 'function');

let dicts = null;
let RegisteredRow = null;
const mod = captured.factory((name) => {
  if (name === 'react') return fakeReact;
  throw new Error(`unexpected require: ${name}`);
});
mod.apply({
  effect: (fn) => fn(),
  locale: { register: (ns, d) => { dicts = d; return () => {}; }, getSnapshot: () => ({ active: 'zh' }) },
  slots: { inject: (n, fn) => fn(), register: (opts, component) => { RegisteredRow = component; return () => {}; } },
  sessions: {},
  logger: { warn() {} },
});
const zh = dicts?.zh || {};
check('注册出 row 组件 + zh 文案', typeof RegisteredRow === 'function' && zh['settings.title'] === '导入 DeepSeek 对话' && zh['dialog.drop'] === '将文件拖到此处，或点击选择');

// ---------------------------------------------------------------- Row 初始渲染
const t = (key) => zh[key];
const props = {
  t,
  useWorkspaces: (sel) => sel({ items: [{ workspaceId: 'ws1', path: 'D:\\demo', title: '演示工作区', sessionIds: [] }] }),
  useSessions: (sel) => sel({ byId: { s1: { id: 's1', retainedBy: { mainView: 1 } } } }),
  refreshSessions: () => Promise.resolve(),
  refreshSoon: () => {},
  formatDate: () => '2026-12-28',
  formatTime: () => '12:00',
  useDocumentPortal: () => null,
};
const rowHooks = makeHooks();
let rowTree = null;
let rowError = null;
try {
  rowHooks.reset();
  rowTree = withHooks(rowHooks, () => RegisteredRow(props));
} catch (error) {
  rowError = error;
}
const rowText = rowError ? '' : texts(rowTree).join(' | ');
check('row：初始渲染不抛错，含标题/描述/按钮文案', rowError === null && rowText.includes(zh['settings.title']) && rowText.includes(zh['settings.description']) && rowText.includes(zh['settings.action']), rowError?.stack || rowText);
const openBtn = rowError ? null : find(rowTree, (n) => n.props?.['data-ddi'] === 'open-dialog');
check('row：按钮带 data-ddi=open-dialog 与 onClick', Boolean(openBtn) && openBtn.type === 'button' && typeof openBtn.props.onClick === 'function');

// ---------------------------------------------------------------- 点击打开 → 弹窗 idle
let dialogEl = null;
if (openBtn) {
  openBtn.props.onClick();
  rowHooks.reset();
  const tree2 = withHooks(rowHooks, () => RegisteredRow(props));
  dialogEl = find(tree2, (n) => typeof n.type === 'function' && n.type.name === 'ImportDialog');
}
check('row：点击后渲染 ImportDialog 元素', Boolean(dialogEl));

function renderDialog(extraProps) {
  const hooks = makeHooks();
  hooks.reset();
  return withHooks(hooks, () => dialogEl.type({ ...dialogEl.props, ...extraProps }));
}

let dialogTree = null;
let dialogError = null;
try {
  dialogTree = renderDialog({});
} catch (error) {
  dialogError = error;
}
const dialogText = dialogError ? '' : texts(dialogTree).join(' | ');
check('dialog：idle 初始渲染不抛错，含标题/拖放文案/提示/取消', dialogError === null && dialogText.includes(zh['dialog.title']) && dialogText.includes(zh['dialog.drop']) && dialogText.includes(zh['dialog.dropHint']) && dialogText.includes(zh['dialog.cancel']), dialogError?.stack || dialogText.slice(0, 400));
const closeBtn = dialogError ? null : find(dialogTree, (n) => n.props?.['aria-label'] === zh['dialog.close']);
const dropZone = dialogError ? null : find(dialogTree, (n) => String(n.props?.className || '').includes('ddi-drop'));
check('dialog：有关闭按钮（aria-label）与拖放区', Boolean(closeBtn) && Boolean(dropZone), JSON.stringify({ close: Boolean(closeBtn), drop: Boolean(dropZone) }));
check('dialog：带 role=dialog/aria-modal 与焦点初始位置', (() => {
  const dlg = dialogError ? null : find(dialogTree, (n) => n.props?.role === 'dialog');
  return Boolean(dlg) && String(dlg.props['aria-modal']) === 'true' && dlg.props.tabIndex === -1 && Boolean(dlg.props['aria-labelledby']);
})(), JSON.stringify(dialogError ? null : find(dialogTree, (n) => n.props?.role === 'dialog')?.props));

// portal 变体：useDocumentPortal 返回的 Portal 组件包裹 overlay
let portalError = null;
let portalTree = null;
try {
  portalTree = renderDialog({ useDocumentPortal: () => function Portal(p) { return p.children; } });
} catch (error) {
  portalError = error;
}
const portalNode = portalError ? null : find(portalTree, (n) => typeof n.type === 'function' && n.type.name === 'Portal');
check('dialog：useDocumentPortal 可用时用 Portal 包裹', portalError === null && Boolean(portalNode), portalError?.stack || 'no portal node');

// 最小 props（无 workspaces/sessions/portal）：不崩、保留拖放区
let minimalError = null;
let minimalText = '';
try {
  const tree = renderDialog({ useWorkspaces: undefined, useSessions: undefined, useDocumentPortal: undefined, refreshSessions: undefined, refreshSoon: undefined, formatDate: undefined, formatTime: undefined });
  minimalText = texts(tree).join(' | ');
} catch (error) {
  minimalError = error;
}
check('dialog：缺省 hooks（无工作区/会话/portal）也不崩', minimalError === null && minimalText.includes(zh['dialog.drop']), minimalError?.stack || minimalText.slice(0, 200));

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok || !item.detail ? '' : ` (${item.detail})`}`);
}
const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
