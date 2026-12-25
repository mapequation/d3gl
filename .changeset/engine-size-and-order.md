---
"@mapequation/d3gl": patch
---

Resizing a chart while its WebGL backend is still starting now takes effect (#307). A `setSize()` call, or a resize of the container, before `whenReady()` or during the `"auto"` upgrade used to leave the WebGL canvas at its original size.
