//! `AgentView::cut_at` is only of tools that tell when a subagent was cut. What Claude and Codex send is, byte by byte, what
//! they sent before it was there: the sessions come from their real readers, with subagents at work, finished and cut.
mod kit;
use kit::*;
use office_core::codex::read_sessions;
use office_core::line::parse_ts;
use office_core::{Activity, AgentView, Config, RoleInfo, SessionView, Tokens};
use serde::Serialize;

/// `AgentView` as it was: the same fields, in the same order and with the same rules.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Before {
    id: String,
    parent_id: Option<String>,
    role: RoleInfo,
    description: Option<String>,
    activity: Activity,
    tool_name: Option<String>,
    target: Option<String>,
    activity_since: i64,
    started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    round_started_at: Option<i64>,
    last_activity_at: i64,
    tokens: Tokens,
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_via: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    asked_model: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    model_differs: bool,
    #[serde(skip_serializing_if = "Clone::clone")]
    parent_known: bool,
    spawn_depth: u8,
    counted_tenths: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    skills: Vec<String>,
}

fn before(agent: &AgentView) -> Before {
    // without `..`, so a field that is added later has to be looked at here
    let AgentView {
        id, parent_id, role, description, activity, tool_name, target, activity_since, started_at, round_started_at, cut_at,
        last_activity_at, tokens, model, model_via, asked_model, model_differs, parent_known, spawn_depth, counted_tenths, skills,
    } = agent.clone();
    assert_eq!(cut_at, None, "{id}");
    Before {
        id, parent_id, role, description, activity, tool_name, target, activity_since, started_at, round_started_at,
        last_activity_at, tokens, model, model_via, asked_model, model_differs, parent_known, spawn_depth, counted_tenths, skills,
    }
}

fn is_as_before(session: &SessionView) {
    let agents: Vec<Before> = session.agents.iter().map(before).collect();
    let agents = format!("\"agents\":{}", serde_json::to_string(&agents).unwrap());
    let sent = serde_json::to_string(session).unwrap();
    assert!(sent.contains(&agents), "{sent}\nhas not\n{agents}");
    assert!(!sent.contains("cutAt"), "{sent}");
}

#[test]
fn a_session_of_claude_is_sent_as_before() {
    let now = now_ms();
    let env = Env::with_main(now);
    let interrupted = serde_json::json!({"type": "user", "timestamp": iso(now - 3 * MIN), "message": {"role": "user",
        "content": [{"type": "text", "text": "[Request interrupted by user]"}]}});
    env.sub("works", CODER, 1, &[prompt(now - 5 * MIN), step(now - MIN, "m1")], now - MIN);
    env.sub("ends", TESTER, 1, &[prompt(now - 5 * MIN), end(now - 2 * MIN, "m2")], now - 2 * MIN);
    env.sub("cut", REVIEWER, 1, &[prompt(now - 5 * MIN), step(now - 4 * MIN, "m3"), interrupted.to_string()], now - 3 * MIN);
    let session = session(&env.office(now));
    assert_eq!(session.agents.len(), 4);
    is_as_before(&session);
}

#[test]
fn a_session_of_codex_is_sent_as_before() {
    let dir = tempfile::tempdir().unwrap();
    let day = dir.path().join("2026/12/01");
    std::fs::create_dir_all(&day).unwrap();
    let put = |id: &str, body: &str| std::fs::write(day.join(format!("rollout-2026-12-01T11-00-00-{id}.jsonl")), body).unwrap();
    put("11111111-1111-4111-8111-111111111111", include_str!("fixtures/codex/root.jsonl"));
    let child = include_str!("fixtures/codex/child.jsonl").trim_end();
    let aborted = serde_json::json!({"timestamp": "2026-12-01T11:00:20Z", "type": "event_msg", "ordinal": 99,
        "payload": {"type": "turn_aborted", "thread_id": "22222222-2222-4222-8222-222222222222", "turn_id": "hijo"}});
    for body in [format!("{child}\n"), format!("{child}\n{aborted}\n")] {
        put("22222222-2222-4222-8222-222222222222", &body);
        let (snapshot, _) = read_sessions(dir.path(), parse_ts("2026-12-01T11:00:59Z"), &Config::default()).unwrap();
        assert_eq!((snapshot.sessions.len(), snapshot.sessions[0].agents.len()), (1, 2));
        is_as_before(&snapshot.sessions[0]);
    }
}
