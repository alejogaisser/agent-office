<!-- software-team plan -->
# Agent Office v3: visual redesign (dark console, one dark-red accent)

Replaces the S18 «Control de misión» visual direction (cyan on navy, Segoe UI). AC IDs below are local; elsewhere cite them as `v3-AC<n>`. UI strings stay in Spanish (rioplatense, voseo); existing English labels (Fit, F3) stay (AC62).

## Handoff

### Goal
Agent Office looks like the user's reference dashboards: near-black greys, one deep signal-red accent reserved for state, selection and live things, monospace type with large numerals, dense square hairline panels, and a wireframe office whose rooms glow red while their agent works, with particle fibers between rooms. Every current feature, data point and budget is kept.

### Context
- `ui/src/styles.css`: today's tokens (S18 cyan `#7de9fb` on `#111d2c`, Segoe UI, radii 5–11 px); full rewrite.
- `ui/src/control.ts:203-233`, `ui/src/optin-dialog.ts:17-41`: inline `<style>` blocks with old blue-slate colors (`TODO(S18)`); move them into `styles.css`.
- `ui/src/panel.ts`, `usage-panel.ts`, `flow-panel.ts`, `timeline.ts`, `options.ts`, `sidebar.ts`, `pills.ts`, `waits.ts`, `perm-card.ts`, `tooltip.ts`, `debug.ts`, `session-name.ts`, `stale.ts`: DOM builders. Keep their IDs, `data-fid`/`data-id`/`data-wait-since`/`data-count-until`, roles, aria and queried classes (`.whead`, `div.wperm pre[data-fid]`, `.building`, `.floor`, `.stale-toggle`, `.wait-marker`, `.wait-pill`).
- `ui/src/main.ts`: wiring (store, deltas, quota, ambient, minimize, focus); add the top bar and the theme import.
- `ui/src/scene/floorplan.ts`, `decor.ts`, `props.ts`, `themes.ts`, `palette.ts`, `person.ts`, `lighting.ts`, `shadows.ts`, `labels.ts`, `marker.ts`, `office.ts`, `renderer.ts`, `walk.ts`, `tweens.ts`: scene. Room state is already a vertex-color write (`setRoomLight`), so the new look stays a material change.
- `ui/src/scene/office.ts` (S18 WIP, commit 5602): `enter`, `deliver`, `acceptReport`, tool gestures and the activity note use `Delta.spawned` and `Delta.reports` (core commit efdc). Keep this motion logic; only restyle it and add fiber bursts.
- `ui/src/session-name.ts`: S18's `SessionView.displayName` presentation. Keep it.
- `ui/src/types.ts`: `AgentView.parentId`, `tokens.output`, `Handoff`, `ReportEvent`, `SessionFlow`, `QuotaUpdate`. These feed fibers, the graph and the numerals, so no new core signal is needed.
- `src-tauri/tauri.conf.json`: CSP `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:`. Inline SVG via DOM and inline style attributes are allowed, and font files would have to be `'self'`.
- `scripts/simulate.mjs` (scenarios `static`, `static --idle`, `multi-team`, `walk`, `overflow`, `waiting*`, `usage-climb`, `usage-ranking`, `flow-*`, `timeline*`, `control`, `perm`) and `scripts/measure-resources.ps1`: verification.
- `docs/decisions/0001`, `0003`, `0004`, `0005`, `0006`, `0008`, `0015`, `0016`, `0018` (written with this plan) and `docs/lessons-learned.md`: rules followed here.
- `docs/product/agent-office-utilidad/build/S18-plan.md`, `S11-plan.md` (AC72–AC75), `S17-plan.md` (AC29/AC30 method), `slices.md` (Common constraints: no textures, primitives with vertex colors, budgets).
- [Windows 11 font list](https://learn.microsoft.com/typography/fonts/windows_11_font_list): Cascadia Mono ships with Windows 11, ExtraLight to Bold.
- [three.js EdgesGeometry](https://threejs.org/docs/#api/en/geometries/EdgesGeometry) and [LineBasicMaterial.linewidth](https://threejs.org/docs/#api/en/materials/LineBasicMaterial.linewidth): WebGL lines are always 1 px.

### Constraints
- ADR 0001: no UI framework, no Tauri plugins, no new npm dependencies (`ui/package.json` keeps only `@tauri-apps/api` and `three`).
- ADR 0003: the core stays renderer-agnostic. **No Rust changes**: `crates/` and `src-tauri/` stay untouched.
- ADR 0005: no network, strict CSP unchanged, no font, image or texture assets (v2-AC24, S10 AC71). Glow comes only from vertex colors, additive blending and a small point shader.
- Budgets (ADR 0004, 0008, S18 Restricciones): CPU ≤4.0 % visible with default ambient, ≤1.0 % visible working with `ambientFps: 0`, ≤0.3 % visible idle with `ambientFps: 0`, ≤0.3 % minimized. Total private memory ≤500 MB, host ≤40 MB, ≤400 draw calls, 60 fps cap for motion.
- Render on demand (v2-AC20, 0008): 0 frames while idle with `ambientFps: 0` or reduced motion, and none while minimized. Every new animation is finite (`runTween`) or ambient-gated. If a budget fails, trim in 0008's order: pixel ratio down to 1 first.
- Read-only on `~/.claude`, never open `*.key`. Control (0015/0016) behavior is unchanged: restyle only.
- Accessibility: no state by color alone (always text or an aria label), focus always visible, `prefers-reduced-motion` respected (CSS and scene), and WCAG AA text contrast (4.5:1, and 3:1 for UI parts and focus).
- Lesson 2026-11-27: views rebuilt with `replaceChildren` must restore focus by `data-fid`/`data-id`.
- Existing tests are not modified. `cargo test -p office-core` and `npm --prefix ui run build` keep passing.

### Files to touch
- `ui/src/tokens.json` (create): the single source of design tokens (colors, scene colors, font stack, sizes, contrast pairs).
- `ui/src/theme.ts` (create): typed tokens, `applyCssTokens()` (sets CSS custom properties when imported) and `sceneColor(name): number`.
- `ui/src/ui-kit.ts` (create): DOM helpers `el`, `mod`, `segBar`, `blockRow`, `miniBar`, `bigNum`.
- `ui/src/topbar.ts` (create): live counter strip.
- `ui/src/flow-graph.ts` (create): static inline-SVG node graph of `SessionFlow`.
- `ui/src/scene/fibers.ts` (create): fiber curves and particles, `fiberLinks()`, bursts.
- `scripts/check-tokens.mjs` (create): token, stray-color, style-rule and contrast checks (Node 20, no dependencies).
- `scripts/capture-window.ps1` (create): window or crop screenshot with color statistics and a hash.
- `ui/tsconfig.json` (modify): `"resolveJsonModule": true`.
- `ui/index.html` (modify): `<meta name="color-scheme" content="dark">` and `<header id="topbar">` before `#app`.
- `ui/src/styles.css` (modify, full rewrite): tokens via `var()` only, and absorbs the control/dialog rules.
- `ui/src/main.ts` (modify): `import "./theme"` first, top bar updates.
- `ui/src/panel.ts` (modify): modules, alert cards and tabs.
- `ui/src/usage-panel.ts` (modify): hero numerals, segmented meter and ranked rows with mini bars.
- `ui/src/flow-panel.ts` (modify): modules, graph, cause rows with mini bars.
- `ui/src/timeline.ts` (modify): run-log module.
- `ui/src/options.ts` (modify): cards become modules with a state meta.
- `ui/src/sidebar.ts` (modify): dense rows, status squares, floor stage rows; remove inline styles.
- `ui/src/control.ts` and `ui/src/optin-dialog.ts` (modify): delete `STYLE` and `ensureStyle`.
- `ui/src/tooltip.ts` (modify): drop the inline `backgroundColor`.
- `ui/src/debug.ts` (modify): new F3 lines and an F4 scene-only toggle.
- `ui/src/scene/renderer.ts` (modify): clear color from tokens, MSAA, pixel ratio ≤1.5, simplified lighting.
- `ui/src/scene/floorplan.ts` (modify): hidden-line fill, edges, halos and screens from tokens; no bulbs, no contact shadows.
- `ui/src/scene/decor.ts` (modify): returns detail geometry only; no sky panes, ceiling panels or pulse.
- `ui/src/scene/palette.ts` (modify): `MONITOR_COLOR` from tokens.
- `ui/src/scene/person.ts` (modify): grey shared materials and an accent torso while working; drop role, skin and hair colors.
- `ui/src/scene/lighting.ts` (modify): the hour gives a brightness `level` only.
- `ui/src/scene/labels.ts` (modify): state suffix and `data-light`.
- `ui/src/scene/office.ts` (modify): fibers, label state, timestamped activity note, no shadows.
- `ui/src/scene/shadows.ts` (delete): contact shadows have no meaning on black.
- `README.md` (modify): visuals, F3/F4 fields, the two new scripts.
- `docs/product/agent-office-utilidad/build/slices.md` (modify): S18 row marked superseded (visual), new S19 row for v3.

### Out of scope
- Any change in `crates/office-core` or `src-tauri` (signals, IPC, config keys, CSP, window config).
- New data or features: sparkline time series, new metrics, notifications, settings.
- Light theme, theme switcher or a configurable accent.
- Floor plans, catalog, routing, handoff semantics, S18 walk sequences (kept as is), finishing S14 functionality, ADR 0017 (reserved for S14).
- Bundled fonts, textures, full-screen post-processing, Line2 fat lines, new npm packages.

### Acceptance criteria
- AC1: Build and tests pass and the core is untouched. Check: `cargo test -p office-core`; `npm --prefix ui run build`; `git diff --name-only f74f -- crates src-tauri`. Pass: both exit 0 and the diff prints nothing.
- AC2: Tokens live in one place. Check: `node scripts/check-tokens.mjs`. Pass: prints `TOKENS ok`. `ui/src/tokens.json` has `color.bg=#0a0a0a`, `color.accent=#c42b2b`, `color.accentStrong=#e04848`, `color.accentDim=#6e1a1a`, `color.accentFill=#1a0d0d`, `size.radius=0px`, `size.radiusChip=2px`, `size.hair=1px`, and `font.mono` starts with `"Cascadia Mono"` and contains `Consolas` and `monospace`. `ui/src/theme.ts` is the only TS file importing `tokens.json`.
- AC3: No stray colors, fonts or style blocks. Check: `node scripts/check-tokens.mjs`. Pass: prints `STYLE ok`. That means `styles.css` has 0 matches of `#[0-9a-fA-F]{3,8}\b` or `rgba?\(`. `ui/src/**/*.{ts,css}` plus `ui/index.html` (excluding `tokens.json`) has 0 case-insensitive matches of the banned list (`7de9fb 9cf1ff 111d2c 0b111a 16273a 1a2d42 eef7ff 2a4157 526e87 ffcd81 ffbc96 a6dfb7 ffaaa6 1b1f27 11141a 4f7cac 333b4a 4a5568 2c3340 333c4d 9cc4ff cbd9e7 a4b9cd f2c14e`, as `#` or `0x`). There are 0 `createElement("style")`, 0 `Segoe`, and 0 `infinite`. Every `border-radius` uses `var(--radius`, `0` or `50%`; every `font`/`font-family` uses `var(--mono)` or `inherit`; every `box-shadow` contains `--accent-glow` or `none`.
- AC4: Text contrast meets AA. Check: `node scripts/check-tokens.mjs`. Pass: prints `CONTRAST ok` with each ratio. All `contrastPairs.text` are ≥4.5: text/bg ≈15.9, accentStrong/bg ≈4.89, accentStrong/surface ≈4.74, accentStrong/accentFill ≈4.69, muted/surface2 ≈5.29, muted/accentFill ≈5.49, text2/surface2 ≈7.24, bg/text (primary button) ≈15.9. All `contrastPairs.ui` are ≥3.0: accent/bg ≈3.51, focus/bg ≈15.9.
- AC5: The font is mono everywhere, from the system. Check: `rg -n "@font-face" ui/src`; `Get-ChildItem ui -Recurse -Include *.woff,*.woff2,*.ttf,*.otf,*.png,*.jpg,*.svg,*.glb -Exclude node_modules`; a screenshot of all 4 tabs (visual). Pass: no matches, no files, and every text in the screenshots is monospace.
- AC6: The top bar counts live. Check: setup R with `multi-team` at 1200x760, then compare with `cargo run -p office-core --bin office-dump -- --once` (same env). Pass: `#topbar` shows «Sesiones», «Trabajando», «Te esperan» and «Límite 5 h». Sesiones = listed sessions, Trabajando = agents with a WORKING activity in non-closed sessions, Te esperan = cards in Ahora, Límite = the panel pill's quota text. With an empty root it shows `0 / 0 / 0`, and «calculando el %…» before the first quota update.
- AC7: Every panel section uses the module header. Check: `rg -n "\"psec\"|psec " ui/src`; `rg -c "mod\(" ui/src/panel.ts ui/src/usage-panel.ts ui/src/flow-panel.ts ui/src/timeline.ts ui/src/options.ts`; capture C (full window) of each tab (visual). Pass: 0 `psec`, each file ≥1, and every section has a 1px-bordered header row (uppercase title left, metadata right), square corners and no gaps between modules.
- AC8: «Te esperan» shows alert cards. Check: setup R with `waiting-permission`, then `waiting` (question), then `waiting-finished --reason finished`, then an empty root. Pass: the module meta is `<n> · <m:ss>` (live). Question and permission cards have class `wcard--alert`, a 1px accent border, `--accent-fill` background, the reason as text («Permiso»/«Pregunta», uppercase by CSS) and a ≥24px `--accent-strong` timer. Finished cards are neutral (no accent). Clicking a card, the marker and a pill still focuses `.whead[data-id]`. With no wait it shows «Nadie te espera» and meta `0`.
- AC9: The 5-hour window shows hero numerals and a segmented meter. Check: `usage-climb --threshold 80`, then the same with `--gap 20`. Pass: tokens and `~70 %` are hero numerals (≥28px); meta «se libera ~HH:MM»; a 20-cell bar with `role="meter"`, `aria-valuenow=70`, `aria-valuetext` containing «estimado», 14 filled neutral cells and an `--accent-dim` notch at cell 16. After the increases pass 80 %, the filled cells are accent and the «Alerta: pasaste el 80 %…» text shows. With status `scanning`/`noHits` the bar is hidden and the status text shows.
- AC10: «Quién consume» uses ranked rows with mini bars. Check: `usage-ranking`, Consumo tab, compare with its `EXPECT`. Pass: rows show a two-digit rank («01»), name with ellipsis, a mini bar whose inner width equals `percentTenths/10` % (`role="img"` and an aria-label with the share), then tokens and % right-aligned. Totals match `EXPECT`, and «+N sesiones/agentes» shows when present.
- AC11: «Qué pasó» is a run log. Check: `timeline`, Sesión tab; then `timeline-big`. Pass: each row is `HH:MM` (fixed column), kind label (DOM text unchanged, uppercase by CSS), agent, summary. Meta is `<n> eventos`. Error and limit rows have a 2px accent left marker plus their kind text. «nuevo» is an accent-outline tag. `timeline-big` still starts with «Historia parcial: desde HH:MM».
- AC12: Flow shows a node graph. Check: `flow-nested`, then `flow-main-only`, Sesión tab. Pass: the Flujo module has an inline `<svg role="img">` with one node per agent (max 24, otherwise a `+N` node), one line per launch edge and a `<title>` «Flujo: Main lanzó N subagentes». The text list and «Causas por agente» rows (each cause with a mini bar) remain. `flow-main-only` has no SVG and shows «Main no lanzó subagentes».
- AC13: The sidebar shows stage rows. Check: `multi-team`, select building team0; then `stale`. Pass: building rows show a status square plus the existing status text. The selected row has a 2px accent bar and `aria-pressed=true`. Floor rows 5..1 each show number, label, a block row of `min(agents,8)` cells (working = accent, present = grey) and text `w/t`, with aria-label «<Equipo>: <w> trabajando de <t>». Empty floors show «Sin agentes». `rg -n "style\.(color|opacity)" ui/src/sidebar.ts` finds nothing, and «Mostrar sesiones viejas (N)» still works.
- AC14: The stage HUD and labels state their meaning. Check: `multi-team` team0 Software; then `waiting` session B. Pass: `#sign` shows `<sesión> · Piso <n>` (uppercase meta), the floor label ≥24px and a big numeral `<working> / <agents>` labeled «trabajando / agentes». Room labels end in « · trabaja» (lit) or « · espera» (dim) with `data-light`. The boss marker for a question or permission is an accent card, and for «Terminó» it is neutral.
- AC15: The idle scene has no accent. Check: `static --idle`, session static0, capture C on the stage crop. Pass: F3 `lit 0`; `nearBlackPct ≥ 60`, `accentPct ≤ 0.05`, `otherHuePct ≤ 0.05`, `cyanPct = 0`.
- AC16: The working scene glows red and has no other hue. Check: `multi-team` team0 Software, capture C on the stage crop. Pass: F3 `lit ≥ 3`; `accentPct ≥ 1.0`, `otherHuePct ≤ 0.05` (people included), `nearBlackPct ≥ 40`.
- AC17: Dim rooms are distinct. Check: `static`, session static1. Pass: F3 `lit 0` and `dim ≥ 1`, the dim labels end in « · espera», and capture C `accentPct ≤ 0.05`.
- AC18: Fibers connect rooms. Check: `multi-team` team0 Software, F3; two captures C 500 ms apart with default ambient, then with `ambientFps: 0`. Pass: F3 `fibers links=2 particles=P` with 2 ≤ P ≤ 16. With default ambient the two hashes differ; with `ambientFps: 0` they are equal and F3 `frames` does not change over 30 s.
- AC19: Handoffs and reports burst along fibers. Check: `walk` (3 spawns and 3 returns on Software) with F3 open; repeat with Windows animation effects off (reduced motion). Pass: F3 `bursts` ≥ 6 at the end. With reduced motion `bursts` stays 0 while the handoff walks still play (AC66), and fibers stay drawn statically.
- AC20: Rendering stays on demand. Check: `ambientFps: 0`, `multi-team` team0 Software, F3 `frames` before and after 30 s idle, 30 s minimized, and 30 s idle with reduced motion and default ambient; after `walk` ends, `frames` 2 s after F3 `walkers 0`. Pass: unchanged in all four cases.
- AC21: Budgets hold. Check: release build, `pwsh scripts/measure-resources.ps1 -ProcessId <pid> -Seconds 60` (S17 method). Pass: `static` visible, default ambient ≤4.0 %; `multi-team` with `ambientFps: 0` ≤1.0 %; `static --idle` with `ambientFps: 0` ≤0.3 %; minimized (both modes) ≤0.3 %; `privateMB ≤ 500` and `hostPrivateMB ≤ 40` throughout. `overflow` Software F3 shows `calls ≤ 400` and `build ≤ 150 ms`, and after 5 floor switches `geometries` returns to the first value.
- AC22: CSS respects reduced motion. Check: `rg -n "infinite" ui/src/styles.css`; read the `@media (prefers-reduced-motion: reduce)` block. Pass: no matches, and the block sets `transition: none` and `animation: none` on `*, *::before, *::after`.
- AC23: Focus is visible and kept. Check: Tab through sidebar, view controls, tabs, cards and buttons with capture C at 5 stops; then `multi` with focus on a building row for 10 s. Pass: every stop shows a 2px `--focus` outline with offset, and focus stays on the same row across deltas.
- AC24: The opt-in control is restyled and still works. Check: control on with `AGENT_OFFICE_SETTINGS_PATH` in a throwaway folder; `control --step a`, `control --step b`, `perm --tool bash`, `perm --tool bash --sub`; open «Activar control…» and «Deshacer control…». Pass: cards show radio/checkbox rows, «Enviar respuesta», «Contestar en Claude», «Aprobar»/«Rechazar»/«Decidir en Claude» and the countdown. `HOOK-END exit=0` and `MATCH` match the choice. The dialogs are square, mono and token-colored, and Esc closes them.
- AC25: F3 and F4 work. Check: press F3, Shift+F3, F3; then F4 twice. Pass: F3 shows all previous lines plus `edges <n>`, `fibers links=… particles=… bursts=…`, `build <ms> ms` and `stage <x>,<y> <w>x<h> @<dpr>`. Shift+F3 resets timing, and F3 hides it. F4 hides every DOM overlay over the canvas and F4 restores them.
- AC26: Interactions are unchanged. Check: `waiting-burst`, `stale`, `waiting` with the Claude window closed. Pass: pill click selects and focuses the card; «Ir a Claude» shows the banner; stale toggle, tabs, panel collapse/pill, camera rotate/Fit/zoom and tooltips work; names follow `displayName` as before.
- AC27: The narrow window has no overflow. Check: 900x600, panel open, `usage-climb`; capture C (visual). Pass: no horizontal scrollbar, hero numerals fit their module, and F3 shows `fit ok`.
- AC28: The hour changes only neutral brightness. Check: config `testHour` 12:00, then 00:30, `multi-team` team0 Software, capture C. Pass: F3 `hora` shows the test hour; `nearBlackPct` differs by ≤5 points and `accentPct` by ≤20 % relative between the two.
- AC29: Docs are updated. Check: `rg -n "wireframe|F4|check-tokens|capture-window" README.md`; `rg -n "S18|S19" docs/product/agent-office-utilidad/build/slices.md`. Pass: README describes the wireframe office, the dark-red state accent, the F3/F4 fields and both scripts. slices.md marks S18's visual direction superseded by v3 (ADR 0018) and lists S19 «Rediseño v3».

## Design decisions and trade-offs

**Verification setup.** *R*: `node scripts/simulate.mjs --root <tmp> --scenario <x>`, then run the app with `AGENT_OFFICE_CLAUDE_DIR=<tmp>` at 1200x760. Back up and restore `%APPDATA%\agent-office\config.json` when changing `ambientFps`/`testHour`, and never touch the real `~/.claude`. *C*: read F3 `stage`, hide F3, press F4, then run `pwsh scripts/capture-window.ps1 -Name agent-office -Crop <x,y,w,h> -Out <png>`, or omit `-Crop` for the full window. The crop excludes DOM text, so ClearType fringes do not count as color.

**capture-window.ps1.** It finds the PID's visible window of class «Tauri Window» (lesson 2026-11-28) and brings it forward. It copies the client rect with CopyFromScreen (`-PrintWindow` uses PrintWindow flag 2), crops, saves a PNG and prints one JSON line `{width,height,nearBlackPct,accentPct,otherHuePct,cyanPct,hash,out}`. Stats are computed in an `Add-Type` C# loop. Definitions in HSV: nearBlack = max channel ≤24; accent = hue ≥345° or ≤15°, S ≥0.45, V ≥0.20; otherHue = S ≥0.35, V ≥0.25, hue outside 330°–30°; cyan = hue 170°–200°, S ≥0.35, V ≥0.5; hash = SHA-256 of the cropped pixels.

**Tokens** (`tokens.json` is the only source; `theme.ts` maps camelCase to `--kebab` vars):

| Token | Value | Use |
|---|---|---|
| bg / surface / surface2 | `#0a0a0a` / `#0f0f0f` / `#151515` | app and scene clear / module bodies / hover, inputs, code |
| line / lineStrong / faint | `#262626` / `#3a3a3a` / `#5c5c5c` | hairlines / control borders / non-text only |
| text / text2 / muted | `#e6e6e6` / `#a3a3a3` / `#8a8a8a` | primary / values / uppercase labels and meta |
| accent | `#c42b2b` | fills, borders, filled segments, selection bars (non-text) |
| accentStrong | `#e04848` | accent text and timers, only on bg, surface or accentFill |
| accentDim / accentFill / accentGlow | `#6e1a1a` / `#1a0d0d` / `#c42b2b59` | notch, alert footer / alert card fill / glow shadow |
| bgPlate / focus | `#0a0a0ad9` / `#e6e6e6` | label plates / 2px focus outline (neutral, so red keeps its meaning) |
| font.mono | `"Cascadia Mono", "Cascadia Code", Consolas, "Lucida Console", monospace` | all text; hero numerals weight 300 |
| size | hair 1px, radius 0px, radiusChip 2px, fsLabel 11px (uppercase, tracking .08em), fsBody 13px, fsTitle 16px, fsNum 24px, fsHero `clamp(28px,3.2vw,40px)`, space 2/4/8/12/16 | |
| scene | clear `#0a0a0a`, fill `#0c0c0c`, floorDark `#0c0c0c` / floorDim `#161616` / floorLit `#3a1111`, haloCore `#4a1010`, edgeDark `#2e2e2e` / edgeDim `#6b6b6b` / edgeLit `#e04848`, propDark `#262626` / propDim `#4a4a4a` / propLit `#8a2222`, edgeNeutral `#3a3a3a`, screenOff `#1a1a1a` / screenIdle `#3a3a3a` / screenWork `#c42b2b`, personHead `#bdbdbd`, personBody `#6b6b6b`, personWork `#c42b2b`, personSleep `#3a3a3a`, personLegs `#4a4a4a`, fiberIdle `#3a3a3a`, fiberWork `#c42b2b`, particle `#e04848` | |

The accent is a signal red, not bordeaux. `#c42b2b` passes 3:1 as a UI color but not 4.5:1 as text, so text uses `#e04848`. Hover never changes an accent card's fill, only its border, because accentStrong on `#151515` drops to 4.51. Accent marks only: working (rooms, people, screens, fibers, stage blocks), question and permission waits, selection (building, floor, tab), live timers, the quota over its threshold, and the opt-in footer. «Terminó» and idle states are grey.

**Layout.**
```
#topbar 28px: AGENT OFFICE | SESIONES 3 | TRABAJANDO 5 | TE ESPERAN 1 | LÍMITE 5 H ~62 %
#sidebar          | #stage (canvas + HUD)                     | #panel
OFICINA         3 | PISO 2 · SESIÓN A           [ 3 / 8 ]     | ACTIVIDAD          OCULTAR ›
■ Sesión A        | SOFTWARE        trabajando / agentes      | AHORA 1 | CONSUMO | SESIÓN | OPCIONES
  trabajando      |                                           |-- TE ESPERAN ---------- 1 · 3:12
  5 GAME   ····0/0|      wireframe office, red rooms,         | ▌PERMISO                  03:12
  2 SOFT   ■■□ 2/3|      fibers boss → rooms                  |  Sesión B · proyecto
□ Sesión B        | [pills]                     [⟲][Fit][⟳]   |-- LÍMITE DE 5 H ---- se libera 18:40
MOSTRAR VIEJAS (2)| 14:02 · Coder · Edit                      | 708 k        ~62 %
                  |                                           | ■■■■■■■■■■■■□□▏□□□□□
                  |                                           | SOLO LECTURA. SIN RED, SIN TOKENS…
```
`body` is a flex column: top bar plus `#app` (the existing three-column flex). Columns are separated by 1px `--line`. The panel is a stack of `.mod` modules with 1px separators and no margins: `header.mod__head` (28px, `h2|h3.mod__title` uppercase muted left, `.mod__meta` text2 right) and `.mod__body` (8px 10px). Buttons are 28px tall, square, 1px lineStrong and uppercase. `.btn--primary` is filled `--text` with `--bg` text, and `.btn--danger` has accentStrong text on an accent border.

**Panel mapping.** «Te esperan» → module with `wcard--alert` cards. «Límite de 5 h» → `bigNum` tokens and %, plus a `segBar` of 20 cells with `role=meter` and the costs block. «Quién consume» → ranked rows with `miniBar`. «Qué pasó» → run log. «Flujo» → `flowGraph` SVG plus the existing list; «Causas» rows → `dl` with a `miniBar` per cause (cause/total). Floors → sidebar stage rows (`blockRow`). Opciones cards → modules whose meta shows the state chip (Activo/Apagado…). Top bar → live counters, updated only on delta, quota or control change (no clock timer). DOM text stays in sentence case and CSS uppercases it, so screen readers read normal words.

**ui-kit.ts signatures.** `el(tag, cls?, text?)`; `mod(title, o?: {id?, meta?, level?: 2|3, alert?: boolean}): {root, title, meta, body}`; `segBar(o: {cells, filled, marker?: number|null, tone: "neutral"|"accent", meter?: {now, max, text}, label}): HTMLElement`, where cells are spans with `data-on`, the root has `data-filled`, and `role=meter` when `meter` is set, otherwise `role=img`; `blockRow(states: ("work"|"idle"|"empty")[], label)`; `miniBar(fraction 0..1, label)` with an inner span `style.width`; `bigNum(value, label, tone?)`.

**Scene approach.** It is a hidden-line wireframe. `buildCell` uses two `Mesher`s per cell: *struct* (floor, walls, door posts) and *props* (the rest). Fill is one merged `Mesh` (rooms, decor detail, corridors, slab) with `MeshBasicMaterial({vertexColors, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1})`. Its color attribute is overwritten with `scene.fill`, and per-cell floor ranges get floorDark/Dim/Lit, so the props' palette literals become inert. Edges come from `EdgesGeometry(geom, 30)` per struct and props part, with a color attribute, merged into one `LineSegments`. Per-cell ranges are kept for state writes, and decor, corridors and slab are neutral. Halos are one merged geometry of vertex-color fans (center plus 24 rim vertices, radius `0.55·min(w,d)`, y=0.02) per role/boss room, drawn additive with `depthWrite: false`; lit sets the center to `haloCore`, otherwise black. Screens stay instanced with `MeshBasicMaterial`. People keep their 7-mesh rig with shared Lambert greys. Torso and arms use `personWork` while working and `personSleep` while sleeping. Hair uses the head material. There are no role, skin or hair colors, and `buildPerson(seed, overlay)` drops its `role` parameter. `lighting.level` (night 0.82, morning or sunset 0.92, day 1.0) scales neutral, dim and dark edges and the light intensities for people. Lit colors and fill are never scaled. Renderer: `antialias: true`, `setPixelRatio(min(devicePixelRatio, 1.5))` (constant `MAX_PIXEL_RATIO`), no sky pane, clear color `scene.clear`.

**Fibers** (`scene/fibers.ts`). `fiberLinks(s, team, cellOf(agent), bossKey|null, stairsKey): FiberLink[]` is pure. For each non-done subagent on the floor, the source is its parent's room when the parent is on the floor, the boss when the parent is main and Main is here, else the stairs. The target is its room. Links are deduped by room pair, with `working = any`, `particles = min(8, Σ 1+floor(log2(1+output/2000)))`, max 24 links and 192 link particles. `class Fibers { constructor(group); setLinks(links); burst(fromKey, toKey): boolean; frame(now, ambient); settle(); stats(): {links, particles, bursts}; dispose() }`. Curves are quadratic Béziers from room center to room center at y=0.9, with the control point at y=1.6+0.08·distance and 24 segments, in a preallocated `LineSegments` (fiberWork or fiberIdle) with `setDrawRange`. Particles are one `Points` with a small `ShaderMaterial` (point size 7·pixelRatio, `smoothstep` radial alpha from `gl_PointCoord`, additive, no texture). Static positions are `t=(i+0.5)/K`. `frame` advances them (0.25 curve/s) only when `ambient` and the link works. `burst` is refused (returns false) under reduced motion, while hidden, or with 6 bursts active. Otherwise it runs `runTween(1200)` with 12 of the 72 reserved particles and increments the cumulative counter. `office.applyDelta` bursts spawn (parent room → room), return (room → boss/parent/stairs) and reports (sender room → recipient room). `cancelLiveMotion` calls `settle()`.

**Cost.** Draw calls per floor: fill 1, edges 1, halos 1, screens 1, fiber lines 1, particles 1, people 7 each. This removes the bulbs (one per room), contact and people shadows, sky panes, ceiling and the plant. The `overflow` Software floor is expected at about 100 calls (S17: 109). Edges add about 1–2 MB of geometry per floor. MSAA plus pixel ratio 1.5 adds about 20–35 MB of GPU memory at 1200x760@150 %, within 500 MB. Idle cost is zero: nothing animates without ambient or a finite tween.

**Rejected.** UnrealBloom/EffectComposer: extra full-screen render targets, 3–5× the per-frame cost, and +30–60 MB. Line2 fat lines: heavier, and the reference uses hairlines. Canvas-texture glow sprites: break the no-texture constraint. A bundled OFL font: adds an asset, a license and font-src, while Cascadia Mono already ships. A 2D SVG office: loses walks and the metaphor. Pure x-ray wireframe: props clutter. Tokens duplicated in CSS and TS: drift.

## Risks and edge cases
- `EdgesGeometry` build time on a floor switch: F3 `build` measures it. Above 150 ms, cache edge and fill geometries per team key (not disposed on floor change; up to 5 floors).
- 1px lines at pixel ratio 1.5 can look faint: raise the `edge*` tokens, never the line width. If AC21 fails, set `MAX_PIXEL_RATIO=1` first (0008 order).
- Hairline flicker where edges sit on fill: polygonOffset on the fill. Overlapping coplanar floors (corridor vs room) need a 0.005 y offset.
- ClearType fringes would fake color stats: scene stats use the F4 crop only, and panel colors are verified by `check-tokens` plus visual review.
- The theme is applied by JS: before the module runs, the page paints the dark default (`color-scheme: dark`). `theme.ts` must be the first import in `main.ts`.
- Focus and scroll: modules are rebuilt by `replaceChildren`. Keep the `data-fid` restore in `Panel.render`, `control.restoreScroll` and the sidebar/pills patterns. `usagePanel.element` is persistent, so build its module structure once in its constructor.
- Particles during long working periods run only at ambient cadence (24 fps default, already budgeted at 4 %). With `ambientFps: 0` they are static.
- Agents whose room is missing on the plan fall back to `<team>-other` (`roomCell`). Links with source = target are dropped. Cross-floor parents use the stairs.
- More than 24 flow nodes collapse into `+N`. More than 200 edges keep the existing «Se muestran X de Y eventos».
- Hour light and contact shadows are reduced (S11 AC72/AC73). ADR 0018 records it, and Open question 1 asks the user.

## Ordered steps
1. **Tokens.** Create `tokens.json` (groups `color`, `scene`, `font`, `size`, `contrastPairs: {text: [fg,bg][], ui: [fg,bg][]}` as in AC4). Set `resolveJsonModule`. Create `theme.ts`: `export const TOKENS`, `export function sceneColor(k): number` (parses `#rrggbb`), `export function applyCssTokens(root=document.documentElement)`, called once at import. Make `import "./theme";` line 1 of `main.ts`. Add the meta and `<header id="topbar" aria-label="Resumen en vivo"></header>` to `index.html`.
2. **check-tokens.mjs.** Read the files listed in AC2–AC4, with no dependencies, and print `TOKENS|STYLE|CONTRAST ok|fail` plus a JSON detail line. Exit 1 on any failure. Contrast uses WCAG 2.x relative luminance, and 8-digit hex is compared on its RGB.
3. **styles.css rewrite** in sections: base and reset (mono, 13px, `--bg`, scrollbar-color), shell/topbar, `.mod`, buttons/chips/tags, sidebar/stage rows/status squares, stage HUD/labels/bubbles/marker/pills/viewctl/activity note, panel head/tabs/footer (`.pfoot.on` accent), wait cards (`.wcard--alert`, glow `0 0 0 1px var(--accent), 0 0 12px var(--accent-glow)`), quota/segbar/notch, rankings/miniBar, run log, flow graph (`.fg-edge`, `.fg-edge--msg` dashed, `.fg-edge--pending` accent, `.fg-node`, `.fg-label`), options, control cards and dialog (rules moved from `control.ts`/`optin-dialog.ts`), tooltip, `.session-name-tip`, `#debug`, `#stage.scene-only` (hides `#overlay`, `#sign`, `#wait-pills`, `#viewctl`, `#empty`, `#tooltip`, `#panel-pill`, `#debug`), `:focus-visible` (2px `--focus`, offset 2px), a reduced-motion block, and `@media (max-width: 980px)`. Then delete `STYLE`/`ensureStyle` in `control.ts` and `optin-dialog.ts`, and the inline color in `tooltip.ts`.
4. **ui-kit.ts** with the signatures above.
5. **Panels.** `panel.ts`: `renderAhora` builds `mod("Te esperan", {meta})` with the oldest wait as a live `timeEl`; `card()` adds `wcard--alert` for question/permission and a `.wtimer` (big `timeEl`); keep the `.whead` structure, `data-*` and handlers. `usage-panel.ts`: constructor builds `mod("Límite de 5 h")` with `bigNum` tokens and %, status, `segBar` (filled `round(pct/5)`, marker `round(threshold/5)`, tone accent when warned), alert, caption, costs, details and link. `renderRankings`/`rankingList` → ranked rows with `miniBar`, and meta = total tokens. `timeline.ts`: header module with the session name (fsTitle) plus a `mod("Qué pasó", {meta: n eventos})` with `ol.tl` rows (`.tltime` fixed width). `flow-panel.ts`: `mod("Flujo")` holds `flowGraph(view, names)` then the existing text, and «Causas por agente» rows get `miniBar(value/countedTenths)`. Create `flow-graph.ts`: `flowGraph(view: SessionFlow, names: string[], maxNodes = 24): SVGSVGElement | null` (null when `launched === 0`), with BFS depth rings (radius `d·min(70, 100/maxDepth)` in viewBox `-180 -110 360 220`), 8px square nodes, 9px labels, classes from step 3 and a `<title id>` linked with `aria-labelledby`. `options.ts`: each `card()` becomes `mod(title, {meta: state})` keeping `data-card`/`data-optin`.
6. **Sidebar and top bar.** `sidebar.ts`: status square span `.sq` with `data-state` (working, alert, idle, closed) next to the unchanged text. Floor rows add `blockRow` (agents on that floor that are not main and not done: work or idle, padded to `min(total,8)`), the text `w/t` and an aria-label, and drop the inline style/opacity in favor of the `.dim` class. `topbar.ts`: `class TopBar { constructor(root); update(c: {sessions, working, waiting, quota}) }` with a signature check. In `main.ts`, call it from `refreshWaits`, `acceptQuota` and the control callback.
7. **Scene base.** `lighting.ts` → `level`. `palette.ts` → token-based `MONITOR_COLOR` (WORKING → screenWork, waiting and done → screenIdle, sleeping → screenOff, error → particle). `renderer.ts` → AA, pixel ratio, clear color, white hemisphere and sun scaled by `level`, `pixelRatio()` export. `decor.ts` → `buildFloorDecor(plan): {detail: BufferGeometry, counts, dispose}` with ceiling 0 and no panes. `floorplan.ts` → fill, edges and halos as designed. `setLight` writes floor, struct edges, props edges and halo center. `applyLighting()` rescales non-lit edges. Add `cellCenter(key)`, `edgeCount()` and `buildMs`. Delete `shadows.ts` and its uses.
8. **People and labels.** `person.ts` as designed. `labels.ts`: `set(key, {done, light})` renders `base`, `✓n` and the state suffix and sets `data-light`. `office.ts`: no `PeopleShadows`. `sync()` calls `labels.set` and `fibers.setLinks(fiberLinks(...))`. `applyDelta` bursts. `frame()` calls `fibers.frame(now, ambient)`. `noteActivity` prefixes `HH:MM · `. `makeCourier` drops the role literal. `debug()` adds edges, fibers and build.
9. **F3/F4.** In `debug.ts`, add the lines from AC25. `stage` is `#scene`'s client rect × dpr relative to the window client origin. F4 toggles `#stage.scene-only` with `preventDefault`.
10. **capture-window.ps1** as specified.
11. **Docs.** Update README (intro sentence, Floors and teams lighting sentence, F3/F4, Other tools) and the slices.md rows.
12. **Verify.** Run AC1–AC5 and AC22 (static), then AC6–AC20 and AC23–AC28 with the setup above, then AC21 on a release build, then AC29.

## Open questions and assumptions
1. Assumed: the hour light becomes a ±18 % brightness on neutral lines (background always `#0a0a0a`) and contact shadows go away. It keeps the `testHour` mechanism and the F3 `hora` line. Non-blocking.
2. Assumed: «Terminó» waits are grey, not red. Red is reserved for question/permission, working, selection and live timers.
3. Assumed: a 28px top bar with live counters is welcome. It costs no timer.
4. Accent values `#c42b2b` (base) and `#e04848` (text) are a proposal. Changing them is a one-line edit in `tokens.json` plus re-running `check-tokens`.
5. Assumed: the S18 motion code in `office.ts` stays and is only restyled. Its S18 ACs (AC223–AC231) are not re-verified here beyond AC19/AC20/AC26.

## Memory
- Decision written: `docs/decisions/0018-visual-direction-v3-dark-console.md` (supersedes the S18 visual direction, which had no ADR; amends 0008's S11 paragraph on hour light and shadows). 0017 stays reserved for S14.
- Lessons appended to `docs/lessons-learned.md` (2): inline `<style>` blocks in TS escape tokens, and the no-texture rule means glow must come from vertex colors or point shaders.

## Verification (2026-12-11)

**User decisions.** Plan approved («Sí, implementalo»). Open questions 1–4 resolved as assumed: S11 time-of-day light and contact shadows may go (Q1), «Terminó» stays grey (Q2), the new top bar stays (Q3), and the accent is `#c42b2b` for fills and borders and `#e04848` for text, described as «rojo oscuro, no bordó» (Q4). ADR 0018 was already accepted.

**Results (first pass plus fix cycle 1 re-verification).**
- Pass: all ACs except the notes below.
- AC19: failed on the first pass (F3 `bursts` 5, needs ≥6). Passed after fix cycle 1: full motion 0→6 and `ambientFps: 0` 0→6. With reduced motion it stays 0 while the walks play and the fibers are drawn statically.
- Regression after fix 1: AC18, AC20, AC26 and AC1 pass. `cargo test -p office-core` all ok (263 ok, 1 pre-existing ignored), the UI build passes, and nothing changed under `crates/` or `src-tauri/`.
- AC21 (partial): measured on a debug build with dev Vite: 0.62 % CPU with ambient on, 0.07 % idle with `ambientFps: 0`, 0.03–0.06 % minimized, 229 MB private, host 6 MB, 98 draw calls, build 34–39 ms. All within budget. **The release-build measurement is still pending**, so AC21 is not closed.
- Need human visual check: AC5, AC7, AC14, AC16, AC17, AC23 and AC27.
- Reviews: security passed (no findings), performance passed (lows only), and code review passed after fix 1. The code-review medium «wait marker at (0,0)» was a false positive: `office.ts` already repositions the marker after update.
- Extra fix outside the loop: the stale toggle now calls `refreshTopBar()`, so the top bar «Sesiones» count follows it (verified 4→7→4).

**Open (not fixed).**
- `#sign` shows 4/4 while the sidebar shows 3/3, because only the sign counts Main.
- The flow graph is unreadable in the 282 px panel. Tighten the viewBox.
- In the `stale` scenario the top bar shows «Te esperan 5» next to «Sesiones 4» (observation only).
- Lows: revert the `P.blue` tweak; dead code (`Mesher.measure`, `mod` alert option, `.flow-bar`, `BlockState` `"empty"`); the stale «plantas, luces» copy in `options.ts`; unused `Fibers.burstCount`; the lighting revision bumps every 2 s even when unchanged; no unit tests for the new pure logic (`fiberLinks`, `flowGraph`, ui-kit).

## Fix cycles
- Cycle 1 (AC19, code): F3 `bursts` was a per-scene counter that reset on floor rebuild. The handoff that triggered the rebuild never burst, so the count ended at 5. Fix: a cumulative `burstTotal` in `OfficeScene` that survives rebuilds, a `burst(from, to)` helper, and `burstHandoffs` called after `buildScene` in the rebuild branch of `main.ts`, so the returns burst exactly once. Re-verified: AC19 pass, with no regressions in AC1/AC18/AC20/AC26.
