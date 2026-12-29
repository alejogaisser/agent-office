# 0066. The camera, the panels that open over the world and the islands out of sight
- Date: 2026-12-29
- Status: proposed by the second stage of T2 (AC9, AC30 and AC31 of `docs/plan/refactor-islas.md`, approved by Alejo). He has not seen it. Completes 0044, 0058 and 0063
- Decision: the overview is framed around the notices of the edge as they are with nothing open. The page tells where that is, by laying them out for a moment as if the card, the history and the lists were closed (`data-rest`), without drawing it. So Home ends in the same place whatever is open.
- Decision: while a card or the history is open, who speaks does not move the overview. When it closes nothing moves either: the camera follows again from the next one who speaks. An island that comes or goes frames it again with the history open, and not with a card.
- Decision: a frame that nobody asked for keeps looking where it looked when moving would show less than a tenth of an island more, and no island much more. Home always chooses from nothing, so it does not depend on the way there.
