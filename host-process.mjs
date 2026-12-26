/**
 * 检测正在运行的 DeepSeek Harness 进程。
 *
 * 独立 CLI / TUI 不能与正在运行的 DSH 并发写 workspace.json：DSH 的
 * storage-json 把整份文件的状态保存在内存里，下一次写入会覆盖外部改动。
 * 这里只做尽力而为的只读探测；拿不到进程列表时返回空数组，不阻塞正常使用。
 *
 * 已验证：Windows 桌面端（进程名 DeepSeek Harness / dsh，本机实测命中）。
 * Linux 读 /proc/<pid> 的 comm / exe / cmdline；macOS 用 ps。其他启动形态
 * （例如自定义重命名的二进制、容器内进程）可能漏检，所以 TUI/CLI 仍应在
 * 文档里提醒用户「先完全退出 DSH 再导入」。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// /proc/<pid>/comm 在 Linux 上最多 15 个字符：deepseek-harness 会被截成
// deepseek-harnes，DeepSeek Harness 截成 DeepSeek Harne；两种都要认。
const HOST_NAME = /^(?:deepseek[ -]?harne(?:ss?)?|dsh)(?:\.exe)?$/i;

function runDecoded(command, args, timeout = 15000) {
  const tmp = path.join(os.tmpdir(), `dsh-host-probe-${process.pid}-${Date.now()}.txt`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    try {
      execFileSync(command, args, { stdio: ['ignore', fd, 'ignore'], timeout, windowsHide: true });
    } catch {
      /* 超时或命令不可用时，仍读回已经写出的部分；读不到就是未探测到 */
    }
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* 忽略 */
      }
    }
  }
  try {
    return fs.readFileSync(tmp, 'utf8');
  } catch {
    return '';
  } finally {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.rmSync(tmp, { force: true });
        break;
      } catch {
        /* Windows 上子进程退出后句柄可能稍晚释放 */
      }
    }
  }
}

/** 可执行名 / comm 是否像 DSH（含 Linux 15 字符截断与 .exe）。 */
export function isHostProcessName(name) {
  const base = path.basename(String(name ?? '').trim());
  return base !== '' && HOST_NAME.test(base);
}

/** 命令行参数里是否出现 DSH 的 node 入口（npm shim 或 `node .../dsh/lib/bin.js`）。 */
export function isHostCommand(tokens) {
  for (const token of tokens || []) {
    if (!token) continue;
    if (isHostProcessName(token)) return true;
    if (/(?:^|[\\/])dsh[\\/]lib[\\/]bin\.js$/i.test(token)) return true;
    if (/@deepseek-ai[\\/]dsh[\\/]/i.test(token)) return true;
  }
  return false;
}

/** 解析 Windows 的 Get-Process 输出（每行一个 PID）。 */
export function parseHostPidOutput(text) {
  return [...new Set(String(text).split(/\r?\n/).map((line) => line.trim()).filter((line) => /^\d+$/.test(line)))];
}

/** 解析 ps 的 `pid=,comm=` 输出。 */
function parsePsOutput(text) {
  const pids = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(.+?)\s*$/);
    if (match && isHostProcessName(match[2])) pids.push(match[1]);
  }
  return [...new Set(pids)];
}

/** Linux：逐个读 /proc/<pid> 的 comm、exe、cmdline；任一命中即算运行中。 */
function findLinuxHostPids() {
  const pids = [];
  for (const entry of fs.readdirSync('/proc', { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const pid = entry.name;
    const names = [];
    try {
      names.push(fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim());
    } catch {
      /* 进程可能刚好退出 */
    }
    try {
      names.push(fs.readlinkSync(`/proc/${pid}/exe`));
    } catch {
      /* 无权限或已退出 */
    }
    let tokens = [];
    try {
      tokens = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).slice(0, 4);
    } catch {
      /* 无权限或已退出 */
    }
    if (names.some(isHostProcessName) || isHostCommand(tokens)) pids.push(pid);
  }
  return [...new Set(pids)];
}

/**
 * @returns {string[]} 正在运行的 DSH PID；未发现或无法探测时为空。
 */
export function findRunningDsh({ platform = process.platform } = {}) {
  try {
    if (platform === 'win32') {
      const script =
        "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " +
        "Get-Process -Name 'DeepSeek Harness','dsh' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }";
      return parseHostPidOutput(runDecoded('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]));
    }
    if (platform === 'linux') return findLinuxHostPids();
    return parsePsOutput(runDecoded('ps', ['-axo', 'pid=,comm=']));
  } catch {
    return [];
  }
}

/**
 * 临时 DSH_HOME（测试 / 隔离）是否在 tmpDir 之下。
 * 用 path.relative 而不是字符串前缀，避免 TempFoo 误判为 Temp 的子目录。
 */
function isUnderTmp(dshHome, tmpDir) {
  const target = path.resolve(dshHome);
  const tmp = path.resolve(tmpDir);
  const rel = path.relative(tmp, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 独立进程这次写盘要不要探测运行中的 DSH。
 *
 * - Host 插件（insideHost）本身在 DSH 进程里，不拦；
 * - dry-run / 不登记 / 没给 DSH_HOME：不拦；
 * - DSH_HOME 在 os.tmpdir() 下（测试与隔离环境）：不拦。
 */
export function shouldProbeHost({
  dshHome,
  insideHost = false,
  dryRun = false,
  register = true,
  tmpDir = os.tmpdir(),
} = {}) {
  if (insideHost || dryRun || !register || !dshHome) return false;
  return !isUnderTmp(dshHome, tmpDir);
}

/**
 * 纯函数版本（便于单测）：需要拦截时返回运行中的 PID 列表，否则 []。
 * @param {{dshHome?: string, insideHost?: boolean, dryRun?: boolean, register?: boolean, tmpDir?: string, pids?: string[]}} options
 * @returns {string[]}
 */
export function workspaceWriteBlockers(options = {}) {
  if (!shouldProbeHost(options)) return [];
  return Array.isArray(options.pids) ? options.pids : [];
}
