# Changelog

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)；`0.x` 阶段 API 与数据格式仍可能变化。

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
