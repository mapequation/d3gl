# LOG.md — d3gl gotchas, post-mortems and the perf-guard coverage map

Area-specific knowledge earned the hard way. Agents do not load this file: read only the section for
the code you are changing (`grep -n '^## ' LOG.md`). Source comments cite its sections by title.

- The rules every task needs: `CLAUDE.md`.
- The coordinator's lifecycle (issue, worktree, PR, merge, release): `docs/agents/workflow.md`.
- The per-frame rule and how to write perf guards: `docs/agents/performance.md`.

When something will bite again in one area, add or update its section here: title it by the rule, not
the incident, and cite the issue.

## GeoJSON winding (READ THIS before generating polygons)

`geoPath` fills polygons **on the sphere**, so a ring's orientation selects which
region it encloses. **Wind exterior rings CLOCKWISE in `[lon, lat]`** (latitude up
— i.e. *negative* signed area by the shoelace formula). Reference rings that are
correct: `makeCells`, `makeDemoPolygon`, `randomRangeRing`
(`website/src/examples/shared/geo-data.ts`).

- A ring wound **counter-clockwise** is treated as its **complement** (the whole
  sphere minus the region) and projects to a giant, map-covering polygon.
- **Symptom:** a polygon (or every polygon) renders as one solid fill covering the
  entire map. **Fix:** reverse the ring / negate the angle so it's clockwise.
- **Holes** (interior rings) take the **opposite** winding to their exterior.
- When generating rings parametrically from an angle, use a **negative** angle step
  (`-θ`) so vertices go clockwise in `[lon, lat]`.

This has bitten us repeatedly. The rule lives here, in
`packages/d3gl/src/geo/project.ts` (`featureGroup`), and
`packages/d3gl/src/geo/geo-layer.ts` (`geoLayer`).

### Winding is DATA, not decoration: it decides solid vs hole (#73)

Canvas (`ctx.fill()`) and SVG (`fill-rule: nonzero`) resolve a drawable's subpaths with the
**nonzero winding rule** natively. WebGL cannot — `PathRecorder` hands `groupRings`
(`core/rings.ts`) a flat list of rings with no outer/hole marking, and earcut needs
`{ outer, holes }`. So **`groupRings` reimplements nonzero**: for each ring it sums the
directions of the rings enclosing it, and the ring is an outer where the fill turns on
(outside 0, inside ≠ 0), a hole where it turns off, dropped where neither. Consequences:

- Nesting works at **any depth** — land ▸ lake ▸ island ▸ pond — because the convention makes
  winding alternate with depth. It used to be single-level, so an island in a lake became a
  second hole of the land: the island vanished and earcut, handed two overlapping holes,
  dropped geometry outright (6.2% of the harness frame diverged from Canvas).
- **Do not "fix" a classifier bug by switching to even-odd / by depth parity.** Even-odd
  agrees with nonzero only while the data alternates; where it doesn't (two nested rings wound
  the same way) even-odd invents a hole that Canvas and SVG do not draw, i.e. it *creates* a
  backend divergence. Nonzero is the reference because it is what the other two backends run.
- The same classification drives **hit-testing** (`HitIndex` in `core/hit-test.ts` calls
  `groupRings`), so a fill bug here is also a picking bug — an island in a lake is unclickable.
- Guards: `core/__tests__/rings.test.ts` (classification + tessellated area),
  `geo/__tests__/project.test.ts` (through the real `geoPath` projection),
  `core/__tests__/hit-test.test.ts`, and the `nestedRingShapes` case in
  `map/backend-equivalence.browser.test.ts` (three-way pixel diff).

## Test infrastructure

- **Browser tests** (`*.browser.test.ts`): run with `pnpm --filter @mapequation/d3gl
  test:browser` (headless Chromium via `@vitest/browser-playwright`; pass a
  package-relative path to target one file). They run reliably and are part of TDD —
  a wall-clock watchdog (`packages/d3gl/scripts/run-browser-tests.mjs`) turns any
  rare connect/teardown stall into a fast failure instead of an infinite hang. CI
  does not run the full browser suite (node only) — only the browser perf tier (`docs/agents/performance.md`).
- **Failure screenshots are off** (`browser.screenshotFailures: false`, #480). The guards draw without
  waiting for the GPU, so under SwiftShader a heavy guard can have minutes of queued draws pending when an
  assertion fails, and a screenshot waits for all of them: a failing guard sat silent until the watchdog
  killed it (the GPU process at ~700% CPU, the page idle), where its passing run takes seconds. Don't turn
  them back on for a run to "see" a failure. vitest's CLI ignores `--browser.screenshotFailures` (it is not a
  CLI option), so a flag cannot do it either: only the config can.
- **A `vi.mock` in a browser test also reaches every Web Worker the test spawns, and kills it** (#377, #428):
  vitest serves the worker the mock proxy, which throws there (`getFactoryModule` of undefined), so the
  worker never loads and the engine silently takes its main-thread fallback — the test then measures the
  fallback, not the worker path. Never mock a module a worker imports (`layout-worker.ts` and everything it
  pulls in). Two ways to count main-thread calls anyway: split the counted function out of what the worker
  imports (#428: the layout worker builds module trees from `module-topology.js`, so
  `network-hierarchy.browser.test.ts` can mock `buildModuleLODTree` in `modules.js`), or run the worker's
  real code in-process on a timer (#377: `gpu/__tests__/_in-process-lod-worker.ts`) and keep every test that
  needs the real worker in a mock-free file.
- **A `MutationObserver` count needs `takeRecords()` before `disconnect()`** (#519): records are delivered
  in a microtask, so a guard that mutates, then disconnects synchronously, drops every pending record and
  counts 0. The SVG leg of `network-labels-hover-vector-perf` asserted on such a count and passed vacuously
  until #526. Read `observer.takeRecords()` (plus anything already delivered) after each step, and prove a
  count-based guard can fail by breaking the counted path once on purpose.
- **`data()` draws at once, with the style it finds** (#586): `rebuild()` is synchronous, so
  `.data(g).style({ … })` emits a full frame with the PREVIOUS (or default) style before the `style()` call
  emits again. A count or byte guard of the form "option X costs what Y costs" then counts the default's
  work in X's leg (#586's hidden-loop leg first saw one loop update and one loop layer). Set the style before
  `data()` in such a leg, or start counting after the chain.
## Perf-guard coverage map (#258 — check here before claiming a cell is covered)

Which guard covers which cell of the per-frame rule (`docs/agents/performance.md`). **A cell that runs but asserts nothing is not covered** — that
was the #258 finding: 6 of the node benches printed numbers at `PERF_N` and gated on nothing but the
per-file timeout. Every at-scale leg below now asserts. When you add a guard, add its row.

| path | backend | guard | always-on | at-scale (CI `perf`, `PERF_N`) |
|---|---|---|---|---|
| plot points, full detail | Canvas | `canvas/__tests__/canvas-zoom-sweep-perf.test.ts` | 100k | `BENCH_CANVAS_SWEEP` |
| plot points, retained DOM | SVG | `svg/__tests__/svg-zoom-sweep-perf.test.ts` | 100k | `BENCH_SVG_SWEEP` |
| geo polygons + clip | Canvas | `geo/__tests__/geo-zoom-sweep-perf.test.ts` | 50k cells | `BENCH_GEO_SWEEP` |
| geoMap append | — | `map/__tests__/append-scaling-perf.test.ts` | O(new) delta | — |
| layer push, Scene seam | — | `core/__tests__/vector-view-perf.test.ts` | 1M, ×20 pushes | — |
| plot declutter `select()` | — | `map/__tests__/points-lane-scratch-perf.test.ts` | 1M | — |
| plot points lane sweep | — | `map/__tests__/points-lane-perf.bench.test.ts` | — | `BENCH_POINTS` |
| hover pick (interaction) | — | `core/__tests__/hit-test-grid-perf.test.ts` | 1M, world+screen | `BENCH_HIT` (`core/hit-test.bench.test.ts`) |
| network LOD cut + declutter | — | `network/__tests__/frontier-perf.test.ts` | 100k, **all-leaves frontier** | `BENCH_FRONTIER` |
| network LOD super-edges | — | `network/__tests__/super-edges-perf.test.ts` | 100k + all-leaves; **ragged** module tree 100k (sweep + mixed-level + all-leaves, #325); **Map-free scratch** (#364) on the ragged tree: zero `Map`/`Set` writes over sweep + mixed + all-leaves (line and half-arrow, cross-level on/off), memo identity, element-identical to the Map-based gather (`super-edges-map-reference.ts`; equivalence also in `super-edges-memo.test.ts`, `super-edges-depth.test.ts`), claims non-vacuous; zero `Map`/`Set` writes with anchoring (#329) and claims in `super-edges-memo.test.ts` | `BENCH_SUPER_EDGES` (+ all-leaves; ragged leg too; #364 vs the Map gather, interleaved: ≤ 1× sweep, ≤ 0.75× mixed + all-leaves, transient heap ≤ 4 B/pair (sampling profiler, colours through the engine's memo `resolveLinkColorOf`) under `PERF_ASSERT`) |
| network LOD **spatial source** (#343): cut (culled roots recorded) + declutter + lazy leaf-run super-edges, on a web-like graph whose communities the layout spreads — streamed (row memo cold per frame), zoom (memo warm), all-leaves frontier, reductions off (every edge drawn), drag; no super-edge CSR, held view = 0 rows rebuilt / 0 incidences walked / 0 leaves labelled, byte-identical; at most one walk per graph incidence per frame (`visits ≤ incidences` — the streamed/zoom legs are O(edges under the kept glyphs) by design, which is why their ceilings keep a per-100k term); gather scratch never reallocated once warm; screen-bounded streamed frontier. **streamed-rows** (#433): the streamed sweep on trees carrying the super-edge rows a worker built for the glyphs each frame's view keeps (`lazySuperEdges` takes them) — 0 rows computed and 0 incidences walked per frame, the lazy gather's pairs and flows, row entries read ≤ 2× the lazy gather's row entries + the kept leaves' own edges (bounded by what the kept glyphs link to, not by the edges under them); **streamed-gesture**: a pan + zoom with each tree's rows one view behind — the same edges, never more incidences walked than the lazy gather at that cut; the worker's **rows-build** has its own ceiling. **mixed-pan / mixed-pan-leaf** (#447, #463), lines and half-arrows: 1-px pans of a large mixed view (a seed disc of overlapping glyphs, about half the kept glyphs leaves, linked to each other), without and with the engine's leaf links (the gather lists the links between two kept leaves as it reads their rows): a kept leaf's row comes from the memo — 0 rebuilt on a held view (`leafRows`), at most 1% of the kept glyphs per pan — and under `PERF_ASSERT` the leaf-links pan stays within 1.5× + 5 ms of the same pan without them (it was ~2× when every kept leaf's row was rebuilt per frame). Equivalence with the lazy gather over views, declutter, cross-fade, link styles, a moved view, a coarser cut (every row taken) and an opened one (the rows naming it rebuilt, then held) in `spatial-rows.test.ts`. The **force drag through the real trigger** (0 tree builds / 0 style passes per drag frame, 1 rebuild after the cool-down) lives in `network-spatial-lod.browser.test.ts`; the **worker stream through the real trigger** (every streamed repaint with the worker's tree: 0 incidences walked, 0 rows computed, 0 main-thread row builds, with the camera following the fit — also with the live positions moved on from the drawn tree's before each repaint, as in shared mode, where the engine frames the box the rows were cut at) in `network-spatial-lod-stream-perf.browser.test.ts` (browser tier, `PERF_BROWSER_N` max 50k); the worker's back-pressure (nothing posted — no frame, no `done` — while `MAX_OUTSTANDING` trees are out; positions always travel with their tree) in `worker-layout.browser.test.ts`; and the GPU relay's in `gpu-lod-spatial-perf.browser.test.ts`; the transition in the row below | — | `network/__tests__/spatial-lod-perf.test.ts` | 100k | `BENCH_SPATIAL_LOD` (all legs at `_NODES`, constant + per-100k ceilings under `PERF_ASSERT`) |
| network LOD **crowding pass** (#426): each aggregate's clear zoom (the overlap-aware cut) on spatial (sparse, hubs), coarsening and 50-member module trees, and on **wide** modules — one flat module of every leaf and 10k-member tiles on a packed lattice, sub-pixel glyphs so every member pair is computed — in `screen` **and** `world` size modes; the reductions-ON zoom sweep with the crowding (cut + declutter) in both modes; the worker's settled spatial frame (a streamed frame carries no crowding: the cut uses the footprint rule while a layout runs). Signatures: scratch never reallocated once warm, one call = one pass, no NaN, not vacuous, ≤ 40 node pairs examined per member on the wide modules (`lodCrowdingPairs`; a one-axis sweep examined 100-500), no drawn aggregate whose members clear at its zoom. Exactness against brute force and the pairs-per-member bound also in `lod-overlap-cut.test.ts`; the engine triggers (0 passes per streamed, drag or transition frame, 1 at the settle or a `stopLayout()`) in `network-overlap-cut.browser.test.ts`, `network-spatial-lod.browser.test.ts` and `network-transition-perf.browser.test.ts`. The frontier the rule opens is not screen-bounded (members of different aggregates may overlap): the all-leaves rows above cover it | — | `network/__tests__/lod-crowding-perf.test.ts` | 100k | `BENCH_LOD_CROWDING` (all legs at `_NODES` and at each of `_SPACINGS`, default 1 and 3, constant + per-100k ceilings under `PERF_ASSERT`) |
| network LOD **a layout that settles spread out, all leaves kept** (#426): a worker layout of the evenly spaced seed disc with `iterations: 0` (the disc is the settled layout) and the spatial source at a fit view. While a layout streams the cut uses the footprint rule alone (the crowding waits for the settle), so the disc's streamed seed frame aggregates; its settled frame (the worker's `done`, which carries the crowding) has no overlapping glyphs and opens every aggregate — at the N where that frontier peaks for the guard's 400×300 viewport (37.5k; the peak scales with the viewport's pixels: ~180k at 800×600, cliff at ~190k), `PERF_BROWSER_N` capped at 45k. Every engine rebuild is timed, the settle's included. Asserted: the frame draws ≥ 90% of the nodes and ≤ one leaf per viewport pixel, reads the worker's rows (0 incidences walked, 0 rows computed), and stays under a `c0 + c1·N` ceiling; the leaf links (#447) are drawn by edge id: one GPU instance per shown link per indexed layer, ≤ 24 B uploaded per instance, no style table built or uploaded on that frame or the pans after it (the tables are built on the lane's first emit). Its ratio to LOD off is **logged, not asserted**: 18-20 vs 1.5-2.1 ms at 37.5k (host load 35-45); what remains is the LOD path: the cut and declutter over every leaf, the gather of the links that touch an aggregate (which lists the leaf links in the same read of the kept leaves' rows), and the sort of that list into edge order | **WebGL** | `network/__tests__/network-spatial-lod-coldstart-perf.browser.test.ts` | 37.5k | `PERF_BROWSER_N` (max 45k) |
| network **half-arrow link style** (#449, #447): `noLodStyleCache` for directed half-arrows, the per-link style LOD off draws and an LOD view's leaf links draw from on their first frame, at **roadNet-CA scale** (1.97M nodes, 5.5M links, every link reciprocal). Asserted: fewer than one `Map` call per thousand links (the reciprocal pairing is `reciprocalEdges`: two counting sorts, not a `Map` keyed by `s·n + t`, whose boxed keys took 4.1 s of an 8 s first frame in the Navigator) and the whole pass under 1.5 s (0.14 s measured; 7.6 s with the Map). Equivalence to the Map (parallel links, self-loops, none) in `graph.test.ts` | — | `network/__tests__/half-arrow-style-perf.test.ts` | 1.97M nodes / 5.5M links | — |
| network LOD module boundaries (#329): cut collection + rings + anchored module links; per-module fill/flow rings (#471); **ring picking** (#476): a hover sweep across the rings a frame drew (the node lane's pick per pointer move: glyphs, then rings) | — | `network/__tests__/module-boundary-perf.test.ts` | 100k `.ftree`-shaped map: sweep on/off, every module open (declutter on **and** off), raw-network identity; #471: width table built once (one scale call per module), **zero** per frame, per-module vs constant rings on the sweep and every module open; #476: hover sweep on the zoom sweep and with every module open (declutter on **and** off): exactly one ring test per drawn ring per move that reaches the rings, none with the boundaries off, 0 B typed-array and < 4 B heap growth per move (whole-px pointer, `--expose-gc`), zero width-accessor calls | `BENCH_MODULE_BOUNDARY` (+ on/off and per-module/constant ratios, and #476's ring test per move `c0 + c1·rings` (80,945 rings at 1M: ~0.3 ms) under `PERF_ASSERT`) |
| network fill-by-metric + module flow borders (#445): per-cut frontier build | — | `network/__tests__/fill-by-metric-perf.test.ts` | 100k module map: **all-leaves** and bottom-module frontiers vs a constant-colour baseline; accessor counts at style time vs per frame | `BENCH_FILL_BY_METRIC` |
| network share-mode flow border (#510): per-cut frontier build (reductions ON) and the full-detail `nodeCircles` (OFF) | — | `network/__tests__/flow-border-share-perf.test.ts` | 100k module map: **all-leaves** and bottom-module frontiers and LOD off, share vs absolute mode (median frame, 2× + jitter); 0 style passes over the sweep, the tree's `borderFlow` reused by a repeated style pass, the drawn share = summed exit flow / summed flow | `BENCH_FLOW_BORDER_SHARE` (all legs at `_N`; ratios and a `350 ms/M` ceiling under `PERF_ASSERT`) |
| network node border with no colour (#506): the darkened ring in the per-frame glyph builds, `frontierCircles` (LOD) and `nodeCircles` (LOD-off position frame), vs an explicit-colour border | — | `network/__tests__/node-border-shade-perf.test.ts` | 100k module map: **all-leaves** and bottom-module frontiers + LOD off; ring bytes = the baseline's (8 B per glyph), ring colours = fill × `BORDER_DARKEN` in their own array; median frame ≤ 1.5× the baseline + 5 ms | `BENCH_NODE_BORDER_SHADE` (same signature; ratio + `c1·N` ceilings under `PERF_ASSERT`) |
| network LOD end-to-end | — | `network/__tests__/lod-perf.bench.test.ts` | — | `BENCH_LOD` |
| streamed LOD frame: super-edge colour memo + mixed-radius declutter (radius-class grid, single-grid fallback) + unchanged-style-column compare | — | `network/__tests__/lod-frame-waste-perf.test.ts` | 100k sweep + all-leaves frontier (colour calls ≪ drawn edges, exact bytes; probes/glyph); 200k dense mixed-radius screen (single-grid identity); 200k cap-dominated screen with a tiny glyph kept first (identity; cells/glyph, probes vs the single grid); 200k-edge full-detail colour pass (calls = distinct weights); 100k continuous flows past the memo's bound (interleaved min-of-9 ≤ 1.15× no memo under `PERF_ASSERT`); `StableColumns` unchanged emit at 100k super-edges (identity; ms ceiling under `PERF_ASSERT`) | `BENCH_LOD_FRAME_WASTE` (dense + cap-dominated declutter, sweep, `StableColumns`, full-detail colours, all at `_N`) |
| network no-LOD labels | — | `network/__tests__/label-candidates-perf.test.ts` | 100k | `BENCH_LABEL_CANDIDATES` |
| network selection dim | — | `network/__tests__/selection-dim-perf.test.ts` | 100k | — |
| node-drag (interaction) | — | `network/__tests__/lod-drag-incremental-perf.test.ts` | small | `BENCH_DRAG` |
| node-drag, main-thread `force` tick (one per frame over **all** nodes; LOD-independent) | — | `network/__tests__/force-drag-tick-perf.test.ts` | 100k nodes / 200k edges | `BENCH_FORCE_DRAG` |
| module-link springs (#455) in every flat force tick (a streamed layout's, a drag reheat's): `ModuleSpringForce.apply` alone, and the drag frame with vs without them | — | `network/__tests__/module-springs-perf.test.ts` | apply at 1M leaves / 111k modules / 444k links; drag frame ratio at 100k | `BENCH_MODULE_SPRINGS` (drag frame ratio + apply at `PERF_N` under `PERF_ASSERT`) |
| node-drag on a **nested** map: the re-solve tick (`NestedDrag`, one per frame; the dragged item's module and each one above it, all at the drag heat) — a leaf, a bottom-module and a top-module grab, and a leaf dragged out of its module, LOD geometry on **and** off: each moved leaf written once per tick, LOD tree nodes only with LOD on, the levels above respond; tick and grab ceilings | — | `network/__tests__/nested-drag-perf.test.ts` | 1M leaves (100 × 100 × 100) | `BENCH_NESTED_DRAG` (ceilings under `PERF_ASSERT`) |
| position transition frame (#328) | — | `network/__tests__/transition-perf.test.ts` | 100k, LOD on **and** off, vs a streamed layout frame | `BENCH_TRANSITION` |
| followed warm stream frame (#454): a transition retargeted to a newer frame every frame | — | same file, `followed` legs | 100k, LOD on **and** off, vs a streamed layout frame | `BENCH_TRANSITION` |
| streaming fit box, per streamed frame (#327) | — | `network/__tests__/fit-box-perf.test.ts` | 200k leaves (LOD-independent): clean disc in radial **and** shuffled order + 64 stragglers; exact, allocation-free | `BENCH_FIT_BOX` |
| both-view packing of state nodes in their physical node (#509, D2 area spiral; once per style or data change, not per frame): `packStateNodes` on 1–2 state nodes per physical node, Pareto-sized physical nodes up to 5,000, and one of 100k; flow-like radii 2–20. Signature: no overlapping pair, every state node enclosed (grid-checked on the float32 output); each physical node centred on its enclosing circle (Welzl up to 64 state nodes, Ritter beyond), so a pair's radius is the sum of its two. Measured at 1,008,000 state nodes, M1 Max under a load average of 14–100 (upper bounds): pairs ≈33 ms (≈23 ms with the closed-form pair), Pareto ≈195–280 ms (≈+28 % with the centring, interleaved A/B), one 100k ≈45–50 ms | — | `network/__tests__/both-layout.bench.test.ts` (unit tests: `both-layout.test.ts`, 100k in one physical node) | — | `BENCH_BOTH_PACK` (ceilings `PERF_BOTH_PACK_{PAIRS,PARETO,ONE}_MS` under `PERF_ASSERT`, c0 + c1·N) |
| network **self-link loops** (#505): LOD off — the loops' cached columns, rewritten in place per position frame (O(S + Σ degree of looped nodes)); LOD on — the kept leaves' loops listed per frame from the gather's kept stamp or a per-node loop slot (O(min(S, frontier))), then the m drawn written in O(m), their columns through `StableColumns`; a loop's angle (O(degree of its node)) is solved only when the engine's position version moved since it was last solved (stamped per loop in the full-detail cache), so a zoom frame does no degree work (a Canvas/SVG screen-mode zoom-end re-bake bumps the position version, so the drawn loops re-solve their angles once per gesture, never per frame), and a position frame pays O(Σ degree of the drawn loops' nodes). Asserted (counts): a graph without self-links runs no loop update, writes no loop instance and lists no loop, LOD off or on, on zoom and position frames; LOD off with S = N/10 self-links: a zoom frame does no loop work, creates/destroys no GPU buffer and uploads zero buffer bytes, a position frame writes exactly S; LOD on: every frame reads ≤ min(S, frontier) entries and writes ≤ that many loops; LOD on, a looped hub: the zoom sweep reads its neighbours at most once (one solve), however many frames draw its loop; with S self-links hidden (`selfLinks: false`, #586), LOD off and on: no loop work on any frame, fewer registration bytes than shown, and a position frame in as many draw calls as the graph without self-links; plus the full-detail static zoom ceiling. Sized by #557 (885 s → ≈17 s: under SwiftShader each drawn instance costs ≈10 µs per frame, so the 1M LOD-off legs took ≈6 min each): every assertion but the static ceiling is a count, so each case runs at the smallest size that keeps it non-vacuous (at 2k the ceiling is almost all its constant: the zero-upload count holds zoom-frame loop work instead) — LOD on needs S above every frontier of the sweep (asserted; the widest, at k = 1, is ≈4,100 at 640×400, independent of N) | **WebGL** | `network/__tests__/network-self-loops-perf.browser.test.ts` | LOD off 2k nodes (S = 200), LOD on 50k (S = 5k), hub of degree 1k, linear case 1k vs 2k (+ `self-loops.test.ts`: the count-based per-frame cache) | only on a hardware GPU: `PERF_REAL_GPU=1 PERF_BROWSER_N=1000000` runs 1M, S = 100k, hub 10⁵ (≈7 s on an M1 Max); under software GL no `PERF_BROWSER_N` resizes it, CI's 100k included |
| LOD super-edge **build** | — | `network/__tests__/super-edges-build.test.ts` | equivalence | `BENCH_SUPER_EDGES_BUILD` |
| retained memory | — | `core/point-memory.bench.test.ts` | — | `BENCH_MEM` |
| declutter allocation | — | `core/declutter-alloc.bench.test.ts` | — | — |
| plot lane, per-frame | **WebGL** | `map/plot-points-perf.browser.test.ts` | 5k | `PERF_BROWSER_N` |
| declutter flags upload | **WebGL** | `map/declutter-flags-perf.browser.test.ts` | 2k engine / 1M fn | `PERF_BROWSER_N` (max 2M) |
| hover overlay reuse | **WebGL** | `map/hover-overlay-perf.browser.test.ts` | 1000 glyphs / 125 hover changes | ✗ **deliberately unscaled** |
| hover overlay **slot** (#519): a hover change repaints only the highlight — zero `clearRect`, ≤ 8 `fill`+`stroke` per change (Canvas); scene groups untouched, ≤ 8 elements written per change (SVG); median ms per change | Canvas, SVG | `network/__tests__/network-hover-slot-perf.browser.test.ts` | 50k nodes + links, LOD off, 120 hover changes | `perfN` (max 200k) |
| instanced pie | **WebGL** | `webgl/__tests__/instanced-pie-perf.browser.test.ts` | 100k | `PERF_BROWSER_N` |
| instanced disc edges (#570): the coverage ramp and the half-device-px quad growth of plain discs, ringed discs and pie wedges, through a `setTransform` zoom sweep into a 4× MSAA canvas; no buffer created during the sweep everywhere; GPU ms per frame (synced by a one-pixel `readPixels`: on ANGLE/Metal `finish()` returns at once and the timer query reads 0) under `c0 + c1·N` only on a hardware GPU. Count-only at 2k under software GL (#557: a drawn instance costs ≈10 µs per frame there) | **WebGL** | `webgl/__tests__/instanced-disc-aa-perf.browser.test.ts` | 2k (count) | only on a hardware GPU: `PERF_REAL_GPU=1` runs 1M (max 2M) |
| GPU layout tick (+ #349 signatures: no draw of ≥ N vertices × instances into a 1×1 viewport, via any of the five WebGL2 draw calls; zero texture / framebuffer / buffer creation per tick); hub springs (#350): hub rows in web-NotreDame's shape, scaled with N (0.52% of rows, its five > 4096 hubs, chunk count K ≥ N/30), tick ≤ 2× a hub-free twin with the same edges, and exactly one extra draw (the chunk pass, K fragments) with no per-tick allocation; tile pyramid (#354): one scatter into the L0 atlas and one reduce per coarser level, each rasterising exactly its level's rectangle of the packed Podd / Peven textures (draws are attributed by texture identity, never by size: for N in (W² − W, W²], W a power of two, the slot atlas is W × W, the size of L0) | **WebGL** | `network/gpu/__tests__/gpu-frame-budget-perf.browser.test.ts` | 30k | `PERF_BROWSER_N` (max 200k) |
| GPU layout tick sliced into row bands (#352): 4 bands per tick bitwise equal to the unsliced tick (hub rows included), 12 scissored force draws, no allocation per band — on a flat **and** a `multilevel` solver (#353: every seeded run ticks the graph's level on the latter), whose graph-level ticks are also pinned bitwise equal to the flat solver's (pyramid with hub rows, and all-pairs) | **WebGL** | `network/gpu/__tests__/gpu-frame-budget-perf.browser.test.ts` | 30k | `PERF_BROWSER_N` (max 200k) |
| GPU module-link springs (#455): exactly `reduce levels + 4` extra draws per tick (never one per module or link), zero texture / framebuffer / buffer creation per tick; tick with vs without within 1.5× | **WebGL** | `network/gpu/__tests__/gpu-module-springs-perf.browser.test.ts` | 30k leaves / 13k links | `PERF_BROWSER_N` (max 200k) |
| GPU layout convergence stop (#376): exactly three 1×1 draws per tick — the pyramid root, the range query and the one-fragment stop latch — and the same draw list unarmed, on the tick the latch sets (armed past `MIN_SETTLE_TICKS`), and on a frozen tick after it; no allocation per tick with the stop armed or latched | **WebGL** | `network/gpu/__tests__/gpu-frame-budget-perf.browser.test.ts` | 30k | `PERF_BROWSER_N` (max 200k) |
| GPU layout work items (#402): every item submits exactly once, after its passes — P (its passes are its dependency chains: the reduction tree's levels + the range query, the latch, the L0 scatter + one reduce per coarser pyramid level, the hub chunks), each F_b and I (one pass each), an unsliced tick (3), each seed step and seed tick on a `multilevel` solver, and a readback copy (its reductions, latch and staging passes); no render pass that draws nothing (a clear is the first drawing pass's `clear`); a force band clears exactly its own rows (bitwise: its rows this tick's forces, the others the previous tick's) | **WebGL** | `network/gpu/__tests__/gpu-frame-budget-perf.browser.test.ts` (item spies: `_item-recorder.ts`) | 30k | `PERF_BROWSER_N` (max 200k) |
| GPU layout **streaming** through `network().layout({ backend: "gpu" })`, LOD off **and** on (#352): transport-only main thread per frame (p95 ceiling `c0 + c1·N`), encode median ≤ 2.5 ms; every streaming `readPixels` into a bound PBO; every `getBufferSubData` after a fence inserted after its copy was seen signalled; within a frame the harvest precedes every layout draw; exactly one fence per frame; no GPU object created per streamed frame (under LOD from the cut's first repaint; an instanced lane may grow, at least doubling); repaints ≥ 48 ms apart; `settled` after the final tick's harvest; ticks/s floored against the GPU-only rate; exactly one `device.submit()` per solver work item and per readback copy (#402). **Node drag** on the same engine (a real pointer drag of the settled layout, LOD off **and** on): the same transport bounds and GL signatures over the held and re-cool frames, no GPU object created, `setPinned` once per pointer move and held-position writes at most once per tick, each over the held set (O(held)), ticks and repaints while held | **WebGL** | `network/gpu/__tests__/_gpu-stream-harness.ts`, run as `gpu-stream-nolod-perf.browser.test.ts`, `gpu-stream-lod-perf.browser.test.ts` and `gpu-stream-seed-perf.browser.test.ts` (one file per reduction state and one for the seeded LOD run, each under the tier's 300 s per-file budget) | 100k | `PERF_BROWSER_N` (max 1M) |
| GPU layout **LOD while streaming** (#377): the LOD-on leg of the row above runs at a fit view (the whole equilibrium disc), draws the LOD worker's tree (`lodSource === "worker"`), and its main-thread ms per repaint (commit + repaint) stays within 1.5× + 2 ms of the **worker backend's** repaint on the same engine, graph and view, both from a disc cold start (a multilevel seed shares the LOD tree's hierarchy, so its frontier is a fraction of a cold start's: comparing it measures the seed). LOD lanes may grow their buffers on a few repaints after the tree arrives, never outside a repaint, never on most. The ratio is a loose bound (the GPU leg runs 60 ticks, the worker's 12, so their frontiers differ): it catches an order-of-magnitude regression, not a reintroduced 5-15 ms geometry pass, and the Navigator switch's gate (spec §12.3) reads the measured ratios in #377 (0.83 at 325k, 0.74 at 1M, 1.06 at 100k on an M1 Max). **Deterministic signatures** — the regression guards: `gpu-lod-mainthread.browser.test.ts`, zero main-thread `buildLODTree` / `computeLODGeometry` / `computeLODPositions` through `lod()` after a GPU layout, the streamed repaints, a node drag with its re-cool, and pan/zoom; `gpu-lod-relay.browser.test.ts`, the final frame of a run and of a re-cool is copied, refit and painted once (no repaint or refit after `settled`, no copy repeating the previous copy's ticks) | **WebGL** | `network/gpu/__tests__/_gpu-stream-harness.ts` (run by `gpu-stream-lod-perf.browser.test.ts`) + `gpu-lod-mainthread.browser.test.ts` + `gpu-lod-relay.browser.test.ts` | 100k / 6k / 4k | `PERF_BROWSER_N` (max 1M) / ✗ counts |
| GPU layout **LOD while streaming, spatial source** (#343 × #377): the relay's worker rebuilds the spatial tree per relayed frame (`lodFrameStep`); through `lod({ source: "spatial" }).layout({ backend: "gpu" })` at a fit view on a web-NotreDame-shaped graph (communities the layout spreads, 4.6 edges per node), disc start **and** seeded: **zero main-thread `mortonTopologyBuilds` and `lodStylePasses` on every streamed frame** (live counters a real worker never touches), the frontier the spatial one (lazy gather, the overlap rule's glyphs), commit p95 `c0 + c1·N`, T7's transport bounds, 0 incidences walked / 0 rows computed / 0 row builds on the main thread per repaint with the relay's tree (#433); and the **per-frame rule's baseline against the worker backend** on the same engine, graph and view over as many ticks: the same deterministic per-repaint work on both sides (0 tree builds, 0 style passes, 0 row builds, 0 incidences walked, 0 rows computed, the overlap rule's frontier (#426: no drawn aggregate whose members clear at its zoom, at most one leaf per viewport pixel; a cold disc start draws every leaf for its first frame), and on the worker leg the leaf links' signature (#447: one GPU instance per shown link per indexed layer, ≤ 24 B per instance, no style upload after the tables are built, no second walk of the kept leaves' rows to list them (the gather lists them: 0 entries read), nothing uploaded on a repaint that shows no leaf link)) **everywhere**, and commit + repaint within 1.5× + 2 ms of the worker backend's repaint **only on a hardware GPU** (`PERF_REAL_GPU=1`, the `__PERF_REAL_GPU__` define — for the hardware tier #392 — which also asserts the renderer is not software). On SwiftShader GL is CPU work competing with the relay's worker for the runner's cores: the same code read 1.3× locally and 3.6× on CI, so the ratio is logged there, not asserted (the user's decision on #425). `gpu-lod-relay.browser.test.ts` pins each repaint's tree bitwise against a main-thread build at its positions, no relay or repaint after `settled`, zero main-thread builds through a drag, its re-cool and pan/zoom, the selection remap, an edge-less graph and `style()` mid-run | **WebGL** | `network/gpu/__tests__/gpu-lod-spatial-perf.browser.test.ts` + `gpu-lod-relay.browser.test.ts` | 100k / 4k-8k | `PERF_BROWSER_N` (max 1M) / ✗ counts |
| GPU **multilevel seed** (#353) on one solver: a seed level's forces from identical positions equal the mass-weighted grid-pyramid reference (p99 ≤ 1e-4) and the CPU's exact mass-weighted forces on an all-pairs level, and on a hub-heavy Barnes-Hut level (#403: supernodes of thousands of nodes) within p99 0.1 of exact per finest node, with no slot's own mass in the cells it sits in; a hub-heavy graph's seed frame spans at most 1.1× its settled extent (the stragglers a fit then zooms in from); each Barnes-Hut seed level's tick (the mass-weighted tile traversal, supernodes of thousands of nodes) stays under the flat tick's ceiling at its slot count and under the graph's own tick + 10 ms, timed interleaved on a second solver, so a seed-only runaway the flat legs cannot see fails it; `setLevel` and a level's ticks create no texture, framebuffer or buffer (`beginSeed` sizes everything once) and start every slot at rest (Σ\|v\| = 0); a whole seed compiles no shader and links no program on a fresh device (the seed's programs are built with the solver); placing the levels without solves lands the nodes exactly where the plan does (prolongation, and a ragged module tree's leaf seed). Streamed, LOD off **and** on (T7: the LOD-on seeded leg is the Navigator's path — plan and tree from the relay's worker, adoption during the seed; the disc-start LOD-on leg keeps the like-for-like worker baseline): the seed's frames carry every transport bound and GL signature of the row above, the first frame harvested is the seed frame (tick 0), no seed work item creates a GPU object, `beginSeed` (the seed's one allocation, when the plan arrives, outside the frame loop) stays under a ceiling a program compile would trip, and every seed frame stays under a max transport ceiling. `gpu-stream.browser.test.ts` pins T10: no frame before the plan, pins held until the nodes are placed, a stop mid-seed deletes every fence, `iterations: 0` paints the seed once, a seed that cannot start runs cold from the disc and a seed step that throws settles (one warning each) | **WebGL** | `network/gpu/__tests__/gpu-multilevel-seed.browser.test.ts` + `gpu-frame-budget-perf.browser.test.ts` + `_gpu-stream-harness.ts` (run by `gpu-stream-nolod-perf.browser.test.ts` and `gpu-stream-seed-perf.browser.test.ts`) + `gpu-stream.browser.test.ts` | 18k (BH level) / 40k hub-heavy / 30k seed ticks / 1M module tree / 100k streamed | `PERF_BROWSER_N` (max 200k) on the seed ticks, (max 1M) on the streamed legs |
| GPU **nested** layout streaming through `network().data(g, { modules }).layout({ backend: "gpu", nested })` (`"auto"` resolves to the same run, #375), LOD off **and** on (#355): transport-only main thread per frame (p95 ceiling `c0 + c1·N`), encode median ≤ 2.5 ms; every streaming `readPixels` into a PBO, every harvest after its copy's fence signalled, each readback PBO written once and then read once per copy, one fence per frame, the harvest before the frame's layout draws, no GPU object created per streamed frame, no draw of ≥ N points into a 1×1 viewport, `settled` after the final stream tick's harvest; repaints ≥ 48 ms apart; stream ticks/s (LOD off) floored against the same solve's GPU-only rate; at most one `device.submit()` per work item and exactly one per readback copy (#402). Per solve tick: no allocation (ticks and readbacks), and a collision step draws exactly one count scatter and K round scatters per hash table (8 for the class cells, 12 for the sub-cells) of the binned slots; every item that encodes a pass submits once (the compact swap encodes none), a copy once, and no pass only clears (#402). A **module of very uneven child sizes** (#380, a Zipf module): the same transport bounds, signatures and throughput floor through the real trigger, a collision step's pair work within 3× of the collision plan's estimate with no slot on the exact fallback, and compact bands of equal estimated work | **WebGL** | `network/gpu/__tests__/_nested-perf.ts`, run as `gpu-nested-perf.browser.test.ts` (the Infomap-shaped stream, the per-tick signatures, the Zipf module's collision plan) and `gpu-nested-zipf-perf.browser.test.ts` (the Zipf module's stream; at CI's scale it takes about 185 s of the tier's 300 s per file on its own) | 20k leaves (Zipf: 20k children) | `PERF_BROWSER_N` (max 1M; Zipf max 60k, a known hole: at 100k children the Zipf stream leg alone takes 270 s on SwiftShader against the tier's 300 s per file, and its layout reaches the exact fallback, #380 D3) |
| GPU **nested** warm re-layout with a transition through `network().layout({ backend: "auto", nested: { warm: true }, transition })` (#375, #328; the re-clustering call), LOD off **and** on, against the worker's warm + transition run on the same engine and map: resolves to the GPU; exactly one copy, each readback PBO written once and then read once, after its fence signalled; one fence per solve frame; no GPU object created per solve frame; no draw of ≥ N points into a 1×1 viewport; transport-only main thread per frame (the streaming row's p95 ceiling), encode median ≤ 2.5 ms; every callback of each solve frame (p95) within that ceiling — the worker spends no main-thread frame on the solve, and the tween's frames are the same code on both paths (the transition row bounds them) | **WebGL** | `network/gpu/__tests__/_nested-perf.ts`, run as `gpu-nested-warm-perf.browser.test.ts` (a file of its own for the tier's 300 s per file) | 20k leaves | `PERF_BROWSER_N` (max 1M) |
| GPU **nested** solve under **interaction** through `layout({ backend: "auto", nested })` (#375): a real pointer drag of a leaf, then a `setTransform` zoom sweep, during the cold stream and during the warm solve before its transition, LOD off **and** on, against the same interaction during the worker's solve: the held leaves under the cursor after every frame, GPU harvests included; the transport's p95 ceiling and encode median; every harvest after its copy's fence, each readback PBO written once and then read once, one fence per solve frame, no GPU object created in a solve frame (the sweep's lane growth inside `setTransform` and a landed map's repaint are the draw path's, #395, reported apart); main-thread per-frame p95 below the worker run's plus the transport ceiling | **WebGL** | `network/gpu/__tests__/gpu-nested-interaction-perf.browser.test.ts` | 20k leaves | ✗ max 20k: a drag repaints every pointer move, and software GL paints a LOD-off frame of 100k leaves in seconds (one variant took 183 s at 100k, past the tier's per-file budget) |
| GPU layout **startup** (#385): `GpuForceLayout.programs` and `GpuNestedLayout.programs` (+ the probe's and the readback's) list exactly the programs a run links, as luma assembles them — flat exact / tiles, multilevel, weighted hub springs, many segments; nested three-level (tiles + exact loop), the collision grid's statistics passes, a hub row among a module's links — the springs' variant read from the graph's degrees, not its edges; with `KHR_parallel_shader_compile` (faked: the headless shell has none) every program is issued at once (the flat run inside `startGpuLayout`, the nested one once its prep is back), no link status is read before its completion, each poll frame asks at most one completion query per program and creates no GL object, nothing is built until all linked, a second layout on the device links nothing; a stop mid-compile frees every program, a render-backend swap mid-compile frees it and builds on the next device only, a lost context mid-compile continues on the worker with one warning, a failed link falls back with one warning (`["gpu", "worker"]`, where a start built at once reports only `"worker"`: `gpu-backend-integration.browser.test.ts`), a device whose probe failed before falls back at once (no program, no coarsening worker); a pin during the compile reaches the stream or the fallback; a coarsening worker that cannot start is reported only once the run goes ahead on the GPU; the LOD relay coarsens during the compile and hands its tree over only after the transport (`lod-relay.test.ts`: unarmed relay) | **WebGL** | `network/gpu/__tests__/gpu-startup.browser.test.ts` + `lod-relay.test.ts` + `hub-chunks.test.ts` + `device-caps.test.ts` | 400-5k nodes (flat) / 192-1,920 leaves (nested) | ✗ fixed (a program set does not scale with N) |
| GPU layout **startup at scale** (#385): through `network().layout({ backend: "gpu" })` and `network().data(g, { modules }).layout({ backend: "gpu", nested: true })`, LOD off **and** on, with the parallel compile held open (the extension faked): each animation frame of the compile asks at most one completion query per program the run compiles, reads no link or compile status and creates no GL object (texture, framebuffer, buffer, program, shader), so the poll is O(programs), not O(N); the poll's own ms per frame stays under a ceiling that does not scale with N; a `setTransform` zoom sweep during the compile stays within 1.5× + 2 ms of the same sweep before `layout()`; and the run's program list + the compile's issue stays under `c0 + c1·N` (the flat list reads the graph's degrees, the nested one counts the plan's links). Run by hand on an M1 Max (ANGLE Metal) at 1M: all four legs pass, list + issue 4-10 ms | **WebGL** | `network/gpu/__tests__/_startup-perf.ts`, run as `gpu-startup-flat-perf.browser.test.ts` and `gpu-startup-nested-perf.browser.test.ts` (one file per layout, ~20 s each on SwiftShader) | 100k leaves LOD on / 20k LOD off on software GL | `PERF_BROWSER_N` (max 1M); the LOD-off legs cap at 20k unless `PERF_REAL_GPU=1` (a known hole: SwiftShader draws the whole graph on every frame of the leg, ~7 s a frame at 100k, which put the two files at 4 min and the tier past its 30 min job timeout; the signature does not depend on N, and 1M ran by hand on the M1 Max) |
| GPU streaming readback `AsyncPositionReadback` (#352), `RG/FLOAT` and packed `RGBA/FLOAT`: exact positions and stats, both PBOs `STREAM_READ`, one `readPixels` per PBO per copy (into the PBO), no allocation per readback, copy and harvest main-thread ceilings, a non-finite layout refused without touching positions | **WebGL** | `network/gpu/__tests__/gpu-async-readback-perf.browser.test.ts` | 1M | `PERF_BROWSER_N` (max 4M) |
| GPU layout position readback through `GpuForceLayout.readPositions`, `RGBA/FLOAT` (a device that refuses `RG/FLOAT`) and `RG/FLOAT` (#351): exact positions, no GPU allocation and one `readPixels` per readback, one retained RGBA scratch | **WebGL** | `network/gpu/__tests__/gpu-readback-perf.browser.test.ts` | 1M | `PERF_BROWSER_N` (max 4M) |
| React recolor vs build | **WebGL** | `react/perf.browser.test.ts` | 4096 | capped at 8192 — see below |
| `"auto"` placeholder emit | Canvas→**WebGL** | `map/auto-placeholder-perf.browser.test.ts` | 200k edges / 200k points | `PERF_BROWSER_N` (max 611k) |
| `"auto"` placeholder **paint** | Canvas→**WebGL** | same file, `#273` describe block | 30k geo polygons | `PERF_BROWSER_N` (max 120k) |
| `pushLayers()` vector view | Canvas + **WebGL** | `map/push-layers-perf.browser.test.ts` | 20k geo polygons | `PERF_BROWSER_N` (max 120k) |
| geo polygons + clip, per-frame | **WebGL** | `map/geo-sweep-perf.browser.test.ts` | 30k polygons | `PERF_BROWSER_N` (max 200k) |
| geo polygons + clip, retained DOM | SVG | same file, SVG describe block | 20k polygons | `PERF_BROWSER_N` (max 60k) |
| **globe rotation**, drag and wheel (#290): events alone re-project and paint nothing; a frame streams each visible feature once, runs each accessor once and paints once (not once per layer), the backend holds no old geometry of a layer already rebuilt, and `onRotate` is told once; the release draws the last rotation at once, equal to a fresh map's | Canvas + SVG + **WebGL** | `map/geo-rotation-perf.browser.test.ts` | 200 polygons | ✗ counts |

**Known holes, tracked:** the at-scale legs drive **backends**, not engines, so the layer above the
backend seam (accessors, lane emit, LOD integration) is only covered at N ≤ 5000 (#263).

**Geo is now guarded on all three backends** (#264), and the three legs are deliberately *not*
copies of each other — each pins the contract its own backend actually has:
- **Canvas** (node, immediate mode) — `beginPath` once per drawable per frame and a constant
  `lineTo` total; the `Path2D` clip silhouette built once for the whole sweep.
- **WebGL** (browser, the default backend) — no re-projection (a counting `projection.stream`), no
  fill/stroke accessor re-run, zero geometry/style writes reaching `WebGLBackend`, and a zero delta
  on `groupRendererConstructions`. Its wall-clock ceiling is deliberately **constant-dominant**: the
  CPU frame measured 0.4-0.8 ms flat from 30k to 200k polygons, so a linear term would only make
  room for the regression it guards against.
- **SVG** (browser, retained DOM) — a real `MutationObserver` over the whole `<svg>`: a zoom must
  produce exactly one `transform` attribute record per frame and **zero** structural records.

Two consequences worth keeping: geo's always-on Canvas leg is 50k, not the 100k the *plot* legs use,
because a geo polygon costs a `geoPath` stream + tessellation + a stroke ring and this fixture
crosses a heap-growth cliff above ~75k (3.9 s at 100k vs 0.72 s at 50k, cold) for signatures that
are exact at every N. And the SVG leg is not scaled to the tier's N for the same reason the plot SVG
guard owns the serialize budget: one DOM node per drawable buys parse time, not strictness.
| **`geoMap()` engine sweep** | **WebGL** | `map/geo-map-sweep-perf.browser.test.ts` | 20k cells | `PERF_BROWSER_N` (max 150k) |
| **`plot()` engine sweep**, retained Scene | **WebGL** | `map/plot-engine-sweep-perf.browser.test.ts` | 50k ×2 layers | `PERF_BROWSER_N` (max 300k) |
| **`network()` engine sweep**, LOD on **and** off, + full detail with a selection (#428), + held LOD view per link primitive (lines, whole arrows — directed `line` links, one `arrows` instance per link since #542 —, half-arrows: unchanged style columns re-emitted as the same arrays, endpoint-only upload) + declutter cost signature via `net.declutterStats` (probes/cells per glyph, scratch high-water) on the sweep and a dense mixed-radius all-leaves leg + the **spatial source** (#343: lazy links via `net.superEdgeStats`, held view 0 rows rebuilt / 0 incidences walked, same style columns, endpoint-only upload) + a pan off the graph and back: the gathered link layers (#470, spatial source, k = 8) and, with the aggregate outline on, the halo layer (#482, structural tree, from k = 0.1, where the cut draws aggregates: at k ≥ 1 this grid's frontier is all leaves) are emitted empty off the graph and create and destroy **0** GPU buffers (the halo pan: +18/−18 before #482) | **WebGL** | `network/__tests__/network-sweep-perf.browser.test.ts` | 50k nodes / 50k edges | `PERF_BROWSER_N` (max 200k) |
| **`network()` full-detail zoom sweep with a selection at ≈1M** (#428): `network-sweep-perf`'s selection leg on an engine of its own at 1M nodes / 1M edges, every 97th node selected — no accessor re-run, no buffer churn, a per-frame upload under 48 B per selected node (measured exactly the ring overlay's 24 B × 10,310), a static-frame ceiling | **WebGL** | `network/__tests__/network-selection-sweep-1m-perf.browser.test.ts` | 1M nodes | `PERF_BROWSER_N` (max 1M) |
| **`network()` LOD selection holders** (#538): a selected node collapsed into a module rings that module faintly and keeps it undimmed. The holders are marked once per selection or tree change (`net.holderStats.builds` unchanged over every zoom sweep); the selected sweeps create and destroy no GPU buffer and upload at most one more ring instance (48 B allowed) per drawn glyph; frame ceilings per leg (measured: ≈7 ms with modules drawn; 0.55-0.75 s with every leaf of 1M drawn, 0.11 s unselected, the holders' flag reads +12 ms of it interleaved, the rest the #162 ancestor walk) | **WebGL** | `network/__tests__/network-selection-holders-1m-perf.browser.test.ts` + the LOD-on selection leg of `network-sweep-perf.browser.test.ts` (coarsening tree) | 1M two-level module grid: modules drawn (≈10k glyphs) and every leaf drawn (≈1M) | `PERF_BROWSER_N` (max 1M) |
| **`network()` directed-link lane GPU cost** (#542, PR #552 S1): LOD off at 1M links, 1600×1200, fit view, widths 1 and 4. Each link-lane draw is wrapped in an `EXT_disjoint_timer_query_webgl2` query (lane told by its program) and the directed lane's median GPU ms per frame must stay under **1.5×** the undirected lane's; non-vacuity: every timed frame drew the lane, one draw of all 1M instances, no disjoint event. A ratio of GPU times holds under CPU load where frame wall time does not. Measured on the M1 Max (ANGLE Metal): 1.12-1.15× at width 1, 1.21× at width 4 | **WebGL** | `network/__tests__/network-sweep-perf.browser.test.ts`, `directed-link lane` describe block | — (skipped unless `PERF_REAL_GPU=1`) | hardware GPU only, by hand: `PERF_REAL_GPU=1 pnpm --filter @mapequation/d3gl test:browser src/network/__tests__/network-sweep-perf.browser.test.ts -t "directed-link lane"` (the config then launches Chromium on the GPU, ANGLE Metal on macOS). Not in CI: SwiftShader has no usable timer and 1M links would eat the file budget |
| **`network()` position transition** (#328), LOD on **and** off + the spatial source (#343), vs a streamed frame; count signature: **no `computeLODStyle` pass and no spatial tree build** on a transition frame (`lodStylePasses` / `mortonTopologyBuilds`), ≥ 1 per streamed frame; **with `fit`** (#427), zoom enabled, vs without: at an equal view and with a camera that really zooms ~2× (virtual clock), each LOD on and off: camera set + d3-zoom re-seeded once per frame (O(1)), no gesture boundary, fit box once per transition and never per frame, same cuts / style passes / uploads; + fit-on-layout frames on a zoom-enabled engine (#428) | **WebGL** (draw counted, not rasterised: one render per timed frame, #464) | `network/__tests__/network-transition-perf.browser.test.ts` | 100k nodes (the ON ratio needs the style pass to be a real share of the streamed frame — see the file) | `PERF_BROWSER_N` (max 200k) |
| **`network()` followed warm stream** (#454): `layout({ nested: { warm: true }, fit })` through a real worker, LOD on **and** off, vs its own positions replayed as fitted streamed frames: no style pass, no more buffer churn or upload than the replay, at most one reframe per frame | **WebGL** (draw counted, not rasterised: one render per timed frame, #488) | `network/__tests__/network-warm-nested-follow-perf.browser.test.ts` + `network-warm-flat-follow-perf.browser.test.ts` (the nested and the warm force stream, one file each over `_follow-perf.ts`, split while the legs still drew ~160 100k-node SwiftShader frames, 284 s in one file; separate from the transition guard, whose module mocks do not load in a worker, so a layout worker started there never starts) | 100k nodes | `PERF_BROWSER_N` (max 200k) |
| **`network()` node-drag, main-thread `force` backend** (real pointer drag: one tick + repaint per frame, re-cool stop), LOD on **and** off; + a module map with `lod({ moduleBoundary })` (#479): a module grabbed by its boundary ring, by its collapsed glyph and by a ring with every module open (reductions off, fit zoom), the ring grab pinning exactly the collapsed grab's leaves, with the leaf legs' signatures and ceiling and one render per held frame. Every leg's measured drag creates and destroys **0** GPU buffers. Only the collapsed-module leg runs its drag once unmeasured first: a force drag reflows the whole map, and that grab's first drag at its zoomed-out view grows an instanced layer once (+8/−8, a reallocation at a larger capacity); its measured drag passes through a frame with no collapsed glyph in view, where the aggregate-outline halo layer must stay, empty (#482). The ring and every-module-open legs take no warm-up. The every-module-open leg is **count-only**: `render()` is counted, not submitted, while the tick, the cut, the lane emit, the uploads and the buffer counts all run, because the guard measures the drag's CPU work (see below); `network-module-boundary-perf` owns that view's draw. The other legs draw | **WebGL** (every-module-open leg: draw counted) | `network/__tests__/network-force-drag-perf.browser.test.ts` | 50k nodes / 100k edges | `PERF_BROWSER_N` (max 200k) |
| **`network()` node-drag on a nested map** (real pointer drag of a leaf inside its module: one re-solve tick + repaint per frame, cool stop within 90 frames), LOD off **and** on with module rings; under LOD a module grabbed by its boundary ring (#479) at a zoomed-in view, by its collapsed glyph, and by a ring with every module open (reductions off, fit zoom), the ring grab grabbing the same tree id and re-solving the same modules as the collapsed grab; each against the translate-only drag it replaces on the same engine and grab (held frame ≤ 1.5× + 4 ms); one render per held frame, each moved leaf written once per tick, the module tree's geometry translated in place under LOD, lane growth only (doubling), no style re-resolve. The guard measures the drag's CPU work, so the LOD-off legs and the every-module-open legs (each with its baseline) are **count-only**: `render()` is counted, not submitted, while the re-solve tick, the cut, the lane emit, the uploads and the buffer counts all run (on SwiftShader the LOD-off leaf drag's frames queued ~200 s of GPU work at 50k, see below); `network-sweep-perf` owns the LOD-off full-detail draw and `network-module-boundary-perf` the every-module-open view's. The LOD-on zoomed-in legs draw | **WebGL** (LOD-off and every-module-open legs: draw counted) | `network/__tests__/network-nested-drag-perf.browser.test.ts` | 50k leaves | ✗ max 50k: every drag frame repaints, and at 100k software GL queued ~190 s of LOD-off draws (1.4 s of CPU), measured before the LOD-off legs were count-only (#479) — the tick is pinned at 1M by the node row |
| **`network()` module boundaries** (#329), sweep on vs off + every module open; `color: "fill"` / `width: (path) => …` (#471) vs constant rings, accessor + scale call counts per sweep; **hover across rings** (#476) through the real `pointermove` path under `interactive({ hover: { others } })`, on the zoom sweep, every module open and LOD off: ring tests per move ≤ modules (0 with LOD off), **0 base-lane emits** and < 1 KB uploaded per hover change (the highlight lane only), **0 GL buffers created or destroyed per hover change** once the highlight lane's layers were used (#478: they stay registered, empty, between hovers; a warm-up leg allows one grow per layer), zero accessor calls, worst-move ceilings; a pan off the graph and back with the boundaries on (#483): the ring layer emitted empty off the graph (rings per step 3, 0, 3, 0, 3 at 50k), **0 GL buffers created or destroyed** after the first frame (+18/−18 before #483) | **WebGL** | `network/__tests__/network-module-boundary-perf.browser.test.ts` | 50k nodes | `PERF_BROWSER_N` (max 200k) |
| **`network()` highlight lane idle room** (#478): with nothing highlighted, a highlight layer with room for at most 65,536 circles (`HIGHLIGHT_IDLE_ROOM_MAX`, 36 B each) stays registered and empty, and one past it is dropped. Through the real `select()` and `pointermove`, LOD off **and** on (every leaf kept): a selection of exactly 65,536 nodes, cleared, creates or frees no GL buffer; one of all 80k, cleared, frees the layer's buffers (9); the first hover sweep after it re-creates the small layer once, the second creates and destroys 0 | **WebGL** | `network/__tests__/network-highlight-idle-perf.browser.test.ts` | 80k nodes | ✗ fixed: the selection must draw more rings than the bound |
| **`network()` streaming fit** (#327), per streamed frame, fit on vs off at an equal view, LOD on **and** off; box once per frame, never on zoom frames or after release; no extra LOD cut or style resolution per fitted frame | **WebGL** | `network/__tests__/network-fit-stream-perf.browser.test.ts` | 50k nodes | `PERF_BROWSER_N` (max 200k) |
| **`network()` programmatic `setTransform` with zoom enabled** (#309), LOD on **and** off: one re-cut + one Scene rebuild per call, no gesture boundary; zoom-free calls rebuild nothing | Canvas + SVG | `network/__tests__/network-vector-zoom-perf.browser.test.ts` | Canvas 20k / SVG 10k nodes | `PERF_BROWSER_N` (Canvas max 100k, SVG max 30k) |
| **`network()` vector rebuild, a position frame** (#360), LOD off, the aggregate cut **and** LOD on with every leaf in view: exactly one `setLayers` with layers and one `render` reach the backend per frame, whatever the number of Scene layers, and the backend holds no old drawable while a layer is built | Canvas + SVG | `network/__tests__/network-scene-push-perf.browser.test.ts` | 20k nodes / 40k links | `PERF_BROWSER_N` (max 40k) |
| **`linkStroke` on a `network()` vector rebuild** (#366), LOD off: the accessor runs once per distinct weight per `style()`, never per link per rebuild (lines, arrow lines, half-arrows, self-link loops) | Canvas + SVG | `network/__tests__/link-stroke-capture.browser.test.ts` | 8 links, call counts only | none |
| **`network()` node border with no colour** (#506), real triggers vs an explicit colour on the same engine: WebGL LOD on `setTransform` zoom sweep, WebGL LOD off position frames (`layout({ backend: "positions" })`), Canvas LOD off and on with zoom enabled (one Scene rebuild per call); the same glyph builds per leg (one per WebGL frame), worst step ≤ 1.5× + a constant | **WebGL** + Canvas | `network/__tests__/network-node-border-shade-perf.browser.test.ts` | WebGL 100k / Canvas 20k | `PERF_BROWSER_N` (WebGL max 500k, Canvas max 40k) |
| **`network()` pan/zoom + node-drag INPUT** (#367): wheel, pan, drag and wheel+stream+drag bursts through the real d3-zoom / pointer listeners, LOD off, aggregate frontier **and** all leaves visible; no cut or render inside any handler, exactly one render + ≤1 cut per frame at the latest transform, handlers O(1) per event, the burst's frame ≤ 2× one event's (LOD-off pan/zoom frame: **count-only** — it only renders, and the render is counted; `network-sweep-perf` owns that draw's cost) | **WebGL** (draw counted, not rasterised — see below) | `network/__tests__/network-input-coalesce-perf.browser.test.ts` | 250k nodes / 748k edges, whole graph in view | `PERF_BROWSER_N` (max 250k) |
| **`network()` fitted position transition** (#427), zoom enabled, LOD on **and** off, vs the unfitted transition: one Scene rebuild per frame, camera re-seeded once per fitted frame, no `syncScreenGeometry` re-cut, no gesture boundary; wall clock at an equal (still) view, moving camera under a ceiling; each frame laid out before the next, as a paint would | Canvas + SVG | `network/__tests__/network-vector-transition-perf.browser.test.ts` | Canvas 20k / SVG 10k nodes | `PERF_BROWSER_N` (Canvas max 40k, SVG max 20k — ~50 retained rebuilds per reduction state) |
| **`network()` `nodeFill { by }` + `moduleFlow`** (#445), LOD on, every module open, and off; zero accessor calls per frame; `nodeFill { by: "module" }` (#494): exactly one `color` call per module, the module tree's aggregates included (their own module's colour), zero per frame on all three legs | **WebGL** | `network/__tests__/network-fill-by-metric-perf.browser.test.ts` | 50k nodes | `PERF_BROWSER_N` (max 200k) |
| **`network()` share-mode flow border** (#510), LOD on, every module open, and off, share vs absolute; zero LOD style passes per frame, O(visible) in-place uploads with LOD on, nothing uploaded with LOD off | **WebGL** | `network/__tests__/network-flow-border-share-perf.browser.test.ts` | 50k nodes | `PERF_BROWSER_N` (max 1M) |
| **`network()` LOD off, a position frame** (#513): the node layer's flow-border / node-border columns (`borders`, `borderColors`) built once per style version (`nodeBorderColumnStats`) and not re-uploaded (`borderColumnStats`); a frame uploads ≤ 16 B per node (centres, radii, fill colours); new node colours or a new flow border rebuild and re-upload them once | **WebGL** | `network/__tests__/network-border-columns-perf.browser.test.ts` | 1M nodes | `PERF_BROWSER_N` (max 1M) |
| multi pass-through: FBO count + gesture skip + resize surface/one cycle (#293) | **WebGL** | `map/passthrough-multi-perf.browser.test.ts` | 25k ×2 layers | `PERF_BROWSER_N` (max 50k) |
| label placement (`cullLabels`) | — | `labels/__tests__/label-cull-perf.test.ts` | 200k candidates, dense **and** spread | `BENCH_LABEL_CULL` |
| **`network.labels()` per-frame**, LOD on **and** off, + capped LOD top-k (`importanceOf` once per candidate) | **WebGL** | `network/__tests__/network-labels-perf.browser.test.ts` | 20k nodes, uncapped + `max: 50` | `PERF_BROWSER_N` (max 50k) |
| state-network **pie highlight**: hover sweep, `select()`, zoom, node-drag; LOD off, and LOD requested in the physical view (#494: it draws in full until #174 — the full-detail lane and every pie stay, with the LOD-off signatures); nodes filled by a metric with the app's `style({ moduleColor })` on the wedges (#494): the palette asked fewer times than there are wedges at the build, zero times on every leg after it | **WebGL** | `network/__tests__/state-network-pie-highlight-perf.browser.test.ts` | 20k physical nodes / 32k wedges | `PERF_BROWSER_N` (max 100k) |
| state-network **pie band** (#507): the band is one 4 B/wedge column; a position frame uploads the pie's centres alone, a zoom re-emits and uploads nothing (`pieColumnStats`) | **WebGL** | `network/__tests__/state-network.browser.test.ts` (#507 describe) | 4 wedges | ✗ counts |
| state-network **both view** (#494, #315): hover sweep across containers (state-node pick, then container pick, per move), `select()` of containers (flag columns only: state nodes + state links + one per container), zoom, container drag (the same container columns and flags re-emitted per frame), streamed layout frames (radii follow the scale; zero module-colour accessor calls per frame; #495: the dots' positions derived in place, the same `centers` array every frame, and the style re-resolved only on a sizing step — at most 2 over the leg's 6 frames, where the replaced path re-resolved every frame); **drags that reheat** (#495): a container drag on a force layout reheats the physical layout (more than half the physical nodes move, every dot follows its container, container columns rebuilt only with new radii) within 2× + slack of the physical view's force drag of the same node (the baseline), and the **state view's** force drag (the plain network's, over the state graph) with its module LOD off and on, each under a `c0 + c1·N` ceiling and within 1.25× + slack of the same drag on `data(stateGraph, { modules })` on the same engine (the baseline; 128 / 133 ms against 129 / 133 ms at 100k, one force tick over the state graph 125 ms of it); these drag legs **count** `render()` instead of submitting it (their full-detail frames queued over ten minutes of SwiftShader work at 50k, which stalled the next call that waited on the GPU); a both-view **dot drag** (O(held) per move, clamped to its container, no container column or positions array rebuilt); zero colour calls per frame on every leg; LOD asked for in the both view keeps the full-detail lane and its containers (LOD applies to the state view), and the **state view** draws it after the switch; there a module-LOD zoom sweep (aggregates in their own module's colour) and a LOD-off one ask the colour accessor zero times, and the whole run asks each module path once; every leg in the app's `sizeMode: "screen"` (#509: state nodes, physical nodes and links all px-sized, each state node at its anchor plus a px offset column) | **WebGL** | `network/__tests__/state-network-both-perf.browser.test.ts` | 20k physical / 36k state nodes | `PERF_BROWSER_N` (max 100k) |
| state-network **both view, screen-mode zoom at ≈1M state nodes** (#509): a `setTransform` sweep k = 0.25…16 at 1,008,000 state nodes / 1,118,503 links, LOD off and LOD asked in the both view. Signature per zoom frame: 0 base-lane emits, 0 buffer bytes (`GlBufferSpy`; asserted < 4 kB and < registration/10⁵ per frame, for a uniform block), 0 offset bytes and 0 offset buffers (`offsetColumnStats`), no colour accessor, ≤ 2 constant-attribute writes (`vertexAttrib2fv`) per draw; streamed layout frames re-resolve no style and hand the backend the registration's offset columns (same references, 0 offset bytes). The GPU draw calls are stubbed (counted, ≥ 1 per frame), every CPU-side call runs: a 1M-instance draw on SwiftShader queues seconds per frame. Wall clock: worst zoom frame < `2 + 0.5·N/560k` ms (0.0 / 0.1 ms measured at load ~50; re-placing every state node alone is 3.0 ms). One constant write per frame (the physical nodes' zero offset) at ~41 ns | **WebGL** | `network/__tests__/state-network-both-perf.browser.test.ts` (second describe, on the first leg's engine) | 560k physical / 1.0M state nodes | `PERF_BROWSER_N` (max 560k) |
| state-network **both view, state node drag in screen mode** (#509): the drag rewrites the offset columns in place and uploads only the changed ranges. Signature per move: offset bytes > 0 and < 1 kB (`offsetColumnStats`; a whole column is 8 B per state node), buffer bytes ≤ the world-mode drag's (the baseline) + 1 kB, no buffer created, no physical node column or positions array rebuilt. Pixels (not a perf guard): `state-network-both-interaction.browser.test.ts` checks, mid-gesture and after the drop, that WebGL (the in-place upload) and the Canvas/SVG retained Scene (re-baked by the move's re-register) draw the dropped state node and its link where it was dropped, in screen and world mode | **WebGL** (bytes); all three (pixels) | `network/__tests__/state-network-both-perf.browser.test.ts` (state node drag leg) | 20k physical | `PERF_BROWSER_N` (max 100k) |
| **instanced offset columns** (#509, T1): a layer without offsets allocates no offset buffer (a WebGL constant attribute, `createBuffer` spied), a `setTransform` + `render` sweep uploads 0 bytes (`bufferData` + `bufferSubData` spied) and 0 offset bytes, and a re-emit with the same offset arrays re-uploads none; circles, lines, arrows and half-arrows | **WebGL** | `map/instanced-offsets.browser.test.ts` ("offset columns cost nothing per frame") | 4 layers | — |

**Known holes, tracked:** geo's at-scale leg is Canvas-only (#264). The GPU layout tick guard is capped
at `PERF_BROWSER_N` ≤ 200k (a SwiftShader 1M tick would spend the tier's 300 s per-file budget), so the
≈1M tick the per-frame rule asks for is measured only by hand on real hardware (#333); the #349 draw signature is exact
at any N and is the automated part. *(Closed: #263 — the at-scale
legs used to drive **backends** only, leaving accessors / lane emit / LOD integration covered at
engine level only at N ≤ 5000. The three `*-sweep-perf.browser.test.ts` rows above now drive each
engine's public entry point through the real `setTransform` at `PERF_BROWSER_N`.)*

**Engine-level sweeps (#263) live in the BROWSER tier, deliberately.** Every engine constructor
takes an `HTMLElement`, makes backend `<canvas>` elements, and resolves its box from layout; and the
layer the sweeps exist to cover — instanced lanes, style-table textures, `updateInstancedLayer`'s
in-place write — only exists on WebGL. A node fake host would make "GPU buffers are updated in
place" an assertion about the fake, and a node fake *canvas* is precisely the seam
`canvas-zoom-sweep-perf` already owns. Shared helpers: `packages/d3gl/src/__tests__/engine-sweep.ts`
(`perfHost`, `zoomSteps`, `sweepFrames`, `GlBufferSpy`, `GlSurfaceSpy`). Things learned building them:

- **`GlBufferSpy` counts uploads, not just create/delete — and the upload counter is the one with
  teeth.** Patching `createBuffer`/`deleteBuffer`/`bufferData`/`bufferSubData` on
  `WebGL2RenderingContext.prototype` is the cast-free way to assert both GPU signatures. They catch
  *different* regressions: re-pushing the same arrays into the **same** buffer every frame (the #186
  "render re-emit" shape) moves no create/delete count at all. Proven: making the network's
  full-detail lane `dynamic` re-uploaded 28.8 MB over an 18-frame sweep while create/delete stayed
  at 0 and every accessor count stayed flat. Assert it as a **ratio of the registration upload**
  (`< registration / 1000`), not `toBe(0)`, so a future per-frame uniform write isn't a false
  positive while any geometry re-upload is 1000× over.
- **Local headless Chromium rasterises on SwiftShader** (its GPU process runs `--use-angle=swiftshader-webgl`),
  so drawing a ≈1M-instance frame costs **seconds** there and every later draw queues behind it: a guard that
  renders a 1M-drawable scene a few dozen times stalls for minutes (#367 measured 15-45 s idle waits between
  bursts, and a hook timeout at 490 s), without any of that being CPU work the guard is about. A guard whose
  subject is CPU-side work at ≈1M may **count** `render()` in its probe subclass instead of submitting it
  (`network-input-coalesce-perf`), as long as it asserts the render count and another guard owns the real
  draw's CPU cost (`network-sweep-perf`). The drag guards do the same (#479) in `network-nested-drag-perf`'s
  LOD-off legs and in both drag guards' every-module-open legs, with `network-sweep-perf` and
  `network-module-boundary-perf` owning those draws. **A SwiftShader stall shows up where the queue is first
  waited on, not where it was filled:** the nested guard's LOD-off leaf drag queued ~200 s of GPU work at 50k,
  and the stall landed in a later leg's frame, which looked like that leg's cost until a `toPNG()` after each
  leg (a sync) put it on the LOD-off one. **A guard that steps frames by hand and times phases against each
  other must not draw them** (#464): with no animation frame pacing software GL, each phase's draws ran
  while the next phase was timed, on the same CPUs. `network-transition-perf` read a fit-on-layout frame at
  2× a streamed one on CI (10.5 vs 4.5 ms; 4.6 vs 3.6 ms clean), and spent nearly all of its 3-5 min
  rasterising: each full-detail 100k frame left ~1.5 s of GPU work. Draining the GPU around each timed loop
  gave clean medians but paid all of that (4.4 → 9.2 min locally, past the 300 s per-file watchdog), so it
  counts `render()` instead (~3 s, the same medians). The warm follow guards do the same (#488: 184-194 s →
  2-3 s locally each).
- **`GlSurfaceSpy` measures surface memory on the GL calls, never on luma's stats (#88).** luma's
  `statsManager` is ONE global singleton shared by every device on the page, so an absolute "Texture
  Memory" says nothing about the backend under test. The spy records each `texStorage2D` (format ×
  size — luma allocates every 2D texture, attachments included, that way), so "this export target
  costs W×H×8 bytes" is an exact `toEqual`. Count **releases on `deleteTexture`**, not
  `deleteFramebuffer`: luma 9.3's `WEBGLFramebuffer.destroy()` never reaches `gl.deleteFramebuffer`
  (#305), so that count reads 0 even when the attachments — the actual storage — were freed.
- **Never build a second WebGL engine in the same file after a large one.** Constructing a second
  engine once a first has uploaded a ~100k-node graph stalls `whenReady()` for **9–12 s** on local
  headless Chromium (measured 24 ms → 12,168 ms → 9,251 ms → 20 ms across four sequential engines);
  it turned a 1.6 s network guard into 33 s. Share **one** engine across legs and toggle the thing
  under test (`lod()` on/off, two layers on one chart). Tracked as #287.

**Two guards are deliberately NOT scaled, and both would go *vacuously green* if you scaled them:**
- `hover-overlay-perf` — its layout is a **contract**, not just a size: the 12px cell pitch must stay
  larger than the 8px glyph so `gap(i)` is genuinely empty and `center(i)` is a distinct target.
  Grow the glyph count at a fixed viewport and consecutive centres land on the same device pixel,
  `onPointerMove`'s same-target early exit fires, **no re-target happens at all** — and `built === 0`
  plus a tiny median both still pass. Scaling it needs a target-strip / bulk-block split so the
  sweep targets keep their 8px pitch while the bulk supplies the O(N) recomposite. A non-vacuity
  assertion now pins the contract so this can't rot silently.
- `react/perf` — its central assertion is a **ratio** (`recolorMs < buildMs * 0.25`), and `buildMs`
  is carried by an N-independent shader-compile constant while recolor is ~1µs/drawable of
  d3-color parsing. The ratio inverts somewhere around 10k-50k drawables **with no regression
  present**. Raising its cap means reformulating against an absolute per-drawable cost first.

**A leg's GPU backlog is billed to the NEXT leg's first synchronous GL call (#505).** WebGL draws only
queue; on SwiftShader under load a 100k leg queues minutes of rasterisation that nothing in the leg waits
for. The next engine's registration links its shaders (`getProgramParameter` blocks until the GPU process
is idle), so it pays the whole backlog: the self-link guard's S-loops leg took 150 s after the no-loop leg
(244 ms) and 10 s alone, and was misread as a superlinear loop cost (its JS was ~0.1 s, its draw work
linear). Before calling a leg superlinear, run it alone; a multi-leg guard drains each leg's GPU queue
(a 1×1 `readPixels`) before `destroy()` so every leg pays only its own draws.

## GPU layout: reduce with a gather tree, never a 1-texel scatter (#349)

**Never reduce over all N nodes by scattering N points into one texel** with ADD or MAX blending.
The blend unit serialises on that texel. The GPU force layout used to find its centroid and its
bounding box this way: 17.3 ms + 18.8 ms of a 43-46 ms tick at 325k nodes on an M1 Max (53 + 57 of
136-141 ms at 1M). Use the segmented reduction instead (`network/gpu/passes/segmented-reduce.ts`). It is
a 16-ary gather tree over slot order, with pairwise adds and no blending, plus a canonical-cover range
query per segment. It writes the segment table's `stats` (Σx, Σy, Σ|v|, count) and `box`. It costs
0.46 ms at 325k (0.7 ms at 1M), and it is also more accurate: at 1M an offset layout's centroid is
off by 5.5e-4 world units, where a serial float32 chain is off by ~130.

- The guard is the draw spy in `gpu-frame-budget-perf.browser.test.ts`: any draw of ≥ N vertices
  (instances counted, any mode, any of `drawArrays` / `drawArraysInstanced` / `drawElements` /
  `drawElementsInstanced` / `drawRangeElements`) into a 1×1 viewport fails it. The SwiftShader
  wall-clock ceiling cannot see this regression, because it only doubles a 30k tick there.
- **Writing a sub-rectangle of a packed texture** (the tree levels share two textures, and so do the grid
  pyramid's levels 1…L, in Podd / Peven, #354): open the pass
  with `beginPass(device, { framebuffer, clear: false, viewport })` from `network/gpu/passes/fullscreen.ts`.
  luma's default clear wipes the **whole** attachment, because `gl.clear` ignores the viewport (only a
  scissor limits it). `beginPass` takes the clear as a required argument, so no call site can get the
  default by omission.

## GPU layout shaders: `discard` does not end the invocation (#350)

The GPU force layout computes in raster: one fragment per node over a square atlas, so the last row
holds **padded texels** past the last node, and every per-node pass starts with
`if (id >= u_count) { discard; }`. Do not rely on that `discard` to skip the rest of the shader. On
ANGLE's Metal backend the invocation kept running: the hub branch of the spring gather computed a row
length as `end - start` from the offsets texture, the padding (0) made it wrap to ~2^32, and the
discarded texel ran a 16M-iteration loop — 280 ms per draw instead of 0.7 ms, with correct output (the
result is discarded), so only timing showed it. **In a pass whose loops or fetches depend on texture
data, end padded texels with a neutral write and `return`** (`o_force = vec2(0.0); return;` is a no-op
under the additive force blend) — `return` does end the invocation, and it also keeps padded texels
from fetching past an atlas (`offsets[id + 1]` on the last padded texel is out of range, which GLSL ES
leaves undefined). The spring gather does this. Independently, **keep every loop bound finite**: compare
as `end > start + C`, never `end - start > C` on `uint`s. The per-tick ratio guard in
`gpu-frame-budget-perf.browser.test.ts` (hub tick ≤ 2× its hub-free twin) is what catches this class
(`discard` plus the wrap: 1,161 ms against 51 ms); the absolute ceiling has 10× headroom and did not.

## GPU layout: the #251 cell centre must round alike in the scatter and the traversal (#354)

The grid pyramid's near-field softening (#251) stores each finest cell's second moment about the cell
centre, `w = Σ|p − cc|²`, and the traversal turns it into the occupants' variance `σ² = w/m − |com − cc|²`.
That is a cancellation of two numbers up to ~600 world units² into a σ² that can be ~0.1, so it only works
if the **scatter vertex shader and the traversal fragment shader round `cc = lo + (cell + 0.5) / G ·
boxSide` bit for bit alike**. GLSL ES 3.00 has no `precise`, and ANGLE Metal compiles with fast math, so
"the same expression" is not enough: when the tile atlas moved the scatter's clip position to a different
expression (`(origin + cell + 0.5) / atlas`), the compiler stopped sharing the quotient `(cell + 0.5) / G`
and rounded `cc` differently. Level 0's `w` channel changed in 91% of occupied cells, and on web-NotreDame
the multi-occupant nodes' forces moved to p99(r) 1.1e-3 (326 nodes above 1e-2 at tick 20) against the
previous build — while every SwiftShader test stayed green, because SwiftShader does not contract.

- Keep the scatter computing `q = (cell + 0.5) / G` **once** and deriving both the clip position and the
  cell centre from it (`passes/grid-pyramid.ts`), and keep both shaders reading the tile side as an opaque
  integer (`float(side)` from `segInfo.w >> 16`, never `float(1 << rootLevel)`).
- A change to either shader's box / cell arithmetic needs a **real-GPU** A/B of the level-0 texels (all four
  channels bitwise) and of per-node forces from identical positions against the previous build. The #354
  change is bitwise equal on web-NotreDame and on a 1M-node graph at every checked tick; the SwiftShader
  tests (`flat-equivalence`, `segment-isolation`) cannot see this class of drift.
- The traversal also re-bins each slot with the scatter's own expressions, `floor((p − lo) / boxSide · G)`, to
  take the slot's own terms back out of every cell it sits in (#403) — so the cell index must round alike in
  both shaders too: a slot the traversal places one cell over is subtracted from a cell it is not in. Checked
  on an M1 Max against the reference on web-NotreDame's positions: no node off by more than r = 0.1 (flat
  max 2.3e-2; seed levels max 7.9e-2, float32 cancellation next to heavy supernodes).
- Speed has the same blind spot. ANGLE Metal compiles a loop about 2% slower when its bound comes from a
  texture fetch or through a function parameter instead of a uniform read in the loop condition (the flat
  exact loop: 3.26 → 3.33 ms per draw at N = 4096). Time a changed per-node loop on real hardware against
  the previous build; `repulsion-fs.test.ts` pins the flat exact loop's shape.

## GPU layout streaming: raw `STREAM_READ` PBOs, one write per fence, repaints cost GPU too (#352)

The streaming GPU layout never reads synchronously on the frame path. It copies positions into a PBO,
fences the frame, and harvests with `getBufferSubData` once that fence has signalled (`network/gpu/`
`async-readback.ts`, `gpu-stream.ts`, `frame-budget.ts`). Five things bit while building it:

- **luma `Buffer`s cannot be `STREAM_READ`** (9.3.3's `WEBGLBuffer` emits only `STATIC_DRAW` /
  `DYNAMIC_DRAW`). Without a `*_READ` usage Chrome's `getBufferSubData` cannot use its readback shadow
  copy and falls back to a synchronous round trip. Create readback PBOs raw on the `WebGLDevice`'s
  context, as `PickReadback` does.
- **Write each READ buffer once per fence.** Chrome keeps the shadow copy only for a buffer written once
  and then fenced. A second `readPixels` into the same PBO before the harvest logs "written again before
  being read back" and discards the copy. The harvest then logs "read back without waiting on a fence"
  and stalls the GPU pipeline. That stall does not show in main-thread time: on web-NotreDame, 300 ticks
  took 63 s instead of 11 s. Pack everything a PBO carries into one texture first (the stats ride in their
  own 32-byte PBO through a 2×1 staging texture). Chrome also counts the sizing `bufferData` as a
  write, so size the storage in the first copy, before the fence, not a frame earlier.
- **Read each READ buffer once per fence, too.** The shadow copy serves one `getBufferSubData`; a second
  read of the same copy (another range of the same buffer) logs "read back without waiting on a fence"
  and stalls, although the fence *was* seen signalled first — so a fenced-harvest assertion cannot see
  it. The nested layout read its module discs from the position PBO as a second range: every streamed
  harvest stalled (and the next copy logged "written again"), and the one-frame warm solve stalled once.
  A packed source's extra floats now have their own PBO. The guards assert each PBO's accesses in order
  (`(wr)*`, `gpu-nested-perf.browser.test.ts`), which catches both rules; a headless-Chromium probe with
  one PBO, one fenced write and two reads reproduces the warning in isolation.
- **A heavy engine repaint is GPU work the layout's fences see.** Its draws queue ahead of the layout
  items of its own frame and of every later frame. So a late fence right behind a repaint says nothing
  about the layout's band size: the late frame carried the repaint, or one did that completed within the
  frames in flight before it. The fence controller only blocks on such a miss and never resizes `k` or B.
  Before that rule, every 325k render doubled B until 50 items per tick left 4.6 ticks/s. Only the late
  frame (the oldest in flight) and what ran before it count. A repaint queued after it cannot have
  delayed its fence, because the GPU runs work in order, so it excuses nothing. Where the browser holds the next animation frame until the
  canvas is drawn (SwiftShader: seconds per 100k-node render), the rAF gap after a repaint frame is
  the render's cost, and the repaint throttle spaces repaints by twice that. But a gap is not always a
  render cost: a hidden tab pauses rAF, and a long task delays it. Taken at face value, one such gap once
  held the layout's repaints back for as long again. So `RepaintThrottle` does not sample across a
  `visibilitychange` or an idle resume, and it uses the smaller of the last two stall samples: a real GPU
  cost repeats after every repaint, and a one-off gap does not.
- **The stats a copy carries must describe the positions it copies.** The harvest refuses a non-finite
  layout by checking the reductions' stats before it touches `graph.positions`. Those stats come from the
  last prep (item P), so they describe the positions *before* that tick's integrate. The first version
  copied right after an integrate and let a NaN born there reach the screen and the settle handler.
  Positions change only at the integrate and at the prep, where a drag's held positions are written,
  never mid-tick. So a copy after a prep reuses its stats, and a copy between ticks re-runs the
  reductions first (`refreshSegmentStats`). Mid-tick, re-running them would change the box and centroid
  that the remaining force bands read.
- **A GPU layout lands its nodes differently on each platform, so a guard must not assume where a given
  node lands.** SwiftShader compiles shaders with LLVM on arm64 Macs and with Subzero on the x86-64 CI
  runners (`UNMASKED_RENDERER_WEBGL` names the JIT). The same seed and tick count give different float
  results, and the layout diverges. T7's drag once grabbed node N/2 because it was a drawn leaf at k=4 on
  a Mac. On CI the LOD declutter hid it, with no glyph over its centre, and the pointer-down grabbed
  nothing. About 3% of leaves are hidden like that at 100k. Find the node to grab through `pick`, the
  same way the pointer-down does (`centreOnDrawnLeaf`). To reproduce a CI-only layout on an Apple-silicon
  Mac, run the file under Rosetta. Install the x64 headless shell with
  `PLAYWRIGHT_BROWSERS_PATH=<dir> PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=mac15 playwright install
  chromium-headless-shell`, then point a local config's `playwright({ launchOptions: { executablePath } })`
  at it.
- **Under LOD the lanes keep changing while a layout streams, so a "no GPU object per frame" guard must
  say which changes it allows.** Three things created GPU objects in T7's LOD leg after its first repaint,
  and none of them was the transport. (1) The frontier grows as the layout spreads (163 → 431 circles and
  353 → 1472 links at 100k). The lanes grew exact-fit and reallocated all 8 buffers on each repaint that
  set a new high. They now at least double (`grownCapacity`, webgl/instanced.ts), so reallocations are
  bounded by log2(peak / first). T7 counts a creation inside a lane's `update` as a grow and requires it to
  double. (2) The main thread builds the LOD tree on a GPU frame, and the cut draws nothing until the tree
  has geometry. So the lanes register with the tree, many frames after the stream's first repaint (frame
  140 of ~550 under Rosetta). T7 starts counting at the first repaint with `lodSource !== "none"`. (3) The LOD
  stream leg inherited the LOD-off drag's k = 4 zoom. There, links entered the view mid-run, and a change of
  the lane's layer set re-registers every layer (`emitInstancedLane` keeps the z-order that way). Each T7
  half now runs its stream leg first, on its own engine; a stream leg after a drag sets its view.

## GPU layout with LOD on: the tree comes from a worker, and browser tests cannot mock what a worker imports (#377)

With LOD on, the GPU layout keeps the LOD tree off the main thread as the worker backend does: a layout
worker only coarsens the graph (`{ type: "coarsen" }`, `network/lod-refit.ts`) and then refits the tree's
geometry to each frame the GPU reads back (`{ type: "lod-geometry" }`). The stream harvests into the
relay's buffer instead of `graph.positions` and paints the frame, positions and geometry together, once
the worker replies (`network/gpu/lod-relay.ts`, the stream's `FrameSink`). With `lod({ source: "spatial" })`
(#343) the same worker rebuilds the spatial tree for every relayed frame instead, with the worker backend's own
per-frame step (`lodFrameStep` via `answerLODGeometry`, `network/lod-refit.ts`). Six things to know:

- **Transfer the topology, never clone it.** With super-edges the coarsening tree's topology is 213 MB at
  325k nodes and 773 MB at 1M (synthetic, 4.6 edges per node). The coarsen reply transfers every buffer, and
  the worker keeps its own copies of the few arrays a refit reads. A refit hands both buffers back and forth,
  so a streamed frame allocates and clones nothing.
- **A frame the worker has not returned is not on the graph.** Positions reach `graph.positions` only at
  the commit right before the repaint, with their geometry, so labels, picking and the cut never see
  positions without their aggregates. The repaint throttle harvests one round trip early to keep its cadence.
- **A relayed final frame keeps the run `finishing` for a round trip.** The run ends only when its final
  frame is painted, one worker round trip after the harvest, so any rule keyed on `finishing` alone fires
  again in the frames between. The first version re-issued the final copy there: every settle and every
  drag re-cool paid a second copy, refit and full repaint after `settled` (seconds at 1M in a fit view).
  `copyDue` checks for new ticks first (`gpu-lod-relay.browser.test.ts` counts copies and repaints).
- **`vi.mock` of a module a real Web Worker imports kills the worker** in a browser test: vitest serves the
  worker the mock proxy, which throws there (`getFactoryModule` of undefined), and the relay falls back to
  the main thread. So the main-thread call counts live in their own file with an in-process worker
  (`gpu/__tests__/_in-process-lod-worker.ts`, the worker's real code on a timer), and every test that needs
  the real worker (T7's worker baseline, `gpu-lod-relay.browser.test.ts`) stays mock-free.
- **The spatial relay's back-pressure is on the main thread.** The worker backend's stream pauses its rebuilds
  while `MAX_OUTSTANDING` spatial trees are unreturned and builds the latest positions when one comes back.
  The relay's worker cannot: it keeps no positions (each frame's come and go with the request), so a skipped
  frame could never be built later — the settled layout would keep a tree of older positions. So the relay
  takes no harvest (`target()` is null) while that many trees are unreleased, and wakes the stream when one is
  released; the worker then never skips (`lod-relay.test.ts` pins both). A frame id the worker already built
  still brings no tree (the convergence stop); the relay has no adoption refit (the first tree comes with the
  first harvest), so `settled` is never held for it.
- **A drag from idle inherits the last run's stall samples.** The repaint throttle keeps its stall samples
  while the layout idles, so on software GL, where a fit-view LOD frame at 100k nodes stalls the GPU for
  seconds, a drag's first reflow repaint can land 4-9 s after the drag starts (SwiftShader; on a GPU the
  stall term is about 0). A test that expects a repaint within a fixed number of drag frames flakes:
  T7's drag legs hold the node still until one lands (at most 20 s).

## GPU layout multilevel seed: one solver, levels as budgeted work items, nothing read back (#353)

`layout({ backend: "gpu" })` seeds multilevel like the CPU backends (`multilevel: false` gives the disc). A
layout worker builds the plan — the CPU `multilevelSeed`'s levels, masses, aggregated weights and schedule,
from the same coarsening as the LOD tree (`gpu/seed-plan.ts`, `answerCoarsen` in `lod-refit.ts`) — and the
stream runs it on the one solver (`GpuForceLayout.beginSeed` / `setLevel` / `endSeed`) as work items under
the frame budget. Four things to know:

- **Programs at construction, one allocation at `beginSeed`, never in a frame.** A solver built with
  `multilevel` compiles every seed program (the seed springs' row gather and chunk pass, the prolongation, the
  leaf seed: `SeedPasses`) in its constructor, so a failed compile fails the construction, where the transport
  falls back to the worker. The first version built them in the frame that started the seed: 120-128 ms of
  compile in one rAF on an M1 Max, and a throw there killed the loop with `settled` never resolving.
  `beginSeed` runs when the plan arrives (`GpuStream.seed`, outside the frame loop, in a try/catch that starts
  the run cold from the disc) and creates only the seed-only textures (masses, stabilizers, parent slots, the
  seed's own springs, a module tree's node-order leaf seed), sized to the plan's largest level and freed at
  `endSeed`; a level is sub-uploaded into them (`writeTexels`: full rows from a view, one scratch row) and
  prolongated with **zero velocities by MRT**, and its offsets ride in the force texture, free between levels.
  A new per-level resource breaks `gpu-multilevel-seed.browser.test.ts`'s zero-creation spy; a program built
  during a seed breaks its compile spy and T7's `beginSeed` ceiling.
- **Mass-weighted levels reuse the flat programs through a uniform branch** (`u_massive`), compiled only into
  a solver built with `multilevel`; one without it compiles exactly the flat programs, and the graph's level
  of a multilevel solver multiplies by m = 1, which changes no bit (pinned bitwise in
  `gpu-frame-budget-perf.browser.test.ts`). The seed's springs are their own
  (weighted, mass-divided) program over their own CSR textures, so the graph's springs are never rewritten.
  On the tile atlas (#354) a level is the flat segment's row pointed at the level's slots and at its own
  path: a tile of side `chooseGrid(count)` in the atlas corner above `exactMax` (the pyramid builds and
  reduces only that corner), else the exact loop — `SegmentTable.setRange` rewrites the whole `info` texel,
  never just the range, or the tile flag and side are lost. A multilevel solver compiles both repulsion paths.
- **A seed tick's main thread is its render passes' fixed cost, however small its level** (luma's pass setup
  and a draw, ~16 µs a pass on an M1 Max, plus a submit per work item since #402: see the next section).
  Under the 2 ms encode cap the seed is therefore main-thread-bound (web-NotreDame's 329 seed ticks: ~100
  frames at 120 Hz before #402), and a level whose whole tick fits half the budget is one item, so the item
  cap `k` does not bind as well. Fewer passes per tick would shorten the seed (#438); more seed ticks per
  level lengthen it frame for frame.
- **The seed frame is copied in the frame that places the nodes**, before any tick of the run (the encode
  loop stops after `endSeed`), and nothing is copied before it: the slots hold coarse levels until then. A
  frame sample's `harvestedTicks` is taken at the harvest, before that frame's own copy moves `copyTicks`.

## GPU layout: one submit per work item, and no pass only clears (#402)

luma's `WebGLDevice` runs a render pass's draws as they are encoded. `device.submit()` only executes the copy
commands queued on its default command encoder (the layout queues none), then allocates a new command
encoder, a command buffer and a promise. So a submit between two passes buys nothing, and a small pass is
nearly all fixed cost. Measured on an M1 Max (headless Chromium, ANGLE Metal): 6.5-8.5 µs of main thread per
submit, ~9 µs for luma's `beginRenderPass` + `end` (a `Resource` with its stats bookkeeping, a GL state push
and pop), ~7 µs per `Model.draw`, and ~0.02-0.05 ms of GPU per pass whatever it draws. Two rules follow:

- **The passes never submit; each work item submits once, after its last pass**: `GpuForceLayout.beginTick`,
  `forceBand`, `integrate`, `setLevel` and `endSeed`, and each nested item that encodes a pass (the compact
  swap encodes none). A readback copy is one item as well: the solver's `prepareReadback` encodes, and
  `AsyncPositionReadback.issue` submits. A helper that submits again breaks the item spies
  (`_item-recorder.ts`) in `gpu-frame-budget-perf.browser.test.ts` and `gpu-nested-perf.browser.test.ts`, and
  T7's per-item count.
- **A clear is the `clear` of the first pass that draws into its target, never a pass of its own.** Each
  force band opens the force texture with a clear, limited to its rows by its scissor (luma applies the
  scissor before `gl.clear`); the nested springs pass clears its whole target after the predict has read it.
  A clear-only pass cost as much as a small draw pass.

The passes that are left are dependency chains, so they cannot be merged the same way: each reduction-tree
level reads the level below, the range query reads the tree, the latch reads the query, each coarser pyramid
level reads the one before (alternating between `Podd` and `Peven`), and each collision round reads the
previous round. Consecutive passes of a chain render into different textures, and WebGL cannot sample a
texture it renders into (a feedback loop), even another rectangle of it. Halving the tree chains needs two
levels per pass from a repacked atlas (#438).

## GPU layout stop: decided on the GPU once per tick, tagged with its schedule (#376)

The CPU layouts check `converged` after every tick. The streaming GPU layout learns its mean step only from
a readback several frames later, so a stop decided on the CPU would land a frame-timing-dependent number of
ticks late and the final layout would change from run to run. So a one-fragment **latch** pass after each
tick's reductions applies the CPU rule on the GPU (`network/gpu/stop-latch.ts`, `passes/stop-latch.ts`), and
the integrate passes everything through once it has latched. `stopArmed` (mode, spacing, settle ticks) is the
CPU half and arrives as one flag; `stepSettled` is the GPU half. Two things are easy to get wrong:

- **Evaluate once per tick boundary.** The reductions run twice between two integrates when a readback copy
  lands between ticks (it re-runs them for its stats) and the next prep runs them again. The latch runs after
  both, but only the first may evaluate the rule: a second one compares the step with itself (`step ≤ step`)
  and stops a layout whose step has just grown. The step itself is the same both times (velocities change
  only at the integrate), so evaluating once keeps the stop independent of when copies happen.
- **Tag the stop with its schedule.** The transport learns of a stop frames after the GPU latched it, and in
  between a drag may have started a new heat schedule. Every `cool` / `hold` starts a new epoch: the latch
  releases an older epoch's stop, the integrate freezes only for the current one (a drag that begins
  mid-tick integrates at once), and the stream ignores a harvested stop from another epoch. Without the
  check a stale stop ends the next re-cool at once (the stale-stop case in `gpu-stop.browser.test.ts`).

## GPU resources live on the render backend's device: release them BEFORE a swap (#311)

Anything built on `WebGLBackend.gpuDevice` (the GPU layout, later GPU-resident positions #184) belongs to
the backend that owns the device. `onBackendSwapped()` fires **after** `old.backend.destroy()`, so it is the
wrong place to free them. Use `onBeforeBackendSwap()` (`map/base-engine.ts`): it fires in `installBackend`
while the outgoing backend and its device are still alive, only for a real swap (not the first install, not a
superseded one). The network moves a GPU layout there (`WorkerLayoutHandle.moveDevice`, `gpu-transport.ts`):
it frees its textures and fences, then continues warm on the next backend's device promise
(`whenBackendSettled().then(gpuDevice)`, which also waits out an `"auto"` upgrade). Five things learned:

- **luma's `WebGLDevice.destroy()` only detaches the device from its context** (it clears the context's device
  slot; the context lives until GC). GL calls after it still work and still free memory, so a teardown after
  a destroyed device frees normally. A **lost** context is different: make no GL call at all (check
  `gl.isContextLost()` too — the `webglcontextlost` event is queued, so a teardown can run before it arrives).
- **luma 9.3.3's `WEBGLFramebuffer.destroy()` never deletes the GL framebuffer** (`super.destroy()` sets
  `destroyed` before the check that guards `deleteFramebuffer`; still so in 9.4.2). Every framebuffer d3gl
  destroys stays behind as an empty, storage-free GL name until its context is collected; the attached
  textures are freed. A leak test that spies `deleteFramebuffer` therefore always fails: count framebuffers
  through luma's `device.statsManager.getStats("GPU Resource Counts").get("Framebuffers Active")` and track
  textures, buffers and fences at the GL level (`gpu-swap.browser.test.ts`). luma's `statsManager` is one
  global object (`lumaStats`), not per device: its counts and its "GPU Memory" cover every device on the page,
  so read them before a second device allocates, or measure a delta.
- **Keep the engine's handle.** The drag session and the settle handler hold the layout handle, so a move keeps
  the same object and swaps what runs inside it; it replays a live drag onto the new run — except after a
  non-finite layout, where the drag may be what fed it the NaN (a NaN pin wedges the CPU worker too).
- **Never keep a reference to `graph.positions` across a layout start.** A worker start in shared-memory mode
  (cross-origin-isolated page) replaces it with a view of its `SharedArrayBuffer`, and a shared-mode pin sends
  ids only. A drag session that captured the array once kept writing held positions into a buffer neither the
  worker nor the renderer read after a move, so the held node froze. Read `graph.positions` at each use.
- **A move lands on something that is still changing; decide late and hand over complete state.** The engine
  adopts a worker's LOD tree the moment it lands and draws it, so a warm worker start (no seed frame) posts the
  tree with the geometry of the positions it continues from; before, all 99k aggregates read 0 for ~1 s at 325k.
  The continuation is worked out when the next run starts, not when the move does, because a drag can end
  while the device is pending (~200 ms for an `"auto"` upgrade). And `whenBackendSettled` re-waits while the
  swap token changes: an explicit pick ends an `"auto"` upgrade while the Canvas placeholder is still live.
- **A lost context throws only when luma builds a program it has not built before (#599).** luma caches
  shaders and pipelines per device, so after `loseContext()` a frame, a new lane of a primitive already drawn,
  or new data of the same kind passes silently; the overlay and `Failed to reflect WebGL uniform blocks` come
  from the first *new* program (in a test: directed data, whose arrow lane was never drawn). A test of the
  lost path must build one, or it passes on the broken code. The render backend checks `device.isLost`
  (`gl.isContextLost()`) before anything that draws or creates, calls `preventDefault()` on the event (Chrome
  refuses `restoreContext()` otherwise), and the engine redraws on `webglcontextrestored` through a backend
  swap on a new canvas, not on the restored one: luma's device state no longer matches the restored context.
  The backend it replaces calls `loseContext()` on that restored context (`releaseContext`): luma's
  `device.destroy()` leaves it alive until GC, holding one of Chrome's ~16 context slots. While lost, the
  backend keeps its CPU stash (`layers`, `order`, flags) current so `toSVG()` exports the latest state, and
  `toPNG()` throws. `dropGpuObjects()` forgets objects without destroying them, so luma's "GPU Resource
  Counts" stay high for a lost backend's objects. **In a test, Chrome refuses a `restoreContext()` called right
  after the loss event** (`INVALID_OPERATION`, nothing restored; it took ~1 s under load): retry until
  `getError()` no longer reports it (`restoreNow` in `network-context-loss.browser.test.ts`).

## GPU nested layout: dead passes hide behind complete fallbacks; fence what you time (#355)

The nested layout solves every module at once on the GPU (`network/gpu/gpu-nested-layout.ts`). Five things
cost time while building it:

- **A texture bound to any active sampler of a program while it is that draw's render target is a feedback
  loop, and WebGL drops the draw** — even when the shader's branch never reads that sampler at run time
  (it is active because some branch uses it). The nested reduction's mode 1 rendered into the segment
  table's `stats` while `u_segSum` (read only by mode 2) was bound to the same texture: every range query
  silently wrote nothing. Bind a stand-in for the unused sampler. Worse, the tests still passed: with a zero
  box every collision cell overflowed, and the grid's overflow fallback — the exact loop — gave the right
  answer, only slowly. **A complete fallback can mask a dead fast path**: test the fast path's own output
  (the composition test caught this one), not only the end result.
- **`gl.finish()` does not wait for the GPU on ANGLE Metal**, and neither does a `readPixels` from a
  framebuffer the measured passes did not write (it waits only for that resource). Timed that way, a
  336k-slot repulsion pass "took" 0.04 ms (it is 2.1 ms) and a compact tick 1 ms (it is 13 ms). To time
  GPU work, read one texel of the texture the measured work wrote last (everything queued before it
  completes first), or poll a fence across tasks.
- **Heavy-tailed radii defeat a single-scale collision grid** (fixed in #380, next section). Cells ≥ 2·r₉·PAD
  wide put dozens of small discs in a cell, and every slot near an overflowing cell took the exact loop:
  O(k²) in the largest module (one 60,000-child Zipf module: a 55 ms gather, frames stalling 157 ms). Sizing
  the gather's bands from that worst case removed the stalls but took the layout from 5.5 s to 39.5 s: the
  unsliceable P still overran its frame and the fence controller throttled the stream. The work had to be
  bounded, not sliced.
- **Row-major slots put different segments in one SIMD group, and it costs.** The slot atlas is
  `⌈√slots⌉` wide, so a 2×2 quad or a SIMD group spans rows that are hundreds of slots apart: different
  segments, with different loop lengths (exact loop, tile walk, collision fallback). Measured on the real
  GPU on the synthetic 100k-leaf map with a narrow atlas as the proxy for an 8×8-blocked mapping (a group
  then covers ≤ 32 consecutive slots): width 8 against 322 cuts an organise tick 2.2 → 1.5 ms and a compact
  tick 9.6 → 5.9 ms, with bitwise-equal output. At 325k the narrowest atlas that fits (width 24) gains only
  13-20%, and 1M cannot be tested this way. Measure a mapping change as a real blocked mapping (a define in
  the per-slot shaders, blocked uploads), not a narrower atlas: width 64 was *slower* than 322 at 100k.
  `gpu-nested-bench.browser.test.ts` (`PERF_BROWSER_N=<leaves>`, hardware-GL Chromium) times the solve.
- **A Jacobi update overshoots where the CPU's sequential one cannot, and the non-finite stop sees only
  an overflow.** The CPU applies a module's springs one link at a time, each a partial projection; the GPU
  applies all of a slot's at once. A hub whose disc is no larger than its neighbours' takes half or more
  of each link's correction, so its summed link share D grows with its degree, far past the ≈ 1.78 the
  momentum leaves stable. Directed flow makes such hubs: a directory page has many out-links but little
  in-flow, so its disc stays small (under undirected flow a hub's disc grows with its degree, so its share
  of each link shrinks as its links multiply). web-NotreDame's directed Infomap tree has 3,768 slots past
  the bound, up to D = 135 at 612 links: its solve overflowed float32 within 6 ticks and `"auto"` fell
  back to the worker. A hub moderately past the bound grows, then damps as alpha decays: the solve stays finite
  and silently loses the arrangement, so test link tightness and per-tick boundedness, not finiteness
  alone. The fix is a static per-slot relaxation `ω = min(1, NESTED_SPRING_GAIN_MAX / (α₀ · D))`, folded
  into the slot's CSR row once (`nestedSpringScale`, which derives the bound). A row cap at 1 was not
  enough: two linked capped hubs moving against each other have twice a slot's gain. For any new Jacobi
  term, bound its per-slot gain from the coupled operator (Gershgorin), not from the slot alone. Relaxed,
  the directed tree lays out in 1.6-1.9 s streamed on an M1 Max with the radius-class grid (every frame
  ≤ 10 ms at 120 Hz but the one that constructs the solve), linked siblings at 0.77 of the average pair's
  distance against the CPU layout's 0.97.

## GPU nested collision: bound the work, then the serial chain, then cost it by the work (#380)

The nested layout's collision (`network/gpu/passes/collision.ts`, plan in `network/gpu/collision-plan.ts`)
bins each disc at the scale of its own radius class: classes of halving radius, class cells of the class's
contact distance over 2^ρ (ρ = 1), nested by integer shifts of one finest-cell coordinate, hashed per
segment. A slot visits, per class, the cells its disc padded by the class's largest radius overlaps. What it
took to make that fast on the real GPU (M1 Max, ANGLE Metal), in the order it was found:

- **Real nested layouts end deeply overlapped — on the CPU too.** Two thirds of a 20,000-child Zipf module's
  discs have a sibling within half the padded distance at the end (CPU 67%, GPU 73%). So a class cell as
  wide as its discs' contact distance still holds dozens of them (up to 58 at 60,000 children), and a fixed
  K overflows whatever the cell size. Cells denser than K are **refined**: their occupants are binned again
  by 4×4 sub-cell into a second, smaller table (the scatter's vertex shader culls every other slot), and a
  visitor descends into them. Only a sub-cell with more than 12 — discs piled within an eighth of their
  contact distance — falls back to an exact loop, restricted to the work item's own cells. Size the
  sub-table with room: at 0.25 buckets per binned slot hash collisions made a 9-occupant sub-bucket (an
  overflow); at 0.5 the fullest held 8 over every compact tick of the real maps.
- **A GPU gather takes as long as its slowest fragment's serial chain, not its total work.** A large disc
  among small ones has thousands of cells to visit, or its whole segment to loop: one fragment doing it
  held the pass for 10-30 ms (a hash, then dependent random fetches, with nothing left to hide the latency
  once the rest of the pass was done), and 60,000-child loops lost the GL context to the GPU watchdog.
  Short-circuiting those loops halved the gather, which is how it was found. Every grid slot's search and
  every exact loop above 256 pair tests is **cut into work items** (32 class-cell visits or 256 pair
  tests), gathered in parallel into partial sums; each slot's own fragment sums them, or runs its exact
  loop when that is a single item. Weigh a cell visit in the exact-or-grid choice by its measured cost
  (~16 coherent pair tests): at 1:1, slots just under the threshold did k random lookups.
- **Cost the gather by its work, and cut its bands by it.** The frame budget costed the compact gather per
  leaf: 0.06× of the truth on a 20,000-child Zipf module (the fence gate blocked ~200 frames), 1.1× on 1M.
  The plan now estimates each slot's work (pair tests, and cell visits at 16), which fits the measured
  gather within ±8% on every map as 4 ms + 47 ps per unit; bands are cut at equal shares of it (rows would
  put the big module's work in the first band). The estimates handed to the budget are **half** the
  measured times, the factor the per-leaf model had on web-NotreDame's trees, which the two-frames-in-flight
  gate absorbs: those trees then pace as before (~1.9 s cold), every map streams without a blocked frame,
  and at a factor of 1 they took ~2.85 s. That factor is a pacing policy, not a measurement.
- **Measure new against old in one session, and subtract the fence wait.** Machine load moved timings by
  ±15% between runs; the fence-poll wait (`fenceSync` + `clientWaitSync` across tasks) adds ~0.7 ms per
  measurement, so N separately fenced bands look N × 0.7 ms slower than one. The CPU twin of the search
  (`gpu/__tests__/collision-twin.ts`) predicts the GPU's visits and fallbacks exactly — use it (and the
  layout's `collisionStats`) to test the fast path's own output, not only the result.

## GPU layout startup: luma links synchronously, so programs compile ahead, in parallel (#385)

A luma `Model` compiles and links its program in its constructor, and the main thread waits for it there. So a
solver built in one go compiled its programs one after another on the main thread, and with the driver's shader cache cold (a first visit, or the first run after the layout's shaders
changed) ANGLE Metal takes tens of milliseconds per program: the click that started a layout froze for the sum
(M1 Max, Chromium on ANGLE Metal, measured 2026-09-29 through `network().layout()`: a 1.3-1.9 s task from 552
nodes to 1M, flat and nested alike; 0.07-0.7 s with the parallel compile). Things to know:

- **Every layout pass builds its Model from a declared program** (`layoutModel(device, xxxProgram(...))`,
  `passes/fullscreen.ts`, the only way a pass builds one; there is no `fullScreenModel` any more), and each solver
  lists its programs from the same shape its constructor derives: `GpuForceLayout.programs(graph, options)`
  (`solverShape`: the springs, the reduction, the pyramid, integrate, repulsion, centering, the stop latch, and
  the seed's passes when `multilevel`) and `GpuNestedLayout.programs(plan, options)` (the reduction, the pyramid,
  repulsion, the nested springs, predict / integrate, the collision grid via `collisionGridPrograms(refine,
  stats)`, the composition for the tree's depth). `AsyncPositionReadback.programs(device, packed)` and
  `blendProbeProgram()` cover the readback and the probe. **A new pass or variant must declare its program and
  appear in its solver's `programs()`** — `gpu-startup.browser.test.ts` compares each list against luma's pipeline
  creations, and a program missing from it is compiled synchronously again (the cold freeze), not wrongly.
- **One pipeline for every GPU layout**: `compilePrograms` (`programs.ts`) links the run's list at once through
  `ProgramWarmup` (`KHR_parallel_shader_compile`), polls `COMPLETION_STATUS_KHR` once per animation frame, and
  calls back when all have linked, one failed, or the context was lost (`isContextLost`: a lost context never
  completes a link). The flat transport starts it inside `startGpuLayout`, after the coarsening; the nested one
  once its prep is back (its programs depend on the prep's plan: tile levels, link degrees, the tree's depth, the
  collision plan's refinement). The probe runs and the solver is built in the frame the compile ends; luma's relink
  of the same (luma-assembled) sources is then answered by the driver's cache.
- **During the compile the run's handle is a placeholder** (`GpuLayoutRun.compiling`): `transport` reads `"gpu"`,
  a drag is replayed onto the run when it is built (`adopt`), a stop cancels the compile and frees the
  coarsening, `moveDevice` abandons it and begins again on the next device (with the continuation it had), a lost
  context continues on the worker (a fault: it warns under `"auto"` too), and a failed link falls back with one
  warning. Keep new startup work inside `launch()` / `build()`: anything that needs the solver goes in `build()`.
- **The list reads no edge**: the flat springs' variant (hub rows or not) comes from the degrees the graph already
  holds (`hasHubRows(graph.csr.degree)`, `springVariant`); the nested one counts the plan's links, which the prep
  produced (O(slots + links)). Do not list both variants to skip the read: each unused program adds its compile
  to a cold start's first frame (ANGLE Metal's parallel compile is far from free per program).
- **Programs are compiled once per device**: luma keeps pipelines for the device's lifetime, and the device's
  record of built programs (`noteProgramBuilt`) skips the compile on a later layout. Solver *resources*
  (textures, CSR) are still rebuilt per layout.
- **Nothing is decided or said before the run is known to stay on the GPU.** The transports check a device's
  cached probe record first (`cachedGpuCaps`, else `gpuStaticCaps`: features and limits only), so a device whose
  float-blend probe failed falls back at once instead of compiling; the probe itself runs after the compile.
  Warnings about a coarsening worker that could not start, and an unarmed LOD relay's failure, wait until the
  stream exists (`LODRelay.arm()`), since a fallback runs the worker's own layout and tree.
- **The headless shell the browser tests run on (SwiftShader) has no `KHR_parallel_shader_compile`**: there the
  run builds at once, as before, and the tests fake the extension on `WebGL2RenderingContext.prototype` to cover
  the parallel path (`__tests__/_parallel-compile.ts`: every program completes once `polls` completion queries
  were asked in all, as programs linking side by side do, or on `release()`). The real path is measured on
  hardware (`channel: "chromium"` with `--use-angle=metal --enable-gpu --ignore-gpu-blocklist`); a cold run there
  needs the Chrome for Testing GPU helper's Metal caches (`$(getconf DARWIN_USER_CACHE_DIR)com.google.chrome.for.testing.helper/com.apple.metal{,fe}`)
  moved aside for the run.

## Host sizing: backend canvases are OUT OF FLOW (#39, re-confirmed in #273)

`makeCanvas` (`map/backend-factory.ts`) gives every backend `<canvas>` `position:absolute; top:0;
left:0`, and the engine constructor promotes a `static` host to `position:relative`. **A backend
canvas therefore contributes nothing to layout, on any backend, at any point in the lifecycle.**
Consequences worth remembering before "fixing" a layout complaint:

- **A late-arriving WebGL canvas cannot flush page content down.** That was the pre-#39 symptom and
  it is gone. Measured across `webgl` / `canvas` / `auto` × all three `resolveSizing` modes: the
  offsetTop of a sibling after the host is identical before construction, synchronously after it,
  after `whenReady()` and after the `"auto"` upgrade settles. Guards:
  `map/auto-layout-shift.browser.test.ts` (incl. a pure-DOM control showing an in-flow canvas *would*
  shift by its full height, ×2 while two coexist) and `react/host-layout-shift.browser.test.tsx`.
- **The host box comes from CSS, never from the canvas.** The React wrappers always emit one
  (`react/host-style.ts`), and `aspectRatio` mode has `resolveSizing` write `width:100%` +
  `aspect-ratio` on the host — synchronously, inside the constructor, so any reflow it causes is
  paid before the first paint and is backend-independent.
- **A bare host in fixed (`width`+`height`) mode gets NO CSS from the engine**, so an unstyled
  `<div>` collapses to zero height and the map overlaps whatever follows it. Stable, not a shift —
  but it is why examples and docs always size the host.

## Pan vs node-drag: ONE gate, and the zoom filter is on the wheel path (#140, #178)

Two listeners decide who owns a press, and they must agree. d3-zoom starts a pan from its
`.filter()` on **`mousedown`**, while node-drag starts from `onPointerDown` on **`pointerdown`**.
Both call the one predicate `BaseEngine.grabTarget(e)`. They used to carry separate modifier checks,
and they drifted apart: the filter ignored ⌘, so a ⌘-drag on a node was declined by d3-zoom and
skipped by node-drag, and nothing happened. Don't give either listener its own modifier logic again.

- **The force-pan modifier** (`map/pan-modifier.ts`, `PAN_MODIFIER`) is ⌘ on Apple platforms and Ctrl
  elsewhere, detected once. It is not an option. The protected `panModifier` field exists so a test
  subclass can pin the other platform's key (`network/__tests__/network-force-pan.browser.test.ts`).
  Ctrl can't be the key on a Mac, because ctrl-click opens the context menu there. That's also why
  d3-zoom refuses Ctrl by default, and the filter re-admits it only where Ctrl is the pan key.
- **d3-zoom runs the filter on every wheel tick**, which puts it on the zoom path. Keep the
  `press` type guard ahead of `grabTarget`, so a wheel event never reaches `pickDraggable`. On a
  `pickLinks()` lane, a node miss in that pick is a synchronous GPU readback. The force-pan test
  counts draggable picks across a wheel sweep (expected: 0), and removing the guard makes it fail
  with 8.
- **A mouse press is not a gesture until it moves the view.** d3-zoom emits `start` on every
  mousedown its filter admits, moved or not, and the gesture boundary is expensive:
  `setInteracting(true/false)` clears hover, re-pushes hideOnInteraction layers (O(all retained
  drawables), twice), snapshots and settles the pass-through surface, releases a streaming
  fit-on-layout, and on a Canvas/SVG network the end re-registers the whole Scene (1.3 s per click
  at 50k nodes / 100k edges). So `enableZoom` defers a `mousedown`-sourced start to the first
  `zoom` event that changes the transform, and a click that never moved opens no gesture. Wheel,
  dblclick and touch starts still open at once (a programmatic re-seed opens none, #309). This
  matters more since #178 lets a ⌘/Ctrl-click, the multi-select toggle, through to d3-zoom.
  Guarded by the `opens NO gesture` cases in `network-force-pan.browser.test.ts`, which count
  `setInteracting(true)` and `syncScreenGeometry()` on all three backends.
- Touch is still unresolved: a `touchstart` has no `button`, skips the gate, and pans while
  `onPointerDown` grabs the node (#301).

## What the Scene hands out is SHARED, not a snapshot (#207, #208, #280)

Every array `Scene` returns is owned by the Scene and reused across calls — `styleTables()` and
`buffers()` give live subarray views of the typed storage (#207), `flagsView()` one persistent
`Uint8Array` (#208), and since #280 `drawables()` gives a **retained `DrawableVector[]`** and
`buffers().pointCenters` a retained `Float32Array`. The engine calls all of these once per layer on
every `pushLayers()`, so anything rebuilt per call is an O(total drawables) cost paid before a
backend sees it. Consequences to keep in mind:

- **Never grow or reorder an array the Scene handed you.** `CanvasBackend.appendToLayer` pushes the
  append TAIL into the array it already holds — which is the Scene's. That only works because
  `Scene.appendToGroup` **drops** its reference rather than growing it, handing ownership over; the
  next full `drawables()` builds a fresh one. Growing it on both sides double-counts the tail.
- **`DrawableVector` stores style as plain data**, so retaining it means re-applying later
  `setFill`/`setStroke`/`setFlag`/`writeDeclutterFlags` writes. Those bump a per-group `styleEpoch`
  (O(1) — `writeDeclutterFlags` bumps **once** for the whole pass, deliberately: patching the
  vectors inside that loop would put an O(drawables) object-write on every zoom frame, exactly what
  the #208 flags-only path exists to avoid), and `drawables()` resyncs in place, reusing the objects
  AND their colour tuples, when the epoch has moved.
- The one sanctioned mutation from outside is a backend's flags-only fast path writing `flags` from
  the Scene's own live flags table (`Canvas`/`Svg` `updateLayerFlags`, `WebGLBackend.toSVG`) — it
  writes the value the Scene already holds, so it can only bring the view into sync.
- Adding a per-call rebuild back into any of these is a push-path regression, guarded by
  `core/__tests__/vector-view-perf.test.ts` (1M, ×20 pushes) and
  `map/push-layers-perf.browser.test.ts` (the real `pushLayers`, on Canvas and WebGL).
- **A backend keeps the old geometry alive until its next `setLayers`**, so rebuild several layers in one
  `BaseEngine.replaceLayers()` (#290, #360). It empties the backend, builds every layer, then pushes once. A
  push uploads every layer, so `registerLayer()` per layer costs layers × all layers; one push without the
  release holds two whole scenes. Highest live heap during one `network()` position frame, 20k nodes / 40k
  links (forced GC and precise heap counters after each Scene group, before each hit index is replaced and
  before each push):

  | | Canvas, LOD off | SVG, LOD off | Canvas, all leaves | SVG, all leaves |
  |---|---|---|---|---|
  | at rest | 79 MB | 83 MB | 91 MB | 91 MB |
  | push after each layer (before #360) | 107 MB | 111 MB | 122 MB | 122 MB |
  | one push, backend still holding the old layers | 110 MB | 114 MB | 123 MB | 123 MB |
  | `replaceLayers()` | 92 MB | 95 MB | 107 MB | 107 MB |

  The same for a rotating globe, 200k vertices in 4 layers (forced GC, precise heap counters; at rest
  the map holds 75 MB, on WebGL 123 MB with its CPU-side copies):

  | | Canvas | WebGL | SVG |
  |---|---|---|---|
  | push after each layer (before #290) | 94 MB | 144 MB | 94 MB |
  | one push, backend still holding the old layers | 149 MB | 197 MB | 149 MB |
  | `replaceLayers()` | 76 MB | 76 MB | 76 MB |

  The release itself takes no measurable time (95 ms a network frame on Canvas and 170 ms on SVG, with or without it).

## Continuous input draws once per animation frame (#367)

A wheel burst, a pan's mouse moves and a node drag's pointer moves can deliver several events inside one
frame, and a network frame at scale (LOD cut + declutter + super-edge gather + render) costs tens to
hundreds of ms. So **no continuous-input handler draws**: `BaseEngine`'s d3-zoom handler records the latest
transform, a subclass records what moved and calls `requestRedraw()`, and ONE engine frame
(`runFrame`) draws the latest transform and the subclass's `drawFrame()` together — one lane emit, one
render, however many events and sources (a streamed layout frame included) were pending. Rules that keep it
correct:

- **The drawn state is what `pick` answers against.** `this.transform` and each lane's `visible` set move
  only when a frame draws, so a pick between an event and its frame hits what is on screen.
- **A programmatic view change draws at once** and drops a pending gesture transform (the latest wins). The
  drop lives in `syncZoomToView()`: once d3-zoom is re-seeded to the current view, a transform it reported
  earlier is stale, so a subclass that sets the view directly (the network's streaming fit) drops it too.
- **A gesture frame that draws with a redraw skips `setTransform`** (the subclass's `drawFrame()` renders), so
  put what every view change must do to subclass state in an `adoptTransform()` override, not a
  `setTransform` one (the network releases a streaming fit there), and have `drawFrame()` re-emit every
  dynamic lane it owns and re-place its labels.
- **Map the pointer through `latestTransform()`**, not `this.transform`, where input places something in world
  space (a drag move between a wheel tick and that tick's frame); `pick` and a grab's hit use the drawn view.
- **Draw, don't defer, where you already are in a frame or must settle**: a d3-zoom transition tick (its
  source is the `dblclick`), a subclass's own rAF loop (a position transition, a force-drag tick) and a
  gesture's `end` call `flushFrame()`, which draws what is pending right now instead of a frame late.
- **Withdraw a request whose state is gone** (`withdrawRedraw()`, e.g. a halted layout's streamed frame).
- **A globe's rotation re-projects in its frame (#290)**: the drag and wheel handlers only move the projection,
  and `GeoMap.drawFrame()` rebuilds the visible layers, O(their vertices), then pushes once, through
  `replaceLayers()` (why, and what it saves in memory: "What the Scene hands out is SHARED"). One frame, projection to submitted draw (M1 Max under
  load, headless Chromium, 960×600, one layer of filled and stroked 50-vertex polygons over the whole sphere,
  median of 7):

  | vertices | Canvas | WebGL | SVG |
  |---|---|---|---|
  | 10k | 7 ms | 6 ms | 6 ms |
  | 50k | 22 ms | 23 ms | 27 ms |
  | 200k | 76 ms | 90 ms | 112 ms |

  So a frame passes 16 ms at roughly 30k vertices; `hideOnInteraction` is what keeps a denser layer out of it.
  Before #290, 8 moves in a frame cost 8 of these, and the 50k vertices split over 4 layers cost 42 ms (WebGL)
  and 46 ms (SVG) per move, where one push costs 25 and 28.
- Guards: `map/zoom-coalesce.browser.test.ts` (base engine), `map/geo-rotation-perf.browser.test.ts` (globe),
  `network/__tests__/network-input-coalesce.browser.test.ts` (WebGL/Canvas/SVG) and the ≈1M per-frame guard `network-input-coalesce-perf.browser.test.ts`.

- **A hover change on Canvas/SVG repaints only the overlay slot (#519)**, never the scene: the engine hands
  hover/`highlight()` overlays to `Backend.setOverlays` (not `setLayers`) and calls `renderOverlays()`. Canvas
  keeps the pixels under each overlay's bounding box (`overlayBounds`, a `drawImage` copy, not `getImageData`)
  and puts them back on the next change; SVG rewrites one group between the scene and the labels. Anything
  that paints onto the live Canvas without a clear (`appendToLayer`, `drawPassThrough`) must `liftTop()`
  before and `paintTop()` after, or the next hover change puts stale pixels back over the new shapes.
  On Canvas the overlay sits over the placed labels (WebGL's HTML labels sit over it): keeping them on top
  would mean repainting every placed label per change. Guard: `network-hover-slot-perf.browser.test.ts`.

## Curve bake tolerance is per DRAWABLE (#45, #283)

Curves are flattened once, at `Scene.group()`, and the view only scales the result — so the right
tolerance depends on how a drawable is *drawn*. World-scaled geometry bakes at the engine's
`curveTolerance` (world units). An **anchored** drawable in a `sizeMode: "screen"` layer is drawn as
`anchor′ + (p − anchor)` — its offsets are **pixels** — so it bakes at
`anchoredCurveTolerance(curveTolerance, true)` = `max(curveTolerance, 0.25)`; refining it buys nothing.

- The Scene stays unaware of render modes: the caller passes `scene.group(name, build,
  { anchoredTolerance })`, and `addDrawable` picks `anchor ? anchoredTolerance : tolerance`. The
  engine derives it from `spec.sizeMode` in `BaseEngine.groupOptions` — the same field every push
  hands the backend, so bake and draw cannot disagree.
- **Direct Scene users must keep the two in sync themselves.** The backend-equivalence harness
  passes `sizeMode` only at render time (`layerOf(scene, name, { sizeMode })`); a group baked with a
  px `anchoredTolerance` but rendered `"world"` would show facets under zoom.
- A per-group override keyed on `sizeMode` alone is wrong: a screen layer drawn **without** anchors
  is world-scaled and must refine.
- The WebGL export twin (`pieToDrawables`) applies the same rule, so a network pie's WebGL and
  Canvas/SVG exports bake identically. Not yet covered (#310): bent links / half-arrows in the export,
  `expandStroke`'s round joins/caps, and the **mirror-image** case on the Scene path — screen-mode
  half-arrows are solved in px, scaled ÷k to world (`emitHalfLinks`, `bake = k`) and then recorded at
  the *world* tolerance, so their bend facets at `curveTolerance·k` px after each zoom-end re-bake.
  Since #542 the same holds for whole arrows and headed loops (`traceArrowOutline`,
  `traceLoop(Half)ArrowOutline`): their edges are cubics the recorder flattens, no longer 24 fixed
  samples, so a screen-mode arrow's point count and facet size follow `curveTolerance·k`.
- Guards: `core/__tests__/curve-tolerance.test.ts`, `network/__tests__/pie-instances.test.ts`,
  `map/curve-tolerance.browser.test.ts` (per-layer counts on all three backends + pixel identity).

## A loop's shape must come from its stored offsets, never from `centre + offset` (#505, #542)

A self-link loop is one instance of the `loops` layer (`InstancedLoopsData`, drawn on WebGL by its own lane, `InstancedLoops`,
`INSTANCED_LOOP_VS`): its node centre, and its two rim ends as float32 offsets from it (`startOffsets` /
`endOffsets`). The loop is short and sits beside its centre, so `(c + to) − (c + so)` in float32 is rounding noise
around a far larger `c` (in world mode that once bowed a loop level with its neighbour, a vertical chord, INTO its
node). So every shape decision reads the offsets alone:

- the shader takes `D = endOffset − startOffset` (exact: both ends share one centre), recovers the loop's centre
  frame from it (`n = cot α·⟂(D)/2`, `u_loopCot`) and the radius `r = |n − D/2|`; the straight pieces are
  `max(u_loopHead, 10·∛w)` in every variant (`loopPieceLength`, `u_loopHead` = `2·arrowSize`), the head that long
  (`u_loopHead`, or the half-arrow band's `10·∛w` with `u_loopHalf`) sits at the end piece's end, and the cubic's arms
  are `u_loopLeg·r`: per-layer uniforms, no per-loop column;
- the CPU twins (`core/loop-drop.ts`: `traceLoop`, `traceLoopArrowOutline`, `traceLoopHalfArrowOutline`; the Scene
  writers in `network/self-loops.ts`, `loopsToDrawables` for `toSVG()`; `loopArrowOutline` / `loopHalfArrowOutline`
  are test-only sampled reference outlines that no renderer calls) recover the same frame from the same two ends with
  `spreadCot`, and the side of a half-arrow loop's band is fixed by the loop's own travel (always its outside), so
  there is no sign for the CPU and the GPU to derive separately.

Rule: whenever the CPU pre-computes a value the GPU re-derives, derive both from the same stored values, never from
a double-precision angle or a difference of large coordinates. Guards: `network/__tests__/self-loops.test.ts` (the
teardrop, arrow and half-arrow outlines and the centre solve) and `network-self-loops.browser.test.ts` (a half-arrow
loop level with its neighbour bows outward, WebGL world mode).

## Pass-through layers share ONE accumulation surface (#110)

Every pass-through (`passThrough: true`) layer draws into a **single** shared surface — the WebGL
backend's one `PassThroughGL` framebuffer, the Canvas backend's main canvas. There is no
framebuffer per layer, deliberately: an offscreen RGBA8 surface costs width×height×4 bytes (a
1920×1080 layer ≈ 8.3 MB) and nothing in the product registers more than one pass-through layer.
The consequences are contract, not incidental:

- **The clear is CYCLE-scoped, not layer-scoped.** `BaseEngine.repaintPassThrough()` takes no layer
  name: it walks *every* pass-through layer in declaration order, and only the first
  `drawPassThrough` of that pass uses `"replace-first"` (which clears — WebGL: the PT framebuffer;
  Canvas: the whole canvas, then redraws the retained base). Everything after it uses
  `"replace-rest"`. Re-introducing a per-layer `"replace-first"` makes the second layer's repaint
  silently erase the first — no error, no warning, wrong output. That was the #110 bug, and it hit
  **both** backends, so don't reach for a backend-local fix.
- **A pass-through layer cannot be repainted alone.** The surface has no per-layer channel to
  erase, so any single-layer invalidation (`recolor()`, re-declaring the layer, `setSize`, a settle
  transform, a backend swap) repaints the whole set: O(sum of all pass-through layers' items).
  Appends are exempt — they never clear, so `handle.append()` stays O(new).
- **Per-layer state lives in a name-keyed map on each backend** (`ptLayers`), never in a single
  field. `sizeMode` used to be one `ptScreen` boolean on `WebGLBackend`, overwritten by whichever
  layer registered last.
- Guards: the `multiple pass-through layers (#110)` suite in `map/passthrough.browser.test.ts`
  (both backends, real pixels) and `map/passthrough-multi-perf.browser.test.ts`, which pins the
  memory decision as a number — registering layers 2..4 must allocate **zero** extra framebuffers
  and textures — plus "a gesture frame re-projects nothing", "a settle is O(total), not
  O(layers × items)" and "a resize re-creates ONLY the ONE surface (zero new GL buffers) and
  refills it in one cycle" (#293, on a Plot).
- **The surface follows a resize** (#293): `WebGLBackend.resize()` calls `PassThroughGL.resize()`,
  which re-creates only the FBO and updates the screen-mode `u_viewport` (Models and scratch
  buffers stay — a destroy-and-rebuild also makes exactly one framebuffer, so leg D counts GL
  buffers to tell them apart). The new surface is empty; `setSize()` repaints right after — one
  cycle on a Plot or a pass-through-only GeoMap, R+1 on a GeoMap with R retained layers (#302). It
  is still **CSS px**, so it is upscaled on HiDPI (#300). Pixel guards: the `#293` suite in
  `map/passthrough.browser.test.ts` (both backends; screen-mode edge probes catch a stale
  `u_viewport`).
- **Mid-gesture draws are only right on the FIRST slice.** WebGL records the snapshot-pan reference
  (`fboRef`) on the `"replace-first"` draw alone; a later slice of a cycle started mid-gesture
  (`setSize`/`recolor`/registration over more than `PT_CHUNK` items) and a mid-gesture `append()`
  rasterize at the live transform and are offset by the gesture delta until settle (#306). Canvas
  drops pass-through pixels after a mid-gesture resize instead (#303).

Still unimplemented for pass-through, and unrelated to the above: `clipTo` (accepted and ignored
on both backends).

## Backend compositing equivalence (READ before touching the WebGL renderer)

WebGL, Canvas, and SVG must composite a layer **identically**. The reference is the
**painter's model**: for each drawable in order, fill then stroke (Canvas
`drawShapes` / SVG document order). So a later drawable's fill correctly occludes an
earlier drawable's *border* where they overlap.

`GroupRenderer` (`webgl/renderer.ts`) therefore packs fill **and** stroke into ONE
geometry pass whose index buffer is ordered **per drawable** —
`fill_d, stroke_d, fill_{d+1}, …` — and draws it in a single indexed call (WebGL
blends primitives in index order). An `a_isStroke` attribute picks the fill vs stroke
color table in-shader; both tables stay `drawableId`-indexed. **Do not** split this
back into separate all-fills-then-all-strokes passes — that puts every border on top
of every fill and diverges from Canvas/SVG (issue #41). `GroupBuffers.ranges` carries
the per-drawable fill/stroke slices the interleave needs.

**Stroke joins/caps** must also match. WebGL `expandStroke` (`core/stroke.ts`) tessellates
**miter** joins (bevel fallback past the miter limit), **round** joins (an outer-side arc
fan), and **square/round** end caps (open subpaths only — a quad or a semicircle fan, built
at geometry time, no per-frame cost). `lineJoin`/`miterLimit`/`lineCap` thread from the layer
options through `DrawableOpts` → `expandStroke` and onto `DrawableVector` so Canvas
(`ctx.lineJoin`/`miterLimit`/`lineCap`) and SVG (`stroke-linejoin`/`-miterlimit`/`-linecap` in
`svg/serialize.ts`) render the same corners/ends. Pin them explicitly on every backend — the
native defaults differ (Canvas miter limit 10, SVG 4, and WebGL used to bevel everything).
**Default join is `bevel`.** Each join emits ONLY outer-side geometry (the inner side is
already covered by the two overlapping segment quads); a miter REPLACES the bevel rather than
stacking on it. This matters for **translucent** strokes — redundant overlapping triangles
would double-blend (darken) at joins. A residual remains: the segment quads themselves overlap
on the inner side of sharp turns, which only single-coverage rendering (stencil/RTT —
incompatible with the batched single-pass painter order) would fully remove. It's ~0.4%
(position-tolerant) and opaque strokes are unaffected. luma.gl has no high-level arc/stroke
primitive to lean on — strokes are flattened to polylines (`PathRecorder`) and triangulated here.

**A bordered circle is ONE stroked ring on every path — never two stacked discs (#200, #269).**
Encode it as a single circle on the ring centreline: radius `r·(1 − b/2)` with `stroke-width = r·b`,
so the stroke covers `[r·(1 − b), r]` and the fill shows through inside it. That is what the
instanced-circle fragment shader paints, so all three backends agree — `circlesToDrawables`
(`core/instanced-vector.ts`) for the WebGL export, `traceFrontierGlyphs` + `emitNodes` and
`traceFrontierHalos` (`network/glyphs.ts`) for the retained Scene behind Canvas/SVG, via
`GroupBuilder.point(id, x, y, radius, lineWidth)`. The module-boundary rings (`traceBoundaryRings`, #329)
use the same `point` encoding in a **world** layer, for a reason worth keeping: first traced as an
`arc` path, the Scene flattened each ring to ~16 segments while WebGL exported an exact `<circle>`, and
the export pixel diff measured 1% (world) to 13% (a 2px screen ring). A `point` stays a true circle on
every path (0 in the harness).

The Scene path used to stack a border disc under a smaller fill disc. Identical for an **opaque**
fill, wrong for a **translucent** one: the fill disc composites over the border disc, so the ring
colour bleeds through the glyph's interior (12.1% of the frame in the harness). Do **not** re-derive
a bordered glyph as two discs on any backend. Two guards:
`network/__tests__/network-export.browser.test.ts` asserts both paths export the same `<circle
r stroke-width>`, and the harness case below pixel-diffs the instanced lane against the Scene twin.

One residual, inherent to fill+stroke: a circle's stroke **straddles** its path, so the ring's inner
half (`[r·(1 − b), r·(1 − b/2)]`, ~23% of the disc) lands on the fill. With an opaque ring that is
invisible (0 mismatching pixels measured); with a **translucent** ring it double-blends there —
~1.16%, the #46 translucent-stroke residual in circle form, pinned by the #155 harness case at <0.02.
Removing it needs a fill radius decoupled from the stroke radius, i.e. two drawables again, which
loses the single-composite property that matters more.

**The WebGL *Scene* point pass ignores a circle's `lineWidth`** (it draws the fill disc only, from
`pointCenters`) — see #276. Not reachable in the product: the network, the only ring producer,
renders through the WebGL *instanced* lane and only builds the Scene for Canvas/SVG. But a
ring-encoded circle put in a Scene and rendered through WebGL loses its ring, so keep harness cases
for it on the instanced-lane-vs-Scene-twin comparison (as `fadedGlyphs` / `translucentBorderedGlyphs`
do), not on the three-way Scene diff.

**`toSVG()` is also the typed probe for "what did the WebGL lane actually emit".** `pushExportGeometry`
(`map/base-engine.ts`) re-runs the *same* `lane.update(transform, w, h)` that `emitInstancedLane` pushes
to `setInstancedLayer`, so counting elements in the exported document is a deterministic assertion about
the real emit — no `as unknown as { handle: … }` backend spy, no `any`. Prefer it whenever a test needs
to prove a layer was (or was NOT) pushed on **any** backend; it makes the same assertion portable across
WebGL / Canvas / SVG in one loop (see `network/__tests__/network-links-none.browser.test.ts`, #157).

Guard it with the **backend-equivalence harness**
(`map/__tests__/backend-equivalence-harness.ts` + `map/backend-equivalence.browser.test.ts`):
it renders a Scene through both backends and pixel-diffs them (cases: overlapping bordered
shapes for draw order, thick polylines for joins/caps, a translucent-fill bordered glyph for the
ring encoding). Use a **position-tolerant** diff
(radius ≥ 1) — WebGL's tessellated stroke and Canvas's native stroker land ~1px apart along
edges, so an exact-position diff reports ~6% noise that isn't a real divergence. The live
`website` "Backend equivalence" example renders both scenes in all three backends side by
side with synced zoom for eyeballing.

**The render diff does NOT cover the WebGL *export* (#271).** The network's glyphs live in
GPU-instanced lanes with no retained Scene, so `toSVG()` rebuilds them through
`core/instanced-vector.ts` — a converter the draw path never runs. Element-count tests agree even
when a coordinate is wrong, so exports get their own pixel diff:
`map/export-equivalence.browser.test.ts` rasterises the WebGL and Canvas `toSVG()` for the same
view (harness helpers `rasterizeSVG` / `diffExports`) and diffs them position-tolerantly. Two
rules when extending it:
- **Run every case at ≥ 2 zoom levels, and run the `world`-`sizeMode` twin as a control.** The
  screen-mode *bake* is the risky branch — the arrow setback and half-arrow taper/tip are
  constant-**pixel** terms, non-linear in `k`, so they must be solved in pixel space at the export
  `k` and emitted ÷k. At `k = 1` the bake is the identity and proves nothing; in `world` mode
  `bake = 1` and the bug cannot appear, which is exactly what makes it a control.
- **Keep the background transparent** so `considered` counts ink, not the viewport — the fraction
  then reads as "share of the drawing that moved". Both documents go through the *same*
  rasteriser, so the noise floor is 0 (measured 0.00000 on all 16 cases), unlike the
  cross-rasteriser render diff. Don't import the render diff's looser thresholds here.

Bordered nodes are deliberately kept out of that diff (the ring-vs-stacked-discs divergence above);
fold them in when #269 converges the two encodings.


**A pie shows a default-shade border through it (#507).** In a state network's physical view, with a flow
border or node border and no colour given, each pie wedge spans the node's full radius and its outer band, from
`r · (1 − b)` out to `r` (`b` = the node's border fraction, the node lane's `borders` column), is the wedge's
own colour with RGB × `BORDER_DARKEN` — as a single-module disc's ring is its fill's. WebGL does it in the pie
shader (one `a_border` float per wedge, the circle's `r > 1 − border` test); Canvas/SVG and both `toSVG()`
exports draw each wedge as two drawables, its inner sector then its band as an annular sector
(`tracePieSector`, core/instanced-vector.ts, shared by `tracePieWedges` and `pieToDrawables`), so no area is
painted twice and a dimmed (translucent) wedge composites as the shader's single fragment does. Both borders'
default shade is the same `BORDER_DARKEN` (0.62); with a flow border the node border is not drawn, so the flow
border's factor applies. A border with an explicit colour keeps the pie inside it, at the node's inner radius. The vector
band's edges are flattened at bake time (world tolerance), so at a deep zoom Canvas/SVG show facets the shader
does not.

**A whole arrow is ONE shape (#542).** A directed `line` link (an `arrows` instanced layer) is drawn as its
shaft trimmed at the head's base plus the head, never as a line with a head stacked on it: ONE triangle strip
per instance on WebGL (`INSTANCED_HEAD_LINE_VS`, the line lane with its head), ONE filled closed outline on
Canvas/SVG and in `toSVG()` (`arrowOutline`, core/arrowhead.ts, via `emitArrowLinks` / `traceSuperArrowLines`
and `arrowsToDrawables`). Stacked, a translucent link double-blends where the head overlaps the shaft and the
backends disagree there. Self-link loops follow the same rule: each loop is ONE instance of the `loops` layer, its
`head` (`none`, `arrow` or `half`) part of the same strip, and ONE outline on Canvas/SVG (core/loop-drop.ts). Do not
reintroduce a separate head primitive drawn over a line.

**A disc's edge is a coverage ramp, never a `discard` (#570).** Every disc shader (`POINT_FS`, `INSTANCED_CIRCLE_FS`,
`INSTANCED_PIE_FS`, webgl/shaders.ts) covers its edge over one *device* px from `v_radiusPx`, and its quad grows by
half a device px (`discGrow`) so the ramp's outer half is rasterized. MSAA cannot do it: it smooths triangle edges,
and a disc's quad edges lie outside the disc, so a `discard` keeps or drops whole pixels at any devicePixelRatio. A
new disc shader takes `DISC_VS` / `DISC_FS` or it stair-steps again. The ramp's width needs the target's device px
per CSS px (`u_pixelRatio`; `u_viewport` is CSS px), which `WebGLBackend.syncPixelRatio` pushes only when the drawn
target's ratio changes (the screen, the `readPixel` FBO, the globe bake). A ring and its fill meet over the same
ramp, mixed premultiplied (a transparent fill must not darken a module ring). A pie's straight edges use the signed
distance to the *nearer* edge, capped by the wedge's (and the gap's) width: half-plane min/max seams a single-wedge
pie and is wrong near a half-turn wedge. The pass-through surface holds premultiplied colour, so its blit adds it
with source factor ONE (`BLIT_BLEND`); `src-alpha` darkened every partly covered pixel.

**The WebGL export is its screen (#569).** `toPNG()` renders and copies the canvas in the same task (`canvasToPNG`,
webgl/png.ts): device-px size, the screen's MSAA, straight colours (`drawImage` un-premultiplies). For tests: the
export's triangle edges carry 4× MSAA's levels (64/128/191) where Canvas grades exactly, so WebGL-vs-Canvas stroke
and clip diffs take `colorTolerance: 64` (`MSAA_EDGES`) rather than a looser fraction, which would let a bevelled
round join through (it scores 0.7%). Exact-position edge comparisons use `edgeError` and bound the mean: headless
Canvas draws a circle ~0.1 px small and 0.05 px low while WebGL's is exact, and Scene arcs flatten at 0.25 CSS px
(0.5 device px at dpr 2) unless the twin is built finer. A canvas with no layout box (hidden, or not in the
document) gets a 1×1 drawing buffer from luma's ResizeObserver a frame after creation, so `toPNG()` sizes the buffer
to CSS × devicePixelRatio first, as `resize()` does. Emulate HiDPI in a test by overriding `window.devicePixelRatio`
(`withDevicePixelRatio` in the equivalence harness), never by pre-sizing `canvas.width`, which that step undoes; and
read a detached canvas's screen in the same task as the render that drew it.

## LOD declutter can hide a non-overlapping module aggregate in a small graph, by design (#512)

**Rule.** LOD declutter (`declutterFrontier` → `declutterScreen`, shared by WebGL, Canvas and SVG) hides a
frontier glyph when its centre lies within `spacing·(rᵢ + rⱼ)` of a kept glyph. The default
`declutterSpacing` is **2**, so kept glyphs keep a gap around them and the links between them stay visible.
`declutterSpacing: 1` hides only real overlaps; `declutter: false` hides nothing.

**Cost.** In a small graph a whole module aggregate that overlaps nothing can be hidden. The #512 case: a
4-node graph with two modules, each collapsed to one aggregate (radius `sqrt(Σ r²)` = r·√2); one aggregate
is hidden from `nodeRadius` ≈ 8.7 up although the two are ≈ 15 px apart at r = 12. This was kept on purpose
(the default stays 2).

**Consequence for tests.** A test that needs every LOD glyph drawn sets `declutter: false` (or
`declutterSpacing: 1`) explicitly rather than picking a radius small enough to dodge the exclusion
(`network-node-border-shade.browser.test.ts`). A perf-guard reference implementation that mirrors
`declutterFrontier` must mirror the default too (`frontier-perf.test.ts`).

## The LOD cut treats glyphs at the declutter spacing, threshold included (#561)

**Rule.** The cut and the declutter must agree on how big a glyph is, or declutter hides glyphs the cut just opened,
with every link touching them. `lodSpacing(declutter, declutterSpacing)` is that one factor (the declutter's
spacing, default 2; 1 with `declutter: false`): the crowding measures radii × spacing (`crowdingOptionsOf`, which
also scales the horizon) and the cut's threshold is `expandPx × spacing` (`CutOptions.spacing`). Scaling *both*
makes the cut at zoom `k` the spacing-1 cut at `k / spacing`, and declutter at that spacing the spacing-1 declutter
there, so whatever spacing 1 keeps, every spacing keeps — at no added cost (`lod-spacing-cut.test.ts` checks the
equivalence on every tree kind). Below 1 the cut stays at 1 (`lodSpacing` is never below 1): only the declutter
thins less, down to nothing at 0 — continuous with `declutter: false`. Scaling the cut below 1 instead would open
everything as the spacing approaches 0 (LOD off), then jump back at 0. Every caller of `cut` passes it: the engine (`computeFrontier`) and a spatial
stream's row cut (`keptRows` in `lod-frame.ts`), or the rows no longer match the engine's cut.

**How it broke.** #468 raised the default `declutterSpacing` to 2 while the cut still opened at overlap (spacing
1): the Modular LOD example drew no links at its opening view (27 module glyphs cut, 9 kept) and lost about half
its leaves near the leaf level (34 of 86 zoom steps thinned, 0 before #468).

**Ruled out: scaling the radii alone.** Doubling only the crowding radii keeps the footprint threshold at
`expandPx`, so modules still open into children that collide at 2× (22 of 76 steps thinned). Patching that with a
per-node "children fit" gate plus sibling-aware crowding fixed the gaps but made the crowding pass ~3× slower
(100k leaves: 8 → 25 ms spatial, 13 → 45 ms coarsening; branch `backup/561-consistent-cut`). Scaling the threshold
with the radii does the same for free.

**Still thins.** Cross-fade transitions fade children in before they fit (about 7 of 86 steps at spacing 1 with
`crossFade` 0.2, before and after #468); and a footprint threshold small for its glyphs (#512's 4-node graph)
opens modules into children that overlap at any spacing.


## Labels: the overlay and native text share one style and one box (#571, #577, #580)

**Rule.** On WebGL, labels are HTML elements in an overlay (`LabelLayer`), and every WebGL export draws them again
with Canvas `paintTexts`; the overlay is never rasterized into an export. Canvas and SVG draw native text
(`paintTexts`, `serializeTexts`). So every property the overlay shows must reach `TextData` from the same resolved
options, or the WebGL screen differs from its own export as well as from the other backends. `resolveLabelText` gives
the font, colour and halo; the box gives the position, anchor and rotation (`labelTextY`, `labelTextAnchor`,
`labelTextRotation`, all derived from `writeExtents`, the same description `labelGeometry` culls with). Before #580,
`TextData` had no rotation and native text ignored the upright flip, so oriented labels were flat and mis-anchored
everywhere but the WebGL screen.

**Measured browser facts** (Chromium, Oct 2026):
- Chromium ignores `stroke-linejoin` on HTML text: a `-webkit-text-stroke` halo always has miter joins at a miter
  limit of 4. So every halo uses those joins (`TEXT_HALO_MITER_LIMIT`), and the overlay, Canvas and SVG are then
  pixel-identical; round joins on Canvas or SVG differed by about 0.001–0.0035, visible at V, W, M and A. SVG
  `<text>` does honour `stroke-linejoin`, so round joins would need an SVG overlay (cost below). The joins of
  shape strokes (tree branches, links) are the drawable's own `lineJoin`, default bevel, and unaffected.
- Canvas ignores `lineWidth = 0` and keeps the previous width, so a 0-width halo must skip `strokeText` (#571).
- Rotated text is far slower to paint than flat text, on every backend: each distinct angle rasterizes its own
  glyphs. 2,000 labels at random angles took 311 ms to fill (1,092 ms with the halo) against 13 ms flat (18 ms) on
  an M1 Max Canvas, and the overlay paid the same in headless Chromium (about 125 ms per 1,000 rotated labels,
  HTML or SVG, against 10 ms flat). Shared angles reuse glyphs, so `rotationStep` (default 1°) rounds them once
  at `labels()` time. For 2,000 labels the HTML overlay took 392 ms at free angles, 266 at 1°, 149 at 2° and 67 at
  5° (21 flat); Canvas 725, 598, 527 and 414 (7 flat) in headless Chromium, and 1° cut the M1 Max Canvas 2.5×.
- An SVG overlay costs more than the HTML one per frame: moving N `<text>` elements took 3–5× the style + layout
  of N positioned `<div>`s (M1 Max: 3.2 vs 1.3 ms at 1k labels, 25 vs 7 ms at 5k, 125 vs 34 ms at 20k), and
  moving them by `transform` instead of `x`/`y` was slower still. Paint was the same.
