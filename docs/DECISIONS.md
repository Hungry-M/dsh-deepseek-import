# 决策记录：官方导入插件之后

> 时间跨度：2026-11-12（官方插件发布）→ 2026-11-18（首次记录）→ **2026-12-26（复核与追加决策）**
> 状态：已决策；2026-12-26 复核以本机 DSH `0.3.0-rc.4` 与官方插件 `0.3.0-rc.4` 为准；2026-12-28 追加 0.6 落地决策

## 背景

DSH `0.2.2-rc.3` 引入官方插件 `@deepseek-ai/dsh-deepseek-chat-import`，支持把官网导出的 `deepseek_data-*.zip` 导入工作区并继续对话。这与本项目「把 DeepSeek 对话导入 DSH」的核心能力重合。

> 2026-12-26 更新：该插件在 `0.3.x` 已**默认挂载**在 Web / 桌面 profile，入口移到「设置 → 通用设置 → 数据管理 → 导入 DeepSeek 会话」，并新增「从已登录 DeepSeek 账号导入」；详见 [OFFICIAL-IMPORT.md](OFFICIAL-IMPORT.md)。

## 时间线

| 日期 | 事件 |
|---|---|
| 2026-11-10 | 本项目：npm 0.3.2；Edge 商店上架；市场 PR #13814 合并 |
| 2026-11-11 | 项目交接会话建立（上下文从 6.7 MB 降到 4.4 KB） |
| 2026-11-12 | 官方插件随 `0.2.2-rc.3` 发布（release note：*Add an experimental DeepSeek chat import plugin*），当时为默认关闭的实验插件 |
| 2026-11-18 | 发现本机已装官方插件（默认关闭）；核对实现；讨论项目定位；0.4.0 落地：`session-core.mjs` + `dsh-session` CLI（未发布 npm） |
| 2026-12-17 | 核对 DSH 0.3.0-rc.3 兼容（会话格式仍 v4；0.3 起官方插件默认挂载；`ctx.sessionData` 取代旧创建 API）；0.4.0 发布 |
| 2026-12-19 | 0.5.0：D 官方 ZIP 挑会话、A 空 system 头、G 时间语义、H 错误分类枚举 |
| 2026-12-20 | 0.5.1：对齐 npm tarball 与 Edge manifest 版本；GitHub Release |
| 2026-12-26 | 复核官方插件 0.3.0-rc.4 现状；市场核查；用户确认「先完成 0.5.2 → 补投市场 → 再推进 0.6」；**拖拽导入加入 0.6 待办** |
| 2026-12-26 | 0.5.2 发布（npm / GitHub `v0.5.2` / Edge manifest 统一 0.5.2）：`dsh-import-tui` bin + `dsh-import --tui`、扩展「复制导入命令」；含 TUI 空回车取消、`host-running` 拒绝（含 `dsh-session --apply`）、扩展首次不预选等修复 |
| 2026-12-26 | 补投执行：仓库补 `deepseek-harness` topic + 更新 description；Awesome 条目更新 PR #26927；DSH Open issue #1333；DSH Marketplace 提交 API 500/超时 → 兜底 issue #38 |

## 讨论过的三个选项（2026-11-18）

### 选项 A：收缩为「会话运维工具」

- 砍掉导入相关 UI 与工具，只保留 CLI 导入
- 定位转向 doctor / move / delete / workspace-move / repair
- 优点：不与官方正面竞争
- 缺点：丢掉已经做出来的差异化能力（附件、分支、选择性）

### 选项 B：只保留抓取侧

- 扩展专注官方导出拿不到的东西：附件本体、超长对话、单条精确抓取
- README 写明「能用官方导出就优先用官方」
- 优点：边界清晰
- 缺点：CLI 价值被削弱

### 选项 C：归档项目

- 标记为「已被官方取代」
- 优点：省心
- 缺点：会话运维那块官方仍是空白，放弃可惜

## 决策（2026-11-18）

**采取 A + B 的并集，否决 C。**

具体：

1. **导入功能保留**（`import_deepseek_chat` 工具与 CLI 都不砍）
2. **定位改为互补**：官方负责「全量导出 → 全量导入」，我们负责「按需抓取 → 精确导入」+ 会话运维
3. **发布物补官方缺的**：扩展 zip（附件本体、超长对话、选择性抓取）
4. **README 增加对比章节**：明确写出官方更强的地方（搜索卡片、链接还原、导入即显示）
5. **0.4.0 收缩**：只做官方没有的 `move` / `delete` / `workspace-move` / `doctor`；`copy` / `branch` / `create-thread` 因原生已有而不做

## 决策理由（2026-11-18）

- 官方导入**不可选**：一次导入整包，且只取最新 `maxSessions` 个，更旧的跳过
- 官方**丢分支**：只保留 `current_message_id` 链，其他编辑版本丢弃
- 官方**缺附件本体**：非图片文件在导出包里没有字节，只能生成空卡片
- 官方**重复导入会写重复会话**：我们同次导入内按 id 去重
- 官方的强项（搜索卡片、链接、导入即显示）我们承认，并列入改进路线

> 2026-12-26 校准：以上仍成立；其中「我们按 id 去重」目前仅指**同一次导入内**（多份导出含同一对话时保留最全的一份；官方 ZIP 索引与 `--pick` 也按 id 去重）。**跨次重复导入仍会新建会话**，跨次去重（内容比较 / 来源优先级，`去重 v2`）列入 0.6。

## 对已定计划的影响（2026-11-18）

| 原计划 | 调整 |
|---|---|
| `dsh-session copy` | ❌ 取消（DSH 原生「复制」已覆盖） |
| `dsh-session branch` | ❌ 取消（原生「分叉会话」Ctrl+Alt+F 已覆盖） |
| `dsh-session create-thread` | ❌ 取消（原生「新建对话」已覆盖） |
| `dsh-session move` / `delete` / `workspace-move` / `doctor` | ✅ 保留（官方无对应能力） |
| 导入相关改进 | 保留，并新增「借鉴官方设计」路线（见 `IMPROVEMENTS.md`） |

## 2026-12-26 复核与决策

### 官方 0.3.x 的新事实（对定位的影响）

1. **默认挂载**：0.3.x 起官方插件默认挂在 Web / 桌面 profile（可在 `cordis.patch.yml` 写 `disabled: true` 关闭）；0.2.x 时是默认关闭的实验插件，入口在「新建会话」的上传按钮。
2. **来源翻倍**：从「只有 ZIP」扩为「从 DSH 已登录的 DeepSeek 账号导入 + 上传 `deepseek_data-*.zip`」。账号导入由 Host 请求官方导出 → 轮询 → 下载 → 暂存；服务端拒绝重新导出时复用上一次导出（结果带 `reusedExportAt`，可能缺之后的新会话）。
3. **不变的限制**：仍按 `updated_at` 取最新 `maxSessions`（默认 1000，可配），用户不能挑；仍只保留 `current_message_id` 链；非图片附件仍是空文件卡片（无字节）；重复导入仍写重复会话；仍只支持 2026-11-12 导出结构（`export_format_version` 3）。
4. **新的强项与细节**：搜索卡片与 `READ_LINK` 链接映射、空 system 头、写入链 `sessionData.create → agents.createFromData → attachSession` + `session/created` 投影检查点（标题立显）、`maxUploadBytes` 5 GiB / `maxEntryBytes` 256 MiB 与磁盘暂存、yauzl 按条读、错误码成体系、仅 owner 可调、单导入槽位。
5. **我方 0.5.x 现状**：扩展按需抓取（不需要导出整包、不要求 DSH 登录 DeepSeek 账号）；0.5.0 起可从官方 ZIP 里挑会话（不受 1000 上限、同次导入内按对话 id 去重）；扩展抓取路径保留编辑分支（`revisions.md`）与抓到的附件本体；官方 ZIP 路径只取 `current_message_id` 当前分支、附件只留文件名/大小；`dsh-session` 提供 list / doctor / move / workspace-move / delete / repair；`engines.dsh: >=0.2.2-rc.3 <0.4.0-0`（本机 0.3.0-rc.4）。
6. **定位结论**：官方负责「整包 / 最近 1000 条全量导入」；我们负责「按需抓取 + 官方 ZIP 挑选 + 分支/附件 + 同次去重 + 会话运维」，并承认官方在搜索卡片/链接、账号免导出、导入即显示、大包读盘上的优势。
7. **口径调整**：官方账号导入让「免手动导出」卖点缩水；我方卖点改为「无需 DSH 登录 DeepSeek 账号、扩展路径无需整包导出/上传、官方 ZIP 路径可挑着导且不受 1000 上限与导出复用影响、按需选」。README 新增「与官方导入插件怎么选（0.3.x）」把官方更强的三点、我们更强的五点与适用边界写清。

### 决策

1. **推进顺序**：按用户 2026-12-26 确认的「先完成 0.5.2 → 补投市场 → 再推进 0.6」执行。0.5.2 的落地方式为 `dsh-import-tui` bin + `dsh-import --tui` + 扩展「复制导入命令」（保留 `dsh-import.cmd`）；**已于 2026-12-26 经用户确认发布**，npm / GitHub / Edge manifest 统一 `0.5.2`（Edge 商店上传由用户完成）。
2. **补投市场**：0.5.2 发布后补投 DSH Open（dshopen.org）+ DSH Marketplace（dshmarketplace.dev），并更新 Awesome 主目录条目描述；补投前给仓库补 `deepseek-harness` topic。（用户已在 2026-12-26 确认补投；执行结果见 ROADMAP/HANDOFF。）
3. **0.6 顺序**：C（搜索/链接映射）→ B/E（宿主写入链 + 设置页/侧栏原生入口 + 拖拽导入 + NDJSON `progress`/`outcome`）→ F（两遍扫描 + ZIP 上限/流式读）→ 体验类（D 挑选页增强：已导入标记/搜索/全选/清空/分支选择；去重 v2；保留轮数 + 完整存档；费用预估）。依据官方 0.3.x 与社区参考实现，见 [IMPROVEMENTS.md](IMPROVEMENTS.md)。ROADMAP 的 0.6 顺序与此一致。
4. **拖拽导入**：加入 0.6 待办（用户 2026-12-26 指定）——把本地导出的 JSON / 官方 ZIP 拖入 DSH 设置页/插件面板（或桌面入口）直接导入；与 B/E 同批；交互参考 `@siweimidu/conversation-import` 与 `@xueray/dsh-web-bridge`（后者仅借鉴交互，不搬代码）。
5. **文档口径**：README 新增「与官方导入插件怎么选（0.3.x）」；`OFFICIAL-IMPORT.md` / `IMPROVEMENTS.md` / `DECISIONS.md` 同步刷新到 0.3.0-rc.4 事实。发布后 README 的 zip 版本号已统一为 `0.5.2`。
6. **设计借鉴、不复制代码**：官方与社区项目一律只借鉴设计/交互，自行实现；许可注意：`@xueray/dsh-web-bridge` 为 PolyForm-Noncommercial（非商用），**不能搬代码**；`Starsky-Z/dsh-deepseek-sidebar-chat` 无 LICENSE，不借用代码；其余项目借鉴前先核许可。

### 市场现状（2026-12-26 核查）

| 渠道 | 现状 | 发版后行动 |
|---|---|---|
| Awesome 主目录（awesome-dsh-plugin） | PR #13814 于 2026-11-10 合并，条目在 main；**描述过时**（仍写「需加载已解压扩展」） | 更新描述：去掉「需加载已解压扩展」，加 Edge 商店、0.5.0 挑官方 ZIP、`dsh-session` |
| DSH Open（dshopen.org） | 未收录（issue 人工审核） | 补投 |
| DSH Marketplace（dshmarketplace.dev） | 只有 registry 影子条目（无详情页 / 未识别 npm / 无安装验证） | 补投（提交） |
| DSH Bazaar（dshbazaar.io） | 未收录（规则满足但扫描采样未覆盖；1★、创建已 50 天，无人工队列） | 记录，暂不单独投 |
| DSH Plugin Store / DshMarketPlace 精选榜 / 1e0zj Plugin Mall | 已停更 | 暂不投 |
| bradeGithub 市场 | 靠 `dsh-plugin` topic 自动扫描（应已收录，未直接验证） | 补 `deepseek-harness` topic 后观察 |
| dshfind / dsh.so | dshfind 已自动抓取 0.5.1；dsh.so 仍是 0.3.2（过期） | 发版后观察自动更新 |
| 仓库 topics | 有 `dsh-plugin`，缺 `deepseek-harness` | 补投前补上 |

> 0.5.2 发布后按上表执行补投（用户已确认补投）。

### 未决事项（2026-12-26 更新）

**已解决**

1. ✅ 官方 `maxSessions` 的具体数值：默认 `1000`（可配）；同时确认 `maxUploadBytes=5 GiB`、`maxEntryBytes=256 MiB`、`maxTitleBytes=80`、`stagingDirectory` 等默认值
2. ✅ 是否支持读取官方 ZIP 并在其中挑选会话：0.5.0 已做（D）
3. ✅ 插件能否走宿主写入链：官方 0.3.x 已注入 `sessionData` / `agents` / `sessionPersistence` / `workspaceRegistry`，写入链为 `sessionData.create → agents.createFromData → attachSession`；`dsh-session-port` 证明可写后 `readSession` 读回校验
4. ✅ 搜索卡片映射的工具调用契约：官方 0.3.x 已用 `web_search` / `web_fetch` / `READ_LINK` 验证可行
5. ✅ 官方账号导入能力与「复用上次导出」语义（`reusedExportAt`）

**仍待解决**

1. ⬜ 0.3.x / 0.4.0-alpha 兼容：宿主 API 能力探测与回退（`ctx.sessionData` / `agents` / `attachSession` 是否稳定）；`engines.dsh` 目前 `<0.4.0-0`，0.4.0-alpha 未验证；HANDOFF 记录 npm latest 已到 0.3.0-rc.5，本机为 0.3.0-rc.4，rc.5 未核对
2. ⬜ 真实 DSH 实测：B/E 写入链、标题立显、取消、二次导入、权限，需在本机 0.3.0-rc.4 上验证
3. ⬜ 跨次去重 v2 规则（同 id 内容比较 / 来源优先级 / 已导入清单）
4. ⬜ 拖拽导入的载体、上传上限与权限
5. ⬜ 官方后续是否提供可挑选 / 去重能力；若提供，重新评估差异化

## 2026-12-28：0.6 落地决策（已发布）

### 范围

1. **0.6.0 纳入**：C、B+E（含拖拽/设置页/NDJSON 进度/停止三选项）、F、D+（账本/去重 v2/分支/`manifest.json`+`memory.md`/估算/停止/TUI 增强）、工作区运维加固（`workspace-move --move-dir` + `doctor` 路径/header 检查）。
2. **0.6.0 不做（留后续）**：真实模型摘要/费用上限拦截/账号导入/跨工具去重/`--seed-title-cache`/插件菜单 UI/token 截断；0.4.0-alpha 与 Linux CI 验证。`--seed-title-cache` 因 B 落地不再需要。
3. **版本与发布**：功能完成后先向用户说明版本号（0.6.0）、原因与渠道（npm / GitHub tag+Release / Edge zip），得到明确确认后再 bump、打 tag、publish。用户最初选择暂不发布；2026-12-28 确认「发布并推送」后执行：`main` `093084b` → tag `v0.6.0` → `publish.yml`/`ci.yml` 成功 → npm `0.6.0`（latest）+ GitHub Release + `edge-extension-0.6.0.zip`；Edge 商店上传待用户；dev-notes 已推送（`03eb9ba`）。

### 关键设计决定

1. **去重 v2 默认 `skip`**：同 id 相同内容指纹跳过（`already-imported`）；内容不同按「来源更新时间 → 消息数 → 来源优先级（官方 ZIP > 扩展 JSON > 原始）」选优；新候选更优才导入并记 `replaced`，**旧会话永不自动删除**；`--allow-duplicate`/`--dedupe=all` 强制再导。账本在 `$DSH_HOME/storages/dsh-deepseek-import/imports.json`，`manifest.json` 作回退；旧 0.5 会话无 manifest，不标已导入。
2. **完整存档位置**：每会话 `.dsh-imported/<sessionId>/manifest.json` 总是写；`memory.md` 只在会话省略原始内容时写（截断/分支起点/未导入分支/旧版本/未内联思考/附件未保存或 text-only/中断/超 15 万字符）。不采用工作区根 `deepseek-memory/`（多会话会互相覆盖，且已在代码中拒绝该 `--sidecar-dir`）；不调模型、不做摘要。
3. **停止三选项**：继续 / 保留已完成并停止 / 停止并丢弃。丢弃只回滚本次运行写入的会话与旁挂；Host 模式用 `detachSession` + `archiveSession`（无持久删除 API，文件保留，UI 文案明确说明）；`--json`/非 TTY/断开默认 keep；注册前/写账本前检查点保证 keep 的登记与账本一致。
4. **分支选择**：官方 ZIP 支持 `current|latest|longest|序号|叶子 id`（`--branchLeafId` 精确叶子）；`convertOfficialSession` 的 `branchId` 接收已解析叶子 id，token 用 `branch` 参数，避免「序号 1 = 消息 id 1」歧义；`--branch` 只允许单个官方 ZIP 会话。
5. **成本估算**：字符启发式（CJK×0.6 + 其他×0.3 + 每消息/工具调用常数）× 可配价目；仅作上下文成本提示，**导入不调用模型、不产生费用**；默认 `deepseek-flash` / `deepseek-v4-pro`，`import.config.json` 可覆盖；不设费用上限拦截。
6. **Host 写入链**：插件只通过 `ctx.get('sessionData'/'agents'/'workspaceRegistry'/'sessionPersistence')` 取宿主服务，不 import 核心包；Host 模式 seed 去掉开头 `session/end-seed`（Session 尾部追加）、time 安全整数、标题 ≤80 UTF-8 字节、`messageSeqs` 指向首条用户；工具与 UI 共用控制器/单忙槽；缺服务时工具回退磁盘并提示重启，路由模式报 `host-unavailable`。
7. **原生入口**：设置行注册在 `settings.general.group.data.item`（order 92）；客户端为无构建 `client.js`（`window.__ModuleLoader__.load` + `require('react')` + `meta().stylesheets` + `<style>` 兜底）；UI 与 Host 通过精确 Fetch 路由 `/api/dsh-deepseek-import/{inspect,import,stop,state}` 通信，不用 typert/remote 生成；上传经本机 staging + 一次性 token；不引入新依赖。
8. **C 映射策略**：跟随官方 0.3.0-rc.4 代码（搜索 snippet/published_at 进 meta 与文本；官方 README 曾写不导入 snippet，以代码为准）；默认不把 reasoning 写进事件，保持 `thinking.md`/`memory.md` + `--thinking` 引用块策略（与官方不同，已在 CHANGELOG 标注）；扩展路径不合成工具事件。
9. **`--json` 切 NDJSON**：progress（scan/attachments/write）+ 唯一 outcome；破坏性变更写入 CHANGELOG；非 JSON 人类输出不变；`--list-sessions --json` 等非导入命令同样包成单 outcome。
10. **工作区加固**：`--move-dir` 复制优先、默认保留旧目录；`--remove-old` 仅可与 `--move-dir` 同用且校验通过后才删；`--title` 与路径同一次写入；`doctor` 新增 header.cwd/项目目录/当前目录检查，历史坏数据如实报错（不自动修）。

### 验证与已知边界

- 真实 DSH 0.3.0-rc.4：安装本地 bundle、client slot active、工具干跑、真实宿主写入链（JSON + 官方 ZIP）、搜索/链接事件与 meta、标题投影、重复跳过均实测（见 HANDOFF）。
- 未验证：原生弹窗视觉/拖拽逐项点验、真实桌面传输流式上传、巨大 ZIP 性能、Linux CI、0.4.0-alpha；`demo` 工作区留有 3 个验证会话待离线清理。
- 0.6 调研记录（本机、不入库）：`docs/misc/0.6-spec-core.md`、`docs/misc/0.6-spec-be.md`（gitignored）。

## 关联文档

- [OFFICIAL-IMPORT.md](OFFICIAL-IMPORT.md)：官方插件解析与能力对比（2026-12-26，0.3.0-rc.4 事实版）
- [IMPROVEMENTS.md](IMPROVEMENTS.md)：可借鉴的设计、0.3.x 参考实现、社区项目、拖拽导入与优先级
- [ROADMAP.md](ROADMAP.md)：路线图与 0.5.2 / 0.6 计划
- [HANDOFF.md](HANDOFF.md)：项目交接简报
- README 的「与官方导入插件怎么选（0.3.x）」
