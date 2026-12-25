---
"@mapequation/d3gl": patch
---

GPU layout: each solver pass is given its segments once, when it is built, instead of on every tick. The nested layout's link data is now prepared in the layout worker instead of on the main thread, and the flat layout uses the link data the graph already holds instead of building it again, so starting either blocks the page for less time on large networks. The nested layout also frees its prepared data once it is on the GPU, instead of keeping it until the next layout. The layout's result is unchanged.
