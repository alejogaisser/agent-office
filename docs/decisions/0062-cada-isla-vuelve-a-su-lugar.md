# 0062. An island always goes back to its place
- Date: 2026-12-28
- Status: accepted (Alejo, 2026-12-28), with the limits of `df56ed1`; completes how 0057 chooses the places
- Decision: the place of an island depends on who came before it, in the order of the world (`startedAt`, then id), and on nothing that comes later. Coming back to a session, opening the app again, an agent that leaves and is back or one that arrives while another session is in sight move nobody.
- Decision: the hubs that are not there yet count as if they were, one per free direction, each on its exact place: with its gap, its bridge and what it hides. Before, an approximate spot was kept free, and when the hubs came first, on coming back, an island next to that spot went elsewhere.
- Decision: what a place hides is counted only against the islands that came before and the hubs. The room and the bridges are still checked against everybody.
- Decision: a place a bit further on the same heading is one more place to compare, not one to fall back on when the first is taken: a later island in the way of a place nobody chose does not change the choice.
- Decision: the prices are set again for this: a degree around the hub is worth 5.5 blocks (2.5 before), hiding a whole island 700 (500) and the frame reaches 130 from its middle (140). The gaps, the rings and the limits of the tests are the same.
- Reason: on coming back without changes 94 of 835 islands (60 random sessions) moved, 101 blocks on average, and before the refactor none did.
- Consequences: `layout.return` goes over 360 worlds, also with grandchildren, with teams without a direction and with a relay. When an island is really missing, 278 of 3035 move on coming back (310 before the refactor). Only with two teams without a direction is it a bit more: 413 moves against 403. An agent that hangs from another one goes to its branch, as before, and that jump is longer: 467 blocks on average, and it was 337.
