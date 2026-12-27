# DSH 对话迁移

[English](README.md) | 中文

从 **Edge** 抓取 `chat.deepseek.com` 的对话（单个或多个），导出 JSON，再由本地脚本重建为 DeepSeek Harness 的可继续会话。

> **状态**：`0.x` 内测阶段，数据格式与 CLI 参数仍可能变化。
> **非官方项目**：与 DeepSeek、DeepSeek Harness 官方无关，未获其背书。
> 许可证 [MIT](LICENSE)；贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题见 [SECURITY.md](SECURITY.md)。

```
Edge 扩展  ──导出──▶  dsh-deepseek-*.json  ──dsh-import-tui / dsh-import.cmd──▶  ~/.dsh/sessions + workspace.json
```

## 安装

需要 **Node.js 22+**（会话压缩用了内置 zstd）。

```powershell
# 从 npm
npm i -g dsh-deepseek-import
dsh-import-tui             # 交互式导入（推荐首次使用；等价于 dsh-import --tui）
dsh-import --list          # 导入器
dsh-session list           # 会话管理（换工作区 / 改工作区路径 / 删除 / 修补）
# 或直接用源码，不装全局
git clone https://github.com/Hungry-M/dsh-deepseek-import.git
cd dsh-deepseek-import
node dsh-import-tui.mjs    # 交互式导入
node dsh-import.mjs --list
```

扩展必须单独安装（见下一节）——浏览器扩展没法随 npm 包一起装。**现已上架 Edge 加载项商店**，不用再开开发者模式。

> **Chrome**：扩展包本身兼容 Chrome（MV3，`minimum_chrome_version` 111，只用标准 `chrome.*` API，没有 Edge 专属接口），但**没有上架 Chrome 应用商店**。Chrome 用户可在 `chrome://extensions` 打开开发者模式 → **加载已解压的扩展程序**，选择解压后的 `edge-extension-0.5.2.zip`（或仓库的 `edge-extension/` 目录）；这种方式没有自动更新。

### 作为 DSH 插件安装（可选）

同一个包也是 DSH 的 Host 插件（**0.6 起含原生设置页入口、拖拽导入与宿主写入链**）：

```
dsh plugin --profile web add dsh-deepseek-import
```

（把 `web` 换成你实际使用的 profile 名；桌面端可在「设置 → 插件」里通过插件管理器安装，或把本仓库目录作为本地插件添加。）

装好后有三个入口，共用同一个导入核心 / 忙槽：

1. **设置页（推荐）**：**设置 → 通用 → 数据 → 「导入 DeepSeek 对话」**。点击打开弹窗，或直接把 `.json` / 官方 `deepseek_data-*.zip` 拖到这一行/弹窗里；可搜索、看已导入标记、勾选当前结果、选分支/工作区、只导文本、看成本估算，导入时显示 NDJSON 进度并支持停止三选项（继续 / 保留已完成并停止 / 停止并丢弃）。
2. **工具 `import_deepseek_chat`**：在对话里一句话就行（支持 JSON / 官方 ZIP `pick` / `dryRun` / `tail` 等）：

> 把 `D:\Downloads\dsh-import\dsh-deepseek-20261103.json` 导入到当前工作区

3. **独立 CLI / TUI**：仍需先完全退出 DSH（见「重要」）。

**0.6 起（DSH 0.3.x）写入链**：设置页与工具走宿主 API（`sessionData.create → agents.createFromData → attachSession` + 回读校验 + 标题投影），**导入后无需重启 DSH**，侧栏标题立即生成（缓存可能延迟约 1 秒）。在 0.2.x 或缺少宿主服务的组合里会退回旧的直写磁盘路径并提示重启。插件只负责「导入」，**扩展仍需单独加载**。

## 一、安装扩展（一次性）

**从商店安装（推荐）**

1. 打开 [Edge 加载项商店 · DSH Chat Migration](https://microsoftedge.microsoft.com/addons/detail/klboneoglpkdhefejpnhbkjbjpiklfmn)
2. 点 **获取 / Get**，浏览器会提示添加扩展
3. 固定到工具栏（可选，但抓取时更好找）

商店版本随发版更新，不用手动管。

**从源码加载（开发或调试用）**

1. Edge 地址栏打开 `edge://extensions/`
2. 打开左下角 **开发人员模式**
3. 点 **加载解压缩的扩展**，选择本目录下的 `edge-extension` 文件夹

两种方式装的是同一份代码；改代码调试时用第二种。

## 二、抓取对话

1. 在 Edge 打开 `chat.deepseek.com` 的任意对话，**等它加载完**（消息出现即可）。
2. 点扩展图标，列表里会出现这条对话（标题 + 消息条数）。
3. 想看多条：逐个打开对话，每次都会自动捕获，列表累积。
4. 列表默认**不勾选**；只勾选要导出的对话 → **导出选中** → 保存 JSON。自动刷新会保留你当前的勾选（包括一个都没勾）。导出后点面板里的 **复制导入命令**，到终端粘贴运行 `dsh-import-tui` 即可。

> 原理：扩展在页面主世界给 `fetch`/XHR 挂了只读嗅探，只读取 DeepSeek 自己的响应体，不发额外请求、不上传任何东西。
> 如果某条对话没被捕获，打开它然后点扩展的 **抓取对话**（会按「本地缓存 → 逐屏回溯 → 当前屏」依次尝试）。

### 超长对话怎么抓全

DeepSeek 的长对话是**分页加载**的，每次只能看到一屏。扩展做了两件事：

1. **按消息身份合并**：每页消息带 `message_id`，扩展把它当唯一键取并集，再按 id 排序。所以往上翻、往下翻、重复抓同一页，都只会**累加**，不会覆盖已经拿到的部分。
2. **抓取对话**：一个按钮搞定三种来源——先读浏览器本地缓存（IndexedDB 里有全量），读不到再逐屏向上回溯，最后退回只抓当前屏。

> 为什么 DOM 只抓到一屏也不怕：滚动时的分页请求会被扩展嗅探到，那份数据是带 id 的完整消息；DOM 抓取只是补充。

## 三、导入到 DSH

**方式 0：DSH 设置页（0.6+，推荐）**：把本包作为 DSH 插件安装后（见上），**设置 → 通用 → 数据 → 「导入 DeepSeek 对话」**；拖入/选择扩展导出的 JSON 或官方 `deepseek_data-*.zip`，在弹窗里搜索/勾选/选分支/选工作区后导入。0.3.x 走宿主写入链，**无需重启 DSH**、标题立显；进度条与停止三选项（继续 / 保留并停止 / 停止并丢弃）都在弹窗里。详细交互见下面「设置页与拖拽导入（0.6）」。

**方式 1：TUI / CLI（独立进程）**：导出后回到扩展面板，点 **复制导入命令**，在终端粘贴运行 `dsh-import-tui`。命令只复制 `dsh-import-tui` 一行；TUI 会列出下载目录里的导出文件（含正式支持的官方 ZIP），选序号 → 预览（已导入标记 / 成本估算）→ 搜索筛选 / 输入要导入的对话 → 选分支 → 选工作区 → 确认。

- 导出文件保存在别的目录也没关系：在 TUI 的「选择序号（回车=1），或输入文件路径」提示处直接输入/粘贴完整路径
- 也可以非交互地直接指定文件：`dsh-import 文件名`（更多选项见下面「命令行接口」）
- 还没装命令行工具？先 `npm i -g dsh-deepseek-import`（扩展页脚也有这句提示）
- **Windows 工作区**：仍保留 **`dsh-import.cmd`**，可双击，或把 JSON 拖到它上面；它与 TUI 走同一套导入逻辑

导入时：

- 列出 DSH 里的工作区，选序号决定导入到哪个工作区
- 每个对话重建为一个会话，标题、顺序、正文（含代码块/表格等 Markdown）原样保留
- **附件**（图片、txt、pdf、docx…）：**仅当数据源带附件时**才落盘到 `<工作区>/.dsh-imported/<sessionId>/`，保留原文件名；下载不到时退化成 `[附件未下载：文件名（大小） 原链接]`，由你本机匹配。DeepSeek 的 IndexedDB 缓存副本通常不含附件。0.6 支持 `--text-only`（只导文本，不写附件）；官方 ZIP 里带 `export_path` 的条目也会落盘
- **思考过程**写进同目录的 `thinking.md`（旁挂存档，不进入对话上下文）
- **编辑/重新生成留下的多个版本**：正文只保留当前分支，全部版本写进同目录的 `revisions.md`
- **完整存档**：每个会话都写 `manifest.json`；会话省略了原始内容时另写 `memory.md`（全文/所有版本/其他分支/工具与链接）。不调用模型、不生成摘要
- 改动 `workspace.json` 前自动备份为 `workspace.json.bak-<时间>`
- 所有输出同时写进 `import.log`，窗口一闪而过也能查原因

### 独立 CLI/TUI 重要：先完全退出 DSH，再导入，最后重新打开

侧边栏的「归属哪个工作区」读自 `~/.dsh/storages/workspace.json`。DSH **只在启动时加载它**，之后会把整份状态保存在内存里，并在下次保存任何工作区变化时整份写回。因此 DSH 运行期间从外部直接导入，会出现两个问题：

- DSH 内存里没有刚登记的会话，新会话立刻显示在「未分组」；
- DSH 之后一写回 `workspace.json`，就会把导入器刚写进去的登记抹掉。此时再重启也补不回来，因为磁盘上的登记已经丢了。

所以用**独立 CLI / TUI / `dsh-import.cmd`** 时正确顺序是：**完全退出 DeepSeek Harness（含托盘/后台进程）→ 再运行 `dsh-import-tui` / `dsh-import` / `dsh-import.cmd` → 再启动 DSH**。独立 CLI / TUI 现在会在写入前探测运行中的 DSH，并以 `[host-running]` 拒绝写入；`dsh-session move / workspace-move / delete / repair` 的 `--apply` 同样会被拒绝（先退出 DSH；只读与 dry-run 不受影响）。

**Host 插件 / 设置页（0.6）不同**：在 DSH 0.3.x 上走宿主写入链（`sessionData` / `agents` / `workspaceRegistry`），在进程内直接写会话并挂工作区、生成标题投影，**不需要退出或重启 DSH**；只有 0.2.x 或缺少宿主服务时才回退直写磁盘，此时仍需重启（工具返回消息会提示）。设置页弹窗与 `import_deepseek_chat` 工具都受同一忙槽保护（同一时间只跑一个导入）。

> 进程探测是尽力而为：Windows 桌面端已实测；Linux 读 `/proc`、macOS 读 `ps`，自定义启动方式/重命名进程可能漏检。所以文档仍要求**先完全退出 DSH 再操作**，探测只是兜底。

如果已经显示为「未分组」：先完全退出 DSH。当前版本没有「重新登记单个已有会话」的命令，可把误导入的会话删掉后只重导需要的那条：`dsh-session list` / `dsh-session doctor` 找到会话 id → `dsh-session delete <id> --apply` → 重新导入 → 启动 DSH。也可以（高级）在 DSH 完全退出后手动把该 id 加回 `workspace.json` 对应工作区的 `sessionIds`（先备份）。单纯重启不会恢复已经被覆盖的 `sessionIds`。

### 设置页与拖拽导入（0.6）

- **入口**：DSH 设置 → 通用 → 数据 → **「导入 DeepSeek 对话」**（插件注册在 `settings.general.group.data.item`，order 92，位于官方「导入 DeepSeek 会话」旁）。
- **拖拽**：把本地扩展导出的 `.json`，或官方 `deepseek_data-*.zip`，直接拖到设置行或弹窗的拖放区；也可点击选择文件。拖拽会阻止事件冒泡，不会误触发输入框/会话拖放。
- **检查与挑选**：文件先流式上传到本机 Host 的暂存目录（默认上限 512 MiB，可用插件配置的 `staging` / `maxUploadBytes` 调整；暂存文件在导入结束/TTL/插件卸载时清理），Host 解析后返回会话列表与一次性 token：
  - 搜索框按标题/id 过滤；**全选当前结果**只选当前筛选下尚未导入的对话；**清空选择**；已导入的对话单独标 `已导入`（默认不勾选，手动勾选后会作为新会话再次导入）。
  - 目标工作区下拉（默认当前会话所在工作区）；单条官方 ZIP 会话有多个分支时可选择分支（current / latest / longest / 具体叶子）；可选「只导文本」、保留最近 N 轮、中断输出、允许重复导入等。
  - 估算：显示选中会话的上下文 tokens / 参考费用（启发式；**导入本身不调用模型、不产生费用**；默认 `deepseek-flash` 价目，可在 `import.config.json` 用 `model` / `pricing` 覆盖）。
- **导入**：`POST /api/dsh-deepseek-import/import` 返回 NDJSON：`start` → `progress`（done/total/current）→ `item`（imported/skipped）→ 可选 `stopped` → 唯一 `outcome`。成功后自动 `sessions.refresh()` 并在约 0.7 秒后再刷新一次（等标题投影缓存落盘）。
- **停止**：进度条旁「停止」弹出三选项——**继续导入**（关闭面板继续）、**保留已完成并停止**（等当前会话写完，已完成保留并登记）、**停止并丢弃**（停止并 `detachSession` + `archiveSession` 本次已导入的会话：从工作区移除并归档，会话文件仍在本机，可稍后用离线 `dsh-session delete` 清理；不删预先存在的会话/账本）。关闭弹窗或断开连接等价于 keep。
- **权限**：路由由 DSH 连接层按 owner 限制（非 owner 得到 403）；只在本机 Host 暂存与导入，不上传第三方。

### 配置（CLI / TUI / 扩展共用一套约定）

`import.config.json`（与本文件同目录）：

```json
{ "downloadDir": "D:\\Downloads", "subdir": "dsh-import", "lang": "zh" }
```

| 字段 | 作用 |
|---|---|
| `downloadDir` | 去哪个目录找导出文件（默认读系统真实下载目录） |
| `subdir` | 下载子目录约定：扩展存到 `<下载目录>/<subdir>/`，CLI/TUI 也扫这里 |
| `lang` | `zh` / `en`，影响 TUI 与扩展界面 |
| `autoTrim` | 默认 `true`：超过阈值的长对话自动截断 |
| `autoTrimChars` | 触发阈值，默认 `120000` 字 |
| `autoTrimTurns` | 最多保留轮数，默认 `20` |
| `autoTrimBudget` | 保留部分的字符预算，默认 `60000` 字（从最后一条往前累加到超预算） |
| `maxArchiveBytes` | 官方 ZIP 归档大小上限，默认 `5368709120`（5 GiB；0.6） |
| `maxEntryBytes` | 官方 ZIP 单条目解压后上限，默认 `268435456`（256 MiB；0.6） |
| `model` | 成本估算用的模型名，默认 `deepseek-flash`（仅估算，不调用模型） |
| `pricing` | 可选：覆盖估算价目，如 `{ "models": { "deepseek-flash": { "inputMiss": 2, "inputHit": 0.04, "output": 8 } } }`（CNY / 百万 tokens） |

`--no-auto-trim` 可单次关闭；`--tail N` 显式指定保留轮数。

旁挂文件默认写在 `<工作区>/.dsh-imported/`，可以改位置：`--no-sidecar`（写到 `~/.dsh/import-archive/`）或 `--sidecar-dir <路径>`。

旁挂文件的位置也能在设置里选：勾 **旁挂文件写到 DSH 目录** 就不往工作区写 .dsh-imported（等价于 CLI 的 `--no-sidecar`）。

这四个参数也可以在**扩展的 ⚙ 设置**里改：勾选框控制开关，下面的「高级参数」是默认折叠的，里面是三个数字。扩展会把它们写进导出 JSON 的 `options`，导入时按这个优先级生效：

```
命令行参数  >  导出文件里的 options（扩展设置）  >  import.config.json  >  内置默认值
```

```powershell
node dsh-import.mjs --set-dir "E:\chat"   # 写入配置
node dsh-import.mjs --dir "E:\chat"       # 只本次生效，不改配置
```

扩展侧：面板右上 ⚙ → **保存子目录**（留空=直接存下载目录）。浏览器不允许扩展写任意绝对路径，所以「共享」靠的是这个子目录约定，而不是写死某个盘符。

### 命令行接口（给 AI / 脚本用）

```powershell
node dsh-import.mjs --list                     # 只列工作区
node dsh-import.mjs                            # 自动用下载目录里最新的导出
node dsh-import.mjs 导出.json -w "D:\proj"      # 直接指定工作区（目录不存在的工作区会自动注册）
node dsh-import.mjs 导出.json --dry-run         # 只解析不写盘
node dsh-import.mjs 导出.json --thinking        # 另外把思考塞进正文（默认只写 thinking.md）
node dsh-import.mjs 导出.json --json            # NDJSON：progress 行 + 唯一一行 outcome（见下）
node dsh-import.mjs 导出.json --keep-versions   # 保留编辑前的旧版本（默认只留当前分支）
node dsh-import.mjs 导出.json --keep-interrupted # 保留不完整的中断输出（默认只留编号占位符）
node dsh-import.mjs 导出.json --only "<对话 id>"       # 只导指定对话（逗号分隔可多个）
node dsh-import.mjs 导出.json --from-match "某句话"     # 从匹配到的用户消息开始分支
node dsh-import.mjs 导出.json --from-index 157         # 按消息序号分支
node dsh-import.mjs 导出.json --text-only        # 只导文本：不写附件字节；附件名仍进 memory.md/manifest.json
node dsh-import.mjs 导出.json --dedupe=all       # 允许重复导入（等同 --allow-duplicate；默认 skip）
node dsh-import.mjs "…zip" --pick 1,3 --branch longest -w "D:\proj"  # 官方 ZIP 选分支
node dsh-import.mjs "…zip" --list-sessions      # 列表含分支数 / 已导入标记
node dsh-import.mjs --audit                            # 体检已导入会话（system 头是否完好）
node dsh-import.mjs --repair                           # 批量修掉有隐患的会话
node dsh-import.mjs --doctor                           # 体检：环境 / 工作区 / 会话 / 归属 / 权限
```

> --tail 与 --from-index/--from-match 互斥（一个是取最后 N 轮，一个是从指定位置开始），同时给出会直接报错退出；--from-* 只能用于单个对话。`--branch` 只适用于单个官方 ZIP 会话，且与 `--from-*` 互斥；扩展 JSON 请用 `--from-*` / `--keep-versions`。
>
> **0.6 的 `--json` 是 NDJSON**（破坏性变更；0.5 的行为是最后打印一个格式化 JSON）：stdout 只有 `{type:'progress',phase,done,total,...}` 行
> 与最后**恰好一行** `{type:'outcome',outcome:{ok:true,value}}` / `{ok:false,error:{reason,code,message}}`；人类日志只进 `import.log`。
> 脚本请按行解析并取最后一行 outcome。`--dry-run --json` 输出同样的协议（`value.dryRun=true`、`value.planned`）。
> 非 `--json` 的人类输出保持不变（`--plan` / `--dry-run` 打印计划与估算）。

### 去重 v2、导入记录与完整存档（0.6）

- **导入记录（账本）**：`$DSH_HOME/storages/dsh-deepseek-import/imports.json`（原子写 + `.bak` + 锁；DSH 运行期间由 Host 插件/UI 在进程内写；独立 CLI 需先退出 DSH）。
  记录每个对话 id 的内容指纹、来源（扩展 JSON / 官方 ZIP / 原始）、工作区、会话 id、导入时间与历史；会话被删后旧标记自动失效；
  `.dsh-imported/<sessionId>/manifest.json` 作为账本丢失时的回退标记。
- **默认 `--dedupe=skip`**：
  - 同 id 且内容指纹相同 → **跳过**（`already-imported` / `identical`，报告已有会话 id/工作区）；
  - 同 id 但内容不同 → 按「来源更新时间 → 消息数 → 来源优先级（官方 ZIP > 扩展 JSON > 原始）」选优：
    新候选更优才导入，记 `replaced`（**旧会话不会自动删除**，结果里会提示保留）；已有更优则跳过；
  - `--allow-duplicate` / `--dedupe=all`：即使已导入过也再导入一份（`duplicate-allowed`）；同一批内仍按 id 去重；
  - `--dry-run` 只计算计划/跳过原因，不写账本。
- **存档**：每个导入会话写 `.dsh-imported/<sessionId>/manifest.json`（来源/分支/选项/轮数/指纹/附件/估算/实际写出的文件）。
  当会话省略了原始内容时另写 **`memory.md`**：截断（`--tail`/自动截断）、分支起点（`--from-index/--from-match`）、
  未导入的其他分支、`--keep-versions` 未覆盖的旧版本、默认未内联的思考、`--text-only`/未保存附件、中断输出、超 15 万字符。
  `memory.md` 是全量原文存档（含工具调用/搜索结果/链接/思考/版本/其他分支附录），不调用模型、不生成摘要。
  旧的 `transcript.md` / `thinking.md` / `revisions.md` / `references.md` 规则保持不变。
- **停止三选项**：导入中按 Ctrl+C（TUI / 交互式 CLI）或点弹窗「停止」→ 继续 / 保留已完成并停止 / 停止并丢弃。
  `--json`、非 TTY、Host 连接断开默认 keep。丢弃只回滚本次运行写入的会话与旁挂，不动预先存在的会话、`workspace.json` 与账本。
- **成本估算**：预览/结果里的 tokens 与参考费用仅作上下文成本提示（`--dry-run` 与 `--json` 的 `estimate` 字段）；导入本身不调用模型。
  默认价目见 `estimate.mjs`（`deepseek-flash` / `deepseek-v4-pro`），可用 `import.config.json` 的 `model`、`pricing` 覆盖。

### 从官方导出的 `deepseek_data-*.zip` 里挑会话导入（0.5.0；0.6 增强）

官网「导出数据」给的 ZIP（`manifest.json` + `chat_session_index.json` + `chat_sessions/<id>.json`）可以直接选着导。
DSH 0.3.x 设置页里的官方「导入 DeepSeek 会话」也会读同一个 ZIP（或从账号导入），但一次只按 `updated_at` 取最新 `maxSessions`（默认 1000）条、不能挑；这里把列表列出来让你选：

```powershell
node dsh-import.mjs "D:\Downloads\deepseek_data-xxx.zip" --list-sessions      # 列表：编号 / 标题 / 更新时间 / 消息数 / 分支数 / 已导入标记
node dsh-import.mjs "…zip" --pick 1,3,5 -w "D:\proj"                          # 只导入这三条
node dsh-import.mjs "…zip" --pick all -w "D:\proj"                            # 全部（仍然可以再挑）
node dsh-import.mjs "…zip" --pick 2 --branch longest -w "D:\proj"             # 选该会话的最长分支（默认 current）
```

`--pick` 也认会话 id 或唯一前缀；不给 `--pick` 会在终端把列表列出来让你输编号。
**默认取当前分支**（`current_message_id`；缺失时取 id 最大的叶子）；`--branch current|latest|longest|<序号>|<叶子 id>` 可换分支；
`--list-sessions` 会显示分支数（多分支会话在 TUI/设置页里也能选）。`--pick` 编号与分支序号都从 1 开始；纯数字的 `--branch` 优先按序号解释，要精确指定叶子可用 `--branchLeafId <id>`。

0.6 起：

- **搜索卡片 / 链接映射**：`TOOL_SEARCH` → `web_search`（来源/摘要/日期进卡片 meta）、`TOOL_OPEN` → `web_fetch`（标题 + “导出不含页面正文”说明）、
  `READ_LINK` → Markdown 链接；失败搜索/打开写成错误结果；进行中搜索、无地址打开、空查询、图搜、页内查找、部分读取、TIP 略去。
  默认仍不把思考写进正文（`--thinking` 可内联引用块）；扩展 JSON 路径没有这些工具记录（扩展没有抓取它们），仍只处理 `references` 链接。
- **大包**：ZIP 改为 fd 短句柄按条目读取，不把整包读进内存；默认归档 ≤ 5 GiB、单条目解压后 ≤ 256 MiB（`import.config.json` 的 `maxArchiveBytes` / `maxEntryBytes` 可调）；ZIP64、stored/deflate、CRC、加密/多卷/路径穿越/重复条目等有校验。
- **附件**：官方 ZIP 内带 `export_path` 的条目会落盘；缺失或超过单条目上限记失败并留占位（不中断其它会话）；`--text-only` 完全不读/不写附件字节。
- **TUI** 现在也支持官方 ZIP：列表带分支数/估算，单条多分支时可选分支；已导入标记、搜索 `/关键词`、重复确认、停止三选项同样可用。

### 与官方导入插件怎么选（0.3.x；0.6 更新）

DSH 0.3.x 起，官方插件 `@deepseek-ai/dsh-deepseek-chat-import` 已默认挂在 Web / 桌面 profile 上：**设置 → 通用设置 → 数据管理 → 「导入 DeepSeek 会话」**。它支持两种来源：从 DSH 里已登录的 DeepSeek 账号导入（Host 请求官方导出 → 轮询 → 下载），或上传 `deepseek_data-*.zip`。**官方负责「整包 / 最近 1000 条全量导入」；我们负责「按需抓取 + 从官方 ZIP 里挑 + 分支/附件 + 去重/存档 + 原生设置页与拖拽 + 会话运维」。0.6 起我们在设置页也有入口、也走宿主写入链、也映射搜索/链接卡片，两边更接近，但定位仍互补。**

| 维度 | 官方导入（0.3.x） | 本工具（0.6.0） |
|---|---|---|
| 入口 / 来源 | 设置 → 通用 → 数据；来源：已登录的 DeepSeek 账号，或上传 `deepseek_data-*.zip` | 设置 → 通用 → 数据里的「导入 DeepSeek 对话」+ 拖拽/选择本地 JSON 或官方 ZIP（0.6，0.3.x 走宿主写入链）；另有 `import_deepseek_chat` 工具、`dsh-import-tui` / `dsh-import` / `dsh-import.cmd` |
| 选择粒度 | 不能挑：一次按索引 `updated_at` 取最新 `maxSessions` 个；只能选工作区和来源 | 逐条挑：扩展里勾选；官方 ZIP 可 `--list-sessions` / `--pick`，也可在设置页/TUI 里搜索、看已导入标记、勾选当前结果、选分支；不选 1000 条上限 |
| 数量 / 大包 | 每次最多 `maxSessions`（默认 1000）；ZIP ≤ 5 GiB、单条目解压后 ≤ 256 MiB；磁盘暂存 + 按条读 | 抓取路径无固定条数上限（取决于浏览器缓存与抓取范围）；ZIP 路径无 1000 条上限，**0.6 改为 fd 按条读（不整包进内存）**，同样 5 GiB / 256 MiB 上限且可配 |
| 分支 | 只保留 `current_message_id` 当前链，其他分支丢弃 | 扩展抓取路径保留编辑/重新生成的多版本（`revisions.md`）；官方 ZIP 可在 current / latest / longest / 序号 / 叶子 id 间选择（默认 current），未选分支进 `memory.md` 附录 |
| 非图片附件 | 导出包本身没有字节 → 合成空文件卡片（打不开） | 扩展抓取路径有 data URL 时落盘附件本体；官方 ZIP 若带 `export_path` 字节则落盘，否则只留文件名/大小；`--text-only` 可只导文本 |
| 搜索卡片 / 链接 | ✅ 联网搜索 → `web_search`、打开网页 → `web_fetch`、`READ_LINK` → Markdown 链接 | ✅ 0.6 起官方 ZIP 同样映射 `TOOL_SEARCH` / `TOOL_OPEN` / `READ_LINK`（含卡片 meta）；扩展抓取路径没有工具记录，只把 `references` 改写成链接 |
| 重复导入 | 再导一次会再写一组重复会话（官方明示，不去重） | 同一批内按 id 去重；**0.6 跨次去重 v2**：默认相同内容跳过、内容更新/更全才替换记录（旧会话不自动删），`--allow-duplicate` 可强制再导；账本 + `manifest.json` 回退标记 |
| 标题显示 / 免重启 | ✅ 宿主写入链 + 投影检查点，标题立刻可见 | ✅ 0.6 起设置页与工具走同一宿主写入链（0.3.x），免重启、标题投影即时生成；独立 CLI/TUI 仍需先退出 DSH，重启后可见 |
| 完整存档 / 成本 | 无完整存档；账号导入有等待/复用语义 | 每个会话 `manifest.json` + 按需 `memory.md` 完整存档（不调用模型）；预览显示启发式 tokens/费用参考（导入本身不调用模型） |
| 账号与隐私 | 需 DSH 登录 DeepSeek 账号（或手动导出整包 ZIP 再上传）；整包请求/下载或上传到本地 Host，暂存磁盘 | 不要求 DSH 登录 DeepSeek 账号；扩展只读页面自己的响应、按需抓取并本地导出；ZIP/UI 导入只在本机 Host 暂存与写入，不上传第三方 |
| 会话运维 | 无（只有导入与归档） | `dsh-session` 提供 list / doctor / move / workspace-move（含 `--move-dir` 一条命令迁目录+标题）/ delete / repair；`doctor` 检查缺失路径与失效 `header.cwd` |
| DSH 版本 | 0.2.2-rc.3 引入时默认关闭；0.3.x 起默认挂载 | `engines.dsh: >=0.2.2-rc.3 <0.4.0-0`；原生设置页/宿主写入链需要 0.3.x；0.2.x 回退磁盘写入并提示重启（本机 0.3.0-rc.4 核对） |

**官方仍然更强 / 更省事的地方**

1. **账号导入免手动导出**：在设置页登录账号后点一下就能导入；我们仍要先打开对话抓取，或手动导出 ZIP。
2. **零配置默认**：官方插件随 DSH 0.3.x 默认挂载；我们的设置页入口需要安装本插件（`npm`/本地 bundle）。
3. **整包全量**：如果你就是要「最近 1000 条全搬过来」，官方不用挑、一次搞定。

**我们更强的点**

1. **按需抓取**：打开哪条抓哪条，不用先导出整包，也不要求 DSH 登录 DeepSeek 账号。
2. **官方 ZIP 挑着导**：不受 `maxSessions` 上限与账号导出复用影响；支持搜索、已导入标记、分支选择、`--text-only`。
3. **扩展路径保留分支与附件本体**：编辑/重新生成的多版本进 `revisions.md`，抓取到的附件落盘保留原文件名。
4. **去重与完整存档**：跨次导入默认跳过相同内容，更新/更全时可替换记录；`manifest.json` + `memory.md` 便于回查与迁移。
5. **会话运维**：`dsh-session` 的 list / doctor / move / workspace-move / delete / repair，官方导入插件没有对应能力。

**适用边界**

- 官方账号导入让「免手动导出」的卖点缩水。若已登录 DeepSeek 账号、只想整体搬最近的对话，官方入口更省事；我们的卖点是「无需 DSH 登录 DeepSeek 账号、扩展路径无需整包导出/上传、官方 ZIP 路径可挑着导且不受 1000 上限与导出复用影响、按需选」。
- 官方 ZIP 路径的搜索/链接/附件取决于导出包字段：非图片附件只有 `export_path` 时才带字节，否则只留名/大小；`snippet`/`published_at` 按官方代码映射（官方 README 曾写「不导入 snippet」，以代码为准）。
- 扩展抓取路径的分支与附件取决于数据源：老历史或 IndexedDB 缓存副本可能没有 `references` 与附件（见「已知限制」）。
- 两边可以按会话混用，但**同一会话两边都导会各得到一份**（官方不查重，我们的去重只认自己的账本/清单，不识别官方导入的会话）；建议同一会话固定用一边。
- 我们的原生 UI/宿主写入链基于 DSH 0.3.0-rc.4 源码与实测；0.4.0-alpha 未验证。
- 0.2.x 中官方插件不是默认挂载；0.3.x 起才默认挂在 Web/桌面 profile。

**什么时候用哪个**

- 已经登录 DeepSeek 账号、想把最近的对话整包搬过来 → 用官方设置页入口。
- 不想让 DSH 登录 DeepSeek 账号、想按需抓取（不必先整包导出）或从官方 ZIP 里挑着导、只想导某几条、要选分支/保留编辑版本或附件本体、想去重/存档，或者要迁工作区/删会话/体检 → 用本工具（设置页入口或 CLI/TUI 均可）。
- 设置页里两个入口并排（官方「导入 DeepSeek 会话」+ 我们的「导入 DeepSeek 对话」），可按上面的来源/需求选。

### 中断输出怎么处理

被手动中止的回答，默认在会话里只留一行带编号的占位符：

```
[中断输出 #2：未产生完整正文，思考过程见 thinking.md]
```

- 编号来自 `message_id`，用来证明「这里确实有过一次中断输出」
- 思考照常进 `thinking.md`
- 加 `--keep-interrupted` 才保留原始的不完整正文；正文本来就空的仍然用占位符
- 识别依据：消息的 `status` 不是 `FINISHED`、或 `incomplete_message` 为真、或正文为空；老数据没有 `status` 时只能靠「正文为空」判断

### 从某条消息开始分支

想把会话“截断”在某个位置重新开始，而不是只用最后 N 轮：

```powershell
node dsh-import.mjs 导出.json --from-match "照你的顺序来吧"
node dsh-import.mjs 导出.json --from-index 157
```

- `--from-match` 在**用户消息**里做不区分大小写的全文匹配，命中第一条
- 同一句话被编辑过、出现多次时，TUI 会把它们按时间顺序编号列出来让你选：
  ```
   1  #158  照你的顺序来吧，只要你不忘记清单。…
   2  #160  照你的顺序来吧，只要你不忘记清单。…
  选择序号（回车=1，共 2 条匹配）：
  ```
- 选了分支点就不再自动截断（尊重你的选择），完整原文照样写进 `transcript.md`

### 超长对话别整段导入

一份 227 条、52 万字符的对话大约 25–35 万 tokens，直接导入必然超过上下文窗口。DSH 会自动压缩（`dsh-compaction-basic`），但压缩后只逐字保留约 16% 的近期内容，其余变成摘要——等于白导。

```powershell
node dsh-import.mjs 导出.json --tail 20
```

- 只导入**最后 20 轮**，全文另存 `.dsh-imported/<sessionId>/transcript.md`
- 第一条消息里会附一行说明 + 旁挂文件索引，模型需要早期细节时可以自己 grep 那个文件
- 超过 15 万字符的对话即使不加 `--tail` 也会自动留一份 `transcript.md`

`dsh-import.mjs` 同时是模块，可被引用：

```js
import { runImport, getWorkspaces, listExports, peekExport } from './dsh-import.mjs';
await runImport({ files: ['x.json'], workspacePath: 'D:\\proj', only: ['<对话 id>'] });
```

### 交互界面

```powershell
dsh-import-tui                # 推荐：npm 全局安装后直接运行
dsh-import --tui              # 等价入口
node dsh-import-tui.mjs       # 源码运行（未装全局）
```

菜单流程：选导出文件（带大小/时间，或直接输入文件路径；支持扩展 JSON 与官方 ZIP）→ 预览（条数/字数/思考段数/附件数/分支数/成本估算/已导入标记）→ **明确输入**要导入的对话（`all`、`1,3`、`1-2`；直接回车取消；可先输入 `/关键词` 或 `s:关键词` 过滤，`all` 只作用于当前筛选结果，`/` 清空筛选）→（单条多分支官方 ZIP 选分支；单条 JSON 保留起始消息分支）→ 选工作区（回车=1）→ 确认导入。

- 0.6 新增：`[已导入]` 标记与重复确认（选中含已导入的对话时再问一次；确认后按允许重复导入新建会话）、成本估算、导入中 Ctrl+C 三选项（1=继续 2=保留已完成部分并停止 3=停止并丢弃；非 TTY 默认保留）、结果摘要（跳过/停止/丢弃/附件失败）。
- 工作区序号的默认值仍是 1（回车选中第一个），但对话多选不再有隐式的「回车=全部」。

`dsh-import --tui` 只能单独使用：它不接受 `--dry-run`、`--workspace`、文件路径等其它导入参数（并用会直接报错，避免误以为参数生效）。需要这些参数时请用非交互模式，或先用 `dsh-import-tui` 选好文件。

### 旁挂文件怎么被读到

导入时会在**第一条用户消息末尾**附一行索引：

```
[导入存档（需要时可直接读取）：思考 2 段 → .dsh-imported/<sessionId>/thinking.md；附件 → .dsh-imported/<sessionId>/]
```

0.6 起每个会话还会写 `manifest.json`（导入记录），省略原始内容时再加 `memory.md` 完整存档；索引行会相应出现 `导入记录 → …/manifest.json` / `完整存档 → …/memory.md`。这些文件都在工作区目录内，后续对话里模型可以随时用文件工具按需读取（不会自动塞进上下文）；导入记录也供已导入标记/去重回退使用。

## 常见问题

**复制工作区后 DSH 列表全空？**
DSH 要求 **Session ID 全局唯一**，同一个 ID 出现在两个项目目录会让整个会话列表加载失败（`duplicate JSONL session id`）。`copy-workspace.mjs` 现在会为每条复制出的会话**重新生成 UUID**，并同步改写 header 与事件里的引用。改完先体检再启动：

```powershell
node check-sessions.mjs
```

它会检查重复 ID、目录名与 header.id 是否一致、每帧能否解压、seq 是否连续、workspace.json 与磁盘是否对账。退出码 0 才启动 DSH。

如果已经出了重复，把冲突的项目目录整体移出 `~/.dsh/sessions`（DSH 只扫这一层），再从 workspace.json 移除对应条目，重启即可恢复——原会话文件不会损坏。

**双击 cmd 提示「找不到 Node.js」？**
脚本按这个顺序找：`node-path.txt`（同目录，可手写一行路径）→ PATH → `Program Files\nodejs` → `Program Files (x86)\nodejs` → `%LOCALAPPDATA%\Programs\nodejs` → `%APPDATA%\npm` → 同目录的 `node.exe`。都没命中就装一个 Node 22+，或把 `node.exe` 放到脚本旁边。

**cmd 到底会导入哪个文件？**
不带参数：`~/Downloads` 里**最新**的 `dsh-deepseek-*.json`。也可以把文件（或整个文件夹）拖到 cmd 上，或自己传多个路径。工作区是运行时从 `workspace.json` 列出来让你选序号的。

**测试时要不要删掉 Downloads 里的旧 json？**
不用。脚本只取最新一份，旧的不会混进来。想批量导入就拖多个文件上去，或传一个目录（目录里所有 `.json` 都会被读）。

**双击 cmd，窗口一闪而过什么都没发生？**
旧版本的文件用了 LF 换行，`cmd.exe` 解析失败，脚本根本没执行。现在的版本改用 CRLF，并且无论成败都会停在 `pause`，输出同时写入 `import.log`。如果仍然闪退，直接看 `import.log`。

**导入成功但侧边栏没有？**
- 独立 CLI/TUI：先按上面「独立 CLI/TUI 重要」那段重启；还不行就按「先退出 → 再导入 → 再启动」的顺序来。
- 设置页/工具（0.6，0.3.x）：宿主写入链会立即挂工作区并生成标题投影；若列表还没刷新，等约 1 秒或切换一下工作区/刷新页面。仍是 0.2.x 回退直写时会提示重启。
- 被去重跳过时不会新建会话：看结果里的 `already-imported` 或 TUI「未确认重复导入」；需要强制再导请用 `--allow-duplicate` / `--dedupe=all`，或在设置页/TUI 确认重复导入。

**正文只抓到一小段？**
说明命中的不是完整历史接口。打开 DeepSeek 页面 → 点扩展的 **诊断** → 会导出 `dsh-debug-*.json`（含页面请求的 URL、content-type、非 JSON 响应样本）。把它发给我即可定位真实接口。注意：文件里有会话 id 和 URL，介意可自行打码。

## 已知限制

- **引用与附件取决于数据源**：DeepSeek 的 IndexedDB 缓存副本只保留正文和思考，`references` 表与 `files` 字段通常不在里面。因此 `references.md` 和附件目录**只在数据源带这两类数据时才会生成**，没有生成是正常结果，不是失败。想找回图片只能回原网页另存。
- **独立 CLI/TUI 导入的会话在侧栏可能先显示「未命名」**：独立进程直接写会话日志，没有宿主写入链的 `session/created` 投影检查点；侧栏只读投影缓存，所以标题要打开一次才生成（`session/title` 事件已在日志里）。设置页/工具（0.6，0.3.x）走宿主写入链，标题投影即时生成；`--doctor` 会列出缺标题缓存的会话数量。
- **思考过程旁挂**：写进 `thinking.md`，不进上下文。DSH 的 reasoning 块带 provider 签名，硬塞正文会污染后续请求；想看时直接翻文件，或加 `--thinking` 强制内联。
- **附件不进 DSH 附件库**：DSH 的图片是内容寻址附件（`~/.dsh/attachments/v1/objects/...`），伪造引用有损坏历史的风险；这里改为落盘 + 路径引用，模型可以用工具读。拿不到下载地址时只留文件名与大小。
- **正文完整性**：历史接口 `/api/v0/chat/history_messages` 返回的正文可能偏短；回答生成时的 `/api/v0/chat/completion` 是 `text/event-stream` 补丁流（`THINK` 片段=思考，其余片段=正文），扩展会边读边拼，生成完即写入捕获。所以**新回答**是完整的；很久以前的老回答以历史接口返回的内容为准。
- **扩展抓取路径没有搜索/工具记录**：扩展只保留正文、思考、附件与 `references`（`[reference:N]` 会改写成链接）；DeepSeek 的联网搜索/打开网页记录只在官方 ZIP 里，0.6 起官方 ZIP 路径会映射成 `web_search` / `web_fetch` 卡片与 `READ_LINK` 链接。
- **0.6 的已知边界**：官方 ZIP 只支持 stored/deflate（ZIP64 可读）；加密/多卷/其他压缩方法报 `unreadable-archive`；暂存上传上限默认 512 MiB（可配）；原生弹窗的视觉/拖拽交互基于 DSH 0.3.0-rc.4 源码实现，本机已确认 slot 激活与模块装配但未逐项点击验收；Linux CI 尚未实跑；DSH `0.4.0-alpha` 未验证。
- **停止并丢弃不是永久删除**：Host 没有公开的存盘删除 API，丢弃只把本次已导入会话从工作区移除并归档（侧栏隐藏），会话文件仍在本机；永久删除请离线用 `dsh-session delete <id> --apply`（先退出 DSH）。
- **去重只认自己的账本/清单**：不识别官方导入插件或其他工具写入的会话；账本丢失时靠 `.dsh-imported/*/manifest.json` 回退（0.5 及更早导入的旧会话没有 manifest，不会被标记为已导入）。
- **成本估算只是启发式**：按字符估算 tokens 与默认价目（可配置），不是实际计费；导入本身不调用模型、不产生模型费用。
- **会话格式是 DSH 内部实现**（v4 JSONL + zstd，多帧拼接）。DSH 升级若改格式，本工具需要跟着改；导入前建议确认版本。
- 扩展依赖 DeepSeek 页面自己的接口响应；页面大改版导致捕获不到时，用 **抓取对话** 兜底。

## 四、管理会话：换工作区 / 改工作区路径 / 删除 / 修补

`dsh-session` 是本包的第二个命令。它把会话当成 DSH 实际存储的样子——四份状态——来处理，改就一起改。

```powershell
node dsh-session.mjs list                                   # 看每个工作区登记了哪些会话
node dsh-session.mjs doctor                                 # 只读体检
node dsh-session.mjs move <id> [<id>...] --to "D:\某个工作区"   # 先看计划（默认就是 dry-run）
node dsh-session.mjs move <id> [<id>...] --to "D:\某个工作区" --apply
node dsh-session.mjs workspace-move "D:\旧路径" --to "D:\新路径"  # 改工作区路径
node dsh-session.mjs workspace-move "D:\旧路径" --to "D:\新路径" --move-dir --apply --title "新标题"  # 0.6：复制+迁移+标题一条命令
node dsh-session.mjs delete <id> [<id>...] --apply           # 永久删除（不是归档）
node dsh-session.mjs repair --apply                          # 补 system 头
```

- **默认 dry-run**：不加 `--apply` 不写任何东西；加 `--json` 输出同一份计划，方便脚本用。算不出来的（未登记、目录重复等）按警告列出，不再静默跳过
- **`--to` 认路径、标题或 id**；会话 id 可以用短前缀（`move 228f1ce4 --to 别的`）
- **`move` 同时改四处**：会话日志里的 `cwd`、会话目录所在的项目文件夹、`workspace.json` 的 `sessionIds`、`.dsh-imported/<id>` 里的附件
- **`workspace-move` 默认仍不搬工作区里的文件**——那是你自己的代码。0.6 起可以加 **`--move-dir`**（别名 `--relocate`，必须与 `--apply` 同用；不带 `--apply` 只是 dry-run 复制计划）：在 DSH 完全退出后一次完成「复制到新路径（保留旧目录）→ 迁移状态/会话 → 可选 `--title` → 校验」，**默认保留旧目录**，确认无误后可加 `--remove-old` 让它在校验通过后删除旧目录（只允许与 `--move-dir` 同用）。目标已存在且非空、旧路径是 Junction、目标在旧目录内等情况会拒绝。`cwd` 等于旧路径的会话跟着走，`cwd` 在别处（已经被单独迁走过）的会话跳过并提示
- ⚠️ **不要在 DSH 运行时移走/删除工作区目录**（尤其是当前会话所在的工作区）：DSH 用 `session.header.cwd` 作为「原始项目」回退；旧路径和当前目录同时消失时，下一轮会直接报 `working-directory: directory does not exist: "<旧路径>"; the current working directory ... is also unavailable`，这个会话就无法继续了。保留旧目录（或建 Junction 指向新路径）直到状态切换完成即可避免；若已经移走导致报错：在旧路径建一个指向新路径的 Junction（`New-Item -ItemType Junction -Path "<旧路径>" -Target "<新路径>"`）或恢复一份副本，当前会话就能恢复；随后退出 DSH 完成正式迁移，确认后删掉旧目录/Junction
- 完整流程、校验清单、子会话/缓存/标题说明，以及「已经移走后的救援」，见 **[docs/WORKSPACE-MIGRATION.md](docs/WORKSPACE-MIGRATION.md)**（含 2026-12-27 的真实迁移记录）
- **`delete` 是真删**：会话目录、旁挂文件、投影缓存、`sessionIds` 登记、归档/置顶记录一起清
- **`doctor` 0.6 新增检查**：缺失的工作区路径、`header.cwd` 无效/目录不存在、项目目录名与 `header.cwd` 不一致、会话当前目录（`workspace-root/change`）与 `header.cwd` 错位（worktree 子目录不误报）；`--json` 结果带 `hints`。历史遗留的失效路径会被如实报出并返回非零退出码
- 所有会写 `workspace.json` 的命令都先做 schema 自检，通不过一个字节都不写。运行中的 DSH 下 `--apply` 会以 `host-running` 拒绝写入（先完全退出 DSH；只读与 dry-run 不受影响）。改完重启 DSH 生效（它只在启动时读 `workspace.json`）

旧的 `move-session.mjs` / `remove-session.mjs` / `repair-session.mjs` 仍可用（保持「默认就写盘」的老行为；同样受 `host-running` 保护），但推荐用上面的新命令。

## 回滚

- 删除会话目录：`~/.dsh/sessions/--<工作区>--/session-<uuid>/`
- 恢复列表：用同名的 `workspace.json.bak-*` 覆盖 `workspace.json`
- 单个会话：`node dsh-session.mjs delete <id> --apply`

## 目录结构

```
edge-extension/
  manifest.json      MV3 清单
  merge.js           按 message id / 内容重叠合并多次抓取
  inject.js          主世界：只读嗅探 fetch/XHR 响应
  stream-parser.js   流式补丁协议解析
  content.js         隔离世界：归一化、缓存读取、DOM 兜底
  background.js      存储捕获结果、抓取附件
  popup-selection.js 勾选保持与「复制导入命令」的纯函数 / 命令常量
  popup.html/js/css  选择与导出界面
dsh-import.mjs       导出 JSON / 官方 ZIP → DSH 会话
dsh-import-tui.mjs   交互式导入（npm bin：dsh-import-tui；或 dsh-import --tui）
dsh-import.cmd       Windows 双击 / 拖 JSON 入口
official-export.mjs  官方导出转换门面：分支列表/选择、回复 steps、otherBranches
official-archive.mjs 官方 ZIP 的 fd 流式读取 / 索引 / 列表 / pick（5 GiB / 256 MiB 上限；0.6）
search-links.mjs     官方回复的 TOOL_SEARCH / TOOL_OPEN / READ_LINK → web_search / web_fetch / 链接（0.6 C）
attachment-plan.mjs  两遍附件规划/落盘、--text-only、失败汇总（0.6 F）
import-ledger.mjs    导入账本、指纹、去重 v2、已导入标记回退（0.6 D+）
archive-writer.mjs   manifest.json + memory.md 完整存档渲染（0.6 D+）
estimate.mjs         tokens / 费用启发式估算与价目配置（0.6 D+）
ndjson.mjs           progress / outcome 行协议（0.6 E）
picker-model.mjs     TUI/CLI 共用的挑会话模型（搜索/全选/分支/估算/参数组装）
selection.mjs        TUI 对话多选解析（空回车 = 取消）
host-process.mjs     探测运行中的 DSH（独立写入前保护 workspace.json）
host-import.mjs      Host 写入链、seed 清洗、工作区解析、导入控制器、inspector（0.6 B/E）
host-routes.mjs      /api/dsh-deepseek-import/{inspect,import,stop,state} 精确 Fetch 路由（0.6 E）
staging.mjs          上传暂存、token/TTL/上限/清理（0.6 E）
client.js            设置页「导入 DeepSeek 对话」行 + 弹窗/拖拽/挑会话/进度/停止（0.6 E）
session-core.mjs      会话状态核心（move / workspace-move / delete / repair 的 plan 与 apply）
dsh-session.mjs       会话命令行（list / doctor / move / workspace-move / delete / repair）
doctor.mjs            体检（0.6 增缺失路径 / header.cwd / 项目目录 / 当前目录检查）
docs/WORKSPACE-MIGRATION.md  工作区迁移（--move-dir / Junction 救援 / 真实案例）
```
