---
"@mapequation/d3gl": patch
---

`parseNetwork` and `detectFormat` pick the format from the text, as Infomap does, and no longer from the filename (#407). Text with a `*Vertices`, `*Arcs`, `*Edges`, `*Links`, `*Arcslist`, `*Edgeslist` or `*States` heading is Pajek, also in a `.txt` file; anything else is an edge list, also in a `.net` file, which used to give an empty network. `parsePajek` now reads `*Links` as links and reports them as undirected, as Infomap does without `--directed`. Lines before the first heading are links too, as in Infomap; `parsePajek` used to skip them, and now throws, naming the line, if one is not a link. The `filename` argument of both functions stays in the signature but is ignored. A heading counts only as a whole word, so `*Vertices3` is no longer read as `*Vertices`.
