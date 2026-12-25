---
"@mapequation/d3gl": patch
---

Resizing a chart while its WebGL backend is still starting now takes effect (#307). A `setSize()` call, or a resize of the container, before `whenReady()` or during the `"auto"` upgrade used to leave the WebGL canvas at its original size.

Selection and hover rings stay on top on WebGL (#452). In a network, switching `lod()` on or off after the first draw used to put the rings under the links. In a plot with several decluttered `points()` layers, a layer added while a ring was showing covered the ring.
