---
"@mapequation/d3gl": patch
---

A network node or module gives the same hit on Canvas and SVG as on WebGL (#332). The `datum` of `pick()`, of the `on("hover" | "click")` and `on("select")` hits and of `selection()` is now a `NetworkHit` (`aggregate`, `count`, `path`, …) on every backend; on Canvas and SVG it was the bare node id. A selected module keeps its datum there when it is panned out of view, a selected physical node of a state network's `both` view lists its state nodes in `members()`, and a tooltip on an open module's ring sees `open: true`. A custom draw function passed to `highlight("nodes", …)` on Canvas and SVG gets the `NetworkHit` too, instead of the id. On every backend a selected id that the drawn graph no longer holds, such as a module's after `lod(false)`, has a `null` datum in `selection()`; on WebGL reading it could throw. Dragging a selection that holds such an id moves the nodes that are drawn; with LOD on it could hang the page on Canvas and SVG.
