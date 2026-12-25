---
"@mapequation/d3gl": patch
---

A Canvas or SVG network redraws faster when its data, layout, style or level of detail changes, including on every frame of a streamed layout (#360). The engine handed the backend all layers and repainted them once per layer; it now does both once per redraw. At 20,000 nodes and 40,000 links in full detail, a layout frame dropped from about 450 to 105 ms on Canvas and from about 1,000 to 185 ms on SVG. What is drawn is unchanged.

A Canvas or SVG network in full detail now captures its link colours once per `style()` or `data()` call, as WebGL and the level-of-detail view already did (#366). A `linkStroke` function is called once per distinct weight instead of once per link on every redraw, which makes a redraw with a d3 colour scale about 10% faster on Canvas.
