#!/usr/bin/env node
/**
 * test-client-module.mjs — 0.6 E：客户端模块 client.js 的静态与装配检查（不需要浏览器）。
 *
 * 校验：__ModuleLoader__.load 包装 / 包 id / 无 import·export·JSX / 仅 require('react') /
 * 路由与 slot 常量 / locale 注册 / slot 注册（order 92, id, locale, inject）/ meta stylesheets /
 * 主题 token（无字面色）/ 无 Harness primitives 依赖 / 最小 ctx 不抛错。
 * 真实渲染与交互在 DSH 里人工验证（见 HANDOFF）。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

// ---------------------------------------------------------------- 静态
check('在模块作用域调用 window.__ModuleLoader__.load({（样式表常量可前置）', /^[\s\S]{0,22000}window\.__ModuleLoader__\.load\(\{/.test(source) && /window\.__ModuleLoader__\.load\(\{\s*\n\s*id:\s*'dsh-deepseek-import'/.test(source));
check('模块 id 是包名 dsh-deepseek-import', /id:\s*'dsh-deepseek-import'/.test(source));
check('没有顶层 import / export 语句', !/^\s*(?:import|export)\s/m.test(source), (source.match(/^\s*(?:import|export)\s.*/m) || [''])[0]);
check('没有 JSX 语法痕迹（React.createElement 手写）', !/<(?:div|span|button|input|section|dialog)\b[^>]*>/.test(source));
check('没有 require Harness 私有包 / primitives', !/require\(['"]@deepseek-ai\//.test(source) && !/dsh-client-ui-primitives/.test(source));
check('可选 require 只有 react / react-dom（runtime 兼容）', (() => {
  const reqs = [...source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  return reqs.every((r) => ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'].includes(r));
})(), JSON.stringify([...source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1])));
check('引用三条路由（inspect / import / stop）', source.includes('api/dsh-deepseek-import/inspect') && source.includes('api/dsh-deepseek-import/import') && source.includes('api/dsh-deepseek-import/stop'));
check('引用 settings.general.group.data.item 且 id 为 dsh-deepseek-import', source.includes('settings.general.group.data.item') && /ROW_ID\s*=\s*'dsh-deepseek-import'/.test(source));
check('支持 __DSH_TRANSPORT__ 载体与 XHR 回退', source.includes('__DSH_TRANSPORT__') && /XMLHttpRequest/.test(source));
check('停止三选项：keep / discard / 继续', /'keep'/.test(source) && /'discard'/.test(source) && /stopPanelOpen/.test(source));
check('导入结束后刷新会话（sessions.refresh + 延后刷新）', /sessions\.refresh/.test(source) && /refreshSoon/.test(source));
check('使用 useDocumentPortal + 自带弹窗（无 shell.overlay 依赖）', source.includes('useDocumentPortal') && !source.includes('shell.overlay'));
check('CSS 只用主题 token（无 #hex / rgb() / hsl() 字面色）', (() => {
  const css = source.match(/const DDI_CSS = `([\s\S]*?)`;/)?.[1] ?? '';
  return css.length > 500 && !/#[0-9a-fA-F]{3,8}\b/.test(css) && !/rgba?\(/.test(css) && !/hsla?\(/.test(css) && css.includes('var(--dsw-');
})(), 'css');
check('CSS 有 ddi- 前缀类', source.includes('.ddi-row') && source.includes('.ddi-dialog'));

// ---------------------------------------------------------------- 包清单
check('package 声明 dsh.client（platform=web）', pkg.dsh?.client?.platform === 'web' && Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.length > 0);
check('package exports["./client"] = "./client.js"', pkg.exports?.['./client'] === './client.js');
check('package files 含 client.js 与 0.6 新模块', ['client.js', 'host-import.mjs', 'host-routes.mjs', 'staging.mjs', 'search-links.mjs', 'official-archive.mjs', 'attachment-plan.mjs', 'import-ledger.mjs', 'estimate.mjs', 'ndjson.mjs', 'archive-writer.mjs', 'picker-model.mjs'].every((f) => pkg.files.includes(f)), JSON.stringify(pkg.files));
check('package files 不含 verify / docs/misc / 测试', !(pkg.files || []).some((f) => f.startsWith('verify') || f.includes('docs/misc')));

// ---------------------------------------------------------------- vm 装配
const registrations = [];
const locales = [];
const effects = [];
const slotsInjected = [];
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (initial) => ({ current: initial }),
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useId: () => 'id',
  Fragment: 'Fragment',
};
const sandbox = {
  window: {},
  document: undefined,
  console,
  setTimeout: (fn) => { return 1; },
  clearTimeout: () => {},
  Intl,
  URL,
  URLSearchParams,
  AbortController,
  TextDecoder,
  TextEncoder,
  Promise,
  Set,
  Map,
  WeakMap,
  JSON,
  Math,
  Number,
  String,
  Array,
  Object,
  Error,
  RegExp,
  Date,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
let captured = null;
sandbox.window.__ModuleLoader__ = { load: (mod) => { captured = mod; } };
// 允许源码里直接用 window（已提供）；vm 内 window 的 __ModuleLoader__ 被读取
vm.runInContext(source, sandbox, { filename: 'client.js' });
check('vm：成功捕获 __ModuleLoader__.load 的模块', captured && captured.id === 'dsh-deepseek-import' && typeof captured.factory === 'function');

let mod = null;
try {
  mod = captured.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error(`unexpected require: ${name}`);
  });
} catch (error) {
  check('vm：factory 可执行', false, error.message);
}
check('vm：factory 返回 { inject, apply }，inject 含 slots/locale/sessions', mod && Array.isArray(mod.inject) && ['slots', 'locale', 'sessions'].every((x) => mod.inject.includes(x)) && typeof mod.apply === 'function', JSON.stringify(mod && mod.inject));

let applyError = null;
try {
  mod.apply({
    effect: (fn, label) => { effects.push(label); const d = fn(); return typeof d === 'function' ? d : () => {}; },
    locale: {
      register: (ns, dicts) => { locales.push({ ns, dicts }); return () => {}; },
      getSnapshot: () => ({ active: 'zh' }),
    },
    slots: {
      inject: (name, fn) => { slotsInjected.push(name); fn(); },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
    sessions: { refresh: () => Promise.resolve() },
    logger: { warn: () => {} },
  });
} catch (error) {
  applyError = error;
}
check('vm：apply 不抛错', applyError === null, applyError?.message);
check('vm：注册了 locale 字典（zh + en）', locales.length === 1 && locales[0].ns === 'dshDeepseekImport' && locales[0].dicts.zh && locales[0].dicts.en && Object.keys(locales[0].dicts.zh).length > 10 && Object.keys(locales[0].dicts.en).length > 10, JSON.stringify(locales.map((l) => [l.ns, Object.keys(l.dicts), Object.keys(l.dicts.zh).length])));
check('vm：注册 settings row（slot/id/order=92/locale/inject 函数）', (() => {
  const reg = registrations[0];
  return registrations.length === 1 && reg.options.name === 'settings.general.group.data.item' && reg.options.id === 'dsh-deepseek-import' && reg.options.order === 92 && reg.options.locale === 'dshDeepseekImport' && typeof reg.options.inject === 'function' && typeof reg.component === 'function';
})(), JSON.stringify(registrations.map((r) => r.options)));
check('vm：row 的 inject 提供 refreshSessions / refreshSoon / formatTime / formatDate', (() => {
  const injected = registrations[0]?.options.inject?.();
  return injected && typeof injected.refreshSessions === 'function' && typeof injected.refreshSoon === 'function' && typeof injected.formatTime === 'function' && typeof injected.formatDate === 'function';
})());
check('vm：apply 注册了清理 effects', effects.length >= 2 && effects.some((label) => /locale/.test(String(label))), JSON.stringify(effects));

const meta = captured.meta ? captured.meta() : null;
check('vm：meta().stylesheets 提供 dsh-deepseek-import.css 文本', meta?.stylesheets?.['dsh-deepseek-import.css']?.text?.()?.length > 500, JSON.stringify(meta && Object.keys(meta.stylesheets || {})));

// 最小 ctx 不抛错
let minimalError = null;
try {
  mod.apply({});
} catch (error) {
  minimalError = error;
}
check('vm：最小 ctx（无 slots/locale/effect）也不抛错', minimalError === null, minimalError?.message);

for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
}
const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
