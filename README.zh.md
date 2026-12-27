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

同一个包也是 DSH 的 Host 插件，装上后可以直接在对话里让模型导入：

```
dsh plugin --profile web add dsh-deepseek-import
```

（把 `web` 换成你实际使用的 profile 名；桌面端可在「设置 → 插件」里通过应用自己的插件管理器安装。）

它会注册工具 `import_deepseek_chat`，之后一句话就行：

> 把 `D:\Downloads\dsh-import\dsh-deepseek-20261103.json` 导入到当前工作区

插件只负责「导入」，**扩展仍需单独加载**。**注意**：Host 插件目前仍是直接写磁盘（还没接宿主写入链），和独立 CLI/TUI 一样会在 DSH 运行期间写入 `workspace.json`；因此导入后请**尽快完全退出并重启 DSH**，重启前不要继续改动工作区（否则新的登记可能被宿主内存里的旧状态覆盖，会话落入「未分组」）。要最稳妥，优先**先完全退出 DSH，再用 `dsh-import-tui` 导入**。0.6 计划接入宿主写入链（免重启、标题立显）。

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

**推荐流程**：导出后回到扩展面板，点 **复制导入命令**，在终端粘贴运行 `dsh-import-tui`。命令只复制 `dsh-import-tui` 一行；TUI 会列出下载目录里的导出文件，选序号 → 预览 → 输入要导入的对话 → 选工作区 → 确认。

- 导出文件保存在别的目录也没关系：在 TUI 的「选择序号（回车=1），或输入文件路径」提示处直接输入/粘贴完整路径
- 也可以非交互地直接指定文件：`dsh-import 文件名`（更多选项见下面「命令行接口」）
- 还没装命令行工具？先 `npm i -g dsh-deepseek-import`（扩展页脚也有这句提示）
- **Windows 工作区**：仍保留 **`dsh-import.cmd`**，可双击，或把 JSON 拖到它上面；它与 TUI 走同一套导入逻辑

导入时：

- 列出 DSH 里的工作区，选序号决定导入到哪个工作区
- 每个对话重建为一个会话，标题、顺序、正文（含代码块/表格等 Markdown）原样保留
- **附件**（图片、txt、pdf、docx…）：**仅当数据源带附件时**才落盘到 `<工作区>/.dsh-imported/<sessionId>/`，保留原文件名；下载不到时退化成 `[附件未下载：文件名（大小） 原链接]`，由你本机匹配。DeepSeek 的 IndexedDB 缓存副本通常不含附件
- **思考过程**写进同目录的 `thinking.md`（旁挂存档，不进入对话上下文）
- **编辑/重新生成留下的多个版本**：正文只保留当前分支，全部版本写进同目录的 `revisions.md`
- 改动 `workspace.json` 前自动备份为 `workspace.json.bak-<时间>`
- 所有输出同时写进 `import.log`，窗口一闪而过也能查原因

### 重要：先完全退出 DSH，再导入，最后重新打开

侧边栏的「归属哪个工作区」读自 `~/.dsh/storages/workspace.json`。DSH **只在启动时加载它**，之后会把整份状态保存在内存里，并在下次保存任何工作区变化时整份写回。因此 DSH 运行期间从外部直接导入，会出现两个问题：

- DSH 内存里没有刚登记的会话，新会话立刻显示在「未分组」；
- DSH 之后一写回 `workspace.json`，就会把导入器刚写进去的登记抹掉。此时再重启也补不回来，因为磁盘上的登记已经丢了。

所以正确顺序是：**完全退出 DeepSeek Harness（含托盘/后台进程）→ 再运行 `dsh-import-tui` / `dsh-import` / `dsh-import.cmd` → 再启动 DSH**。独立 CLI / TUI 现在会在写入前探测运行中的 DSH，并以 `[host-running]` 拒绝写入；`dsh-session move / workspace-move / delete / repair` 的 `--apply` 同样会被拒绝（先退出 DSH；只读与 dry-run 不受影响）。Host 插件在 DSH 进程内，不做独立进程探测，仍直写磁盘——导入后请尽快退出并重启（见「作为 DSH 插件安装」）。

> 进程探测是尽力而为：Windows 桌面端已实测；Linux 读 `/proc`、macOS 读 `ps`，自定义启动方式/重命名进程可能漏检。所以文档仍要求**先完全退出 DSH 再操作**，探测只是兜底。

如果已经显示为「未分组」：先完全退出 DSH。当前版本没有「重新登记单个已有会话」的命令，可把误导入的会话删掉后只重导需要的那条：`dsh-session list` / `dsh-session doctor` 找到会话 id → `dsh-session delete <id> --apply` → 重新导入 → 启动 DSH。也可以（高级）在 DSH 完全退出后手动把该 id 加回 `workspace.json` 对应工作区的 `sessionIds`（先备份）。单纯重启不会恢复已经被覆盖的 `sessionIds`。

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
node dsh-import.mjs 导出.json --json            # 机器可读输出：{ok, workspace, created[]}
node dsh-import.mjs 导出.json --keep-versions   # 保留编辑前的旧版本（默认只留当前分支）
node dsh-import.mjs 导出.json --keep-interrupted # 保留不完整的中断输出（默认只留编号占位符）
node dsh-import.mjs 导出.json --only "<对话 id>"       # 只导指定对话（逗号分隔可多个）
node dsh-import.mjs 导出.json --from-match "某句话"     # 从匹配到的用户消息开始分支
node dsh-import.mjs 导出.json --from-index 157         # 按消息序号分支
node dsh-import.mjs --audit                            # 体检已导入会话（system 头是否完好）
node dsh-import.mjs --repair                           # 批量修掉有隐患的会话
node dsh-import.mjs --doctor                           # 体检：环境 / 工作区 / 会话 / 归属 / 权限
```

> --tail 与 --from-index/--from-match 互斥（一个是取最后 N 轮，一个是从指定位置开始），同时给出会直接报错退出；--from-* 只能用于单个对话。

### 从官方导出的 `deepseek_data-*.zip` 里挑会话导入（0.5.0）

官网「导出数据」给的 ZIP（`manifest.json` + `chat_session_index.json` + `chat_sessions/<id>.json`）可以直接选着导。
DSH 0.3.x 设置页里的官方「导入 DeepSeek 会话」也会读同一个 ZIP（或从账号导入），但一次只按 `updated_at` 取最新 `maxSessions`（默认 1000）条、不能挑；这里把列表列出来让你选：

```powershell
node dsh-import.mjs "D:\Downloads\deepseek_data-xxx.zip" --list-sessions      # 列表：编号 / 标题 / 更新时间 / 消息数
node dsh-import.mjs "…zip" --pick 1,3,5 -w "D:\proj"                          # 只导入这三条
node dsh-import.mjs "…zip" --pick all -w "D:\proj"                            # 全部（仍然可以再挑）
```

`--pick` 也认会话 id 或唯一前缀；不给 `--pick` 会在终端把列表列出来让你输编号。
只保留官网的当前分支（`current_message_id`）；正文、思考、附件文件名会导入，
搜索卡片 / 链接还原还没映射（留给后续版本）。

> TUI（`dsh-import-tui`）只处理扩展导出的 JSON；官方 ZIP 请用上面的 CLI 参数（`--list-sessions` / `--pick`）挑选。

### 与官方导入插件怎么选（0.3.x）

DSH 0.3.x 起，官方插件 `@deepseek-ai/dsh-deepseek-chat-import` 已默认挂在 Web / 桌面 profile 上：**设置 → 通用设置 → 数据管理 → 「导入 DeepSeek 会话」**。它支持两种来源：从 DSH 里已登录的 DeepSeek 账号导入（Host 请求官方导出 → 轮询 → 下载），或上传 `deepseek_data-*.zip`。**官方负责「整包 / 最近 1000 条全量导入」，我们负责「按需抓取 + 从官方 ZIP 里挑 + 分支/附件 + 会话运维」；两者互补，不是替代关系。**

| 维度 | 官方导入（0.3.x） | 本工具（0.5.x） |
|---|---|---|
| 入口 / 来源 | 设置 → 通用设置 → 数据管理；来源：已登录的 DeepSeek 账号，或上传 `deepseek_data-*.zip` | Edge 扩展抓取打开的会话导出 JSON；或从官方 ZIP 里挑；入口：`dsh-import-tui` / `dsh-import` / `dsh-import.cmd` / `import_deepseek_chat` 工具 |
| 选择粒度 | 不能挑：一次按索引 `updated_at` 取最新 `maxSessions` 个；只能选工作区和来源 | 逐条挑：扩展里勾选；ZIP 用 `--list-sessions` / `--pick`（CLI；TUI 只处理扩展 JSON） |
| 数量上限 | 每次最多 `maxSessions`（默认 1000，可配）；ZIP ≤ 5 GiB、单条目解压后 ≤ 256 MiB | 抓取路径无固定条数上限（取决于浏览器缓存与抓取范围）；ZIP 路径无 1000 条上限，单条目解压后 ≤ 256 MiB |
| 分支 | 只保留 `current_message_id` 当前链，其他分支丢弃 | 扩展抓取路径保留编辑/重新生成的多版本（`revisions.md`）；官方 ZIP 路径只取当前分支 |
| 非图片附件 | 导出包本身没有字节 → 合成空文件卡片（打不开） | 扩展抓取路径能拿到时落盘附件本体；官方 ZIP 路径只留文件名与大小 |
| 搜索卡片 / 链接 | ✅ 联网搜索 → `web_search`、打开网页 → `web_fetch`、`READ_LINK` → Markdown 链接 | ❌ 目前只有正文文字（0.6 计划对照官方实现补齐） |
| 重复导入 | 再导一次会再写一组重复会话（官方明示，不去重） | 同一次导入内按对话 id 去重（多份导出含同一对话只导最全的一份；ZIP 索引与 `--pick` 也按 id 去重）；**跨次重复导入仍会新建会话**，跨次去重列入 0.6 待办 |
| 标题显示 / 免重启 | ✅ 写入链带 `session/created` 投影检查点，侧栏标题立刻可见，不用重启 | 独立 CLI/TUI 需先退出 DSH、导入后重启；Host 插件仍在进程内写磁盘，未接宿主写入链；侧栏标题要打开一次才恢复 |
| 账号与隐私 | 需 DSH 登录 DeepSeek 账号（或手动导出整包 ZIP 再上传）；整包请求/下载或上传到本地 Host，暂存磁盘 | 不要求 DSH 登录 DeepSeek 账号；扩展只读页面自己的响应、按需抓取并本地导出；ZIP 路径在本地读取并只导入选中会话（整包读入内存，不上传） |
| DSH 版本 | 0.2.2-rc.3 引入时是默认关闭的实验插件；**0.3.x 起默认挂载**（可在 `cordis.patch.yml` 写 `disabled: true` 关闭） | `engines.dsh: >=0.2.2-rc.3 <0.4.0-0`（本机 0.3.0-rc.4 核对） |

**官方更强的三点（要承认）**

1. **搜索卡片与链接**：`web_search` / `web_fetch` 调用和结果卡片、`READ_LINK` 的 Markdown 链接都已还原；我们目前只有文字。
2. **账号导入免手动导出**：在设置页登录账号后点一下就能导入；我们仍要先打开对话抓取（或手动导出 ZIP）。
3. **写入即显示**：官方走宿主写入链，导入完标题立刻可见、不用重启；我们独立 CLI/TUI 需要退出 DSH 再导入，标题还要打开一次才恢复。

**我们更强的五点**

1. **按需抓取**：打开哪条抓哪条，不用先导出整包，也不要求 DSH 登录 DeepSeek 账号。
2. **官方 ZIP 挑着导**：不受 `maxSessions`（默认 1000）上限，也不受账号导入「复用上次导出」（`reusedExportAt`，缺之后的新会话）影响。
3. **扩展路径保留分支与附件本体**：编辑/重新生成的多版本进 `revisions.md`，抓取到的附件落盘保留原文件名（官方 ZIP 路径与官方插件一样只取当前分支、附件只留名/大小）。
4. **同次导入内按 id 去重**：多份导出含同一对话时只导最全的一份，同一次导入不会为同一对话写两份；跨次重复导入的去重（内容比较 / 来源优先级）排在 0.6。
5. **会话运维**：`dsh-session` 提供 list / doctor / move / workspace-move / delete / repair，官方导入插件没有对应能力。

**适用边界**

- 官方账号导入让「免手动导出」的卖点缩水。若已登录 DeepSeek 账号、只想整体搬最近的对话，官方入口更省事；我们的卖点是「无需 DSH 登录 DeepSeek 账号、扩展路径无需整包导出/上传、官方 ZIP 路径可挑着导且不受 1000 上限与导出复用影响、按需选」。
- 官方 ZIP 路径只保留 `current_message_id` 当前分支，非图片附件只留文件名/大小（官方是空文件卡片）。
- 扩展抓取路径的分支与附件取决于数据源：老历史或 IndexedDB 缓存副本可能没有 `references` 与附件（见「已知限制」）。
- 大包读取：官方先暂存到磁盘再用 yauzl 按条目读；我们的 ZIP 路径目前把整包读进内存（单条上限 256 MiB），超大包官方更稳。
- 0.2.x 中官方插件不是默认挂载；0.3.x 起才默认挂在 Web/桌面 profile。

**什么时候用哪个**

- 已经登录 DeepSeek 账号、想把最近的对话整包搬过来、在意搜索卡片/链接和导入即显示 → 用官方设置页入口。
- 不想让 DSH 登录 DeepSeek 账号、想按需抓取（不必先整包导出）或从官方 ZIP 里挑着导、只想导某几条、要保留编辑分支或附件本体，或者要迁工作区/删会话/体检 → 用本工具。
- 可以按会话混用，但**同一会话两边都导会各得到一份**（官方不查重，我们也不做跨次去重）。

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

菜单流程：选导出文件（带大小/时间，或直接输入文件路径）→ 预览对话（条数/字数/思考段数/附件数）→ **明确输入**要导入的对话（`all`、`1,3`、`1-2`；直接回车取消）→（仅单条对话时）可选分支起点 → 选工作区（回车=1）→ 确认导入。工作区序号的默认值仍是 1（回车选中第一个），但对话多选不再有隐式的「回车=全部」。

`dsh-import --tui` 只能单独使用：它不接受 `--dry-run`、`--workspace`、文件路径等其它导入参数（并用会直接报错，避免误以为参数生效）。需要这些参数时请用非交互模式，或先用 `dsh-import-tui` 选好文件。

### 旁挂文件怎么被读到

导入时会在**第一条用户消息末尾**附一行索引：

```
[导入存档（需要时可直接读取）：思考 2 段 → .dsh-imported/<sessionId>/thinking.md；附件 → .dsh-imported/<sessionId>/]
```

这些文件都在工作区目录内，后续对话里模型可以随时用文件工具按需读取（不会自动塞进上下文）。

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
先按上面「重要」那段重启；还不行就按「先退出 → 再导入 → 再启动」的顺序来。

**正文只抓到一小段？**
说明命中的不是完整历史接口。打开 DeepSeek 页面 → 点扩展的 **诊断** → 会导出 `dsh-debug-*.json`（含页面请求的 URL、content-type、非 JSON 响应样本）。把它发给我即可定位真实接口。注意：文件里有会话 id 和 URL，介意可自行打码。

## 已知限制

- **引用与附件取决于数据源**：DeepSeek 的 IndexedDB 缓存副本只保留正文和思考，`references` 表与 `files` 字段通常不在里面。因此 `references.md` 和附件目录**只在数据源带这两类数据时才会生成**，没有生成是正常结果，不是失败。想找回图片只能回原网页另存。
- **导入的会话在侧栏先显示「未命名」**：DSH 的会话列表只读 header 与投影缓存，不会为了显示标题去打开冷会话的日志。新导入的会话还没有投影缓存，所以标题为空；**打开一次即恢复正常**，之后一直是正常的。这不是导入丢了标题——`session/title` 事件确实写在日志里。`--doctor` 会列出这类会话的数量。

- **思考过程旁挂**：写进 `thinking.md`，不进上下文。DSH 的 reasoning 块带 provider 签名，硬塞正文会污染后续请求；想看时直接翻文件，或加 `--thinking` 强制内联。
- **附件不进 DSH 附件库**：DSH 的图片是内容寻址附件（`~/.dsh/attachments/v1/objects/...`），伪造引用有损坏历史的风险；这里改为落盘 + 路径引用，模型可以用工具读。拿不到下载地址时只留文件名与大小。
- **正文完整性**：历史接口 `/api/v0/chat/history_messages` 返回的正文可能偏短；回答生成时的 `/api/v0/chat/completion` 是 `text/event-stream` 补丁流（`THINK` 片段=思考，其余片段=正文），扩展会边读边拼，生成完即写入捕获。所以**新回答**是完整的；很久以前的老回答以历史接口返回的内容为准。
- **只迁移文本与附件**：扩展抓取路径拿不到 DeepSeek 工具调用、联网搜索的结构化记录，只能作为正文的一部分；官方 ZIP 里虽有这些记录，但当前 ZIP 路径还没映射搜索卡片/链接（0.6 计划对照官方实现补齐）。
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
node dsh-session.mjs delete <id> [<id>...] --apply           # 永久删除（不是归档）
node dsh-session.mjs repair --apply                          # 补 system 头
```

- **默认 dry-run**：不加 `--apply` 不写任何东西；加 `--json` 输出同一份计划，方便脚本用。算不出来的（未登记、目录重复等）按警告列出，不再静默跳过
- **`--to` 认路径、标题或 id**；会话 id 可以用短前缀（`move 228f1ce4 --to 别的`）
- **`move` 同时改四处**：会话日志里的 `cwd`、会话目录所在的项目文件夹、`workspace.json` 的 `sessionIds`、`.dsh-imported/<id>` 里的附件
- **`workspace-move` 不搬工作区里的文件**——那是你自己的代码。安全顺序：先把仓库**复制**到新路径并保留旧目录 → **完全退出 DSH** → `dsh-session workspace-move <旧> --to <新> --apply` → 重开 DSH 确认 → 再删旧目录。`cwd` 等于旧路径的会话跟着走，`cwd` 在别处（已经被单独迁走过）的会话跳过并提示
- ⚠️ **不要在 DSH 运行时移走/删除工作区目录**（尤其是当前会话所在的工作区）：DSH 用 `session.header.cwd` 作为「原始项目」回退；旧路径和当前目录同时消失时，下一轮会直接报 `working-directory: directory does not exist: "<旧路径>"; the current working directory ... is also unavailable`，这个会话就无法继续了。保留旧目录（或建 Junction 指向新路径）直到状态切换完成即可避免；若已经移走导致报错：在旧路径建一个指向新路径的 Junction（`New-Item -ItemType Junction -Path "<旧路径>" -Target "<新路径>"`）或恢复一份副本，当前会话就能恢复；随后退出 DSH 完成正式迁移，确认后删掉旧目录/Junction
- 完整流程、校验清单、子会话/缓存/标题说明，以及「已经移走后的救援」，见 **[docs/WORKSPACE-MIGRATION.md](docs/WORKSPACE-MIGRATION.md)**（含 2026-12-27 的真实迁移记录）
- **`delete` 是真删**：会话目录、旁挂文件、投影缓存、`sessionIds` 登记、归档/置顶记录一起清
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
official-export.mjs  读官方 deepseek_data-*.zip（v3），只取 current_message_id 当前分支
selection.mjs        TUI 对话多选解析（空回车 = 取消）
host-process.mjs     探测运行中的 DSH（独立写入前保护 workspace.json）
session-core.mjs      会话状态核心（move / workspace-move / delete / repair 的 plan 与 apply）
dsh-session.mjs       会话命令行（list / doctor / move / workspace-move / delete / repair）
```
