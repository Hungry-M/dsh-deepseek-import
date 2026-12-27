# 迁移工作区路径（DSH 0.3）

> 适用：DSH 0.3.x（2026-12-27 在 `0.3.0-rc.4` 桌面版验证）。
> 工具：本包的 `dsh-session workspace-move`。
> 0.6 起支持一条命令：`--move-dir` 复制工作区目录 + `--apply` 迁移 DSH 状态 + `--title` 同步标题，
> 校验通过后可用 `--remove-old` 删旧目录；不带 `--move-dir` 时仍只改 DSH 侧登记与会话。

## 先看结论

- **不要在 DSH 运行时移走或删除当前会话所在的工作区目录。** DSH 每轮会检查当前目录，不存在时回退到
  `session.header.cwd`（原始项目）；两者同时不存在，这一轮会直接失败：
  `working-directory: directory does not exist: "<旧路径>"; the current working directory ... is also unavailable`。
- **推荐顺序（0.6 一条命令）**：先**完全退出 DSH** → 先 dry-run 看计划 →
  `dsh-session workspace-move <旧> --to <新> --move-dir --apply [--title <新标题>] [--remove-old]`。
  工具会先复制工作区文件（保留旧目录）→ 迁移登记/会话/标题 → 校验；`--remove-old` 只在校验通过后删旧目录，
  不带它就保留旧目录。**旧目录在被删除前一直是兜底副本。**
- **`--move-dir` 也要求 DSH 完全退出**（复制与删除都在 `host-running` 检查之后才发生；DSH 运行中 `--apply`
  会被拒绝且什么都不复制）。如果要在 DSH 运行中先复制目录，走下面「手工：先复制」流程，退出 DSH 后再运行不带
  `--move-dir` 的状态迁移。
- **替换路径这一步必须在 DSH 完全退出后做。** 运行中的 DSH 把 `workspace.json` 整份保存在内存里，之后会整份写回；
  独立进程直接改会被覆盖（`dsh-session --apply` 因此会在检测到 DSH 运行时以 `host-running` 拒绝）。
- 已经移走导致报错时：在旧路径建一个指向新路径的 **Junction**（或恢复旧目录副本）即可让当前会话恢复；
  随后退出 DSH 完成正式迁移，确认后删掉 Junction。
- 默认行为不变：不带 `--move-dir` 时仍**不搬工作区文件夹**；不带 `--title` 时仍**不改工作区标题**。

## 为什么不能直接移走

DSH 0.3 的 working-directory 服务（`@deepseek-ai/dsh-working-directory`）在每轮请求前调用 `ensure()`：

1. 读取会话当前目录：来自 `header.cwd`，或之后的 `workspace-root/change` 事件（`set()`）；
2. 当前目录存在 → 直接使用；
3. 当前目录消失 → 回退到 `session.header.cwd ?? defaultDirectory`（**原始项目**）；
4. 原始项目也不存在 → 抛 `WORKING_DIRECTORY_UNAVAILABLE`，本轮在模型运行前失败。

因此：

- 只把**当前目录**改到别处、原始项目还在 → DSH 会自动恢复到原始项目（并给模型一条通知）；
- 把**整个工作区**移走/删除 → 当前目录与 `header.cwd` 同时消失 → 就是上面的报错，当前会话卡死；
- 旧目录只要还存在（哪怕为空），`ensure()` 就能通过——但空目录只够让检查通过，**并不解决状态替换的安全问题**：
  DSH 内存里的 `workspace.json` 会覆盖外部改动，当前会话也还在往旧项目目录写日志。
  所以状态替换仍须在 DSH 关闭后做，旧目录保留到替换完成并确认。

一个工作区迁移涉及四份状态（`dsh-session workspace-move` 会一起处理）：

```text
~/.dsh/storages/workspace.json 的 workspace.path          工作区登记
~/.dsh/sessions/--<projectKey(cwd)>--/<id>/                会话目录名（必须等于 projectKey(新 cwd)）
session.v4.jsonl.zstd 的 header.cwd                        会话的「原始项目」
<工作区>/.dsh-imported/<id>/                               旁挂文件（随工作区文件夹走）
```

`projectKey` 会把空格、中文等转义为 `~XXXX`（例如 `D:\GitHub Repositories\...` 里的空格 → `~0020`），
目录名和 `header.cwd` 不一致时 DSH 会报会话损坏；项目 `dsh-session` 使用与 DSH 相同的实现。
投影缓存（`session_projcache`）默认**不用清**：旧 `identity.cwd` 失配后 DSH 会重建；删掉只会让侧栏标题需要重新生成。
`--clear-cache` 仅在需要干净状态时使用（`--move-dir` 流程同样支持）。

## 推荐步骤（一条命令：`--move-dir`）

以下 `<旧>`、`<新>` 为占位符；示例路径仅作演示。

```powershell
$OLD = 'D:\work\old-workspace'
$NEW = 'D:\work\new-workspace'
```

### 1. 完全退出 DSH

包括托盘和后台进程。可先确认：

```powershell
Get-Process -Name 'DeepSeek Harness','dsh' -ErrorAction SilentlyContinue
```

`--move-dir --apply` 会先做 `host-running` 检查；检测到 DSH 运行时直接拒绝，不复制也不删除。
确认没有其它程序（编辑器、构建、同步盘、终端）仍在往 `<旧>` 写文件。

### 2. 看计划（dry-run，不复制、不写盘）

```powershell
dsh-session workspace-move $OLD --to $NEW --move-dir --title "新标题"
# 机器可读：加 --json；--relocate 是 --move-dir 的别名
```

dry-run 会列出：

- **复制计划**：源/目标、目标是「不存在（将创建）」还是「已存在且为空」、文件数/目录数/字节数、链接数；
- **状态迁移计划**：登记路径、标题（`--title`）、每个跟随会话的 `header.cwd` 与会话目录、旁挂/缓存/旧项目目录清理；
- 旧目录处理：默认保留；带 `--remove-old` 时会标明「校验通过后删除」。

### 3. 执行：复制 → 迁移 → 标题 → 校验

```powershell
# 默认保留旧目录
dsh-session workspace-move $OLD --to $NEW --move-dir --apply --title "新标题"
# 校验通过后连旧目录一起删（可选）
dsh-session workspace-move $OLD --to $NEW --move-dir --apply --title "新标题" --remove-old
```

执行顺序固定：

1. **再次检查 DSH 未运行**（`host-running`）；失败则一个文件都不动；
2. **复制工作区目录** `<旧>` → `<新>`：
   - 全量复制：普通文件、隐藏文件、`.git`、`.dsh-imported`、未跟踪文件、空目录都在内（`node_modules` 等也照抄，不做排除）；
   - 链接/目录 Junction 按**内容**复制（不把链接原样搬过去）；遇到链接环直接报错，不会无限递归；
   - 普通文件保留可执行位与时间戳（不保留目录时间、ACL/ADS 等扩展属性）；
   - 目标**不存在**则创建；目标**存在且为空目录**则允许；目标**存在且非空一律拒绝**（不覆盖、不合并）；
   - 旧路径必须是真实目录：旧路径是符号链接/Junction、文件系统根目录、或包含 `DSH_HOME` 时拒绝；
   - 复制中途失败：DSH 状态没有改动、旧目录保留，目标目录可能只复制了一部分——确认后删掉目标重试；
3. **重新计划并迁移 DSH 状态**（与 `workspace-move --apply` 相同）：改 `workspace.json` 的 `path`（先备份、写前自检、UTF-8 无 BOM）、
   改所有 `header.cwd == <旧>` 的会话（含 `parentSession` 指向它们的子会话）、搬会话目录、清空旧项目目录；
   - `--title` 的标题与路径在**同一次** `workspace.json` 写入中落盘（一个 `workspace.json.bak-*` 备份），不会出现半截状态；
   - 旁挂目录随第 2 步的目录复制一起到了新路径；状态迁移**不会再搬一次**，旧目录里的旁挂文件留给旧目录；
   - `--clear-cache` 会删除跟随会话的投影缓存（默认保留）；
4. **校验**（只读、重新从磁盘读取）：见下方「校验项」；
5. 只有**校验通过**且带了 `--remove-old` 时才删除旧目录（`removeTree` 安全删除；旧路径是 Junction/重解析点、
   根目录、包含 `DSH_HOME` 或新路径不在旧目录之外时拒绝）。

旧目录默认保留：确认 DSH 在新路径打开正常后自行删除（`Remove-Item -LiteralPath "<旧>" -Recurse -Force`）；
本次带了 `--remove-old` 时工具会在校验通过后自动删除。

### 4. 校验项（`verify`，dry-run 不执行）

`--apply` 后会重新读盘校验，`--json` 里对应 `verify.checks`：

- `workspace.json` 可解析且通过 schema 自检；
- 登记路径已指向新路径、标题等于期望值（`--title` 或原标题）；
- 新工作区目录存在；
- 每个跟随会话：新会话目录与日志存在、`header.cwd` 指向新路径、目录名 == `projectKey(header.cwd)`、
  旧会话目录已清理、登记仍包含该会话、旧旁挂文件在新路径有对应副本；
- 旧项目目录按计划清理（还有未登记会话时保留并警告）。

校验失败时**不会删除旧目录**，命令以非 0 退出并打印失败项与恢复建议；`--json` 里带 `verify.checks` 与 `recovery`。

注意：校验的是 DSH 状态与文件是否复制到位（复制计划里的文件数/字节数会照实报告），**不做逐字节哈希比对**；
需要确认工作区内容时，在新目录跑一次 `git status`（或对比文件列表）即可。

### 5. 标题同步（`--title`）

`--title` 可与 `--move-dir` 同用，也可在**不带 `--move-dir`**（手工复制目录或已改好目录）时单独配 `--to` 使用：

```powershell
# 目录已就位（手工复制或在资源管理器改了名）/ DSH 已退出
dsh-session workspace-move $OLD --to $NEW --title "新标题" --apply
```

- 标题首尾空白会被去掉；空标题/纯空白拒绝；`--title` 缺值拒绝；
- dry-run 显示计划标题；`--json` 里出现在 `title`、`workspace.newTitle` 与 `changes`（`kind: "workspace-title"`）；
- 只与 `--apply` 一起写盘；与路径同一次写入（先备份 `workspace.json.bak-*`，UTF-8 无 BOM）；
- 标题和路径是两回事：不要为了让标题变化而改 `path`。不带 `--title` 时标题保持不动（DSH 界面里仍可重命名）。

### 6. 重新打开 DSH，确认后再删旧目录

打开工作区「新标题」→ 检查侧栏会话、标题、继续对话；确认无误后再删 `$OLD`（若还没删）。
在确认前保留旧目录与备份：若新路径有问题，退出 DSH 后可把状态迁回
（`dsh-session workspace-move $NEW --to $OLD --apply`，旧目录仍在），或直接恢复备份。

### 7. 失败与恢复

| 阶段 | 磁盘状态 | 怎么恢复 |
|---|---|---|
| 计划/dry-run 失败（目标非空、旧路径是 Junction、标题为空等） | 什么都没动 | 按报错修正参数/目录 |
| `host-running` 拒绝 | 什么都没动（不复制、不删） | 完全退出 DSH 后重试；只读与 dry-run 不受影响 |
| 复制失败 | DSH 状态未改；旧目录保留；目标可能不完整 | 删掉不完整的目标目录，修复权限/空间/占用后重跑同一条命令 |
| 复制成功、状态迁移失败 | 新目录 + 旧目录 + `workspace.json.bak-*` 都保留 | 修复原因后**去掉 `--move-dir`** 重跑：`dsh-session workspace-move "<旧>" --to "<新>" --apply [--title ...]`；必要时用备份恢复登记 |
| 状态迁移完成、校验失败 | 旧目录保留（不会删），新目录保留 | 看 `verify.checks` 失败项；必要时用 `workspace.json.bak-*` 回滚登记；不要先删旧目录 |
| 校验通过、`--remove-old` 删除失败 | 状态已迁移；旧目录保留 | 按提示手动删除旧目录（Junction 只删链接本身） |

`--json` 失败输出带 `ok: false`、`stage`（`copy` / `state-plan` / `state-apply` / `host-running`）、`error`、`hints`、
`recovery`，`--move-dir` 时还带 `copy`（`copied: true` 表示复制已完成）。

### 8. 脚本可用的 `--json` 字段（workspace-move）

- 通用：`op: "workspace-move"`、`ok`、`dryRun`、`workspace`（含 `oldPath` / `newPath` / `newTitle`）、
  `title`（`--title` 时 `{from, to}`）、`sessions`、`changes`、`warnings`；
- `--move-dir`：`copy: { from, to, targetExists, targetState, files, dirs, bytes, links, copied }`；
- `--remove-old`：`removeOld`，以及执行后的 `oldRemoved`；
- 执行后：`applied`、`backup`（`workspace.json.bak-*` 路径）、`verify: { ok, checks }`；
- 失败时：`stage`、`error`、`hints`、`recovery`（`oldRemoveError` 表示校验通过但删旧目录失败）。

### 9. 旁挂文件（`.dsh-imported`）与 `--move-dir`

- `--move-dir` 复制整个工作区目录，旁挂目录自然一起到新路径；状态迁移不会再搬它，旧目录里的旁挂副本随旧目录保留/删除。
- 手工把目录复制到新路径（含 `.dsh-imported`）后再运行不带 `--move-dir` 的迁移：`planWorkspaceMove` 发现新路径已有旁挂目录时
  会保留新路径那份、不重复搬移，并给出提示；旧路径的旁挂文件留在旧目录。
- 手工复制时若漏了 `.dsh-imported`：状态迁移会把旧路径的旁挂目录搬到新路径（这是原有行为）。

## 推荐步骤（手工：先复制，保留旧目录）

这条流程仍可用，适合**DSH 还在运行、想先复制目录**的情况，或不方便使用 `--move-dir` 时。

### 1. DSH 仍运行时：复制到新路径，保留旧目录

```powershell
# 用 robocopy / Copy-Item 均可；确认 .git、未跟踪文件、.dsh-imported 都带过去
robocopy $OLD $NEW /E /COPY:DAT /DCOPY:T /R:2 /W:1
```

不要移动或删除旧目录。复制后可在新目录跑一次 `git status` 核对，并确认 `.git`、`.dsh-imported` 存在。
目标非空时请在复制前自行确认/清理——工具的 `--move-dir` 不会覆盖非空目标。

### 2. 完全退出 DSH

同上面的步骤 1。

### 3. 备份

至少备份：

```text
~/.dsh/storages/workspace.json
~/.dsh/sessions/--<projectKey(旧)>--/
~/.dsh/storages/session_projcache/（可选；缓存可重建）
```

（`workspace-move --apply` 自己也会在写入前生成 `workspace.json.bak-*`，但建议在动手前另备一份会话目录。）

### 4. 迁移 DSH 登记与会话（不带 `--move-dir`）

```powershell
# 先看计划（默认 dry-run，不写盘）
dsh-session workspace-move $OLD --to $NEW
# 确认计划无误后写盘；可同时同步标题
dsh-session workspace-move $OLD --to $NEW --apply --title "新标题"
```

工具会：

- 把 `workspace.json` 里该工作区的 `path` 改成 `$NEW`（改前备份 `workspace.json.bak-*`，写入前自检）；
- `--title` 给定时同步 `title`（与路径同一次写入，UTF-8 无 BOM）；
- 把所有 `header.cwd == $OLD` 的会话（含 `parentSession` 指向它们的子会话）的 `header.cwd` 改成 `$NEW`；
- 把这些会话目录从 `sessions/--<projectKey(旧)>--/` 搬到 `sessions/--<projectKey(新)>--/`；
- 旧项目目录搬空后删除；若还有未登记的会话则保留并警告；
- 默认保留投影缓存；旧旁挂目录若仍在旧工作区里会被搬到新路径（本流程里随文件夹一起复制，无需再搬）；
- 执行后做与 `--move-dir` 相同的 `verify` 校验。

### 5. 工作区标题（可选）

优先用 `--title`（见上）。也可以保留原来的手工方式：在重新打开 DSH 后于侧栏重命名工作区，或在 DSH 关闭时改
`workspace.json` 的 `title`（先备份，写成 UTF-8 **无 BOM**）。注意标题与路径是两回事：不要为了让标题变化而改 `path`。

### 6. 校验

```powershell
dsh-session list                    # 新路径、标题、登记会话
dsh-session doctor                  # 只读体检（环境/会话/路径一致性/归属/cwd）
```

核对：`sessions/--<projectKey(新)>--/` 下每个会话日志可读、`header.cwd == $NEW`；旧项目目录已清理；
登记会话没有缺失；子会话数量正确；`doctor` 的路径类检查全部通过。

### 7. 重新打开 DSH，确认后再删旧目录

打开工作区「新标题」→ 检查侧栏会话、标题、继续对话；确认无误后再删 `$OLD`。
在确认前保留旧目录与备份：若新路径有问题，退出 DSH 后可把状态迁回
（`dsh-session workspace-move $NEW --to $OLD --apply`，旧目录仍在），或直接恢复备份。

> `--remove-old` 只能和 `--move-dir` 一起用：只有本次复制过目录，工具才能确认新路径有一份完整副本后再删旧目录。
> 手工复制流程请在确认 DSH 正常后自行删除旧目录。

## 已误移导致 `working-directory` 报错时的救援

如果旧目录已经被移走/删除，当前会话报：

```text
working-directory: directory does not exist: "<旧路径>"; the current working directory "<旧路径>" is also unavailable
```

最快的恢复方式是在旧路径放一个指向新路径的 **Junction**（不需要管理员，目录对 DSH 来说又存在了）：

```powershell
New-Item -ItemType Junction -Path "<旧路径>" -Target "<新路径>"
# 或：cmd /c mklink /J "<旧路径>" "<新路径>"
```

`ensure()` 的 `stat` 会通过，`header.cwd` 也能重新解析，当前会话即可继续。随后：

1. 完全退出 DSH；
2. `dsh-session workspace-move "<旧>" --to "<新>" --apply`（注意：旧路径是 Junction 时**不能**用 `--move-dir`，工具会拒绝；
   此时新路径通常已有完整副本，直接迁移状态即可）；
3. 重新打开 DSH 确认；确认后删除 Junction（`Remove-Item -LiteralPath "<旧路径>" -Force`；Junction 不要用递归删除目标）。

> 注意：如果旧路径是 Junction 且里面能解析到 `.dsh-imported/<id>`，`workspace-move` 可能把旁挂目录从旧路径搬到
> 同一物理目录的另一路径而失败（只产生警告，不影响会话本身）；更稳妥的是：建 Junction **仅用于让当前会话恢复**，
> 然后先确认 `.dsh-imported` 已在新路径存在（或复制过去），再在退出 DSH 后运行 `workspace-move`；必要时只删旧
> `sessionIds` 的项目目录由工具处理。没有旁挂文件时不会遇到这个问题。
> 若不方便建 Junction，也可以把旧目录的完整副本放回旧路径（或把文件夹移回旧路径），恢复后再按推荐步骤迁移。

### 另一个真实案例：运行中误移后如何恢复（codex-callid-fix，2026-12-27）

同一个 DSH 安装下，另一个项目（`codex-callid-fix`）的迁移踩了本文警告的坑，经过如下，可作为「已经移走」的补充参考：

1. 会话里直接 `Move-Item` 把当前工作区从桌面移到 `D:\GitHub Repositories\codex-callid-fix`，没有先改 DSH 状态；
2. 下一轮触发 `working-directory: directory does not exist ... current ... also unavailable`（即本文开头那条报错）；之后旧路径出现了一个空目录（创建时间晚于移动），会话又能继续；
3. 用户选择「把当前会话工作区切到新路径」，没有建 Junction。当时 DSH 的会话工具可用：先在**新仓库里**建一个临时 git worktree（`.agents/worktrees/dsh-cwd-migrate-temp`），调用 DSH 的 `enter_worktree`，再调用 `exit_worktree`——后者把会话当前目录切到新仓库根。日志里因此多了两条 `workspace-root/change` 事件（临时 worktree → 新仓库根）。**这只改了会话的当前目录，`workspace.json` 与 `header.cwd` 仍是旧路径。**
4. 之后仍按离线流程完成正式迁移：完全退出 DSH → 备份 → `dsh-session workspace-move <旧> --to <新> --apply --clear-cache` → 移除仓库根上过期的 DSH 沙箱授权标记（见下）→ 校验 → 重开 DSH。最终 3 个会话全部迁移，旧项目目录清理，`header.cwd` 为 `D:\GitHub Repositories\codex-callid-fix`，临时 worktree/分支/探针文件已清理。

可复用的经验：

- **`enter_worktree` / `exit_worktree` 可以当作「无旧目录时的在线恢复」**：只要旧路径还能解析（空目录或 Junction）让这一轮跑起来，且新位置是 git 仓库，就可以用「在新仓库里建临时 worktree → `enter_worktree` → `exit_worktree`」把会话当前目录切到新仓库根（DSH 会追加 `workspace-root/change` 事件）。它不能替代 `workspace-move`：`workspace.json`、`header.cwd`、项目目录名还得在退出 DSH 后离线迁移。
- **带 `workspace-root/change` 事件的会话可以正常迁移**：这个案例里的会话有两条 change 事件（临时 worktree → 新仓库根），迁移后 `header.cwd` 与新当前目录都指向新仓库，工作正常。
- **Windows 沙箱写入授权是独立的一条线**：运行中把 cwd 切到新仓库后，该仓库已有子目录一度仍被 `workspace-write` 沙箱拒绝写入——DSH 写在新仓库根的「已授权」capability SID 没有传播到已有子目录；案例中先移除根上的旧标记让重开后的 DSH 重新授权，重开后仍对 `docs`、`.git` 等子目录拒绝，最后用 DSH 的授权函数补工作区 SID + 给仓库树打 Low 完整性标签才全部可写（644 个文件/目录）。**离线迁移 + 重开 DSH 不会产生「运行中切 cwd」这个旧标记**（本项目 12 会话迁移后没有遇到），但若你使用 `workspace-write` 且迁移后子目录写入被拒，先检查沙箱授权/ACL，不要误判为会话或路径损坏；必要时退出 DSH、清理过期授权标记后让 DSH 重新授权。
- `--clear-cache` 是可选的：codex 案例清掉了投影缓存，随后标题由 DSH 重建；本项目保留缓存，靠 `identity.cwd` 失配自动重建。两种都能用。

## doctor 的路径一致性检查（0.6）

`dsh-session doctor` / `node doctor.mjs` 只读体检新增（或沿用）以下路径类检查；**任一项失败时退出码为 1**，
`--json` 里 `results` 可逐项查看、`hints` 给出建议：

| 检查项 | 失败含义 | 处理 |
|---|---|---|
| `路径存在：<工作区标题>` | `workspace.json` 登记的工作区目录不存在（`detail` 是缺失路径） | 恢复目录，或退出 DSH 后用 `workspace-move` 改登记路径 |
| `归属与 cwd 一致` | 登记的会话 `header.cwd` 与工作区路径不符 → DSH 会把它从该工作区列表过滤掉 | 用 `workspace-move`（随工作区迁）或 `move`（跨工作区迁）对齐 |
| `header.cwd 有效` | 会话 header 缺少/为空 `cwd` → 无法按工作区归属 | 核对日志来源；必要时从备份恢复或重新导入 |
| `header.cwd 目录存在` | `header.cwd` 指向的目录已不存在（**stale**）→ 旧路径被移走/删除；当前目录也不存在时 DSH 会报 `working-directory` 错误 | 恢复旧目录 / 建 Junction 救援，退出 DSH 后 `workspace-move` 对齐 |
| `项目目录与 cwd 一致` | 会话目录名 != `projectKey(header.cwd)` → DSH 读日志报 `corrupt session log` | 退出 DSH 后把会话目录移到 `sessions/<projectKey(header.cwd)>/`，或用 `move`/`workspace-move` 迁移 |
| `header.cwd 与当前目录一致` | 最后一个 `workspace-root/change` 的当前目录已离开 `header.cwd` 所在目录树（worktree 在 `header.cwd` 子目录里属于正常，不报） | 运行中切过目录/迁移不完整：退出 DSH 后用 `workspace-move` 对齐；若当前目录已不存在，DSH 会回退到 `header.cwd` |

要点：

- 每条会话级失败项的名字带会话 id 前 12 位（如 `header.cwd 目录存在：session-3000`），`detail` 带工作区/路径/期望目录名，方便定位；
- 同时有汇总项（如 `header.cwd 有效`、`项目目录与 cwd 一致`、`header.cwd 目录存在`、`header.cwd 与当前目录一致`）便于看总数；
- doctor 完全只读：不写 `workspace.json`、不改会话日志；只读与 dry-run 在 DSH 运行中也能跑；
- 原有检查（字段齐全、会话日志可解析、seq、system 头、登记与磁盘一致、子会话父会话、侧栏缓存、权限、环境）保持不变。

## 2026-12-27 的真实迁移记录

- 环境：Windows 11、DSH `0.3.0-rc.4` 桌面版、Node.js 24.13、`dsh-deepseek-import` 0.5.2。
- 场景：把 `D:\Desktop\dsh-web-chat-migration` 迁到 `D:\GitHub Repositories\dsh-deepseek-import`，并把工作区标题同步为
  `dsh-deepseek-import`。
- 当时 `--move-dir` / `--title` 还没实现，是按手工流程做的，结果：
  - 先复制（保留旧目录），随后退出 DSH，运行 `dsh-session workspace-move ... --apply`：12 个会话全部迁移
    （7 个登记会话 + 5 个 subagent 子会话），12 个 `header.cwd` 均为新路径，旧项目目录清理，旧工作区目录保留；
  - 标题改为 `dsh-deepseek-import`；重新打开 DSH 后工作区与会话正常，本会话在新路径继续；确认后删除旧目录；
  - 备份保留在 `D:\GitHub Repositories\temp\dsh-migration-backup-20261227-200313\`（`workspace.json`、旧项目会话目录）；
  - 迁移脚本与辅助工具留在 `D:\GitHub Repositories\temp\dsh-migrate-20261227\`（一次性脚本，可删）。
- 0.6 起同样的流程可以用一条命令完成：退出 DSH 后
  `dsh-session workspace-move <旧> --to <新> --move-dir --apply --title "新标题"`（确认无误后再删旧目录或加 `--remove-old`）。
- 另一项目在 DSH 运行中直接移走当前工作区目录，触发了同一 `working-directory` 报错（2026-12-27 现场截图），
  与源码中的分支一致；其恢复与后续正式迁移的经过见上一节。

## 限制与边界

- 本文的 `ensure()` 行为基于 DSH `0.3.0-rc.4` 源码与实测；DSH 升级后请先在测试 profile/副本上验证。
- 状态替换只能在 DSH 关闭时进行；`workspace-move --apply` 会在探测到运行中的 DSH 时以 `host-running` 拒绝。
  进程探测是尽力而为的（自定义改名/容器内等启动形态可能漏检），运行中请以「完全退出 DSH」为准。
- `--move-dir` 的复制在 DSH 关闭后执行，**不支持续传**：目标非空一律拒绝；复制中断后请确认并清理目标目录再重试。
- `--move-dir` 是内容复制：链接/目录 Junction 按内容展开（循环链接直接拒绝）；普通文件保留可执行位与时间戳；
  不保留目录时间、Windows ACL/ADS 等元数据，也不复制被源目录占用的锁文件。工作区很大时复制需要时间与磁盘空间。
  复制只做计数与状态校验，**不做逐字节哈希比对**；可用 `git status` / 文件列表核对。
- 复制完成到删除旧目录之间：若有程序继续往旧目录写文件，这些改动不会同步到新目录；请确保 DSH 已退出、没有同步盘/构建/编辑器占用旧目录。
- `--remove-old` 只能和 `--move-dir` 一起用；只在 `--apply` 且校验通过后删除；旧路径是符号链接/Junction、根目录、
  包含 `DSH_HOME`，或新路径不在旧目录之外时拒绝。删除走 `removeTree`（非 ASCII 路径不用 `fs.rmSync`）。
- 标题（`--title`）只在 `--apply` 时写入，非空并 trim；与路径同一次 `workspace.json` 写入（先备份、无 BOM）。
  不带 `--title` 不改标题，也不会从目录名推断标题。
- 不迁移工作区里的文件（那是你的代码）；`--move-dir` 只是把整棵目录复制到新路径，不做 git/构建产物级别的处理。
- 手工复制且新旧旁挂目录同时存在时，保留新路径那份，旧路径旁挂留在旧目录（会有提示）。
- 有 `workspace-root/change` 事件的会话：`workspace-move` 只改 `header.cwd` 与会话目录，**不重写日志里的当前目录事件**。
  若最后一条 change 仍指向旧路径：保留旧目录时 DSH 会继续把旧路径当当前目录；删除旧目录（`--remove-old`）后
  `ensure()` 会回退到新 `header.cwd`，会话可继续。`doctor` 的 `header.cwd 与当前目录一致` 会把这类会话报出来；
  需要进一步处理时在 DSH 中重新切换目录或参考 codex-callid-fix 案例。
- 有 `workspace-root/change` 事件的会话：codex-callid-fix 案例中的 1 个会话（含 worktree → 新仓库的两次 change）迁移后
  工作正常；但「当前目录仍指向已失效的旧路径、回退到新 `header.cwd`」这一分支来自源码，未单独触发验证。
- Windows `workspace-write` 沙箱授权在迁移后的传播行为来自 codex-callid-fix 案例；本项目迁移时文件策略为
  `danger-full-access`，未在 `workspace-write` 下复测子目录写入；若迁移后子目录写入被拒，先检查沙箱授权/ACL。
- 不迁移归档/置顶/工作区排序以外的 UI 状态（它们按会话 id / 工作区 id 保留）。
- 旧目录/Junction 只是迁移期兜底，确认 DSH 正常后应删除，避免两处副本或旧路径长期可解析。

## 相关

- [ROADMAP.md](ROADMAP.md)：0.6 的 `workspace-move --move-dir` / `doctor` 检查计划
- [HANDOFF.md](HANDOFF.md)：本次迁移的执行记录与项目交接
- [README 第四节](README.zh.md#四管理会话换工作区--改工作区路径--删除--修补)：`dsh-session` 命令参考
