---
"@mapequation/d3gl": patch
---

A Canvas or SVG network redraws faster when its data, layout, style or level of detail changes, including on every frame of a streamed layout (#360). The engine handed the backend all layers and repainted them once per layer; it now does both once per redraw. At 20,000 nodes and 40,000 links in full detail, a layout frame dropped from about 450 to 105 ms on Canvas and from about 1,000 to 185 ms on SVG. A redraw also needs less memory: its highest point fell from 107 to 92 MB on Canvas and from 111 to 95 MB on SVG. What is drawn is unchanged.

A Canvas or SVG network in full detail now captures its link colours once per `style()` or `data()` call, as WebGL and the level-of-detail view already did (#366). A `linkStroke` function is called once per distinct weight instead of once per link on every redraw, which makes a redraw with a d3 colour scale about 10% faster on Canvas. The function must now return a colour that can be parsed, as on WebGL: any other string draws a black link, where Canvas and SVG in full detail drew no link for `""` and threw an error for `"none"` or a misspelt colour. Return `"transparent"` to hide a link.
