# DSH chat migration

English | [中文](README.zh.md)

Capture conversations from **Edge** on `chat.deepseek.com` (one or many), export them as JSON, then rebuild them as resumable **DeepSeek Harness** sessions.

> **Status**: `0.x`, pre-release — data formats and CLI flags may change.
> **Unofficial**: not affiliated with or endorsed by DeepSeek or DeepSeek Harness.
> Licensed [MIT](LICENSE); see [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

```
Edge extension  ──export──▶  dsh-deepseek-*.json  ──dsh-import-tui / dsh-import.cmd──▶  ~/.dsh/sessions + workspace.json
```

## Install

Requires **Node.js 22+** (session compression uses built-in zstd).

```powershell
# from npm
npm i -g dsh-deepseek-import
dsh-import-tui             # interactive importer (recommended for first use; same as dsh-import --tui)
dsh-import --list          # importer
dsh-session list           # session management (move / workspace path / delete / repair)

# or run straight from source
git clone https://github.com/Hungry-M/dsh-deepseek-import.git
cd dsh-deepseek-import
node dsh-import-tui.mjs    # interactive importer
node dsh-import.mjs --list
```

The Edge extension is installed separately (next section) — a browser extension cannot ship inside an npm package. **It is now published on the Edge Add-ons store**, so no developer mode is needed.

> **Chrome**: the extension package is compatible with Chrome (MV3, `minimum_chrome_version` 111, standard `chrome.*` APIs only — no Edge-only interfaces), but it is **not published on the Chrome Web Store**. Chrome users can open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and pick the extracted `edge-extension-0.5.2.zip` (or the repo's `edge-extension/` folder). There is no auto-update in that mode.

### As a DSH plugin (optional)

The same package is also a DSH Host plugin. After installing it you can ask the model to import:

```
dsh plugin --profile web add dsh-deepseek-import
```

Swap `web` for the profile you actually use; on the desktop app, install it from **Settings → Plugins** via the app's own plugin manager.

It registers the `import_deepseek_chat` tool, so a sentence is enough:

> Import `D:\Downloads\dsh-import\dsh-deepseek-20261103.json` into the current workspace

The plugin only handles importing; **the extension still has to be installed separately**. **Note**: the Host plugin still writes to disk directly (it does not use the host write chain yet) and runs inside the live DSH process, so it writes `workspace.json` while DSH is running. After importing, **quit and restart DSH as soon as possible**, and avoid further workspace changes before that — a running DSH can overwrite the new registration with its in-memory state, leaving sessions under "Ungrouped". For the most reliable flow, quit DSH first and import with `dsh-import-tui`. The 0.6 plan adds a host write chain (no restart, immediate titles).

## 1. Install the extension (once)

**From the store (recommended)**

1. Open [DSH Chat Migration on Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/klboneoglpkdhefejpnhbkjbjpiklfmn)
2. Click **Get** and accept the prompt
3. Pin it to the toolbar (optional, but easier to find when capturing)

The store build updates on its own.

**From source (development and debugging)**

1. Open `edge://extensions/` in Edge
2. Turn on **Developer mode**
3. Click **Load unpacked** and pick the `edge-extension` folder

Both paths run the same code; use the second one when you are changing it.

## 2. Capture a conversation

1. Open any conversation on `chat.deepseek.com` and let it finish loading
2. Open the extension; the conversation appears once it has been captured
3. To capture more, open them one by one — the list accumulates
4. Nothing is ticked by default — tick only what you need → **Export selected**. Automatic refreshes keep your current selection (including an empty one). After exporting, click **Copy import command** in the popup and run `dsh-import-tui` in a terminal.

> If a conversation never shows up, open it and click **Capture chat**. It tries three sources in order: the browser's local cache (IndexedDB), a screen-by-screen backfill, then only the visible screen.

### Capturing very long conversations

DeepSeek loads long conversations page by page. The extension does two things:

1. **Merge by message identity** — each message carries `message_id`; the extension unions them by id, so scrolling up or capturing twice only ever *adds* messages, never overwrites what was already captured.
2. **Capture chat** reads `deepseek-chat / history-message` straight from IndexedDB first. For most conversations that is the whole history in one read, with no scrolling at all.

## 3. Import into DSH

**Recommended flow**: after exporting, go back to the extension popup, click **Copy import command**, and run `dsh-import-tui` in a terminal. The button copies just that one command; the TUI lists the exports in your download folder, then preview → choose conversations → pick a workspace → confirm.

- Saved the export somewhere else? Type or paste the full path at the TUI's `Index (Enter=1), a file path, or s=settings:` prompt
- Non-interactive alternative: `dsh-import <file>` (more flags under "CLI (for AI / scripts)" below)
- No command-line tool installed yet? Run `npm i -g dsh-deepseek-import` first (the extension footer says the same)
- **Windows workspace**: **`dsh-import.cmd`** is still there — double-click it or drop JSON files onto it; it runs the same import core

On import:

- Lists your DSH workspaces; pick one by number
- Each conversation becomes one session: title, order and body (including code blocks and tables) are preserved
- **Attachments** (images, txt, pdf, docx…): saved under `<workspace>/.dsh-imported/<sessionId>/` with their original names **only when the data source carries them**; anything that cannot be downloaded degrades to `[附件未下载：name (size) 原链接]`. DeepSeek's IndexedDB cache copy usually carries no attachments
- **Thinking** goes to `thinking.md` in the same folder (never injected into the context)
- **Edited / regenerated versions**: only the selected branch stays in the body, all versions go to `revisions.md`
- **Interrupted outputs** keep only a numbered placeholder (`[中断输出 #27：未产生完整正文…]`); add `--keep-interrupted` to keep the partial text
- `workspace.json` is backed up before it is modified
- Everything is mirrored to `import.log`

### Important: quit DSH first, import, then reopen

The sidebar's workspace membership comes from `~/.dsh/storages/workspace.json`. DSH **only reads it at startup**, then keeps the whole state in memory and rewrites the entire file on its next workspace save. Importing from outside while DSH is running therefore has two consequences:

- DSH does not know about the freshly registered sessions, so they immediately appear under **Ungrouped**;
- the next time DSH writes `workspace.json`, it overwrites the importer's new membership entries with its stale in-memory copy. Restarting afterwards cannot bring them back because the disk state has already lost them.

Use this order: **quit DeepSeek Harness completely (including tray/background processes) → run `dsh-import-tui` / `dsh-import` / `dsh-import.cmd` → start DSH**. The standalone CLI / TUI now probes for a running DSH and refuses to write with `[host-running]`; `--apply` for `dsh-session move / workspace-move / delete / repair` is refused the same way (read-only commands and dry-runs are not affected). The in-process Host plugin does no standalone probe and still writes directly to disk — quit and restart DSH promptly after using it (see "As a DSH plugin").

> Process detection is best-effort: verified on the Windows desktop app; Linux reads `/proc` and macOS reads `ps`, so custom launchers or renamed processes may slip through. Always quit DSH first — the probe is only a safety net.

Already showing under **Ungrouped**? Quit DSH completely. There is currently no command to re-register a single existing session, so delete the accidental ones and re-import only what you need: find the id with `dsh-session list` / `dsh-session doctor` → `dsh-session delete <id> --apply` → import again → start DSH. Advanced alternative: with DSH fully quit, add the id back to the workspace's `sessionIds` in `workspace.json` (back it up first). A plain restart does not restore membership that was already overwritten.

### Configuration (shared by CLI / TUI / extension)

`import.config.json`, next to this file:

```json
{ "downloadDir": "D:\\Downloads", "subdir": "dsh-import", "lang": "zh" }
```

| Key | Meaning |
|---|---|
| `downloadDir` | Where to look for exports (defaults to the real system download folder) |
| `subdir` | Subfolder convention: the extension saves to `<downloadDir>/<subdir>/`, the importer scans it too |
| `lang` | `zh` / `en`, affects the TUI and the extension UI |
| `autoTrim` | Default `true`: auto-trim conversations above the threshold |
| `autoTrimChars` | Trigger threshold, default `120000` chars |
| `autoTrimTurns` | Max turns kept, default `20` |
| `autoTrimBudget` | Char budget for the kept part, default `60000` (walks backwards from the end) |

The same four auto-trim values live in the extension's ⚙ settings (checkbox + a collapsed "Advanced" section). They travel inside the export's `options`, and the importer resolves them in this order:

```
CLI flags  >  export options (extension settings)  >  import.config.json  >  built-in defaults
```

Sidecar location is also selectable in the extension (**Write sidecars to DSH home**), which equals `--no-sidecar`.

### CLI (for AI / scripts)

```powershell
node dsh-import.mjs --list                      # list workspaces
node dsh-import.mjs                             # newest export in the download folder
node dsh-import.mjs export.json -w "D:\proj"     # explicit workspace (auto-registers an unknown dir)
node dsh-import.mjs export.json --dry-run        # parse only
node dsh-import.mjs export.json --thinking       # also inline thinking (default: thinking.md only)
node dsh-import.mjs export.json --json           # machine-readable: {ok, workspace, created[]}
node dsh-import.mjs export.json --keep-versions   # keep pre-edit versions (default: current branch only)
node dsh-import.mjs export.json --keep-interrupted # keep partial interrupted output
node dsh-import.mjs export.json --tail 20        # only the last 20 turns
node dsh-import.mjs export.json --no-auto-trim   # disable auto trimming
node dsh-import.mjs export.json --no-sidecar     # sidecars to ~/.dsh/import-archive/
node dsh-import.mjs export.json --sidecar-dir "E:\arch"
```

`dsh-import.mjs` is also a module:

```js
import { runImport, getWorkspaces, listExports, peekExport } from './dsh-import.mjs';
await runImport({ files: ['x.json'], workspacePath: 'D:\\proj', only: ['<conversation id>'] });
```

### Interactive UI

```powershell
dsh-import-tui                # recommended: direct after a global npm install
dsh-import --tui              # equivalent entry point
node dsh-import-tui.mjs       # run from source (no global install)
```

Pick an export (size/time shown, or type a file path) → preview conversations (messages/chars/thinking/attachments) → **type** the conversations to import (`all`, `1,3`, `1-2`; Enter cancels) → (single conversation only) optionally pick a branch point → pick workspace (Enter = 1) → confirm. Enter still picks the first workspace, but the conversation prompt no longer treats Enter as `all`.

`dsh-import --tui` must be used on its own: it does not accept other import arguments such as `--dry-run`, `--workspace` or a file path (using them fails instead of being silently ignored). Use the non-interactive mode for those flags, or pick the file inside `dsh-import-tui`.

### Branching from a specific message

To start a session at a chosen point instead of "the last N turns":

```powershell
node dsh-import.mjs export.json --from-match "some text you typed"
node dsh-import.mjs export.json --from-index 157
```

### Auditing imported sessions

DSH session format v4 requires the first model-visible node to be a `system/message`.
Imports from `0.1.0` predate that fix and would break the moment you kept chatting in them.
`0.1.1` writes the head on import, and this command repairs sessions created earlier:

```powershell
node dsh-import.mjs --audit     # report only
node dsh-import.mjs --repair    # insert/move the head, resequence, drop the projection cache
node dsh-import.mjs --doctor    # environment / workspaces / sessions / ownership / permissions
```

- `--from-match` does a case-insensitive substring match over **user messages**, first hit wins
- If the same text was edited and appears several times, the TUI lists them chronologically and you pick by number
- Choosing a branch point disables auto-trim (your choice wins); the full text still goes to `transcript.md`

### Pick sessions from the official `deepseek_data-*.zip` (0.5.0)

The ZIP from DeepSeek's own "export data" (`manifest.json` + `chat_session_index.json` + `chat_sessions/<id>.json`) can be imported selectively. The official "Import DeepSeek chats" entry on the 0.3.x Settings page also reads the same ZIP (or imports from your account), but it takes only the newest `maxSessions` (default 1000) by `updated_at` and does not let you choose; here the whole list is printed for you to pick:

```powershell
node dsh-import.mjs "D:\Downloads\deepseek_data-xxx.zip" --list-sessions      # number / title / updated / message count
node dsh-import.mjs "…zip" --pick 1,3,5 -w "D:\proj"                          # only these three
node dsh-import.mjs "…zip" --pick all -w "D:\proj"                            # everything
```

`--pick` also accepts session ids or unique id prefixes; without `--pick` the list is printed and you type numbers interactively.
Only the official current branch (`current_message_id`) is kept; text, thinking and attachment names are imported, while search cards / link restoration are not mapped yet (future releases).

> The TUI (`dsh-import-tui`) handles extension-exported JSON only; for an official ZIP, use the CLI flags above (`--list-sessions` / `--pick`) to pick sessions.

### Which one to use: the official importer (0.3.x)

Since DSH 0.3.x, the official plugin `@deepseek-ai/dsh-deepseek-chat-import` is mounted by default in every Web / desktop profile: **Settings → General → Data management → "Import DeepSeek chats"**. It accepts two sources: a DeepSeek account signed in to DSH (the Host requests the official export, polls for it, then downloads it) or an uploaded `deepseek_data-*.zip`. **The official plugin covers "whole-export / latest-1000 bulk import"; this tool covers "capture on demand + pick from the official ZIP + branches/attachments + session maintenance". They are complementary, not substitutes.**

| Aspect | Official importer (0.3.x) | This tool (0.5.x) |
|---|---|---|
| Entry / source | Settings → General → Data management; source: signed-in DeepSeek account or uploaded `deepseek_data-*.zip` | Edge extension captures opened chats into JSON; or pick from the official ZIP; entry points: `dsh-import-tui` / `dsh-import` / `dsh-import.cmd` / the `import_deepseek_chat` tool |
| Selection | Not selectable: newest `maxSessions` by `updated_at`; you only choose the workspace and source | Pick each one: tick in the extension; `--list-sessions` / `--pick` for a ZIP (CLI; the TUI handles extension JSON only) |
| Count limit | Up to `maxSessions` (default 1000, configurable) per import; ZIP ≤ 5 GiB, single entry ≤ 256 MiB decompressed | No fixed count limit for capture (bounded by browser cache / capture scope); no 1000 limit for ZIP, single entry ≤ 256 MiB decompressed |
| Branches | Only the `current_message_id` chain; other branches dropped | Capture path keeps edited/regenerated versions (`revisions.md`); the official ZIP path keeps the current branch only |
| Non-image attachments | No bytes in the export → synthetic empty file cards (cannot open) | Capture path writes real files when they can be fetched; the official ZIP path keeps name/size only |
| Search cards / links | ✅ web search → `web_search`, opened page → `web_fetch`, `READ_LINK` → Markdown links | ❌ plain body text for now (0.6 plans to follow the official mapping) |
| Re-import | Importing again writes another set of duplicate sessions (official known limitation, no dedupe) | Same-run dedupe by conversation id (one conversation across several exports keeps the fullest copy; ZIP index and `--pick` dedupe by id too); **re-importing across runs still creates new sessions** — cross-run dedupe is on the 0.6 list |
| Title / restart | ✅ The write chain records a `session/created` projection checkpoint, so titles appear immediately without restarting | Standalone CLI/TUI: quit DSH first, restart after import; the Host plugin runs in-process but still writes to disk and does not use the host write chain; a title appears after you open the session once |
| Account & privacy | Needs a DeepSeek account signed in to DSH (or a manually exported ZIP upload); the whole export is requested/downloaded or uploaded to the local Host and staged on disk | No DeepSeek account sign-in to DSH required; the extension only reads the page's own responses and exports locally on demand; the ZIP path reads locally and imports only the sessions you pick (nothing is uploaded) |
| DSH version | Introduced in 0.2.2-rc.3 as a disabled experimental plugin; **mounted by default since 0.3.x** (disable with `disabled: true` in `cordis.patch.yml`) | `engines.dsh: >=0.2.2-rc.3 <0.4.0-0` (checked on this machine's 0.3.0-rc.4) |

**Where the official plugin is stronger (three points)**

1. **Search cards and links**: `web_search` / `web_fetch` calls and cards, plus `READ_LINK` as Markdown links, are all restored; we keep plain text for now.
2. **Account import without manual export**: sign in from Settings and click once; we still need you to open the chats and capture them (or export a ZIP manually).
3. **Visible immediately**: the official write chain makes the title appear at once with no restart; our standalone CLI/TUI needs DSH quit before import, and the title returns after opening the session once.

**Where this tool is stronger (five points)**

1. **Capture on demand**: only the chats you open, no whole-export step, and no DeepSeek account signed in to DSH.
2. **Pick from the official ZIP**: no `maxSessions` (default 1000) limit and no effect from account-import export reuse (`reusedExportAt`, which misses newer chats).
3. **Branches and attachment bytes on the capture path**: edited/regenerated versions go to `revisions.md`, captured attachments are saved with their original names (the official ZIP path and the official plugin both keep only the current branch and file names/sizes for attachments).
4. **Same-run dedupe by conversation id**: one conversation appearing in several exports is imported once (the fullest copy), and the ZIP index / `--pick` dedupe by id too; cross-run dedupe (content comparison / source priority) is planned for 0.6.
5. **Session maintenance**: `dsh-session` provides list / doctor / move / workspace-move / delete / repair, which the official import plugin does not.

**Boundaries**

- Account import weakens our "no manual export" pitch. If you have a DeepSeek account signed in to DSH and just want the recent chats moved over as a whole, the official entry is easier; our pitch is "no DeepSeek account signed in to DSH; the capture path needs no whole-export step or upload; the official ZIP can be picked from without the 1000 limit or export-reuse gap".
- The official ZIP path keeps only the `current_message_id` branch and name/size for non-image attachments (the official plugin turns them into empty file cards).
- On the capture path, branches and attachments depend on the data source: old history or IndexedDB cache copies may lack `references` and attachments (see "Known limitations").
- Large archives: the official plugin stages the ZIP on disk and reads entries with yauzl; our ZIP path reads the whole archive into memory (single entry ≤ 256 MiB), so the official path is safer for very large archives.
- In 0.2.x the official plugin was not mounted by default; it is default-mounted in Web/desktop profiles since 0.3.x.

**When to use which**

- Signed in to a DeepSeek account, want recent chats moved en masse, and care about search cards/links and immediate visibility → use the official Settings entry.
- Don't want DSH signed in to a DeepSeek account, want capture on demand (no whole-export step) or to pick from an official ZIP, want only a few chats, need edited branches or attachment bytes, or need to move workspaces / delete sessions / run a health check → use this tool.
- You can mix them per conversation, but **importing the same conversation through both yields two copies** (the official plugin does not dedupe, and we do not dedupe across runs yet).

### How sidecar files are found later

The first user message ends with an index line:

```
[导入存档（需要时可直接读取）：思考 2 段 → .dsh-imported/<sessionId>/thinking.md；附件 → …]
```

Those files sit inside the workspace, so the model can read them on demand with ordinary file tools (nothing is pushed into the context automatically).

## Don't import very long conversations in one piece

A 227-message / 520k-char conversation is roughly 250–350k tokens. DSH compacts automatically (`dsh-compaction-basic`), but after compaction only ~16% of recent history stays verbatim and the rest becomes a summary — the import is effectively wasted.

```powershell
node dsh-import.mjs export.json --tail 20
```

- Only the last 20 turns are imported; the full text goes to `.dsh-imported/<sessionId>/transcript.md`
- The first message carries a note plus the sidecar index, so the model can grep the transcript when it needs old details
- Conversations over 150k chars always get a `transcript.md`, even without `--tail`
- `transcript.md` starts with an index (`#N role chars — first line`), and each section is headed `## #N`, so `grep "## #123"` jumps straight to a message

## FAQ

**Double-clicking the cmd closes instantly?**
Older builds had LF line endings, which `cmd.exe` mis-parses. Current builds use CRLF, always stop at `pause`, and write `import.log`.

**"Node.js not found"?**
Lookup order: `node-path.txt` → PATH → `Program Files\nodejs` → `Program Files (x86)\nodejs` → `%LOCALAPPDATA%\Programs\nodejs` → `%APPDATA%\npm` → `node.exe` next to the script.

**Which file does the cmd import?**
Without arguments: the newest `dsh-deepseek-*.json` in the download folder. You can also drop files/folders onto it.

**Body is only a fragment?**
Open the conversation and click **Capture chat**; then check the "来源" (source) tag in the list.

## Known limitations

- **Citations and attachments depend on the data source**: DeepSeek's IndexedDB cache copy keeps the body and thinking only; the `references` table and `files` field are usually absent. `references.md` and the attachment folder are therefore created **only when the source carries them** — their absence is a normal result, not a failure.
- **Imported sessions show "Untitled" in the sidebar first**: the session list reads only the header and the projection cache — it never opens a cold log just to display a title. A freshly imported session has no cache yet, so the title is blank; **opening it once restores the title permanently**. The `session/title` event is in the log; nothing was lost. `--doctor` reports how many sessions are in this state.

- **Thinking is archived, not inlined**: DSH reasoning blocks carry provider signatures; faking them would poison later requests. Read `thinking.md`, or force inline with `--thinking`.
- **Attachments are not added to DSH's attachment store**: they are written to disk and referenced by path. When no download URL is available only the name and size survive.
- **Web-search citations**: the cache record has no `references` table, so `[reference:N]` markers stay as plain text with no links.
- **Only text and attachments** are migrated: on the capture path, tool calls and search results have no structured records and stay as body text; the official ZIP does contain them, but the ZIP path does not map search cards or links yet (0.6 plans to follow the official mapping).
- **Session format is DSH internals** (v4 JSONL + zstd, multi-frame). A future DSH change may require an update here.
- The extension relies on DeepSeek's own responses; if a redesign breaks capture, use **Capture chat** as the fallback.

## 4. Managing sessions: move / rename workspace / delete / repair

`dsh-session` is the second CLI in this package. It treats a session as what DSH actually stores — four pieces of state — and updates all of them together.

```powershell
node dsh-session.mjs list                                   # sessions per workspace
node dsh-session.mjs doctor                                 # read-only health check
node dsh-session.mjs move <id> [<id>...] --to "D:\other"     # preview (dry-run is the default)
node dsh-session.mjs move <id> [<id>...] --to "D:\other" --apply
node dsh-session.mjs workspace-move "D:\old" --to "D:\new"   # workspace path change
node dsh-session.mjs delete <id> [<id>...] --apply           # permanent, not archive
node dsh-session.mjs repair --apply                          # restore the system head
```

- **Dry-run is the default.** Nothing is written without `--apply`; `--json` prints the same plan machine-readably. The same goes for severity: unregistered or duplicate sessions are reported as warnings instead of being silently skipped.
- **`--to` accepts a workspace path, title, or id**; session ids may be short prefixes (`move 228f1ce4 --to other`).
- **`move` updates four things**: `cwd` in the session log, the project folder holding the session, `sessionIds` in `workspace.json`, and the `.dsh-imported/<id>` folder.
- **`workspace-move` does not move the files inside the workspace** — those are your own files. Safe order: **copy** the repo to the new path and keep the old folder → **quit DSH completely** → `dsh-session workspace-move <old> --to <new> --apply` → reopen DSH and verify → delete the old folder. Sessions whose `cwd` equals the old path follow along; sessions whose `cwd` differs are left alone and reported.
- ⚠️ **Never move or delete a workspace folder while DSH is running** (especially the workspace of the current session): DSH falls back to `session.header.cwd` as the "original project"; if both the old path and the current directory disappear, the next turn fails with `working-directory: directory does not exist: "<old path>"; the current working directory ... is also unavailable` and that session is stuck. Keeping the old folder (or a junction at the old path) until the state switch is done avoids it. If it already happened: create a junction at the old path pointing to the new one (`New-Item -ItemType Junction -Path "<old>" -Target "<new>"`) or restore a copy, so the live session recovers; then quit DSH and finish the migration properly; remove the junction/old folder afterwards.
- Full procedure, verification checklist, notes on subagents / cache / titles, and recovery for an already-moved workspace: **[docs/WORKSPACE-MIGRATION.md](docs/WORKSPACE-MIGRATION.md)** (includes the real 2026-12-27 migration record).
- **`delete` is permanent**: session folders, sidecar files, projection cache, `sessionIds` registration and archive/pin entries are all removed.
- Every command that writes `workspace.json` validates it first and refuses to write a store DSH would reject. While DSH is running, `--apply` is refused with `host-running` (quit DSH first; read-only commands and dry-runs are not affected). Restart DSH afterwards — it only reads `workspace.json` at startup.

`move-session.mjs`, `remove-session.mjs` and `repair-session.mjs` still work as thin wrappers (they apply by default, as before, and are covered by the same `host-running` guard) but the `dsh-session` commands are the supported entry points.

## Rollback

- Delete a session folder: `~/.dsh/sessions/--<workspace>--/session-<uuid>/`
- Restore the list: copy the matching `workspace.json.bak-*` over `workspace.json`
- Single session: `node dsh-session.mjs delete <id> --apply`

## Layout

```
edge-extension/
  manifest.json        MV3 manifest
  merge.js             window merging by message id / overlap
  inject.js            main world: read-only sniffing of fetch/XHR responses
  stream-parser.js     streaming patch protocol parser
  content.js           isolated world: normalize, cache reader, DOM fallback
  background.js        capture storage, attachment fetching
  popup-selection.js   selection retention + the "Copy import command" constant
  popup.html/js/css    selection and export UI
dsh-import.mjs         export JSON / official ZIP → DSH sessions
dsh-import-tui.mjs     interactive importer (npm bin: dsh-import-tui; or dsh-import --tui)
dsh-import.cmd         Windows double-click / drop-JSON entry
official-export.mjs    reads the official deepseek_data-*.zip (v3), current branch only
selection.mjs          TUI conversation selection parser (empty Enter cancels)
host-process.mjs       detects a running DSH before standalone writes
session-core.mjs       session state core (plan/apply for move, workspace-move, delete, repair)
dsh-session.mjs        session CLI (list / doctor / move / workspace-move / delete / repair)
```
