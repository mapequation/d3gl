---
"@mapequation/d3gl": patch
---

Networks with LOD on hide overlapping glyphs faster when very many are in view: the step takes about 30% less time at a million glyphs, and keeps the same glyphs. Views with fewer glyphs gain little.
