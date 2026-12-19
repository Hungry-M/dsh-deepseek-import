# 项目交接：dsh-deepseek-import

## 一句话

把 DeepSeek 网页对话（chat.deepseek.com）抓取导出，再重建为 DeepSeek Harness 的会话。
由三部分组成：Edge 扩展（抓取）、CLI（导入）、DSH Host 插件（在对话里调用导入）。

## 当前状态（2026-11-11）

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/Hungry-M/dsh-deepseek-import （公开，main = 70f0c00） |
| npm | `dsh-deepseek-import@0.3.2`（latest）；**0.4.0 代码已完成，尚未发布** |
| DSH 市场 | 已收录（PR #13814 已合并，维护者改写过渡描述） |
| Edge 商店 | 已上架：https://microsoftedge.microsoft.com/addons/detail/klboneoglpkdhefejpnhbkjbjpiklfmn |
| 本地工作区 | `D:\Desktop\dsh-web-chat-migration` |

## 模块与职责

```
edge-extension/        MV3 扩展：抓取对话，导出 JSON
  inject.js            MAIN world，只读嗅探 fetch/XHR
  stream-parser.js     解析 DeepSeek 的 SSE 补丁流
  merge.js             按 messageId / 内容重叠合并多次抓取
  content.js           归一化、IndexedDB 缓存读取、DOM 兜底、自动回溯
  background.js        捕获存储、附件下载
  popup.html/js/css    勾选与导出

dsh-import.mjs         导出 JSON → DSH 会话（导入器）
dsh-import-tui.mjs     问答式导入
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

### 落地情况（2026-11-11，0.4.0 已完成代码，待发布）

| 项 | 状态 |
|---|---|
| `session-core.mjs` + `dsh-session.mjs` | ✅ 完成（6 个子命令，核心不打印、不读 argv） |
| 多会话 `move` | ✅ 完成（短前缀 id、路径/标题/id 指工作区、目标占用即拒绝） |
| `workspace-move` | ✅ 完成（跟随规则=路径比对；不搬工作区里的文件；孤儿会话保留并警告） |
| 默认 dry-run + `--apply` + `--json` | ✅ 完成（旧脚本保留「默认写盘」行为） |
| 端到端测试 | ✅ move / workspace-move / delete / repair / 旧脚本封装 五条（`verify/test-session-*.mjs`、`verify/test-legacy-wrappers.mjs`），已接入 `npm test` / CI / 发布前检查 |
| 投影缓存 | ⚠️ **默认不清**：记录里的 `identity.cwd` 会自然失配、DSH 自行重建；删了只会丢侧栏标题。需要干净状态用 `--clear-cache` |
| 顺带修掉的 bug | ✅ 会话目录名转义（空格/中文路径）、删除时清理归档/置顶残留、`fs.rmSync`/`fs.cpSync` 在中文路径上硬崩（改用 `removeTree`/`copyTree`） |

## 待验证

**能否不重启 DSH 热加载新会话**：
- 静态：`session.list` 只读 header + 投影缓存，理论上加目录就出现
- 动态：DSH 运行时用工具造会话 → GUI 切工作区再切回 → 看是否出现
- 出现 → 插件可以纯磁盘操作；不出现 → 插件必须走原生 create

## 关键文档

- `README.md` / `README.zh.md`：安装与使用
- `docs/ROADMAP.md`：路线图与决策
- `CHANGELOG.md`：版本历史
- `CONTRIBUTING.md`：DCO + 再许可条款 + 发布前必查
- `SECURITY.md` / `PRIVACY.md`

## 工作约定

- 改 `workspace.json` 或会话日志结构的提交，发布前必须在真实 DSH 上启动验证一次
- 破坏性命令默认 dry-run，显式 `--apply` 才写
- 提交带 `Signed-off-by`（`git commit -s`），CI 会检查
- 中文注释解释「为什么」，用户可见文案中英双语
- **版本号规则**：npm（`package.json`）、Edge 扩展（`edge-extension/manifest.json`）、GitHub tag/Release 保持同一版本号。单个渠道单独补发后（例如 npm 先发了 0.5.1），其他渠道下次更新要对齐到最新号（Edge 改 0.5.1），或整体提升到下一号（0.5.2）一起发。**发新版前必须先通知用户并得到确认**，不要自行 bump / tag / publish。详见 `AGENTS.md` 与 `CONTRIBUTING.md`
- 当前最高版本 **0.5.1**：npm 0.5.1 tarball 里的扩展 manifest 是 0.5.0；仓库 main 与 GitHub Release 资产 `edge-extension-0.5.1.zip` 的 manifest 是 0.5.1
- **0.5.2 目标（用户指定）**：改善 `dsh-import-tui` 入口的可发现性——考虑从 Edge 扩展 UI 一键调用，或其他方案（待评估，见 ROADMAP）
