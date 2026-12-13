# Agent Office

Agent Office is a small Windows 11 desktop app that shows every open Claude Code session as a building of a wireframe 3D office, seen from an isometric camera, in a dark console look: near-black greys, monospace type, square hairline panels and one dark-red accent that marks only state (working, a question or permission waiting, the selection, live timers). Each building has one floor per team, each known role has its own themed room, and the main agent has a boss office. People work at desks with live activity states (thinking, writing, running, waiting, sleeping, done) and walk between rooms to show handoffs. It only reads local files, never calls a model, and keeps RAM and CPU use low. While its window is visible and a floor is shown it draws a light ambient animation (about 24 frames per second by default, `ambientFps`); with `ambientFps` 0, or when Windows animations are off ("Show animations in Windows", which the app reads as reduced motion), it draws only when something changes. It draws nothing while its window is minimized or hidden.

## Interface

The window is a dashboard. A top nav holds five views as tabs (arrow keys, Home and End move between them), a bell and a gear:

- **Centro de control** (the default) is a grid of cards for the selected session: «Workflow activo» (its title, start time, elapsed time and a session switcher), «Agentes y consumo» (each agent with its state and counted tokens), the 3D office with a callout per desk, the stepper of «Etapas», «Trazabilidad» (the latest timeline entries, with «Ver todo»), «Progreso», «Recursos» (rings for the 5-hour window and the session) and «Resumen». «Decisiones pendientes» lists every question and permission waiting, as compact cards; with the opt-in control on you can answer or approve from there.
- **Sesiones** lists the buildings and their floors, with «Mostrar sesiones viejas (N)». **Agentes** shows the agent flow. **Trazabilidad** shows the full session timeline. **Consumo** shows the 5-hour estimate and the rankings. **Opciones** opens from the gear.
- The bell shows how many sessions wait for you («N te esperan») and takes you to the first pending decision. A «Control activo» chip shows while the opt-in control is on.
- The 3D scene is drawn only while Centro de control is shown; the other views stop it. With no sessions every card says «No hay sesiones abiertas».

**Etapas.** The steps (etapas) of a session come from its transcript, in this order: the desktop app's step list (Main only), then the `TodoWrite` and Task tools, then, when neither exists, the subagents launched, shown as «Etapas (subagentes)». A session with none of these shows no stepper and no percentage. Step text is shown on screen and in `office-dump` only, never in logs, notifications, `usage.log` or `--metrics`.

**Look.** Near-black greys and one red accent that marks only state (working, waiting, the selection, a finished step); there is no green, and every coloured mark has its text next to it. Icons are a vendored subset of [Lucide](https://lucide.dev) under the ISC license (with Feather's MIT notice), kept verbatim in `ui/src/icons/LICENSE-lucide.txt`. The visual direction is ADR 0020, which supersedes ADR 0018 in part.

## Data access and privacy

- The app is granted read access to your local Claude Code data: `~/.claude/projects/**` (session transcripts, subagent `.jsonl` and `.meta.json` files, and `custom-title.json`) and `~/.claude/sessions/<pid>.json` (the session registry).
- This access is what it needs to build the agent office: which sessions are open, which agents they run, and what each agent is doing.
- The access is read-only. The app never modifies, creates, or deletes anything under `~/.claude`, unless you turn on the opt-in control described in "Opt-in: control from Agent Office" (off by default).
- The app itself makes no network connections (with the control on, it listens on `127.0.0.1` only, see below) and sends none of your data anywhere, and it uses no LLM tokens. (The WebView2 runtime that hosts the page may still make its own background connections; see "Network lockdown".) There is no HTTP client in the app, the page has a strict content security policy, and no Tauri plugins are enabled.
- It never opens `*.key` files (the secrets that sit next to the registry files).
- "Ir a Claude" brings the already-open Claude desktop window to the front using Windows window APIs (it lists top-level windows and activates one). It launches nothing, reads and writes no files and uses no network. If the window cannot be found or Windows refuses, the app shows a notice instead.
- The app reads its config from `%APPDATA%\agent-office\`. It writes the usage log (`usage.log` and `usage.1.log`, see "Usage log") and the optional debug log under `%LOCALAPPDATA%\agent-office\`. With the opt-in control on (see "Opt-in: control from Agent Office") it also writes `control.port` and `control-state.json` there. WebView2 keeps its browser cache under `%LOCALAPPDATA%\dev.agent-office.app\`.

Prompts, file paths, and commands from your sessions are shown on screen only and never put in notifications; the app persists none of them.

### Session timeline

The «Trazabilidad» view shows what happened in the selected session (launches, reports, edited files, commands, API errors, limit hits and compactions), newest first. It is built in memory from the transcripts the app already reads and is never written to disk: after a restart it is rebuilt from the same transcripts. If a transcript is larger than `maxInitialReadBytes`, the list says "Historia parcial: desde HH:MM". Entries marked "nuevo" are the ones after the last time the window lost focus, was minimized or was closed; that reference comes from the usage log.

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
- Clicking a banner brings the app to the front on «Centro de control» with that session selected. Clicking from the notification center after the banner expired, or with the app closed, does not reach the app.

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

## Floors and teams

- A session is a building. The «Sesiones» view lists the buildings; the selected one expands into five floor rows (top-down): 5 Game, 4 Content, 3 Product, 2 Software, 1 General. Floors with no agents are dimmed but can still be opened. Only the selected floor is drawn.
- Old sessions («viejas») are hidden from the building list behind a button at the end, «Mostrar sesiones viejas (N)». A session is old when it had no activity for `staleAfterMinutes` (60 by default), or when Claude has no open process for it (a transcript without a live `~/.claude/sessions/<pid>.json` while the registry is in use: closed or archived). A session waiting on a «Pregunta» or a «Permiso» is never old, and the selected session is always shown. Old sessions stay in «Decisiones pendientes» (counted as «· N en viejas»), in the bell and in the notifications. The button is not remembered: after a restart the list is hidden again. There is no «archived» signal in the data the app reads, so «no process» is the closest approximation.
- Each floor is a cutaway with one room per known role (for example Software has Architect, Coder, Tester, Debugger, ...), an Other room, the boss office for Main, a lounge, and a stairwell. Explore, Plan, general-purpose, and unknown agent types live on the General floor.
- A room is lit while an agent in it is working (its wireframe and floor glow red, and its label ends in «· trabaja»), dim while the agent waits (grey, «· espera»), and dark when empty. The time of day only changes the neutral brightness of the grey lines (about ±18 %); there are no shadows. Glowing fibers (lines with small particles) connect a subagent's room to its parent's room (the boss office, or the stairs when the parent is on another floor), and a short burst of particles runs along a fiber on each spawn, return and report.
- Handoffs are visible walks. When Main spawns a subagent it walks along the corridors to that room and the new person appears at a desk. When a subagent finishes it walks back to the boss office. When work moves between floors (for example product spec returns and Main then spawns a software architect within 10 minutes) a person carrying a box takes the stairs, and the floor rows show an up or down arrow for 3 seconds. The 10 minute relay window is the `relayWindowSeconds` config key (default 600) and is a heuristic.
- The view buttons at the bottom right rotate the camera by 90 degrees and refit it. The mouse wheel zooms.
- Press F3 for a debug overlay (frames, hour, floor, room light counts, walkers, draw calls, geometries, `edges`, `fibers links=… particles=… bursts=…`, `build <ms>`, fit and `stage <x>,<y> <w>x<h> @<dpr>`, the canvas rectangle in screen pixels). Shift+F3 resets the frame timing. Press F4 to hide every DOM overlay over the canvas (and F4 again to bring them back), which is how screenshots of the scene alone are taken.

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

Windows notifications need the app installed with the NSIS installer: the installer creates the Start menu shortcut whose identity Windows uses to show them. A bare `agent-office.exe` that was never installed may show nothing. Under `tauri dev` they appear under the name "Windows PowerShell".

Other tools:

- `cargo run -p office-core --bin office-dump -- --once` prints the current state as JSON. `--follow` streams each change as NDJSON, so another renderer could consume the same contract. `--timeline <sessionId>` prints the timeline of one session (`null` if unknown); add `--usage-dir <dir>` to mark what is new since the last blur, minimize or close in that folder's `usage.log`. `--stale-minutes N` overrides `staleAfterMinutes`.
- `node scripts/simulate.mjs --root <tmp> --scenario spawn|multi|static|basic|soak|multi-team|walk|relay|overflow|waiting|waiting-background|waiting-finished|waiting-readonly|waiting-permission|waiting-burst|stale|timeline|timeline-new|timeline-big|control|perm` writes fake sessions into a temp folder. Point the app at it with `AGENT_OFFICE_CLAUDE_DIR=<tmp>`. The timeline scenarios: `timeline` (the seven kinds of entry), `timeline-new` (events in phases driven by `--step-file <file>`, to check "nuevo") and `timeline-big` (a transcript larger than the initial read). The `stale` scenario writes seven sessions (working, question, recent finished, one that turns old after `--flip` seconds, old, quiet-busy and one without process); `--stale-minutes`, `--revive <s>` and `--only-stale` adjust it. The S6 and S7 scenarios `usage-climb` (`--threshold 80|60`, `--gap <s>` appends the two increases live), `usage-ranking`, `flow-basic`, `flow-nested`, `flow-main-only` and `tokens-causes` write fixed synthetic data relative to `--at <iso>` (default now), one scenario per `--root`; each prints `EXPECT` with the totals to compare and `READY`. Run `flow-basic`, `flow-nested`, `flow-main-only` and `tokens-causes` into the same root to get the combined 708012.9-token window. The S13 scenario `control` (`--step a|b`, `--perm`, `--then-answer <s>`, `--kill-hook`, `--no-app`, `--settings <file>`) runs the installed control hook with the stdin Claude Code would send and prints `HOOK-END` with its exit code, time and output, plus `EXPECT answers-<x>`; the S14 scenario `perm` (`--tool bash|bash300|write|edit|multiedit|webfetch|mcp|inject|huge|ask|plan`, `--sub`, `--count`, `--registry-first`, `--decide-in-claude <s>`, `--then-answer <s>`, `--kill-hook`, `--no-app`, `--settings <file>`, `--index`) writes a permission request and runs the installed `PermissionRequest` hook, printing `HOOK-END` and `MATCH allow|deny|none`; `--scenario settings-diff --orig <file> --new <file>` prints `SETTINGS-DIFF added= userHooksIntact= outsideIdentical= types=` (no `--root`).
- `node scripts/check-tokens.mjs` checks the design tokens: `TOKENS ok` (the values in `ui/src/tokens.json`, the only source of colors, sizes and the font), `STYLE ok` (no literal colors, no banned colors, no injected `<style>`, no `infinite` animations, radius, font and shadow rules in `styles.css`) and `CONTRAST ok` (WCAG AA ratios of the token pairs). It exits 1 when any check fails.
- `pwsh scripts/capture-window.ps1 -Name agent-office -Crop <x,y,w,h> -Out <png>` takes a screenshot of the app window (or a crop of its client area; read the crop from the F3 `stage` line, hide F3 and press F4 first) and prints one JSON line `{width,height,nearBlackPct,accentPct,otherHuePct,cyanPct,hash,out}`. Use `-ProcessId <pid>` to pick an instance and `-PrintWindow` to capture a covered window.
- `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60` prints `{cpuPercent, privateMB, hostPrivateMB, processCount}` for the app and its WebView2 children. Use `-ProcessId <pid>` to select a specific instance, and `-SampleMemory` to include sampled memory peaks.

## Config

Optional file `%APPDATA%\agent-office\config.json`. Missing or invalid files fall back to the defaults (one warning in the debug log). Keys are all optional:

| Key | Default | Meaning |
|---|---|---|
| `claudeDir` | `%USERPROFILE%\.claude` | Claude Code data folder |
| `activeWindowMinutes` | `30` | A session is shown while its transcript changed within this window, or while the registry says it is busy or waiting. A live but idle process alone is not enough (the desktop app keeps recent sessions running in the background). A session that waits for you (question, permission, finished) is shown even beyond this window |
| `finishedMaxMinutes` | `240` | A "finished" wait leaves the list after this long (1 to 10080 minutes) and the session becomes idle; the active window applies from then on. Questions and permissions do not expire |
| `sleepAfterSeconds` | `300` | An idle agent (waiting or thinking) becomes sleeping after this |
| `closedGraceSeconds` | `30` | A closed session stays visible this long |
| `maxDoneShown` | `8` | Finished subagents shown per floor; the rest become `+N archived` |
| `ambientFps` | `24` | Ambient animation rate while the window is visible and a floor is shown. `0` means no frames unless something changes. Windows' reduced-motion setting (animations off) also turns the ambient animation off |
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
- `AGENT_OFFICE_LOG=debug`: logs to stderr and `%LOCALAPPDATA%\agent-office\agent-office.log`.

Press `F3` in the app for a debug overlay (frames rendered, last update, session and agent counts) and `F4` to hide the DOM overlays over the 3D scene.
