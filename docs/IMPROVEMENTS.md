# 可借鉴的官方设计（改进路线）

> 记录时间：2026-11-18；**2026-12-26 更新**（对照 DSH `0.3.0-rc.4` 随附的 `@deepseek-ai/dsh-deepseek-chat-import@0.3.0-rc.4` 与社区项目）
> 来源：官方插件 README / 源码（本机 `app.asar`、GitHub `packages/account/deepseek-chat-import`）与社区项目公开资料
> 性质：**设计借鉴，不复制代码**（官方包随发行版分发；社区项目许可各异，见「社区项目可借鉴」）

## 优先级总览

| # | 设计点 | 价值 | 成本 | 风险 | 状态（2026-12-26） |
|---|---|---|---|---|---|
| A | 空 system 头 | 中（省 token、不干扰） | 低 | 低 | ✅ 0.5.0 |
| B | 宿主写入链（免重启 + 标题立刻出现） | **高** | 高（依赖插件上下文与宿主 API） | 中 | ✅ 0.6（Host 写入链 + 设置页/工具；0.2.x 回退磁盘） |
| C | 搜索 / 链接映射成工具调用 | **高**（保真度最大差距） | 中 | 中 | ✅ 0.6（官方 ZIP 路径；扩展路径无工具记录） |
| D | 从官方 ZIP 里挑会话导入 | **高**（差异化） | 中 | 低 | ✅ 0.5.0；0.6 增强（已导入标记 / 搜索 / 全选/清空 / 分支选择 / 去重 v2 / `manifest.json`+`memory.md`） |
| E | 流式进度 + 取消协议 | 中 | 低 | 低 | ✅ 0.6（NDJSON + 停止三选项 + 原生 UI；`--json` 同步切 NDJSON） |
| F | 两遍扫描（先附件后会话） | 中 | 中 | 低 | ✅ 0.6（fd 流式 ZIP、5 GiB/256 MiB 上限、`--text-only`、官方 `export_path` 附件） |
| G | 时间语义（createdAt = 首事件） | 低 | 低 | 低 | ✅ 0.5.0 |
| H | 错误分类学 | 中（可诊断） | 低 | 低 | ✅ 0.5.0；0.5.2 增 `host-running` |

说明：D 在 0.5.0 已完成；0.5.2 的入口可发现性（`dsh-import-tui` bin、`dsh-import --tui`、扩展「复制导入命令」）是快赢，不占上面编号。

## 0.6 落地结果（2026-12-28）

- **B**：`index.js` + `host-import.mjs` / `host-routes.mjs` / `staging.mjs` 走 `ctx.get('sessionData'/'agents'/'workspaceRegistry'/'sessionPersistence')`：
  `prepareHostSeed`（去开头 `session/end-seed`、time 安全整数、标题 ≤80 UTF-8 字节、`messageSeqs`）→ `sessionData.create` →
  `agents.createFromData` → `dispose` → `workspace.attachSession` → 回读校验 + 标题投影轮询；`import_deepseek_chat` 与原生 UI 共用
  `executeHostImport` / 单忙槽。缺服务时工具回退磁盘路径（0.2.x）并提示重启；路由模式要求 Host 链。实测见 HANDOFF。
- **E**：`client.js`（无构建、`window.__ModuleLoader__.load`、`require('react')`、`meta().stylesheets` + 兜底 `<style>`）注册
  `settings.general.group.data.item` order 92 的「导入 DeepSeek 对话」行；弹窗含拖拽、搜索、已导入标记、全选当前、清空、分支/工作区选择、
  只导文本/轮数/允许重复选项、成本估算、NDJSON 进度、停止三选项、结束刷新。路由：`/api/dsh-deepseek-import/{inspect,import,stop,state}`；
  staging 流式上传、token/TTL、512 MiB 上传上限、busy 槽；`--json` 与路由共用 `ndjson.mjs` 行协议。
- **C**：`search-links.mjs` 对齐 `dsh-tool-web` 的 `formatSearchOutput` / `searchMetaFromValue` / `formatFetchOutput` / `fetchMetaFromValue`；
  `official-export.mjs` 的 `convertOfficialSession` 产出有序 steps（`mapReplySteps`），`buildEvents` 落成 `assistant/message`（含 `tool-call` 块）
  + `tool/call` + `tool/result`（`surfaceOp:'append'`、`sourceEventSeqs`、`meta`）；失败/进行中/无地址/图搜/页内查找/部分读取/TIP 按官方规则处理；
  默认不把 reasoning 写进事件（官方会写；我们保持 `thinking.md`/`memory.md` + `--thinking` 引用块策略，见 CHANGELOG 限制）。
- **F**：`official-archive.mjs`（短句柄 fd、ZIP64、CRC、上限、stream）；`attachment-plan.mjs`（规划/落盘/占位/`--text-only`/失败汇总）；
  `dsh-import.mjs` 改为 Phase A 规划 → Phase B 落盘 → Phase C 写会话（`buildEvents` 不再自己 `saveAttachments`）。
- **D+**：`import-ledger.mjs`（账本、指纹、比较器、去重 v2、回退标记）；`archive-writer.mjs`（`manifest.json` 总是写、`memory.md` 按省略条件写）；
  `official-export.mjs` 分支列表/解析（`current/latest/longest/序号/叶子 id`、`otherBranches`）；`estimate.mjs`（字符启发式 + 可配价目，导入不调用模型）；
  `picker-model.mjs` + TUI；停止三选项基于 `shouldStop` / `onStopRequest` / `stopMode` + `rollbackThisRun`（只回滚本次）。
- **未做/留后续**：真实摘要（不调模型）、费用上限拦截、账号导入、跨工具去重（不识别官方导入的会话）、`--seed-title-cache`、插件菜单 UI、
  token 截断优化；Linux CI / 0.4.0-alpha / 原生弹窗逐项点击验收见 HANDOFF「未验证」。

## 0.3.x 参考实现速查（2026-12-26）

| 主题 | 官方 0.3.x 做法 | 对应项 | 我们可以怎么用 |
|---|---|---|---|
| 写入链 | `validateSessionLog()` → `sessionData.create(header, { seed })` → `agents.createFromData(data, { mode: 'create' })` → `attachSession()`；每个会话短暂作为一个 live Agent 运行后 dispose；`session/created` 写投影检查点；日志以 `session/end-seed` 结尾 | B | 0.3 起走 `ctx.sessionData` / `agents`；按能力探测，0.2.x 回退磁盘方案 |
| 读回校验 | 官方在每个会话写入前做 `validateSessionLog` 种子校验；社区 `mswinandmc/dsh-session-port` 另做写后 `readSession` 读回校验、水位 / `seed` 处理 | B | 写入后用宿主 API 读回，核对 header / 事件数 / 投影；失败单个列出 |
| 权限与并发 | 仅 owner Peer 可调路由与 `limits()`；单一导入槽位，并发请求得 `busy`；同一 Host 一次只跑一个导入 | B / E | 原生入口复用同一槽位与 owner 限制 |
| 进度协议 | `application/x-ndjson`：`{ type: 'progress', done, total }` 行 + 最后一行 `{ type: 'outcome', outcome }`；`outcome` 为 `{ ok: true, value }` 或 `{ ok: false, error: { reason, message } }`；首行非法立即判无效应答；关闭对话框 / 连接断开 / 卸载插件即中止 | E | `--json` 也输出同样的行协议，TUI / 插件 / 脚本共用；取消时已写入的保留 |
| 账号导出 | `openChatHistoryExport()` → `request()` → 每 3000 ms `read()`，最多 30 分钟；下载到 `stagingDirectory`；`reusedExportAt`；`signed-out` 等错误码 | — | 我们不做账号导出；作为「为什么没有此能力」的对照 |
| 两遍扫描 | 第一遍：为所有选中会话保存图片；第二遍：逐会话转换 + 写入；条目顺序无关；整包暂存磁盘、yauzl 按条读；`maxUploadBytes=5 GiB`、`maxEntryBytes=256 MiB` | F | 先收集附件清单再下载 / 写入；支持「只导文本不导附件」；ZIP 路径可借鉴上限与流式读（当前整包读入内存） |
| 映射（C） | 联网搜索 → `web_search`，打开网页 → `web_fetch`，`READ_LINK` → `[title](url)`；`CONTENT_FILTER` 轮次略去；失败搜索写成错误结果；进行中搜索 / 无地址打开 / 图搜略去；`PARTIAL_FILE_READ` / `TOOL_FIND` / `TIP` / `CONTENT_RISK` 不导入 | C | 先做官方 ZIP 路径（字段齐全）；扩展抓取路径按捕获到的记录决定；用 fixture 验证卡片渲染契约 |
| 标题与时间 | 标题固定为用户标题、`maxTitleBytes` 默认 80；`createdAt` = 首事件时间；事件时间单调不减；思考 `elapsed_secs` 计入后续 step | A / G | 0.5.0 已对齐 A / G；标题上限可对齐 `maxTitleBytes` |
| 错误码 | `too-large` / `unreadable-archive` / `missing-manifest` / `missing-index` / `unsupported-version` / `no-conversations` / `workspace-not-found` / `busy` / `signed-out` / `no-chat-account` / `account-request-failed` / `export-failed` / `export-timeout` / `download-failed` / `staging-failed` | H | 同名码已对齐大部分；0.5.2 增 `host-running` |

## A. 空 system 头 ✅ 0.5.0

**官方**：首轮写一条空的 `system/message` 作为受保护 surface 头，恢复时由真实系统提示替换，不产生模型消息、不占可见行。

**我们**：0.5.0 起同样写空 `content: []`（此前写一句说明文字）；导入与 repair 补头共用。

**验收**：`verify/test-official-export.mjs` 断言「A：system 头内容为空」、`verify/smoke.mjs` 断言 system 头是
surface 第一个节点且追加后不破坏不变量；`verify/test-system-head.mjs` 是拿单个会话日志做「追加 system」的手动脚本
（需传入 `session.v4.jsonl.zstd`，不在 `npm test` 里）。

## B. 宿主写入链（免重启 + 标题立刻出现）⬜ 0.6

**官方（0.3.x）**：

```
validateSessionLog()                              ← 与 live 会话相同的种子校验
sessionData.create(header, { seed })              ← 已存储会话的数据
agents.createFromData(data, { mode: 'create' })   ← 交给 Agent factory 写入并宣告会话
attachSession()                                   ← 加入工作区
```

每个导入的会话短暂地作为 live Agent 运行（随后 dispose），`session/created` 写入投影检查点，因此冷列表行立刻带标题。官方还先做 `validateSessionLog`；社区 `dsh-session-port` 写后 `readSession` 读回校验、水位 / `seed` 处理可借鉴。

**我们**：CLI 与 Host 插件目前都直接写盘 + 改 `workspace.json`：独立 CLI/TUI 需先退出 DSH（运行中会被 `host-running` 拒绝），导入后重启；侧栏先显示「未命名」，打开一次才恢复。Host 插件虽在进程内，也未走宿主写入链。

**建议**：只在**插件路径**改走宿主 API（0.3 起 `ctx.sessionData` / `agents` / `attachSession`；按能力探测，0.2.x 回退磁盘方案）。CLI 保持磁盘方案，因为无宿主。

**收益**：免重启、标题立刻可见、写入前有与 live 会话一致的校验。

**风险**：宿主 API 属内部接口，版本变化可能失配；需 `readSession` 读回校验；需在真实 DSH 实测；`engines.dsh` 范围与 0.4.0-alpha 兼容待确认。

## C. 搜索 / 链接映射 ⬜ 0.6

**官方（0.3.x）**：联网搜索 → `web_search` 调用、打开的网页 → `web_fetch` 调用（标准搜索 / 抓取卡片）；`READ_LINK` 按链接页面逐行写成 `[title](url)`；失败搜索写成错误结果；进行中搜索、无地址打开网页、图搜略去；`PARTIAL_FILE_READ` / `TOOL_FIND` / `TIP` / `CONTENT_RISK` 不导入；搜索结果的 `snippet` / `site_name` 不导入。

**我们**：只保留正文文字，搜索卡片丢失；官方 ZIP 路径当前只取正文 / 思考 / 附件名。

**建议**：先做官方 ZIP 路径（字段齐全，可对照官方 `src/conversation.ts`）；扩展抓取路径视捕获到的记录决定。映射成 `tool/call` + `tool/result`（复用现有 `web_search` / `web_fetch` 工具 id），链接写成 Markdown。

**注意**：合成调用必须与 DSH 的卡片渲染契约一致，否则会显示成未知工具；官方 0.3.x 已验证契约可行，仍需用一条 fixture 验证。

**验收**：导入含搜索 / 链接的官方 ZIP 会话，卡片正常渲染、无未知工具；0.6 首选。

## D. 从官方 ZIP 里挑会话导入 ✅ 0.5.0

**官方**：读 `chat_session_index.json`，按 `updated_at` 取最新 `maxSessions`（默认 1000）个，用户不能选；也不支持目录 / Host 路径。

**我们（0.5.0）**：`--list-sessions` / `--pick`（CLI；TUI 只处理扩展 JSON）；整包读入内存、只导入选中会话；只保留 `current_message_id` 当前分支；正文、思考、附件名；无 1000 条上限；错误码已接入 H。

**0.6 增强（D+）**：挑会话页加「已导入标记、搜索、全选当前结果、清空、分支选择」；去重 v2（同 id 内容不同时按来源 / 更新时间取舍）；保留轮数 + 完整存档（`memory.md` + `manifest.json`）；费用预估（可选）。可借鉴社区 `@siweimidu/conversation-import` 与 `greenballyjq/dsh-deepseek-chat-history-import`。

**当前限制**：ZIP 路径整包读入内存；单条 > 256 MiB 报 `too-large`；搜索 / 链接未映射（见 C）；跨次重复导入不去重。

## E. 流式进度 + 取消 ⬜ 0.6

**官方（0.3.x）**：应答 `application/x-ndjson`；写入会话期间 `{ type: 'progress', done, total }`，最后一行 `{ type: 'outcome', outcome: { ok: true, value } | { ok: false, error: { reason, message } } }`；账号导入另有 `export` 行与下载行；关闭对话框 / 连接断开 / 卸载插件即中止；首行非法立即判无效应答；取消时已写入的会话保留。

**我们**：目前只有 `--json` 的最终 `{ ok, workspace, created[] }` / `{ ok: false, error }`，长导入没有进度与取消。

**建议**：`--json` 输出同样的行协议，TUI / 插件 / 脚本共用；原生入口（B）用同一协议；取消 / 断连即停止，已写入的保留。可参考 `mswinandmc/dsh-session-port` 的流式 ZIP 上限（避免大包整包读内存）。

## F. 两遍扫描 ⬜ 0.6

**官方（0.3.x）**：第一遍在任何会话被解析之前，为所有选中会话保存图片到附件存储；第二遍逐会话转换并写入，只查已保存引用，条目顺序无关。整包暂存磁盘（`stagingDirectory`），yauzl 按条读；`maxUploadBytes=5 GiB`、`maxEntryBytes=256 MiB`；单次只一个导入；被丢弃分支 / 失败会话的图片会成为无引用附件（无删除接口）。

**我们**：边解析边下载 / 落盘，顺序敏感、重试麻烦；ZIP 路径整包读入内存。

**建议**：先收集附件清单（`file_id` / URL / 大小），再统一下载；先文本后附件或支持「只导文本，不导附件」；ZIP 路径加流式 / 上限约束（可参考官方 + `session-port`）；两遍扫描下失败的附件单列（参考 web-bridge）。

## G. 时间语义 ✅ 0.5.0

**官方**：header 的 `createdAt` = 第一条事件的时间；事件时间单调不减；思考的 `elapsed_secs` 计入后续 step。

**我们**：0.5.0 起 `createdAt` = 首条事件时间；事件时间取消息自带时间（官方导出 `inserted_at`、扩展导出 `time`），缺失才用当前时间，单调不减。`elapsed_secs` 未单独处理（可在 C / B 时顺带评估）。

## H. 错误分类学 ✅ 0.5.0（0.5.2 增 `host-running`）

**官方**：失败原因有名字（`too-large` / `unreadable-archive` / `missing-manifest` / `missing-index` / `unsupported-version` / `no-conversations` / `workspace-not-found` / `busy` / `signed-out` / `no-chat-account` / `account-request-failed` / `export-failed` / `export-timeout` / `download-failed` / `staging-failed` 等）；`--json` 可消费；Host 报告的 `too-large` 显示上限。

**我们**：`import-errors.mjs` 定义 `too-large` / `unreadable-archive` / `missing-manifest` / `missing-index` / `unsupported-version` / `no-conversations` / `workspace-not-found` / `no-match` / `invalid-argument` / `no-input` / `read-failed` / `write-failed` / `host-running` / `skipped`；CLI `--json`、TUI、Host 工具共用；`host-running` 为 0.5.2 新增。

**剩余**：把官方同名码的名称 / 触发条件在文档与测试里对齐；`internal-error` 兜底。

## 不建议借鉴

| 官方设计 | 原因 |
|---|---|
| 重复导入不查重（写重复会话） | 我们同次导入内按 id 去重；跨次去重 v2 列 0.6，但不走「完全不去重」 |
| 只支持 ZIP 上传 / 账号导出，不支持目录与 Host 路径 | 我们面向文件系统：JSON 文件、目录、官方 ZIP 都要支持 |
| 2026-11-12 单一结构为支持目标 | 我们同时支持扩展导出 JSON 与官方 ZIP；旧 v3 不是目标 |
| 整包暂存磁盘（最多 5 GiB） | 我们无账号导出流程；ZIP 路径可借鉴流式上限（F），而不是照搬暂存目录 |
| 非图片文件 → 合成空卡片 | 扩展抓取路径尽量保留附件本体；官方 ZIP 路径因导出无字节只能保留名 / 大小 |
| 图片先扫后写导致的无引用附件 | 我们按选中会话按需下载，避免为丢弃分支 / 失败会话保存图片 |
| 每会话一个 Agent | 若走 B 可评估是否必须；官方借它写投影检查点，我们可用 `readSession` 读回校验 |
| 用户不能挑 / `maxSessions` 上限 | 我们不做上限；官方 ZIP 挑选已完成（D） |

## 社区项目可借鉴

| 项目 | 可借鉴点 | 注意 / 许可 |
|---|---|---|
| `@siweimidu/conversation-import`（小庄系） | 「设置 → 导入对话」原生入口；搜索 / 全选 / 清空；已导入标记且不可重复选 | 借鉴交互与流程；实现自行编写，动手前先核对许可 |
| `greenballyjq/dsh-deepseek-chat-history-import` | 同 id 内容比较 / 来源优先级去重；分支选择；保留最近 N 轮 + 完整存档；费用预估 | 对应 0.6 的「去重 v2」「D 增强」；先核许可 |
| `mswinandmc/dsh-session-port` | 写后 `readSession` 读回校验；水位 / `seed` 处理；流式 ZIP 上限 | 对应 B / F；先核许可 |
| `@xueray/dsh-web-bridge` | 附件双写 + 失败项单列；风险披露；拖放交互（0.6 拖拽导入） | **PolyForm-Noncommercial 许可：不能搬代码**，只借鉴交互与思路；且需网页 Token、`engines.dsh <0.3.0` |
| `Starsky-Z/dsh-deepseek-sidebar-chat` | 方向相反（网页侧栏），不借 | **无 LICENSE**，不复制、不借用代码 |
| `Nwflower/dsh-chat-import`（352★，25+ 编程 Agent） | 定位不同，不直接竞争；可观察其入口与体验设计 | 不直接竞争，也不照搬 |

**原则**：只借鉴公开的设计与交互，自己实现；对许可不明或不兼容的项目（非商用、无 LICENSE）不搬代码，必要时只参考公开交互描述。

## 拖拽导入（0.6 待办，用户 2026-12-26 指定）

**目标**：把本地导出的 `dsh-deepseek-*.json` / 官方 `deepseek_data-*.zip` 拖进 DSH 设置页 / 插件面板（或桌面入口）直接导入，省掉终端与命令记忆。

**为什么是 0.6**：它需要原生入口与（或）文件上传路由，与 B（宿主写入链 + 原生入口）和 E（NDJSON 进度 / 取消）天然同批；纯 CLI 侧无法「拖到 DSH 里」。

**结合方式**：

- 入口：设置页「导入 DeepSeek 会话」式原生行或侧栏 / 工具入口（参考官方 `settings.general.group.data.item` 与 `@siweimidu/conversation-import`）
- 交互：拖放区 + 已选文件卡片 + 导入进度 + 结果汇总（参考 `@xueray/dsh-web-bridge` 的拖放，仅借鉴交互、不搬代码）
- 文件识别：JSON 走扩展导出解析；`.zip` 走官方导出解析（`export_format_version=3`）；拖入即校验格式与大小
- 会话选择：复用 / 增强 D 的挑会话列表（已导入标记、搜索、全选、清空、分支选择）
- 进度与取消：复用 E 的 NDJSON `progress` / `outcome`；取消时已写入的保留
- 去重：先同次按 id 去重；跨次去重 v2 视 0.6 进度
- 落盘：优先走 B 的宿主写入链；0.2.x 回退磁盘方案

**验收（建议）**：

1. 拖入扩展 JSON → 列表 → 勾选 → 选工作区 → 导入成功，侧栏可见
2. 拖入官方 ZIP → 列表（编号 / 标题 / 时间 / 消息数）→ 挑 2 条 → 只写这 2 条
3. 拖入非 ZIP / 损坏 ZIP / `export_format_version` 不对 → 明确错误码与说明，不写任何会话
4. 取消导入 → 已写入的保留，未写入的不留半截
5. 同一文件导两次 → 先按同次去重；跨次行为与去重 v2 的最终口径一致

**风险与限制**：

- 设置页 / 面板入口依赖 DSH 客户端插槽，0.2.x 与 0.4.0-alpha 兼容需能力探测
- 大 ZIP 的上传 / 暂存上限需与官方对齐或给出明确提示
- 拖放失败、权限（owner）与多端（Web / 桌面）差异需在真实 DSH 实测

## 落地顺序建议（2026-12-26）

```
已完成（0.5.0）：A / D / G / H
0.5.2 快赢（已发布 2026-12-26）：dsh-import-tui bin + dsh-import --tui + 扩展「复制导入命令」
补投市场（2026-12-26）：Awesome 条目 PR #26927、DSH Open issue #1333、DSH Marketplace issue #38（提交 API 500/超时）；仓库已补 deepseek-harness topic
0.6：
  1. C：搜索 / 链接映射（先官方 ZIP 路径；对照官方 src/conversation.ts）
  2. B / E：宿主写入链 + 原生入口（设置页 / 侧栏）+ 拖拽导入 + NDJSON progress/outcome 与取消
  3. F：两遍扫描（先附件清单后会话）+ ZIP 上限 / 流式读取
  4. 体验类：D 挑会话页增强（已导入标记、搜索、全选、清空、分支选择）、去重 v2、保留轮数 + 完整存档、费用预估
低优先级：插件菜单 UI、token 估算截断；侧栏标题预热 --seed-title-cache（若 B 落地则不需要）
```

> 拖拽导入与 B / E 原生入口同批；ROADMAP 的 0.6 顺序与本表一致（C → B/E 含拖拽导入 → F → 体验类）。

## 未决问题（2026-12-26 更新）

**已确认**

- 官方 `maxSessions` 默认 `1000`（可配）；`maxUploadBytes` 默认 5 GiB；`maxEntryBytes` 默认 256 MiB；`stagingDirectory` 默认临时目录，发行组合为 `$DSH_HOME/cache/deepseek-chat-import`
- 插件可注入宿主 API：官方 0.3.x 注入 `typert` / `connection` / `agents` / `sessionData` / `sessionPersistence` / `workspaceRegistry`（客户端注入 `remote` / `slots` / `locale` / `sessions` 等）；`dsh-session-port` 也证明写后可读回校验
- 搜索卡片契约：官方 0.3.x 已把 `web_search` / `web_fetch` / `READ_LINK` 映射为标准卡片与 Markdown 链接
- 官方 ZIP 挑选（D）已在 0.5.0 落地
- 写入链细节：`sessionData.create(header, { seed })` → `agents.createFromData(data, { mode: 'create' })` → `attachSession()`；`session/created` 投影检查点让标题立显；写入前 `validateSessionLog`
- 官方账号导入与 `reusedExportAt` 语义（服务端拒绝重新导出时复用上一次导出，缺之后新会话）

**仍待解决**

- 0.3.x / 0.4.0-alpha 下宿主 API 的能力探测与回退：`ctx.sessionData` / `agents` / `attachSession` 是否稳定可注入；`engines.dsh` 目前是 `>=0.2.2-rc.3 <0.4.0-0`，0.4.0-alpha 未验证；HANDOFF 记录 npm latest 已到 0.3.0-rc.5，本机为 0.3.0-rc.4，rc.5 未核对
- 在真实 DSH（本机 0.3.0-rc.4 与真实 profile）上实测 B / E：写入链、标题立显、取消、二次导入、权限
- 跨次去重 v2 的规则：同 id 内容不同时按来源 / 更新时间取舍；是否记录已导入清单
- 拖拽导入的载体（Web / 桌面 / 设置页 / 面板）、上传上限与权限
- 官方后续是否提供可挑选 / 去重 / 更强入口；若提供，重新评估差异化
- 用户在 `cordis.patch.yml` 给该插件设 `config` 会替换整份配置（需保留 `stagingDirectory` 等字段）；我们做 B / 原生入口时若复用官方配置约定要注意
