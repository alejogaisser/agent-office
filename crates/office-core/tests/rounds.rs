//! ADR 0042: an agent works by rounds. It finishes, Main writes to it again, it answers, and it finishes again.
mod kit;
use kit::*;
use office_core::notify::{Flush, Notifier, BATCH_MS};
use office_core::story::StoryKind;
use office_core::{Activity, Config, Office, SessionStatus, WaitReason};
use serde_json::json;

const DONE: Activity = Activity::Done;

/// The reports of an agent in the story: how long each round took.
fn reports(office: &Office, id: &str) -> Vec<Option<i64>> {
    let story = office.story("s1").unwrap();
    let of = |kind: &StoryKind| match kind {
        StoryKind::Handback { from_agent_id, worked_ms, .. } if from_agent_id == id => Some(worked_ms.map(|ms| ms / MIN)),
        _ => None,
    };
    story.entries.iter().filter_map(|e| of(&e.kind)).collect()
}

/// AC4: live, for one that was read and for one that was not.
#[test]
fn a_finished_one_works_again_when_it_answers_a_message() {
    let now = now_ms();
    for read in [1, 0] {
        let env = Env::with_main(now);
        let start = now - 3 * HOUR;
        env.sub("a", CODER, 1, &[prompt(start), end(start + 10 * MIN, "m1")], start + 10 * MIN);
        let mut office = env.office_with(now, |cfg| cfg.max_done_shown = read);
        assert_eq!((agent(&office, "a").activity, agent(&office, "a").round_started_at), (DONE, None));

        env.sub_live(&mut office, "a", &[prompt(now + MIN)], now + MIN);
        assert_eq!(agent(&office, "a").activity, DONE, "a message without an answer changes nothing");

        env.sub_live(&mut office, "a", &[step(now + 2 * MIN, "m2")], now + 2 * MIN);
        let a = agent(&office, "a");
        assert_eq!((a.activity, a.last_activity_at), (Activity::Thinking, now + 2 * MIN));
        assert_eq!((a.started_at, a.round_started_at), (start, Some(now + MIN)));

        let delta = env.sub_live(&mut office, "a", &[end(now + 5 * MIN, "m3")], now + 5 * MIN);
        let a = agent(&office, "a");
        assert_eq!((a.activity, a.last_activity_at), (DONE, now + 5 * MIN));
        assert_eq!((a.started_at, a.round_started_at), (start, Some(now + MIN)));
        assert_eq!(delta.handoffs.len(), 1, "it comes back");
    }
}

/// AC4: the same when the whole of it was already in the file.
#[test]
fn the_rounds_of_the_past_are_seen_at_startup() {
    let now = now_ms();
    let env = Env::with_main(now);
    let (start, again) = (now - 5 * HOUR, now - 2 * HOUR);
    let two = [prompt(start), end(start + 10 * MIN, "m1"), prompt(again), step(again + MIN, "m2")];
    env.sub("old", CODER, 1, &[&two[..], &[end(again + 5 * MIN, "m3")]].concat(), again + 5 * MIN);
    // this one goes on right now
    let late = now - 3 * MIN;
    env.sub("live", TESTER, 1, &[prompt(start), end(start + 10 * MIN, "m1"), prompt(late), step(now - MIN, "m2")], now - MIN);
    let office = env.office(now);
    let old = agent(&office, "old");
    assert_eq!((old.activity, old.started_at), (DONE, start));
    assert_eq!((old.round_started_at, old.last_activity_at), (Some(again), again + 5 * MIN));
    let live = agent(&office, "live");
    assert_eq!((live.activity, live.started_at, live.round_started_at), (Activity::Thinking, start, Some(late)));
    assert_eq!((role(&office, CODER).done_worked_ms, role(&office, TESTER).done_worked_ms), (15 * MIN, 10 * MIN));
}

/// A session between two rounds that shows up in a single look: its report and its return are not lost.
#[test]
fn a_round_between_two_looks_is_told() {
    let now = now_ms();
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &[prompt(now - 20 * MIN), handback(now - 10 * MIN, "h1", "x")], now - 10 * MIN);
    let mut office = env.office(now);
    let round = [prompt(now + 1_000), handback(now + 3_000, "h2", "x")];
    let delta = env.sub_live(&mut office, "a", &round, now + 3_000);
    assert_eq!((delta.reports.len(), delta.handoffs.len(), agent(&office, "a").activity), (1, 1, DONE));
}

/// AC5: what is left over of the end, and a message without an answer.
#[test]
fn neither_a_loose_last_line_nor_a_message_alone_brings_it_back() {
    let now = now_ms();
    let at = now + MIN;
    let system = |subtype: &str| json!({"type": "system", "subtype": subtype, "timestamp": iso(at)}).to_string();
    let synthetic = json!({"type": "assistant", "timestamp": iso(at), "message": {"id": "s", "model": "<synthetic>",
        "stop_reason": "end_turn", "content": []}})
    .to_string();
    for read in [1, 0] {
        for lines in [
            vec![end(at, "m2")],
            vec![step(at, "m2")],
            vec![call(at, "t", "Read", json!({}))],
            vec![system("stop_hook_summary")],
            // after a message, neither an error nor what Claude Code writes by itself is its answer, nor an older line
            vec![prompt(at), system("api_error")],
            vec![prompt(at), synthetic.clone()],
            vec![prompt(at), result(at, "tu_x", "x")],
            vec![prompt(at), system("stop_hook_summary")],
            vec![prompt(at), end(now - HOUR, "m2")],
            vec![prompt(at)],
        ] {
            let env = Env::with_main(now);
            env.sub("a", CODER, 1, &[prompt(now - 3 * HOUR), end(now - 2 * HOUR, "m1")], now - 2 * HOUR);
            let mut office = env.office_with(now, |cfg| cfg.max_done_shown = read);
            env.sub_live(&mut office, "a", &lines, at);
            let a = agent(&office, "a");
            assert_eq!((a.activity, a.round_started_at, a.last_activity_at), (DONE, None, now - 2 * HOUR), "{lines:?}");
            assert_ne!(session(&office).status, SessionStatus::Working, "{lines:?}");
        }
    }
}

/// AC5: the result of the launch ends the first round only, whenever it is read.
#[test]
fn the_result_of_the_launch_does_not_cut_a_later_round() {
    let now = now_ms();
    let start = now - 20 * MIN;
    let launched = [prompt(start), launch(start, "tu_a", CODER, false)];
    let returned = result(start + 5 * MIN, "tu_a", "listo");
    let first = [prompt(start), end(start + 5 * MIN, "m1")];
    let second = [prompt(now - 2 * MIN), step(now - MIN, "m2")];

    // already there at startup, and also when the file is so long that its first round is not read
    for filler in [0, 40] {
        let env = Env::new();
        env.main(&launched);
        env.main(&[returned.clone(), end(now - 3 * MIN, "m_main")]);
        let pad = vec![json!({"type": "attachment", "pad": "x".repeat(KIB)}).to_string(); filler];
        env.sub("a", CODER, 1, &[&first[..], &second[..1], &pad, &second[1..]].concat(), now - MIN);
        let mut office = env.office_with(now, |cfg| cfg.max_initial_read_bytes = 16 * KIB as u64);
        assert_eq!(agent(&office, "a").activity, Activity::Thinking, "{filler} KiB");
        env.main_live(&mut office, &[prompt(now)], now);
        assert_eq!(agent(&office, "a").activity, Activity::Thinking, "{filler} KiB");
    }

    // and read after the round began
    let env = Env::new();
    env.main(&launched);
    env.sub("a", CODER, 1, &first, start + 5 * MIN);
    let mut office = env.office(now - 3 * MIN);
    env.sub_live(&mut office, "a", &second, now - MIN);
    env.main_live(&mut office, &[returned], now);
    assert_eq!(agent(&office, "a").activity, Activity::Thinking);
    assert_eq!(reports(&office, "a"), [Some(5)], "the report of the first round, with its time");
}

/// AC6: three rounds are three reports, whoever waited for the first one.
#[test]
fn each_round_gives_one_report() {
    let now = now_ms();
    for background in [false, true] {
        let env = Env::new();
        let start = now - 20 * MIN;
        env.main(&[prompt(start), launch(start, "tu_a", CODER, background)]);
        env.sub("a", CODER, 1, &[prompt(start)], start);
        let mut office = env.office(start + 1);
        let mut told = 0;
        for (n, at) in [(1, start), (2, now), (3, now + HOUR)] {
            let mut lines = vec![step(at + MIN, &format!("m{n}")), handback(at + n * MIN, &format!("h{n}"), "listo")];
            if n > 1 {
                lines.insert(0, prompt(at));
            }
            let end_at = at + n * MIN;
            // the same report twice is one
            lines.push(handback(end_at + 1, &format!("h{n}b"), "listo"));
            told += env.sub_live(&mut office, "a", &lines, end_at).reports.len();
            if n == 1 && !background {
                told += env.main_live(&mut office, &[result(end_at, "tu_a", "listo")], end_at).reports.len();
            }
            assert_eq!(told, n as usize, "background {background}");
        }
        assert_eq!(reports(&office, "a"), [Some(1), Some(2), Some(3)], "background {background}");
        // and the same when it is all history
        let later = now + HOUR + 10 * MIN;
        set_mtime(&env.main_path(), later);
        assert_eq!(reports(&env.office(later), "a"), [Some(1), Some(2), Some(3)], "background {background}");
    }
}

/// AC7: ten minutes, three hours of nothing, and five more.
#[test]
fn the_time_of_the_role_has_the_rounds_and_not_the_gap() {
    let now = now_ms();
    let env = Env::with_main(now);
    let start = now - 3 * HOUR - 10 * MIN;
    env.sub("a", CODER, 1, &[prompt(start), end(start + 10 * MIN, "m1")], start + 10 * MIN);
    let mut office = env.office(now);
    assert_eq!(role(&office, CODER).done_worked_ms, 10 * MIN);
    env.sub_live(&mut office, "a", &[prompt(now), step(now + 2 * MIN, "m2")], now + 2 * MIN);
    // the time of the round in course is the one since `round_started_at`
    assert_eq!((role(&office, CODER).done_worked_ms, agent(&office, "a").round_started_at), (10 * MIN, Some(now)));
    env.sub_live(&mut office, "a", &[end(now + 5 * MIN, "m3")], now + 5 * MIN);
    assert_eq!(role(&office, CODER).done_worked_ms, 15 * MIN);
}

/// Of a message that nobody answered, the hours until the next one are not work.
#[test]
fn an_unanswered_message_does_not_begin_the_round_of_a_later_one() {
    let now = now_ms();
    let env = Env::with_main(now);
    let start = now - 9 * HOUR;
    env.sub("a", CODER, 1, &[prompt(start), end(start + 10 * MIN, "m1"), prompt(start + HOUR)], start + HOUR);
    let mut office = env.office(now);
    env.sub_live(&mut office, "a", &[prompt(now + MIN), end(now + 3 * MIN, "m2")], now + 3 * MIN);
    assert_eq!(role(&office, CODER).done_worked_ms, 12 * MIN);
}

/// A long wait (a permission, a long command) makes the file old, and nobody saw the end: it goes on without a message,
/// in the same round, and the wait is not counted.
#[test]
fn one_that_looked_finished_only_by_its_age_goes_on() {
    let now = now_ms();
    for read in [1, 0] {
        let env = Env::with_main(now);
        let start = now - 9 * HOUR;
        env.sub("a", CODER, 1, &[prompt(start), call(start + 10 * MIN, "t", "Bash", json!({"command": "x"}))], start + 10 * MIN);
        let mut office = env.office_with(now, |cfg| cfg.max_done_shown = read);
        assert_eq!(agent(&office, "a").activity, DONE);
        env.sub_live(&mut office, "a", &[result(now + MIN, "t", "x"), step(now + MIN, "m2")], now + MIN);
        assert_eq!(agent(&office, "a").activity, Activity::Thinking);
        env.sub_live(&mut office, "a", &[handback(now + 3 * MIN, "h", "x")], now + 3 * MIN);
        assert_eq!(role(&office, CODER).done_worked_ms, if read == 1 { 12 } else { 2 } * MIN);
        assert_eq!(reports(&office, "a"), [None], "its round was not seen whole");
    }
}

/// AC8: «Terminó» waits for whoever went back to work, and says it once.
#[test]
fn the_notice_waits_for_the_round_and_comes_once() {
    let now = now_ms();
    let env = Env::new();
    env.main(&[prompt(now - 5 * MIN), end(now - 4 * MIN, "m0")]);
    env.sub("a", CODER, 1, &[prompt(now - 3 * HOUR), end(now - 2 * HOUR, "m1")], now - 2 * HOUR);
    let mut office = env.office(now);
    let mut cfg = Config::default().notify;
    cfg.finished = true;
    let mut notifier = Notifier::new(cfg);
    notifier.seed(&office.current_waits());
    let mut notices = 0;
    let mut look = |office: &mut Office, from: i64, until: i64| {
        for at in (from..until).step_by(500) {
            office.tick(at);
            notifier.observe(&office.current_waits(), at);
            notices += usize::from(matches!(notifier.flush(&office.current_waits(), at, false), Flush::Toast(_)));
        }
        notices
    };
    // Main writes to it, and its turn ends before the first line of the answer
    env.main_live(&mut office, &[prompt(now + 1_000)], now + 1_000);
    env.sub_live(&mut office, "a", &[prompt(now + 20_000)], now + 20_000);
    env.main_live(&mut office, &[end(now + 20_500, "m2")], now + 20_500);
    assert_eq!(look(&mut office, now + 20_500, now + 30_000), 0, "its answer is on its way");
    env.sub_live(&mut office, "a", &[step(now + 30_000, "m3")], now + 30_000);
    assert_eq!(look(&mut office, now + 30_000, now + 4 * MIN), 0, "it works");
    env.sub_live(&mut office, "a", &[end(now + 4 * MIN, "m4")], now + 4 * MIN);
    assert_eq!(look(&mut office, now + 4 * MIN, now + 10 * MIN), 1, "it came back");
    assert_eq!(BATCH_MS, 3_500, "shorter than the wait for the answer");
}

/// AC8: one that began to answer and went quiet does not hold the notice for ever, and neither does one that never did.
#[test]
fn one_that_went_quiet_does_not_hold_the_notice() {
    let now = now_ms();
    for answers in [true, false] {
        let env = Env::with_main(now);
        env.sub("a", CODER, 1, &[prompt(now - 3 * HOUR), end(now - 2 * HOUR, "m1")], now - 2 * HOUR);
        let mut office = env.office(now);
        let mut lines = vec![prompt(now + 1_000)];
        if answers {
            lines.push(step(now + 2_000, "m2"));
        }
        env.sub_live(&mut office, "a", &lines, now + 2_000);
        assert_eq!(session(&office).wait, None);
        let due = if answers { now + 2_000 + 5 * MIN } else { now + 2_000 + 15_000 };
        while let Some(at) = office.next_deadline_ms().filter(|at| *at <= due) {
            office.tick(at);
        }
        assert_eq!(agent(&office, "a").activity, if answers { Activity::Sleeping } else { DONE });
        assert_eq!(session(&office).wait.map(|w| w.reason), Some(WaitReason::Finished), "answers: {answers}");
    }
}

/// The user stopped it in the middle of a tool: its round is over. A mark of before does not end what came later.
#[test]
fn one_the_user_stopped_is_not_at_work() {
    let now = now_ms();
    let stop = |env: &Env, at: i64| {
        let meta = json!({"agentType": CODER, "toolUseId": "tu_a", "spawnDepth": 1, "stoppedByUser": true});
        std::fs::write(env.meta_path("a"), meta.to_string()).unwrap();
        set_mtime(&env.meta_path("a"), at);
    };
    let working = [prompt(now - 9 * MIN), call(now - 8 * MIN, "t", "Bash", json!({"command": "x"}))];
    let env = Env::with_main(now);
    env.sub("a", CODER, 1, &working, now - 8 * MIN);
    let mut office = env.office(now);
    assert_eq!(agent(&office, "a").activity, Activity::Running);
    stop(&env, now);
    office.on_paths_changed(&[env.meta_path("a")], now);
    let a = agent(&office, "a");
    assert_eq!((a.activity, a.activity_since), (DONE, now - 8 * MIN));
    assert_eq!(agent(&env.office(now), "a").activity, DONE, "also at startup");

    // Main writes to it afterwards, and the mark is still there
    env.sub_live(&mut office, "a", &[prompt(now + MIN), step(now + 2 * MIN, "m2")], now + 2 * MIN);
    assert_eq!(agent(&office, "a").activity, Activity::Thinking);
    assert_eq!(agent(&env.office(now + 2 * MIN), "a").activity, Activity::Thinking);
}
