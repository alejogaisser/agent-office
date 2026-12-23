//! Which finished subagents are read whole at startup: the newest ones, up to `max_done_shown`. The rest are seen too,
//! without their tokens (ADR 0041).
//! Synthetic transcripts in temp dirs only.
use office_core::{Activity, Config, Office, ProcessProbe, SessionView};
use serde_json::json;
use std::path::{Path, PathBuf};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const KIB: usize = 1024;
const MODEL: &str = "claude-opus-5-6";
const REVIEWER: &str = "software-code-reviewer";
const TESTER: &str = "software-test-engineer";
const CODER: &str = "software-engineer";

struct Alive;
impl ProcessProbe for Alive {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        true
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"message":{"role":"user","content":"hola"}}).to_string()
}

/// An answer that closes the turn, with its model and 1500 tokens.
fn answer(ts: i64, id: &str) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":id,"model":MODEL,"stop_reason":"end_turn",
        "usage":{"input_tokens":1000,"output_tokens":500,"cache_read_input_tokens":0,"cache_creation_input_tokens":0},
        "content":[{"type":"text","text":"ok"}]}})
    .to_string()
}

fn set_mtime(p: &Path, ms: i64) {
    let t = filetime::FileTime::from_unix_time(ms.div_euclid(1000), (ms.rem_euclid(1000) * 1_000_000) as u32);
    filetime::set_file_mtime(p, t).unwrap();
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

impl Env {
    /// A session whose Main has recent life, so it is kept.
    fn new(real: i64) -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        std::fs::create_dir_all(root.join("projects/C--q/s1/subagents")).unwrap();
        std::fs::write(
            root.join("projects/C--q/s1.jsonl"),
            format!("{}\n{}\n", prompt(real - 2 * MIN), answer(real - MIN, "m_main")),
        )
        .unwrap();
        Env { _tmp: tmp, root }
    }

    /// A finished subagent of about `size` bytes. Each `(start, end)` is a turn; the padding goes before the last answer.
    fn sub(&self, id: &str, role: &str, size: usize, turns: &[(i64, i64)]) {
        let dir = self.root.join("projects/C--q/s1/subagents");
        let meta = json!({"agentType":role,"toolUseId":format!("tu_{id}"),"spawnDepth":1}).to_string();
        std::fs::write(dir.join(format!("agent-{id}.meta.json")), meta).unwrap();
        let mut text = String::new();
        for (i, (start, end)) in turns.iter().enumerate() {
            text += &(prompt(*start) + "\n");
            let close = answer(*end, &format!("m_{id}_{i}")) + "\n";
            if i + 1 == turns.len() {
                let pad = json!({"type":"attachment","timestamp":iso(*start),"pad":"x".repeat(200)}).to_string() + "\n";
                while text.len() + pad.len() + close.len() <= size {
                    text += &pad;
                }
            }
            text += &close;
        }
        let path = dir.join(format!("agent-{id}.jsonl"));
        std::fs::write(&path, text).unwrap();
        set_mtime(&path, turns.last().unwrap().1);
    }

    fn sub_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("projects/C--q/s1/subagents/agent-{id}.jsonl"))
    }

    fn office(&self, real: i64, max_initial: usize, shown: u32) -> Office {
        let cfg = Config {
            claude_dir: self.root.clone(),
            max_initial_read_bytes: max_initial as u64,
            max_done_shown: shown,
            ..Config::default()
        };
        let mut office = Office::new(cfg, Box::new(Alive));
        office.initial_scan(real);
        office
    }

    fn scan(&self, real: i64, max_initial: usize, shown: u32) -> SessionView {
        session(&self.office(real, max_initial, shown))
    }
}

fn session(office: &Office) -> SessionView {
    office.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

/// An answer that goes on, without tokens.
fn step(ts: i64, id: &str) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"message":{"id":id,"model":MODEL,"stop_reason":null,"content":[]}}).to_string()
}

/// The ids of the subagents with tokens, or without them, in order of id.
fn with_tokens(s: &SessionView, some: bool) -> Vec<&str> {
    let subs = s.agents.iter().filter(|a| a.id != "main" && (a.counted_tenths > 0) == some);
    let mut ids: Vec<&str> = subs.map(|a| a.id.as_str()).collect();
    ids.sort_unstable();
    ids
}

fn read(s: &SessionView) -> Vec<&str> {
    with_tokens(s, true)
}

fn unread(s: &SessionView) -> Vec<&str> {
    with_tokens(s, false)
}

fn activity(s: &SessionView, id: &str) -> Activity {
    s.agents.iter().find(|a| a.id == id).unwrap().activity
}

/// Three long transcripts take almost all the startup budget; the short, older ones must still be read.
#[test]
fn short_finished_subs_are_read_after_long_ones() {
    let real = now_ms();
    let env = Env::new(real);
    // newest first; the limit per file is 64 KiB and the budget of the session four times that
    let subs = [
        ("coder2", CODER, 400 * KIB),
        ("coder1", CODER, 170 * KIB),
        ("tester2", TESTER, 54 * KIB),
        ("tester1", TESTER, 100 * KIB),
        ("reviewer2", REVIEWER, 13 * KIB),
        ("reviewer1", REVIEWER, 12 * KIB),
    ];
    for (i, (id, role, size)) in subs.into_iter().enumerate() {
        let end = real - 2 * HOUR - i as i64 * 10 * MIN;
        env.sub(id, role, size, &[(end - 5 * MIN, end)]);
    }
    let s = env.scan(real, 64 * KIB, 8);
    let shown = s.agents.iter().filter(|a| a.id != "main").count();
    assert_eq!(shown, 6, "all of them are shown");
    assert_eq!(unread(&s), Vec::<&str>::new(), "shown, but never read");
    let role = s.role_totals.iter().find(|r| r.key == REVIEWER).expect("role total");
    assert_eq!(role.done_worked_ms, 10 * MIN, "the island of the role has its time");
    assert_eq!(role.counted_tenths, 30_000, "and its tokens");
}

/// The newest ones are read, also when one finished, was resumed and finished again.
#[test]
fn the_newest_finished_subs_are_read_when_one_was_resumed() {
    let real = now_ms();
    let env = Env::new(real);
    let at = |hours: i64| (real - hours * HOUR - 5 * MIN, real - hours * HOUR);
    env.sub("resumed", CODER, 2 * KIB, &[at(6), at(1)]);
    env.sub("middle", TESTER, 2 * KIB, &[at(2)]);
    env.sub("oldest", REVIEWER, 2 * KIB, &[at(3)]);
    let s = env.scan(real, 64 * KIB, 2);
    assert_eq!((read(&s), unread(&s)), (vec!["middle", "resumed"], vec!["oldest"]));
    assert_eq!(s.archived_done, 0);
}

/// Files with the same time are read in order of id.
#[test]
fn finished_subs_are_read_by_id_when_their_times_tie() {
    let real = now_ms();
    let env = Env::new(real);
    let end = real - 2 * HOUR;
    for (id, minutes) in [("a", 30), ("b", 20), ("c", 10), ("d", 5)] {
        env.sub(id, CODER, 2 * KIB, &[(end - HOUR, end - minutes * MIN)]);
        set_mtime(&env.sub_path(id), end);
    }
    let s = env.scan(real, 64 * KIB, 2);
    assert_eq!((read(&s), unread(&s)), (vec!["a", "b"], vec!["c", "d"]));
}

/// A transcript that cannot be opened leaves its place to the next one.
#[test]
fn a_transcript_that_cannot_be_opened_does_not_take_the_place_of_another() {
    let real = now_ms();
    let env = Env::new(real);
    let at = |hours: i64| (real - hours * HOUR - 5 * MIN, real - hours * HOUR);
    for (id, hours) in [("newest", 1), ("middle", 2), ("oldest", 3)] {
        env.sub(id, CODER, 2 * KIB, &[at(hours)]);
    }
    // open without sharing it: nobody else can open it meanwhile
    #[cfg(windows)]
    let _held = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(0).open(env.sub_path("newest")).unwrap()
    };
    let s = env.scan(real, 64 * KIB, 2);
    #[cfg(windows)]
    assert_eq!((read(&s), unread(&s)), (vec!["middle", "oldest"], vec!["newest"]));
    assert_eq!(read(&s).len(), 2);
}

/// After startup, the one that finishes live is seen and nobody leaves.
#[test]
fn a_sub_that_finishes_live_is_shown() {
    let real = now_ms();
    let env = Env::new(real);
    let at = |hours: i64| (real - hours * HOUR - 5 * MIN, real - hours * HOUR);
    for (id, hours) in [("first", 1), ("second", 2), ("archived", 3)] {
        env.sub(id, CODER, 2 * KIB, &[at(hours)]);
    }
    let mut office = env.office(real, 64 * KIB, 2);
    assert_eq!(read(&session(&office)), ["first", "second"]);

    env.sub("live", TESTER, 2 * KIB, &[(real, real + MIN)]);
    office.on_paths_changed(&[env.sub_path("live")], real + MIN);
    let s = session(&office);
    assert_eq!((read(&s), unread(&s)), (vec!["first", "live", "second"], vec!["archived"]));
}

/// Main writes again to one that was not read at startup: it is seen working and also when it finishes.
#[test]
fn an_unread_sub_resumed_live_is_shown_working_and_finished() {
    let real = now_ms();
    let env = Env::new(real);
    for i in 1..=8 {
        let end = real - i * HOUR;
        env.sub(&format!("s{i}"), CODER, 2 * KIB, &[(end - 5 * MIN, end)]);
    }
    let end = real - 9 * HOUR;
    env.sub("archived", REVIEWER, 2 * KIB, &[(end - 5 * MIN, end)]);
    // its first launch has its result in Main
    let launch = json!({"type":"assistant","timestamp":iso(end - 6 * MIN),"message":{"id":"m_launch","stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":"tu_archived","name":"Agent","input":{"subagent_type":REVIEWER,"description":"x","prompt":"x"}}]}});
    let report = json!({"type":"user","timestamp":iso(end),"message":{"role":"user",
        "content":[{"type":"tool_result","tool_use_id":"tu_archived","content":"listo"}]}});
    let main = env.root.join("projects/C--q/s1.jsonl");
    let rest = std::fs::read_to_string(&main).unwrap();
    std::fs::write(&main, format!("{launch}\n{report}\n{rest}")).unwrap();

    let mut office = env.office(real, 64 * KIB, 8);
    let s = session(&office);
    assert_eq!((read(&s).len(), unread(&s)), (8, vec!["archived"]));
    let path = env.sub_path("archived");
    let mut write = |line: String, at: i64| {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{line}").unwrap();
        drop(file);
        set_mtime(&path, at);
        let delta = office.on_paths_changed(&[path.clone()], at).unwrap_or_default();
        (session(&office), delta)
    };

    // a line without a time is not work
    let (s, _) = write(json!({"type":"custom-title","customTitle":"x"}).to_string(), real + 1);
    assert_eq!(activity(&s, "archived"), Activity::Done);

    // ADR 0042: the message alone is not work either, its answer is
    let (s, _) = write(prompt(real + MIN), real + MIN);
    assert_eq!(activity(&s, "archived"), Activity::Done);
    let (s, delta) = write(step(real + 2 * MIN, "m_step"), real + 2 * MIN);
    assert_eq!(activity(&s, "archived"), Activity::Thinking);
    assert!(delta.story.is_empty() && delta.reports.is_empty() && delta.spawned.is_empty(), "nothing old is news");

    let (s, delta) = write(answer(real + 3 * MIN, "m_again"), real + 3 * MIN);
    let a = s.agents.iter().find(|a| a.id == "archived").unwrap();
    assert_eq!(a.activity, Activity::Done);
    assert_eq!((a.started_at, a.round_started_at), (end - 5 * MIN, Some(real + MIN)), "its start does not move");
    assert_eq!(a.counted_tenths, 15_000, "only what it spent now");
    assert!(a.tokens.partial, "what it did before was not read");
    assert_eq!(s.agents.len(), 10, "nobody leaves");
    assert!(delta.story.iter().all(|e| e.at_ms > real) && delta.reports.is_empty(), "nothing old is news");
    let role = s.role_totals.iter().find(|r| r.key == REVIEWER).expect("role total");
    assert_eq!((role.calls, role.done_worked_ms), (1, 2 * MIN), "its new turn, without the nine hours of the gap");
    assert!(role.tokens_partial);

    // Main moving on does not finish it again nor count it twice
    office.on_paths_changed(&[main], real + 4 * MIN);
    let s = session(&office);
    let role = s.role_totals.iter().find(|r| r.key == REVIEWER).expect("role total");
    assert_eq!(role.done_worked_ms, 2 * MIN);
}

/// Adds lines to a transcript, as Claude Code does at the hour `at`, and tells the office.
fn write_live(env: &Env, office: &mut Office, id: &str, lines: &[String], at: i64) -> SessionView {
    use std::io::Write;
    let path = env.sub_path(id);
    let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(file, "{}", lines.join("\n")).unwrap();
    drop(file);
    set_mtime(&path, at);
    office.on_paths_changed(&[path], at);
    session(office)
}

/// One finished subagent is read and an older one («old», nine hours ago) is not.
fn one_unread(real: i64) -> (Env, Office) {
    let env = Env::new(real);
    env.sub("recent", CODER, 2 * KIB, &[(real - 6 * HOUR, real - 5 * HOUR)]);
    env.sub("old", REVIEWER, 2 * KIB, &[(real - 10 * HOUR, real - 9 * HOUR)]);
    let office = env.office(real, 64 * KIB, 1);
    (env, office)
}

/// Whatever the number of long transcripts, as many as there are places for are read, and all are seen.
#[test]
fn every_number_of_long_subs_is_read_up_to_the_places() {
    for (count, keep) in [(0, 8), (1, 8), (8, 8), (30, 8), (30, 30), (8, 0)] {
        let real = now_ms();
        let env = Env::new(real);
        for i in 0..count {
            let end = real - 5 * HOUR - i as i64 * MIN;
            env.sub(&format!("a{i:02}"), CODER, 64 * KIB, &[(end - MIN, end)]);
        }
        let s = env.scan(real, 16 * KIB, keep as u32);
        assert_eq!(read(&s).len(), count.min(keep), "{count} of them, {keep} places");
        assert_eq!((s.agents.len(), s.archived_done), (count + 1, 0), "{count} of them, {keep} places");
    }
}

/// Empty, cut or huge files neither break the reading nor take the numbers of the good one, and all of them can go on.
#[test]
fn odd_transcripts_do_not_spoil_the_others() {
    let real = now_ms();
    let env = Env::new(real);
    let end = real - 5 * HOUR;
    let huge = "x".repeat(300 * KIB);
    let odd = [
        ("empty", String::new()),
        ("blank", "\n\n\n".into()),
        ("junk", "{}\n[]\nnull\n\0\n".into()),
        ("huge", huge.clone()),
        ("huge_end", format!("{}\n{huge}\n", prompt(end - MIN))),
        ("open_end", format!("{}\n{}", prompt(end - MIN), answer(end, "m_open"))),
    ];
    env.sub("good", CODER, 2 * KIB, &[(end - MIN, end)]);
    for (id, text) in &odd {
        env.sub(id, CODER, 2 * KIB, &[(end - MIN, end)]);
        std::fs::write(env.sub_path(id), text).unwrap();
        set_mtime(&env.sub_path(id), end);
    }
    let mut office = env.office(real, 64 * KIB, 8);
    let s = session(&office);
    assert_eq!(s.agents.len(), 8);
    for a in s.agents.iter().filter(|a| a.id != "main") {
        assert_eq!(a.activity, Activity::Done, "{}", a.id);
        assert!(a.started_at <= a.last_activity_at && a.last_activity_at <= end, "{}: a time of its file", a.id);
        assert_eq!(a.counted_tenths, if a.id == "good" { 15_000 } else { 0 }, "{}", a.id);
    }
    for (id, _) in &odd {
        // the line break first: it closes what was left open
        let s = write_live(&env, &mut office, id, &[String::new(), answer(real + MIN, "m_more")], real + MIN);
        let a = s.agents.iter().find(|a| a.id == *id).expect("still shown");
        assert_eq!(a.counted_tenths, if *id == "open_end" { 30_000 } else { 15_000 }, "{id}");
    }
}

/// Lines of old hours, or without one, are not work: the agent stays finished and the session does not work.
#[test]
fn late_lines_do_not_bring_an_unread_sub_back() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    let before = real - 9 * HOUR - MIN;
    let without_time = json!({"type":"user","message":{"role":"user","content":"x"}}).to_string();
    for (i, line) in [prompt(before), answer(before, "m_late"), without_time].into_iter().enumerate() {
        let s = write_live(&env, &mut office, "old", &[line], real + (i as i64 + 1) * MIN);
        assert_eq!(activity(&s, "old"), Activity::Done, "line {i}");
        assert_ne!(s.status, office_core::SessionStatus::Working, "line {i}");
        let role = s.role_totals.iter().find(|r| r.key == REVIEWER).unwrap();
        assert_eq!(role.done_worked_ms, 0, "line {i}");
    }
}

/// One that got a message and does not answer is not working, and one that began to answer and went quiet falls asleep:
/// the session does not work for ever.
#[test]
fn a_resumed_sub_that_never_answers_does_not_keep_the_session_working() {
    let real = now_ms();
    let (env, mut office) = one_unread(real);
    // an hour of the future is the present
    let s = write_live(&env, &mut office, "old", &[prompt(real + 900 * HOUR)], real + MIN);
    assert_ne!(s.status, office_core::SessionStatus::Working);
    let s = write_live(&env, &mut office, "old", &[step(real + 900 * HOUR, "m_s")], real + 2 * MIN);
    assert_eq!(s.status, office_core::SessionStatus::Working);
    office.tick(real + 7 * MIN);
    let s = session(&office);
    assert_eq!(s.agents.iter().find(|a| a.id == "old").unwrap().activity, Activity::Sleeping);
    assert_eq!(s.status, office_core::SessionStatus::Waiting);
}

/// The recent ones, already read, take places too: the bytes go first to the newest of the old ones.
#[test]
fn the_bytes_go_first_to_the_newest_ones() {
    let real = now_ms();
    let env = Env::new(real);
    let size = 60 * KIB;
    // with one place free, one old one goes first; with none, no one; and what is left over goes to the rest
    let counted = |recent: i64, keep: u32| {
        for i in 0..8 {
            let end = real - 5 * MIN - i * MIN;
            let path = env.sub_path(&format!("recent{i}"));
            if i < recent {
                env.sub(&format!("recent{i}"), CODER, 2 * KIB, &[(end - MIN, end)]);
            } else if path.exists() {
                std::fs::remove_file(path).unwrap();
            }
        }
        let s = env.scan(real, 16 * KIB, keep);
        let old = s.agents.iter().find(|a| a.id == "old0").map(|a| a.counted_tenths);
        (old.unwrap(), s.role_totals.iter().find(|r| r.key == REVIEWER).unwrap().counted_tenths)
    };
    for i in 0..8 {
        old_with_steps(&env, &format!("old{i}"), size, real - (2 + i) * HOUR);
    }
    let (alone, _) = counted(0, 1);
    let (shared, _) = counted(0, 8);
    assert!(shared < alone, "eight places share the bytes");
    let (first, all) = counted(7, 8);
    assert_eq!(first, alone, "the only one with a place is read up to its limit");
    assert!(all > first, "and the rest of the bytes is used");
    assert_eq!(counted(8, 8).0, shared, "without places, all share them");
}

/// A finished subagent with 10 tokens in each line, so its tokens tell how much of it was read.
fn old_with_steps(env: &Env, id: &str, size: usize, end: i64) {
    env.sub(id, REVIEWER, 0, &[(end - HOUR, end)]);
    let mut text = prompt(end - HOUR) + "\n";
    for n in 0.. {
        let step = json!({"type":"assistant","timestamp":iso(end - MIN),"message":{"id":format!("m_{n:05}"),"model":MODEL,
            "stop_reason":"tool_use","usage":{"input_tokens":6,"output_tokens":4},"content":[]}});
        text += &format!("{step}\n");
        if text.len() > size {
            break;
        }
    }
    std::fs::write(env.sub_path(id), text + &answer(end, "m_end") + "\n").unwrap();
    set_mtime(&env.sub_path(id), end);
}

/// One that was read in part has its real start, and its report does not say a time that is not the whole one.
#[test]
fn a_sub_read_in_part_has_its_real_start_and_no_worked_time_in_its_report() {
    let real = now_ms();
    let env = Env::new(real);
    let end = real - 2 * HOUR;
    let handback = json!({"type":"assistant","timestamp":iso(end),"message":{"id":"m_h","model":MODEL,"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":"tu_h","name":"SubagentHandback","input":{"message":"listo"}}]}});
    for (id, size) in [("long", 60 * KIB), ("short", 2 * KIB)] {
        old_with_steps(&env, id, size, end - 1_000);
        let text = std::fs::read_to_string(env.sub_path(id)).unwrap();
        let kept: Vec<&str> = text.lines().collect();
        // the report goes in place of the answer that closed it
        let text = format!("{}\n{handback}\n", kept[..kept.len() - 1].join("\n"));
        std::fs::write(env.sub_path(id), text).unwrap();
        set_mtime(&env.sub_path(id), end);
    }
    let office = env.office(real, 16 * KIB, 8);
    let s = session(&office);
    let start = end - 1_000 - HOUR;
    for id in ["long", "short"] {
        let a = s.agents.iter().find(|a| a.id == id).unwrap();
        assert_eq!((a.started_at, a.tokens.partial), (start, id == "long"), "{id}");
    }
    let worked = |id: &str| {
        let story = office.story("s1").unwrap();
        story.entries.iter().find_map(|e| match &e.kind {
            office_core::story::StoryKind::Handback { from_agent_id, worked_ms, .. } if from_agent_id == id => Some(*worked_ms),
            _ => None,
        })
    };
    assert_eq!(worked("short"), Some(Some(end - start)));
    assert_eq!(worked("long"), Some(None), "it reported, but nobody knows how long it worked");
    // the hour before the part that was read is not its time
    let role = s.role_totals.iter().find(|r| r.key == REVIEWER).unwrap();
    assert_eq!(role.done_worked_ms, (end - start) + (MIN + 1_000));
}
