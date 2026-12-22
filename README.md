# Agent Office

[![CI](https://github.com/alejogaisser/agent-office/actions/workflows/ci.yml/badge.svg)](https://github.com/alejogaisser/agent-office/actions/workflows/ci.yml)

Agent Office is a small Windows 11 desktop app that shows every open Claude Code session as a world of floating voxel islands. The window is the world and nothing else: the main agent is the central, biggest island with an observatory tower, and each real subagent gets its own island, built block by block when it is launched and linked to the agent that launched it by a bridge. It only reads local files and never calls a model. It is not a lightweight app, though: see [Resource use](#resource-use). While its window is visible, recent activity, automatic orbit and ordinary effects use the configured ambient rate (24 frames per second by default). After 15 seconds without input or events, the scene draws once per new step of the 12 Hz world clock, capped by the configured rate. Manual camera movement and inertia follow the monitor refresh rate, and event animations such as island rises and relays target 60 frames per second. With `ambientFps` 0 or Windows animations off ("Show animations in Windows", read as reduced motion), the scene draws on demand. It draws nothing while its window is minimized or hidden.

## Interface

There is no bar, navigation or panel over the world. Only these stay:

- **The world** fills the window. Main's sign shows the session title, how long it has run and the stage («Etapa 3 de 4», or «Sin cerrar · 3 de 4» when the turn ended with the list still open). Each island shows its agent's name, state and time. When Main delegates, the new island rises and its bridge grows from the launching agent; then a glowing packet travels the link, and when an agent returns its result the packet goes back and the destination pulses. A subagent that launches another one is a link between those two islands. Finished islands switch off; the ones past `maxDoneShown` are counted in Main's sign. Clicking an island or its sign opens its card: what the agent does and its model (from its definition in the installed plugin), the skills it called (names only) and its prompt, folded. The prompt is the agent's definition in the plugin, never what Main wrote to it.
- **A corner block** in the pixel font: session time, the active agent and its time, tokens and, when known, Claude's 5-hour window (an estimate, labelled «estimado») and, when Codex left any, its 5-hour and 7-day limits (labelled «observado», never added to Claude's; their reset and sample times are in **Consumo**), the context Main uses (its last message against Claude Code's default auto-compact point, 400k on models with a native 1M window and 200k on the others, as a percentage with a bar; numbers only; the app does not read `/autocompact`, `settings.json` or environment variables, so if you changed the auto-compact window the percentage is still against the default), and the CPU and private RAM of Agent Office and of the Claude and Codex processes, every 2 s while the window is visible. Clicking it opens the **Consumo** layer.
- **A gear** opens **Opciones**; both layers have «Volver» and close with Escape.
- **Edge arrows** (N7): one arrow per active session (working, waiting or paused) at the left and right edges, by start time: the older ones on the left, the newer on the right, up to 3 per side and a «+N» for the rest. Each shows the session name (the registry name or the project, never a prompt) and its state; the arrow of a session that asks for a **permission** blinks (twice a second; it stays still with reduced motion), and so does «+N» when a hidden session asks. Click an arrow, or press **Ctrl+←** / **Ctrl+→**, to go to the nearest session of that side (the arrows alone turn the camera, Shift+arrows pan). The app never changes session by itself; clicking the Windows notice of another session goes to it.
- **The bottom-right bar** keeps only «Pausa» (it appears when a session is paused): it lists the sessions that finished their turn, each with «Dar por terminada». The active sessions are the arrows.
- **The chat** (Story Mode): passing boxes with the agent's face, name and a line that types itself when something happens (a launch, a report, a token milestone, the end of a turn, a question, a limit, an API error, a compaction). The lines are templates filled with real numbers («Coder: Listo, lo entregué. Trabajé 17 m.»); the chat never shows text copied from a transcript, except what already decides a wait (the question, its options, the command). A question or a permission is a dialog that stays until it is decided, with the options of the opt-in control (answer, «Aprobar», «Rechazar»). A small history button opens the full list of lines of the session, which replaces the old timeline.
- «Dar por terminada» hides a paused session until it shows new activity; if it came back to work the chat says «No se pudo dar por terminada: volvió a trabajar.».

**Etapas.** The steps (etapas) of a session come from its transcript, in this order: the desktop app's step list (Main only), then the `TodoWrite` and Task tools, then, when neither exists, the subagents launched, shown as «Etapas (subagentes)». A session with none of these shows no stepper and no percentage. Step text is shown on screen and in `office-dump` only, never in logs, notifications, `usage.log` or `--metrics`.

**Look.** Near-black greys and one red accent that marks only state (working, waiting, the selection, a finished step); there is no green, and every coloured mark has its text next to it. The context bar uses the world's lantern colours (grey, gold, orange), not the red accent. Icons are a vendored subset of [Lucide](https://lucide.dev) under the ISC license (with Feather's MIT notice), kept verbatim in `ui/src/icons/LICENSE-lucide.txt`. The visual direction is ADR 0026 (voxel islands), which replaces ADR 0020 and the no-textures rule of ADR 0018. Decisions behind the data and the chat are ADR 0021 to 0025 and 0027.

## Data access and privacy

- The app is granted read access to your local Claude Code data: `~/.claude/projects/**` (session transcripts, subagent `.jsonl` and `.meta.json` files, and `custom-title.json`) and `~/.claude/sessions/<pid>.json` (the session registry).
- This access is what it needs to build the agent office: which sessions are open, which agents they run, and what each agent is doing.
- The access is read-only. The app never modifies, creates, or deletes anything under `~/.claude`, unless you turn on the opt-in control described in "Opt-in: control from Agent Office" (off by default).
- The app itself makes no network connections (with the control on, it listens on `127.0.0.1` only, see below) and sends none of your data anywhere, and it uses no LLM tokens. (The WebView2 runtime that hosts the page may still make its own background connections; see "Network lockdown".) There is no HTTP client in the app, the page has a strict content security policy, and no Tauri plugins are enabled.
- Opening an island card reads, read-only, `~/.claude/plugins/installed_plugins.json` and the agent `.md` files under each plugin's `installPath`, only inside `~/.claude/plugins` and only when a card is opened. From the calls to `Skill` it keeps only the skill name. None of this goes to logs.
- It never opens `*.key` files (the secrets that sit next to the registry files).
- "Ir a Claude" brings the already-open Claude desktop window to the front using Windows window APIs (it lists top-level windows and activates one). It launches nothing, reads and writes no files and uses no network. If the window cannot be found or Windows refuses, the app shows a notice instead.
- The resource lines of the corner block read the process list: image name, id, parent, start time, CPU time and private memory. Only `claude.exe` and `codex.exe` are counted, besides Agent Office itself. It never reads command lines, paths or environment, and nothing is stored (the debug log carries only numbers). The full process list is read every 10 s (and when the window is shown again); in between only the processes already found are read, so a newly started Claude or Codex can take up to 10 s to appear, while one that exits disappears within 2 s.
- For Codex's limits the app reads, read-only, the `rate_limits` that Codex writes in its rollouts (`sessions/` under `CODEX_HOME`, by default `~/.codex`). It keeps only the percentage, the window, the reset time and the time of the sample, of the general limit, in memory: no plan, credits or names, and none of those values goes to logs. When the app opens it also reads the last 256 KiB of at most 32 rollouts of the last 7 days to find the latest sample. The number is the one Codex left at the time shown, not a live one; after changing Codex account, the previous account's sample can show until a new one arrives or its window resets. Claude has no local source for a weekly limit, so none is shown.
- «Dar por terminada» is remembered in `dismissed.json` in the same folder as the usage log: ids and numbers only (`{"v":1,"sessions":{"<id>":{"at":ms,"mark":ms}}}`, at most 500 entries, 30 days). The chat only shows template lines with real numbers, never transcript text, and none of it goes to logs, notifications or `usage.log`.
- The app reads its config from `%APPDATA%\agent-office\`. It writes the usage log (`usage.log` and `usage.1.log`, see "Usage log") and the optional debug log under `%LOCALAPPDATA%\agent-office\`. With the opt-in control on (see "Opt-in: control from Agent Office") it also writes `control.port` and `control-state.json` there. WebView2 keeps its browser cache under `%LOCALAPPDATA%\dev.agent-office.app\`.

Prompts, file paths, and commands from your sessions are shown on screen only and never put in notifications; the app persists none of them.

### Session history (chat)

The history behind the chat's button shows what happened in the selected session, oldest first: launches, reports, token milestones (50 k, 100 k, 250 k, 500 k, 1 M and then every 1 M counted tokens, per agent), the end of Main's turn, questions, limit hits, API errors and compactions. The core keeps these as small records (ids, roles and numbers, no text; a ring of 200 per session) and sends them live in the delta and on request (`get_story`). They are rebuilt from the same transcripts after a restart. If a transcript is larger than `maxInitialReadBytes` the history is marked partial. `office-dump --story <sessionId>` prints it as JSON.

**Reopening a session.** The desktop app keeps a process alive for each recent session and appends lines without a timestamp when it reopens one. Neither the process nor the file's modification time proves activity: the last sign of life is the newest event with a time (or the mtime only while the last line written has one), so a reopened old session shows as quiet instead of working, and a reopened session with nothing recent is not listed. «Inicio» is the earlier of the registry's start and the first event. A subagent that Claude Code sends to the background by itself (the result says «Async agent launched…» or its meta file says `requestShape: "background"`) keeps working and is not reported as returned. The step list closes when Main's turn ends (its steps stay as they were; the first update of a later turn reopens it) and records when each step started and finished.

### Usage log

- The app writes a small usage log to `%LOCALAPPDATA%\agent-office\usage.log` (and `usage.1.log` once it rotates). It is on by default and is turned off with `"usageLog": false` in the config.
- It stores only the time, the kind of event, session ids, the reason and the number of sessions: when the window gained or lost focus, was minimized or closed, when a notification was shown or clicked, and your intentional actions (opening a card or a marker, opening the «Opciones» view, "Ir a Claude", and, with the opt-in control on, answering a question or approving or rejecting a permission: `act answer|approve|reject` with the session id only), plus one `alert via=toast|panel` line when the limit alert fires (once per 5-hour block; no percentage and no text). It never stores titles, file paths, commands, prompts or any text, and it never leaves your machine.
- It weighs 2 MB at most between the two files (two files of 1 MiB): when `usage.log` is full it becomes `usage.1.log` and the older one is deleted. That is 30 days of marks or more with normal use.
- It lives in the app's own folder, never inside `~/.claude` or the configured `claudeDir`. The environment variable `AGENT_OFFICE_USAGE_DIR` moves it (meant for tests); a folder inside the Claude folder turns the log off.
- Since when there is data: the "Opciones" tab says "Hay marcas desde el DD/MM/AAAA HH:MM" (the time of the oldest line still on disk), and `--metrics` prints it as `usageLogFrom`. Metrics that need the log are only as complete as that date.

### Metrics

`office-dump --metrics --from YYYY-MM-DD --to YYYY-MM-DD [--utc-offset -03:00] [--claude-dir <dir>] [--usage-dir <dir>]` computes the three success metrics offline and prints them as JSON. It reads the transcripts under `<claude dir>/projects` (only sessions whose main transcript changed after the start of the range) and the usage log, and writes nothing. No tokens, no network. The JSON only has dates, numbers and `null`: never titles, paths or texts.

- `--from` and `--to` are local days, both included. `--utc-offset` (`+HH:MM` or `-HH:MM`, default `+00:00`, echoed in the JSON as `utcOffset`) defines the local day, because the core has no time zone: in Argentina use `-03:00`. `--usage-dir` defaults to `AGENT_OFFICE_USAGE_DIR` or `%LOCALAPPDATA%\agent-office`. A bad flag exits with code 2, one line on stderr and nothing on stdout.
- `waits`: how long a session waited for you, from the main transcript only. `question` goes from the `AskUserQuestion` to its answer (or to your next real message); one never answered counts in `open`. `finished` goes from the first end of turn to your next real message; a `<task-notification>` cancels the wait (Main is still working) and `isMeta` or compact summaries are ignored. A `finished` wait longer than 4 hours (`finishedMaxMinutes`'s default; the command does not read `config.json`) is not in the P75 and counts in `expired`. A wait counts if it starts inside the range. Each kind gives `count`, `p75Ms` (nearest rank, `ceil(0.75 n)`) and `over5MinPct` (waits longer than 5 minutes, one decimal).
- `hits`: limit rejections of the 5-hour block (`five_hour` only, repeated blocks counted once, main or subagent). `withoutAlert` are the ones with no `alert` line in the usage log between the start of that 5-hour block and 15 minutes before the rejection (an alert seen only in the panel counts). If the log starts after that block began, or there is no log, the hit counts in `uncovered`, not in `withoutAlert`.
- `dailyUse`: of the local days with activity in any transcript (`activeDays`), how many had 3 or more intentional actions (`daysWith3Actions`, `pct`). Intentional actions are the `act *` and `notify-click` lines; focus, including `focus start`, never counts.
- Edge: a "finished" wait still open when the transcript ends is not counted, and a reply sent while a background subagent is still working counts from the end of turn even though the live panel did not list it.

### Five-hour limit and agent flow

- The five-hour percentage is an estimate of local transcript usage. It counts input, cache writes, output and 10% of cache reads. Past five-hour rejections calibrate the estimate. When a current rejection includes a reset time, the panel shows that time. Without enough history, it shows that no percentage is available.
- The quota alert uses that estimate and the configured threshold. Its Windows notice contains the threshold and estimated reset time. The session flow and consumption summaries are rebuilt in memory from the transcripts. Flow shows agent roles, relationships and message sizes, with no message bodies in its payload.

### Windows notifications

- What they show: the session title and the reason (Permiso, Pregunta or Terminó), or the project folder name when the session has no title. Never questions, paths, commands or prompts.
- When: only while the Agent Office window does not have the focus (minimized, beside another window or covered by one). Waits that already exist when the app opens do not notify, and a wait notifies once while it lasts. A burst within a few seconds becomes a single notice ("N sesiones te esperan").
- Windows can keep them in its notification center. They use the Windows notification API directly: no plugin and no network.
- With the window closed there are no notices (the app does not run in the background). Do Not Disturb or Focus Assist can silence the banner (the notice still lands in the notification center). If Windows blocks the notices for the app, the app keeps working and leaves one warning line in the debug log.
- The "Opciones" tab shows the state of each reason (Permiso, Pregunta, Terminó and the limit alert) in read-only cards. If Windows did not deliver the last notice, a neutral note says so ("Windows no entregó el último aviso") and it goes away after the next delivered one; the state is kept in memory only.
- Clicking a banner brings the app to the front with that session selected and its dialog open. Clicking from the notification center after the banner expired, or with the app closed, does not reach the app.

## Opt-in: control from Agent Office

By default Agent Office is read-only: it writes nothing in your Claude settings, opens no socket and launches no hook. One opt-in option, off by default, lets you answer a question from Main, and approve or reject a permission, inside Agent Office (US13). It is turned on from the *Opciones* tab with «Activar control…», which shows a notice first and only writes after you confirm. The notice in the app says the same as this section.

| | Control from Agent Office |
|---|---|
| What it writes in `settings.json` | Two hook groups of type `command` (never `prompt` or `agent`, so they never spend tokens), inserted as text without reformatting anything of yours: `PreToolUse` with matcher `AskUserQuestion` (answer questions) and `PermissionRequest` with matcher `*` (approve or reject permissions: the hook holds the permission until you decide in Agent Office, and Claude's own dialog stays usable: whichever comes first wins; `AskUserQuestion` and `ExitPlanMode` are not decided there, a plan is approved in Claude). Each hook runs `agent-office.exe --ao-control-hook ask|perm --port-file <path>` in exec form (`command` + `args`, no shell) with `timeout` 610. Your own hooks and every other key stay as they are. The file is `~/.claude/settings.json`; if it does not exist it is created. |
| Backup | `settings.json.agent-office-control.bak`, next to `settings.json`. It is an exact copy of the file taken right before writing (empty if there was no file). The app never deletes it; the next activation overwrites it. |
| How to undo | *Opciones > Deshacer control…*. If `settings.json` is exactly as the app left it, the backup's bytes are restored (or the file is deleted if it did not exist). If you changed it, only the app's two groups are removed ("No restauré el archivo entero"). If they are already gone, nothing is written. Uninstalling Agent Office also undoes it (`agent-office.exe --ao-control-cleanup`, which exits 0 when done or when there is nothing to undo, and 1, writing nothing, when the file is locked or broken). Undo before deleting the app by hand: otherwise the hooks point to a missing program and Claude shows its own dialog as usual. |
| Local channel | TCP on `127.0.0.1`, an ephemeral port, only while the control is on and Agent Office is open; the port, the pid and a random nonce are written to `%LOCALAPPDATA%\agent-office\control.port`. Nothing leaves your PC. The hook sends the question or the permission to Agent Office, which holds it until you answer or decide, tap «Contestar en Claude» («Decidir en Claude» for a permission) or the time runs out (`controlTimeoutSeconds`, 120 s by default, 15 to 600), and then lets the hook go without deciding so Claude asks the usual way. With Agent Office closed or the channel down the hook exits at once (2 s or less) and Claude asks as always. While a question is held, Claude's own dialog stays blocked; while a permission is held it does not: if you decide in Claude, that wins and the hook ends. Before it prints an allow, the hook checks that whoever listens is the Agent Office process named in the port file (it runs this exe and owns the port, and it proves it with a second random value that only the port file has). |
| Read-only otherwise | With the control off the app is read-only: it writes nothing under `~/.claude`, there is no port file, no listener and no hook process. The state of the control is in `%LOCALAPPDATA%\agent-office\control-state.json`. |

The hook never exits with an error and never blocks without the app. Questions with a format the app cannot answer (repeated question text, a question without options, a comma inside an option label of a multi-select question) and questions from subagents are not held. Permissions of Main and of subagents are held and decided from the app, for every tool; one whose input is too long to show whole (over 192 KiB) is not decided there: decide it in Claude. «Otra» is answered in Claude. Sessions that were already open when you turned the control on may need a new session before the hooks apply.

The write is textual and minimal: the result is parsed again and compared with "your file plus the two groups", and if anything does not add up (invalid JSON, a locked file, an unexpected shape) it writes nothing and says why. The BOM, the line break and the indentation of the file are kept.

Test variables: `AGENT_OFFICE_SETTINGS_PATH` replaces only the `settings.json` of this option (for a throwaway project; tests only) and `AGENT_OFFICE_CLAUDE_DIR` moves the Claude folder. Never point tests at your real `~/.claude`.

## Islands

- A session is a world. The selector (shown only with several working sessions or a paused one) switches between them; by default the world is the one that works, then one that waits, else the latest.
- Each subagent has an island by its role (Architect, Coder, Tester, Debugger, Explorer, Docs, ...). Unknown roles get a generic island that is rebuilt when the role is known. A subagent launched by another one hangs from that island, farther from Main.
- Islands launched by Main hang from their team's hub: a small plaza island with a fountain (software left, general right, content front-right, product back-left, game back-right), and spread around it; every team with an island has one hub, built with its first island and gone with its last. Islands never move once placed. Islands launched by a subagent stay next to their parent. The overview keeps Main as big as before; whatever does not fit stays out of the frame, and you reach it by turning, zooming or panning.
- Camera: drag to turn, wheel or pinch to zoom, right-drag or Shift+drag to pan sideways (Shift+left/right from the keyboard), double-click an island to fly to it, Home to go back to the overview. The pan stays within 10 cells of the nearest island or bridge.
- **One island per role** (isla por rol). If the same role is called more than once in a session, it is still one island: it shows the state of its most relevant instance (the one working, else the newest), a counter in ASCII («Tester x4», only when the role was called more than once), and the time and tokens summed over every call. The core stays per agent (chat, waits, permissions and the story use agent ids) and adds `roleTotals` to each session (calls, finished time, counted tokens and a partial flag per role, archived instances included); the view builds the islands from them and translates the relays and the camera focus. At startup, finished subagents past the `maxDoneShown` newest are not read, so their tokens are not in the sum (flagged partial), but their calls and time are; the ones shown are read within a budget of 4 x `maxInitialReadBytes` per session. A finished subagent never starts «now».
- The links come from real events only: a launch (`spawn`) goes from the launching agent to the island, and a report or a return goes back. A launch from Main crosses its team's hub; the Main→hub bridges are structural. Sibling-to-sibling links and messages between agents do not exist in the data; only the development fixture draws them.
- The island colours of the landscape are never state colours: the red accent is only «trabaja», grey is «espera» and the white check is «terminado».

## Network lockdown

The WebView2 browser process gets extra command-line flags (`app.windows[0].additionalBrowserArgs` in `src-tauri/tauri.conf.json`) so that it makes no background connections of its own. The setting replaces Tauri's default `--disable-features` list, so that list is repeated first.

```
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,DnsOverHttps,AsyncDns
--disable-background-networking --disable-component-update --disable-domain-reliability
--disable-sync --disable-client-side-phishing-detection --no-pings --disable-quic
--proxy-server=http://127.0.0.1:9
--proxy-bypass-list=localhost;*.localhost;127.0.0.1;[::1]
```

The proxy points at a closed loopback port, so any HTTP(S) request that is not to localhost fails; Tauri's IPC and the dev server stay on the bypass list. These are best-effort, undocumented flags: Microsoft documents only some of them and warns that WebView2 flags may change between runtime versions. **Known limitation.** The app itself makes no network connections and sends none of your data. Even with these flags, WebView2's own browser processes (`msedgewebview2.exe`) were observed contacting Microsoft, Cloudflare, and public DNS endpoints (for example 52.97.x.x:443, 172.66.2.5:80, 8.8.8.8:443 and 8.8.4.4:443) for the runtime's internal checks. This was accepted. If you want zero outside connections, add a Windows Firewall rule that blocks outbound traffic for `msedgewebview2.exe` when launched by Agent Office; that is your option and the app does not change firewall settings.

Check after every WebView2 update with `scripts/measure-resources.ps1 -Name agent-office -Seconds 120 -Network`, which samples non-loopback TCP connections of the app and its WebView2 child processes. Check `hostRemoteConnections` for the app process and `webviewRemoteConnections` for WebView2. `remoteConnections` counts samples with any remote connection in the full tree.

## Build and run

Requirements: Windows 11, Node 20+, Rust (stable) with the MSVC toolchain, and the WebView2 runtime (included in Windows 11).

```powershell
npm ci --prefix ui
npx --prefix ui tauri dev        # development
npx --prefix ui tauri build      # NSIS installer in target/release/bundle/nsis/
cargo test -p office-core        # core tests (no GUI needed)
```

CI (GitHub Actions, `windows-latest`) runs `cargo test --workspace --locked`, the UI typecheck, the bake check, `npm run build` and the cheap Node tests (`test:kit`, `chat`, `world`, `citadel`, `roles`, `motion`, `scene`) on every pull request and push to `main`. `test:ambient` needs Playwright and stays out of CI.

**Role sync with gaisser-agents.** The source of truth for the agent roster is `dist/roles-manifest.json` in gaisser-agents. `crates/office-core/tests/fixtures/roles-manifest.json` is a fixed copy of it, and `crates/office-core/tests/roles_manifest.rs` fails if `roles.rs` does not cover an agent in the copy, or still has a room for an agent that no longer exists. To refresh the copy, from the agent-office repo root, run `Copy-Item <clone>\dist\roles-manifest.json crates\office-core\tests\fixtures\roles-manifest.json` (or, once the manifest is on gaisser-agents' `main`, `Invoke-WebRequest https://raw.githubusercontent.com/alejogaisser/gaisser-agents/main/dist/roles-manifest.json -OutFile crates\office-core\tests\fixtures\roles-manifest.json`), then `cargo test -p office-core --test roles_manifest`. If it fails, adjust `roles.rs`, never the copy.

Windows notifications need the app installed with the NSIS installer: the installer creates the Start menu shortcut whose identity Windows uses to show them. A bare `agent-office.exe` that was never installed may show nothing. Under `tauri dev` they appear under the name "Windows PowerShell".

Other tools:

- `cargo run -p office-core --bin office-dump -- --once` prints the current state as JSON. `--follow` streams each change as NDJSON, so another renderer could consume the same contract. `--timeline <sessionId>` prints the timeline of one session (`null` if unknown); add `--usage-dir <dir>` to mark what is new since the last blur, minimize or close in that folder's `usage.log`. `--story <sessionId>` prints the session's story (the history of the chat; `null` if unknown). `--usage-dir <dir>` also reads `dismissed.json` (never written by the dump), so dismissed sessions stay out of the output. `--stale-minutes N` overrides `staleAfterMinutes`.
- `node scripts/simulate.mjs --root <tmp> --scenario spawn|multi|static|basic|soak|multi-team|walk|relay|overflow|waiting|waiting-background|waiting-finished|waiting-readonly|waiting-permission|waiting-burst|stale|timeline|timeline-new|timeline-big|control|perm|islas|context` writes fake sessions into a temp folder. Point the app at it with `AGENT_OFFICE_CLAUDE_DIR=<tmp>`. The `islas` scenario (`--hold [<s>]`, `--speed n`, `--with-resume`, `--revive <s>`, `--revive-meta <s>`, `--answer`, `--with-history [--history-mb n]`, `--repeat`) plays the world's script in 6 phases (architect in the foreground, a coder that goes to the background by itself, a tester launched by the coder, a token milestone, the hand-backs, a question; `--answer` adds the answer and the end of the turn) plus a paused session, and prints `PHASE` and `EXPECT` lines. In `npm --prefix ui run dev`, `?fixture=islas` (`&loop=1`, `&speed=2`, `&roles=1` for the second call of each role) replays the same script without the core, in development builds only. The `context` scenario (`--gap <s>`, `--hold [<s>]`) writes one session whose Main reports its prompt size in 7 phases (61 %, 75 %, 90 %, a `<synthetic>` message, a compaction, 9 %, and a change to a 400k-window model) and prints `PHASE` and `EXPECT context=` lines. The timeline scenarios: `timeline` (the seven kinds of entry), `timeline-new` (events in phases driven by `--step-file <file>`, to check "nuevo") and `timeline-big` (a transcript larger than the initial read). The `stale` scenario writes seven sessions (working, question, recent finished, one that turns old after `--flip` seconds, old, quiet-busy and one without process); `--stale-minutes`, `--revive <s>` and `--only-stale` adjust it. The S6 and S7 scenarios `usage-climb` (`--threshold 80|60`, `--gap <s>` appends the two increases live), `usage-ranking`, `flow-basic`, `flow-nested`, `flow-main-only` and `tokens-causes` write fixed synthetic data relative to `--at <iso>` (default now), one scenario per `--root`; each prints `EXPECT` with the totals to compare and `READY`. Run `flow-basic`, `flow-nested`, `flow-main-only` and `tokens-causes` into the same root to get the combined 708012.9-token window. The S13 scenario `control` (`--step a|b`, `--perm`, `--then-answer <s>`, `--kill-hook`, `--no-app`, `--settings <file>`) runs the installed control hook with the stdin Claude Code would send and prints `HOOK-END` with its exit code, time and output, plus `EXPECT answers-<x>`; the S14 scenario `perm` (`--tool bash|bash300|write|edit|multiedit|webfetch|mcp|inject|huge|ask|plan`, `--sub`, `--count`, `--registry-first`, `--decide-in-claude <s>`, `--then-answer <s>`, `--kill-hook`, `--no-app`, `--settings <file>`, `--index`) writes a permission request and runs the installed `PermissionRequest` hook, printing `HOOK-END` and `MATCH allow|deny|none`; `--scenario settings-diff --orig <file> --new <file>` prints `SETTINGS-DIFF added= userHooksIntact= outsideIdentical= types=` (no `--root`).
- `node scripts/check-tokens.mjs` checks the design tokens: `TOKENS ok` (the values in `ui/src/tokens.json`, the only source of colors, sizes and the font), `STYLE ok` (no literal colors, no banned colors, no injected `<style>`, no `infinite` animations, radius, font and shadow rules in `styles.css`) and `CONTRAST ok` (WCAG AA ratios of the token pairs). It exits 1 when any check fails.
- `powershell -ExecutionPolicy Bypass -File scripts\capture-window.ps1 -Name agent-office -Crop <x,y,w,h> -Out <png>` takes a screenshot of the app window (or a crop of its client area; read the crop from the F3 `stage` line, hide F3 and press F4 first) and prints one JSON line `{width,height,nearBlackPct,accentPct,otherHuePct,cyanPct,hash,out}`. Use `-ProcessId <pid>` to pick an instance and `-PrintWindow` to capture a covered window.
- `powershell -ExecutionPolicy Bypass -File scripts\measure-resources.ps1 -Name agent-office -Seconds 60` prints `{cpuPercent, privateMB, hostPrivateMB, processCount}` for the app and its WebView2 children. Use `-ProcessId <pid>` to select a specific instance, and `-SampleMemory` to include sampled memory peaks.

## Resource use

Measured with a release build on Windows 11 (Intel Arc 140T, window of 1670×940 at 150 % scaling), counting the app and its WebView2 processes:

| Scene | State | Private RAM | CPU |
|---|---|---|---|
| 6 islands | idle (camera still, ambient on) | about 710 MB (peak 730 MB) | 1.6 % |
| 6 islands | dragging the camera | about 715 MB (peak 760 MB) | 5.1 % |
| 6 islands | minimized (draws nothing) | about 675 MB | 0.02 % |
| 12 islands | idle | about 925 MB | 1.7 % |
| 12 islands | dragging the camera | about 915 MB | 5.4 % |

The corner block shows the same measure for the app (`privateMB` of the whole tree, CPU as a percentage of the whole machine), which is not the "Memory" column of Task Manager.

Almost all of the memory belongs to the WebView2 GPU process that draws the 3D world; the Rust host is a small part of it. Numbers change with the GPU, the window size and the number of islands. To measure your own machine, run `powershell -ExecutionPolicy Bypass -File scripts\measure-resources.ps1 -Name agent-office -Seconds 60 -SampleMemory` while the app is open (`privateMB` is the whole tree, `hostPrivateMB` the Rust host).

## Config

Optional file `%APPDATA%\agent-office\config.json`. Missing or invalid files fall back to the defaults (one warning in the debug log). Keys are all optional:

| Key | Default | Meaning |
|---|---|---|
| `claudeDir` | `%USERPROFILE%\.claude` | Claude Code data folder |
| `activeWindowMinutes` | `30` | A session is shown while its transcript changed within this window, or while the registry says it is busy or waiting. A live but idle process alone is not enough (the desktop app keeps recent sessions running in the background). A session that waits for you (question, permission, finished) is shown even beyond this window |
| `finishedMaxMinutes` | `240` | How long a session stays in «pausa» (Main finished its turn and nothing runs) before it becomes idle and leaves the selector (1 to 10080 minutes); the active window applies from then on. Questions and permissions do not expire |
| `sleepAfterSeconds` | `300` | An idle agent (waiting or thinking) becomes sleeping after this |
| `closedGraceSeconds` | `30` | A closed session stays visible this long |
| `maxDoneShown` | `8` | Finished subagents shown per floor; the rest become `+N archived` |
| `ambientFps` | `24` | Visible ambient animation rate during recent activity and automatic orbit. After 15 seconds without input or events, the scene draws on new world-clock steps at up to 12 frames per second, with this setting as a cap. `0` and Windows reduced motion turn off periodic ambient frames |
| `pollFallbackMs` | `3000` | Fallback file poll while any agent is working (15 s otherwise) |
| `maxInitialReadBytes` | `8388608` | At most this many trailing bytes of a transcript are read at startup |
| `useSessionRegistry` | `true` | Use `~/.claude/sessions/<pid>.json` to detect open and closed sessions |
| `relayWindowSeconds` | `600` | A subagent spawned by Main within this window after a subagent of another team returned counts as a cross-floor relay |
| `staleAfterMinutes` | `60` | A session with no activity for this long (1 to 10080 minutes) is «vieja» and hidden from the building list by default. Questions and permissions are never old |
| `notify` | `{"permission": true, "question": false, "finished": false}` | Which waits raise a Windows notification while the window has no focus: `permission` (Permiso), `question` (Pregunta) and `finished` (Terminó). Every key is optional |
| `controlTimeoutSeconds` | `120` | How long the opt-in control holds a question before it lets Claude ask (15 to 600 seconds; a value out of range is clamped and anything that is not a number gives 120, with a warning in the debug log) |
| `usageLog` | `true` | Writes the usage log (times, kinds and session ids, no content; 2 MB at most). `false` turns it off: nothing is written and the timeline marks everything as "nuevo" |

## Environment variables

- `AGENT_OFFICE_CLAUDE_DIR`: overrides `claudeDir` (config and default).
- `AGENT_OFFICE_USAGE_DIR`: folder of the usage log (default `%LOCALAPPDATA%\agent-office`). Meant for tests; it must not be inside the Claude folder.
- `AGENT_OFFICE_TOAST_BLOCKED=1`: makes the app behave as if Windows blocked its notices (only for tests: nothing is shown and the "no entregado" note appears). It touches no Windows setting.
- `AGENT_OFFICE_SETTINGS_PATH`: replaces only the `settings.json` of the opt-in control (tests only, for a throwaway project; the backup goes next to it). It does not move the Claude folder that is read.
- `AGENT_OFFICE_RESOURCES=off`: turns off the CPU and RAM sampling of the corner block (only for tests, to compare with and without it).
- `AGENT_OFFICE_LOG=debug`: logs to stderr and `%LOCALAPPDATA%\agent-office\agent-office.log`.

Press `F3` in the app for a debug overlay (frames rendered, scene counters, session and agent counts) and `F4` to hide the DOM overlays over the world.
