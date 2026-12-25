---
"@mapequation/d3gl": patch
---

Labels on the WebGL screen now sit exactly where Canvas, SVG and every export draw them. With the default font, network labels were 0.5 to 2 px too low, and plot and map labels up to 1 px too high. Labels also move smoothly while you pan and zoom, instead of in whole-pixel steps sideways. Plot and map labels at the top or bottom edge of the chart are now shown as long as their centre is inside it, as network labels already were.

Switching a network from WebGL to Canvas or SVG with `setBackend()` while a trimmed label is shown in full on hover no longer leaves that label behind on top of the new backend.
