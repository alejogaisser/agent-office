# Lessons learned

- 2026-11-27: Main's Waiting-to-Sleeping switch at 300 s erases any state derived from `Activity`, so long-lived states such as waits need their own field. Source: S1 planning, where «Terminó» would have expired after 5 min.
- 2026-11-27: `Office::next_deadline_ms` must never return a deadline that has already passed (filter with `last_now`), or the worker spins every 1 ms. Source: S1 background-subagent settle deadline.
- 2026-11-27: HTML views rebuilt on every delta (`replaceChildren`) drop keyboard focus, so each redraw must restore focus by `data-id`. Source: S1 fix cycle 1, AC80 (the sidebar lost focus every 1.5 s).
- 2026-11-27: A simulator scenario that exits deletes its registry file and closes the session in the same delta as its last write, so checks that look at the final state need `--hold` (or a separate process per session to kill on purpose). Source: S1 fix cycle 1, AC81 (`basic` closed the session at the end of the turn); applied in S2 to AC6 with a child process for C.
