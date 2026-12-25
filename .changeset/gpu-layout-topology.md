---
"@mapequation/d3gl": patch
---

GPU layout: each solver pass is given its segments once, when it is built, instead of on every tick. The layout's result is unchanged.
