# 0065. Eight frames per second at rest
- Date: 2026-12-28
- Status: accepted (Alejo, 2026-12-28: "Si a todo", to the lighter smoothing and 10 frames per second at rest; 2026-12-29, "a.", to 8 instead of 10); amends 0032
- Decision: at rest the world draws 8 frames per second, not 12. Rest is what 0032 says, unchanged: 15 s without input nor events, no camera, trip, building work, event or automatic turn. Somebody walking is movement: with one character of the scene walking, and «Personajes» on, it stays at 12. `ambientFps` under 8 is still the limit of the person, and 0 is still.
- Decision: the phase of the world goes in steps of 1/8 s at rest and of 1/12 s otherwise, so every frame of the rest is one step and all the steps are the same. Drawing a phase of 12 eight times would make steps of one and of two. `phaseAt` never gives a phase before the one on screen, and `nextStep` finds the next step from either pace: going in or out of the rest, one step can be shorter, none is longer and none goes back.
- Decision: the shaders that rounded the time to 1/12 s (water, clouds, amethyst, work cube) round it to 1/24 s, which holds the steps of both paces. For a phase of 12 they get the same numbers as before.
- Reason: it is the part of the energy the world spends when nobody is doing anything. With 10 the rest was on the edge of the limit of the plan (1.7 times the graphics work of `main`): 1.48 with 25 islands and 1.39 to 1.87 with 8. With 8 frames it was 1.22 with 25 islands; with 8 islands it was not measured.
- Consequences: whatever asks for a frame at rest (a click, a drag, who speaks, an arrival) has it at the next refresh, not at the next step.
- Consequences: with an agent walking at its island the rest does not get cheaper. The flicker of the lanterns changes 6 times per second and at 8 frames holds each value 2, 1 and 1 frames; it is random, so it was left as it is.
- Consequences: it does not depend on 0064, and its commit can be taken out alone.
