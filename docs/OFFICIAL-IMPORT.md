# 官方导入插件解析与能力对比

> 复核时间：2026-12-26（本机 DSH `0.3.0-rc.4` 随附版，`@deepseek-ai/dsh-deepseek-chat-import@0.3.0-rc.4`）
> 对象：`@deepseek-ai/dsh-deepseek-chat-import`（DSH `0.2.2-rc.3` 引入的实验插件，当时默认关闭；`0.3.x` 起默认挂在 Web / 桌面 profile）
> 结论先说：**官方覆盖「整包 → 最近 1000 条全量导入」（账号或 ZIP），我们覆盖「按需抓取 → 精确导入」+「官方 ZIP 挑选」+ 会话运维；两者互补，不是替代关系。**

> 与 2026-11-18 旧版的差异：默认关闭 → 默认挂载；只有 ZIP → 账号导入 + ZIP；「新建会话」上传按钮 → 设置页「数据管理」入口；整包进内存 → 磁盘暂存 + yauzl 按条读；旧写入链 → `sessionData.create → agents.createFromData → attachSession`；`maxSessions` 已确认默认为 `1000`。旧版中过时的表述已被本文替换。

## 1. 官方插件是什么

| 项 | 值（0.3.0-rc.4） |
|---|---|
| 包名 | `@deepseek-ai/dsh-deepseek-chat-import` |
| 引入版本 | DSH `0.2.2-rc.3`（release note：*Add an experimental DeepSeek chat import plugin*）；当时是默认关闭的实验插件 |
| 0.3.x 现状 | **默认挂载**在 Web 与桌面端 profile；在 `cordis.patch.yml` 写 `- {id: deepseek-chat-import, disabled: true}` 可关闭（设置行与两条导入路由随之移除，已导入会话保留） |
| 入口 | 设置 → 通用设置 → 数据管理 → 「导入 DeepSeek 会话」（`settings.general.group.data.item`，order 92，位于 Session Log 上传行之后） |
| 来源 | ① 从 DSH 已登录的 DeepSeek 账号导入；② 上传 `deepseek_data-*.zip`（对话框内可拖入或选择文件） |
| 归属 | 用户选择的工作区（对话框预选当前会话所在工作区，也可「添加工作区…」） |
| 谁能用 | 仅 owner Peer 能调用两条导入路由与 `limits()`；该设置行也只对能调用 `limits()` 的 Peer 渲染 |
| 并发 | 单一导入槽位；同一 Host 一次只运行一个导入（并发请求得到 `busy`） |

## 2. 它怎么工作

### 来源与流程

- **上传 ZIP**：浏览器先调 `limits()`，超过 `maxUploadBytes` 的文件不发送；ZIP POST 到 `api/deepseek-chat-import/archive?workspaceId=…`。Host 把请求体流式写入 `stagingDirectory` 中一个没有文件名的暂存文件（写到 `maxUploadBytes` 即停），再用 yauzl 从暂存文件读取目录、只读需要的条目，不再把整包读进内存。暂存文件在导入结束或 Host 进程退出时释放。
- **从账号导入**：浏览器把 `{ workspaceId, client }` POST 到 `api/deepseek-chat-import/account`。Host 先 `openChatHistoryExport()` 打开导出请求并 `request()`，之后每 `exportPollIntervalMs`（默认 3000 ms）轮询 `read()`，最多等 `exportWaitTimeoutMs`（默认 30 分钟）；完成后用带签名的链接下载到 `stagingDirectory`（上限 `maxUploadBytes`），再按上传 ZIP 的方式导入。等待期间登录被替换或移除会以 `signed-out` 结束；服务端拒绝重新导出时复用上一次导出，结果带 `reusedExportAt`（之后的新会话不在其中）。关闭对话框只停止本 Host 的等待，服务端的导出仍会继续。
- 两条路由都返回 `application/x-ndjson`（进度 + 结果；协议细节可对照 [IMPROVEMENTS.md](IMPROVEMENTS.md) 的 E 节）；关闭对话框、连接断开或卸载插件会中止导入，取消时已写入的会话保留。

### 选择

从 `chat_session_index.json` 按 `updated_at`（相同则 `inserted_at`，再按 id）取最新的 `maxSessions`（默认 1000）个，按压缩包顺序逐个导入。**用户不能挑选**；某个会话失败时由索引里下一个更旧的补位；更旧的会话计入「超出上限」被跳过，结果里列出数量。

### 分支

只保留 `current_message_id` 指定的消息链；该字段缺失、为 `null` 或指向不存在的消息时，取 id 最大的消息。其他分支丢弃。

### 事件映射

- 每个 USER 消息开一个 turn；首轮在 `user/message` 之前写一条空的 `system/message` 作为受保护的 surface 头，恢复时由真实系统提示替换，不产生模型消息
- 思考与正文切成 step；联网搜索写成 `web_search` 调用、打开的网页写成 `web_fetch` 调用（标准搜索/抓取卡片）；`READ_LINK` 按链接页面逐行写成 `[title](url)` Markdown
- 图片（png/jpg/jpeg/webp/gif）在附件服务保存成功时成为图片附件；其余图片与所有非图片文件成为**合成文件卡片**：显示类型图标、名称与导出中的大小，但无字节、不能打开、不指向任何已保存对象（非图片文件本体不在导出中）
- 回答被内容过滤（`CONTENT_FILTER`）的提问与回答一起略去；非 `FINISHED` 回答、模板回答与没有可导入内容的回答不进入模型上下文，该轮以错误行结束；`PARTIAL_FILE_READ` / `TOOL_FIND` / `TIP` / `CONTENT_RISK` 不导入
- 标题沿用原标题，折叠空白并截断到 `maxTitleBytes`（默认 80），固定为用户标题；事件时间沿用导出时间且单调不减；`createdAt` = 第一条事件时间
- 空文本用户消息保留空文本块；`user.json` 不读取

### 写入链（0.3.x）

```
validateSessionLog()                              ← 与 live 会话相同的种子校验
sessionData.create(header, { seed })              ← 创建已存储会话的数据
agents.createFromData(data, { mode: 'create' })   ← 交给 Agent factory 写入 header 与事件、进入并宣告会话
attachSession()                                   ← 把会话加入工作区
```

- 每个导入的会话短暂地作为一个 live Agent 运行，随后立即 dispose 关闭数据；存储日志以 `session/end-seed` 结尾
- 每个 Agent 的 `session/created` 写入投影检查点，**冷列表行立刻带标题**（免重启）；浏览器仍在每次尝试后调用 `sessions.refresh()`
- 写入前检查工作区仍已登记且目录存在；会话之间让出事件循环；一个会话失败不影响其他会话

### 限制（官方 README「已知限制」摘要）

- **只支持一种导出结构**：面向 2026-11-12 结构，`manifest.json` 的 `export_format_version` 必须为 3；更旧的 v3 也能导入，但不是支持目标
- **不支持目录和 Host 路径**：来源只有上传的 ZIP 与账号导出
- **非图片附件没有本体**：导出里没有字节，只能生成空文件卡片
- **不导入的内容**：其他分支、被内容过滤的轮次、`CONTENT_RISK` / `TIP` / `TOOL_FIND` / `PARTIAL_FILE_READ`、`READ_LINK` 的加密正文（只显示导出的 url 与 title）、搜索结果的 `snippet` 与 `site_name`、`pinned` 标记、逐 token 时间与 `accumulated_token_usage`
- **重复导入产生重复会话**：再次导入同一导出会再写一组会话；导入不记录哪些会话已导入过，重复也不会被识别或删除（对话框在导入前说明）
- **复用已有导出**：服务端拒绝重新导出时使用上一次导出，带不进之后写下的会话；结果写明生成时间
- **暂存磁盘**：导入需要与压缩包大小相当的空闲磁盘空间（最多 `maxUploadBytes`，默认 5 GiB）；空间不足时以 `staging-failed` 失败；已在 macOS 上运行过，Windows 上没有运行过
- **目录缺陷会拒绝整个压缩包**：stored 条目大小不一致、条目名为绝对路径或含 `..` 段时，整包以 `unreadable-archive` 失败
- **没有事件引用的图片**：第一遍图片扫描保存的图片在轮次被撤回、分支被丢弃或会话后来校验失败时，会成为无引用附件，且没有删除接口
- **已存储但未附加**：加入工作区失败时会话留在存储中、不属于该工作区，结果在 `skipped` 中列出
- **每个会话一个 Agent**：没有 Agent factory 的组合无法导入
- **英文诊断**：部分被排除回答/失败搜索说明与 `too-large` 说明是固定英文文本

### 失败与错误码

在第一遍扫描之前检测到的失败不写任何内容；目录损坏的压缩包被整体拒绝。每个会话写入前完成转换并经 `validateSessionLog` 校验；失败或条目读不出来的会话被跳过，不影响其他会话。

错误码成体系（`reason`）：

| 分组 | 错误码 |
|---|---|
| 压缩包 / 索引 | `too-large`（文件或账号导出超过 `maxUploadBytes`，或条目超过 `maxEntryBytes`，包括 `manifest.json` 与 `chat_session_index.json`）、`unreadable-archive`、`missing-manifest`、`missing-index`、`unsupported-version`、`no-conversations` |
| 工作区 / 并发 | `workspace-not-found`（导入中途出现则停止，已写入的保留）、`busy` |
| 账号导入 | `signed-out`、`no-chat-account`、`account-request-failed`、`export-failed`、`export-timeout`、`download-failed`、`staging-failed` |

配置默认值：`maxSessions=1000`、`maxUploadBytes=5 GiB`、`maxEntryBytes=256 MiB`、`maxTitleBytes=80`、`exportPollIntervalMs=3000`、`exportWaitTimeoutMs=30 分钟`、`stagingDirectory` 默认系统临时目录下 `dsh-deepseek-chat-import`（发行组合设为 `$DSH_HOME/cache/deepseek-chat-import`）。

## 3. 能力对比

| 维度 | 官方导入（0.3.x） | 我们（0.5.x） |
|---|---|---|
| 入口 | 设置 → 通用设置 → 数据管理 → 「导入 DeepSeek 会话」 | `dsh-import-tui`（或 `dsh-import --tui`）/ `dsh-import` / `dsh-import.cmd` / `import_deepseek_chat` 工具 |
| 来源 | 已登录的 DeepSeek 账号；或上传 `deepseek_data-*.zip` | ① Edge 扩展按需抓取打开的会话导出 JSON；② 从官方 ZIP 里挑 |
| 来源形态 | 仅上传 ZIP 或账号导出；**不支持解压目录 / Host 路径** | 扩展导出的 JSON 文件、目录、官方 ZIP 路径都支持；**不支持账号导入** |
| 选择粒度 | ❌ 不能挑；按 `updated_at` 取最新 `maxSessions` 个 | ✅ 逐条勾选 / 挑选（扩展勾选、`--pick`、TUI） |
| 数量上限 | `maxSessions` 默认 1000（可配），更旧跳过；ZIP ≤ 5 GiB、单条目 ≤ 256 MiB | 抓取路径无固定条数上限（受浏览器缓存/抓取范围限制）；ZIP 路径无 1000 条上限，单条目 ≤ 256 MiB；整包读入内存 |
| 分支保留 | ❌ 只留 `current_message_id` 链 | 🟡 扩展抓取路径保留全部版本（`revisions.md`）；官方 ZIP 路径只留当前分支 |
| 非图片附件 | ❌ 空文件卡片（无字节、打不开） | 🟡 扩展抓取路径能拿到时保留真实文件；官方 ZIP 路径只留文件名与大小 |
| 搜索 / 链接 | ✅ `web_search` / `web_fetch` 卡片 + `READ_LINK` → Markdown | ❌ 目前只有正文文字（0.6 的 C 计划对照官方实现） |
| 重复导入 | ❌ 再导一次写一组重复会话（无去重） | 🟡 同次导入内按对话 id 去重；跨次重复导入仍会新建会话（去重 v2 在 0.6） |
| 侧栏标题 / 免重启 | ✅ 写入即显示（`session/created` 投影检查点） | 🟡 独立 CLI/TUI 需先退出 DSH、导入后重启；Host 插件在进程内但仍写磁盘，未接宿主写入链；标题打开一次才恢复 |
| 账号与隐私 | 账号导入免手动导出，但由 Host 请求官方导出整包并暂存磁盘；ZIP 需先手动导出再上传 | 不要求 DSH 登录 DeepSeek 账号；扩展只读页面响应、按需抓取；ZIP 路径本地读取并只导入选中会话（整包读入内存，不上传） |
| 大包 / 内存 | 磁盘暂存 + yauzl 按条读，单条 ≤ 256 MiB；一次只跑一个导入 | ZIP 路径整包读入内存，单条 ≤ 256 MiB；无账号导出流程 |
| 错误诊断 | 成体系错误码（上表），NDJSON `outcome` | 错误枚举 `too-large` / `unreadable-archive` / `missing-manifest` / `missing-index` / `unsupported-version` / `no-conversations` / `workspace-not-found` / `no-match` / `invalid-argument` / `no-input` / `read-failed` / `write-failed` / `host-running` / `skipped`；`--json` 可消费 |
| 会话运维 | 无 | ✅ `dsh-session`：list / doctor / move / workspace-move / delete / repair |
| DSH 版本 | 0.2.2-rc.3 引入（默认关闭）；0.3.x 默认挂载；0.2.x 需手动启用 | `engines.dsh: >=0.2.2-rc.3 <0.4.0-0`（本机 0.3.0-rc.4 核对；HANDOFF 2026-12-17 核对 0.3.0-rc.3） |
| 维护成本 | 随官方版本更新 | 需要自己跟会话格式与导出结构 |

## 4. 我们的优势（定位校准）

1. **按需抓取**：打开哪条抓哪条，不需要先导出整包，也不要求 DSH 登录 DeepSeek 账号
2. **官方 ZIP 挑着导**：不受 `maxSessions`（默认 1000）上限，也不受账号导入「复用上次导出」（`reusedExportAt`）影响
3. **分支不丢（扩展路径）**：官方 ZIP 与官方插件丢掉的多个编辑版本，扩展抓取路径保留在 `revisions.md`
4. **附件本体（扩展路径）**：官方导出里非图片文件没有字节，扩展能拿到附件时写真实文件；官方 ZIP 路径同样只留文件名/大小
5. **同次导入内按 id 去重**：多份导出含同一对话时只导最全的一份，同一次导入不会为同一对话写两份。**校准**：2026-11-18 旧版写的「重复导入幂等」只对同一次导入成立；跨次重复导入仍会新建会话，跨次去重（内容比较 / 来源优先级，`去重 v2`）列在 0.6
6. **会话运维**：`dsh-session` 提供 list / doctor / move / workspace-move / delete / repair

## 5. 官方更强的地方（0.6 更新后）

> 0.6（2026-12-28）补齐了此前的主要差距：官方 ZIP 的搜索/链接映射（C）、宿主写入链与免重启/标题投影（B）、设置页入口/拖拽/NDJSON 进度（E）、
> fd 流式 ZIP + 5 GiB/256 MiB 上限（F）、跨次去重 v2 与完整存档（D+）。以下为 0.6 之后仍成立的点：

1. **账号导入免手动导出**：在设置页登录 DeepSeek 账号后一键导入；我们不做账号导入，仍要先打开对话抓取，或手动导出 ZIP。
2. **零配置默认**：官方插件随 DSH 0.3.x 默认挂载；我们的设置页入口需要安装本插件（bundle/本地链接）。
3. **整包全量省事**：只想把最近 1000 条一次搬过来时，官方不用挑；我们鼓励按需挑，`--pick all` 也能全量但需要手动指定。
4. **零维护**：官方随 DSH 版本迭代、格式变化由官方跟随；本项目的 ZIP 解析/会话格式/宿主 API 需自行跟进（已支持 DSH 0.3.x；0.4.0-alpha 未验证）。

搜索卡片/链接、导入即显示、大包按条读我们在 0.6 已对齐；扩展路径仍不产出 `web_search`/`web_fetch` 卡片（扩展没有抓取工具记录，只保留 `references` 链接），官方 ZIP 路径才映射。

## 6. 定位

```
官方：整包（账号或 ZIP）→ 最近 maxSessions（默认 1000）条全量导入
      省事、账号免导出、默认挂载随版本维护；
      不可挑、有 1000 上限、丢分支、非图片无字节、重复导入重复、需要整包/账号

我们：按需抓取 → 精确导入 + 官方 ZIP 挑选/分支 + 去重/存档 + 原生设置页 + 会话运维
      不用 DSH 登录 DeepSeek 账号；扩展路径不用整包，ZIP 路径可挑、不受 1000 上限与导出复用影响；
      扩展路径保留分支与附件本体；0.6 起官方 ZIP 也映射搜索/链接卡片、走宿主写入链免重启、流式读 ZIP；
      跨次去重 v2 + manifest/memory 存档 + dsh-session 运维；
      不做账号导入；扩展路径无搜索/工具记录；0.4.0-alpha 未验证
```

可行的组合用法：按会话选用（官方负责账号/整包；我们用扩展补附件、分支、去重、存档与运维；官方 ZIP 两边都能拿搜索卡片，选一边即可）。注意**同一会话两边都导会各得到一份**——官方不查重，我们的去重只认自己的账本/`manifest.json`，不识别官方导入的会话；建议同一会话固定用一边。

`import_deepseek_chat` 工具与 CLI 导入**保留**；0.6 起工具/设置页/CLI/TUI 共用导入核心与去重/存档。README 的「与官方导入插件怎么选（0.3.x；0.6 更新）」已按 0.6 事实刷新。

## 参考

- 本机：`app.asar` → `/dsh/node_modules/@deepseek-ai/dsh-deepseek-chat-import/README.zh.md`（0.3.0-rc.4）
- GitHub：<https://github.com/deepseek-ai/deepseek-harness> → `packages/account/deepseek-chat-import/README.zh.md`（master）
- Release：<https://newreleases.io/project/github/deepseek-ai/deepseek-harness/release/dsh-v0.2.2-rc.3>
- Edge 商店：<https://microsoftedge.microsoft.com/addons/detail/klboneoglpkdhefejpnhbkjbjpiklfmn>
- 市场条目：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/13814>
- 旧记录：2026-11-18 的 0.2.2 版分析已被本文取代
