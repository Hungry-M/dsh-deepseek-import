/**
 * dsh-deepseek-import 的 Host 插件入口（0.6）。
 *
 * 提供：
 * - 模型可调用的工具 `import_deepseek_chat`：把 Edge 扩展导出的 DeepSeek 对话 JSON /
 *   官方 deepseek_data ZIP 重建为工作区里的 DSH 会话。0.6 起优先走宿主写入链
 *   （sessionData.create → agents.createFromData → workspace.attachSession），
 *   无需重启 DSH；旧宿主缺服务时退回 0.2.x 的直接写盘路径（带重启提示）。
 * - 原生「设置 → 通用 → 数据」入口用的精确 Fetch 路由（/api/dsh-deepseek-import/*）：
 *   inspect（流式上传 + token）→ import（NDJSON 进度/结果/停止）→ stop / state。
 *   工具与 UI 共用同一个忙槽（一次只跑一个导入）与同一套编排（host-import.mjs）。
 *
 * 关于 defineTool：正常情况下由宿主提供 `@deepseek-ai/dsh-tools`。
 * 该包不在 profile 的 node_modules 里（核心包在 app.asar 内），所以这里惰性加载：
 * 拿不到就退回等价的本地实现，保证插件不会因为一条 import 就加载失败。
 *
 * 注意：不要在模块顶层 import `dsh-import.mjs`（它加载时会重置 import.log 并做 CLI 探测）；
 * 它只在真正需要解析/导入时由 host-import.mjs 动态加载。
 */

import path from 'node:path';

import { hostAvailability, executeHostImport, createImportController } from './host-import.mjs';
import { createRouteHandlers, registerHostRoutes } from './host-routes.mjs';
import { createStaging } from './staging.mjs';

/** Cordis 插件名 */
export const name = 'dsh-deepseek-import';

/** 需要工具注册表；connection 等可选服务一律通过 ctx.get / ctx.inject 探测 */
export const inject = ['tools'];

/** 参数 DSL（与 defineTool 接受的形状一致；保持 0.5 的参数与输出契约） */
const PARAMETERS = {
  file: {
    type: 'string',
    description: 'Absolute path to a dsh-deepseek-*.json export. Renamed exports are recognised by their content.',
    required: true,
  },
  workspace: {
    type: 'string',
    description: 'Target workspace directory or workspace id. Omit to use the calling session working directory.',
  },
  tail: {
    type: 'number',
    description: 'Import only the last N turns of each conversation (recommended for very long chats).',
  },
  fromMatch: {
    type: 'string',
    description: 'Start the branch at the first user message containing this text.',
  },
  keepInterrupted: {
    type: 'boolean',
    description: 'Keep partial interrupted assistant output instead of a placeholder.',
  },
  dryRun: {
    type: 'boolean',
    description: 'Parse and report only; write nothing.',
  },
  pick: {
    type: 'string',
    description: 'For an official deepseek_data-*.zip export: comma-separated session numbers or ids to import (or "all").',
  },
};

const HOST_DESCRIPTION =
  'Import a DeepSeek web chat export (the JSON produced by the dsh-deepseek-import Edge extension, or an official deepseek_data ZIP with pick) into DeepSeek Harness as new session(s) in a workspace. Uses the DSH host write chain (sessionData/agents/workspaceRegistry): sessions are stored, attached to the workspace and get their title projection immediately, so no DSH restart is needed. Returns the created session ids and the workspace. The target workspace must already be registered in DSH (pass a workspace path or id, or call from a session inside it).';

const DISK_FALLBACK_DESCRIPTION =
  'Import a DeepSeek web chat export (the JSON produced by the dsh-deepseek-import Edge extension, or an official deepseek_data ZIP with pick) into DeepSeek Harness as new session(s) in the current workspace. Returns the created session ids and the workspace. NOTE: the DSH host write chain is unavailable in this host build, so this plugin still writes session files and workspace.json directly; after importing, tell the user to quit and restart DSH promptly and avoid further workspace changes; quitting DSH first and using the dsh-import-tui CLI is more reliable.';

/** 惰性加载 defineTool；宿主没提供时退回本地实现 */
async function resolveDefineTool() {
  try {
    const mod = await import('@deepseek-ai/dsh-tools');
    if (typeof mod.defineTool === 'function') return mod.defineTool;
  } catch {
    /* 宿主的核心包不在 profile 的 node_modules 里，属正常情况 */
  }
  // 本地最小实现：把参数 DSL 转成 JSON Schema，其余字段原样透传
  return (options) => {
    const properties = {};
    const required = [];
    for (const [key, spec] of Object.entries(options.parameters || {})) {
      properties[key] = { type: spec.type, description: spec.description };
      if (spec.required === true) required.push(key);
    }
    return {
      ...options,
      parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
    };
  };
}

/** 通过宿主 logger 输出（没有 logger 时退回 console，避免静默吞掉关键告警） */
function makeLogger(ctx) {
  const emit = (level, args) => {
    try {
      const logger = ctx?.logger;
      const fn = logger && typeof logger[level] === 'function' ? logger[level] : null;
      if (fn) {
        fn.call(logger, 'dsh-deepseek-import:', ...args);
        return;
      }
    } catch {
      /* 忽略 logger 失败 */
    }
    const fallback = level === 'error' ? console.error : console.warn;
    try {
      fallback('dsh-deepseek-import:', ...args);
    } catch {
      /* 忽略 */
    }
  };
  return {
    warn: (...args) => emit('warn', args),
    error: (...args) => emit('error', args),
  };
}

function summarizeSkipped(skipped) {
  const parts = [];
  for (const item of skipped.slice(0, 3)) {
    const title = item?.title || item?.conversationId || '未命名';
    parts.push(`${title}（${item?.reason ?? 'skipped'}）`);
  }
  if (skipped.length > 3) parts.push(`等 ${skipped.length} 个`);
  return parts.join('、');
}

/**
 * 注册 import_deepseek_chat 与（可选的）Fetch 路由。
 * @param ctx - Cordis 插件上下文（最小 stub 只有 tools.register 时也能工作）
 * @param config - 插件配置（staging / 上限 / 标题字节数等，均可选）
 */
export async function apply(ctx, config = {}) {
  const pluginConfig = config && typeof config === 'object' ? config : {};
  const defineTool = await resolveDefineTool();
  const logger = makeLogger(ctx);
  const staging = createStaging(pluginConfig, { logger });
  const controller = createImportController({ logger });
  // 测试注入缝：config.__deps 可覆盖 runImport/inspectImportSource 等（生产配置不会设置它）
  const deps = pluginConfig.__deps && typeof pluginConfig.__deps === 'object' ? pluginConfig.__deps : {};

  // 当前宿主是否具备 Host 写入链（只用于工具描述；每次 execute 还会再探测）
  let hostAvailableAtApply = false;
  try {
    hostAvailableAtApply = hostAvailability(ctx).available;
  } catch {
    hostAvailableAtApply = false;
  }
  const description = hostAvailableAtApply ? HOST_DESCRIPTION : DISK_FALLBACK_DESCRIPTION;

  ctx.tools.register(
    defineTool({
      name: 'import_deepseek_chat',
      description,
      parameters: PARAMETERS,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            created: { type: 'array', items: { type: 'string' }, required: true },
            workspace: { type: 'string', required: true },
            message: { type: 'string', required: true },
            errorCode: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        const cwd =
          exec?.agent?.cwd ||
          exec?.agent?.workingDirectory ||
          exec?.cwd ||
          process.cwd();
        const requestedWorkspace = typeof args?.workspace === 'string' && args.workspace.trim() ? args.workspace.trim() : '';
        const fallbackWorkspace = requestedWorkspace || cwd;
        const file = typeof args?.file === 'string' ? args.file : '';

        let execution;
        try {
          execution = await executeHostImport(
            {
              mode: 'tool',
              files: file ? [file] : [],
              workspaceRef: requestedWorkspace || undefined,
              cwd,
              pick: args?.pick,
              options: {
                tail: args?.tail,
                fromMatch: args?.fromMatch,
                keepInterrupted: args?.keepInterrupted === true,
              },
              dryRun: args?.dryRun === true,
              allowDiskFallback: true,
              dshHome: process.env.DSH_HOME || undefined,
            },
            { ctx, config: pluginConfig, controller, staging, logger, deps }
          );
        } catch (error) {
          const reason = typeof error?.code === 'string' ? error.code : typeof error?.reason === 'string' ? error.reason : 'internal-error';
          return {
            ok: false,
            created: [],
            workspace: fallbackWorkspace,
            message: `导入失败 [${reason}]：${String(error?.message ?? error)}`,
            errorCode: reason,
          };
        }

        const outcome = execution?.outcome;
        if (!outcome || outcome.ok !== true) {
          const error = outcome?.error ?? { reason: 'internal-error', message: 'unknown error' };
          return {
            ok: false,
            created: [],
            workspace: fallbackWorkspace,
            message: `导入失败 [${error.reason}]：${error.message}`,
            errorCode: error.reason,
          };
        }

        const value = outcome.value ?? {};
        const workspace = value.workspacePath || value.workspaceId || fallbackWorkspace;
        const created = (Array.isArray(value.created) ? value.created : [])
          .map((item) => (typeof item === 'string' ? item : item?.sessionId))
          .filter(Boolean);
        const skipped = Array.isArray(value.skipped) ? value.skipped : [];
        const workspaceName = value.workspaceName || path.basename(workspace);

        if (value.dryRun === true) {
          const count = Array.isArray(value.planned)
            ? value.planned.length
            : Number.isFinite(Number(value.conversationCount))
              ? Number(value.conversationCount)
              : created.length;
          return {
            ok: true,
            created: [],
            workspace,
            message: `dry-run：解析到 ${count} 个对话，未写入任何会话。`,
          };
        }

        if (!created.length) {
          const detail = skipped.length
            ? `跳过 ${skipped.length} 个：${summarizeSkipped(skipped)}`
            : '没有创建任何会话，请检查导出文件是否包含消息。';
          return {
            ok: false,
            created: [],
            workspace,
            message: `没有创建任何会话。${detail}`,
          };
        }

        const parts = [`已导入 ${created.length} 个会话到工作区「${workspaceName}」。`];
        if (execution.usedHostChain) {
          parts.push('已通过 DSH 宿主写入链写入并挂到工作区，无需重启 DSH；侧栏刷新后可见（标题缓存可能延迟约 1 秒）。');
        } else {
          parts.push(
            '当前 DSH 的 Host 写入链不可用，本插件退回直接写盘（未接宿主写入链）：请尽快完全退出并重启 DSH，重启前不要继续改动工作区；否则新的登记可能被宿主内存里的旧状态覆盖，会话落入「未分组」。更稳妥的做法是先退出 DSH，再用 dsh-import-tui 导入。'
          );
        }
        if (value.stopped === 'keep') parts.push('已按「保留已完成并停止」提前结束。');
        if (skipped.length) parts.push(`另有 ${skipped.length} 个跳过：${summarizeSkipped(skipped)}。`);
        return { ok: true, created, workspace, message: parts.join('') };
      },
      presentCall: (args) => ({
        card: 'generic',
        title: 'import_deepseek_chat',
        rawInput: args,
      }),
    })
  );

  // 精确 Fetch 路由：只有宿主提供 connection（或可 inject）时才注册；没有 connection 的组合仍以工具形式工作。
  try {
    const hasInject = typeof ctx?.inject === 'function';
    let hasConnection = false;
    try {
      hasConnection = typeof ctx?.get === 'function' ? Boolean(ctx.get('connection')) : Boolean(ctx?.connection);
    } catch {
      hasConnection = Boolean(ctx?.connection);
    }
    if (hasInject || hasConnection) {
      const handlers = createRouteHandlers({ ctx, config: pluginConfig, controller, staging, logger, deps });
      registerHostRoutes(ctx, { handlers, ctx, config: pluginConfig, controller, staging, logger, deps });
    }
  } catch (error) {
    logger.warn('could not register HTTP routes (the plugin still works as a tool):', error);
  }

  // 卸载：先停正在跑的导入并等它收尾，再清空 staging token/临时文件。
  if (typeof ctx?.effect === 'function') {
    ctx.effect(
      () => async () => {
        try {
          await controller.dispose();
        } catch (error) {
          logger.warn('cleanup: controller dispose failed:', error);
        }
        try {
          await staging.dispose();
        } catch (error) {
          logger.warn('cleanup: staging dispose failed:', error);
        }
      },
      'dsh-deepseek-import: active import + staging cleanup'
    );
  }
}
