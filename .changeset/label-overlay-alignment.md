---
"@mapequation/d3gl": patch
---

Labels now sit in the same place on WebGL, Canvas and SVG, and in every export. On the WebGL screen, with the default font, network labels were 0.5 to 2 px too low, and plot and map labels up to 1 px too high. On SVG and in `toSVG()`, labels were 1 px too low with the default font, and up to 2 px with others. Labels on the WebGL screen also move smoothly while you pan and zoom, instead of in whole-pixel steps sideways. Plot and map labels at the top or bottom edge of the chart are now shown as long as their centre is inside it, as network labels already were.

The WebGL overlay now places its label elements with the CSS `translate` property instead of `left` and `top`, so a `translate` in your label class no longer has an effect. A `transform` in it works as before. If your own CSS wraps overlay labels over several lines, the first line is now the one centred on the anchor, as it already was for horizontal plot and map labels; network labels and turned labels centred the whole block.

Switching a network from WebGL to Canvas or SVG with `setBackend()` while a trimmed label is shown in full on hover no longer leaves that label behind on top of the new backend.
