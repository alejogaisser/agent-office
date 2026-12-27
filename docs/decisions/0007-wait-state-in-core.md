# 0007. Wait state as a core session field, with precedence Pregunta > Terminó > Permiso
- Date: 2026-11-27
- Status: accepted
- Decision: `office-core` derives `SessionView.wait: Option<WaitInfo {reason, since}>` and sends it in `Snapshot` and `Delta`. The reasons are checked in this order:
  1. question: Main has a pending `AskUserQuestion`;
  2. finished: Main's turn ended and no subagent is working, with a 15 s settle for background subagents;
  3. permission: the registry says `waiting` while Main is mid-turn.

  `SessionStatus::Waiting` holds only when `wait` is set. The wait does not depend on `Activity`, so it outlives the switch to Sleeping at 300 s. The UI shows it as the «Te esperan» panel, an HTML marker over the boss office and sidebar text, all refreshed by a 1 Hz clock that updates only the DOM.
- Amended 2026-12-27: a turn that was cut did not finish. After «[Request interrupted by user…]», or a usage limit in place of an answer, Main is at rest (`Sleeping`, like a cut turn of Antigravity): the session is idle, can be dismissed and says no «Terminó». A subagent still at work keeps it working. A service error that Claude retries is not a cut, and `/model` still counts as a request.
- Reason: This follows ADR 0003, keeps relying on transcripts first (ADR 0002 and R3), and lets S2, S3 and S8 reuse a single contract. Verified in S1 (AC1–AC5, AC76–AC85), with tests in `crates/office-core/tests/waiting.rs` and the tester's `crates/office-core/tests/qa_s1.rs` (7 tests). Left for later: the marker partly covers the boss's speech bubble.
