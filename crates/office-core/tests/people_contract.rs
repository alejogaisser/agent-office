//! Stage 2, contract (ADR 0041 and 0042): the shape of the new data in JSON. All of it is invented.
use office_core::codex::read_sessions;
use office_core::config::PEOPLE_MAX;
use office_core::line::parse_ts;
use office_core::story::{StoryKind, StoryLog};
use office_core::{Config, Snapshot};
use serde_json::{json, Value};
use std::fs;

/// A snapshot as it was written before `roundStartedAt` existed.
const BEFORE: &str = concat!(
    r##"{"generatedAt":9000,"sessions":[{"id":"s","title":"T","displayName":null,"project":"p","cwd":"","gitBranch":null,"##,
    r##""status":"working","wait":null,"waitDetail":null,"source":"mtime","startedAt":1000,"lastActivityAt":3000,"##,
    r##""agents":[{"id":"a1","parentId":"main","##,
    r##""role":{"key":"engineer","label":"Engineer","color":"#5FA35F","team":"software","room":"engineer"},"##,
    r##""description":null,"activity":"thinking","toolName":null,"target":null,"activitySince":1000,"startedAt":1000,"##,
    r##""lastActivityAt":3000,"tokens":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"context":0,"partial":false},"##,
    r##""model":null,"spawnDepth":1,"countedTenths":0}],"archivedDone":0,"activeTeams":["software"],"timelineRev":0,"##,
    r##""stale":null,"countedTenths":0,"tokensPartial":false,"tool":{"id":"claude","label":"Claude","informs":[]}}],"##,
    r##""places":[],"error":null}"##,
);

#[test]
fn a_snapshot_without_new_data_is_written_as_before() {
    let snapshot: Snapshot = serde_json::from_str(BEFORE).unwrap();
    assert_eq!(snapshot.sessions[0].agents[0].round_started_at, None);
    assert_eq!(serde_json::to_string(&snapshot).unwrap(), BEFORE);
}

#[test]
fn the_start_of_a_round_is_written_only_when_there_is_one() {
    let mut snapshot: Snapshot = serde_json::from_str(BEFORE).unwrap();
    snapshot.sessions[0].agents[0].round_started_at = Some(2000);
    let with = BEFORE.replace(
        r#""startedAt":1000,"lastActivityAt":3000,"tokens""#,
        r#""startedAt":1000,"roundStartedAt":2000,"lastActivityAt":3000,"tokens""#,
    );
    assert_ne!(with, BEFORE);
    assert_eq!(serde_json::to_string(&snapshot).unwrap(), with);
    assert_eq!(serde_json::from_str::<Snapshot>(&with).unwrap(), snapshot);
}

#[test]
fn a_message_is_told_with_ids_only_in_camel_case() {
    let mut log = StoryLog::new("s");
    for after in [vec![], vec!["a2".to_string(), "a3".to_string()]] {
        let kind = StoryKind::Messaged { from_agent_id: "main".into(), to_agent_id: "a1".into(), after_agent_ids: after };
        log.push(kind, 5);
    }
    log.commit(&|_| None);
    let view = log.view();
    assert_eq!(
        serde_json::to_string(&view.entries).unwrap(),
        concat!(
            r#"[{"sessionId":"s","seq":1,"atMs":5,"kind":"messaged","fromAgentId":"main","toAgentId":"a1","afterAgentIds":[]},"#,
            r#"{"sessionId":"s","seq":2,"atMs":5,"kind":"messaged","fromAgentId":"main","toAgentId":"a1","afterAgentIds":["a2","a3"]}]"#,
        )
    );
    let back: Vec<office_core::story::StoryEvent> =
        serde_json::from_value(serde_json::to_value(&view.entries).unwrap()).unwrap();
    assert_eq!(back, view.entries);
}

#[test]
fn codex_shows_more_finished_agents_than_it_used_to() {
    const ROOT: &str = "11111111-1111-4111-8111-111111111111";
    let dir = tempfile::tempdir().unwrap();
    let day = dir.path().join("2026/12/01");
    fs::create_dir_all(&day).unwrap();
    let line = |value: Value| value.to_string() + "\n";
    let record = |kind: &str, ordinal: u32, payload: Value| {
        line(json!({"timestamp":"2026-12-01T11:00:01Z","type":kind,"ordinal":ordinal,"payload":payload}))
    };
    let put = |id: &str, body: String| fs::write(day.join(format!("rollout-2026-12-01T11-00-00-{id}.jsonl")), body).unwrap();
    put(ROOT, record("session_meta", 0, json!({"id":ROOT,"session_id":ROOT,"source":"cli"})));
    let cfg = Config::default();
    let children = cfg.max_done_shown as usize + 4;
    assert!(children < PEOPLE_MAX);
    for n in 0..children {
        let id = format!("22222222-2222-4222-8222-{n:012}");
        let meta = json!({"id":id,"session_id":ROOT,"subagent_history_start_ordinal":2,
            "source":{"subagent":{"thread_spawn":{"parent_thread_id":ROOT,"agent_role":"tester"}}}});
        let body = record("session_meta", 0, meta)
            + &record("event_msg", 2, json!({"type":"task_started","turn_id":"t"}))
            + &record("event_msg", 3, json!({"type":"task_complete","turn_id":"t"}));
        put(&id, body);
    }
    let (snapshot, _) = read_sessions(dir.path(), parse_ts("2026-12-01T11:00:59Z"), &cfg).unwrap();
    let session = &snapshot.sessions[0];
    let done = session.agents.iter().filter(|a| a.activity == office_core::Activity::Done && a.id != "main").count();
    assert_eq!((done, session.agents.len(), session.archived_done), (children, children + 1, 0));
}
