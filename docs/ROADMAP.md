# 路线图

> 最后更新：2026-12-20（v0.5.1）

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

版本号规则见 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 [AGENTS.md](../AGENTS.md)：所有渠道保持同一版本；单一渠道单独补发后，其他渠道下次更新要对齐到最新版本，或整体提升版本号。**发新版前必须先向用户确认。**

## 下一步（按优先级）

### 0.5.2 — 导入入口的可发现性（用户指定，方案待定）

问题：`dsh-import-tui` 的入口不方便寻找。0.5.2 要解决。

候选方向（待评估，尚未选定、尚未动工）：

- **从 Edge 扩展 UI 一键调用**：导出后的弹窗 / 扩展页面里放入口。浏览器扩展不能直接起本地进程，
  需要一个本地桥接：原生消息主机（native messaging host，npm 安装时注册）、自定义协议（如
  `dsh-import://`）、本地 HTTP 服务，或最轻量的「复制命令到剪贴板 / 给出可一键运行的命令」。
- **其他方案**：更好找的 TUI 入口（命令别名、桌面快捷方式）、DSH 插件工具/菜单里提供入口等。
- 方案定稿并发布前，按上面的版本规则发版并先向用户确认。

### 0.6 候选（按 [IMPROVEMENTS.md](IMPROVEMENTS.md) 的落地顺序）

1. **C：搜索 / 链接映射**（保真度）——`TOOL_SEARCH` → `web_search`、`TOOL_OPEN` → `web_fetch`、
   `READ_LINK` → Markdown；先验证 DSH 的卡片渲染契约，从官方 v3 导出里能读到的字段映射。
2. **B：宿主写入链**（免重启 + 标题立显）——0.3 起走 `ctx.sessionData`，按能力探测，
   0.2 回退到现在的磁盘方案。
3. **E / F**：流式进度 + 取消；两遍扫描（先附件后会话）。
4. 低优先级：侧栏标题预热 `--seed-title-cache`；插件菜单 UI（等热加载验证）。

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

| 渠道 | 状态 |
|---|---|
| npm | ✅ 已发布（`dsh-deepseek-import`） |
| Edge Add-ons 上架 | ✅ 已上架 |
| DSH 插件市场 | ✅ 已收录 |
| awesome-dsh-plugin 收录 | ⬜ 待跟进 |

### 4. 保真度（低优先级）

- 引用链接还原：缓存里没有 URL，DOM 角标对号不可靠 → 暂不做
- 附件全量回捞：虚拟列表只能拿可视区 → 暂不做
- 自动截断改按 token 估算：现在按字符数，阈值与 DSH 压缩触发不对齐

### 5. 插件 UI（未排期，等「热加载」验证）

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
  └─ index.js                  Host 插件：工具 schema + UI 按钮/热键（未做）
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

