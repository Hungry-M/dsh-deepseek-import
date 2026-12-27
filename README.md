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

The same package is also a DSH Host plugin (**0.6 adds a native Settings entry, drag-drop import and the host write chain**):

```
dsh plugin --profile web add dsh-deepseek-import
```

Swap `web` for the profile you actually use; on the desktop app, install it from **Settings → Plugins** via the plugin manager, or add this repository directory as a local plugin.

Three entry points share one import core and one busy slot:

1. **Settings page (recommended)**: **Settings → General → Data → "Import DeepSeek chats"**. Click to open the dialog, or drop a `.json` / official `deepseek_data-*.zip` onto the row or dialog; search, imported marks, select-all-current, branch/workspace pick, text-only, cost estimate, NDJSON progress and 3-way stop (continue / keep completed & stop / stop & discard).
2. **Tool `import_deepseek_chat`**: ask in a sentence (supports JSON / official ZIP `pick` / `dryRun` / `tail` etc.):

> Import `D:\Downloads\dsh-import\dsh-deepseek-20261103.json` into the current workspace

3. **Standalone CLI / TUI**: still quit DSH first (see "Important" below).

**Since 0.6 (DSH 0.3.x) the write chain is the host API** (`sessionData.create → agents.createFromData → attachSession` + read-back verification + title projection): **no DSH restart is needed**, and the sidebar title is created immediately (cache may lag ~1 s). On 0.2.x or compositions lacking those services, it falls back to the old direct-disk path and tells you to restart. The plugin only imports; **the extension still has to be installed separately**.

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

**Option 0 — DSH Settings page (0.6+, recommended)**: install this package as a DSH plugin (above), then **Settings → General → Data → "Import DeepSeek chats"**; drop/select an extension JSON or official `deepseek_data-*.zip`, search/tick/pick a branch and workspace, then import. On 0.3.x it uses the host write chain: **no DSH restart, titles appear immediately**; progress and the 3-way stop live in the dialog. See "Settings page and drag-drop (0.6)" below.

**Option 1 — TUI / CLI (standalone process)**: after exporting, go back to the extension popup, click **Copy import command**, and run `dsh-import-tui` in a terminal. The button copies just that one command; the TUI lists exports in your download folder (including official ZIPs), then preview (imported marks / cost estimate) → search/filter or choose conversations → pick a branch → pick a workspace → confirm.

- Saved the export somewhere else? Type or paste the full path at the TUI's `Index (Enter=1), a file path, or s=settings:` prompt
- Non-interactive alternative: `dsh-import <file>` (more flags under "CLI (for AI / scripts)" below)
- No command-line tool installed yet? Run `npm i -g dsh-deepseek-import` first (the extension footer says the same)
- **Windows workspace**: **`dsh-import.cmd`** is still there — double-click it or drop JSON files onto it; it runs the same import core

On import:

- Lists your DSH workspaces; pick one by number
- Each conversation becomes one session: title, order and body (including code blocks and tables) are preserved
- **Attachments** (images, txt, pdf, docx…): saved under `<workspace>/.dsh-imported/<sessionId>/` with their original names **only when the data source carries them**; anything that cannot be downloaded degrades to `[附件未下载：name (size) 原链接]`. DeepSeek's IndexedDB cache copy usually carries no attachments
- **0.6**: `--text-only` skips attachments entirely; official ZIP entries with `export_path` bytes are saved; each session gets `manifest.json` and, when original content is omitted, `memory.md` (full archive; no model calls). `--text-only` / missing attachments keep names in `manifest.json`/`memory.md`
- **Thinking** goes to `thinking.md` in the same folder (never injected into the context)
- **Edited / regenerated versions**: only the selected branch stays in the body, all versions go to `revisions.md`
- **Interrupted outputs** keep only a numbered placeholder (`[中断输出 #27：未产生完整正文…]`); add `--keep-interrupted` to keep the partial text
- `workspace.json` is backed up before it is modified
- Everything is mirrored to `import.log`

### Important for standalone CLI/TUI: quit DSH first, import, then reopen

The sidebar's workspace membership comes from `~/.dsh/storages/workspace.json`. DSH **only reads it at startup**, then keeps the whole state in memory and rewrites the entire file on its next workspace save. Importing from outside while DSH is running therefore has two consequences:

- DSH does not know about the freshly registered sessions, so they immediately appear under **Ungrouped**;
- the next time DSH writes `workspace.json`, it overwrites the importer's new membership entries with its stale in-memory copy. Restarting afterwards cannot bring them back because the disk state has already lost them.

Use this order for **standalone CLI / TUI / `dsh-import.cmd`**: **quit DeepSeek Harness completely (including tray/background processes) → run `dsh-import-tui` / `dsh-import` / `dsh-import.cmd` → start DSH**. The standalone CLI / TUI probes for a running DSH and refuses to write with `[host-running]`; `--apply` for `dsh-session move / workspace-move / delete / repair` is refused the same way (read-only commands and dry-runs are not affected).

**The Host plugin / Settings page (0.6) is different**: on DSH 0.3.x it uses the host write chain (`sessionData` / `agents` / `workspaceRegistry`) inside the process, stores sessions, attaches them to the workspace and writes the title projection — **no quit or restart needed**. Only on 0.2.x or when host services are missing does it fall back to direct disk writes and ask for a restart (the tool message says so). The Settings dialog and the `import_deepseek_chat` tool share one busy slot (one import at a time).

> Process detection is best-effort: verified on the Windows desktop app; Linux reads `/proc` and macOS reads `ps`, so custom launchers or renamed processes may slip through. Always quit DSH first — the probe is only a safety net.

Already showing under **Ungrouped**? Quit DSH completely. There is currently no command to re-register a single existing session, so delete the accidental ones and re-import only what you need: find the id with `dsh-session list` / `dsh-session doctor` → `dsh-session delete <id> --apply` → import again → start DSH. Advanced alternative: with DSH fully quit, add the id back to the workspace's `sessionIds` in `workspace.json` (back it up first). A plain restart does not restore membership that was already overwritten.

### Settings page and drag-drop (0.6)

- **Entry**: DSH Settings → General → Data → **"Import DeepSeek chats"** (slot `settings.general.group.data.item`, order 92, next to the official "Import DeepSeek chats" row).
- **Drag-drop**: drop an extension-exported `.json` or an official `deepseek_data-*.zip` onto the row or the dialog drop zone; or click to choose a file. Drag events stop propagation so the composer/session drag targets are not triggered.
- **Inspect & pick**: the file is streamed to the local Host staging directory (default 512 MiB upload cap, configurable via plugin `staging` / `maxUploadBytes`; staged files are removed at the end / TTL / plugin unload). The Host parses it and returns session rows plus a one-time token:
  - search by title/id; **select all current results** only selects non-imported rows under the current filter; **clear selection**; imported rows carry an `Imported` badge (unselected by default; tick one manually to import it again as a new session).
  - target workspace picker (defaults to the current session's workspace); branch picker for a single official ZIP row with multiple branches (current / latest / longest / leaf); options: text-only, last N turns, keep interrupted, allow duplicate.
  - estimate: heuristic context tokens / reference cost for the selected rows (**importing itself calls no model and costs nothing**; default `deepseek-flash` prices, override with `model` / `pricing` in `import.config.json`).
- **Import**: `POST /api/dsh-deepseek-import/import` streams NDJSON: `start` → `progress` (done/total/current) → `item` (imported/skipped) → optional `stopped` → exactly one `outcome`. On success it calls `sessions.refresh()` and schedules another refresh (~0.7 s) to pick up the title projection cache.
- **Stop**: the Stop button opens three choices — **continue**, **keep completed & stop** (wait for the current conversation, keep and register completed ones), **stop & discard** (detach + archive sessions created by this run: removed from the workspace and archived; session files remain on disk and can be deleted later with offline `dsh-session delete`; never deletes pre-existing sessions or the ledger). Closing the dialog / disconnecting behaves as keep.
- **Auth**: routes are owner-only via DSH's connection layer (non-owner gets 403); staging and import happen on the local Host only.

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
| `maxArchiveBytes` | Official ZIP archive cap, default `5368709120` (5 GiB; 0.6) |
| `maxEntryBytes` | Max decompressed size per ZIP entry, default `268435456` (256 MiB; 0.6) |
| `model` | Model name used only for the cost estimate; default `deepseek-flash` (never calls a model) |
| `pricing` | Optional estimate price override, e.g. `{ "models": { "deepseek-flash": { "inputMiss": 2, "inputHit": 0.04, "output": 8 } } }` (CNY / million tokens) |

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
node dsh-import.mjs export.json --json           # NDJSON: progress lines + exactly one outcome line (see below)
node dsh-import.mjs export.json --keep-versions   # keep pre-edit versions (default: current branch only)
node dsh-import.mjs export.json --keep-interrupted # keep partial interrupted output
node dsh-import.mjs export.json --tail 20        # only the last 20 turns
node dsh-import.mjs export.json --no-auto-trim   # disable auto trimming
node dsh-import.mjs export.json --no-sidecar     # sidecars to ~/.dsh/import-archive/
node dsh-import.mjs export.json --sidecar-dir "E:\arch"
node dsh-import.mjs export.json --text-only      # text only: no attachment bytes; names still in memory.md/manifest.json
node dsh-import.mjs export.json --dedupe=all     # allow duplicate imports (same as --allow-duplicate; default skip)
node dsh-import.mjs "…zip" --pick 1,3 --branch longest -w "D:\proj"  # official ZIP branch pick
node dsh-import.mjs "…zip" --list-sessions      # rows include branch count / imported marks
```

**`--json` is NDJSON since 0.6** (breaking; 0.5 printed one pretty JSON at the end): stdout contains only `{type:'progress',phase,done,total,...}` lines plus **exactly one** final `{type:'outcome',outcome:{ok:true,value}}` / `{ok:false,error:{reason,code,message}}`; human logs go to `import.log`. Scripts should parse line by line and read the last outcome. `--dry-run --json` uses the same protocol (`value.dryRun=true`, `value.planned`). Non-`--json` human output is unchanged.

### Dedupe v2, import ledger and full archives (0.6)

- **Ledger**: `$DSH_HOME/storages/dsh-deepseek-import/imports.json` (atomic write + `.bak` + lock; written in-process by the Host plugin/UI; standalone CLI needs DSH quit first). It stores each conversation id's content fingerprint, source (extension JSON / official ZIP / raw), workspace, session id, importedAt and history; marks go stale automatically when the session directory is gone. `.dsh-imported/<sessionId>/manifest.json` acts as a fallback when the ledger is lost.
- **Default `--dedupe=skip`**: same id + identical content fingerprint → **skip** (`already-imported` / `identical`, reports the existing session id/workspace); same id with different content → compare by source update time → message count → source rank (official ZIP > extension JSON > raw); a better incoming candidate is imported and recorded as `replaced` (**the old session is never auto-deleted**), an equal/worse incoming one is skipped; `--allow-duplicate` / `--dedupe=all` forces a copy (`duplicate-allowed`). Same-run dedupe by id is unchanged; `--dry-run` only plans and writes nothing.
- **Archives**: every imported session gets `.dsh-imported/<sessionId>/manifest.json` (source, branch, options, turns, fingerprints, attachments, estimate, files actually written). When the session omits any original content — trim (`--tail`/auto-trim), branch start (`--from-index/--from-match`), unselected branches, versions not kept, non-inlined thinking, `--text-only`/unsaved attachments, interrupted output, or > 150k chars — it also gets **`memory.md`**: the full original archive (tool calls, search results, links, thinking, all versions, other-branches appendix), without calling a model. The older `transcript.md` / `thinking.md` / `revisions.md` / `references.md` rules are unchanged.
- **Stop three ways**: Ctrl+C during import (TUI / interactive CLI) or the dialog's Stop button → continue / keep completed & stop / stop & discard. `--json`, non-TTY and Host disconnects default to keep. Discard rolls back only sessions/sidecars created by this run; pre-existing sessions, `workspace.json` and the ledger stay untouched.
- **Cost estimate**: tokens/reference cost shown in previews and outcomes (`estimate` in `--dry-run --json`) are heuristic context-cost hints only; importing calls no model. Default prices live in `estimate.mjs` (`deepseek-flash` / `deepseek-v4-pro`); override via `model` / `pricing` in `import.config.json`.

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

Pick an export (size/time shown, or type a file path; extension JSON and official ZIP both supported) → preview (messages/chars/thinking/attachments/branches/estimate/imported marks) → **type** the conversations to import (`all`, `1,3`, `1-2`; Enter cancels; `/keyword` or `s:keyword` filters, `all` acts on the filtered list, `/` clears the filter) → (branch picker for a single multi-branch official ZIP; start-point prompt for a single JSON) → pick workspace (Enter = 1) → confirm.

- 0.6 adds: `[imported]` marks and a duplicate confirmation when imported conversations are selected (confirmed → `allowDuplicate`), cost estimates, Ctrl+C 3-way stop (1 continue, 2 keep completed & stop, 3 stop & discard; non-TTY defaults to keep) and an outcome summary (skipped/stopped/discarded/attachment failures).
- Enter still picks the first workspace, but the conversation prompt no longer treats Enter as `all`.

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

### Pick sessions from the official `deepseek_data-*.zip` (0.5.0; enhanced in 0.6)

The ZIP from DeepSeek's own "export data" (`manifest.json` + `chat_session_index.json` + `chat_sessions/<id>.json`) can be imported selectively. The official "Import DeepSeek chats" entry on the 0.3.x Settings page also reads the same ZIP (or imports from your account), but it takes only the newest `maxSessions` (default 1000) by `updated_at` and does not let you choose; here the whole list is printed for you to pick:

```powershell
node dsh-import.mjs "D:\Downloads\deepseek_data-xxx.zip" --list-sessions      # number / title / updated / message count / branches / imported marks
node dsh-import.mjs "…zip" --pick 1,3,5 -w "D:\proj"                          # only these three
node dsh-import.mjs "…zip" --pick all -w "D:\proj"                            # everything
node dsh-import.mjs "…zip" --pick 2 --branch longest -w "D:\proj"             # pick the longest branch (default: current)
```

`--pick` also accepts session ids or unique id prefixes; without `--pick` the list is printed and you type numbers interactively.
**Default: the current branch** (`current_message_id`; fallback: highest-id leaf); `--branch current|latest|longest|<ordinal>|<leaf id>` selects another branch (shown in `--list-sessions` and selectable in TUI / Settings). `--pick` numbers and branch ordinals are 1-based; a purely numeric `--branch` is tried as an ordinal first — use `--branchLeafId <id>` for an exact leaf id.

Since 0.6:

- **Search cards / links**: `TOOL_SEARCH` → `web_search` (sources / snippets / dates in the card meta), `TOOL_OPEN` → `web_fetch` (title + "page body not in export" notice), `READ_LINK` → Markdown links; failed searches/opens become error results; in-progress searches, URL-less opens, empty queries, image search, page find, partial reads and TIP are skipped. Thinking is still not inlined by default (`--thinking` adds quoted blocks); the capture path has no such tool records and only rewrites `references` links.
- **Large archives**: the ZIP is read entry by entry via short-lived fds (no whole-file load); default archive ≤ 5 GiB, entry ≤ 256 MiB decompressed (`maxArchiveBytes` / `maxEntryBytes` in `import.config.json`); ZIP64, stored/deflate, CRC, encryption/multi-disk/path-traversal/duplicate entries are validated.
- **Attachments**: official entries with `export_path` bytes are saved; missing or oversized entries become failed + placeholder without aborting other conversations; `--text-only` never reads or writes attachment bytes.
- **TUI** now handles official ZIPs too: branch counts / estimates in the list, branch picker for a single multi-branch ZIP, imported marks, `/keyword` search, duplicate confirmation and 3-way stop.

### Which one to use: the official importer (0.3.x; updated for 0.6)

Since DSH 0.3.x, the official plugin `@deepseek-ai/dsh-deepseek-chat-import` is mounted by default in every Web / desktop profile: **Settings → General → Data management → "Import DeepSeek chats"**. It accepts a DeepSeek account signed in to DSH (Host requests the official export, polls, downloads) or an uploaded `deepseek_data-*.zip`. **The official plugin covers "whole-export / latest-1000 bulk import"; this tool covers "capture on demand + pick from the official ZIP + branches/attachments + dedupe/archives + a native Settings entry with drag-drop + session maintenance". Since 0.6 we also have a Settings entry, the host write chain and search/link cards; the two are closer, but still complementary.**

| Aspect | Official importer (0.3.x) | This tool (0.6.0) |
|---|---|---|
| Entry / source | Settings → General → Data management; source: signed-in DeepSeek account or uploaded `deepseek_data-*.zip` | **"Import DeepSeek chats" row in Settings → General → Data** with drag-drop / file pick for local JSON or official ZIP (0.6; host write chain on 0.3.x); plus the `import_deepseek_chat` tool, `dsh-import-tui` / `dsh-import` / `dsh-import.cmd` |
| Selection | Not selectable: newest `maxSessions` by `updated_at`; only workspace and source | Pick each one: tick in the extension; `--list-sessions` / `--pick` for a ZIP; or search / imported marks / select-all-current / branch picker in Settings or TUI; no 1000 limit |
| Count / large archives | Up to `maxSessions` (default 1000); ZIP ≤ 5 GiB, single entry ≤ 256 MiB decompressed; staged on disk, read entry by entry | No fixed count limit for capture; no 1000 limit for ZIP; **0.6 reads the ZIP entry by entry via short-lived fds (no whole-file load)**, same 5 GiB / 256 MiB caps (configurable) |
| Branches | Only the `current_message_id` chain; other branches dropped | Capture path keeps edited/regenerated versions (`revisions.md`); official ZIP can pick current / latest / longest / ordinal / leaf id (default current); unselected branches go to the `memory.md` appendix |
| Non-image attachments | No bytes in the export → synthetic empty file cards (cannot open) | Capture path writes real files when a data URL exists; official ZIP saves bytes when `export_path` is present, else name/size only; `--text-only` skips attachments |
| Search cards / links | ✅ web search → `web_search`, opened page → `web_fetch`, `READ_LINK` → Markdown links | ✅ 0.6 maps the same in the official ZIP path (including card meta); the capture path has no tool records and only rewrites `references` into links |
| Re-import | Importing again writes another set of duplicate sessions (official known limitation) | Same-run dedupe by id; **0.6 cross-run dedupe v2**: identical content skipped, newer/more complete replaces the ledger record (old session is never auto-deleted); `--allow-duplicate` forces a new copy; ledger + `manifest.json` fallback marks |
| Title / restart | ✅ Host write chain + projection checkpoint; titles appear immediately | ✅ 0.6 Settings entry and tool use the same host write chain (0.3.x): no restart, title projection created immediately; standalone CLI/TUI still requires quitting DSH first |
| Archives / cost | No full archive; account import has wait/reuse semantics | `manifest.json` always + `memory.md` when the session omits original content (no model calls); heuristic token/cost preview in pickers (import itself calls no model) |
| Account & privacy | Needs a DeepSeek account signed in to DSH (or manual ZIP export); whole export requested/downloaded or uploaded to the local Host and staged on disk | No DeepSeek account sign-in to DSH; the extension only reads the page's own responses and exports locally on demand; ZIP/UI imports stay local (Host staging + disk only, no third-party upload) |
| Session maintenance | None beyond import/archive | `dsh-session`: list / doctor / move / workspace-move (including `--move-dir` one-command copy + state + title) / delete / repair; `doctor` checks missing paths and stale `header.cwd` |
| DSH version | Introduced in 0.2.2-rc.3 as a disabled experiment; **mounted by default since 0.3.x** | `engines.dsh: >=0.2.2-rc.3 <0.4.0-0`; the native Settings UI / host write chain need 0.3.x; 0.2.x falls back to disk writes with a restart notice (checked on 0.3.0-rc.4) |

**Where the official plugin is still stronger / easier**

1. **Account import without manual export**: sign in from Settings and click once; we still need you to capture chats (or export a ZIP manually).
2. **Zero-config default**: the official plugin ships mounted in 0.3.x; our Settings row needs this plugin installed.
3. **Whole-export bulk import**: if you just want the latest 1000 chats moved over, official needs no picking.

**Where this tool is stronger**

1. **Capture on demand**: only the chats you open, no whole-export step, no DeepSeek account signed in to DSH.
2. **Pick from the official ZIP**: no `maxSessions` limit or export-reuse gap; search, imported marks, branch selection and `--text-only` are available.
3. **Branches and attachment bytes on the capture path**: edited/regenerated versions go to `revisions.md`; captured attachments are saved with original names.
4. **Dedupe and full archives**: identical re-imports are skipped by default, newer/more complete content can replace the record; `manifest.json` + `memory.md` make audits and migrations easier.
5. **Session maintenance**: `dsh-session` list / doctor / move / workspace-move / delete / repair, which the official import plugin lacks.

**Boundaries**

- Account import weakens our "no manual export" pitch. If you have a DeepSeek account signed in to DSH and only want recent chats moved over, the official entry is easier; our pitch is "no account sign-in needed; capture on demand; pick from an official ZIP; no 1000 limit or export-reuse gap".
- The official ZIP path depends on export fields: non-image attachments carry bytes only when `export_path` exists; `snippet`/`published_at` are mapped as in the official code (the official README once said snippets are not imported; code wins).
- On the capture path, branches and attachments depend on the data source: old history or IndexedDB cache copies may lack `references` and attachments (see "Known limitations").
- You can mix them per conversation, but **importing the same conversation through both yields two copies** (official does not dedupe; our dedupe only knows our own ledger/manifests, not sessions created by the official importer).
- Our native UI / host write chain are based on DSH 0.3.0-rc.4 source and live checks; 0.4.0-alpha is unverified.
- In 0.2.x the official plugin was not default-mounted; it is default-mounted since 0.3.x.

**When to use which**

- Signed in to a DeepSeek account and want recent chats moved en masse → use the official Settings entry.
- Don't want DSH signed in to a DeepSeek account, want capture on demand, want to pick from an official ZIP, need only a few chats, branch selection, edited versions or attachment bytes, dedupe/archives, or need workspace/session maintenance → use this tool (Settings row or CLI/TUI).
- The two Settings rows sit side by side (official "Import DeepSeek chats" + our "Import DeepSeek chats"), so pick by source/need as above.

### How sidecar files are found later

The first user message ends with an index line:

```
[导入存档（需要时可直接读取）：思考 2 段 → .dsh-imported/<sessionId>/thinking.md；附件 → …]
```

Since 0.6 each session also gets `manifest.json` (import record), plus `memory.md` when original content is omitted; the index line then mentions `导入记录 → …/manifest.json` / `完整存档 → …/memory.md`. Those files sit inside the workspace, so the model can read them on demand with ordinary file tools (nothing is pushed into the context automatically); the manifest also backs imported marks / dedupe fallback.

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
- **Standalone CLI/TUI imports may show "Untitled" in the sidebar first**: a standalone process writes the log directly without the host write chain's `session/created` projection checkpoint; the sidebar reads only the projection cache, so the title is generated once you open the session (`session/title` is already in the log). The Settings page / tool (0.6, 0.3.x) use the host write chain and create the title projection immediately; `--doctor` reports sessions lacking a title cache.

- **Thinking is archived, not inlined**: DSH reasoning blocks carry provider signatures; faking them would poison later requests. Read `thinking.md`, or force inline with `--thinking`.
- **Attachments are not added to DSH's attachment store**: they are written to disk and referenced by path. When no download URL is available only the name and size survive.
- **Web-search citations**: the cache record may have no `references` table; when present, `[reference:N]` is rewritten to a Markdown link and the full list goes to `references.md`.
- **Capture path has no search/tool records**: the extension keeps body, thinking, attachments and `references` only; DeepSeek's web-search / open-page records exist in the official ZIP, and since 0.6 the ZIP path maps them to `web_search` / `web_fetch` cards and `READ_LINK` links.
- **0.6 boundaries**: official ZIP supports stored/deflate only (ZIP64 readable); encrypted / multi-disk / other methods fail with `unreadable-archive`; staging upload cap defaults to 512 MiB (configurable); the native dialog's visuals and drag-drop were implemented from DSH 0.3.0-rc.4 source and the slot is confirmed active on this machine, but the dialog was not clicked through item by item; Linux CI has not been run in this cycle; DSH `0.4.0-alpha` is unverified.
- **Stop & discard is not permanent deletion**: the Host has no public persisted-session delete API, so discard only detaches + archives the sessions created by that run (hidden from the sidebar); files remain on disk. Delete permanently offline with `dsh-session delete <id> --apply` after quitting DSH.
- **Dedupe only knows our own ledger/manifests**: it does not recognise sessions imported by the official plugin or other tools; if the ledger is lost, `.dsh-imported/*/manifest.json` is the fallback (pre-0.6 sessions have no manifest and are not marked).
- **Cost estimate is heuristic**: character-based token estimate and default prices (configurable), not real billing; importing itself calls no model.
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
node dsh-session.mjs workspace-move "D:\old" --to "D:\new" --move-dir --apply --title "New title"  # 0.6: copy + migrate + title in one command
node dsh-session.mjs delete <id> [<id>...] --apply           # permanent, not archive
node dsh-session.mjs repair --apply                          # restore the system head
```

- **Dry-run is the default.** Nothing is written without `--apply`; `--json` prints the same plan machine-readably. The same goes for severity: unregistered or duplicate sessions are reported as warnings instead of being silently skipped.
- **`--to` accepts a workspace path, title, or id**; session ids may be short prefixes (`move 228f1ce4 --to other`).
- **`move` updates four things**: `cwd` in the session log, the project folder holding the session, `sessionIds` in `workspace.json`, and the `.dsh-imported/<id>` folder.
- **`workspace-move` still does not move workspace files by default** — those are your own files. 0.6 adds **`--move-dir`** (alias `--relocate`; only with `--apply`; without `--apply` it prints the copy plan): with DSH fully quit, it copies to the new path (keeping the old folder), migrates state/sessions, optionally sets `--title`, and verifies in one command. The old folder is kept by default; after verifying, add `--remove-old` (only valid with `--move-dir`) to delete it after successful verification. Non-empty targets, a junction at the old path, or a target inside the old folder are refused. Sessions whose `cwd` equals the old path follow along; sessions whose `cwd` differs are left alone and reported.
- ⚠️ **Never move or delete a workspace folder while DSH is running** (especially the workspace of the current session): DSH falls back to `session.header.cwd` as the "original project"; if both the old path and the current directory disappear, the next turn fails with `working-directory: directory does not exist: "<old path>"; the current working directory ... is also unavailable` and that session is stuck. Keeping the old folder (or a junction at the old path) until the state switch is done avoids it. If it already happened: create a junction at the old path pointing to the new one (`New-Item -ItemType Junction -Path "<old>" -Target "<new>"`) or restore a copy, so the live session recovers; then quit DSH and finish the migration properly; remove the junction/old folder afterwards.
- Full procedure, verification checklist, notes on subagents / cache / titles, and recovery for an already-moved workspace: **[docs/WORKSPACE-MIGRATION.md](docs/WORKSPACE-MIGRATION.md)** (includes the real 2026-12-27 migration record).
- **`delete` is permanent**: session folders, sidecar files, projection cache, `sessionIds` registration and archive/pin entries are all removed.
- **`doctor` in 0.6** also checks missing workspace paths, invalid/missing `header.cwd`, project-directory vs `header.cwd` mismatches and sessions whose current directory (`workspace-root/change`) disagrees with `header.cwd` (worktree subdirectories are not flagged); `--json` includes `hints`. Historical bad paths are reported as failures (non-zero exit).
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
official-export.mjs    official export conversion facade: branch list/resolve, reply steps, otherBranches
official-archive.mjs   official ZIP fd streaming reader / index / list / picks (5 GiB / 256 MiB caps; 0.6)
search-links.mjs       TOOL_SEARCH / TOOL_OPEN / READ_LINK → web_search / web_fetch / links (0.6 C)
attachment-plan.mjs    two-pass attachment plan/save, --text-only, failure summary (0.6 F)
import-ledger.mjs      import ledger, fingerprints, dedupe v2, manifest fallback marks (0.6 D+)
archive-writer.mjs     manifest.json + memory.md full-archive renderer (0.6 D+)
estimate.mjs           heuristic token / cost estimate + pricing config (0.6 D+)
ndjson.mjs             progress / outcome line protocol (0.6 E)
picker-model.mjs       shared picker model for TUI/CLI (search/select-all/branch/estimate/args)
host-import.mjs        host write chain, seed prep, workspace resolution, import controller, inspector (0.6 B/E)
host-routes.mjs        /api/dsh-deepseek-import/{inspect,import,stop,state} exact Fetch routes (0.6 E)
staging.mjs            upload staging, token/TTL/caps/cleanup (0.6 E)
client.js              Settings "Import DeepSeek chats" row + dialog/drag-drop/picker/progress/stop (0.6 E)
selection.mjs          TUI conversation selection parser (empty Enter cancels)
host-process.mjs       detects a running DSH before standalone writes
session-core.mjs       session state core (plan/apply for move, workspace-move, delete, repair)
dsh-session.mjs        session CLI (list / doctor / move / workspace-move / delete / repair)
doctor.mjs             health check (0.6 adds missing paths / header.cwd / project dir / current dir checks)
docs/WORKSPACE-MIGRATION.md  workspace relocation (--move-dir / junction rescue / real case)
```
