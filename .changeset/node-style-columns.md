---
"@mapequation/d3gl": patch
---

A network drawn on WebGL with LOD off now sends only the node positions to the GPU while a layout runs or a node is dragged: node radii and fill colours are sent once per `style()` call. A layout frame uploads 8 bytes per node instead of 16.

On every backend, d3gl now copies a `Float32Array` you pass as `nodeRadius` when it resolves the style (4 bytes per node). If you change its values in place, call `style()` again to draw the new radii; a layout frame no longer picks them up.
