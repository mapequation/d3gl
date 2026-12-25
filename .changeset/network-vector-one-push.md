---
"@mapequation/d3gl": patch
---

A Canvas or SVG network redraws faster when its data, layout, style or level of detail changes, including on every frame of a streamed layout (#360). The engine handed the backend all layers and repainted them once per layer; it now does both once per redraw. At 20,000 nodes and 40,000 links in full detail, a layout frame dropped from about 450 to 105 ms on Canvas and from about 1,000 to 185 ms on SVG. What is drawn is unchanged.
