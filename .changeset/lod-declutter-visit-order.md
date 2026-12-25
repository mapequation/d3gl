---
"@mapequation/d3gl": patch
---

Networks with LOD on hide overlapping glyphs faster when very many are in view: the step takes about 30% less time at a million glyphs, and keeps the same glyphs. Views with fewer glyphs gain little.

With LOD on a module or coarsening tree, zoomed-in views also gather the links between their glyphs 5-10% faster when many links lead out of view, and draw the same links. The spatial LOD tree and views with every node on screen gain nothing.
