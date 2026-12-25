---
"@mapequation/d3gl": patch
---

`network()`: after a nested layout computed on the worker has settled, `style()` and `lod()` now redraw the aggregates of `lod({ source: "structure" })` with the new sizes and colours. They kept their old look until the next layout.
