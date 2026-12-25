---
"@mapequation/d3gl": patch
---

Zooming and panning a large `network()` with level of detail on stays fast while nodes are selected (#540). With 1M nodes drawn, a frame with a selection took about 6 times as long as one without; it now takes about 1.2 times as long. The highlight looks the same.
