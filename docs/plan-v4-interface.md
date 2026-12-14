<!-- software-team plan -->
# Agent Office v4: data for the new interface (Phase 1), then the interface (Phase 2)

> **Para leer primero (resumen en 5 líneas)**
> 1. Qué es: el plan para que Agent Office se parezca a tu imagen de referencia. Fase 1 (los datos) **está terminada y verificada** (S20). Fase 2 (la interfaz) **está aprobada (2026-12-12) y en construcción** como S21.
> 2. Fase 1 ya calcula las etapas (lista de pasos de la app de escritorio, después `TodoWrite`/Task, después los subagentes), el % de progreso, los tokens por agente y el inicio de la sesión. Hoy solo se ven con F3.
> 3. Fase 2 copia la referencia tan fiel como dejan los datos reales y aplica tus decisiones: sin verde (rojo = trabajando, anillo gris = esperando, tilde blanca = terminado), «Inicio» y «Transcurrido» desde el inicio de la sesión, e íconos Lucide (licencia ISC) guardados dentro de la app. Todo lo de hoy sigue a mano: el control de S13/S14, la línea de tiempo, el consumo y Opciones.
> 4. Lo que no tiene dato real se reemplaza o se quita: CPU/RAM/GPU pasan a ventana de 5 h, consumo de la sesión y caché; el «tiempo restante» pasa a tiempo transcurrido; «+ Nuevo Workflow», «Impacto» y el avatar salen.
> 5. Reparto: Claude hace datos, lógica, simulador y docs; Codex hace estilo, tarjetas, escena y capturas. Queda una sola pregunta para vos, la 9: cómo se ven las etapas terminadas.

AC IDs are local; cite them elsewhere as `v4-AC<n>`. **Phase 1 (AC1–AC15 and AC32–AC34) passed** on `functional` (S20, see `## Verification`). **Phase 2 (AC16–AC31 and AC35–AC37) was revised on 2026-12-12 and is built as slice S21 only after the user approves this revision.** UI copy is rioplatense Spanish. Phase 1 base: `57c4`. Phase 2 base: `d1a4b1a` (`functional`).

## Approval
**Phase 1: approved by the user on 2026-12-12** (textual answer: «Aprobá la fase 1»). It was built as slice S20 and every Phase 1 AC passed (see `## Verification`). Phase 2 is still not approved and is not built. Base for S20: `04b9ea2` (`main` = `functional`).

**S20 lanes (Claude ↔ Codex, coordinated through the Obsidian note):**
- **Claude (`functional`, `C:\dev\agent-office`):** steps 1–6 (`model.rs`, `line.rs`, `tasks.rs`, `lib.rs`, `reducer.rs`, `office.rs`, `tests/tasks.rs`, `scripts/simulate.mjs` scenario `tasks`), the `ui/src/types.ts` mirrors from step 7, step 12 (`slices.md`) and ADR 0019. ACs: AC2–AC5 (D part), AC7 (D part), AC13, AC32–AC34.
- **Codex (`graphics`, `C:\dev\agent-office-graphics`):** step 7 without `types.ts` (`ui/src/debug.ts` F3 lines, after Claude's types hash), step 8 (`floor-occupancy.ts`, `sidebar.ts`, `scene/office.ts`, `topbar.ts`, `main.ts`, `styles.css`) and step 9 (`src-tauri/src/{lib,toast,commands}.rs`, `scripts/restore-probe.ps1`), plus step 11. ACs: AC8–AC12, the F3 parts of AC5–AC7.
- **Joint, after the local merge:** AC1, AC14, AC15 (Codex runs the budget measurements, S17 method). S20 closes when every Phase 1 AC passes on the merged branch.

**Phase 2: approved by the user on 2026-12-12** (textual answer: «Sí, apruebo»), as revised that day. It is built as slice S21 on base `16cfa81` (the revision commit on top of `d1a4b1a`). Open question 9 was not answered: Codex builds the default (the reference's red-filled circle with a white check), which is a CSS-only switch if the user changes it later.

History of the revision: On 2026-12-12 the user chose «Revisar el plan primero» and resolved Open questions 2 and 3. This revision applies those answers and what Phase 1 delivered. Nothing of Phase 2 is built until the user approves. Once approved, it is built as slice S21 on base `d1a4b1a`, split into the two lanes of «Phase 2 lanes» (Ordered steps) and coordinated through the Obsidian note.

Decisions recorded so far: (1) the equivalences between the reference and the real data are approved (Phase 2 data map); (2) the source of «Etapas» / stepper / «Progreso Global» is, in this order, the desktop step list (`update_plan`), then `TodoWrite`/Task tools, then subagents as steps; (3) icons come only from licensed sets (Lucide, Tabler or Phosphor, or custom SVG), and the user's suggestion of unlicensed Pinterest icons was declined; (4) the functional phase (Phase 1) goes before the UI (Phase 2). Decisions dated 2026-12-12.

## Handoff

### Goal
**Phase 1.** The core and host compute, read-only, the data the reference dashboard needs, and test it. That data is the session step list with per-step status and progress % (from the desktop step list, the task tools or, as a fallback, subagents), per-agent and per-session counted tokens, and the session start (the UI derives elapsed time from it). Phase 1 shows it only on the F3 overlay and in `office-dump`, with no redesign. It also closes four open items: one counting rule for the floor sign and the sidebar, a clear «Te esperan» vs «Sesiones» relation, the restore-watch investigation, and the S13 rows of the coverage table.
**Phase 2.** The window reproduces the user's reference image (`docs/product/agent-office-utilidad/ux/v4-legibility/reference-user.webp`) as faithfully as the real data allows. It follows the equivalences the user approved, and every current function stays reachable: S13/S14 control, timeline, usage panel, floors and the stale toggle, flow and causes, and Opciones. It is UI, simulator and docs only. The core and the host do not change, because Phase 1 already exposes every field the reference needs.

### Context
- `crates/office-core/src/line.rs`: parses one transcript line. `Input` has no `todos`/`subject`/`taskId`/`status`, and `Raw` ignores `toolUseResult`. `reducer.rs:63` classifies only `TodoWrite` as Planning.
- `crates/office-core/src/office.rs`: `Session` (l.53) holds per-session state. `on_event` (l.315) and `timeline_event` (l.194) are the hooks for events. `views()` (l.693) builds `SessionView`; `started` comes from the registry `startedAt`, else the first ts. Archived done agents (`archived_done`) are **not** in `agents`, so the UI cannot sum session tokens itself.
- `crates/office-core/src/model.rs`: `AgentView.tokens` holds raw input/output/cache, deduped by message id. `quota.rs:18` `Usage::counted_tenths` is the 5-hour formula (input + cacheWrite + output, plus 10 % of cacheRead, in tenths). Tests never build `SessionView`/`AgentView` literals, so new fields are safe.
- Tests use temp-dir fixtures with `tool_use`/`result`/`append`/`session` helpers (`crates/office-core/tests/s18_core.rs`).
- **Evidence, desktop step list (2026-12-12, read-only grep, step text not copied):** 33 of the user's transcripts contain `tool_use` blocks named `mcp__ccd_turn__update_plan` (the Claude desktop app's step list). Verified shapes in a real transcript: (1) full list `"input":{"items":[{"content":"<step>","status":"pending|in_progress|completed"},…],"intro":"…","scope":"global|first_task"}` (items carry only `content` and `status`; `scope` was seen as `global` and `first_task`, meaning unknown, so it is ignored); (2) `"input":{"advance":true}`; (3) `"input":{"done":[3,4],"start":5}` (1-based indices). One transcript has 14 lists and about 20 advance/done/start calls. Some subagent transcripts also mention the tool; whether subagents really call it is unverified, so it is read from Main only (Open question 4).
- **Evidence, task tools:** the same 61 transcripts under `~/.claude/projects` have **0** `TodoWrite`/`TaskCreate`/`TaskUpdate` calls. Claude Code ≥2.1.268 offers these tools by default only up to Opus 4.7 / Sonnet 4.6 / Haiku 4.5. Newer models need `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, and `CLAUDE_CODE_ENABLE_TASKS=0` gives `TodoWrite` instead of the Task tools ([Track todos](https://code.claude.com/docs/en/agent-sdk/todo-tracking.md)). The task ID is not in the `TaskCreate` input. It comes back in the result's structured output `{task:{id,subject}}`, which the transcript stores as `toolUseResult` (seen 1947 times in the user's transcripts). `TaskUpdate` keys may come as `taskId`/`id`/`task_id` and `activeForm`/`active_form`, and `status:"deleted"` removes a task.
- `ui/src/scene/office.ts:687-730` `updateSign` counts `this.people` (Main included when it is on the floor). `ui/src/sidebar.ts:101-102` counts non-done subagents only, hence 4/4 vs 3/3. `ui/src/scene/floor-occupancy.ts` already has `mainOccupiesFloor`/`floorHasAgents`.
- `ui/src/main.ts:168-180` `refreshTopBar`: «Sesiones» = `store.listed()` (old sessions hidden) and «Te esperan» = `panel.cards()` (old sessions included, as README «Floors and teams» says). Scenario `stale`: listed F, Q, T, V = 4. Waiting: Q, T, V plus the hidden O (quiet) and X (no process) = 5. **That is correct by design, but nothing on screen explains it.**
- `src-tauri/src/lib.rs:18-79,117-140` holds the minimize layers: event, a 150 ms recheck behind `RECHECK_PENDING`, a 1 s `IsIconic` watch, `sync_window_state` and the toast restore (`toast.rs:119`). The event and the recheck use `window.is_minimized()`, which can be stale inside the callback (comment at l.120). A restore that lands while a recheck is already in flight is caught only by the 1 s watch. Logs carry ISO ms timestamps (`logging.rs`).
- `docs/product/agent-office-utilidad/build/slices.md:82-103`: AC42, 43, 44, 46, 47, 48, 51, 55 and 63 still say «pendiente». `S13-plan.md:287-295,333,381-393` records their passes, AC51 after its fix, and AC46 «permiso no confirmado en E2E».
- Phase 2 inputs: `ux/v4-legibility/screens.md` (before→after table, states, copy), `flows.md`, `critique.md`, `docs/plan-v3-redesign.md` (tokens, `capture-window.ps1`, `check-tokens.mjs`), ADR 0018. The CSP `style-src 'self' 'unsafe-inline'; img-src 'self' data:` already allows inline SVG built with `createElementNS`.
- **What Phase 1 delivered (S20, verified at `d3e18df`; Phase 2 base `d1a4b1a`).**
  - `SessionView.tasks?: TaskListView` is absent when the session has no source. `source` is `plan|todo|tasks|subagents`.
  - Item ids are `"1".."n"` for plan and todo, the task id for tasks, and the **agent id** for subagents. Subagent items take `subject` = description, else the role label. Their `activeForm` is null, they are never pending, and their `updatedAt` is 0.
  - `partial` can be true only for `tasks`. `more` counts the items beyond 50.
  - `countedTenths` exists on agents and on the session (archived agents included), plus `tokensPartial`. `startedAt` is unchanged.
  - F3 prints `sel tasks c/t p% src=<s> in=<id|-> partial=<yes|no>`, `sel inicio HH:MM · transcurrido <x>` (from `sessionElapsed` in `debug.ts`), `sel tokens …`, `fit ok|BAD` and `stage x,y WxH @dpr`.
  - `floorCounts(session, team)` (`scene/floor-occupancy.ts`) feeds the floor sign and the sidebar. `TopBarCounts.waitingHidden` drives «· N en viejas».
  - Scenario `tasks` prints `PHASE n` counting from 0, plus `EXPECT tasks …` and `EXPECT source …`.
- **UI today.** `topbar.ts` holds the counters, `#sidebar` the buildings and floors, `#stage` the scene, the floor sign and `#viewctl`. `Panel` (`#panel`) has the tabs Ahora, Consumo, Sesión and Opciones, a collapse pill, and `cards()` with focus restore by `data-fid`. `WaitPills` sits over the scene. `ui-kit.ts` has `el`, `mod`, `segBar`, `miniBar`, `blockRow` and `bigNum`. `capture-window.ps1` prints `accentPct`/`otherHuePct` (otherHue = hue outside 330..30, so green counts). `flow-graph.ts` contains the SVG namespace URL `http://www.w3.org/2000/svg`, which v4-AC19's URL check must allow.
- Memory followed: ADR 0002/0003 (transcripts only, core computes), 0004/0008 (budgets, render on demand), 0005 (no network), 0015–0017 (control), 0018 (v3 look; Phase 2 supersedes it in part). Lessons: focus restore by `data-fid`, `--hold` for final-state checks, «Tauri Window» class, cumulative debug counters.

### Constraints
- Read-only on `~/.claude` (the opt-in control is the only exception), no network, never open `*.key`. Step text (desktop step list `content`, task subjects, subagent labels) comes from the transcript and is shown only in the UI and in `office-dump`. It is never logged and never goes into notifications, `usage.log`, the debug log or `--metrics`.
- ADR 0001: no UI framework, no new npm or cargo dependencies. Core changes are additive: new fields use `#[serde(default)]`, and TS mirrors are optional.
- Existing tests stay unmodified and pass. New pure logic gets Rust unit tests; there is no TS test runner, so all new logic lives in the core.
- Budgets (AC29): CPU ≤3.0 % visible with default ambient, ≤1.0 % working and ≤0.3 % idle with `ambientFps: 0`, ≤0.3 % minimized; ≤500 MB private, ≤40 MB host, ≤400 draw calls, floor build ≤150 ms; render on demand.
- Phase 1 adds no visual redesign: the only visible changes are F3 lines, the sign/sidebar counts and one muted note in the top bar.
- Phase 2 must:
  - work at 1200x760 (the `tauri.conf.json` default) and at 1670x940, and degrade at 900x600;
  - meet WCAG AA and be reachable by keyboard;
  - use **one red accent and no green** (user, 2026-12-12): red dot = working, grey ring = waiting or idle, white check = done, and status is never shown by color alone;
  - take icons only from a set whose license allows it (Lucide chosen, [license](https://github.com/lucide-icons/lucide/blob/main/LICENSE): ISC, plus an MIT notice for the icons derived from Feather), vendored as inline SVG together with the license file. Unlicensed images (Pinterest) are declined;
  - leave `crates/` and `src-tauri/` unchanged.

### Files to touch
**Phase 1 (21)**
- `crates/office-core/src/tasks.rs` (create): `TaskBoard`, the pure step-list state (desktop list, todo, tasks, subagent fallback).
- `crates/office-core/src/lib.rs` (modify): `pub mod tasks;`.
- `crates/office-core/src/line.rs` (modify): plan/task inputs, `toolUseResult`, new `LineEvent`s.
- `crates/office-core/src/model.rs` (modify): `Tokens::counted_tenths`, `TaskStatus`/`TaskSource`/`TaskItemView`/`TaskListView`, new `AgentView`/`SessionView` fields.
- `crates/office-core/src/reducer.rs` (modify): Task tools → Planning; `view()` fills `counted_tenths`.
- `crates/office-core/src/office.rs` (modify): `Session.tasks`, event wiring, header fields.
- `crates/office-core/tests/tasks.rs` (create): unit and integration tests.
- `ui/src/types.ts` (modify): mirrors.
- `ui/src/debug.ts` (modify): three `sel …` F3 lines.
- `ui/src/scene/floor-occupancy.ts` (modify): `floorCounts`.
- `ui/src/sidebar.ts`, `ui/src/scene/office.ts` (modify): both use `floorCounts`.
- `ui/src/topbar.ts`, `ui/src/main.ts`, `ui/src/styles.css` (modify): «· N en viejas» note.
- `src-tauri/src/lib.rs`, `src-tauri/src/toast.rs`, `src-tauri/src/commands.rs` (modify): `via` logging, `IsIconic` truth, recheck re-arm.
- `scripts/simulate.mjs` (modify): scenario `tasks` (kinds plan, tasks, todo, subagents, mixed, none).
- `scripts/restore-probe.ps1` (create): programmatic restores plus log correlation.
- `docs/product/agent-office-utilidad/build/slices.md` (modify): coverage rows and the S20 row.

**Phase 2 (final, 36 files; no file is edited by both lanes)**

*Claude lane (`functional`), 13 files:*
- `ui/src/view-models.ts` (create): the cross-lane contract. Holds the model types and the pure functions from session, quota and timeline data to card models (Design decisions «Phase 2 contract»).
- `ui/src/dashboard.ts` (create): `Dashboard`. Mounts the cards into their regions, re-renders each one by signature with focus restored by `data-fid`, and switches views.
- `ui/src/topbar.ts` (modify): rewritten as `TopNav` (brand, tabs, bell, control chip, gear). The counters strip goes.
- `ui/src/main.ts` (modify): wiring, the views, ambient only while the scene is visible, and the Spanish empty state.
- `ui/src/panel.ts` (modify): renders «Te esperan» as compact cards inside `#decisions`. Tabs, header, collapse pill and footer go.
- `ui/src/control.ts`, `ui/src/perm-card.ts` (modify, layout only): class hooks for compact cards and `permSummary(h)`. No behavior change.
- `ui/src/timeline.ts` (modify): `latest(sessionId, n)` and `entrySentence(entry)`.
- `ui/src/usage-panel.ts` (modify): the `latest()` accessor. It is mounted in the Consumo view.
- `ui/src/pills.ts` (delete): the decision cards replace it.
- `scripts/simulate.mjs` (modify): scenario `v4-demo`.
- `README.md`, `docs/product/agent-office-utilidad/build/slices.md` (modify).

*Codex lane (`graphics`), 23 files:*
- `ui/index.html` (modify): region skeleton, `lang="es-AR"`, Spanish `#viewctl` labels.
- `ui/src/styles.css` (modify, sole owner).
- `ui/src/tokens.json`, `ui/src/theme.ts` (modify): sans stack and `--sans`, radii, sizes, new contrast pairs.
- `ui/src/ui-kit.ts` (modify): `card()` and `ring()`. Existing exports stay unchanged.
- `ui/src/icons.ts`, `ui/src/icons/LICENSE-lucide.txt` (create).
- `ui/src/cards/{workflow,agents,stepper,trace,progress,resources,summary}.ts` (create, 7 files): DOM from the models.
- `ui/src/scene/labels.ts`, `scene/office.ts`, `scene/fibers.ts`, `scene/renderer.ts` (modify): callouts, compact sign, dashed links, no frame while the stage has zero size.
- `ui/src/debug.ts` (modify): F3 `layout` line, and `elapsed` imported from `view-models.ts`.
- `scripts/check-tokens.mjs`, `scripts/capture-window.ps1` (modify): sans rules, and a `-Size WxH` option.
- `docs/decisions/0020-visual-direction-v4-reference-dashboard.md` (create), and the Status line only of `docs/decisions/0018-visual-direction-v3-dark-console.md` (modify).

### Out of scope
- Phase 1: any layout or visual change beyond the items listed, `README.md` (it has the user's uncommitted fix; README updates move to Phase 2), new config keys, hooks or control changes, and parsing tasks out of subagent `TodoWrite`.
- Phase 1: reading `update_plan` from subagent transcripts, and writing or enabling any task tool or environment variable for the user.
- Phase 2: any change under `crates/` or `src-tauri/`, new config keys, new IPC commands, Windows notification text, and a per-turn start (Open question 3).
- Both phases: launching or creating workflows («+ Nuevo Workflow»), CPU/RAM/GPU per agent (agents are not processes), estimated remaining time, «Impacto», avatar/accounts, web fonts, CDN icons, Pinterest or other unlicensed images.

### Acceptance criteria
Setup **R**: `node scripts/simulate.mjs --root $tmp --scenario <x> [--hold]`, then the app with `AGENT_OFFICE_CLAUDE_DIR=$tmp` at 1200x760. **D**: `cargo run -p office-core --bin office-dump -- --once` with the same env. Back up and restore `%APPDATA%\agent-office\config.json` when you change it, and never point tests at the real `~/.claude`.

**Phase 1**
- AC1: Build and tests pass, and no existing test changed. Check: `cargo test -p office-core`; `cargo test -p agent-office --lib`; `npm --prefix ui run build`; `node scripts/check-tokens.mjs`; `git diff --name-only --diff-filter=MD 57c4 -- crates/office-core/tests`. Pass: all exit 0, `TOKENS ok`/`STYLE ok`/`CONTRAST ok` print, and the diff prints nothing.
- AC2: Task parsing is unit-tested. Check: `cargo test -p office-core --test tasks -- --list`, then run it. Pass: all of the tests named in step 4 exist (≥35, including the plan and subagent tests) and pass.
- AC3: Task tools give the right progress live. Check: R `tasks --kind tasks --hold`; at each `EXPECT tasks c/t p in_progress=<id|none>` line the scenario prints, run D within 3 s. Pass: the selected session's `tasks` has `source:"tasks"`, `completed`=c, `total`=t, `percent`=p and the in-progress item id, for every phase: 0/5 0, 1/5 20 in=2, 2/5 40 in=3, 4/4 100 none (task 4 deleted).
- AC4: `TodoWrite` gives the same phases. Check: AC3 with `--kind todo`. Pass: the same numbers with `source:"todo"`, and items in list order with ids `"1".."n"`.
- AC5: Without any step source nothing is invented. Check: R `tasks --kind none --hold` (a Main-only session with no list and no subagent), then D, then F3 with that session selected. Pass: that session in D has no `tasks` key, and F3 shows `sel tasks -`.
- AC6: F3 shows the selected session's data. Check: R `tasks --kind tasks --hold` at phase 2, select its building, press F3, wait 70 s. Pass: `sel tasks 2/5 40% src=tasks in=3 partial=no`. `sel inicio HH:MM · transcurrido <x>` has HH:MM = D `startedAt` in local time, `<x>` = now − startedAt (±1 min), and it advances after 70 s.
- AC7: Counted tokens match the 5-hour formula and include archived agents. Check: R `overflow --hold`, then D; F3 on its busiest session. Pass: for every agent in D, `countedTenths` = (input + cacheWrite + output)·10 + cacheRead. Each session's `countedTenths` ≥ Σ of its agents' values, and equal when `archivedDone` is 0. F3 `sel tokens <total> · <rol> <p>% …` lists the top 3 by `countedTenths`, with p = agent/session·100 to one decimal. The unit test `session_total_includes_archived` passes.
- AC8: The floor sign and the sidebar use one rule. Check: R `multi-team`, select team0 and open each floor that has agents; then R `static`, session static0, General floor. Pass: on every floor the sign's big `w / n` equals that floor row's `w/n` and its aria-label «<Equipo>: w trabajando de n». n counts Main when it is drawn on that floor plus the present non-done subagents with a room there. The sign's «n agentes» uses the same n. On static0 General both show `<0|1> / 1`.
- AC9: «Te esperan» vs «Sesiones» is explained. Check: R `stale`, then D; toggle «Mostrar sesiones viejas (3)». Pass: before the toggle the top bar shows «Sesiones 4» and «Te esperan 5 · 2 en viejas». Its `title` says «2 son de sesiones viejas ocultas». 5 = D sessions with `wait` ≠ null and status ≠ closed, and 2 = those of them with `stale` ≠ null. After the toggle: «Sesiones 7», «Te esperan 5» with no note.
- AC10: Programmatic and real restores are prompt. Check: debug build, `AGENT_OFFICE_LOG=debug`. Run `pwsh scripts/restore-probe.ps1 -Mode show9 -Count 10` and `-Mode show4 -Count 10`. By hand: 5 taskbar restores, 5 Win+D then taskbar, 5 Alt+Tab, and 3 toast clicks (R `waiting-permission` while minimized). Pass: each attempt has exactly one `minimized true` and one `minimized false … via=<v>` line, and one `restore watch stopped`. The `minimized false` comes ≤300 ms after the restore (the probe prints `delayMs`), with `v` ∈ {event, recheck, toast, sync}, never `watch`. F3 `frames` grows after each restore.
- AC11: The investigation is on record. Check: read `## Verification` of this plan. Pass: a table gives the baseline (before step 9's fix) and the after values per restore method: samples, max/median delay and `via` counts. One sentence answers «are real restores affected?».
- AC12: Minimized cost holds. Check: `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60` while minimized, after AC10. Pass: `cpuPercent` ≤0.3.
- AC13: The coverage table is current. Check: `rg -n "^\| AC(42|43|44|46|47|48|51|55|63) " docs/product/agent-office-utilidad/build/slices.md`; `rg -n "\| pendiente \|$" docs/product/agent-office-utilidad/build/slices.md`; `rg -n "^\| S20 " docs/product/agent-office-utilidad/build/slices.md`. Pass: the nine rows read as in step 12, there is 0 «pendiente», and the S20 row exists.
- AC14: Nothing is written and nothing leaks. Check: R `tasks --kind tasks --hold` until phase 4, and again with `--kind plan` until phase 3 (steps named `SUBJ-n`) and `--kind subagents` (agent descriptions `SUBJ-n`), then `Get-FileHash` of every file under `$tmp` before and after 3 min of app use (F3, tabs, selection). Then run the `rg` check that `usage.log` and `$dlog` contain none of the scenario's subjects (`SUBJ-`). Pass: the hashes are identical, there are no new files, and there are 0 matches.
- AC15: Control and budgets do not regress. Check: control on with `AGENT_OFFICE_SETTINGS_PATH` in a throwaway folder; `control --step a`, `control --step b`, `perm --tool bash`, `perm --tool bash --sub`, `perm --tool huge`; then a release build with `measure-resources.ps1 -ProcessId <pid> -Seconds 60` (S17 method). Pass: the cards answer, approve or reject, and show «Decidir en Claude», the countdown and `toolong` read-only as before. `HOOK-END exit=0` and `MATCH` match the choice. CPU is `static` default ambient ≤3.0, `multi-team` `ambientFps:0` ≤1.0, `static --idle` `ambientFps:0` ≤0.3 and minimized ≤0.3. Memory is `privateMB` ≤500 and `hostPrivateMB` ≤40; `overflow` gives F3 `calls` ≤400 and `build` ≤150 ms.

**Phase 2.** Setup **V**: R with `v4-demo --hold [--with-hook]`. It prints `PHASE n` from 0, and PHASE 2 is the final state. That state has:
- session «Rediseño legibilidad» (project `agent-office`), whose Main holds an `update_plan` list «Analizar, Planificar, Ejecutar, Revisar, Finalizar» → `source:"plan"`, 2/5 40, in=3;
- 4 subagents on the Software floor: 2 returned (done), 1 working, 1 present and idle. The working one has a Bash permission pending;
- session «Paleta actual», waiting on a question, and session «Script de backups», idle.

With `--with-hook` and the control on, the permission and the question run the installed hooks (as `perm --tool bash --sub` and `control --step a` do), so both cards stay interactive until the hook timeout. **V1670**/**V1200**/**V900** = V plus `pwsh scripts/capture-window.ps1 -Name agent-office -Size 1670x940|1200x760|900x600`, where `-Size` sets the client area in logical px.
- AC16: Side-by-side fidelity. Check: V1670 and V1200 with `--with-hook`, `-Out v4-1670.png` and `-Out v4-1200.png`, each placed next to the reference. Pass: every item of «Reference checklist» holds at both sizes (a ticked table in `## Verification`). The full-window stats give `accentPct` 1–10 and `otherHuePct` ≤0.5, so there is no green. The user approves the pair.
- AC17: Regions and order. Check: V1670, F3, and DevTools (debug build) bounding boxes. Pass: F3 shows `layout <w>x<h> cols=3 scroll=no hscroll=no regions=10/10`. `#topnav`, `#wf-active`, `#wf-agents`, `#wf-flow`, `#stage`, `#decisions`, `#trace`, `#progress`, `#resources` and `#summary` exist. The left column is `#wf-active` over `#wf-agents`, the center is `#wf-flow` over `#stage`, the right is `#decisions` over `#trace`, and the bottom row is `#progress`, `#resources`, `#summary` from left to right.
- AC18: Typography. Check: `getComputedStyle` in DevTools on body, `.card__title` and `.num`; `node scripts/check-tokens.mjs`; `rg -n "@font-face|\.woff2?|\.ttf" ui/src ui/index.html`. Pass:
  - body `font-family` starts with `"Segoe UI Variable"`;
  - card titles are 18–20 px, weight 600, in sentence case;
  - `.num` uses `tabular-nums`;
  - the `rg` finds 0 matches;
  - `STYLE ok` passes with the new rules (`font`/`font-family` only through `var(--sans)`, `var(--mono)` or `inherit`, and «Segoe» only in `tokens.json`).
- AC19: Icons are licensed and local. Check: `ui/src/icons/LICENSE-lucide.txt`; `rg -nP "https?://(?!www\.w3\.org/2000/svg)" ui/src ui/index.html --glob "!**/LICENSE*"`; DevTools `document.querySelectorAll(".card__title svg[aria-hidden=true][stroke-width='1.5']").length` and `document.querySelectorAll("img").length`. Pass: the file is the Lucide LICENSE verbatim (ISC plus the Feather MIT notice). The `rg` finds 0 matches. The DevTools counts are 8 and 0 (one icon per card title).
- AC20: Data honesty. Check: V; R `tasks --kind none --hold`, `--kind subagents --hold` and `--kind tasks --hold` (PHASE 3); R `usage-climb` (while `scanning`); D for each; `rg -n "CPU|RAM|GPU|Nuevo Workflow|Impacto|restante" ui/src`. Pass:
  - the `rg` finds 0 matches;
  - `none`: `#wf-flow` and `#progress` show «Esta sesión no tiene lista de etapas», with no stepper, %, bar or «Etapas» row, and `#summary` shows only «Tiempo transcurrido»;
  - `subagents`: the `#wf-flow` title is «Etapas (subagentes)» and it has 3 steps (1 done, 2 current, none pending) labelled `SUBJ-n`. The progress card shows «1 / 3 subagentes» and the row reads «Etapas (subagentes) 1 / 3», never plain «Etapas»;
  - `tasks` PHASE 3: «100%», «4 / 4 etapas», 20 of 20 cells red;
  - with no estimate, the window ring shows «sin estimación» and no number;
  - every number on screen equals its data-map field in D or in the quota, and the progress figures equal F3 `sel tasks`.
- AC21: Pending decisions keep S13/S14. Check: control on, with `AGENT_OFFICE_SETTINGS_PATH` in a throwaway folder. From `#decisions`, run `control --step a`, `control --step b`, `perm --tool bash`, `perm --tool bash --sub`, `perm --tool bash300`, `perm --tool huge`, `waiting-readonly` and `waiting-finished`. Pass:
  - Aprobar/Rechazar give `MATCH allow|deny`, and answers give `HOOK-END exit=0` with a `MATCH` that matches the choice;
  - «Decidir en Claude», «Contestar en Claude», «Ir a Claude», «Ir a Opciones», «Reintentar canal», the countdowns and every read-only reason behave as before;
  - a one-line command of ≤120 chars shows Aprobar/Rechazar on the compact card. `bash300` and `huge` open the full card by themselves, or show it read-only (`toolong`);
  - an interactive question opens by itself and never collapses another card;
  - the badge equals `panel.cards().length`.
- AC22: Bell. Check: V from each view; then an empty root. Pass: the red dot shows iff `panel.cards().length` > 0, and the aria-label is «N te esperan». Enter or click shows Centro de control, scrolls `#decisions` into view and focuses the first card head. With an empty root there is no dot and the label is «Nadie te espera».
- AC23: Navigation. Check: keyboard only. Tab to the nav, use the arrows and Home/End across «Centro de control», «Sesiones», «Agentes», «Trazabilidad», «Consumo», then Tab to the gear. Pass:
  - `role=tablist`, exactly one tab with `tabindex=0`, and a visible 2 px focus ring;
  - Sesiones shows the buildings, floors and stale toggle; Agentes the flow graph and causes; Trazabilidad the full timeline; Consumo the 5-hour module and the rankings; the gear opens Opciones, where the control can be activated or undone;
  - the «Control activo» / «Control sin respuesta» chip shows only while the control is on, and it opens Opciones.
- AC24: Session selection from the dashboard. Check: V, the `#wf-active` switcher (`data-fid="wf-switch"`). Pass: it lists `store.listed()`. Picking another session updates every card and the scene within 1 s, and focus stays on the switcher.
- AC25: Scene callouts. Check: V on the Software floor; then R `multi-team`, team0, each floor. Pass:
  - each floor has as many callouts as `floorCounts(session, team).present` (the sign's n), and none over empty rooms;
  - the working callout shows the role, a red dot and «En ejecución» in accent. The other present agents show a grey ring and «En espera» or «Inactivo»;
  - stage crop stats give `otherHuePct` ≤0.5;
  - links are dashed and turn red when the child works, and the working room is filled red with its halo;
  - with `ambientFps:0`, F3 `frames` does not change while idle.
- AC26: Stepper and progress. Check: V at PHASE 2, then F3. Pass:
  - 5 steps labelled Analizar…Finalizar: steps 1–2 are red-filled circles with a white check, step 3 a red ring with «3», steps 4–5 grey rings with their numbers;
  - connectors are red up to step 3 and grey after;
  - the progress card shows «40%» and «2 / 5 etapas», with 20 cells of which 8 are red, and its aria text reads «2 de 5 etapas completadas»;
  - F3 shows `sel tasks 2/5 40% src=plan in=3 partial=no`.
- AC27: Rings and summary. Check: V; R `usage-climb --threshold 80`; F3. Pass:
  - «Ventana 5 h» = `estimatedPercent`, rounded;
  - «Esta sesión» = this session's `percentTenths/10` in `rankings.sessions`, else «fuera del ranking»;
  - «Caché» = cacheRead/(input + cacheWrite + cacheRead) of the window usage, else «sin uso»;
  - each ring has `role=img` and the aria-label «<label>: N %»;
  - «Resumen» shows «2 etapas completadas», «1 etapa en ejecución» and «2 etapas pendientes», plus the red-bordered box «Tiempo transcurrido»;
  - that box equals the `#wf-active` «Transcurrido» and F3 `sel inicio … transcurrido <x>`, and «Inicio» equals the F3 HH:MM.
- AC28: Sizes. Check: V1200, V900 and V1670 with F3. Pass:
  - V1200: `layout … cols=3 scroll=no hscroll=no`, `fit ok`, and an F3 `stage` of ≥560x340 logical px (physical ÷ dpr). Every region is visible with no window scroll; cards may scroll inside;
  - V900: `cols=1 hscroll=no`. The order is `#wf-active`, `#decisions`, `#wf-flow`, `#stage`, `#progress`, `#wf-agents`, `#trace`, `#resources`, `#summary`, and Tab reaches every region;
  - V1670: `cols=3`.
- AC29: Contrast and motion. Check: `node scripts/check-tokens.mjs`; reduced motion. Pass:
  - `CONTRAST ok`, including the new text pairs `text`/`text2`/`muted` on `surface` and `accentStrong` on `surface2`, and the new UI pairs `muted`/`accent` on `surface` and `text` on `accent`;
  - `STYLE ok`, which means no `infinite`;
  - with reduced motion, no CSS animation or transition runs.
- AC30: Budgets and render on demand. Check: AC15's control runs and release-build budgets (S17 method) with V, run by Codex. Then F3 `frames` before and after each of: 30 s idle with `ambientFps:0`, 30 s minimized, 30 s with reduced motion, and 30 s on the Consumo view with default ambient. Pass: AC15's limits hold, `frames` does not change in any of the four cases, and `overflow` gives `calls` ≤400 and `build` ≤150 ms.

**Phase 1 additions (IDs at the end; they belong to Phase 1)**
- AC32: The desktop step list is parsed. Check: R `tasks --kind plan --hold`; at each `EXPECT tasks c/t p in_progress=<id|none>` line, run D within 3 s. Pass: the selected session's `tasks` has `source:"plan"`, items in list order with ids `"1".."n"`, and for each phase: a 5-item list with step 1 in progress (`intro`/`scope` present) 0/5 0 in=1; `{"advance":true}` 1/5 20 in=2; `{"done":[2,3],"start":4}` 3/5 60 in=4; a new 4-item list replacing it (2 completed, 3rd in progress) 2/4 50 in=3; a final `{"advance":true}` with step 4 pending after 3 3/4 75 in=4. The lines `{"advance":true}` and `{"done":…}` sent before any list leave `tasks` absent (unit test `plan_marks_without_list_ignored`).
- AC33: Source order holds. Check: R `tasks --kind mixed --hold` (one session that, in order, launches 2 subagents with one returned; writes a `TodoWrite` list; writes an `update_plan` list; then sends `update_plan` with `items:[]`); D after each `EXPECT source <s>` line. Pass: `source` is `subagents` (1/2 50), then `todo`, then `plan`, then `todo` again (an empty desktop list falls back, it does not show 0 %). A `TaskCreate` list written after the plan list does not displace `plan`.
- AC34: The subagent fallback is honest. Check: R `tasks --kind subagents --hold` (Main launches 3 subagents, one returns, two work), then `overflow --hold`, then D. Pass: `source:"subagents"`, `total` 3, `completed` 1, `percent` 33, `inProgress` 2, one item per subagent in launch order with `status` completed or in_progress and never pending; F3 shows `src=subagents`. In `overflow`, `total` = the number of subagents including `archivedDone`. A Main-only session has no `tasks` key.
- AC31: Docs. Check: `rg -n "Centro de control|etapas|Lucide" README.md`; ADR 0020 exists; `rg -n "^- Status" docs/decisions/0018-*.md`; `rg -n "^\| S21 " docs/product/agent-office-utilidad/build/slices.md`. Pass:
  - the README describes the dashboard regions and the nav, the order of the step sources (desktop step list, `TodoWrite`/Task tools, subagents) with the «Etapas (subagentes)» label, the single red accent, and the Lucide license;
  - ADR 0020 supersedes 0018 in font, panel shape and layout, and 0018's Status says «superseded in part by 0020»;
  - the S21 row exists in `slices.md`.

**Phase 2 additions (IDs at the end; they belong to Phase 2)**
- AC35: Hidden waits stay disclosed. For Phase 2 builds, AC35 replaces AC9, because the top bar no longer exists. Check: R `stale`, D; then toggle «Mostrar sesiones viejas (3)» in the Sesiones view. Pass:
  - before the toggle, the «Sesiones» tab shows the count 4 and Decisiones shows the badge 5 with «· 2 en viejas» and the `title` «2 son de sesiones viejas ocultas»; the bell reads «5 te esperan»;
  - after the toggle, the count is 7, the badge is 5, and there is no note.
- AC36: Long and partial step lists. Check: R `v4-demo --long --hold`, then `v4-demo --partial --hold`, with F3 each time. Pass:
  - `--long` (12-step plan, steps 1–5 completed, step 6 in progress): 7 slots, namely «✓ 3», steps 4–8 with step 6 current, and «+4». Full labels are in `title`. F3 shows `sel tasks 5/12 41% src=plan in=6`;
  - `--partial` (Task tools, with one update to an unseen id `7`): the placeholder step reads «Etapa 7», the progress meta reads «lista parcial» with a `title`, and F3 shows `src=tasks … partial=yes`.
- AC37: Phase 2 leaves the core and the host untouched. Check: `git diff --name-only d1a4b1a -- crates src-tauri`; AC1's commands. Pass: the diff prints nothing; AC1 passes.

## Design decisions and trade-offs
- **Task list in the core, in the session header.** `TaskBoard` lives in `tasks.rs` and is fed by `Session::on_event`. `views()` exposes `SessionView.tasks: Option<TaskListView>`, capped at 50 items. The header already changes on every message (`last_activity_at`), so this adds no delta traffic. Rejected: an on-demand IPC command like the timeline (extra command, state and staleness for a small list) and parsing in the UI (no tests, breaks ADR 0003).
- **Step sources and their order (user decision, 2026-12-12).** `SessionView.tasks.source` is `plan|todo|tasks|subagents`, and per session the view takes the first source that has data: (a) `plan`, the desktop step list, i.e. `mcp__ccd_turn__update_plan` calls of **Main**, with the latest state after applying every call in transcript order; (b) `todo`/`tasks` (below); (c) `subagents`. A source with no items counts as absent, so an `update_plan` with `items:[]` falls back to (b) or (c) and never shows 0 %. Plan semantics: `items` replaces the whole list (`content` → `subject`, ids `"1".."n"`, an unknown `status` → pending; `intro` and `scope` ignored); `{"advance":true}` completes the in-progress step (if any) and puts the first pending step after it, else the first pending one, in progress; `{"done":[…]}` completes those 1-based steps, then `{"start":m}` puts step m in progress (out-of-range indices ignored, other steps untouched); with several keys in one call the order is list, advance, done, start. Calls before any list are ignored. `subagents` fallback: each subagent of the session (`Session.subs`, archived done ones included) is a step in launch order, label = its description, else its role; **completed** when its activity is Done (its report returned), otherwise **in progress**; never pending. It is computed in `views()` by a pure function and holds no state. Rejected: showing the fallback beside a real list (two progress bars would confuse), and a user-set preference between sources (more config for no gain).
- **Sources (todo/tasks).** Task tools (`TaskCreate`/`TaskUpdate`) from **any** transcript of the session update one board, since the Task list is per session and subagents use it. `TodoWrite` is a whole-list replacement per agent, so it is read from **Main only**. When both exist, (b) shows the board with the latest update (`source`). IDs: Task tools use `toolUseResult.task.id`, falling back to `#<digits>` in the result's first line; `TodoWrite` uses 1-based positions. Status: `pending`/`in_progress`/`completed`, `deleted` removes the task, and anything else is ignored. If an update names an unknown id, a placeholder item (`subject: None`) is added and the board is marked `partial` (the create came before the read window). `percent` = ⌊completed·100/total⌋ (2/5 → 40, the reference). An empty board gives `None`, never 0 %.
- **Counted tokens.** `Tokens::counted_tenths()` uses the same formula as `quota::Usage::counted_tenths` (a test asserts equality, lesson 2026-11-28 about one function). It is exposed as `AgentView.countedTenths` and `SessionView.countedTenths` (all agents, archived included), plus `tokensPartial`. The share is `agent/session` in the UI, a single division.
- **Start and elapsed.** `SessionView.startedAt` already exists. Elapsed is `now − startedAt` and is formatted in the UI; no core field is added. See Open question 3 about long-lived sessions.
- **One floor-count rule:** «the people you see on that floor». n = Main when `mainOccupiesFloor` is true for that floor, plus the non-done subagents of that team with a room there (the `floorHasAgents` filter). w = those whose activity is in `WORKING`. A single `floorCounts(session, team): {working, present}` feeds the sign, the sidebar text, the blocks and the aria-label, and the sign stops counting scene `person.working`. Rejected: dropping Main everywhere, which leaves the General floor «0 / 0» while Main works there.
- **«Te esperan» keeps counting old sessions** (README rule: a forgotten wait must stay visible). The fix is disclosure, not a new count: a muted `· N en viejas` note plus a `title`.
- **Restore watch.** First instrument, then fix. `apply_minimized(window, min, via: Via)` logs `minimized {min} via={event|recheck|watch|sync|toast}`; AC100 of S2 still finds `minimized false`. The fix uses `real_minimized` (`IsIconic`, accurate on any thread and already used by the watch) in the event handler, the recheck and `sync_window_state`, with `window.is_minimized()` as the non-Windows fallback. The recheck becomes re-armable: every event bumps `RECHECK_GEN`, at most one thread runs, and it re-checks until the generation stays the same for 150 ms. The 1 s watch stays as a last resort. Rejected: a shorter watch period, because it only hides the race.
- **Phase 2 look (ADR 0020, written by Codex).**
  - **Colors:** near-black, with one accent `#c42b2b` for fills and borders and `#e04848` for text. **No green.**
  - **Marks:** red dot = working; grey ring (`--muted`, ≥3:1 on `--surface`) = waiting or idle; white check = done. A text label always sits beside a mark.
  - **Stepper:** done = red fill with a white check, current = red ring with its number, pending = grey ring with its number (Open question 9).
  - **Cards:** 1 px `--line` border, `--radius` 8 px, 16 px padding, 12 px gap.
  - **Type:** `--sans` is `"Segoe UI Variable", "Segoe UI", system-ui, sans-serif`. Sizes are 14 px body, 12 px meta, 18 px titles weight 600 (20 px at ≥1440 px) and 36–40 px hero numerals with `tabular-nums`. Mono stays for commands only.
  - **Icons:** Lucide path data in `icons.ts`, built with `createElementNS`, stroke 1.5, round caps and joins, `aria-hidden`. The logo is our own 3-square SVG. The CSP does not change.
  - **Grid:** columns `minmax(240px,22fr) minmax(0,54fr) minmax(280px,24fr)`. The nav is 52 px. The bottom row is a 3-column sub-grid `38fr 28fr 34fr`, 150 px tall at heights ≥880 and 120 px below. At heights below 820, rows shrink to 28 px, the description is clamped to 2 lines and the trace shows 4 entries. Below 1000 px width, everything collapses to one column in the order of AC28.
  - **Scene:** callouts are DOM plates in `#overlay`, anchored to the agent's room desk, with a CSS leader line. They are repositioned only on camera change and on delta, never per frame, and add no draw calls. Links are the existing fibers with `LineDashedMaterial`, at the same draw-call count. The floor sign stays as a compact plate (v4-AC8 still holds). Rings are static SVG.
  - Rejected: a UI framework (ADR 0001), web fonts, icon images, and callouts that follow walking people (a DOM write per frame).
- **Phase 2 structure.** The data and the look are split along the lanes.
  - **Claude:** `view-models.ts` turns `SessionView`/`QuotaUpdate`/`TimelineEntry[]` into plain models. Formatting lives there and nowhere else (`elapsed`, `hhmm`, `k` numbers, Spanish status words). `Dashboard` renders each region with Codex's `render*` function when the model's `JSON.stringify` signature changes, then restores focus by `data-fid`.
  - `Panel` keeps all S13/S14 logic and renders the decision cards into `#decisions`. `TopNav` replaces the counters strip. The views (Sesiones = `renderSidebar`, Agentes = `FlowPanel`, Trazabilidad = `TimelineTab`, Consumo = `usagePanel`, Opciones = `OptionsTab`) render into `#view` while `#dash` is hidden, and then ambient is off.
  - **Removed, each one still reachable elsewhere:** the counters «Sesiones/Trabajando/Te esperan/Límite 5 h» (now the Sesiones tab count, the bell, the Decisiones badge and the window ring), the panel collapse pill, and `WaitPills` (each decision card selects its session).
  - The models are thin mappings of Phase 1 core fields, with no parsing or state. They are checked through v4-AC20/AC26/AC27/AC36 against D and F3, since there is no TS test runner.
  - Rejected: models in the core (presentation text, and the quota and the timeline are separate channels), and one subscription per card (more listeners and redraws).
- **Phase 2 contract.** `ui/src/view-models.ts` belongs to Claude and is imported by Codex. Any change to it gets a new hash and a note in the Obsidian note.
  ```ts
  export type Mark = "work" | "wait" | "done";
  export interface WorkflowModel { sessionId: string; title: string; project: string; status: SessionStatus; statusText: string; description: string | null;
    stepsLabel: string | null; steps: { completed: number; total: number } | null; agents: number; start: string; elapsed: string; sessions: { id: string; label: string }[] }
  export interface AgentRowModel { id: string; name: string; mark: Mark; statusText: string; share: number; percentText: string; tokensText: string }
  export interface StepModel { label: string; title: string; n: number | null; state: "done" | "current" | "pending" | "more" }
  export interface FlowModel { title: string; steps: StepModel[]; empty: string | null; aria: string }
  export interface ProgressModel { percentText: string | null; countText: string | null; filled: number; meta: string | null; metaTitle: string | null; aria: string; empty: string | null }
  export interface RingModel { key: "window" | "session" | "cache"; label: string; percent: number | null; text: string; aria: string }
  export interface SummaryModel { lines: { mark: Mark; text: string }[]; elapsed: string; empty: string | null }
  export interface TraceModel { items: { time: string; mark: Mark | "alert"; agent: string; title: string; detail: string }[]; more: boolean }
  // Codex, ui/src/cards/<x>.ts: export function render<X>(host: HTMLElement, m: <X>Model, h?: <X>Handlers): void
  // Handlers: workflow { onSession(id: string) }, trace { onAll() }, resources { onConsumo() }. Agents take { rows, more, archived }.
  ```
  Each renderer replaces the host's children with `ui-kit.card(host, { title, icon, meta })` plus its body, and sets a stable `data-fid` on every focusable element (`wf-switch`, `trace-all`, `res-open`). Every class that Claude's DOM uses (`.dcard*`, `.nav*`, `.view`, `.badge`, `.note`) is listed in the Obsidian note, and Codex styles it.
- **Phase 2 data map.**
  - **Workflow activo:**
    - title and project from `sessionNames()`;
    - a pill by `status`: «En ejecución», «Te espera», «Inactiva» or «Cerrada»;
    - a description: the in-progress item's `activeForm`, else its `subject`, else Main's activity in Spanish;
    - row «Etapas» or «Etapas (subagentes)» c / t, only when `tasks` exists;
    - row «Agentes» = Σ over the catalog teams of `floorCounts(s, team).present` (the same rule as the callouts);
    - rows «Inicio» `hhmm(startedAt)` and «Transcurrido» `elapsed(now − startedAt)`, with the same rules as F3, so `debug.ts` imports `elapsed`;
    - a switcher over `store.listed()`.
  - **Agentes y consumo:** «Claude» (Main) first, then the subagents by `startedAt`, at most 6, then «+N más» and «N terminados archivados» (`archivedDone`). Each row has a mark (`WORKING` → work, `done` → done with «Terminó», other activities → wait), the status in Spanish, a share bar, «p %» (`countedTenths/session.countedTenths`, whole number) and «N k» (`countedTenths/10 000`, one decimal with a comma).
  - **Flujo / etapas:** `tasks.items`. The title is «Flujo del workflow», or «Etapas (subagentes)». Labels come from `subject`, else «Etapa <id>». With more than 7 items it shows the 7 slots of AC36.
  - **Progreso global:** `percent`, «c / t etapas» (or «subagentes»), and 20 cells with `floor(percent/5)` filled. The meta reads «lista parcial» when `partial`, or «actualizada hace N h» when the source is not `subagents` and the list is more than 1 h old.
  - **Consumo (ventana de 5 h):** the 3 rings of AC27, «Ver consumo» → Consumo view.
  - **Resumen:** completed, in progress, and pending = total − completed − inProgress (for `subagents`: «terminados»/«trabajando», no pending row), plus the «Tiempo transcurrido» box.
  - **Decisiones pendientes:** `panel.cards()`, with a badge and the «· N en viejas» note (v4-AC35). A compact card shows an icon, the session name, the meta line («<tool> · <rol>», «Pregunta · <rol>», «Terminó su turno») and its actions:
    - an interactive permission whose `permSummary` is one complete line ≤120 chars → Aprobar/Rechazar, the countdown, «Decidir en Claude» and «Ver detalle»;
    - any other interactive permission, and every interactive question → the full card, opened by itself (pinned rule, lesson 2026-12-12);
    - read-only → the reason line plus its buttons;
    - finished → «Ir a Claude».
  - **Trazabilidad del progreso:** `timeline.latest(id, 6)`. The newest entry gets `work` while the session works, error/limit entries get `alert`, the rest `done`. «Ver todo» → Trazabilidad view.
- **Reference checklist (AC16):**
  1. logo and «Agent Office»;
  2. centered tabs, with the active one outlined in red;
  3. bell with a red dot;
  4. «Workflow activo» with title, project, pill, description and 4 icon rows;
  5. «Agentes y consumo» rows with icon, name, mark and status, a bar and 2 numbers;
  6. stepper with 5 circles in 3 states, with no green;
  7. wireframe office with callouts;
  8. the working room red with glow;
  9. dashed and red links;
  10. «Decisiones pendientes» with a badge;
  11. decision cards with icon, title, meta and 2 buttons;
  12. trace with time, markers, bold title and grey subtitle;
  13. «Progreso global» with big %, «c / t etapas» and the cell bar;
  14. 3 rings with % and label;
  15. «Resumen» with 3 icon lines and the red-bordered big number;
  16. an icon on every card title;
  17. sentence case everywhere;
  18. no green anywhere (`otherHuePct` ≤0.5).

## Risks and edge cases
- **The task tools never appear in the user's transcripts** (0 in 61), but the desktop step list does (33 transcripts), so desktop sessions will usually have `source:"plan"` and the rest fall to subagents. Open question 1 is resolved by the source order.
- **Desktop step list gaps.** Its calls only name steps by position, so a truncated read window (`maxInitialReadBytes`) can miss the list and leave later advance/done calls without a base: they are ignored and the view falls to the next source. `scope` semantics are unknown; every list is treated as the session list. Whether subagents call the tool is unverified (read from Main only).
- **Subagent fallback is weak progress.** The total grows as subagents are launched, so the percent can go down, and a lone running subagent reads 0/1. This is why the card says «Etapas (subagentes)».
- `toolUseResult` can be a string or huge (Read results). `Lenient` drops non-objects, and serde skips unknown keys without building them; parse cost per line is unchanged in order.
- A user line with several `tool_result` blocks: `TaskCreated` is emitted only when the line has exactly one `tool_result`; otherwise the id comes from the text fallback.
- Truncated transcripts (`maxInitialReadBytes`) can miss creates, which the placeholder and `partial` flag cover. A reused multi-day session keeps an old list, and `updatedAt` lets the UI say how old it is.
- Caps: 200 tracked tasks, 50 items in the view (`more` = the rest), subjects and activeForm cut to 120 chars, 64 pending creates.
- The restore fix touches the minimize path that AC100/AC91 depend on, so AC10 and AC12 rerun it. `IsIconic` returns `None` when the window is gone, which is treated as not minimized only in `sync`.
- Floor-count change: the sidebar General row of a Main-only session goes from «0/0» to «w/1», which is intended (AC8).
- **Phase 2 fit at 1200x760.** The client area is about 1184x721. The center column is about 517 px tall, so the scene gets about 632x397 under the stepper, above v4-AC28's 560x340. The left column needs about 544 px at full row height, which is why rows drop to 28 px below 820 px height, the description is clamped, and «Agentes y consumo» scrolls inside after 4 rows. The right column fits 1 compact and 1 full card. More cards scroll inside `#decisions`, with focus kept on its contents.
- **Phase 2 at 900x600.** One column with a fixed 360 px scene. Each card has `min-width: 0`, to avoid a horizontal scrollbar from long names or commands (commands wrap in their own 140 px block).
- **Budgets (v4-AC15/AC30, S17 AC29 method).**
  - **Cards:** DOM only, re-rendered by signature, with no per-frame DOM.
  - **Clocks:** «Transcurrido» uses one 60 s timer, only while visible and on Centro de control, and only rewrites when the text changes.
  - **Timeline:** `timeline.latest` fetches only when `timelineRev` changes, at most once every 2 s per session. This adds IPC that today happens only on the Sesión tab.
  - **Scene:** with `#dash` hidden, `renderer.ts` skips frames at zero size and main turns ambient off. On the way back, the ResizeObserver asks for one render.
  - **Draw calls:** dashed fibers and callouts add none.
  - **Memory:** the 18–20 inline SVG icons are negligible.
- **WCAG AA.** `text` on `accent` is 4.51:1 (checked): white checks pass as text and as UI, but no body text sits on a red fill. Grey rings use `muted` (about 5.5:1 on `surface`), not `faint` (about 2.9:1, too low for UI). Every mark carries text.
- **Focus.** Per-card re-render, the decision cards, the switcher and the nav all restore focus by `data-fid` (lesson 2026-11-27). The roving tabindex lives in `TopNav`, which re-renders only when the view, the counts or the control state change.
- **Cross-lane breakage.** If Codex's skeleton removed ids that `main.ts` still uses, the build would break between hashes. So P2-5 keeps a hidden `#legacy` holder with `#topbar`, `#sidebar`, `#panel`, `#panel-pill` and `#wait-pills` until P2-7 lands, and P2-8 removes it.
- **README.** Before editing it, Claude runs `git status README.md`. If the user's old uncommitted fix is still there, Claude asks main to have it committed first.

## Ordered steps
**Phase 1**
1. `model.rs`: add `impl Tokens { pub fn counted_tenths(&self) -> u64 }` (saturating). Add `AgentView.counted_tenths: u64` and, on `SessionView`, `counted_tenths: u64` and `tokens_partial: bool` (all `#[serde(default)]`), plus `tasks: Option<TaskListView>` with `#[serde(default, skip_serializing_if = "Option::is_none")]`. Add `enum TaskStatus {Pending, InProgress, Completed}` (`snake_case`), `enum TaskSource {Plan, Todo, Tasks, Subagents}` (`lowercase`), `struct TaskItemView {id: String, subject: Option<String>, active_form: Option<String>, status: TaskStatus}` and `struct TaskListView {source, items: Vec<TaskItemView>, total: u32, completed: u32, in_progress: u32, percent: u8, more: u32, partial: bool, updated_at: i64}`, all camelCase and `PartialEq, Eq`.
2. `line.rs`: `Input` gains `todos: Option<Value>`, `subject: Option<Value>`, `status: Option<Value>`, `id: Option<Value>`, `#[serde(rename="taskId", alias="task_id")] task_id: Option<Value>` and `#[serde(rename="activeForm", alias="active_form")] active_form: Option<Value>`. `Input` also gains `items: Option<Value>`, `advance: Option<Value>`, `done: Option<Value>` and `start: Option<Value>` for `update_plan`. `Raw` gains `#[serde(rename="toolUseResult")] tool_use_result: Option<Lenient<ToolUseResultRaw>>` with `task: Option<Lenient<TaskRefRaw{id: Option<Value>}>>`. New `LineEvent`s: `PlanList {items: Vec<TodoRaw>, ts}`, `PlanAdvance {ts}` and `PlanMark {done: Vec<u32>, start: Option<u32>, ts}` (after the `ToolUse` whose name is exactly `mcp__ccd_turn__update_plan`: `items` array → `PlanList`, `advance == true` → `PlanAdvance`, `done`/`start` → `PlanMark`; a call with several keys emits them in that order; non-numeric or zero indices are dropped), `TodoList {items: Vec<TodoRaw{content, status, active_form}>, ts}` (after `ToolUse` of `TodoWrite`), `TaskCreate {tool_use_id, subject, active_form, ts}`, `TaskUpdate {task_id, status: Option<String>, subject, active_form, ts}` (id from `taskId`/`id`/`task_id`; a number becomes its decimal string), and `TaskCreated {tool_use_id, task_id}`. That last one is pushed **before** the block events of a user line that has exactly one `tool_result` and an id in `toolUseResult.task.id`. Every string goes through `truncate(…, 120)`.
3. `tasks.rs`: `pub struct TaskBoard` with `pub fn plan_list(&mut self, items, ts)`, `plan_advance(&mut self, ts)`, `plan_mark(&mut self, done: &[u32], start: Option<u32>, ts)`, `pub fn todo_write(&mut self, items, ts)`, `create_pending(&mut self, tool_use_id, subject, active_form, ts)`, `created(&mut self, tool_use_id, task_id, ts)`, `create_failed(&mut self, tool_use_id)`, `result_text(&mut self, tool_use_id, first_line, ts)` (the `#N` fallback), `update(&mut self, task_id, status, subject, active_form, ts)`, `set_partial(&mut self)` and `view(&self, subs: &[SubStep]) -> Option<TaskListView>`, behaving as in Design decisions («Step sources and their order»). `pub struct SubStep {id: String, label: Option<String>, done: bool}` is built by `views()` from `Session.subs`. Task items sort by numeric id, then by string; plan items keep list order; subagent items keep launch order.
4. `tests/tasks.rs` (fixture style of `s18_core.rs`), with at least these tests: `todo_write_counts_and_percent`, `todo_write_replaces_list`, `todo_write_empty_is_none`, `todo_write_from_subagent_ignored`, `task_create_with_tool_use_result`, `task_create_text_fallback`, `task_create_error_ignored`, `task_update_aliases`, `task_update_deleted_removes`, `task_update_unknown_status_ignored`, `task_update_unknown_id_placeholder_partial`, `task_update_from_subagent_applies`, `latest_source_wins`, `caps_items_and_more`, `subject_truncated_120`, `no_tasks_key_absent_in_json`, `tasks_change_emits_session_upsert`, `task_tools_classified_planning`, `counted_tenths_matches_quota_formula`, `session_total_includes_archived`; for the new sources: `plan_list_counts_and_percent`, `plan_intro_scope_ignored`, `plan_advance_completes_and_starts_next`, `plan_advance_at_end_completes_last`, `plan_done_and_start_one_based`, `plan_out_of_range_ignored`, `plan_list_replaces_previous`, `plan_empty_list_falls_back`, `plan_marks_without_list_ignored`, `plan_from_subagent_ignored`, `plan_beats_todo_and_tasks`, `plan_tool_classified_planning`, `subagents_fallback_counts`, `subagents_fallback_includes_archived`, `subagents_fallback_none_without_subs`. Tests use invented step text only.
5. `reducer.rs`: in `classify`, `"TodoWrite" | "TaskCreate" | "TaskUpdate" | "TaskList" | "TaskGet" | "mcp__ccd_turn__update_plan"` → Planning; `view()` sets `counted_tenths: self.tokens.counted_tenths()`. `office.rs`: add `tasks: TaskBoard` to `Session`. In `on_event`, route `PlanList`/`PlanAdvance`/`PlanMark` and `TodoList` only when `main`, the Task events for any agent, `ToolResult{is_error:true}` → `create_failed`, and `ResultText` → `result_text`. Call `set_partial` when the main tail started truncated. In `views()`, build the `SubStep` list (`done` = activity Done, label = tracker description else role) and fill `tasks` with `board.view(&subs)`, plus `counted_tenths` = Main + every sub (done and archived included) and `tokens_partial` = any `tokens.partial`.
6. `simulate.mjs`: scenario `tasks` with `--kind tasks|todo|plan|subagents|mixed|none`, `--phase-seconds` (default 8) and `--hold`. Its session «Sim Tasks» writes 5 creates (subjects `SUBJ-1`…`SUBJ-5`, `toolUseResult:{task:{id,subject}}` on each result), one `TodoWrite`, or `mcp__ccd_turn__update_plan` calls in the shapes verified in Context (`items` with `intro`/`scope`, `{"advance":true}`, `{"done":[…],"start":m}`, steps `SUBJ-n`), then the phases of AC3, AC32, AC33 and AC34, printing `EXPECT tasks …` / `EXPECT source …` after each write. `subagents` and `mixed` reuse the existing subagent writers (descriptions `SUBJ-n`); `none` writes a Main-only session.
7. UI: `types.ts` gets optional mirrors (`countedTenths?`, `tokensPartial?`, `tasks?: TaskListView | null`). `debug.ts` adds, for `store.selectedId`: `sel tasks c/t p% src=<s> in=<id|-> partial=<yes|no>` (or `sel tasks -`), `sel inicio HH:MM · transcurrido <fmt>` (`fmt`: `<1 min`, `N min`, `H h MM min`, `D d H h`), and `sel tokens <total k> · <rol> <p>% ×3`.
8. `floor-occupancy.ts`: `export function floorCounts(session: SessionView, team: TeamSpec): {working: number; present: number}` per Design decisions. `sidebar.ts` uses it for the count text, blocks and aria-label; `office.ts` `updateSign` uses it for `w / n` and «n agentes». `topbar.ts`: `TopBarCounts.waitingHidden: number`; when it is >0, append `span.tb__note` «· N en viejas» and set the item `title` «N son de sesiones viejas ocultas». `main.ts` computes it as the cards whose id is not in `store.listed()`. Add a `styles.css` rule `.tb__note { color: var(--muted); }`.
9. Restore. (a) Add `Via` and the `via` log first. Write `scripts/restore-probe.ps1 -Mode show9|show4 -Count N [-Log <path>]`: it finds the «Tauri Window» of `agent-office`, minimizes it with `ShowWindow(6)`, waits 2 s, restores it with `ShowWindow(9|4)`, takes the restore time in UTC ms, waits 3 s, then matches the next `minimized false` in the log and prints `{mode,i,delayMs,via}`. Record the baseline (AC11). (b) Apply the `real_minimized` and re-arm fix, then rerun AC10.
10. Run AC1–AC10, AC12, AC14, AC15 and AC32–AC34 (release build for budgets).
11. Write the AC11 table in `## Verification`.
12. `slices.md`: rows AC42, 43, 44, 47, 48 and 55 → «pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`)». AC46 → «pass (pregunta, E2E); permiso con la app cerrada solo con simulador (S14 AC46 simulado)». AC51 → «pass (parte del control, tras el arreglo de `confirmEnable`; la del % real queda descubierta por S12)». AC63 → «pass (una opción; desinstalador tras la revisión R1)». Add row `| S20 | v4 Fase 1: datos para la interfaz y pendientes funcionales | US1, US3, US4 | v4-AC1–AC15, AC32–AC34 | S19 | in progress |`, set to done when they pass.

**Phase 2** (slice S21, only after the user approves this revision; base `d1a4b1a`)

**Phase 2 lanes.**
- **Claude** works on `functional` in `C:\dev\agent-office`, with 13 files. Lane ACs: AC20–AC24, AC35, AC36, AC37, and the README/slices part of AC31.
- **Codex** works on `graphics` in `C:\dev\agent-office-graphics`, with 23 files. Lane ACs: AC17–AC19, AC25–AC27, AC29, the ADR part of AC31, and the draft captures of AC16. Codex writes ADR 0020 (the visual direction). Claude writes no ADR in Phase 2.
- **Joint ACs,** after the final local merge of `graphics` into `functional` (by Claude, as authorized): AC1, AC37, AC14 (adding `v4-demo` to the hash and leak runs), AC8 (the sign with the new scene), AC16 (final pair and user approval), AC21 (rerun), AC28, and AC30 (Codex measures).
- **Shared files:** none. `styles.css`, `index.html`, `ui-kit.ts` and `debug.ts` belong to Codex. `main.ts`, `panel.ts` and `view-models.ts` belong to Claude. Whoever needs a change in the other lane's file posts it in the Obsidian note (the selector or id plus its intent, or the signature), and the owner commits it and posts the hash.
- Every lane checks its own ACs on its branch after merging the other lane's latest announced hash. Both post every commit, AC result and risk in the note (rules 9–11).

**Steps** (lane, start condition, check):
- P2-1. **Claude, starts immediately.** Write `view-models.ts`: the contract types and the pure functions below, following the data map.
  ```ts
  workflowModel(s: SessionView, listed: SessionView[], teams: TeamSpec[], now: number): WorkflowModel
  agentRows(s: SessionView, max = 6): { rows: AgentRowModel[]; more: number; archived: number }
  flowModel(tasks: TaskListView | null | undefined, max = 7): FlowModel
  progressModel(tasks: TaskListView | null | undefined, now: number): ProgressModel
  ringsModel(q: QuotaUpdate | null, sessionId: string | null): RingModel[]
  summaryModel(tasks: TaskListView | null | undefined, startedAt: number, now: number): SummaryModel
  traceModel(entries: TimelineEntry[] | null, max: number, working: boolean): TraceModel
  elapsed(ms: number): string
  hhmm(ms: number): string
  markOf(a: Activity): Mark
  ```
  `elapsed` gives `<1 min`, `N min`, `H h MM min` or `D d H h`, exactly as F3. It uses `entrySentence` from `timeline.ts`. Check: `npm --prefix ui run build` exits 0. Then post «P2-1 contract <hash>».
- P2-2. **Claude, starts immediately.** Add scenario `v4-demo` to `simulate.mjs`: `[--hold [<s>]] [--phase-seconds 8] [--with-hook] [--long | --partial] [--settings <file>]`. It writes the V state of the Phase 2 ACs in 3 phases. PHASE 0: list, Planner working. PHASE 1: Planner returned, step 2 in progress. PHASE 2: final. It reuses the `tasks`, `perm` and `control` writers, prints `EXPECT tasks …` like `tasks`, and the roles come from the catalog so all 4 sit on the Software floor. `--long` and `--partial` write the lists of AC36. Check: at PHASE 2, D shows `source:"plan"`, 2/5 40 in=3, 2 waiting sessions, and the idle one. Post the hash.
- P2-3. **Codex, starts immediately.**
  - `tokens.json`: `font.sans`; `size.radius` `8px`, `radiusCtl` `6px`, `radiusChip` `999px`; `fsMeta` 12, `fsBody` 14, `fsTitle` 18, `fsHero` `clamp(32px,2.6vw,40px)`; `cardPad` 16, `gap` 12; the contrast pairs of AC29.
  - `theme.ts` sets `--sans`.
  - `check-tokens.mjs`: expect radius 8, `font.sans` starting with `"Segoe UI Variable"`, `font`/`font-family` only through `var(--sans)|var(--mono)|inherit`, and «Segoe» allowed only in `tokens.json`.
  - `icons.ts`: `icon(name: IconName): SVGSVGElement`, with `activity`, `layers`, `bot`, `user`, `list-checks`, `clock`, `timer`, `gavel`, `git-commit-vertical`, `target`, `chart-column`, `file-text`, `bell`, `settings`, `check`, `x`, `play`, `circle`, `shield-alert`, `message-circle-question`, `circle-check` and the custom `logo`. Plus `LICENSE-lucide.txt`, verbatim.
  - ADR 0020, and 0018's Status set to «accepted; superseded in part by 0020 (font, panel shape, layout)».
  - Check: `node scripts/check-tokens.mjs` prints 3× ok, and the build passes. Post the hash.
- P2-4. **Codex, starts immediately.**
  - `labels.ts`: a `Callouts` class with `build`, `set(agentId, {name, mark, text})` and `reposition`, anchored to desks.
  - `office.ts`: one callout per agent counted by `floorCounts`, room labels quiet, and the compact sign.
  - `fibers.ts`: `LineDashedMaterial` plus `computeLineDistances()`.
  - `renderer.ts`: `frame()` returns when `host.clientWidth === 0 || host.clientHeight === 0`.
  - `capture-window.ps1 -Size WxH`: SetWindowPos so that the client area is W×H logical px.
  - Check: AC25 on the current layout, plus `overflow` with `calls` ≤400 and `build` ≤150 ms.
- P2-5. **Codex, after the P2-1 hash.**
  - `index.html`: the regions of AC17 inside `#dash`, then `#view` (hidden) and the hidden `#legacy`.
  - `ui-kit.ts`: `card(host, {title, icon, meta?}): HTMLElement` (it returns the body and sets `.card__title`) and `ring(percent: number | null, text: string, aria: string): SVGSVGElement`.
  - The 7 `cards/*.ts` per the contract, and the `styles.css` grid and cards.
  - `debug.ts`: the line `layout <w>x<h> cols=<1|3> scroll=<yes|no> hscroll=<yes|no> regions=<found>/10`, plus `import { elapsed }`.
  - Check: the build passes, and a throwaway local harness (not committed) renders every card from hand-made models. Post «P2-5 skeleton <hash>».
- P2-6. **Claude, starts immediately; its DOM checks wait for the P2-5 hash.**
  - `panel.ts`: constructor `(root /* #decisions */, store, handlers, control)`. Drop `TabKey`, tabs, header, pill and footer. Keep `cards()`, pinned, announce, banner and note. Add the badge and the «· N en viejas» note (from `store.listed()`), compact cards per the data map, and `focusFirst()`. `focusWait(id)` asks the dashboard for the control view first.
  - `perm-card.ts`: `permSummary(h): { text: string; complete: boolean }`, using the existing `visible`/`LONG_CHARS`.
  - `control.ts`: class hooks only.
  - `timeline.ts`: `latest(sessionId, n): TimelineEntry[] | null` (cache plus a 2 s throttle; an arrival calls the existing invalidate callback) and `entrySentence(e)`.
  - `usage-panel.ts`: `latest(): QuotaUpdate | null`.
  - `topbar.ts` → `TopNav(root, { onView, onBell, onControl })` with `update({ view, sessions, waiting, control })`. Tabs are `role=tab` with roving tabindex, arrows/Home/End with automatic activation, and `aria-selected`. The gear is a button labelled «Opciones».
  - Check: the build passes.
- P2-7. **Claude, after the P2-5 hash.**
  - `dashboard.ts`: `Dashboard` with `setView(v: ViewKey)`, `render()` and `sceneVisible()`, where `ViewKey` is `"control" | "sesiones" | "agentes" | "trazabilidad" | "consumo" | "opciones"`. It renders per region by signature with focus restored by `data-fid`, and keeps the 60 s minute timer.
  - `main.ts`: build Dashboard, TopNav and Panel on the new ids. `updateAmbient` also requires `dashboard.sceneVisible()`, and `requestRender()` runs on return. A notification click or a quota click opens the control or Consumo view. Remove `WaitPills` and delete `pills.ts`. The empty state reads «No hay sesiones abiertas» / «Abrí Claude Code en un proyecto y aparece acá.».
  - Check: Claude's lane ACs. Post «P2-7 wiring <hash>».
- P2-8. **Codex, after the P2-7 hash.** Remove `#legacy`, match the reference, and run its lane ACs plus the draft AC16 captures. Post «P2-8 visual done <hash>».
- P2-9. **Claude, after P2-7.** README (AC31) and `slices.md`: the row `| S21 | v4 Fase 2: interfaz de referencia | US1, US3, US4, US6, US9, US13 | v4-AC16–AC31, AC35–AC37 | S20 | in progress |`, set to done when the joint ACs pass.
- P2-10. **Joint, after P2-8 and P2-9.** Claude merges `graphics` into `functional` locally, and Codex merges back. Run the joint ACs. Claude's tester writes «Phase 2» in `## Verification`, and the user approves the AC16 pair. Push and `main` still need the user.

## Open questions and assumptions
1. **Resolved (user, 2026-12-12).** Source of «Etapas», stepper and «Progreso Global»: the desktop step list (`update_plan`) when present, else `TodoWrite`/Task tools, else subagents as steps (labeled «Etapas (subagentes)»). Nothing is asked of the user and no variable is needed.
2. **Resolved (user, 2026-12-12: «Sin verde, solo rojo»).** No green: red = working, grey ring = waiting, white check = done, keeping v3's single accent.
3. **Resolved (user, 2026-12-12: «Desde el inicio de la sesión»).** «Inicio»/«Transcurrido» use the session start, even though desktop sessions can live for days. A per-turn start would need reliable user-prompt detection (`isMeta`, task notifications), so it is deferred.
4. Assumed: the Task tools of subagents write the same session list, while their `TodoWrite` calls do not. Likewise `update_plan` is read from Main only, because it belongs to the desktop app's turn; some subagent transcripts mention the tool, and if real calls turn up there, a revision decides how to merge them.
7. Assumed: `update_plan` `scope` (`global` or `first_task`) does not change which list is shown, and `{"start":m}` leaves other in-progress steps untouched (the tool's own behavior was inferred from its schema and a few real calls, not from its source).
8. Assumed: in the subagent fallback an idle or waiting subagent that has not returned counts as in progress.
5. Assumed: «Te esperan» keeps counting old sessions (README rule), with a note.
6. My role only allows writing the plan and memory files, so the `slices.md` record update is step 12 for the engineer and was not edited here.
9. **Open (user, Phase 2): how completed steps look.** The plan follows the reference: a red-filled circle with a white check, so red also marks past progress in the stepper and the trace. The alternative is a white check on a dark circle with a grey border, which keeps red strictly for «working». Switching is a CSS change for Codex and does not block the build.
10. Assumed: the counters «Sesiones/Trabajando/Te esperan/Límite 5 h», the panel collapse pill and the wait pills over the scene leave. Each one stays reachable (the Sesiones tab count, the bell, the Decisiones badge, the window ring, the decision cards). The «Trabajando» total across sessions is no longer shown anywhere: it can be derived from the Sesiones view.
11. Assumed: done subagents get no scene callout, because they are not drawn (`floorCounts`). They appear as «Terminó» with a white check in «Agentes y consumo» and as done steps with `source:"subagents"`. The reference's «Completado» callouts therefore show only while that agent is still on the floor.
12. Assumed: the role names in `v4-demo` come from the catalog (for example Architect or Engineer), not the reference's Planner/Researcher/Developer/Reviewer. v4-AC16 compares structure, not names.

## Memory
- Decision records to write after the run: **0019** «Step progress from transcript sources, in the core» (Phase 1: order desktop `update_plan` → `TodoWrite`/Task tools → subagents, ids, percent, caps, Main-only `TodoWrite` and `update_plan`), and **0020** «v4 visual direction: reference dashboard» (Phase 2, supersedes 0018 in font, panel style and layout; 0018's accent, wireframe and render rules stay).
- Lessons noticed: (1) Before designing UI around a transcript signal, grep real transcripts for it, and grep for every tool name, not only the documented ones. The task tools appear 0 times in 61 sessions because Claude Code turns them off by default on newer models, while the desktop app's own `update_plan` appears in 33. (2) Counts shown in two places need one shared function, or they drift (sign 4/4 vs sidebar 3/3).
- Decision records to add with 0019: the user's icon rule (licensed sets only; Pinterest declined) belongs in 0020.
- Phase 2 revision (2026-12-12). **0020** is written by Codex in P2-3 and also records:
  - no green: red = working, grey ring = waiting, white check = done;
  - «Inicio»/«Transcurrido» measured from the session start;
  - Lucide icons vendored with their license.
  0019 already exists. Lesson noticed: a check that bans URLs must allow the SVG namespace URL, or every inline-SVG module fails it (`flow-graph.ts` already has it).

## Verification
**S20 joint run, `functional` @ `d3e18df` (2026-12-12, Claude's tester; evidence in `target/qa-s20/joint/`).** Pass: AC1–AC9, AC12–AC15, AC32–AC34, and the programmatic part of AC10. The manual part of AC10 and the manual rows of AC11 were done with the user the same day (below), so every Phase 1 AC passes.

**AC11: restore investigation.** Baseline = Codex's runs on the instrumentation-only build (`dfe7b27`, `C:\dev\agent-office-graphics\target\qa-s20\restore-before-*`). After = the fixed build on `d3e18df`.

| Method | Baseline samples | Baseline max / median | Baseline via | After samples | After max / median | After via |
|---|---|---|---|---|---|---|
| `ShowWindow(9)` programmatic | 20 (2 runs) | 10 / 8 ms and 8 / 6 ms | event 20 | 20 (2 runs) | 7 / 5 ms | event 20 |
| `ShowWindow(4)` programmatic | 20 (2 runs) | 9 / 8 ms and 8 / 6 ms | event 20 | 20 (2 runs) | 7 / 5.5 ms | event 20 |
| Taskbar (5) | not measured | | | 5 (user) | ≤12 ms / 3 ms | event 5 |
| Win+D then taskbar (5) | not measured | | | 5 (user) | ≤23 ms / 8 ms | event 5 |
| Alt+Tab (5) | not measured | | | 5 (user) | ≤13 ms / 1 ms | event 5 |
| Toast click (3) | not measured | | | 1 (user) | 1 ms | toast 1 |

Notes: one run by Codex on its worktree after the fix had one `via=watch` in show9 (11 ms), not seen again in 40 trials. In the baseline, F3 could not be read, so frame growth was not measured there.

**Are real restores affected?** With programmatic `ShowWindow` the delay does not reproduce: the `minimized false` line always arrived in ≤11 ms, before and after the fix. Real restores are not affected either: in the user's manual test on the fixed build (2026-12-12), all 16 real restores were detected by the event path (15) or the toast path (1), never by the 1 s watch, within the poller's resolution of Windows' own state change.

Manual test method: debug build of `d3e18df`, plus a separate poller (`target/qa-s20/manual/watch-iconic.ps1`) that reads `IsIconic` on the test window every ~2 ms and records each transition in UTC ms. The delay is the app log's `minimized false` time minus the poller's transition time. Most values are slightly negative (the app logs before the poller sees the change), so the table gives the largest gap in absolute value and the median. Each attempt had exactly one `minimized true`, one `minimized false` and one `restore watch stopped`. Toast clicks: only 1 of the planned 3. The helper re-ran the `waiting-permission` scenario, which reuses the same session id, so the app correctly did not notify again for the same waiting session; the user accepted the single click («testeé una vez, está perfecto»). The baseline was not repeated with real restores (it was optional). One attempt in the taskbar block clicked another app's icon and is not counted. Evidence: `target/qa-s20/manual/`.

**AC15 budgets (release build, `measure-resources.ps1 -ProcessId -Seconds 60 -SampleMemory`):** static, default ambient: 0.06 % CPU; multi-team with `ambientFps:0`: 0.06 %; static `--idle` with `ambientFps:0`: 0.04 %; minimized (AC12): 0.06 %. Private memory was about 166–169 MB and host memory about 5 MB in every case. Debug build on `overflow`: 98 draw calls, floor build 57.6 ms. The default-ambient figure may be a lower bound, because occlusion was not checked.

**Phase 2 (S21) joint results.** Run on `s21-phase2-interface` @ `0b2f679` (Claude lane up to `c3ffa7d` + Codex P2-8 `40a522a`), 2026-12-14, Claude's tester (Codex was out of quota, so the Codex-assigned parts, AC16 captures and AC30 measurements, were run here too). Own build dirs `target/qa-s21/joint2/build/{debug,release}` (`agent-office.d` lists only `C:\dev\agent-office` sources, no `agent-office-graphics`; the embedded assets are `index-DeU1cj5j.js` / `index-RcXU4nS9.css`, read back from the running page). Every app ran on isolated `AGENT_OFFICE_CLAUDE_DIR`, `APPDATA`, `LOCALAPPDATA`, usage dir and `AGENT_OFFICE_SETTINGS_PATH`, with CDP on loopback only, on the tester's own PIDs. Evidence in `target/qa-s21/joint2/` (harness `h/`, results `h/*.json`, `final/`, `budgets/`, `ac1/`). Result: **AC1, AC8, AC14, AC16 (checklist), AC21, AC28, AC30, AC37 pass, and the quick re-checks of AC17, AC20, AC22, AC24, AC26, AC27, AC35, AC36 pass.** AC16 pair approved by the user on 2026-12-14 («Sí, apruebo»).

| AC | Result | Value | Evidence |
|---|---|---|---|
| AC1 | PASS | `cargo test -p office-core` 312 passed / 0 failed; `cargo test -p agent-office --lib` 51 passed, 1 ignored; `npm --prefix ui run build` exit 0; `check-tokens` prints `TOKENS ok`, `STYLE ok`, `CONTRAST ok`; `git diff --name-only --diff-filter=MD 57c4 -- crates/office-core/tests` prints nothing | `ac1/` |
| AC37 | PASS | `git diff --name-only d1a4b1a -- crates src-tauri` prints nothing | `ac1/ac37-diff.txt` |
| AC14 | PASS | 3 min of app use each (F3, 5 tabs, switcher) on `tasks --kind tasks`, `--kind plan`, `--kind subagents` and `v4-demo`: SHA-256 of every file under the root identical before/after (2, 2, 8, 14 files), 0 new files, 0 matches of `SUBJ-` or the v4-demo step/task texts in `usage.log`, the debug log and the app log | `h/ac14-{tasks,plan,subagents,v4demo}.result.json`, `*.hash-{before,after}.json` |
| AC8 | PASS | `multi-team` team0: Game 0/0, Content 2/2, Product 2/2, Software 4/4, General 0/0; `static` static0: Software 2/2, General 0/0; `static --idle` static0 General 0/1. On every floor the sign's big `w / n` and «n agentes» equal that floor row's `w/n` and its aria-label «<Equipo>: w trabajando de n». Notes: (a) the sign element has no aria-label of its own, only the row has (it never had one); (b) with default `static` Main is drawn on Software, so General is `0/0`, not `<0\|1>/1`; `0/1` appears with `--idle` (AC wording, no code defect) | `h/ac8.json` |
| AC21 | PASS | Control on (isolated settings), from `#decisions`: `perm --tool bash` Aprobar → `MATCH bash allow`, Rechazar → `MATCH bash deny`, `--sub` Aprobar → allow (`HOOK-END exit=0`); one-line command ≤120 chars shows Aprobar/Rechazar/Decidir en Claude/Ver detalle on the compact card; `bash300` opens the full card by itself; `huge` shows `toolong` read-only «Ir a Claude» (needs the QA copy `h/sim-keepwait.mjs`, because the stock simulator sets the registry to busy when the hook ends, an old simulator trait); `control --step a` and `b` answered with the expected options → `HOOK-END exit=0`, `MATCH answers-a/b true` (a different pick gives `false`, as designed); «Decidir en Claude» → `HOOK-END exit=0 out=""`, `MATCH none`; «Contestar en Claude» → `out=""`, `MATCH no-output`; `waiting-readonly` reason line + «Ir a Claude»/«Ir a Opciones»; `waiting-finished` «Ver qué pasó»/«Ir a Claude»; control port removed → chip «Control sin respuesta», reason «El canal con Claude no responde», «Reintentar canal» → chip «Control activo», «El canal volvió»; countdown «Tenés 9:47 para decidir acá…»; badge = number of cards in every case; with `v4-demo --with-hook` the question card opens by itself and the compact permission card stays open | `h/t9.json`, `t10.json`, `t13-15.json`, `t16.json`, `t17b.out`, `t23.json`, `final/ac16-run.json` |
| AC28 | PASS | V1200: `layout 1200x760 cols=3 scroll=no hscroll=no regions=10/10`, `fit ok (95%)`, `stage 929x600 @1.5` = 619x400 logical (≥560x340), every region inside the 760 px (bottom row ends at 748). V900: `layout 900x600 cols=1 scroll=yes hscroll=no regions=10/10`; top order `#wf-active` 64, `#decisions` 372, `#wf-flow` 972, `#stage` 1103, `#progress` 1455, `#wf-agents` 1569, `#trace` 1883, `#resources` 2156, `#summary` 2307 = the AC order; 90 Tab presses reach all 10 regions. V1670: `cols=3 scroll=no hscroll=no regions=10/10` | `final/ac16-run.json`, `final/v4-900.png` |
| AC30 | PASS | Release build, S17 method (below): all AC15 limits hold; `frames` delta 0 in the four cases (30 s idle `ambientFps:0`: 5→5; 30 s minimized: 516→516; 30 s reduced motion: 445→445; 30 s on Consumo with default ambient: 443→443; 559 after restoring); `overflow`: `calls 98`, `build 49.3 ms`. The AC15 control runs were done on the debug build (hook path in the isolated settings points to the debug exe); the budgets on the release build | `budgets/*/result.json` |
| AC16 | PASS (checklist), approved by the user 2026-12-14 | `v4-1670.png`: accentPct 1.804, otherHuePct 0.022; `v4-1200.png`: accentPct 2.034, otherHuePct 0.107; both with `--with-hook` (the permission shows the countdown «Tenés 9:47» and the question card its actions, so both were interactive) | `final/` |
| AC17 (smoke) | PASS | V1670 F3 `layout 1670x940 cols=3 scroll=no hscroll=no regions=10/10`; rects: left `#wf-active` (12,64) over `#wf-agents` (12,412), center `#wf-flow` (381,64) over `#stage` (381,216), right `#decisions` (1269,64) over `#trace` (1269,350), bottom `#progress` x12, `#resources` x640, `#summary` x1107 | `final/ac16-run.json` |
| AC20 (smoke) | PASS | `none`: flow and progress «Esta sesión no tiene lista de etapas», summary only «Tiempo transcurrido»; `subagents`: «Etapas (subagentes)», 3 steps `SUBJ-n` (1 done, 2 current), «1 / 3 subagentes», aria «1 de 3 subagentes terminados»; `tasks` PHASE 3: «100%», «4 / 4 etapas», `data-filled=20`; `usage-climb`: «sin estimación» with no number when no estimate (empty root, v4-demo) and 70 % / 50 % when there is one; `rg -w "CPU\|RAM\|GPU\|Nuevo Workflow\|Impacto\|restante" ui/src` finds only a code comment (`scene/renderer.ts:240`; the literal pattern also hits `FRAME_*` constants), so no UI text. v4-demo vs `office-dump`: plan 2/5 40 in=3; `startedAt` 11:32 = «Inicio»; elapsed 47 min = «Transcurrido»; agent shares 64/0/9/9/18 % and 0,8/0,0/0,1/0,1/0,2 k = `countedTenths` ÷ session | `h/t4.json`, `ac20.json` |
| AC22 (smoke) | PASS | Dot and aria «2 te esperan» with cards, «Nadie te espera» and no dot on an empty root; Enter and Space on the bell from Consumo/Agentes/Trazabilidad show Centro de control and focus the first card head | `h/ac22.json`, `t3.json`, `t4.json` |
| AC24 (smoke) | PASS | Switcher lists the 3 `store.listed()` sessions; picking Rediseño updates the cards in 143 ms, focus stays on `wf-switch`; across 11 s of phase redraws the switcher was never replaced | `h/t3.json`, `t20.json` |
| AC26 (smoke) | PASS | Steps «Completada: Analizar», «Completada: Planificar», «En ejecución: 3», «Pendiente: 4/5»; red-filled check circles and red connectors up to 3 on screen; «40%», «2 / 5 etapas», 8 of 20 cells on, aria «2 de 5 etapas completadas»; F3 `sel tasks 2/5 40% src=plan in=3 partial=no` | `h/t2.json`, `t5.json`, `final/` |
| AC27 (smoke) | PASS | «Ventana 5 h» = the usage-climb `estimatedPercent` (70, 50); «Esta sesión» 85 % = 84,6 % in `rankings.sessions`; «Caché» 99 % = 13.000/(130+0+13.000); rings `svg role=img` with aria «<label>: N %»; Resumen «2 etapas completadas / 1 etapa en ejecución / 2 etapas pendientes»; «Tiempo transcurrido» 47 min = «Transcurrido» = F3 `transcurrido 47 min`; «Inicio» 11:44 = F3 | `h/ac27.json` |
| AC35 (smoke) | PASS | `stale`: before the toggle «Sesiones 4», badge 5 with «· 2 en viejas» and title «2 son de sesiones viejas ocultas», bell «5 te esperan»; after: «Sesiones 7», badge 5, no note | `h/t6.json` |
| AC36 (smoke) | PASS | `--long`: `✓ 3`, steps 4–8 with 6 current, `+4`, titles on every slot, F3 `sel tasks 5/12 41% src=plan in=6`; `--partial`: «Etapa 7», «lista parcial» with title, F3 `sel tasks 1/6 16% src=tasks in=7 partial=yes` | `h/t4.json`, `t5.json` |

**AC15/AC30 budgets (release build, `measure-resources.ps1 -ProcessId -Seconds 60 -SampleMemory`, 7 processes each, CDP port open but no client attached during the measurement):**

| Case | CPU % (limit) | privateMB (≤500) | hostPrivateMB (≤40) |
|---|---|---|---|
| `static`, default ambient | 1.08 (≤3.0) | 255.8 | 6.2 |
| `multi-team`, `ambientFps:0` | 0.10 (≤1.0) | 263.8 | 6.1 |
| `static --idle`, `ambientFps:0` | 0.13 (≤0.3) | 295.4 | 6.1 |
| `static --idle`, minimized | 0.07 (≤0.3) | 291.0 | 6.3 |
| `v4-demo`, default ambient | 1.01 (≤3.0) | 280.9 | 6.1 |
| `v4-demo`, `ambientFps:0` | 0.10 (≤1.0) | 269.6 | 6.1 |
| `v4-demo`, minimized | 0.05 (≤0.3) | 281.7 | 6.1 |
| `v4-demo`, Consumo view, default ambient | 0.03 (≤3.0) | 275.4 | 6.1 |
| `overflow` (F3) | `calls 98` (≤400), `build 49.3 ms` (≤150) | | |

**AC16 ticked «Reference checklist» (pair `target/qa-s21/joint2/final/v4-1670.png` and `v4-1200.png`, each next to `reference-user.webp` in `side-by-side-1670.png` and `side-by-side-1200.png`; stats at 1670: accentPct 1.804, otherHuePct 0.022, at 1200: 2.034 and 0.107):**

| # | Item | 1670x940 | 1200x760 |
|---|---|---|---|
| 1 | logo and «Agent Office» | ✓ | ✓ |
| 2 | centered tabs, active one outlined in red | ✓ | ✓ |
| 3 | bell with a red dot | ✓ | ✓ |
| 4 | «Workflow activo»: title, project, pill, description, 4 icon rows | ✓ | ✓ (title truncated «Rediseño legi…») |
| 5 | «Agentes y consumo» rows: icon, name, mark, status, bar, 2 numbers | ✓ (5 rows) | ✓ (3.5 rows, scrolls inside) |
| 6 | stepper, 5 circles in 3 states, no green | ✓ | ✓ |
| 7 | wireframe office with callouts | ✓ (Claude, Tester, Debugger) | ✓ |
| 8 | working room red with glow | ✓ | ✓ |
| 9 | dashed and red links | ✓ (`crop-links-1670.png`) | ✓ (`crop-links-1200.png`; the red link is faint inside the red room) |
| 10 | «Decisiones pendientes» with a badge | ✓ (2) | ✓ (2) |
| 11 | decision cards: icon, title, meta, 2 buttons | ✓ the compact permission card (mark «!», title, meta, Aprobar/Rechazar plus Decidir en Claude/Ver detalle); the question card is the second one and needs the inner scroll | ✓ same |
| 12 | trace: time, markers, bold title, grey subtitle | ✓ (6 entries) | ✓ (4 entries, scrolls inside, subtitles ellipsized) |
| 13 | «Progreso global»: big %, «c / t etapas», cell bar | ✓ 40%, 2 / 5, 8/20 | ✓ |
| 14 | 3 rings with % and label | ✓ (the window ring reads «sin estimación»: no estimate in the fixture) | ✓ |
| 15 | «Resumen»: 3 icon lines and the red-bordered big number | ✓ | ✓ |
| 16 | an icon on every card title | ✓ (8) | ✓ (8) |
| 17 | sentence case everywhere | ✓ | ✓ |
| 18 | no green (`otherHuePct` ≤0.5) | ✓ 0.022 | ✓ 0.107 |

Cosmetic points for the user's review (not criteria failures): at 1200x760 the «PERMISO · 0:17» plate overlaps the top of the Claude callout; the second decision card sits below the fold at both sizes; the trace and agents cards scroll internally at 1200. **User approval of the AC16 pair: aprobado por el usuario el 2026-12-14 («Sí, apruebo»), junto con el estilo por defecto de etapas terminadas (pregunta 9: círculo rojo con tilde blanca).**

Method notes: AC21's hook runs use the isolated settings that the app wrote itself («Activar control», `t7`); launching several WebView2 apps at the same moment failed with `0x8007139F` (harness only), so the runs were sequential. The stock `perm --tool huge` hook returns in about 100 ms; the card was observed with a QA copy of the simulator (`h/sim-keepwait.mjs`, one line different) that keeps the wait registered.

## Revisions
- 2026-12-12 (Phase 2 revision, before approval). **What changed:**
  - the Spanish summary, the status paragraph and `## Approval` now say Phase 1 is done and Phase 2 is pending approval;
  - Context records what Phase 1 delivered (`tasks.source`, subagent ids = agent ids, `partial` only for tasks, PHASE from 0, F3 lines, `floorCounts`, `waitingHidden`);
  - the Phase 2 constraints gain no green and no core/host change;
  - the indicative Phase 2 file list became a final list of 36 files split into lanes (Claude 13, Codex 23), with no shared file;
  - Out of scope gains the Phase 2 items;
  - Design decisions gain «Phase 2 structure» and «Phase 2 contract» (the `view-models.ts` types and the card renderer signature). «Phase 2 look», the data map and the reference checklist were rewritten (no green, marks, stepper states, grid, callouts anchored to desks);
  - Phase 2 risks were re-checked (fit, budgets, WCAG, focus, render on demand, cross-lane breakage);
  - steps P2-1…P2-6 were replaced by lanes and steps P2-1…P2-10.

  **ACs edited in place:**
  - AC16: `-Size`, `--with-hook`, the no-green stats;
  - AC17: `#stage` instead of `#scene`, plus the F3 `layout` line;
  - AC18: the concrete `rg` and STYLE rules;
  - AC19: the URL check allows the SVG namespace, the license is ISC plus the Feather MIT notice, and 8 icons are counted;
  - AC20: the `none`, `subagents` and `tasks` cases with exact text;
  - AC21: adds `bash300` and the compact-versus-full rule;
  - AC22: works from any view;
  - AC23: sentence case and the control chip;
  - AC24: lists `store.listed()`;
  - AC25: `floorCounts().present`, grey rings, no green;
  - AC26: `src=plan`, «etapas» instead of «tareas», and the F3 cross-check;
  - AC27: ring labels and «Transcurrido» equals F3;
  - AC28: the F3 `layout` line and the stacking order;
  - AC29: the concrete pairs;
  - AC30: adds the Consumo view;
  - AC31: sentence case, the 0018 status and the S21 row.

  **ACs added:** AC35 (hidden waits disclosed, replacing AC9 for Phase 2 builds), AC36 (long and partial lists), AC37 (no core/host diff).

  **Open questions:** 9 added (the stepper's done style) and assumptions 10–12. **Why:** the user asked to revise Phase 2 with what Phase 1 delivered and with the answers to Open questions 2 and 3, before approving it.
- 2026-12-12 (S20 joint verification). Added `## Verification` with the joint results and the AC11 table. Step 11 was Codex's; Claude wrote it because Codex ran out of quota.
- 2026-12-12 (user decisions). Added the Spanish summary and `## Approval` at the top (Phase 1 is not approved yet). Step source order now desktop `update_plan` → `TodoWrite`/Task tools → subagents; `TaskSource` gained `plan` and `subagents`; Phase 1 steps 1, 2, 3, 4, 5, 6, 10 and 12 changed to match; Open question 1 resolved. Edited in place: AC2 (≥35 tests), AC5 (`--kind none`), AC14 (plan and subagent kinds in the leak check), AC20 (step wording and «Etapas (subagentes)»), AC31 (README describes the source order). Added AC32 (desktop step list), AC33 (source order), AC34 (subagent fallback); they belong to Phase 1 despite following AC31. Icon rule clarified (licensed sets only). Why: the user asked to see the desktop step list and, failing that, subagents as stages; tool shapes were verified against a real transcript (read-only).
