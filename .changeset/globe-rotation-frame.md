---
"@mapequation/d3gl": patch
---

Rotating or wheel-zooming a globe re-projects the visible layers once per animation frame, however many pointer or wheel events arrive in it (#290), and a map with several layers uploads and paints once per frame instead of once per layer. `onRotate` is now called once per drawn frame, with the rotation drawn, instead of once per pointer move. Releasing the pointer still draws the last rotation at once, with the `hideOnInteraction` layers back, and so does `disableInteraction()` in the middle of a drag.
