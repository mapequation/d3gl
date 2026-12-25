---
"@mapequation/d3gl": patch
---

With `lod()` on, the network's `"worker"` layout hands its LOD tree to the page without copying it. On a graph of 1 million nodes and 4.6 million edges this removes a pause of about 0.2 s on the page's main thread, and the layout worker no longer keeps a second copy of the tree's links.
