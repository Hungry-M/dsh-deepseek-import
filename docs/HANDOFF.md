# 项目交接：dsh-deepseek-import

## 一句话

把 DeepSeek 网页对话（chat.deepseek.com）抓取导出，再重建为 DeepSeek Harness 的会话。
由三部分组成：Edge 扩展（抓取）、CLI（导入）、DSH Host 插件（在对话里调用导入）。

## 当前状态（2026-12-28）

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/Hungry-M/dsh-deepseek-import （公开；`main` = `093084b` `release: 0.6.0` + 本次发布状态文档；`feat/0.6.0` 已 fast-forward 合并进 `main`） |
| npm | `dsh-deepseek-import@0.6.0`（latest，2026-12-28；gitHead `093084b`；51 个文件，含 `client.js`/新模块，不含测试与 `docs/misc`） |
| GitHub Release | https://github.com/Hungry-M/dsh-deepseek-import/releases/tag/v0.6.0 （资产 `edge-extension-0.6.0.zip`，manifest 0.6.0） |
| DSH 市场 | 已收录（PR #13814，2026-11-10）；条目描述更新 [PR #26927](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26927)（2026-12-26，待审） |
| Edge 商店 | 已上架；0.6.0 manifest 已对齐，zip 已备好待用户上传（`dist/edge-extension-0.6.0.zip` 或 Release 资产 `edge-extension-0.6.0.zip`）：https://microsoftedge.microsoft.com/addons/detail/klboneoglpkdhefejpnhbkjbjpiklfmn 。**商店上传仍需用户完成** |
| 其他市场 | DSH Open：[issue #1333](https://github.com/polang233/dsh-plugin-index/issues/1333) 待审；DSH Marketplace：[issue #38](https://github.com/DshMarketPlace/dshmarketplace/issues/38)（提交 API 500/超时后的兜底请求，待处理）；DSH Bazaar 未收录（采样窗口未覆盖）；Plugin Store / 精选榜 / Plugin Mall 已停更；bradeGithub 靠 topic 自动收录 |
| 本地工作区 | `D:\GitHub Repositories\dsh-deepseek-import`（2026-12-27 从 `D:\Desktop\dsh-web-chat-migration` 迁移完成，旧目录已删；DSH 工作区标题 `dsh-deepseek-import`） |
| 本地插件安装 | 2026-12-28 已通过 `plugin_manager install_bundle` 把本仓库目录链接进 `desktop` profile（`package.json` 里 `dsh-deepseek-import: link:D:/GitHub Repositories/dsh-deepseek-import`，bundles 列表末尾）；客户端 slot `settings.general.group.data.item` 的 occupant `dsh-deepseek-import`（order 92）已 active。撤销：`plugin_manager remove_bundle target=dsh-deepseek-import` |

## 0.6.0 进展（2026-12-28，已发布）

- **范围**：C（搜索/链接映射）、B+E（宿主写入链 + 设置页入口 + 拖拽导入 + NDJSON 进度/停止）、F（fd 流式 ZIP + 两遍附件 + `--text-only`）、D 增强（导入账本 + 去重 v2 + `manifest.json`/`memory.md` 完整存档 + 分支选择 + 成本估算 + 停止三选项 + TUI 增强）、工作区运维加固（`workspace-move --move-dir/--title/--remove-old`、`doctor` 路径/header 检查）。低优先级项（`--seed-title-cache`、插件菜单 UI、token 估算截断）未做，0.6 文档已说明。
- **新增模块**：`search-links.mjs`、`official-archive.mjs`、`attachment-plan.mjs`、`import-ledger.mjs`、`estimate.mjs`、`ndjson.mjs`、`archive-writer.mjs`、`picker-model.mjs`、`host-import.mjs`、`host-routes.mjs`、`staging.mjs`、`client.js`；`official-export.mjs` 改为门面；`dsh-import.mjs` / `dsh-import-tui.mjs` / `index.js` 大幅扩展；`dsh-session.mjs` / `session-core.mjs` / `doctor.mjs` 加固。
- **测试**：`npm test` 30 个脚本全绿（Windows 11 + Node 24.13）；新增 17 个测试文件；`test-workspace-move` 102 项，`test-host` 186 项，`test-official-archive` 168 项，`test-attachments` 119 项，`test-archive` 106 项等；`test-client-render` 在 vm 里真实调用 row/dialog 组件（idle + portal + 最小 props）。CI/发布工作流已同步（但 Linux CI 尚未实跑）。
- **真实 DSH（0.3.0-rc.4 桌面版）实测**：
  - 安装本地 bundle 后插件与客户端 slot 激活（见上）。
  - `import_deepseek_chat` 干跑：`dry-run：解析到 2 个对话，未写入任何会话。`
  - **真实宿主写入链**：把 `samples/export-sample.json` 导入 `demo` 工作区，成功创建 `session-b91d335f-34bc-483b-a54d-7e37fd411be3`、`session-111be906-83aa-45b2-9199-b9d226c7e95c`；会话在 `sessions/--D-workspaces-demo--/`，header `cwd=D:\workspaces\demo`、`isSeeded=false`，事件 seq 连续、尾部由 Session 追加 `session/end-seed`、`session/title` 投影缓存标题分别为「文件上传器设计」「Python 异步改造」；`demo` 的 `workspace.json` 登记 5→7。
  - 再用含搜索/链接的官方 ZIP（`temp/dsh-ref-20261228/live-search-0.6.zip`，`--pick 1`）导入：创建 `session-284bf3b8-28b7-4265-9ca9-67a5d19251fa`；事件含 4 个 `tool/call`（2×`web_search` + 2×`web_fetch`，2 个失败调用）、`tool/result` 带 `surfaceOp=append`、`sourceEventSeqs`、搜索 `meta.sources/truncated` 与抓取 `meta.url/statusCode/truncated`；标题缓存「0.6 搜索链接在线验证」。**宿主 `validateSessionLog` 接受了含工具事件的 seed**。
  - 重复调用同一 JSON：`跳过 2 个：…（already-imported）`，未新建。
  - **待清理**：`demo` 工作区里这 3 个 0.6 验证会话（`session-b91d335f…`、`session-111be906…`、`session-284bf3b8…`）是测试产物；退出 DSH 后可 `node dsh-session.mjs delete <ids> --apply` 删除（或 DSH 界面归档）。`demo` 原 5 个会话未动。
- **未验证 / 待办**：
  - 原生弹窗的视觉与拖拽交互未逐项点击验收（slot 已 active、`client.js` 通过 vm 装配/静态检查/row+dialog idle 渲染冒烟、路由由 `test-host` 覆盖）；真实 DOM 布局、`useDocumentPortal` 挂载与 `meta().stylesheets` 渲染回退需在界面确认。
  - 真实浏览器/桌面 `__DSH_TRANSPORT__` 流式上传/导入未实测（工具走的宿主链已验证；UI 路由走同一 `runImport`/`hostWriter`）。
  - 大包（接近 5 GiB）性能、`workspace-root/change` 会话迁移、0.4.0-alpha、Linux CI 未验证。
- **发布记录（2026-12-28，用户确认「发布并推送」后执行）**：
  - `main`：`093084b release: 0.6.0`（含 DCO 签名；bump `package.json` 与 `edge-extension/manifest.json` 到 0.6.0、CHANGELOG 定稿）→ `git push origin main`；CI `main` 成功（run 52146948104）。
  - tag：`v0.6.0`（annotated，消息 `dsh-deepseek-import 0.6.0`）→ push 触发 `publish.yml` **成功**（run 52146963723，约 25 s：Tests / npm publish / GitHub Release 全绿）。
  - npm：`dsh-deepseek-import@0.6.0` 已发布；`dist-tags.latest = 0.6.0`、gitHead `093084b`；约 1 分钟后 registry 可查（首次查询仍是 0.5.2）；`npm pack dsh-deepseek-import@0.6.0` 验证 51 文件/317 KB、`version=0.6.0`、`client.js`/`host-import.mjs` 在内、测试与 `docs/misc` 不在。
  - GitHub Release：https://github.com/Hungry-M/dsh-deepseek-import/releases/tag/v0.6.0 （非 draft/非 prerelease；资产 `edge-extension-0.6.0.zip`，31,696 B；下载解包确认 manifest 0.6.0、12 个条目齐全）。
  - Edge：`dist/edge-extension-0.6.0.zip`（30 KB，12 条目，manifest 0.6.0）已构建；**商店上传仍需用户在 Partner Center 完成**。
  - dev-notes：新笔记已推送（`D:\Documents\dev-notes`，`80b0b2e..03eb9ba`，origin/main 同步）。

## 本地工作区迁移（2026-12-27，✅ 已完成）

- **目标**：`D:\Desktop\dsh-web-chat-migration` → `D:\GitHub Repositories\dsh-deepseek-import`，DSH 工作区标题同步改为 `dsh-deepseek-import`。
- **做法（先复制、旧目录保留到确认后）**：
  1. DSH 仍运行时：把仓库**复制**到新路径（robocopy，945 个文件一致，含 `.git`、`.dsh-imported`、`dist`、未跟踪文件），旧目录原样保留；
  2. 运行外部脚本 `D:\GitHub Repositories\temp\dsh-migrate-20261227\migrate-dsh-deepseek-import.cmd`，按提示**完全退出 DSH**（脚本会等待进程退出后自动继续）；
  3. 脚本：备份 → 确认新路径副本 → `dsh-session workspace-move <旧> --to <新> --apply`（改 workspace.json 路径、12 个会话目录名与 header.cwd、清旧项目目录）→ 标题改为 `dsh-deepseek-import` → 校验；**旧目录保留**；
  4. 重新打开 DSH，确认工作区「dsh-deepseek-import」与本会话正常；随后核对 12 个会话 `header.cwd` 全部为新路径、旧项目目录已清理、DSH storages 无旧路径引用，确认后删除旧目录（`D:\Desktop\dsh-web-chat-migration` 已删）。
- **为什么不直接移走旧目录**：见踩坑 #20；旧目录在状态切换前保留，DSH 的 working-directory 存在性检查不会失败；状态切换本身必须在 DSH 关闭时做（内存里的 workspace.json 会覆盖外部改动）。
- **结果**：`workspace.json` 中 `title=dsh-deepseek-import`、`path=D:\GitHub Repositories\dsh-deepseek-import`、登记 7 个会话；新项目目录 `--D-GitHub~0020Repositories-dsh-deepseek-import--` 含 12 个会话（7 主 + 5 子），12 个 `header.cwd` 均为新路径；旧项目目录 `--D-Desktop-dsh-web-chat-migration--` 已清理；DSH 重开后本会话在 `D:\GitHub Repositories\dsh-deepseek-import` 继续工作，旧目录已删。
- **备份与回滚**：备份保留在 `D:\GitHub Repositories\temp\dsh-migration-backup-20261227-200313\`（`workspace.json`、旧项目会话目录、`session_projcache`）；迁移脚本在 `D:\GitHub Repositories\temp\dsh-migrate-20261227\`（一次性，可删）。现在旧目录已删，若需回退：先在旧路径恢复一份工作区副本（从新路径复制），退出 DSH 后执行 `dsh-session workspace-move <新> --to <旧> --apply`，必要时恢复备份。
- **用户文档**：完整流程、校验、子会话/缓存/标题说明与 Junction 救援法见 [WORKSPACE-MIGRATION.md](WORKSPACE-MIGRATION.md)。
- **若已误移导致 `working-directory` 报错**（其他项目 2026-12-27 遇到）：在旧路径建 Junction 指向新路径（或用完整副本恢复旧目录）即可让当前会话恢复；随后退出 DSH 完成 `workspace-move --apply`，确认后删 Junction。

## 发布与补投执行（2026-12-26）

- **0.5.2 发布**：commit `8764e13`（含 DCO 签名）→ tag `v0.5.2` → `publish.yml` 成功（Tests / npm publish / GitHub Release 全绿）；CI `main` 成功。
  - npm：`dsh-deepseek-import@0.5.2`（`dist-tags.latest = 0.5.2`，gitHead `8764e13`）
  - GitHub Release：https://github.com/Hungry-M/dsh-deepseek-import/releases/tag/v0.5.2（资产 `edge-extension-0.5.2.zip`）
- **Edge 商店**：`edge-extension/manifest.json` 已 0.5.2；本地 zip `dist/edge-extension-0.5.2.zip`（12 个文件，manifest 0.5.2）；需用户在 Partner Center 上传。
- **仓库元数据**：description 更新为「Edge extension on Edge Add-ons / official ZIP picker / DSH plugin + CLI / session maintenance」；topics 补 `deepseek-harness`（现有 `chat-import, deepseek, dsh, dsh-plugin, edge-extension, deepseek-harness`）。
- **补投**：
  - Awesome 条目描述更新：PR #26927（只改 `data/plugins/Hungry-M__dsh-deepseek-import.yml`；去掉“需加载已解压扩展”，加 Edge 商店/官方 ZIP 挑选/会话运维；等 CI 与人工审核）。
  - DSH Open：issue #1333（附版本、`dsh.bundle.patch`、兼容范围、与官方/同类差异、安全说明、Logo）。
  - DSH Marketplace：原为 registry 影子条目、无详情页；`/api/v1/submissions` 的 inspect 最终成功（`alreadyListed: true`, `listedSlug: null`），但 submit 两次分别超时 / HTTP 500；已按提交页指引在 `DshMarketPlace/dshmarketplace` 开兜底 issue #38，请求刷新 summary/metadata、建详情页并跑安装检查。
  - DSH Bazaar：不单独投（无人工队列，采样窗口未覆盖）。
- **验证边界**：0.5.2 已跑 13 项测试 + 独立复核 + 临时全局安装实测 `dsh-import-tui` / `dsh-import --tui`；真实 Edge popup 剪贴板、真实 `~/.dsh` 导入、0.3.0-rc.5 / 0.4.0-alpha 未实测。

## 0.5.x 进展（2026-12）

- **0.5.0**：官方 `deepseek_data-*.zip` 挑会话导入（D）、空 system 头（A）、时间语义（G）、错误分类（H）、GitHub Release。
- **0.5.1**：修 npm tarball 里扩展 manifest 的版本；Edge manifest 对齐 0.5.1。
- **0.5.2（2026-12-26 已发布）**：入口可发现性 —— npm 新增 `dsh-import-tui` bin、`dsh-import --tui`、扩展「复制导入命令」；
  同时收进防误选/防覆盖修复（TUI 空回车取消、运行中 DSH 拒绝独立写入 `host-running`、`dsh-session --apply` 同样拦截、扩展首次不预选）；
  文档刷新官方插件 0.3.x 事实（默认挂载、账号导入、`maxSessions=1000`、新写入链）。
- **0.6（2026-12-28 功能完成，待发布确认）**：C 搜索/链接映射、B 宿主写入链 + E 原生设置页/拖拽/进度/停止、F 流式 ZIP + 两遍附件 + `--text-only`、
  D 增强（账本/去重 v2/`memory.md`+`manifest.json`/分支/估算/停止三选项）、TUI 增强、工作区迁移加固（`--move-dir` + 标题 + doctor 检查；经验见 [WORKSPACE-MIGRATION.md](WORKSPACE-MIGRATION.md)）；详见 [ROADMAP.md](ROADMAP.md)、[IMPROVEMENTS.md](IMPROVEMENTS.md)、[CHANGELOG.md](../CHANGELOG.md)。

## 模块与职责

```
edge-extension/        MV3 扩展：抓取对话，导出 JSON
  inject.js            MAIN world，只读嗅探 fetch/XHR
  stream-parser.js     解析 DeepSeek 的 SSE 补丁流
  merge.js             按 messageId / 内容重叠合并多次抓取
  content.js           归一化、IndexedDB 缓存读取、DOM 兜底、自动回溯
  background.js        捕获存储、附件下载
  popup.html/js/css    勾选与导出（含「复制导入命令」）
  popup-selection.js   勾选保留规则（纯函数，便于回归测试）

dsh-import.mjs         导出 JSON → DSH 会话（导入器）
dsh-import-tui.mjs     问答式导入（npm bin：`dsh-import-tui` / `dsh-import --tui`）
selection.mjs          TUI 多选解析（空回车取消）
host-process.mjs       探测运行中的 DSH（独立写入前拦截）
session-core.mjs       四份状态的 plan/apply（唯一真源：move / workspace-move / delete / repair）
dsh-session.mjs        会话命令行：list / doctor / move / workspace-move / delete / repair
move-session.mjs       旧入口，薄封装到 session-core
remove-session.mjs     旧入口，薄封装到 session-core
repair-session.mjs     旧入口，薄封装到 session-core（仍导出 auditSessions 给 --audit）
doctor.mjs             只读体检（环境/工作区/会话/归属与 cwd 一致性/权限/缓存）
index.js               Host 插件入口，注册工具 import_deepseek_chat
```

## DSH 数据面：一个会话有四份状态

```
sessions/--<cwd>--/session-<uuid>/session.v4.jsonl.zstd   会话本体（多帧 zstd，每帧一条 JSON）
storages/workspace.json 的 tables.workspaces[id].sessionIds   归属登记
storages/session_projcache/sessions/<id>.json                 侧栏标题与统计（冷列表只读它）
<工作区>/.dsh-imported/<id>/                                   旁挂文件：thinking/transcript/references/附件
```

任何操作都要同时维护这四份，只改一份就会出现「会话能打开但列表不显示」这类问题。

## 踩过的坑（不要再犯）

1. **system 头**：v4 要求 surface 第一个节点是 `system/message`。早期导入器没写，会话能打开，但一继续对话运行时追加 system/message 就会被判损坏。现在导入器固定写一条。
2. **workspace.json 字段**：`path/title/sessionIds/createdAt/updatedAt` 缺一不可。0.2.6 少写 `createdAt`，DSH 直接起不来。现在写入前自检，失败从备份回滚。
3. **工作区权限**：DSH 沙箱每次运行要往工作区写一条受限 SID 授权，需要目录本身有「改权限/改所有者」。导入时会自动补 `icacls <dir> /grant "<user>:(OI)(CI)F"`（0.2.4+）。
4. **侧栏「未命名」**：DSH 列表只读 header + 投影缓存，不打开冷会话。导入的会话没有缓存，打开一次就正常。这是设计，不是 bug。
5. **沙箱内执行命令**：受限进程打不开命名管道，`execFileSync` 默认管道会 EPERM。要用临时文件捕获 stdout（0.3.2+）。
6. **npm 版本不可复用**：一个版本被 unpublish 后不能重发同号，只能发新版本；坏版本用 `npm deprecate` 标记。
7. **provenance**：私有仓不能带 `--provenance`（422），公开后才有。
8. **peer 依赖**：官方 `@deepseek-ai/*` 要用 `>=0.0.0-0` 这类含预发布分支的范围，否则 ERESOLVE。
9. **推送**：沙箱读不到 Windows 凭据（`SEC_E_NO_CREDENTIALS`），git push 需要用户批准一次不受限执行。
10. **会话目录名 != `replace(/[\\/:]/g,'-')`**：DSH 的 `projectKey` 还会把空格、中文等非
    `[A-Za-z0-9._-]` 字符转义成 `~XXXX`，并把开头的 `-` 去掉、截断到 251 字符。目录名与
    `header.cwd` 算出来不一致时，DSH 读日志会直接报
    `corrupt session log: header id and cwd identify ...`。0.4.0 起统一走 `session-core.mjs` 的
    `projectKey`，别再各处自己写一份。
11. **会话归属看 header，不看登记表**：`WorkspaceRegistry.candidateMatches` 用
    `header.cwd` 的 realpath 与工作区 path 比对来过滤 `sessionIds`。只改登记表不生效。
12. **同一 id 不能落在两个项目目录**：`findLog` 遇到重复 id 会抛
    `duplicate JSONL session id appears in multiple project directories`。迁移前先查目标位置。
13. **`fs.rmSync` / `fs.cpSync` 遇非 ASCII 路径会硬崩**：本机（Node 24 + Windows）实测，
    路径含中文时这两个函数直接以 `0xC0000409` 结束进程，抛不出异常、`try/catch` 拦不住。
    `readdirSync` / `unlinkSync` / `rmdirSync` / `copyFileSync` / `renameSync` 正常。
    统一用 `session-core.mjs` 的 `removeTree()` / `copyTree()`，不要再用 `rm` / `cp`。
14. **子 agent 会话是「裸 UUID」且不登记工作区**（DSH 0.2.2-rc.3 起）：header 里
    `origin: "subagent"`、`parentSession: "session-<uuid>"`、`delegationDepth: 1`。
    目录在 `sessions/--<cwd>--/<uuid>/`（没有 `session-` 前缀）。因此：扫描会话目录不能靠
    `startsWith('session-')`；「磁盘上有、登记里没有」不能一律当异常；迁移父会话时要按
    `parentSession` 把它们一起带走。会话格式本身仍是 v4，`projectKey` 与 DSH 一致。
15. **DSH 0.3.0-rc.3 兼容现状（2026-12-17 核对）**：会话格式仍 v4、`projectKey` 同、workspace domain v2 /
    projcache v7 的字段与 identity 同；Host 侧 `defineTool` / `ctx.tools.register(tool)` 仍在（被删的是
    `register(tool,{when})` / `resolve()` 等我们不用的 API）。DSH 的版本判定用
    `semver.satisfies(runtime, range, { includePrerelease: true })`（`dsh-app-boot/src/plugin-compatibility.ts`），
    所以 `engines.dsh: ">=0.2.2-rc.3 <0.4.0-0"` 同时覆盖 0.2.2-rc.3 与 0.3.0-rc.x。
    0.3 让 `ctx.sessionData` 取代了旧的 Session 创建 API——以后做「宿主写入链（免重启）」要按能力探测。
    0.3 起官方 `deepseek-chat-import` 从可选 bundle 变为 Web 组合默认挂载（设置 → 通用设置）。
16. **doctor 不要整份解压大日志**：0.3 时代最大会话解开 29 MB / 4747 帧，整份解压 + join 会让
    Node 24 zstd 偶发 `Allocation error : not enough memory`（随机 0–4 条命中，文件本身没问题）。
    `eachFrame()` 逐帧读、解析后即丢；单条失败只记该条，不要一票否决整份体检。
17. **独立进程不能在 DSH 运行时写 `workspace.json`**：运行中的 DSH 把整份状态放在内存，下次保存会覆盖
    外部写入，会话随即落入「未分组」且重启补不回。0.5.2 起 CLI/TUI 写盘前探测运行中的 DSH，以
    `host-running` 拒绝；`dsh-session` 的 `move / workspace-move / delete / repair --apply` 与旧脚本
    同样受保护；临时 `DSH_HOME` 与进程内 Host 插件不受拦截（Host 插件仍直写磁盘，导入后应尽快退出重启）。
    免重启只能走宿主 API（官方 0.3.x：`sessionData.create → agents.createFromData → attachSession`）。
18. **TUI 多选空回车必须是取消**：曾经空回车=all，用户以为只导一条却导了整份导出。解析在
    `selection.mjs`；回归在 `verify/test-import-safety.mjs` 与 `verify/test-tui-entry.mjs`。
19. **扩展勾选状态**：首次打开默认不勾选；自动刷新保留当前勾选（包括空集）。规则在
    `edge-extension/popup-selection.js`，不要退回「空集就全选」。
20. **不要在 DSH 运行时移走/删除工作区目录**：DSH 的 working-directory 服务在每轮前 `ensure()` 当前目录；
    当前目录消失时会回退到 `session.header.cwd`（原始项目）。整个工作区被移走时两者同时失效，
    下一轮直接 `WORKING_DIRECTORY_UNAVAILABLE`（`working-directory: directory does not exist: "<旧路径>";
    the current working directory ... is also unavailable`），当前会话卡死。安全做法：**先复制**到新路径并保留旧目录
    （或建 Junction 兜底）直到状态切换完成 → 完全退出 DSH → `dsh-session workspace-move <旧> --to <新> --apply`
    → 重开确认 → 再删旧目录。已误移时，先在旧路径建 Junction 指向新路径
    （`New-Item -ItemType Junction -Path <旧> -Target <新>`）让 `header.cwd` 重新可解析，再退出 DSH 正式迁移并删 Junction。
    我们 12 个会话均无 `workspace-root/change` 事件，因此迁移后当前目录 = 新 header.cwd，无需额外恢复。
21. **宿主写入 seed 不能带开头的 `session/end-seed`**：`isSeeded:false` 的非空 seed 由 Session 在尾部追加 `session/end-seed {}`；
    Host 链的前置校验要求 seq 从 0 连续、time 为安全整数、首条 surface 是 `system/message`、`tool/result` 必须带
    `surfaceOp:'append'` + `sourceEventSeqs` 且引用已出现的 `tool/call`、标题 UTF-8 ≤ 80 字节、`messageSeqs` 指向首条用户消息。
    磁盘格式保持原样（含开头 end-seed）；由 `prepareHostSeed` 在 Host 模式转换。
22. **分支序号 ≠ 叶子消息 id**：`--branch 2` 是 1 基分支序号；`official-export` 的 `convertOfficialSession({branchId})` 接收的是**叶子消息 id**，
    不是序号。传混了会把「序号 1」当成消息 id 1（只剩第一条用户消息）。解析 token 用 `{branch}`，已解析叶子用 `{branchId: leafId}`。
23. **暂存文件没有扩展名**：`/inspect` 把上传写成 `*.upload`；判断 JSON/ZIP 必须看 ZIP 魔数（PK\\x03\\x04 等），不能看后缀。
    否则官方 ZIP 会被当 JSON 解析成 `read-failed`。同理 `runImport` 的 `loadSources` 用 `isZipFile()`。
24. **客户端 `meta().stylesheets` 的 CSS 必须在模块作用域**：`window.__ModuleLoader__.load({factory(){const CSS=…}, meta(){return CSS}})` 会
    `CSS is not defined`。`client.js` 现在把 `DDI_CSS` 提升到 load 之前；另有 `<style>` 兜底（等 250 ms 看 renderer 是否装了 meta 样式）。
25. **停止并丢弃不是永久删除**：Host 没有持久化删除 API；`discard` 只 `detachSession` + `archiveSession`（侧栏隐藏、文件留存）。
    永久删除需退出 DSH 后 `dsh-session delete --apply`；UI 文案与文档不要写成「已删除」。
26. **`--json` 是 NDJSON**：stdout 只有 progress 行 + 唯一 outcome 行；任何 `console.log` 都必须走 tee/quiet 逻辑，否则破坏协议。
    非 JSON 输出不要改。
27. **测试真实 `runImport` 必须隔离 `DSH_HOME`**：host 模式会写 `$DSH_HOME/storages/dsh-deepseek-import/imports.json`；
    `test-host` 的 Z 集成段曾用真实用户 home，真实导入 `samples/export-sample.json` 后再跑测试就会因 `already-imported` 失败，
    也会把测试会话 id 写进真实账本。Z 段现在先设 `DSH_HOME=tempDir('home-real-')`；新增任何真实 `runImport` 测试照做。
    清理验证会话时也别手改真实账本（用 `dsh-session delete` 或后续重新导入覆盖）。

## DSH 原生能力边界（2026-11 实测）

| 能力 | 宿主 API | 备注 |
|---|---|---|
| 新建 / 分叉会话 | `session.create` / `fork`（按 `atSeq` 复制前缀） | UI 里已有「分叉会话」 |
| 工作区 创建/重命名/删除/排序 | `ctx.workspaceController` | **没有改路径的能力** |
| 会话归档 | `archiveSession` | 有 |
| 会话永久删除 | 无 API | 只能磁盘操作 |
| 会话改归属工作区 | 无 API | 只能磁盘操作 |

结论：分叉、复制会话已被原生覆盖；我们只做 move / delete / workspace-move / doctor。

## 0.4.0 范围（收缩后）

1. `dsh-session` 命令集（同一个包的新 bin），先收编已有脚本：`move`、`delete`、`repair`、`doctor`
2. `move` 支持多会话：`dsh-session move id1 id2 --to <工作区>`
3. `workspace-move`：迁移工作区路径，同步所有会话 cwd，清投影缓存
4. 破坏性操作统一：默认 dry-run、`--json`、写 workspace.json 前自检回滚
5. 测试：move / workspace-move 各一条端到端（临时 DSH_HOME → 造会话 → 迁移 → 校验）
6. **不做**：branch / copy（原生已有）、会话文件位置迁移（改 cwd 后 DSH 自己会找）

### 落地情况（2026-11-11 历史记录；0.4.0 后来已发布）

| 项 | 状态 |
|---|---|
| `session-core.mjs` + `dsh-session.mjs` | ✅ 完成（6 个子命令，核心不打印、不读 argv） |
| 多会话 `move` | ✅ 完成（短前缀 id、路径/标题/id 指工作区、目标占用即拒绝） |
| `workspace-move` | ✅ 完成（跟随规则=路径比对；不搬工作区里的文件；孤儿会话保留并警告） |
| 默认 dry-run + `--apply` + `--json` | ✅ 完成（旧脚本保留「默认写盘」行为） |
| 端到端测试 | ✅ move / workspace-move / delete / repair / 旧脚本封装 五条（`verify/test-session-*.mjs`、`verify/test-legacy-wrappers.mjs`），已接入 `npm test` / CI / 发布前检查 |
| 投影缓存 | ⚠️ **默认不清**：记录里的 `identity.cwd` 会自然失配、DSH 自行重建；删了只会丢侧栏标题。需要干净状态用 `--clear-cache` |
| 顺带修掉的 bug | ✅ 会话目录名转义（空格/中文路径）、删除时清理归档/置顶残留、`fs.rmSync`/`fs.cpSync` 在中文路径上硬崩（改用 `removeTree`/`copyTree`） |

## 已验证 / 待验证

**热加载（0.6 已实测）**：独立进程直接往磁盘写会话与 `workspace.json`，运行中的 DSH 不会认；它下次保存还会整份覆盖
（0.5.2 的 `host-running` 拦截即为此）。0.6 的 Host 插件/设置页走 `ctx.get('sessionData'/'agents'/'workspaceRegistry')`：
`sessionData.create → agents.createFromData → handle.dispose() → workspace.attachSession`（+ `sessionPersistence` 回读、
`workspace.sessionIds` 校验、标题投影缓存轮询），已在本机真实 DSH 上用 `import_deepseek_chat` 对 JSON 与含搜索/链接的官方 ZIP
实测成功（见「0.6.0 进展」）。**不需要 `--seed-title-cache`**；该低优先项未做。

**0.6 验证边界**：30 个测试脚本（Windows 11 + Node 24.13）全绿；真实 DSH 实测覆盖安装、slot 激活、工具干跑/真实宿主写入链
（JSON + 官方 ZIP）、搜索卡片事件 + `meta`、标题投影、重复跳过。**未实测**：原生弹窗的视觉与拖拽交互逐项点验、真实桌面
`__DSH_TRANSPORT__` 的流式上传（工具/测试覆盖了同一 `runImport`/`hostWriter` 与路由 handler）、接近 5 GiB 的大包性能、
Linux CI、DSH `0.4.0-alpha`、Edge 商店上传。

**0.6.0 发布结果（2026-12-28）**：`main` `093084b` → tag `v0.6.0` → `publish.yml` 成功 → npm `0.6.0`（latest）+ GitHub Release + `edge-extension-0.6.0.zip`；CI `main` 成功。本地插件是 `link:` 到仓库，代码已是 0.6.0（插件管理器若显示旧版本号，重装/刷新 profile 即可）。

**发布后剩余**：用户上传 Edge 商店（`dist/edge-extension-0.6.0.zip`）；清理 `demo` 工作区 3 个 0.6 验证会话（退出 DSH 后 `dsh-session delete --apply`）；可选补投市场（DSH Open / DSH Marketplace / Awesome 条目更新，见 ROADMAP）。

## 关键文档

- `README.md` / `README.zh.md`：安装与使用
- `docs/ROADMAP.md`：路线图与决策
- `docs/OFFICIAL-IMPORT.md`：官方导入插件（0.3.x）能力对比
- `docs/IMPROVEMENTS.md`：可借鉴设计与 0.6 落地顺序
- `docs/DECISIONS.md`：定位与范围决策记录
- `docs/WORKSPACE-MIGRATION.md`：工作区路径迁移（DSH 0.3 working-directory 行为、流程、救援、真实记录）
- `CHANGELOG.md`：版本历史
- `CONTRIBUTING.md`：DCO + 再许可条款 + 发布前必查
- `SECURITY.md` / `PRIVACY.md`

## 工作约定

- 改 `workspace.json` 或会话日志结构的提交，发布前必须在真实 DSH 上启动验证一次
- 破坏性命令默认 dry-run，显式 `--apply` 才写
- 提交带 `Signed-off-by`（`git commit -s`），CI 会检查
- 中文注释解释「为什么」，用户可见文案中英双语
- **版本号规则**：npm（`package.json`）、Edge 扩展（`edge-extension/manifest.json`）、GitHub tag/Release 保持同一版本号。单个渠道单独补发后（例如 npm 先发了 0.5.1），其他渠道下次更新要对齐到最新号（Edge 改 0.5.1），或整体提升到下一号（0.5.2）一起发。**发新版前必须先通知用户并得到确认**，不要自行 bump / tag / publish。详见 `AGENTS.md` 与 `CONTRIBUTING.md`
- 当前最高已发布版本 **0.6.0**（2026-12-28）：npm `0.6.0`（latest）/ GitHub tag `v0.6.0` + Release 资产 `edge-extension-0.6.0.zip` / Edge manifest 0.6.0（商店上传待用户）；上一版 0.5.2（2026-12-26）
- **顺序（2026-12-26 用户确认）**：0.5.2 发布 → 补投 DSH Open + DSH Marketplace（并刷新 Awesome 条目、补 `deepseek-harness` topic）→ 0.6（拖拽导入、C、B/E、F、D 增强）。0.6 已于 2026-12-28 发布；市场补投未做（可选，见 ROADMAP）
