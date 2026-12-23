//! ADR 0045: who launched each agent is kept in `launches.json`, always in a temp dir here. Every id is invented.
mod kit;
use kit::*;
use office_core::place::{Book, Folder, LocalDisk, Readers, Trace};
use office_core::launch::Mark;
use office_core::{Config, Delta, Dismissals, Informs, LaunchedBy, Office, SessionStatus, SessionView, Snapshot, ToolView};
use serde_json::{json, Value};
use std::path::PathBuf;

const CHILD: &str = "inventada:ses_01";
const DAY: i64 = 24 * HOUR;
/// Bytes of a transcript that are read when it is opened.
const READ: u64 = 32 * KIB as u64;

struct Disk {
    env: Env,
    now: i64,
}

impl Disk {
    fn new() -> Disk {
        let now = now_ms();
        let env = Env::with_main(now);
        std::fs::create_dir(env.root.join("datos")).unwrap();
        Disk { env, now }
    }

    fn file(&self) -> PathBuf {
        self.env.root.join("datos/launches.json")
    }

    fn put(&self, text: &str) {
        std::fs::write(self.file(), text).unwrap();
    }

    fn saved(&self) -> Value {
        std::fs::read(self.file()).map_or(Value::Null, |bytes| serde_json::from_slice(&bytes).unwrap())
    }

    /// The app, opened at that hour. Without `writable`, as `office-dump` does.
    fn open_as(&self, now: i64, writable: bool) -> Office {
        self.open_beside(self, now, writable)
    }

    /// Its sessions, with the saved file of another one.
    fn open_beside(&self, saved: &Disk, now: i64, writable: bool) -> Office {
        // nobody is read again whole: only what is recent
        let cfg = Config { claude_dir: self.env.root.clone(), max_initial_read_bytes: READ, max_done_shown: 0, ..Config::default() };
        let mut office = Office::new(cfg, Box::new(Alive));
        office.set_dismissals(Dismissals::load(&saved.env.root.join("datos/dismissed.json"), now, writable));
        office.initial_scan(now);
        office
    }

    fn open(&self, now: i64) -> Office {
        self.open_as(now, true)
    }

    /// Main launches an agent through Orca: the call, and its answer with the mark.
    fn orca(&self, office: &mut Office, call_id: &str, mark: &str, at: i64) {
        let answer = json!({"ok": true, "result": {"prompt": {"messageId": mark}}}).to_string();
        let command = json!({"command": "orca agent launch"});
        self.env.main_live(office, &[call(at, call_id, "Bash", command), result(at + 1_000, call_id, &answer)], at + 1_000);
    }

    /// Main goes on for so long that nothing of before is read when it is opened.
    fn go_on(&self) {
        let pad = json!({"type": "attachment", "pad": "x".repeat(KIB)}).to_string();
        self.env.main(&vec![pad; 64]);
        self.env.main(&[prompt(self.now), end(self.now, "m_last")]);
    }
}

fn mark(at: i64, n: u32) -> String {
    format!("{at}-{n:032x}")
}

/// The office and a session of another tool, whose first message has a mark.
struct Both<'a>(&'a Office, &'a str);

impl Readers for Both<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        self.0.folder(id)
    }

    fn trace(&self, id: &str) -> Trace {
        if id == CHILD { Trace { mark: Mark::parse(self.1), ..Trace::default() } } else { self.0.trace(id) }
    }
}

/// Who launched the session whose first message has that mark.
fn launcher(office: &Office, mark: &str, now: i64) -> Option<LaunchedBy> {
    launcher_in(&mut Book::new(Box::new(LocalDisk), None), office, mark, now)
}

fn launcher_in(book: &mut Book, office: &Office, mark: &str, now: i64) -> Option<LaunchedBy> {
    let mut all = office.snapshot();
    let mut child: SessionView = serde_json::from_value(json!({
        "id": CHILD, "tool": ToolView::new("inventada", "Inventada", &[Informs::Status]), "title": "x", "project": "x", "cwd": "",
        "status": "idle", "source": "mtime", "startedAt": now, "lastActivityAt": now, "agents": [], "archivedDone": 0,
    }))
    .unwrap();
    child.status = SessionStatus::Idle;
    all.sessions.push(child);
    book.snapshot(&mut all, &Both(office, mark), office.dismissals(), now);
    let find = |all: &Snapshot| all.sessions.iter().find(|s| s.id == CHILD).unwrap().launched_by.clone();
    find(&all)
}

/// AC27: a launch through Orca, once its line is far from the end of the transcript.
#[test]
fn a_launch_through_orca_outlives_its_line() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let id = mark(at + 500, 1);
    let mut office = disk.open(disk.now);
    disk.orca(&mut office, "toolu_1", &id, at);
    let by = Some(LaunchedBy { session_id: "s1".into(), agent_id: "main".into() });
    assert_eq!(launcher(&office, &id, at + 1_000), by);
    assert_eq!(disk.saved()["sessions"]["s1"], json!({"at": at + 1_000, "orca": [[id, "main", "toolu_1"]], "parents": {}}));

    disk.go_on();
    let later = at + 10_000;
    assert_eq!(launcher(&disk.open(later), &id, later), by, "it is proven by the file");
    std::fs::remove_file(disk.file()).unwrap();
    assert_eq!(launcher(&disk.open(later), &id, later), None, "without it, as before");
}

/// `b` works for Main, and `c` for `b`.
fn nested(disk: &Disk) {
    let at = disk.now - 9 * HOUR;
    disk.env.sub("b", CODER, 1, &[prompt(at), launch(at + MIN, "tu_c", TESTER, true), end(at + 3 * MIN, "m_b")], disk.now - 2 * HOUR);
    disk.env.sub("c", TESTER, 2, &[prompt(at + MIN), end(at + 2 * MIN, "m_c")], disk.now - 2 * HOUR);
}

fn parent(office: &Office, id: &str) -> (Option<String>, bool) {
    let agent = agent(office, id);
    (agent.parent_id, agent.parent_known)
}

/// AC27: an agent launched by another one whose transcript is not read any more.
#[test]
fn a_launch_by_another_agent_outlives_its_transcript() {
    let disk = Disk::new();
    nested(&disk);
    let (by_b, nobody) = ((Some("b".to_string()), true), (Some("main".to_string()), false));
    // both work now, so they are read
    for id in ["b", "c"] {
        set_mtime(&disk.env.sub_path(id), disk.now);
    }
    assert_eq!(parent(&disk.open(disk.now), "c"), by_b);
    assert_eq!(disk.saved()["sessions"]["s1"]["parents"], json!({"c": "b"}), "Main's own say it by themselves");

    for id in ["b", "c"] {
        set_mtime(&disk.env.sub_path(id), disk.now - 2 * HOUR);
    }
    let office = disk.open(disk.now);
    assert_eq!((parent(&office, "c"), agent(&office, "b").counted_tenths), (by_b, 0), "and `b` was not read");
    std::fs::remove_file(disk.file()).unwrap();
    assert_eq!(parent(&disk.open(disk.now), "c"), nobody, "without it, as before");
}

/// It is written once for each new launch, and never by who only looks.
#[test]
fn the_file_is_written_only_when_there_is_something_new() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let mut office = disk.open(disk.now);
    assert!(!disk.file().exists(), "nothing to say yet");
    disk.orca(&mut office, "toolu_1", &mark(at, 1), at);
    let written = std::fs::read(disk.file()).unwrap();
    set_mtime(&disk.file(), at - DAY);
    let untouched = || std::fs::metadata(disk.file()).unwrap().modified().unwrap();
    let before = untouched();
    disk.env.main_live(&mut office, &[prompt(at + 2_000), end(at + 3_000, "m2")], at + 3_000);
    office.poll(at + 60_000);
    disk.open(at + 9_000);
    assert_eq!((std::fs::read(disk.file()).unwrap(), untouched()), (written, before), "read again, it is the same launch");
    assert_eq!(std::fs::read_dir(disk.file().parent().unwrap()).unwrap().count(), 1, "no temporary file is left");

    std::fs::remove_file(disk.file()).unwrap();
    disk.open_as(at + 9_000, false);
    assert!(!disk.file().exists(), "`office-dump` never writes");
}

/// AC28: whatever is in the file, the app opens. The good entries that are left are used.
#[test]
fn a_broken_file_is_as_no_file() {
    let good = json!({"at": now_ms(), "orca": [], "parents": {"c": "b"}});
    let with = |v: Value, s1: Value| json!({"v": v, "sessions": {"s1": s1}}).to_string();
    let whole = with(json!(1), good.clone());
    let long = "x".repeat(201);
    let used = |text: &str| {
        let disk = Disk::new();
        nested(&disk);
        disk.put(text);
        let office = disk.open(disk.now);
        assert_eq!(session(&office).agents.len(), 3);
        parent(&office, "c").1
    };
    assert!(used(&whole));
    let parents = |parents: Value| with(json!(1), json!({"at": now_ms(), "orca": [], "parents": parents}));
    assert!(used(&parents(json!({"c": "b", "malo malo": "b", "d": 7, "e": long, "../x": "b"}))), "without the bad ones");
    for bad in [
        String::new(),
        "\u{0}\u{0}".into(),
        "[]".into(),
        whole[..whole.len() - 5].to_owned(),
        whole.clone() + &" ".repeat(2 * KIB * KIB),
        with(json!(2), good.clone()),
        with(json!("1"), good.clone()),
        with(json!(1), json!([1])),
        with(json!(1), json!({"parents": {"c": "b"}})),
        with(json!(1), json!({"at": now_ms() - 31 * DAY, "orca": [], "parents": {"c": "b"}})),
        with(json!(1), json!({"at": i64::MAX, "orca": [], "parents": {"c": "b"}})),
        parents(json!({"c": "nadie"})),
        parents(json!({"c": "c"})),
        parents(json!({"c": "b", "b": "c"})),
        parents(json!(["c", "b"])),
        parents(json!({"c": ""})),
        "[".repeat(100_000),
    ] {
        assert!(!used(&bad), "{}", bad.chars().take(120).collect::<String>());
    }
}

/// AC28: a file of a newer version, or one that is not a plain file of ours, stays as it is.
#[test]
fn what_is_not_ours_is_not_written() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let newer = json!({"v": 2, "de otra": "forma"}).to_string();
    disk.put(&newer);
    disk.orca(&mut disk.open(disk.now), "toolu_1", &mark(at, 1), at);
    assert_eq!(std::fs::read_to_string(disk.file()).unwrap(), newer);

    // the app never writes one of more than 1 MiB
    let disk = Disk::new();
    let big = json!({"v": 1, "sessions": {}}).to_string() + &" ".repeat(2 * KIB * KIB);
    disk.put(&big);
    disk.orca(&mut disk.open(disk.now), "toolu_1", &mark(at, 1), at);
    assert_eq!(std::fs::metadata(disk.file()).unwrap().len(), big.len() as u64);

    // a link: what it names is neither read nor written. Without the privilege to make one, a folder is the same case
    let disk = Disk::new();
    nested(&disk);
    let other = disk.env.root.join("ajeno.json");
    let text = json!({"v": 1, "sessions": {"s1": {"at": disk.now, "orca": [], "parents": {"c": "b"}}}}).to_string();
    std::fs::write(&other, &text).unwrap();
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_file(&other, disk.file()).is_ok();
    #[cfg(not(windows))]
    let linked = std::os::unix::fs::symlink(&other, disk.file()).is_ok();
    if !linked {
        eprintln!("no privilege for a symbolic link: a folder in its place");
        std::fs::create_dir(disk.file()).unwrap();
    }
    let mut office = disk.open(disk.now);
    assert!(!parent(&office, "c").1);
    disk.orca(&mut office, "toolu_1", &mark(at, 1), at);
    assert_eq!(std::fs::read_to_string(&other).unwrap(), text);

    // without permission to write
    let disk = Disk::new();
    disk.put("{}");
    let set = |read_only: bool| {
        let mut access = std::fs::metadata(disk.file()).unwrap().permissions();
        access.set_readonly(read_only);
        std::fs::set_permissions(disk.file(), access).unwrap();
    };
    set(true);
    let mut office = disk.open(disk.now);
    let id = mark(at, 1);
    disk.orca(&mut office, "toolu_1", &id, at);
    assert!(launcher(&office, &id, at + 1_000).is_some(), "the app goes on");
    assert_eq!(std::fs::read_dir(disk.file().parent().unwrap()).unwrap().count(), 1, "no temporary file is left");
    set(false);
}

/// AC28: its size and its age are bounded.
#[test]
fn the_file_is_bounded() {
    let disk = Disk::new();
    let old = |n: i64| json!({"at": disk.now - n * HOUR, "orca": [], "parents": {"c": "b"}});
    // 200 sessions of the last days, one of a month ago, and the new one
    let mut sessions: serde_json::Map<String, Value> = (1..=200).map(|n| (format!("otra-{n}"), old(n))).collect();
    sessions.insert("vieja".into(), old(31 * 24));
    disk.put(&json!({"v": 1, "sessions": sessions}).to_string());
    let mut office = disk.open(disk.now);
    let kept = |disk: &Disk| disk.saved()["sessions"].as_object().unwrap().clone();
    assert!(!kept(&disk).contains_key("vieja"), "what is old goes when the app opens");
    let at = disk.now + 5_000;
    disk.orca(&mut office, "toolu_1", &mark(at, 1), at);
    let now = kept(&disk);
    assert_eq!(now.len(), 200);
    assert!(now.contains_key("s1") && now.contains_key("otra-199") && !now.contains_key("otra-200"), "the oldest one goes");

    // a mebibyte of long ids: the oldest ones go until it can be read again
    let disk = Disk::new();
    let long = |n: usize| format!("{n}-{}", "x".repeat(190));
    let parents: serde_json::Map<String, Value> = (0..200).map(|n| (long(n), json!(long(n + 1_000)))).collect();
    let sessions: serde_json::Map<String, Value> =
        (0..13).map(|n| (format!("otra-{n}"), json!({"at": disk.now - n, "orca": [], "parents": parents}))).collect();
    let text = json!({"v": 1, "sessions": sessions}).to_string();
    assert!(text.len() < KIB * KIB);
    disk.put(&text);
    let mut office = disk.open(disk.now);
    let mut lines = Vec::new();
    for n in 0..300 {
        let (at, id) = (at + n, format!("toolu_{n}_{}", "x".repeat(180)));
        let answer = json!({"ok": true, "result": {"prompt": {"messageId": mark(at, n as u32)}}}).to_string();
        lines.extend([call(at, &id, "Bash", json!({"command": "orca agent launch"})), result(at + 1, &id, &answer)]);
    }
    disk.env.main_live(&mut office, &lines, at + 1_000);
    assert!(std::fs::metadata(disk.file()).unwrap().len() <= (KIB * KIB) as u64);
    let now = kept(&disk);
    assert_eq!(now["s1"]["orca"].as_array().unwrap().len(), 256);
    assert!(now.contains_key("otra-0") && !now.contains_key("otra-12"));
}

/// AC28: ids and hours, and nothing that a person wrote.
#[test]
fn the_file_has_no_text() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let meta = |id: &str, tool: &str, depth: u32| {
        let meta = json!({"agentType": "CENTINELA-rol", "description": "CENTINELA tarea", "toolUseId": tool, "spawnDepth": depth});
        std::fs::write(disk.env.meta_path(id), meta.to_string()).unwrap();
    };
    let mut office = disk.open(disk.now);
    meta("b", "tu_b", 1);
    disk.env.sub_live(&mut office, "b", &[launch(at, "tu_c", TESTER, true), launch(at, "tu_d", TESTER, true)], at);
    // an id that is not one is not saved
    for (id, tool) in [("c", "tu_c"), ("CENTINELA con espacios", "tu_d")] {
        meta(id, tool, 2);
        disk.env.sub_live(&mut office, id, &[prompt(at)], at);
    }
    let command = json!({"command": r#"orca agent launch --prompt "CENTINELA" --cwd C:\CENTINELA"#});
    let answer = json!({"ok": true, "result": {"path": r"C:\CENTINELA", "prompt": {"messageId": mark(at, 1), "text": "CENTINELA"}}});
    let lines = [call(at, "toolu_1", "Bash", command), result(at + 1, "toolu_1", &answer.to_string())];
    let _: Delta = disk.env.main_live(&mut office, &lines, at + 1);
    let text = std::fs::read_to_string(disk.file()).unwrap();
    assert!(!text.contains("CENTINELA"), "{text}");
    assert_eq!(disk.saved(), json!({"v": 1, "sessions": {"s1": {"at": at + 1, "orca": [[mark(at, 1), "main", "toolu_1"]], "parents": {"c": "b"}}}}));
}

/// AC29: the file alone joins nobody, and the transcript goes first.
#[test]
fn a_file_changed_by_hand_puts_nobody_in_another_task() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let (real, invented) = (mark(at + 500, 1), mark(at + 500, 2));
    let mut office = disk.open(disk.now);
    disk.orca(&mut office, "toolu_1", &real, at);
    drop(office);
    let put = |orca: Value| disk.put(&json!({"v": 1, "sessions": {"s1": {"at": disk.now, "orca": orca, "parents": {}}}}).to_string());
    let later = at + 10_000;
    let main = Some(LaunchedBy { session_id: "s1".into(), agent_id: "main".into() });

    // a mark that is in no first message changes nothing
    put(json!([[mark(at + 500, 3), "main", "toolu_9"]]));
    let office = disk.open(later);
    assert_eq!((launcher(&office, &real, later), launcher(&office, &invented, later)), (main.clone(), None));
    // the transcript has that call, and it launched another one
    put(json!([[invented, "main", "toolu_1"]]));
    let office = disk.open(later);
    assert_eq!((launcher(&office, &real, later), launcher(&office, &invented, later)), (main.clone(), None));
    // the transcript says that another call got that mark
    put(json!([[real, "main", "toolu_9"]]));
    assert_eq!(launcher(&disk.open(later), &real, later), main);
    // nobody of this session
    put(json!([[invented, "nadie", "toolu_9"]]));
    assert_eq!(launcher(&disk.open(later), &invented, later), None);

    // the same for who launched an agent of the session
    nested(&disk);
    disk.env.sub("d", CODER, 1, &[prompt(disk.now)], disk.now);
    set_mtime(&disk.env.sub_path("b"), disk.now);
    disk.put(&json!({"v": 1, "sessions": {"s1": {"at": disk.now, "orca": [], "parents": {"c": "d", "b": "d"}}}}).to_string());
    let office = disk.open(disk.now);
    assert_eq!(parent(&office, "c"), (Some("b".into()), true), "the transcript of `b` has the call");
    assert_eq!(parent(&office, "b"), (Some("main".into()), true), "its `.meta.json` says that Main launched it");
}

/// ADR 0045: two instances of the app share the file, and each one keeps what the other one saved.
#[test]
fn two_instances_keep_the_launches_of_both() {
    let (disk, other) = (Disk::new(), Disk::new());
    let at = disk.now + 5_000;
    // both opened before either of them saved anything
    let (mut one, mut two) = (disk.open(disk.now), other.open_beside(&disk, disk.now, true));
    let calls = || -> Vec<String> {
        let rows = disk.saved()["sessions"]["s1"]["orca"].as_array().unwrap().clone();
        let mut calls: Vec<String> = rows.iter().map(|row| row[2].as_str().unwrap().to_owned()).collect();
        calls.sort();
        calls
    };
    disk.orca(&mut one, "toolu_1", &mark(at, 1), at);
    other.orca(&mut two, "toolu_2", &mark(at + 10, 2), at + 10);
    assert_eq!(calls(), ["toolu_1", "toolu_2"]);
    disk.orca(&mut one, "toolu_3", &mark(at + 2_000, 3), at + 2_000);
    assert_eq!(calls(), ["toolu_1", "toolu_2", "toolu_3"]);
}

/// A launch that the transcript denied is not brought back from the file.
#[test]
fn what_was_denied_does_not_come_back_from_the_file() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let wrong = mark(at + 600, 9);
    disk.put(&json!({"v": 1, "sessions": {"s1": {"at": disk.now, "orca": [[wrong, "main", "toolu_1"]], "parents": {}}}}).to_string());
    disk.orca(&mut disk.open(disk.now), "toolu_1", &mark(at, 1), at);
    assert_eq!(disk.saved()["sessions"]["s1"]["orca"], json!([[mark(at, 1), "main", "toolu_1"]]));
}

/// A write that fails is tried again, a minute later and not in every cycle.
#[test]
fn a_write_that_failed_is_tried_again() {
    let disk = Disk::new();
    let at = disk.now + 5_000;
    let mut office = disk.open(disk.now);
    // what is there is not a file, so it cannot be written
    std::fs::create_dir(disk.file()).unwrap();
    disk.orca(&mut office, "toolu_1", &mark(at, 1), at);
    std::fs::remove_dir(disk.file()).unwrap();
    office.tick(at + 30_000);
    assert!(!disk.file().exists(), "not in every cycle");
    office.tick(at + 62_000);
    assert_eq!(disk.saved()["sessions"]["s1"]["orca"][0][2], "toolu_1");
}

/// ADR 0045: a launch that a transcript has goes before one that only the file has, also when it is of another session
/// and whichever was seen first. While the true one is not here, the file is all that is known.
#[test]
fn a_launch_that_was_read_beats_a_saved_one_of_another_session() {
    let disk = Disk::new();
    let (at, dir) = (disk.now + 5_000, disk.env.main_path().parent().unwrap().to_path_buf());
    append(&dir.join("s2.jsonl"), &[prompt(disk.now - 2 * MIN), end(disk.now - MIN, "m")]);
    let real = mark(at + 500, 1);
    disk.put(&json!({"v": 1, "sessions": {"s2": {"at": disk.now, "orca": [[real, "main", "toolu_9"]], "parents": {}}}}).to_string());
    let mut office = disk.open(disk.now);
    let by = |id: &str| Some(LaunchedBy { session_id: id.into(), agent_id: "main".into() });
    let mut book = Book::new(Box::new(LocalDisk), None);
    assert_eq!(launcher_in(&mut book, &office, &real, at), by("s2"));
    disk.orca(&mut office, "toolu_1", &real, at);
    assert_eq!(launcher_in(&mut book, &office, &real, at + 1_000), by("s1"));
    assert_eq!(launcher(&office, &real, at + 1_000), by("s1"), "both at once");
}

/// What is a month old goes too while the app stays open, and when the folder of Claude Code is not there.
#[test]
fn what_is_old_goes_without_opening_the_app_again() {
    let disk = Disk::new();
    let entry = |at: i64| json!({"at": at, "orca": [], "parents": {"c": "b"}});
    let put = |days: i64| disk.put(&json!({"v": 1, "sessions": {"vieja": entry(disk.now - days * DAY), "nueva": entry(disk.now)}}).to_string());
    let kept = || disk.saved()["sessions"].as_object().unwrap().keys().cloned().collect::<Vec<_>>();
    put(29);
    let mut office = disk.open(disk.now);
    assert_eq!(kept(), ["nueva", "vieja"]);
    office.tick(disk.now + 2 * DAY);
    assert_eq!(kept(), ["nueva"]);

    put(31);
    let cfg = Config { claude_dir: disk.env.root.join("no-existe"), ..Config::default() };
    let mut office = Office::new(cfg, Box::new(Alive));
    office.set_dismissals(Dismissals::load(&disk.env.root.join("datos/dismissed.json"), disk.now, true));
    office.initial_scan(disk.now);
    assert_eq!(kept(), ["nueva"]);
}

/// Each instance takes out only what its own transcripts deny, however many times both save.
#[test]
fn only_what_was_denied_is_taken_out_of_the_file() {
    let (disk, other) = (Disk::new(), Disk::new());
    let at = disk.now + 5_000;
    let wrong = json!([mark(at + 600, 9), "main", "toolu_1"]);
    let put = |orca: Value| disk.put(&json!({"v": 1, "sessions": {"s1": {"at": disk.now, "orca": orca, "parents": {"x": "y"}}}}).to_string());
    put(json!([wrong, [mark(at, 8), "main", "toolu_8"]]));
    let (mut one, mut two) = (disk.open(disk.now), other.open_beside(&disk, disk.now, true));
    let calls = || {
        let saved = disk.saved()["sessions"]["s1"].clone();
        let calls: Vec<String> = saved["orca"].as_array().unwrap().iter().map(|row| row[2].as_str().unwrap().to_owned()).collect();
        assert_eq!(saved["parents"], json!({"x": "y"}), "nothing denies it, though neither agent is here");
        calls
    };
    disk.orca(&mut one, "toolu_1", &mark(at + 100, 1), at);
    assert_eq!(calls(), ["toolu_8", "toolu_1"], "by its hour, without the one that was denied");
    // the other instance knew the wrong one, and it cannot deny it: the first one takes it out again
    other.orca(&mut two, "toolu_2", &mark(at + 1_100, 2), at + 1_000);
    disk.orca(&mut one, "toolu_3", &mark(at + 3_100, 3), at + 3_000);
    assert_eq!(calls(), ["toolu_8", "toolu_1", "toolu_2", "toolu_3"]);
}

/// An entry with an impossible hour does not take with it what was just proven.
#[test]
fn an_entry_with_an_impossible_hour_is_ignored_when_saving() {
    for hour in [i64::MAX, i64::MIN, 0] {
        let disk = Disk::new();
        let at = disk.now + 5_000;
        let mut office = disk.open(disk.now);
        let old = json!([[mark(at, 7), "main", "toolu_7"]]);
        disk.put(&json!({"v": 1, "sessions": {"s1": {"at": hour, "orca": old, "parents": {}}, "otra": {"at": hour, "orca": old, "parents": {}}}}).to_string());
        disk.orca(&mut office, "toolu_1", &mark(at, 1), at);
        let expected = json!({"s1": {"at": at + 1_000, "orca": [[mark(at, 1), "main", "toolu_1"]], "parents": {}}});
        assert_eq!(disk.saved()["sessions"], expected, "{hour}");
    }
}

/// The temporary files that a cut left are deleted a day later, and nothing else.
#[test]
fn the_temporary_files_of_a_cut_go_when_the_app_opens() {
    let disk = Disk::new();
    let dir = disk.env.root.join("datos");
    let old = ["launches.12-0.tmp", "launches.4294967295-18446744073709551615.tmp"];
    let others = [
        "launches.json.tmp", "launches.12.tmp", "launches.12-.tmp", "launches.-0.tmp", "launches.12-0-1.tmp", "launches.1a-0.tmp",
        "launches.12-0.tmp.bak", "xlaunches.12-0.tmp", "dismissed.12-0.tmp", "launches.12-0.json",
    ];
    for name in old.iter().chain(&others) {
        std::fs::write(dir.join(name), "x").unwrap();
        set_mtime(&dir.join(name), disk.now - 2 * DAY);
    }
    std::fs::write(dir.join("launches.13-0.tmp"), "x").unwrap();
    set_mtime(&dir.join("launches.13-0.tmp"), disk.now - DAY + HOUR);
    std::fs::create_dir(dir.join("launches.14-0.tmp")).unwrap();
    let names = || std::fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect::<std::collections::BTreeSet<_>>();
    let before = names();
    disk.open_as(disk.now + 3 * DAY, false);
    assert_eq!(names(), before, "`office-dump` deletes nothing");
    disk.open(disk.now);
    let gone: Vec<String> = before.difference(&names()).cloned().collect();
    assert_eq!(gone, old);
}
