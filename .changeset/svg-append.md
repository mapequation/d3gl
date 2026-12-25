---
"@mapequation/d3gl": patch
---

On the SVG backend, `append()` now adds only the new shapes to the page instead of writing the whole drawing again. The shapes already drawn keep their DOM nodes, and the cost follows the size of the batch, not of the layer: appending 1,000 points to a layer of 60,000 went from about 117 ms to 3 ms. The markup of a screen-size layer now always holds its two groups, even when one of them is empty.
