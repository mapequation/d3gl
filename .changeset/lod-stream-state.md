---
"@mapequation/d3gl": patch
---

`network()`: two fixes to level of detail (`lod()`) around layouts computed on the worker or the GPU.

- After a layout computed on the worker has settled, `style()` and `lod()` now redraw the aggregates of `lod({ source: "structure" })` with the new sizes and colours, for a nested layout and when level of detail was turned on after the layout settled. They kept their old look until the next layout. In the second case, what is drawn now also moves to where the nodes came to rest after a drag.
- Dragging a node with a module tree is smoother on the `"worker"` and `"gpu"` backends. While the layout reflows around the dragged node, the modules the view had opened stay open, and which modules have room to open is worked out once, when the nodes come to rest, instead of on every frame. The `"force"` backend already did this.
