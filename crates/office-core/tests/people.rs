//! ADR 0041: every agent of a session reaches the UI, also the ones whose transcript is not read whole.
mod kit;
use kit::*;
use office_core::config::PEOPLE_MAX;
use office_core::Activity;

/// AC1: 60 agents, 44 of one role, and none is left out.
#[test]
fn every_agent_of_the_session_is_seen() {
    let now = now_ms();
    let env = Env::with_main(now);
    for n in 0..60 {
        let at = now - 5 * HOUR - n * MIN;
        let role = if n < 44 { CODER } else { TESTER };
        env.sub(&format!("a{n:02}"), role, 1, &[prompt(at - MIN), end(at, &format!("m{n}"))], at);
    }
    let s = session(&env.office(now));
    assert_eq!((s.agents.len(), s.archived_done), (61, 0));
    assert_eq!(s.agents.iter().filter(|a| a.role.key == CODER).count(), 44);
    assert!(s.agents[1..].iter().all(|a| a.activity == Activity::Done && a.description.is_some()));
}

/// AC1: past the limit it is a finished one that stays out, never one that works.
#[test]
fn past_the_limit_only_a_finished_one_stays_out() {
    let now = now_ms();
    let env = Env::with_main(now);
    for n in 0..PEOPLE_MAX as i64 + 1 {
        let id = format!("a{n:03}");
        // the ones that work are the first of all to start
        let (at, last) = if n < 5 { (now - MIN, step(now - MIN, &id)) } else { (now - 5 * HOUR - n * MIN, end(now - 5 * HOUR - n * MIN, &id)) };
        env.sub(&id, CODER, 1, &[prompt(now - 90 * HOUR + n), last], at);
    }
    let s = session(&env.office(now));
    assert_eq!((s.agents.len(), s.archived_done), (PEOPLE_MAX + 1, 1));
    assert_eq!(s.agents.iter().filter(|a| a.id != "main" && a.activity != Activity::Done).count(), 5);
    assert_eq!(s.role_totals[0].calls as usize, PEOPLE_MAX + 1);
}

/// AC3: of one that is not read whole, its end says the model, and its tokens stay unknown.
#[test]
fn an_unread_one_says_its_model_and_not_its_tokens() {
    let now = now_ms();
    let env = Env::with_main(now);
    let at = now - 5 * HOUR;
    env.sub("read", CODER, 1, &[prompt(at), end(at + MIN, "m_r")], at + MIN);
    env.sub("near", TESTER, 1, &[prompt(at - HOUR), end(at - 50 * MIN, "m_n")], at - 50 * MIN);
    // its last answer is further than what is looked at
    let filler = serde_json::json!({"type": "attachment", "pad": "x".repeat(70 * KIB)}).to_string();
    env.sub("far", REVIEWER, 1, &[prompt(at - 2 * HOUR), end(at - 110 * MIN, "m_f"), filler], at - 110 * MIN);
    let office = env.office_with(now, |cfg| cfg.max_done_shown = 1);
    for (id, start, model) in [("near", at - HOUR, Some(MODEL)), ("far", at - 2 * HOUR, None)] {
        let a = agent(&office, id);
        assert_eq!((a.activity, a.started_at, a.model.as_deref()), (Activity::Done, start, model), "{id}");
        assert_eq!((a.counted_tenths, a.tokens.partial), (0, true), "{id}");
        assert_eq!(a.description.unwrap(), format!("tarea {id}"));
    }
    assert_eq!(role(&office, TESTER).done_worked_ms, 0, "what was not read is not counted");
    assert_eq!(agent(&office, "read").counted_tenths, 15_000);
}
