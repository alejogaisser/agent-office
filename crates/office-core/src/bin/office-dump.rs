//! Prints the office state as JSON. `--once` prints one Snapshot; `--follow`
//! then streams each Delta as NDJSON (renderer-agnostic contract, ADR 0003).
use office_core::codex::{IncrementalReader, UPDATE_BYTES};
use office_core::place::{Book, Folder, Readers, Trace};
use office_core::{Config, Dismissals, Office, Snapshot, SystemProbe};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn real_now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Claude and, with `--codex-dir`, Codex. The id says whose session it is.
struct Both<'a>(&'a Office, Option<&'a IncrementalReader>);

impl Both<'_> {
    fn of(&self, id: &str) -> Option<&dyn Readers> {
        match office_core::tool::split_session_id(id) {
            Some(_) => self.1.map(|codex| codex as &dyn Readers),
            None => Some(self.0),
        }
    }
}

impl Readers for Both<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.of(id)?.folder(id)
    }

    fn trace(&self, id: &str) -> Trace {
        self.of(id).map_or_else(Trace::default, |reader| reader.trace(id))
    }
}

/// Reads the Codex sessions the app would show and adds them to the snapshot.
fn add_codex(dir: PathBuf, now: i64, cfg: &Config, dismissals: &Dismissals, snap: &mut Snapshot) -> IncrementalReader {
    let mut reader = IncrementalReader::new(dir);
    if let Err(err) = reader.rescan(now, cfg) {
        eprintln!("codex: {:?}", err.kind());
    }
    while reader.has_pending() {
        // the last pass reads nothing: a file that cannot be read is not waited for
        let stats = reader.update(now, UPDATE_BYTES, cfg);
        if stats.bytes_read == 0 && stats.limits_bytes == 0 && stats.files_opened == 0 {
            break;
        }
    }
    let shown = reader.snapshot(now, cfg).sessions;
    let hidden = |id: &str, last: i64| dismissals.get(id).is_some_and(|entry| last <= entry.mark);
    snap.sessions.extend(shown.into_iter().filter(|s| !hidden(&s.id, s.last_activity_at)));
    reader
}

fn main() {
    let mut claude_dir: Option<PathBuf> = None;
    let mut codex_dir: Option<PathBuf> = None;
    let mut once = false;
    let mut catalog = false;
    let mut follow = false;
    let mut timeline: Option<String> = None;
    let mut story: Option<String> = None;
    let mut usage_dir: Option<PathBuf> = None;
    let mut fixed_now: Option<i64> = None;
    let mut stale_minutes: Option<u32> = None;
    let mut metrics = false;
    let mut from: Option<String> = None;
    let mut to: Option<String> = None;
    let mut utc_offset: Option<String> = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--claude-dir" => claude_dir = args.next().map(PathBuf::from),
            "--codex-dir" => codex_dir = args.next().map(PathBuf::from),
            "--once" => once = true,
            "--follow" => follow = true,
            "--catalog" => catalog = true,
            "--timeline" => timeline = args.next(),
            "--story" => story = args.next(),
            "--usage-dir" => usage_dir = args.next().map(PathBuf::from),
            "--stale-minutes" => stale_minutes = args.next().and_then(|v| v.parse().ok()),
            "--metrics" => metrics = true,
            "--from" => from = args.next(),
            "--to" => to = args.next(),
            "--utc-offset" => utc_offset = args.next(),
            "--now-ms" => fixed_now = args.next().and_then(|v| v.parse().ok()),
            "-h" | "--help" => {
                eprintln!(
                    "office-dump [--claude-dir DIR] [--codex-dir DIR] [--once] [--follow] [--now-ms N] [--stale-minutes N] [--catalog]
            [--timeline SESSION_ID [--usage-dir DIR]] [--story SESSION_ID]
            (--codex-dir adds the Codex sessions of that folder to the tasks; not with --follow)
            (--usage-dir also reads dismissed.json: sessions dismissed by hand stay hidden; never written here)
office-dump --metrics --from YYYY-MM-DD --to YYYY-MM-DD [--utc-offset +HH:MM|-HH:MM] [--claude-dir DIR] [--usage-dir DIR]
            prints the three success metrics as JSON (offline, read-only; --utc-offset defaults to +00:00)"
                );
                return;
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }
    if follow && codex_dir.is_some() {
        eprintln!("--codex-dir reads once: it does not go with --follow");
        std::process::exit(2);
    }
    if catalog {
        println!("{}", serde_json::to_string(&office_core::roles::catalog()).unwrap_or_default());
        return;
    }
    let mut cfg = Config::default();
    if let Some(d) = std::env::var_os(office_core::config::ENV_CLAUDE_DIR) {
        cfg.claude_dir = PathBuf::from(d);
    }
    if let Some(d) = claude_dir {
        cfg.claude_dir = d;
    }
    if let Some(m) = stale_minutes {
        cfg.stale_after_minutes = m;
    }
    if fixed_now.is_some() {
        // With a fixed clock, file mtimes are meaningless: disable the active window.
        cfg.active_window_minutes = 60 * 24 * 365 * 100;
    }
    if metrics {
        let (Some(from), Some(to)) = (from.as_deref(), to.as_deref()) else {
            eprintln!("--metrics needs --from YYYY-MM-DD and --to YYYY-MM-DD");
            std::process::exit(2);
        };
        let range = match office_core::metrics::Range::new(from, to, utc_offset.as_deref().unwrap_or("+00:00")) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(2);
            }
        };
        // Without --usage-dir: the same folder the app writes to (never inside the Claude folder).
        let usage = usage_dir.or_else(|| {
            office_core::usage::default_dir(
                std::env::var_os(office_core::usage::ENV_USAGE_DIR),
                std::env::var_os("LOCALAPPDATA"),
            )
        });
        let report = office_core::metrics::compute(
            &cfg.claude_dir,
            usage.as_deref(),
            &range,
            Config::default().finished_max_ms(),
        );
        println!("{}", serde_json::to_string(&report).unwrap_or_default());
        return;
    }
    let now = || fixed_now.unwrap_or_else(real_now);
    let mut office = Office::new(cfg, Box::new(SystemProbe));
    if let Some(dir) = usage_dir.as_deref() {
        // read-only: the dump never writes the list
        office.set_dismissals(Dismissals::load(&dir.join(office_core::dismiss::FILE_NAME), now(), false));
    }
    let mut snap = office.initial_scan(now());
    if let Some(sid) = story {
        println!("{}", serde_json::to_string(&office.story(&sid)).unwrap_or_default());
        return;
    }
    if let Some(sid) = timeline {
        // «nuevo» reference: the last blur/minimize/close of the usage log in --usage-dir.
        let ns = usage_dir.as_deref().and_then(office_core::usage::last_look_away);
        let view = office.timeline(&sid, ns);
        println!("{}", serde_json::to_string(&view).unwrap_or_default());
        return;
    }
    let codex = codex_dir.map(|dir| add_codex(dir, now(), office.config(), office.dismissals(), &mut snap));
    let mut book = Book::local();
    book.snapshot(&mut snap, &Both(&office, codex.as_ref()), office.dismissals(), now());
    let out = std::io::stdout();
    if once || !follow {
        println!("{}", serde_json::to_string(&snap).unwrap_or_default());
        if !follow {
            return;
        }
    }
    if follow {
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let polled = office.poll(now());
            let known = Both(&office, None);
            if let Some(d) = polled.and_then(|d| book.apply(d, &known, office.dismissals(), now())) {
                let mut o = out.lock();
                let _ = writeln!(o, "{}", serde_json::to_string(&d).unwrap_or_default());
                let _ = o.flush();
            }
        }
    }
}
