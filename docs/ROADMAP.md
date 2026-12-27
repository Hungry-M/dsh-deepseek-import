# 路线图

> 最后更新：2026-12-28（0.6.0 已发布：npm / GitHub `v0.6.0` / Edge manifest 0.6.0 + zip）

## 已完成

| 版本 | 内容 |
|---|---|
| 0.1.x | 导入器：会话重建、旁挂文件、自动截断、多版本、中断输出 |
| 0.2.1–0.2.4 | system 头修复（否则继续对话即损坏）、`--audit/--repair`、附件并集、工作区权限预检 |
| 0.2.5–0.2.7 | `-w` 自动注册/建目录；`createdAt` 修复 + 写入前 schema 自检与回滚 |
| 0.3.0 | `--doctor` 体检；插件入口 `import_deepseek_chat`；CI + 可信发布 |
| 0.4.0 | `dsh-session` 命令集（list / doctor / move / workspace-move / delete / repair）+ `session-core.mjs`；破坏性操作默认 dry-run；修会话目录名转义；兼容 DSH 0.3 |
| 0.5.0 | 官方 `deepseek_data-*.zip` 挑会话导入（D）；空 system 头（A）；时间语义（G）；错误分类枚举（H）；GitHub Release |
| 0.5.1 | npm 0.5.0 tarball 里的扩展 manifest 还是 0.4.0 → 0.5.1 带 0.5.0 manifest；随后 Edge manifest 对齐 0.5.1（GitHub Release 资产 `edge-extension-0.5.1.zip`） |
| 0.5.2 | 入口可发现性：`dsh-import-tui` bin + `dsh-import --tui`；扩展「复制导入命令」；防误选/防覆盖修复（TUI 空回车取消、运行中 DSH 拒绝写入 `host-running` 含 `dsh-session --apply`、扩展首次不预选）；官方 0.3.x 对比文档 |
| 0.6.0（2026-12-28 已发布） | C 搜索/链接映射；B+E 宿主写入链 + 设置页入口 + 拖拽导入 + NDJSON 进度/停止；F fd 流式 ZIP + 两遍附件 + `--text-only`；D+ 账本/去重 v2/`manifest.json`+`memory.md`/分支/估算/停止三选项/TUI 增强；`workspace-move --move-dir` + `doctor` 路径与 header 检查；30 个测试脚本 + 真实 DSH 宿主链实测；npm `0.6.0` + GitHub Release `v0.6.0` + Edge zip，publish/CI 全绿 |

版本号规则见 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 [AGENTS.md](../AGENTS.md)：所有渠道保持同一版本；单一渠道单独补发后，其他渠道下次更新要对齐到最新版本，或整体提升版本号。**发新版前必须先向用户确认。**

## 下一步（按优先级）

> 2026-12-26 用户确认的顺序：**先完成 0.5.2 → 补投市场 → 再推进 0.6**；**拖拽导入**加入 0.6 待办。

### 0.5.2 — 导入入口的可发现性（✅ 已发布 2026-12-26）

问题：`dsh-import-tui` 的入口不方便寻找。0.5.2 的落地方式（已实现 + 测试）：

- **`dsh-import-tui` 成为 npm bin**：`npm i -g dsh-deepseek-import` 后可直接运行；`dsh-import --tui`
  等价（只能单独使用，不接受其它导入参数）。源码仍可 `node dsh-import-tui.mjs`。`--help` 会列出这两个名字。
- **Edge 扩展导出后可「复制导入命令」**：一键复制 `dsh-import-tui`；页脚提示不再指向工作区里的
  `dsh-import.cmd`（Windows 工作区双击 / 拖 JSON 入口仍保留）。
- **防误选与防覆盖修复**：TUI 空回车取消（`selection.mjs`）；运行中的 DSH 会被探测并以
  `host-running` 拒绝独立写入（`host-process.mjs`；`dsh-session` 的 `--apply` 同样）；扩展首次不预选、自动刷新保留勾选
  （`popup-selection.js`）。
- 回归：`verify/test-import-safety.mjs`、`verify/test-tui-entry.mjs`，已接入 `npm test` / CI / 发布工作流。
- 发版：2026-12-26 经用户确认后发布 0.5.2；npm / GitHub tag+Release / Edge manifest 统一到 0.5.2（Edge 商店上传由用户完成）。

### 0.6（2026-12-28 已发布）

1. ✅ **C：搜索 / 链接映射**（保真度）——`TOOL_SEARCH` → `web_search`、`TOOL_OPEN` → `web_fetch`、
   `READ_LINK` → Markdown；官方 0.3.x 已有映射实现可对照（`src/conversation.ts`），先做官方 ZIP 路径。
2. ✅ **B + E：宿主写入链 + 原生入口 + 流式进度 + 拖拽导入**——官方 0.3.x 走
   `sessionData.create → agents.createFromData → attachSession`（+ 投影检查点，标题立显）；
   按能力探测，0.2.x 回退磁盘方案；配合设置页 / 侧栏入口、NDJSON `progress/outcome` 与取消。
   **拖拽导入**（用户 2026-12-26 指定加入待办）：把本地导出的 JSON / 官方 `deepseek_data-*.zip`
   拖进 DSH 设置页 / 插件面板（或桌面入口）直接导入；交互参考 `@siweimidu/conversation-import`
   的「已导入标记 + 搜索勾选」与 `@xueray/dsh-web-bridge` 的拖放（后者非商用许可，只借鉴交互，不搬代码）。
3. ✅ **F：两遍扫描**——先收集附件清单再写会话；官方 ZIP 路径顺带支持「只导文本，不导附件」；ZIP 改 fd 流式读取（5 GiB / 256 MiB 上限）。
4. ✅ **D 挑会话页增强**（借鉴社区）：已导入标记、搜索、全选当前结果、清空、分支选择；去重 v2
   （同 id 内容不同时按来源 / 更新时间取舍）；保留轮数 + 完整存档（`memory.md` + `manifest.json`）；
   费用预估（可选）；停止三选项。
5. ✅ **工作区/会话运维加固**（2026-12-27 新增，来自其他项目的工作区迁移事故；经验已写入 [WORKSPACE-MIGRATION.md](WORKSPACE-MIGRATION.md)）：
   - `dsh-session workspace-move --move-dir`（或 `relocate`）：DSH 完全退出后一条命令完成「复制/移目录（保留旧目录直到校验通过）
     + `workspace-move --apply` + 标题同步」；DSH 运行时拒绝执行。手工移走旧目录 + 运行中会话会触发
     `working-directory: directory does not exist ... current ... also unavailable`（见 HANDOFF 踩坑 #20）。
   - 在线恢复/切换 cwd 时的 Windows 沙箱授权：新路径已有子目录可能未获 `workspace-write` 授权（codex-callid-fix 案例）；
     离线迁移 + 重开可避免旧的授权标记；若做在线切换，需要能清理过期授权标记并让宿主重新授权。
   - `doctor` 增加「工作区路径不存在 / session header.cwd 失效」检查；README 写清 Junction 救援法。
6. ⏸ 低优先级（0.6 未做，留待后续）：侧栏标题预热 `--seed-title-cache`（B 已落地，不再需要）；插件菜单 UI（删除/迁移会话的菜单入口；用户可用 `dsh-session`）；token 估算截断。

> **发布结果**：`main` `093084b` → tag `v0.6.0` → `publish.yml` 成功 → npm `dsh-deepseek-import@0.6.0`（latest）+ GitHub Release（资产 `edge-extension-0.6.0.zip`）；`ci.yml` 成功；`dist/edge-extension-0.6.0.zip` 已构建，Edge 商店上传待用户。
> **发布后剩余**：Edge 商店上传；清理 `demo` 工作区 3 个验证会话；可选补投市场（DSH Open / DSH Marketplace / Awesome）；低优先级项（`--seed-title-cache`、插件菜单 UI、token 截断）与 0.4.0-alpha / Linux CI 验证列为后续；0.6 的已知未验证边界见 [HANDOFF.md](HANDOFF.md) 与 [CHANGELOG.md](../CHANGELOG.md)。

依据与新发现见 [IMPROVEMENTS.md](IMPROVEMENTS.md)、[OFFICIAL-IMPORT.md](OFFICIAL-IMPORT.md)、
[DECISIONS.md](DECISIONS.md)。

### 1. 会话一致性工具 `dsh-session`（已并入本包）

做的是**四份状态一起处理**，不是又一个面板：

```
session.v4.jsonl.zstd        会话本体
workspace.json 的 sessionIds  归属登记
session_projcache/<id>.json   侧栏标题与统计
.dsh-imported/<id>/           侧挂文件与附件
```

| 命令 | 作用 | 现状 |
|---|---|---|
| `dsh-session doctor` | 体检（转发 doctor.mjs，含「归属与 cwd 一致」检查） | ✅ 0.4.0 |
| `dsh-session list` | 每个工作区登记了哪些会话 | ✅ 0.4.0 |
| `dsh-session delete <id...>` | 永久删除（不是归档），四份状态一起清，支持多选 | ✅ 0.4.0 |
| `dsh-session move <id...> --to <ws>` | 跨工作区迁移，支持多条 | ✅ 0.4.0 |
| `dsh-session workspace-move <ws> --to <路径>` | 迁移工作区路径，同步跟随会话 `cwd` | ✅ 0.4.0 |
| `dsh-session repair [<目录>...]` | 补 system 头 / 重排序号 | ✅ 0.4.0 |
| ~~`copy`~~ | DSH 原生「复制」已覆盖 | ❌ 不做 |
| ~~`branch`~~ | DSH 原生「分叉会话」（Ctrl+Alt+F）已覆盖 | ❌ 不做 |
| ~~`create-thread`~~ | 原生「新建对话」已覆盖 | ❌ 不做 |

### 0.4.0 期间确认的三条事实（改代码前先看）

1. **目录名必须是 `projectKey(header.cwd)`**，而 `projectKey` 会把空格、中文等
   非 `[A-Za-z0-9._-]` 字符转义成 `~XXXX`。DSH 读日志时用
   `assertStoredIdentity` 比对物理路径与 header，不一致就报
   `corrupt session log: header id and cwd identify ...`。0.3.x 的
   `replace(/[\\/:]/g,'-')` 近似只对纯 ASCII 路径成立。
2. **会话归属看 `header.cwd` 的 realpath**（`WorkspaceRegistry.candidateMatches`），
   不看登记表。所以迁移会话必须改 header，只改 `sessionIds` 不生效。
3. **投影缓存不用清**：缓存记录的 `identity.cwd` 会在迁移后自然失配
   （`dsh-session-projection-cache` 的 `lifecycleIdentityMatches`），DSH 会重建；
   删掉缓存只会让侧栏标题退回「未命名」。`workspace-move --clear-cache` 留给需要干净状态的人。

### 2. 侧栏标题预热

导入的会话在侧栏先显示「未命名」，因为 DSH 冷列表只读 header + 投影缓存。
可选的过渡方案：导入时写一条最小投影缓存（`version: 7`，含 `identity` + `rows.title`）。
风险是复刻内部格式，做成 `--seed-title-cache` 可选参数，先小范围验证。
根治要等 DSH 官方把标题放进 session header。

### 3. 分发

> 2026-12-26 实测核对（Awesome、DSH Open、DSH Marketplace、DSH Bazaar、Plugin Store、精选榜、Mall、bradeGithub）。
> 0.5.2 发布后执行补投；依据见 dev-notes `docs/open-source/dsh-plugin-markets.md`。

| 渠道 | 状态 |
|---|---|
| npm | ✅ 0.5.2（2026-12-26） |
| Edge Add-ons 上架 | ✅ 已上架；0.5.2 包已备好（manifest 0.5.2；商店上传由用户完成） |
| DSH Market（Awesome 主目录，PR #13814，2026-11-10） | ✅ 已收录；条目描述更新 [PR #26927](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26927)（2026-12-26，待审） |
| DSH Open（dshopen.org） | 🟡 已提交 [issue #1333](https://github.com/polang233/dsh-plugin-index/issues/1333)（2026-12-26，人工审核中） |
| DSH Marketplace（dshmarketplace.dev） | 🟡 提交 API 不可用（inspect 成功，submit 返回 500/超时）→ 已开 [issue #38](https://github.com/DshMarketPlace/dshmarketplace/issues/38)（2026-12-26，待处理）；原为 registry 影子条目（无详情页 / 未识别 npm / 无安装验证） |
| DSH Bazaar（dshbazaar.io） | ⚠️ 未收录；规则满足但扫描采样未覆盖（1★、创建已 50 天），无人工队列；记录，暂不单独投 |
| DSH Plugin Store / DshMarketPlace 精选榜 / 1e0zj Mall | ❌ 已停更，暂不投 |
| bradeGithub 市场 | 自动扫 `dsh-plugin` topic（应已收录，未单独验证） |
| 仓库 topics | `dsh-plugin` + `deepseek-harness`（2026-12-26 已补；仓库 description 同步更新） |

### 4. 保真度（低优先级）

- 引用链接还原：缓存里没有 URL，DOM 角标对号不可靠 → 暂不做
- 附件全量回捞：虚拟列表只能拿可视区 → 暂不做
- 自动截断改按 token 估算：现在按字符数，阈值与 DSH 压缩触发不对齐

### 5. 插件 UI（未排期；官方 0.3.x 与小庄系已证明客户端设置页入口可行）

DSH 的会话菜单已有：置顶 / 重命名 / 分叉 / 复制 Session ID / 在文件夹显示 / 归档；
工作区菜单已有：重命名 / 在文件夹显示 / 删除。我们只补原生缺的三项，位置与视觉跟随原生：

| 位置 | 新增项 | 样式 |
|---|---|---|
| 会话「…」菜单底部 | **删除会话** | 红色 + 复用删除图标 + 二次确认 |
| 工作区「…」菜单 | **迁移工作区路径** | 普通项，带预览（列出将改动的会话） |
| 会话「…」菜单 | **迁移到其他工作区** | 普通项，列出目标工作区 |

两个判断：

- 分隔线放在「归档」之上，把常规操作与「移出列表」类操作分开；归档与删除之间不画线（语义同类，靠颜色与确认区分）
- 工作区路径迁移时，是否连带会话**用路径比对判断**，不需要额外标记：
  `session.cwd === workspace.path` 跟随迁移；不等（已被单独迁移过）跳过

桌面与命令行是同一个核心，客户端只负责「选目标 + 展示结果」：

```
session-core.mjs               四份状态的 plan/apply（唯一真源）
  ├─ dsh-session.mjs           CLI（已有）
  ├─ move/remove/repair-session.mjs  旧入口，薄封装（已有）
  ├─ dsh-import-tui.mjs        问答式导入（已有）
  └─ index.js                  Host 插件：工具 schema + UI 按钮/热键（未做；原生入口见 0.6 B/E）
```

约定：核心只返回 `{ ok, changes[], warnings[] }`，不打印、不读 `process.argv`；
破坏性操作默认 dry-run；写 `workspace.json` 前先自检；新功能只写一次核心，客户端只加适配层。

**为什么不做「管理面板」**：市场已有 `dsh-session-rewind`（回退+文件还原）、
`dsh-workspace-menu`（fork/copy/归档）、两个 `dsh-session-delete`、`dsh-session-copy`。
再做一个面板是第 30 个重复品。定位成库 + CLI，让 UI 插件来调用。

**与 DSH 原生能力的边界**：原生已有 `session.create` / `fork`（按 `atSeq` 复制前缀）、
`ctx.workspaceController`（建/改名/删/排序，但**没有改路径**）、`archiveSession`；
没有的是「会话永久删除」与「会话/工作区改归属」。所以这块才是我们要做的。

## 明确不做

- `--split` 分片导入（会切断因果，判断为无意义）
- 另一个插件市场管理面板
