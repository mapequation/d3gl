---
"@mapequation/d3gl": patch
---

A network drawn on WebGL with LOD off now sends only the node positions to the GPU while a layout runs or a node is dragged: node radii and fill colours are sent once per `style()` call. A layout frame uploads 8 bytes per node instead of 16. If you pass your own `Float32Array` as `nodeRadius` and change its values in place, pass it to `style()` again to draw the new radii.
