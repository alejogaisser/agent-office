//! What the island of an OpenCode session needs (docs/plan/etapa-3-ia-en-islas.md, tramo 1). Every state comes out of the
//! reader over an invented base in a temporary folder and goes through its `Sieve`, as in the app.
use office_core::readers::opencode::{OpenCode, TOOL_ID};
use office_core::readers::{forget_status, role, Reader, Sieve};
use office_core::{Activity, AgentView, Config, Informs, SessionStatus, SessionView, WaitReason};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;

const SCHEMA: &str = "
    pragma journal_mode = wal;
    create table session (
        id text primary key, parent_id text, directory text, agent text, title text,
        tokens_input integer default 0, tokens_output integer default 0, tokens_reasoning integer default 0,
        tokens_cache_read integer default 0, tokens_cache_write integer default 0,
        time_created integer, time_updated integer, time_archived integer
    );
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
    create table todo (session_id text, content text);
    create table credential (id text, value text);
    insert into todo values ('PRIV_todo_session', 'PRIV_todo');
    insert into credential values ('PRIV_credential_id', 'PRIV_credential');
";

struct Base {
    dir: tempfile::TempDir,
    conn: Connection,
}

impl Base {
    /// With the session `main`, that began 9 min ago with a message of the user.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open(dir.path().join("opencode.db")).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        let base = Self { dir, conn };
        base.chat("ses_main", None, "build", NOW - 9 * MIN);
        base.says("ses_main", NOW - 9 * MIN, json!({"role": "user", "summary": {"title": "PRIV_summary"}}));
        base
    }

    fn chat(&self, id: &str, parent: Option<&str>, agent: &str, at: i64) {
        let sql = "insert into session (id, parent_id, directory, agent, title, time_created, time_updated)
            values (?1, ?2, ?3, ?4, 'PRIV_title', ?5, ?5)";
        let folder = self.dir.path().join("demo");
        self.conn.execute(sql, params![id, parent, folder.to_str().unwrap(), agent, at]).unwrap();
    }

    fn says(&self, session: &str, at: i64, data: Value) {
        let sql = "insert into message values (?1, ?2, ?3, ?3, ?4)";
        self.conn.execute(sql, params![format!("msg_{session}_{at}"), session, at, data.to_string()]).unwrap();
    }

    /// The only session there is, as the app has it. Nothing private is in it.
    fn view(&self, now: i64) -> SessionView {
        let mut reader = OpenCode::at(Some(self.dir.path().join("opencode.db")));
        let until = Instant::now() + Duration::from_secs(5);
        let found = reader.read(now, until, now + MIN, &Config::default()).unwrap().expect("the first read gives everything");
        let (mut found, left_out) = Sieve::new(TOOL_ID, "OpenCode").pass(found, now + MIN);
        assert_eq!((found.sessions.len(), left_out), (1, 0));
        let view = found.sessions.remove(0);
        let sent = serde_json::to_string(&view).unwrap();
        assert!(!sent.contains("PRIV"), "{sent}");
        view
    }
}

/// An answer that goes on.
fn open(at: i64, model: &str, via: &str) -> Value {
    json!({"role": "assistant", "modelID": model, "providerID": via, "time": {"created": at}, "tokens": tokens(10, 0)})
}

/// One that ended a second later.
fn done(at: i64, model: &str, via: &str) -> Value {
    let mut data = open(at, model, via);
    data["finish"] = "stop".into();
    data["time"]["completed"] = (at + 1_000).into();
    data
}

fn failed(at: i64, name: &str) -> Value {
    let mut data = done(at, "qwen3:8b", "ollama");
    data["error"] = json!({"name": name, "data": {"message": "PRIV_error"}});
    data
}

fn tokens(input: u64, cache_read: u64) -> Value {
    json!({"input": input, "output": 500, "reasoning": 0, "cache": {"read": cache_read, "write": 0}})
}

fn with_tokens(mut data: Value, tokens: Value) -> Value {
    data["tokens"] = tokens;
    data
}

/// The subagent that began at this hour: the app gives each one another id than its tool.
fn began(view: &SessionView, at: i64) -> &AgentView {
    view.agents[1..].iter().find(|agent| agent.started_at == at).unwrap()
}

// ---- AC8: the context of the talk ----------------------------------------------------

#[test]
fn ac8_the_session_says_the_context_of_its_main_as_a_number_alone() {
    let base = Base::new();
    assert_eq!(base.view(NOW - 8 * MIN).context, None, "nobody answered yet");
    // the last one counts, and not the biggest one nor the sum; what came out is not in it
    base.says("ses_main", NOW - 8 * MIN, with_tokens(done(NOW - 8 * MIN, "qwen3:8b", "ollama"), tokens(150_000, 0)));
    base.says("ses_main", NOW - 7 * MIN, with_tokens(done(NOW - 7 * MIN, "qwen3:8b", "ollama"), tokens(80_000, 4_000)));
    // nor the one of a subagent, however new
    base.chat("ses_a", Some("ses_main"), "explore", NOW - 6 * MIN);
    base.says("ses_a", NOW - MIN, with_tokens(open(NOW - MIN, "qwen3:8b", "ollama"), tokens(9_000, 0)));
    let context = json!({"usedTokens": 84_000, "limitTokens": null, "percent": null, "level": null});
    let view = base.view(NOW);
    assert_eq!(serde_json::to_value(&view).unwrap()["context"], context);
    assert!(!view.tool.informs.contains(&Informs::ContextLimit));
    assert_eq!((view.agents[0].tokens.context, began(&view, NOW - 6 * MIN).tokens.context), (84_000, 9_000));
    // OpenCode writes zeros until the step ends: the last count stays
    base.says("ses_main", NOW - 1_000, with_tokens(open(NOW - 1_000, "qwen3:8b", "ollama"), tokens(0, 0)));
    assert_eq!(serde_json::to_value(base.view(NOW)).unwrap()["context"], context);
}

#[test]
fn ac8_a_main_without_tokens_says_no_context() {
    let base = Base::new();
    base.chat("ses_a", Some("ses_main"), "explore", NOW - 6 * MIN);
    base.says("ses_a", NOW - MIN, with_tokens(open(NOW - MIN, "qwen3:8b", "ollama"), tokens(9_000, 0)));
    for tokens in [Value::Null, tokens(0, 0)] {
        base.conn.execute("delete from message where session_id = 'ses_main' and time_created > ?1", [NOW - 9 * MIN]).unwrap();
        base.says("ses_main", NOW - 2 * MIN, with_tokens(open(NOW - 2 * MIN, "qwen3:8b", "ollama"), tokens.clone()));
        let view = base.view(NOW);
        assert!(serde_json::to_value(&view).unwrap().get("context").is_none(), "{tokens}");
        assert_eq!(began(&view, NOW - 6 * MIN).tokens.context, 9_000, "{tokens}");
    }
    // nor one that is not in the base: AC10
    base.conn.execute_batch("delete from session where id = 'ses_main'").unwrap();
    let view = base.view(NOW);
    let child = began(&view, NOW - 6 * MIN);
    assert_eq!((view.agents[0].activity, view.context.as_ref(), child.parent_known), (Activity::Sleeping, None, false));
    assert!(view.wait.is_none() && view.agents[0].tokens.partial && view.agents[0].counted_tenths == 0);
}

// ---- AC9: its agent `general` --------------------------------------------------------

#[test]
fn ac9_general_is_the_general_of_the_catalog_only_in_opencode() {
    let base = Base::new();
    let names = [("general", "General", "general-purpose"), ("explore", "Explore", "explore"), ("mi-agente", "Mi Agente", "mi-agente")];
    for (n, (agent, ..)) in names.iter().enumerate() {
        let (id, at) = (format!("ses_{n}"), NOW - (n as i64 + 1) * MIN);
        base.chat(&id, Some("ses_main"), agent, at);
        base.says(&id, at, open(at, "qwen3:8b", "ollama"));
    }
    // the session does not say it, and its answers do
    base.chat("ses_old", Some("ses_main"), "x", NOW - 5 * MIN);
    base.conn.execute_batch("update session set agent = null where id = 'ses_old'").unwrap();
    let mut data = open(NOW - 5 * MIN, "qwen3:8b", "ollama");
    data["agent"] = "general".into();
    base.says("ses_old", NOW - 5 * MIN, data);
    let view = base.view(NOW);
    let of = |at: i64| {
        let role = &began(&view, at).role;
        (role.label.as_str(), role.key.as_str())
    };
    for (n, (_, label, key)) in names.into_iter().enumerate() {
        assert_eq!(of(NOW - (n as i64 + 1) * MIN), (label, key));
    }
    assert_eq!(of(NOW - 5 * MIN), ("General", "general-purpose"));
    // where nothing says whose it is, as in Codex
    assert_eq!(role(Some("general")).label, "General (rol externo)");
}

// ---- AC11: one that did not finish ---------------------------------------------------

#[test]
fn ac11_a_subagent_that_was_cut_or_failed_did_not_finish() {
    for name in ["MessageAbortedError", "APIError", "PRIV_other"] {
        let base = Base::new();
        base.says("ses_main", NOW - 8 * MIN, open(NOW - 8 * MIN, "qwen3:8b", "ollama"));
        base.chat("ses_cut", Some("ses_main"), "explore", NOW - 7 * MIN);
        base.says("ses_cut", NOW - 6 * MIN, failed(NOW - 6 * MIN, name));
        base.chat("ses_good", Some("ses_main"), "explore", NOW - 5 * MIN);
        base.says("ses_good", NOW - 4 * MIN, done(NOW - 4 * MIN, "qwen3:8b", "ollama"));
        let of = |view: &SessionView, at: i64| (began(view, at).activity, began(view, at).activity_since);
        let cut_at = |view: &SessionView| [NOW - 7 * MIN, NOW - 5 * MIN].map(|at| began(view, at).cut_at);
        for now in [NOW - 3 * MIN, NOW] {
            let view = base.view(now);
            assert_eq!(view.status, SessionStatus::Working, "{name}");
            assert_eq!(of(&view, NOW - 7 * MIN), (Activity::Sleeping, NOW - 6 * MIN + 1_000), "{name}");
            assert_eq!(of(&view, NOW - 5 * MIN), (Activity::Done, NOW - 4 * MIN + 1_000), "{name}: and only that one");
            assert_eq!(cut_at(&view), [Some(NOW - 6 * MIN + 1_000), None], "{name}: the hour of the cut one alone");
            assert!(began(&view, NOW - 7 * MIN).counted_tenths > 0, "{name}: what it consumed stays");
        }
        // it goes on, and then it does finish
        base.says("ses_cut", NOW - 2 * MIN, open(NOW - 2 * MIN, "qwen3:8b", "ollama"));
        let view = base.view(NOW);
        assert!(of(&view, NOW - 7 * MIN).0.is_working(), "{name}");
        assert_eq!(cut_at(&view), [None, None], "{name}");
        base.says("ses_cut", NOW - MIN, done(NOW - MIN, "qwen3:8b", "ollama"));
        let view = base.view(NOW);
        assert_eq!(of(&view, NOW - 7 * MIN), (Activity::Done, NOW - MIN + 1_000), "{name}");
        assert_eq!(cut_at(&view), [None, None], "{name}");
    }
}

/// Nobody knows whether one that is only quiet ended. An end far ahead is wrong: the hour of its answer counts.
#[test]
fn ac11_only_a_cut_with_a_right_hour_stops_the_time_of_a_subagent() {
    let base = Base::new();
    base.says("ses_main", NOW - MIN, open(NOW - MIN, "qwen3:8b", "ollama"));
    base.chat("ses_quiet", Some("ses_main"), "explore", NOW - 20 * MIN);
    base.says("ses_quiet", NOW - 20 * MIN, open(NOW - 20 * MIN, "qwen3:8b", "ollama"));
    base.chat("ses_odd", Some("ses_main"), "explore", NOW - 5 * MIN);
    let mut data = failed(NOW - 4 * MIN, "MessageAbortedError");
    data["time"]["completed"] = (NOW + 60 * MIN).into();
    base.says("ses_odd", NOW - 4 * MIN, data);
    let view = base.view(NOW);
    let of = |at: i64| (began(&view, at).activity, began(&view, at).cut_at);
    assert_eq!(of(NOW - 20 * MIN), (Activity::Sleeping, None));
    assert_eq!(of(NOW - 5 * MIN), (Activity::Sleeping, Some(NOW - 4 * MIN)));
}

/// AC13 of `mas-ias.md`: its turn ended however it did, and then it sleeps like any other.
#[test]
fn ac11_a_main_that_was_cut_or_failed_is_as_before() {
    for name in ["MessageAbortedError", "APIError"] {
        let base = Base::new();
        let end = NOW - 2 * MIN + 1_000;
        base.says("ses_main", NOW - 2 * MIN, failed(NOW - 2 * MIN, name));
        // a subagent that was cut later does not move the hour when the session finished
        base.chat("ses_cut", Some("ses_main"), "explore", NOW - 5 * MIN);
        base.says("ses_cut", NOW - MIN, failed(NOW - MIN, name));
        for (now, activity) in [(NOW, Activity::Waiting), (NOW + 4 * MIN, Activity::Sleeping)] {
            let view = base.view(now);
            let wait = view.wait.unwrap();
            assert_eq!((view.status, wait.reason, wait.since), (SessionStatus::Waiting, WaitReason::Finished, end), "{name}");
            assert_eq!((view.agents[0].activity, view.agents[0].activity_since), (activity, end), "{name}");
            assert_eq!(view.agents[0].cut_at, None, "{name}");
            assert_eq!(view.agents[1].activity, Activity::Sleeping, "{name}");
        }
    }
}

// ---- AC7, AC13 and AC14: who serves the model ----------------------------------------

#[test]
fn ac7_each_agent_says_who_serves_its_model_and_the_tool_says_that_it_informs_it() {
    let base = Base::new();
    base.says("ses_main", NOW - 8 * MIN, open(NOW - 8 * MIN, "qwen3:8b", "ollama"));
    let children = [
        ("ses_a", "deepseek/deepseek-v3", "openrouter", Some("deepseek/deepseek-v3"), Some("openrouter")),
        // a name of a server that is none, and one of a model that is none
        ("ses_b", "qwen3:8b", "PRIV_ http://127.0.0.1", Some("qwen3:8b"), None),
        ("ses_c", "PRIV_ a name", "ollama", None, Some("ollama")),
    ];
    for (n, (id, model, via, ..)) in children.iter().enumerate() {
        let at = NOW - (n as i64 + 1) * MIN;
        base.chat(id, Some("ses_main"), "explore", at);
        base.says(id, at, open(at, model, via));
    }
    let mut view = base.view(NOW);
    assert_eq!(serde_json::to_value(&view).unwrap()["tool"]["informs"], json!(["status", "subagents", "tokens", "model", "modelVia"]));
    let main = &view.agents[0];
    assert_eq!((main.model.as_deref(), main.model_via.as_deref()), (Some("qwen3:8b"), Some("ollama")));
    for (n, (id, _, _, model, via)) in children.into_iter().enumerate() {
        let one = began(&view, NOW - (n as i64 + 1) * MIN);
        assert_eq!((one.model.as_deref(), one.model_via.as_deref()), (model, via), "{id}");
    }
    // AC14: when its base cannot be read for a while, what is not a state stays
    let before = view.clone();
    forget_status(&mut view);
    assert_eq!(view.tool.informs, [Informs::Subagents, Informs::Tokens, Informs::Model, Informs::ModelVia]);
    assert!(view.agents.iter().all(|agent| !agent.activity.is_working()));
    let kept = |view: &SessionView| {
        let agents = view.agents.iter().map(|one| (one.model.clone(), one.model_via.clone(), one.tokens, one.parent_id.clone()));
        (agents.collect::<Vec<_>>(), view.context.clone())
    };
    assert_eq!(kept(&view), kept(&before));
}
