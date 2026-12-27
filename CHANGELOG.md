# Changelog

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)；`0.x` 阶段 API 与数据格式仍可能变化。

## [0.6.0] - 2026-12-28

> 0.6 的主线是把「导入」从独立 CLI 升级为 **DSH 原生入口 + 宿主写入链**，并补齐保真度、大包、去重与存档。

### Added

- **B：宿主写入链（DSH 0.3.x）**
  - Host 插件改走 `sessionData.create → agents.createFromData → workspace.attachSession`（+ 回读校验与标题投影），
    导入后**无需重启 DSH**、会话直接挂到工作区、侧栏标题立即可见；缺宿主服务时回退旧的磁盘写入路径并提示重启。
  - 工具 `import_deepseek_chat` 与原生 UI 共用同一个导入控制器 / 忙槽 / 工作区解析；支持工作区路径或 id、`dryRun`、
    官方 ZIP `pick`、`tail` / `fromMatch` / `keepInterrupted`；不再输出「仍需退出重启」的过时提示（宿主链可用时）。
- **E：原生设置页入口 + 拖拽导入**
  - `client.js` 注册「设置 → 通用 → 数据」里的 **「导入 DeepSeek 对话」** 行（`settings.general.group.data.item`，order 92）；
    点击或把本地 `.json` / 官方 `deepseek_data-*.zip` 拖到行/弹窗即可导入。
  - 弹窗流程：上传检查 → 会话列表（搜索、已导入标记、全选当前结果、清空、单条 ZIP 的分支选择、成本估算、目标工作区、
    轮数/只导文本/允许重复等选项）→ 导入（NDJSON 进度条、当前会话、逐项结果）→ 完成摘要；结束后刷新会话列表。
  - 停止三选项：**继续导入 / 保留已完成并停止 / 停止并丢弃**。丢弃会 `detachSession` + `archiveSession`（从工作区移除并归档；
    会话文件仍在本机，可用离线 `dsh-session delete` 清理）。
- **C：搜索 / 链接映射（官方 ZIP 路径）**
  - `TOOL_SEARCH` → `web_search`、`TOOL_OPEN` → `web_fetch`（标准搜索 / 抓取卡片所需的 `tool/call`、
    `tool/result` + `meta`：`sources`/`snippet`/`publishedAt` 与 `url`/`statusCode`/`truncated`）；
    `READ_LINK` → Markdown 链接；失败搜索 / 打开写成错误结果；WIP、无地址打开、空查询、图搜、页内查找、部分读取、TIP 略去。
  - 一条回复按官方规则拆成有序 step；`--thinking` 仍可把思考以引用块放进正文（默认只进 `thinking.md`）；
    扩展 JSON 路径保持原样（扩展未抓取搜索/工具记录，`[reference:N]` 仍改写为链接）。
- **F：大包 / 两遍扫描 / 只导文本**
  - 官方 ZIP 改为 **fd 短句柄流式读取**，不再把整包读进内存；默认上限 **归档 5 GiB / 单条目解压后 256 MiB**，
    ZIP64、stored/deflate、CRC、加密/多卷/路径穿越/重复条目等校验；上限可用 `import.config.json`
    `maxArchiveBytes` / `maxEntryBytes` 覆盖。
  - 附件两遍处理：先规划清单（data URL / 官方 `export_path` 条目 / 仅链接或元数据），再落盘；单个附件失败只记该条并继续；
    官方导出里的图片/文件若带 `export_path` 字节会落盘，缺失或过大时记失败并留占位。
  - 新 `--text-only`：只导文本，不读/不写附件字节，正文不带附件行；附件名仍保留在 `memory.md` / `manifest.json`。
- **D+：导入记录 / 去重 v2 / 完整存档 / 分支 / 估算 / 停止**
  - 导入账本：`$DSH_HOME/storages/dsh-deepseek-import/imports.json`（原子写入 + `.bak` + 锁；损坏可回退；
    会话被删后的旧标记自动忽略；`.dsh-imported/*/manifest.json` 作为账本丢失时的回退标记）。
  - 跨次去重 v2（默认 `--dedupe=skip`）：同 id 且内容指纹相同 → 跳过 `already-imported`；内容不同时按
    「来源更新时间 → 消息数 → 来源优先级（官方 ZIP > 扩展 JSON > 原始）」选优：新候选更优才导入并记为 `replaced`
    （旧会话**不自动删除**）；已有更优则跳过；`--allow-duplicate` / `--dedupe=all` 强制再导入。
    同一批内仍按 id 去重。
  - 每个导入会话都写 `.dsh-imported/<sessionId>/manifest.json`（来源/分支/选项/轮数/指纹/附件/估算/实际文件）；
    当会话省略了原始内容（截断、分支起点、未导入其他分支、旧版本、未内联思考、附件未保存/只导文本、中断、超长）时另写
    **`memory.md`** 完整存档（含工具调用/搜索结果/链接/思考/全部版本/其他分支附录）；不调用模型、不生成摘要。
    旧的 `transcript.md` / `thinking.md` / `revisions.md` / `references.md` 规则保留。
  - 分支选择（官方 ZIP）：`--branch current|latest|longest|<序号>|<叶子消息 id>`，`--list-sessions` 显示分支数与已导入标记；
    TUI 单条 ZIP 多分支时列出分支（回车 = 当前）；`--branchLeafId` 用于精确按叶子 id。
  - 成本估算（可选提示）：按字符启发式估算上下文 tokens / 参考费用（默认 `deepseek-flash` 价目，可用 `import.config.json`
    的 `model` / `pricing` 覆盖）；**仅在预览/结果展示，导入本身不调用模型、不产生费用**。
  - 停止三选项（CLI 交互 / TUI / 原生 UI）：继续、保留已完成并停止、停止并丢弃；`--json` / 非 TTY / 断开连接默认 keep。
    丢弃只回滚**本次运行**写入的会话与旁挂，不动预先存在的会话、`workspace.json` 与账本。
  - TUI 0.6：支持官方 ZIP、`[已导入]` 标记、`/关键词` / `s:` 搜索（`all` = 当前筛选结果）、全选/清空、分支选择、
    选中已导入会话时确认重复、成本估算、Ctrl+C 三选项与结果摘要；扩展 JSON 的旧交互保持兼容。
- **工作区/会话运维加固**
  - `dsh-session workspace-move --move-dir`（别名 `--relocate`）：DSH 完全退出后一条命令完成「复制旧目录（保留）→
    迁移登记/项目目录/header.cwd → `--title` 同步标题 → 校验」；`--remove-old` 在校验通过后删除旧目录（仅可与 `--move-dir` 同用）；
    目标非空、旧路径为 Junction、目标在旧目录内、旧目录含 `DSH_HOME` 等情况拒绝；`host-running` 在复制/删除前拒绝。
  - `dsh-session doctor` 新增检查：缺失工作区路径、`header.cwd` 无效/目录不存在、项目目录名与 `header.cwd` 不一致、
    会话当前目录（`workspace-root/change`）与 `header.cwd` 错位（worktree 子目录不误报）；`--json` 带 `hints`。
  - 文档：[docs/WORKSPACE-MIGRATION.md](docs/WORKSPACE-MIGRATION.md) 写入一条命令流程、失败恢复表、Junction 救援与真实迁移案例。

### Changed

- **`--json` 改为 NDJSON 行协议**（破坏性变更）：stdout 只输出 `progress` 行（`scan` / `attachments` / `write`）与**唯一一行**
  `outcome`（`{ok:true,value}` 或 `{ok:false,error:{reason,code,message}}`）；`--json` 下人类日志只进 `import.log`；
  非 `--json` 输出不变。解析脚本请读最后一行 outcome。
- **跨次重复导入默认跳过**（`--dedupe=skip`）；需要保留旧行为（每次新建）请加 `--allow-duplicate` / `--dedupe=all`。
  已有旧会话在「新版本替换记录」时不会自动删除，会在结果里提示。
- 官方 ZIP 的 `--pick` / `--list-sessions` 仍按编号或 id 选；新增 `inspectImportSource` 供原生 UI 使用（`kind` 按内容魔数判断，
  不依赖扩展名，暂存文件 `.upload` 也能识别 JSON/ZIP）。
- 插件包新增客户端导出（`exports["./client"]`、`dsh.client.platform = "web"`）与 0.6 运行时模块；`files` 清单同步。
  `import_deepseek_chat` 在 Host 写入链可用时不再要求重启；仅在 0.2.x / 缺宿主服务时回退直写磁盘并提示重启。
- 停止/取消：独立 CLI 在 DSH 运行时仍以 `host-running` 拒绝写入；`--apply` 类命令同样。Host 插件/UI 在进程内，不受该探测拦截。

### Fixed

- 官方 ZIP 分支选择：已解析叶子 id 不再被误当「1 基分支序号」；非法分支名/叶子返回 `invalid-argument` 而不是被吞成
  `no-conversations`；`--branch` 仅允许单个官方 ZIP 会话，扩展 JSON 请用 `--from-index/--from-match`。
- 官方 ZIP 暂存文件无扩展名时被当成 JSON 解析（`read-failed`）的问题：改为按 ZIP 魔数识别；ZIP 版本不对报
  `unsupported-version`，无法识别的 JSON 报 `unsupported-file`。
- 超限上传的 staging 清理：`/inspect` 现在把 `maxUploadBytes` 传给 staging，并清理残留文件/token；TTL 过期在 `peekToken` 里报
  `token-expired`（不会先被 sweep 变成 `token-not-found`）。
- Host 写入 seed：去掉开头的 `session/end-seed`（由 Session 落盘时在尾部追加）、时间统一为非负安全整数、标题按 UTF-8
  ≤ 80 字节截断、`messageSeqs` 指向首条用户消息；`tool/result` 必须带 `surfaceOp:'append'` 与 `sourceEventSeqs`。
- 客户端样式表 `meta().stylesheets` 引用了 factory 内常量导致 `CSS is not defined` 的问题：样式提升到模块作用域。
- 诊断/恢复：`doctor` 如实报出历史失效工作区与 stale `header.cwd`（非零退出）；`workspace-move` 标题与路径同一次原子写入，
  `writeStore` 备份名冲突自动加序号并清理失败 `.tmp-*`。

### Tests / CI

- `npm test` 扩展到 **30 个测试脚本**；新增：`test-search-links`、`test-official-archive`、`test-attachments`、`test-archive`、
  `test-ledger`、`test-estimate`、`test-ndjson`、`test-picker`、`test-tui-zip`、`test-cli-json`、`test-stop`、`test-dedupe`、
  `test-official-branch`、`test-host`、`test-client-module`、`test-client-render`、`test-doctor-paths`；`test-workspace-move` 扩到 102 项。
- CI 与发布工作流：语法检查新增 0.6 模块与 `client.js`；测试步骤按主题拆分（C / F / D+ / NDJSON / 停止 / 分支 / TUI ZIP / Host / Client / Doctor）。

### Verification

- 本机 DSH `0.3.0-rc.4` 桌面版实测：安装本地 bundle 后 Host 插件与客户端 slot 激活（`settings.general.group.data.item`
  occupant `dsh-deepseek-import`，order 92）；`import_deepseek_chat` 干跑、真实宿主写入链（JSON 与含搜索/链接的官方 ZIP）
  成功——会话落盘、挂到工作区、`session/end-seed` 在尾部、标题投影缓存即时生成；重复导入被 `already-imported` 跳过。
- 自动化测试 30 项全绿（Windows 11 + Node 24.13）；Linux CI 尚未在本轮实跑。
- 发布：`main` `093084b` → tag `v0.6.0` → `publish.yml` 成功 → npm `dsh-deepseek-import@0.6.0`（latest）+ GitHub Release（`edge-extension-0.6.0.zip`）；CI `main` 成功；Edge 商店上传待用户。
- **未完成/未验证**：原生弹窗的视觉/拖拽交互未在图形界面逐项点验（slot 已激活；模块装配、静态检查与 row/dialog idle 初始渲染冒烟通过）；Linux CI；
  DSH `0.4.0-alpha`；宿主写入失败后残留孤儿会话的恢复路径；真实大包（接近 5 GiB）性能。

## [0.5.2] - 2026-12-26

### Added

- **0.5.2 入口可发现性**
  - npm 包新增 `dsh-import-tui` 命令（`dsh-import --tui` 等价），直接进入交互式导入；
    源码仍可 `node dsh-import-tui.mjs`。`dsh-import --help` 会列出这两个入口。
    `--tui` 只能单独使用；与 `--dry-run`、`--workspace`、文件参数等并用会直接报错，
    不再静默忽略（避免「以为 dry-run 结果还是写盘」）。
  - Edge 扩展导出后可点「复制导入命令」一键复制 `dsh-import-tui`；页脚提示改为
    `dsh-import-tui` / `dsh-import 文件名`，并提示未安装先 `npm i -g dsh-deepseek-import`。
    Windows 工作区里的 `dsh-import.cmd`（双击 / 拖 JSON）入口保留。
  - 回归：`verify/test-tui-entry.mjs`；CI 与发布工作流新增 `test-import-safety`、`test-tui-entry`，
    发布工作流补跑之前遗漏的 `test-plugin`、`test-workspace-shape`；CI 语法检查补
    `selection.mjs`、`host-process.mjs`、`edge-extension/popup-selection.js`、`index.js`。

### Fixed

- **误导入整份导出**：TUI 的对话多选以前把空回车当成 `all`。现在直接回车
  **取消**，`all` / 编号 / 区间仍须显式输入；工作区序号仍保留回车=1 的默认值。
  对应的纯解析函数抽到 `selection.mjs`，回归测试覆盖「只导入第 2 条」。
- **导入后落入「未分组」**：独立 CLI/TUI 在 DSH 运行期间写 `workspace.json`
  会被运行中的 DSH 用内存旧状态整份覆盖，之后重启也补不回。现在写入前探测
  运行中的 DSH，以新错误码 `host-running` 拒绝，并提示先完全退出再导入。
  临时 `DSH_HOME`（测试/隔离）与进程内 Host 插件不受此拦截。`dsh-session` 的
  `move / workspace-move / delete / repair --apply` 与旧脚本同样加了这道保护
  （只读与 dry-run 不受影响）。
- **Host 插件提示更如实**：`import_deepseek_chat` 的工具描述与返回消息不再说「下次刷新可见」，
  而是说明插件仍直接写盘、导入后应尽快退出并重启 DSH（重启前不要继续改工作区），
  以免用户误以为已走宿主写入链。
- **扩展自动刷新把勾选重置为全选**：以前一个都没勾时，只要捕获列表有更新触发
  `render()`，所有复选框都会重新变回勾选。现在首次打开默认不勾选，之后刷新
  保留当前勾选集（包括空集）。

### Docs

- 项目规范新增「版本号与发布」：npm / Edge 扩展 / GitHub tag+Release 保持同一版本号；
  单个渠道单独补发后，其他渠道下次更新要对齐到最新版本，或整体提升一个版本号；
  **发新版前必须先通知用户并得到确认**（见 `AGENTS.md` / `CONTRIBUTING.md`）
- 路线图：0.5.2 入口方案落地为「`dsh-import-tui` bin + `dsh-import --tui` + 扩展复制命令」；
  记录 0.6 重排（**拖拽导入**加入待办，与 B/E 原生入口同批）与市场补投现状（2026-12-26 核查）
- README 新增「与官方导入插件怎么选（0.3.x）」；官方插件事实更新到 DSH 0.3.0-rc.4
  （默认挂载、通用设置入口、从账号导入、`maxSessions` 默认 1000、新写入链）；
  `OFFICIAL-IMPORT.md` / `IMPROVEMENTS.md` / `DECISIONS.md` 同步刷新；README 的插件安装命令
  改为 `dsh plugin --profile web add ...`，并补充 Host 插件路径的退出重启注意事项

## [0.5.1] - 2026-12-20

### Fixed

- npm 0.5.0 的 tarball 里 `edge-extension/manifest.json` 还是 `0.4.0`（manifest 版本是发版之后才改的）。
  0.5.1 把 `0.5.0` 的 manifest 正确带进 npm 包；代码与 0.5.0 相同。
  npm 不允许重发已用过的 `name@version`，0.5.0 不撤，直接弃用并升级到 0.5.1 即可。
- Edge 扩展 manifest 也同步到 `0.5.1`（GitHub Release 资产 `edge-extension-0.5.1.zip`），
  npm 0.5.1 tarball 里的 manifest 仍是 0.5.0。

## [0.5.0] - 2026-12-19

### Added

- **D：从官方导出的 `deepseek_data-*.zip` 里挑会话导入**。不再只能整包照单全收：
  - `node dsh-import.mjs <zip> --list-sessions` 列出编号 / 标题 / 更新时间 / 消息数
  - `--pick 1,3,5`（编号或会话 id/前缀，`all` 也行）；不给 `--pick` 会在终端把列表列出来让你输
  - 内置零依赖 ZIP 读取（stored/deflate，含 ZIP64 目录字段）；读 `manifest.json`（只支持
    `export_format_version: 3`）、`chat_session_index.json`、选中的 `chat_sessions/<id>.json`
  - 按 `current_message_id` 取官网当前分支；正文取 REQUEST/RESPONSE，思考取 THINK，
    附件只保留文件名与大小（搜索卡片 / 链接还原仍是后续 C 的工作）
  - Host 插件的工具多了 `pick` 参数，也能直接接收官方 ZIP 的路径
- **H：错误分类枚举**（`import-errors.mjs`）：`invalid-argument` / `no-input` / `read-failed` /
  `unreadable-archive` / `missing-manifest` / `missing-index` / `unsupported-version` /
  `no-conversations` / `workspace-not-found` / `no-match` / `too-large`。CLI 的 `--json`
  失败输出改为 `{ ok: false, error: { code, message } }`；TUI 打印 `✗ [code] …`；
  Host 插件的工具结果多一个 `errorCode` 字段
- README 增加 Chrome 说明：扩展兼容 Chrome（MV3 / Chrome 111+，只用标准 `chrome.*` API），
  但未上架 Chrome Web Store，可用「加载已解压的扩展程序」手动加载

### Changed

- **A：空的 system 头**。导入（以及 repair 补头）写 `system/message` 时用空 `content: []`，
  不再把一句「本会话的历史来自导入…」塞进模型上下文；它只占住受保护的 surface 节点 0
- **G：时间语义**。`header.createdAt` 改为第一条事件的时间；事件时间取消息自带的时间
  （官方导出有 `inserted_at`，扩展导出有 `time`），缺失时才用当前时间；事件时间单调不减
- 发布工作流现在会在打 tag 时创建一个 **GitHub Release**（此前只有 tag 和 npm 发布），
  并把扩展 zip 作为 Release 资产附上
- Edge 扩展代码本版没有改动，manifest 版本随发版对齐为 `0.5.0`（用于 Edge 商店更新上传）

## [0.4.0] - 2026-12-17

### Added

- **`dsh-session` 命令集**（同一个包的第二个 bin），把会话的四份状态放在一起处理：

  | 命令 | 作用 |
  |---|---|
  | `dsh-session list` | 每个工作区登记了哪些会话 |
  | `dsh-session doctor` | 只读体检（转发 `doctor.mjs`） |
  | `dsh-session move <id...> --to <工作区>` | 跨工作区迁移，**支持多选** |
  | `dsh-session workspace-move <工作区> --to <新路径>` | 迁移工作区路径，同步跟随会话的 `cwd` |
  | `dsh-session delete <id...>` | 永久删除（会话目录 + 旁挂文件 + 投影缓存 + 登记 + 归档/置顶） |
  | `dsh-session repair [<目录>...]` | 补 `system` 头 / 重排序号 |

- `session-core.mjs`：四份状态的 `plan*` / `apply*` 唯一真源，不打印、不读 `argv`，
  CLI / 旧脚本 / TUI / Host 插件都复用它
- `doctor` 新增「归属与 cwd 一致」检查：登记在工作区、但 `header.cwd` 指向别处的会话会被单独列出。
  DSH 运行时只按 `cwd` 过滤列表，这类会话不会报错、只是默默不显示，以前 doctor 也查不出来
- **兼容 DSH 0.2.2-rc.3 的子 agent 会话**：子会话用裸 UUID（不带 `session-` 前缀）作 id，
  header 带 `origin: "subagent"` 与 `parentSession`，且不登记到任何工作区。现在：
  `doctor` 不再把它们算成「未登记」并会检查父会话是否还在；`move` / `workspace-move` 按
  `parentSession` 把它们跟着父会话一起迁移；`delete` 会提示父子关系（不会连带删除）
- 读取会话只解压首帧（`readHeaderOnly`）：几十个会话的大目录下，迁移/删除计划不再把每条日志整份解压
- 所有破坏性命令默认 **dry-run**，显式 `--apply` 才写盘；`--json` 输出同一套 `changes` / `warnings` 结构
- 会话 id 支持短前缀（`dsh-session move 228f1ce4 --to ...`），工作区支持路径 / 标题 / id
- `engines.dsh: ">=0.2.2-rc.3 <0.4.0-0"`：声明同时支持 DSH 0.2.2-rc.3 与 0.3.0-rc.x。
  0.3 的会话格式（仍 v4）、`projectKey`、workspace/projcache 域都没变，Host 侧用到的
  `defineTool` / `ctx.tools.register(tool)` 也还在，所以是一份代码两个版本，不分叉
- Edge 扩展 manifest 版本对齐为 0.4.0（与 npm 包同号）
- 端到端测试：`verify/test-session-move.mjs`、`verify/test-workspace-move.mjs`、
  `verify/test-session-delete.mjs`、`verify/test-session-repair.mjs`、
  `verify/test-legacy-wrappers.mjs`（都在临时 `DSH_HOME` 里造数据，工作区路径故意带中文与空格），
  已接入 `npm test`、CI 与发布前检查

### Fixed

- **会话目录名算错导致「会话损坏」**：`projectKey` 不只把分隔符换成 `-`，还会把空格、中文等
  非 `[A-Za-z0-9._-]` 字符转义成 `~XXXX`。以前用 `replace(/[\\/:]/g,'-')` 近似，导入或迁移到
  含空格 / 中文的路径后，DSH 打开会报 `corrupt session log: header id and cwd identify ...`。
  现在导入器与会话工具共用同一份照抄自 DSH 的实现。
- **中文路径下删除会话会硬崩**：本机实测（Node 24 + Windows）`fs.rmSync` / `fs.cpSync` 在路径
  含非 ASCII 字符时直接以 `0xC0000409` 结束进程，`try/catch` 拦不住，表现为「会话目录删了、
  workspace.json 没改」的半截状态。改为自己走 `readdir/unlink/rmdir`（`removeTree` /
  `copyTree`），同样的路径下正常。
- `move` 支持一次迁移多个会话，并拒绝目标位置已存在同名会话目录（DSH 会因重复 id 拒绝启动）
- `move` 的目标工作区目录已被删除时给出警告（登记还在、`cwd` 指不到目录，迁过去 DSH 不会显示）
- 删除时一并清理 `workspace.json` 的 `archivedSessionIds` / `pinnedSessionIds` 残留
- 旁挂文件搬家失败（跨盘、文件被占用、权限不足）不再中断迁移：会话本体已经就位，只记一条警告
- **`doctor` 在大日志上偶发误报「可解压失败」**：0.3 家目录里最大的一份会话解开有 29 MB / 4747 帧，
  整份解压再 `join` 会让 Node 24 的 zstd 偶发 `Allocation error : not enough memory`（每跑一次
  随机 0–4 条会话命中）。改为 `eachFrame()` 逐帧解压、逐行解析，内存里只留当前帧和判断需要的几个值；
  单条日志读不出来只记该条，不再连带整份体检判死

### Changed

- `move-session.mjs` / `remove-session.mjs` / `repair-session.mjs` 改为薄封装，
  逻辑搬进 `session-core.mjs`；旧的默认「直接写盘」行为保留，避免打断已有脚本
- `repair` 的「空会话」（只有权限/沙箱设置事件）不再逐条报警，改为统计一行
- `--doctor` 与 `dsh-session doctor` 共用同一份实现；`DSH_HOME` 改为每次调用时解析
  （以前在模块加载时定死，程序里「先 import 再设环境变量」会去检查真实 `~/.dsh`），
  同一进程里跑两次也不再累加结果
- 写 `workspace.json` 改成「自检 → 备份 → 写临时文件 → rename」，半截 JSON 不会再出现

### Notes

- 投影缓存默认**不**清理：缓存记录的 `identity.cwd` 在迁移后自然失配，DSH 会自行重建；
  删掉缓存只会让侧栏标题退回「未命名」。需要干净状态时用 `workspace-move --clear-cache`
- 改完仍需重启 DSH（它只在启动时读 `workspace.json`）
- DSH 0.3 起官方 `deepseek-chat-import` 不再是默认关闭的可选 bundle，而是 Web 组合默认挂载的行
  （入口在「设置 → 通用设置」）；`ctx.sessionData` 等新 API 只有 0.3 有，若以后插件走宿主写入链
  需要按能力探测并保留 0.2 的磁盘回退

## [0.3.2] - 2026-11-10

### Fixed

- 在 DSH 沙箱内运行时，`whoami` / `icacls` / `reg query` 的管道被拒（`spawnSync EPERM`），
  导致 `--doctor` 的权限检查显示「获取当前用户」失败。改为把命令输出写进临时文件再读，
  沙箱内外都能用。

### Changed

- Edge 扩展的名称与描述改为本地化（`_locales/en` + `_locales/zh_CN`），商店列表可同时提供中英文
- 仓库文档整理：只保留 `README`、`ROADMAP`、`CHANGELOG`、`CONTRIBUTING`、`SECURITY`、`PRIVACY`、`THIRD_PARTY_NOTICES`

## [0.3.1] - 2026-11-05

### Added

- `CONTRIBUTING.md`（DCO 1.1 + 轻量再许可授权）、`SECURITY.md`、`THIRD_PARTY_NOTICES.md`、`CHANGELOG.md`
- DCO 检查工作流；README 增加项目状态与「非官方」声明


## [Unreleased]

- 验证「改完不重启 DSH 能否热加载新会话」（插件能不能纯磁盘操作，取决于这一条）
- 可选：导入时预热侧栏标题缓存（`--seed-title-cache`）

## [0.3.0] - 2026-11-05

### Added

- `--doctor`：一条命令体检环境、工作区字段与路径、会话日志结构、投影缓存覆盖、Windows 工作区权限
- 回归测试 `verify/test-workspace-shape.mjs`，并接入 CI

## [0.2.7] - 2026-11-05

### Fixed

- 自动注册工作区时缺 `createdAt`，导致 `workspace.json` 校验失败、DSH 无法启动
- 写入 `workspace.json` 前新增 schema 自检，失败即从备份回滚

## [0.2.6] - 2026-11-05

### Added

- `-w` 指向不存在的目录时自动创建（等同于 `mkdir -p`）

## [0.2.5] - 2026-11-05

### Added

- `-w` 指向未注册但存在的目录时自动注册为工作区

## [0.2.4] - 2026-11-05

### Fixed

- 导入时确保目标工作区对当前用户可写，避免 DSH 沙箱授权失败（`grantWrite` / Win32 5）

## [0.2.3] / [0.2.2] / [0.2.1]

### Fixed

- 插件入口惰性解析 `@deepseek-ai/dsh-tools`，缺该包时不再加载失败
- 参数 schema 中只有 `file` 必填

## [0.2.0] - 2026-11-04

### Added

- DSH Host 插件入口：注册工具 `import_deepseek_chat`
- 市场元数据（`locale/`、`icon.svg`、`cordis.patch.yml`）

## [0.1.2] - 2026-11-04

### Fixed

- 合并同一消息的两份副本时保留附件（并集），不再因正文更长而丢图

## [0.1.1] - 2026-11-04

### Fixed

- 导入的会话写入受保护的 `system` 头，避免继续对话后日志被判损坏
- 新增 `repair-session.mjs`：体检并修复已导入的会话

## [0.1.0] - 2026-11-04

### Added

- 首个发布：Edge 扩展抓取 + CLI 导入，会话重建、旁挂文件、自动截断、多版本、中断输出
