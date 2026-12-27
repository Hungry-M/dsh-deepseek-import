# 迁移工作区路径（DSH 0.3）

> 适用：DSH 0.3.x（2026-12-27 在 `0.3.0-rc.4` 桌面版验证）。
> 工具：本包的 `dsh-session workspace-move`（只改 DSH 侧登记与会话，不搬运工作区里的文件）。

## 先看结论

- **不要在 DSH 运行时移走或删除当前会话所在的工作区目录。** DSH 每轮会检查当前目录，不存在时回退到
  `session.header.cwd`（原始项目）；两者同时不存在，这一轮会直接失败：
  `working-directory: directory does not exist: "<旧路径>"; the current working directory ... is also unavailable`。
- **推荐顺序**：复制到新路径并**保留旧目录** → 完全退出 DSH → `dsh-session workspace-move <旧> --to <新> --apply`
  → 重新打开 DSH 确认 → 再删除旧目录。
- **替换路径这一步必须在 DSH 完全退出后做。** 运行中的 DSH 把 `workspace.json` 整份保存在内存里，之后会整份写回；
  独立进程直接改会被覆盖（`dsh-session --apply` 因此会在检测到 DSH 运行时以 `host-running` 拒绝）。
- 已经移走导致报错时：在旧路径建一个指向新路径的 **Junction**（或恢复旧目录副本）即可让当前会话恢复；
  随后退出 DSH 完成正式迁移，确认后删掉 Junction。
- `workspace-move` **不搬工作区文件夹**，也**不改工作区标题**；文件名/标题需要另外处理（见下文）。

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
`--clear-cache` 仅在需要干净状态时使用。

## 推荐步骤（先复制，保留旧目录）

以下 `<旧>`、`<新>` 为占位符；示例路径仅作演示。

```powershell
$OLD = 'D:\work\old-workspace'
$NEW = 'D:\work\new-workspace'
```

### 1. DSH 仍运行时：复制到新路径，保留旧目录

```powershell
# 用 robocopy / Copy-Item 均可；确认 .git、未跟踪文件、.dsh-imported 都带过去
robocopy $OLD $NEW /E /COPY:DAT /DCOPY:T /R:2 /W:1
```

不要移动或删除旧目录。复制后可在新目录跑一次 `git status` 核对，并确认 `.git`、`.dsh-imported` 存在。

### 2. 完全退出 DSH

包括托盘和后台进程。可先确认：

```powershell
Get-Process -Name 'DeepSeek Harness','dsh' -ErrorAction SilentlyContinue
```

### 3. 备份

至少备份：

```text
~/.dsh/storages/workspace.json
~/.dsh/sessions/--<projectKey(旧)>--/
~/.dsh/storages/session_projcache/（可选；缓存可重建）
```

### 4. 迁移 DSH 登记与会话

```powershell
# 先看计划（默认 dry-run，不写盘）
dsh-session workspace-move $OLD --to $NEW
# 确认计划无误后写盘
dsh-session workspace-move $OLD --to $NEW --apply
```

工具会：

- 把 `workspace.json` 里该工作区的 `path` 改成 `$NEW`（改前备份 `workspace.json.bak-*`，写入前自检）；
- 把所有 `header.cwd == $OLD` 的会话（含 `parentSession` 指向它们的子会话）的 `header.cwd` 改成 `$NEW`；
- 把这些会话目录从 `sessions/--<projectKey(旧)>--/` 搬到 `sessions/--<projectKey(新)>--/`；
- 旧项目目录搬空后删除；若还有未登记的会话则保留并警告；
- 默认保留投影缓存；旧旁挂目录若仍在旧工作区里会被搬到新路径（本流程里随文件夹一起复制，无需再搬）。

### 5. 工作区标题（可选）

`workspace-move` 不会改标题；若标题还是旧目录名，可在重新打开 DSH 后于侧栏重命名工作区。
也可以在 DSH 关闭时改 `workspace.json` 的 `title`（先备份，写成 UTF-8 **无 BOM**）。
注意标题与路径是两回事：不要为了让标题变化而改 `path`。

### 6. 校验

```powershell
dsh-session list                    # 新路径、标题、登记会话
dsh-session doctor                  # 只读体检（环境/会话/归属/cwd 一致性）
node --input-type=module -e "..."   # 或自行核对每个会话 header.cwd == $NEW
```

核对：`sessions/--<projectKey(新)>--/` 下每个会话日志可读、`header.cwd == $NEW`；旧项目目录已清理；
登记会话没有缺失；子会话数量正确。

### 7. 重新打开 DSH，确认后再删旧目录

打开工作区「新标题」→ 检查侧栏会话、标题、继续对话；确认无误后再删 `$OLD`。
在确认前保留旧目录与备份：若新路径有问题，退出 DSH 后可把状态迁回
（`dsh-session workspace-move $NEW --to $OLD --apply`，旧目录仍在），或直接恢复备份。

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
2. `dsh-session workspace-move "<旧>" --to "<新>" --apply`（此时旧路径是 Junction，方案见下方注意）；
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

## 2026-12-27 的真实迁移记录

- 环境：Windows 11、DSH `0.3.0-rc.4` 桌面版、Node.js 24.13、`dsh-deepseek-import` 0.5.2。
- 场景：把 `D:\Desktop\dsh-web-chat-migration` 迁到 `D:\GitHub Repositories\dsh-deepseek-import`，并把工作区标题同步为
  `dsh-deepseek-import`。
- 结果：
  - 先复制（保留旧目录），随后退出 DSH，运行 `dsh-session workspace-move ... --apply`：12 个会话全部迁移
    （7 个登记会话 + 5 个 subagent 子会话），12 个 `header.cwd` 均为新路径，旧项目目录清理，旧工作区目录保留；
  - 标题改为 `dsh-deepseek-import`；重新打开 DSH 后工作区与会话正常，本会话在新路径继续；确认后删除旧目录；
  - 备份保留在 `D:\GitHub Repositories\temp\dsh-migration-backup-20261227-200313\`（`workspace.json`、旧项目会话目录）；
  - 迁移脚本与辅助工具留在 `D:\GitHub Repositories\temp\dsh-migrate-20261227\`（一次性脚本，可删）。
- 另一项目在 DSH 运行中直接移走当前工作区目录，触发了同一 `working-directory` 报错（2026-12-27 现场截图），
  与源码中的分支一致；其恢复与后续正式迁移的经过见上一节。

## 限制与边界

- 本文的 `ensure()` 行为基于 DSH `0.3.0-rc.4` 源码与实测；DSH 升级后请先在测试 profile/副本上验证。
- 状态替换只能在 DSH 关闭时进行；`workspace-move --apply` 会探测运行中的 DSH 并以 `host-running` 拒绝。
- 有 `workspace-root/change` 事件的会话：codex-callid-fix 案例中的 1 个会话（含 worktree → 新仓库的两次 change）迁移后
  工作正常；但「当前目录仍指向已失效的旧路径、回退到新 `header.cwd`」这一分支来自源码，未单独触发验证。
- Windows `workspace-write` 沙箱授权在迁移后的传播行为来自 codex-callid-fix 案例；本项目迁移时文件策略为
  `danger-full-access`，未在 `workspace-write` 下复测子目录写入。
- 不迁移工作区里的文件（那是你的代码）；也不迁移归档/置顶/工作区排序以外的 UI 状态（它们按会话 id / 工作区 id 保留）。
- `workspace-move` 目前没有 `--move-dir` / 标题修改参数；0.6 计划补上一条命令完成「复制/移目录 + 迁移 + 标题」
  （见 [ROADMAP.md](ROADMAP.md) 0.6）。
- 旧目录/Junction 只是迁移期兜底，确认 DSH 正常后应删除，避免两处副本或旧路径长期可解析。

## 相关

- [ROADMAP.md](ROADMAP.md)：0.6 的 `workspace-move --move-dir` / `doctor` 检查计划
- [HANDOFF.md](HANDOFF.md)：本次迁移的执行记录与项目交接
- [README 第四节](README.zh.md#四管理会话换工作区--改工作区路径--删除--修补)：`dsh-session` 命令参考
