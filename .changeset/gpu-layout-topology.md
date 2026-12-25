---
"@mapequation/d3gl": patch
---

GPU layout: each solver pass is given its segments once, when it is built, instead of on every tick. The nested layout's link data is now prepared in the layout worker instead of on the main thread, so starting it blocks the page for less time on large networks. The layout's result is unchanged.
