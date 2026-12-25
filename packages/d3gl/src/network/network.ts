import { BaseEngine, type BaseEngineOptions, type HoverHit, type InteractiveLayerOptions, type LaneInteractive, type LayerSpec, type NodeDragSession } from "../map/base-engine.js";
import { resolveLoopLength, resolveLoopSpread } from "../core/loop-drop.js";
import { emitSelfLoops, emitSelfLoopArrows, emitSelfLoopHalfArrows, updateSelfLoops, selfLoopOfEdge, selfLoopSelected, selfLoopLayers, selfLoopSubset, keptLeafLoops, makeKeptLoopsScratch, SELF_LOOP_LAYER, type SelfLoopCache } from "./self-loops.js";
import { networkLayers, networkLayersFromCache, noLodStyleCache, drawsLinks, frontierCircles, frontierHalos, boundaryRings, boundaryModuleWidths, traceBoundaryRings, pickBoundaryRing, boundaryHighlightCircles, descendantRun, type FrontierHalosData, superEdges, makeSuperEdgesScratch, withLeafLinks, makeLeafLinksScratch, leafLinkEdges, sortEdgeIds, emitNodes, emitLinks, emitArrowLinks, emitHalfLinks, traceFrontierGlyphs, traceFrontierHalos, traceSuperHalfArrows, traceSuperLines, traceSuperArrowLines, isArrowBatch, lineBatchLayer, type LineBatch, physicalPieInstances, physicalPieSelected, tracePieWedges, rgbaCss, pickNodes, regionNodes, resolveNodeRadii, resolveNodeRadiusAggregate, resolveImportance, resolveFlowBorder, resolveNodeFill, resolveNodeColors, isModuleFill, moduleFillColors, modulePalette, paletteRGBA, pathRGBA, moduleBorderValues, applyModuleBorder, treeBorderColors, resolveLinkWidthOf, resolveLinkColorOf, resolveLinkStrokeOf, flowBorderInnerRadii, type ResolvedNetworkStyle, type SuperEdgeStyleResolved, type SuperEdgesData, type ModuleBoundaryResolved, type AggregateOutlineResolved, type NoLodStyleCache, type NodeRadiusSpec, type ImportanceSpec, type FlowBorderSpec, type NodeFillSpec, type ResolvedNodeFill, type ModulePalette, type ModuleColor, type ConstBorder, type LinkWidthSpec, type LinkColorSpec, type LinkStyle, type RGBAValue, resolveNodeBorder, darkenedCss } from "./glyphs.js";
import { rgb } from "d3-color";
import { DRAG_HEAT, ForceLayout, hasLayout, seedPositions, type ForceParams } from "./force.js";
import { multilevelLayout, type CoarsenOptions } from "./coarsen.js";
import { buildLODTree, buildMortonLODTree, mortonRootBox, makeMortonScratch, makeLODBoundsScratch, makeLODCrowdingScratch, findMortonCell, computeLODCrowding, computeLODGeometry, computeLODPositions, computeLODStyle, crowdingOptionsOf, lodSpacing, lodTreeFromTopology, updateLODPositionsForLeaves, cut, makeCutScratch, makeCutBoundaries, declutterFrontier, makeDeclutterFrontierScratch, pickFrontier, regionFrontier, visibleWorldRect, leavesUnder, ancestorAwareSelected, markHolders, type BoundaryDiscs, type CutBoundaries, type FillAggregate, type LODTree, type MortonBox, type SpatialLODOptions } from "./lod.js";
import { DEFAULT_LABEL_TEXT, resolveLabelText, type LabelAnchor, type LabelHalo, type LabelStyle } from "../labels/label-layer.js";
import { TextMeasurer, canvasFont } from "../labels/measure.js";
import { buildModuleLODTree, checkModuleLinks, flattenModuleLinks, flattenModuleRecords, moduleRecordIndex, type ModuleLink, type ModuleNode } from "./modules.js";
import { nestedLayout, nestedBoundaryDiscs, type NestedLayoutParams } from "./nested-layout.js";
import { NestedDrag, NestedDragCache } from "./nested-drag.js";
import { easeCubicOut, positionTransition, type PositionTransition } from "./transition.js";
import { moduleColors, nodeModules, moduleAggregateColors, type ModulePathNode, type ModuleColorOptions, type NodeModules } from "./module-colors.js";
import { dominantWedges, physicalPieWedges, type PhysicalPieWedges, type PieWedgeOptions } from "./pie.js";
import { rosettePositions } from "./rosette.js";
import { packStateNodes, pickBothNodes, regionBothNodes, instanceRuns, type BothStateNodes } from "./both-layout.js";
import { gatherCandidates, descendingByKey, descendingInListOrder, CandidateList, type CandidateSource } from "./label-candidates.js";
import { groupFlow, lumpStateGraph, type LumpedStateNetwork, type PhysicalToState, type StateNetworkGraph } from "./state-graph.js";
import { buildModuleTopologyOffThread, deferredLayoutHandle, startNestedWorkerLayout, startWorkerLayout, withModuleSprings, type LayoutContinuation, type StreamFollow, type StreamedLODTree, type WorkerLayoutHandle, type WorkerLayoutOptions } from "./worker-transport.js";
import { moduleSpringsOf, type ModuleSprings } from "./module-springs.js";
import { buildLeafIncidence, keptByLastGather, lazySuperEdges, makeLazySuperEdgesScratch, type LeafIncidence } from "./lazy-super-edges.js";
import { incidenceSourceEdges } from "./spatial-rows.js";
import type { LeafStyle, LODView } from "./lod-frame.js";
import { startGpuNestedLayout } from "./gpu/gpu-nested-transport.js";
import { startGpuLayout } from "./gpu/gpu-transport.js";
import { WebGLBackend } from "../webgl/webgl-backend.js";
import { grownCapacity } from "../webgl/instanced.js";
import type { NetworkGraph } from "./graph.js";
import { planNetworkUpdate, type ModuleHierarchy, type NetworkUpdatePlan } from "./network-update.js";
import { layoutBox, layoutFitTransform, fitCameraPath, type FitBox } from "./fit.js";
import type { InstancedCirclesData, InstancedHalfArrowsData, InstancedLayer, InstancedLinesData, ViewTransform } from "../core/index.js";
import { InstancedLane, type SelectionStrategy } from "../core/instanced-lane.js";
import { StableColumns } from "../core/stable-columns.js";
import { resolveRingColors, ringCircles } from "../map/highlight-ring.js";
import { hoverParts, type HoverOption } from "../map/highlight.js";

/**
 * The collapsed-module outline ring's resolved line (#329): an explicit `aggregateOutline`, else
 * `moduleBoundary`'s line (so collapsed and expanded modules share one outline), else none.
 */
function aggregateOutlineOf(opts: NetworkLODOptions): Pick<AggregateOutlineResolved, "width" | "gap" | "color" | "opacity"> | null {
  const ao = opts.aggregateOutline;
  if (ao === false) return null;
  if (ao) return { width: ao.width ?? 1.5, gap: ao.gap ?? 2.5, color: ao.color ?? "#3a3f52", opacity: ao.opacity ?? 1 };
  const mb = opts.moduleBoundary;
  if (!mb) return null;
  // A per-module width accessor / `"fill"` (#471) styles the open module, so the outline keeps the
  // constant defaults for them.
  const width = typeof mb.width === "number" ? mb.width : 1;
  const color = mb.color !== undefined && mb.color !== "fill" ? mb.color : "#3a3f52";
  return { width, gap: 2.5, color, opacity: mb.opacity ?? 0.5 };
}

/** Options for the network engine. Inherits sizing, `backend`, and `tooltipClass`. */
export interface NetworkOptions extends BaseEngineOptions {}

/**
 * What a network {@link Network.pick} resolved — carried as the `datum` of the {@link HoverHit}
 * passed to `on("hover" | "click")` handlers. The hit's `id` is the tree node id: for a leaf that's
 * the original node index; an aggregate id is `≥ leafCount`.
 */
export interface NetworkHit {
  /** True if the target is an aggregate glyph (a collapsed module/subtree), false for a single node. */
  aggregate: boolean;
  /** Leaf nodes the target covers — 1 for a leaf, the subtree size for an aggregate. */
  count: number;
  /**
   * With a module hierarchy (`data(graph, { modules })`, or `lod({ modules })`): the target's Infomap
   * path — the module's path for a module aggregate (e.g. `[1, 2]`), the node's own full path for a leaf,
   * with LOD on or off (#326). Absent without a hierarchy, and for an aggregate of structural coarsening.
   * Lets `labelOf` / click handlers name a module. Computed when read, O(tree depth). With LOD off the
   * `labelOf` / `importanceOf` info carries no path (it is one shared object, so the per-frame label
   * pass allocates nothing); read the node's path from your records by `id` there.
   */
  readonly path?: readonly number[];
  /**
   * `true` when the pointer picked an **open** module by its boundary ring (#476, `lod({ moduleBoundary })`):
   * the module the cut has expanded into its members, hit on the ring drawn around them. Otherwise absent —
   * the hit is a drawn glyph (a leaf or a collapsed module), or an entry of `selection()`. Everything else
   * about the hit is what the same module collapsed would give: `id` is its tree id, `aggregate`, `count`,
   * `path` and `members()` are its own, and it hovers, clicks and selects as that module.
   */
  readonly open?: boolean;
  /**
   * State-network mode ({@link Network.stateNetwork}, #494): which graph the target belongs to — `"state"`
   * for a state node (or, under the state view's LOD, an aggregate of state nodes), `"physical"` for a
   * physical node: a node of the physical view, or a `both`-view **container**. So an app can name a hit
   * from its own state and physical names without mapping ids itself. Absent outside state-network mode.
   */
  readonly level?: "state" | "physical";
  /**
   * With `level: "physical"`: the physical node's id. In the physical view it is the hit's `id`; a
   * `both`-view container's `id` is past the state ids (`stateCount + physical`), since it selects, hovers
   * and drags as an aggregate of its state nodes (its `members()`). Label info leaves it out: a label's `id`
   * is already the id of its level.
   */
  readonly physical?: number;
}

/** {@link NetworkHit} on a provided-module tree: `path` is derived from `parent` + `branch` only when read. */
class ModuleTreeHit implements NetworkHit {
  constructor(
    private readonly parent: Int32Array,
    private readonly branch: Int32Array,
    private readonly g: number,
    readonly aggregate: boolean,
    readonly count: number,
    /** State-network mode (#494): the level of the graph the tree is over. */
    readonly level?: "state" | "physical",
  ) {}
  get path(): number[] {
    const out: number[] = [];
    for (let g = this.g; g >= 0 && this.parent[g]! >= 0; g = this.parent[g]!) out.push(this.branch[g]!);
    return out.reverse();
  }
}

/** {@link ModuleTreeHit} for an open module picked by its boundary ring (#476). */
class OpenModuleTreeHit extends ModuleTreeHit {
  readonly open = true;
}

/** {@link NetworkHit} for a leaf outside a module tree (LOD off, or structural LOD) when the engine holds
 *  a hierarchy (#326): `path` is the node's own record path, copied only when read. */
class LeafRecordHit implements NetworkHit {
  readonly aggregate = false;
  readonly count = 1;
  constructor(
    private readonly record: ModuleNode,
    /** State-network mode (#495): the state view's leaves carry their state module path. */
    readonly level?: "state",
  ) {}
  get path(): number[] {
    return Array.from(this.record.path);
  }
}

/**
 * What GPU-readback link picking (#141) resolved — carried as the `datum` of the {@link HoverHit} from
 * `on("hover" | "click")` (or {@link Network.pick}) when the cursor is over a **link**, with `layer:
 * "links"`. Enabled by {@link Network.pickLinks}. The hit's `id` is the link's stable identity: the edge
 * index with LOD off, or the directed tree-node pair (`source * tree.size + target`) under LOD.
 */
export interface NetworkLinkHit {
  /** Source node id. With LOD off a leaf node index; under LOD a tree-node id (aggregate if `≥ leafCount`). */
  source: number;
  /** Target node id (same id space as {@link source}). */
  target: number;
  /** True under LOD when either endpoint is an aggregate (a super-edge between collapsed modules). */
  aggregate: boolean;
  /** Edge flow/weight — the leaf edge's weight with LOD off, the summed super-edge flow under LOD. */
  weight: number;
}

/**
 * Options for {@link Network.labels} (#105 N7b) — a handful of importance-ranked text labels on the
 * LOD frontier (leaf or aggregate centroid), in an HTML overlay that re-places on pan/zoom. Only the
 * top {@link max} by importance within the viewport are shown, so density stays readable at any zoom.
 */
export interface NetworkLabelOptions {
  /** Text for a node/aggregate id. `info` describes the glyph (`{ aggregate, count }`) — for an
   *  aggregate return e.g. a module name or `${info.count}`, for a leaf the node's name. Return `null`
   *  / `""` to give that glyph no label. Default: a leaf → its id, an aggregate → `"N nodes"`. */
  labelOf?: (id: number, info: NetworkHit) => string | null | undefined;
  /** Hard cap on labels shown — the top-`max` by importance within the viewport. **Default: no cap** —
   *  every visible labelled glyph is shown, thinned only by collision culling. Set this to surface just
   *  the most important few on a dense map (ranking, hence a sort, runs only when this caps). */
  max?: number;
  /** Importance for ranking (higher = shown first) when {@link max} caps. Default: the LOD tree `weight`
   *  (summed flow/strength) with LOD on, node strength with LOD off. */
  importanceOf?: (id: number, info: NetworkHit) => number;
  /** Class set on each label element — the **advanced** styling path for the HTML overlay (WebGL
   *  backend): providing it SKIPS the built-in inline style (the {@link font}/{@link color}/{@link halo}
   *  below included), so your class's CSS has full control on the overlay (combine with {@link style}
   *  for inline overrides). Backend-native text (SVG/Canvas, exports) can't use CSS and still draws
   *  {@link font}/{@link color}/{@link halo}, so keep the class in step with them. */
  className?: string;
  /** Inline CSS (camelCased property → value) for the **HTML overlay** label elements, merged over
   *  the built-in look, so a partial override keeps the rest. Applied ONCE per element at creation —
   *  never per frame. Its `font` and `color` style **every** backend when {@link font}/{@link color}
   *  are not given (#577), and `textShadow: "none"` (without a {@link halo}) turns the halo off on
   *  every backend; any other property styles the overlay only. */
  style?: LabelStyle;
  /** Longest a label is drawn, in **screen px** of text width (#496): longer text is cut and ends in an
   *  ellipsis (`…`), and placement (collision culling) uses the trimmed box. The full label shows in place
   *  while its glyph is hovered (needs `interactive({ hover })`), even where collision dropped it.
   *  Px, not characters: the collision box is measured in px, so a cap in px bounds the footprint
   *  whatever the font or the text (`iiii` and `WWWW` differ 3× in width). The text is measured in
   *  {@link font} (the same measurement placement uses) and trimmed once per distinct text, memoized.
   *  **Default: unset — labels are drawn in full**, as before. */
  maxWidth?: number;
  /** Constant screen-px offset `[dx, dy]` from the glyph centroid (labels are centred on it by default). */
  offset?: [number, number];
  /**
   * State-network `"both"` view only (#171): also label the physical **containers**, placed just OUTSIDE
   * each container disc (upper-right, ≈1:30 on a clock) so the label clears the enclosed state rosette.
   * `labelOf` maps a physical id → text (`null`/`""` to skip); `gap` is the extra px beyond the disc edge
   * (default 4). Ignored outside the `both` view. The primary {@link labelOf} still labels the state nodes.
   */
  physical?: { labelOf: (physicalId: number) => string | null | undefined; gap?: number };
  /** Label font on **every** backend (#577): the WebGL overlay, SVG `<text>` / Canvas `fillText`, and
   *  every `toSVG()`/`toPNG()` — a CSS font shorthand with a px size, e.g. `"600 11px sans-serif"`. Also
   *  the font label boxes are measured in. Defaults to {@link style}'s font, then `DEFAULT_LABEL_TEXT`'s. */
  font?: string;
  /** Label fill colour on every backend (#577). Defaults to {@link style}'s colour, then the default. */
  color?: string;
  /** A legibility halo stroked behind the label text on **every** backend (#571): the WebGL overlay (a
   *  CSS text stroke), SVG/Canvas `<text>`/`strokeText`, and every `toSVG()`/`toPNG()`. `width` is the
   *  half-stroke in px (how far the halo reaches beyond the glyphs); `0` draws none.
   *  Default `{ color: "#ffffff", width: 1 }`. */
  halo?: LabelHalo;
}

/** Visual style. Link appearance accessors arrive with the link pass (#100 N2.2). */
export interface NetworkStyle {
  /** Render links with arrowheads. Defaults to the graph's `directed` flag. */
  directed?: boolean;
  /**
   * Node radius (world units). A constant `number` (default 4), a per-node `Float32Array`, a
   * `(degree, index, graph) => radius` accessor (a bare d3 scale fits — it receives the node's
   * degree), or `{ by, scale }` to size by a chosen metric (`"degree"` | `"strength"` | `"flow"` |
   * custom accessor) through any scale. Resolved once per call — no per-frame or rendering cost.
   * @see {@link NodeRadiusSpec}
   */
  nodeRadius?: NodeRadiusSpec;
  /**
   * Per-node **declutter importance** — which glyph wins when two overlap (the kept one). A
   * {@link NodeMetric}/accessor/`Float32Array`, or `"order"` (input order). Summed up the LOD tree, so a
   * module's importance is its members' total. Defaults to the {@link nodeRadius} size metric (biggest
   * wins), falling back to input order for a constant size. @see {@link ImportanceSpec}
   */
  importance?: ImportanceSpec;
  /**
   * Node fill colour. A single CSS colour (default a medium blue), a per-node
   * `(index, graph) => cssColour` accessor — e.g. a categorical palette keyed by module, so a
   * planted hierarchy reads as colour (#104 rework; a collapsed module keeps its members' mean colour) —
   * or `{ by, scale }` to colour by a {@link NodeMetric} through a colour scale, like {@link nodeRadius}:
   * an LOD aggregate is then filled with `scale` of its **summed** metric, so a module reads as its total
   * flow (#445). Resolved once per call — no per-frame cost. @see {@link NodeFillSpec}
   */
  nodeFill?: NodeFillSpec;
  /**
   * The app's colour for a module, by its module path (#494): `(modulePath) => cssColour | undefined`, e.g.
   * `@mapequation/c3`'s `hierarchy().colorOf`. Whatever {@link nodeFill} is, a state network's **pie wedges** and
   * both-view **containers** take it (else they keep the engine's own colours); a `nodeFill: { by: "module" }`
   * without its own `color` takes it; and a state network with no `nodeFill` colours its nodes and discs by it
   * instead of the engine's palette. A container, like a physical disc, takes its physical node's dominant module:
   * the pie wedge holding most of its flow (a tie goes to the lower module). So nodes can be filled by flow or
   * metadata while the pies and containers keep the app's module colours. Asked once per module per `style()` call — a later `style({ moduleColor })` recolours — never per
   * frame; `undefined` (no colour for a module) takes the default fill.
   */
  moduleColor?: ModuleColor;
  /**
   * Node border (#104 rework): a ring of a fixed **pixel** `width` on every node and module. Without a
   * `color`, each ring is a darker shade of its own node's fill (a module's of its module colour), as a
   * {@link flowBorder} is (#506); with one (e.g. `{ width: 1, color: "#fff" }`), every ring is that
   * colour. Independent of {@link flowBorder} (which encodes flow); `flowBorder` wins if both are set.
   */
  nodeBorder?: { width: number; color?: string };
  /**
   * How directed links are drawn (#104 N6). `"line"` (default) — a stroked line (straight, or bowed
   * by {@link linkBend}) plus a separate triangle arrowhead, as in the large-scale layout example.
   * `"half-arrow"` — the **map-of-networks** glyph: one filled shape per link that pinches to the
   * source centre and ends in a barbed arrowhead on the *target* node's boundary, with reciprocal
   * A→B / B→A links nesting around a shared centre curve. (Half-arrow links are world-sized.)
   * `"none"` — **draw the network as nodes only** (#157): the links, arrowheads and LOD super-edges
   * are *not built* — no geometry, no per-edge colour/width pass, no GPU upload — so turning links off
   * on a million-edge graph costs nothing rather than uploading a buffer to hide. A **constant**
   * `linkWidth: 0` takes the same path. Purely visual: the edges still drive the layout and the LOD
   * hierarchy, so links can be toggled back on without re-laying out.
   */
  linkStyle?: LinkStyle;
  /**
   * Link width. A constant (default 1), a **d3 scale of the edge weight** — `(weight) => width`, e.g.
   * `scaleSqrt().domain([0, maxWeight]).range([1, 6])` — or `{ by, scale }` for parity with
   * {@link nodeRadius} (`by` is `"weight"`/`"flow"`, the same per-edge quantity). A **super-edge**
   * applies the same scale to the **accumulated** weight of the edges it subsumes, so link thickness
   * reads as flow at every LOD level. Keep the scale's range minimum ≥ 1 so links never vanish.
   *
   * A **constant** `0` means "no links at all" and takes the {@link linkStyle} `"none"` skip path —
   * the link geometry is never built. A width *scale* that returns 0 for some weights does not: only
   * a literal constant is read as a global opt-out.
   */
  linkWidth?: LinkWidthSpec;
  /**
   * Link colour. A single CSS colour (default a light grey), or a `(weight) => cssColour` scale so
   * colour encodes the edge weight/flow (a bare d3 colour scale fits). The arrowhead always takes the
   * link's colour — there is no separate arrow fill.
   *
   * The colour is captured once per `style()` (or `data()`) call and remembered **per weight**, so a
   * scale must be a pure function of the weight. A scale changed in place (a new domain or range, an
   * accessor reading mutable state such as a theme) takes effect on the next `style()` call — pass it
   * again then. Until then, what a backend redraws with is unspecified.
   */
  linkStroke?: LinkColorSpec;
  /** Arrowhead size (world units) for directed `linkStyle:"line"` links. Default 3 × linkWidth. */
  arrowSize?: number;
  /**
   * `"world"` (default) — glyph sizes are in world units and scale with zoom. `"screen"` — sizes are
   * constant pixels regardless of zoom: the natural register for navigating a large layout (nodes
   * stay visible when zoomed out instead of going sub-pixel), and what LOD wants. `nodeRadius` /
   * `linkWidth` are then read as pixels. (Arrowheads stay world-sized for now, #103.)
   */
  sizeMode?: "world" | "screen";
  /**
   * Flow-border ring (N6 / #104): draw each node/module as a disc with an outer ring whose width
   * encodes a per-node **enter/exit flow** (`flow`: an app `Float32Array` or a built-in metric) via
   * `scale`. LOD aggregates sum their members' flow, unless a module of the engine's hierarchy has its
   * own value from `moduleFlow(path)` (#445). With `moduleFlow` alone — no `flow`, as for an Infomap
   * `.ftree`, which has each module's flow but none per node (#471) — only the modules with a value are
   * ringed. With `share: true` (#510) the border covers the share of each node's flow that leaves it
   * instead — its exit flow (`flow`) over its flow (the graph's node flow), as a share of its area — with no
   * `scale`. Fill/size still come
   * from `nodeFill`/`nodeRadius` (size by total flow with `nodeRadius: { by: "flow", scale }`). Omit
   * for plain filled nodes. @see {@link FlowBorderSpec}
   */
  flowBorder?: FlowBorderSpec;
  /**
   * Bend links into curves (N6c / #104). The quadratic-bezier control offset ⟂ to the chord as a
   * **fraction of chord length**, for `linkStyle:"line"` and `"half-arrow"` alike (try ~0.15; `0`
   * (default) keeps links straight). Because it is relative, a link keeps its shape at every zoom in
   * both size modes (#296). For half-arrows the bow side is derived from the link direction so a
   * reciprocal A→B / B→A pair nests around a shared centre curve instead of colliding.
   */
  linkBend?: number;
  /**
   * Draw self-links (#586): a node's self-links as one loop at its rim (#505, default `true`). `false` hides the loops
   * on every backend and in every view (a state network's physical-view self-links too) and builds none of them: no loop
   * work on any frame (each self-link edge keeps its slot in the link lane, as when it draws). Display-only: the
   * self-links stay in the data, and count in degree, strength and the layout as before.
   */
  selfLinks?: boolean;
  /**
   * Self-link loops (#542): the angle between a loop's two legs where they leave and re-enter the node, in degrees
   * (default `25`, clamped to [1, 179]). Wider spreads a rounder loop. A provisional name: it may change before it is settled.
   */
  selfLinkSpread?: number;
  /**
   * Self-link loops (#542): how far a loop reaches out, as its leg length in node radii (default `1`, at least `0`). A provisional
   * name: it may change before it is settled.
   */
  selfLinkLength?: number;
}

/** How node positions are produced. Applies to plain graphs ({@link Network.layout}) and, since #182,
 *  state networks ({@link Network.stateNetwork}) — there each view keeps a layout of its own (#495): the
 *  physical and both views the physical graph's, the state view the state graph's. */
export interface NetworkLayoutOptions {
  /** `"positions"` uses caller-supplied coordinates; `"force"` runs the in-library force layout on the
   *  main thread; `"worker"` runs it off-thread with progressive streaming; `"gpu"` runs a WebGL2
   *  Barnes-Hut solve, streamed without blocking the main thread: each frame spends at most
   *  `min(10 ms, 0.6 × the frame interval)` of GPU time on the layout, positions come back through an
   *  asynchronous (fenced) readback, and layout repaints are throttled to at most 20 per second and about
   *  half of the main thread and GPU time (the main-thread figures are measured in Chromium; Firefox and
   *  Safari are not measured yet). With {@link Network.lod} on, `"gpu"` keeps the LOD tree off the main
   *  thread like `"worker"` (#377): a layout worker builds the tree and refits it to each streamed frame,
   *  which is painted one worker round trip after it is read back. `"gpu"` falls back to `"worker"`, with
   *  one console warning naming the
   *  reason, when the render backend is not WebGL or the device lacks float render targets, float blending
   *  (`EXT_float_blend`) or a large enough texture size for the graph. The fallback is a full worker
   *  run: it honours `multilevel` and streams the LOD tree like `"worker"`. A GPU layout lives on the
   *  render backend's WebGL device: when {@link Network.setBackend} swaps that backend out, or its WebGL
   *  context is lost, the layout frees its GPU resources and continues **warm** — from its last positions,
   *  with the ticks left of its budget and its current heat — on the GPU of a new WebGL backend, else on
   *  the worker (one console warning; none for `"auto"` after a swap). A layout that had settled continues
   *  idle, so a node drag still reflows it (#311).
   *
   *  `"auto"` (#375) asks for "the GPU where it works": it resolves to the GPU solve wherever `"gpu"`
   *  would run it and to `"worker"` everywhere else, **without** a warning, because there the worker is
   *  an expected outcome. From then on the layout behaves exactly as on the backend it resolved to —
   *  `fit`, drag reheat, state networks, `nested`, LOD streaming — and {@link Network.layoutTransport}
   *  reports which one runs. A GPU run that fails rather than being unsupported still warns: a driver
   *  error while starting, or an engine created with render backend `"webgl"` whose WebGL setup failed
   *  (its device never arrives; with render backend `"auto"` a failed upgrade stays on Canvas, which is
   *  unsupported and silent). The default does not change: omitting `backend` behaves as before. */
  backend?: "positions" | "force" | "worker" | "gpu" | "auto";
  /** Interleaved `[x, y, …]` world coordinates for `backend: "positions"`. */
  positions?: Float32Array;
  /**
   * Tick budget of the force layout (`"force"` / `"worker"` / `"gpu"` / `"auto"`, default 300) — a
   * maximum, not a fixed count (#124), and the length of the anneal: a multilevel-seeded layout cools over
   * it, so a larger budget cools more slowly rather than only adding headroom. A cold disc start keeps
   * full heat to untangle. Every backend stops as soon as the layout has converged (nodes moving a small
   * fraction of the equilibrium spacing per tick, and no faster than the tick before), resolving
   * {@link Network.whenSettled}; the GPU solve (`"gpu"`, or `"auto"` resolved to it) decides that on the
   * GPU, once per tick, so its stop tick does not depend on frame timing (#376). A {@link nested} layout — the
   * default with a module hierarchy (#566) — takes its own `nested.iterations` instead.
   */
  iterations?: number;
  /**
   * Force parameters for the force backends. The layout settles into a disc of radius
   * `√(repulsion·N/centering)` — node spacing `√(π·repulsion/centering)` — and is seeded at that scale. A
   * {@link nested} layout (the default with a module hierarchy, #566) ignores them.
   */
  force?: Partial<ForceParams>;
  /**
   * Seed the force layout (`"force"` / `"worker"` / `"gpu"` / `"auto"`) via multilevel coarsening
   * (heavy-edge matching) for faster convergence and fewer tangles on clustered graphs. Default `true`; set
   * `false` for a plain cold-start force run from a disc. Tiny / edgeless graphs skip coarsening
   * automatically. The GPU solve (`"gpu"`, or `"auto"` resolved to it) seeds from the module hierarchy
   * when there is one (#180), else from the graph's coarsening, which a layout worker builds while the GPU
   * solver is built (#353); the GPU lays every coarse level out on its one solver inside the per-frame GPU
   * budget, and the first frame it paints is the seed (paced by animation frames: on web-NotreDame about
   * 0.8 s after a disc start's first frame at 120 Hz, about twice that at 60 Hz). `false` starts the GPU
   * layout from the disc with or without a module hierarchy. Where `"gpu"` / `"auto"` resolve to the
   * worker, it honours `multilevel` too. A {@link warm} start has no seed and ignores it, as does a
   * {@link nested} layout (the default with a module hierarchy, #566).
   */
  multilevel?: boolean;
  /**
   * **Continue from where the nodes are** (#454) instead of laying the graph out anew — e.g. after
   * switching between a nested map and a force layout. On the force layouts (`"force"`, `"worker"`,
   * `"gpu"`, `"auto"`) the solve starts from the current positions: no seed disc and no multilevel seed
   * ({@link multilevel} is ignored), at full heat cooling over {@link iterations}, until it converges — pulling
   * along any module links (#455, {@link NetworkDataOptions.moduleLinks}) as a cold run does. A
   * streamed one (`"worker"`, `"gpu"`, `"auto"`) is followed as a warm nested map is: the nodes glide from
   * where they are toward each frame of the solve as it lands, on one ease of about 600 ms retargeted to every
   * newer frame (see {@link NestedLayoutConfig.warm}); frames after it are painted as they come. With
   * {@link fit} the camera follows it, as it follows any stream — also when the layout grows or shrinks to the
   * force model's own scale (a nested map is about a third as wide as a force layout of the same graph). With
   * a structure or spatial LOD tree, which a worker streams with the solve's own geometry, its frames are
   * painted as they land instead.
   *
   * With {@link nested} it is `nested: { warm: true }` ({@link NestedLayoutConfig.warm}): the map is laid
   * out from the current positions, and on a streaming backend without a {@link transition} it streams
   * from them too (see there). On a graph never laid out (all positions equal) it is the cold layout.
   * Ignored by `"positions"` and by a state network's layout. Default `false`.
   */
  warm?: boolean;
  /**
   * **Frame the layout**, on every backend: the camera ends on the bounding box of the final node positions
   * (box centre → view centre, longest side → ~85% of the view, padded by the largest node radius), and
   * gets there along with the layout (#427):
   * - a **streamed** layout (the `"worker"` / `"gpu"` / `"auto"` force layouts, cold or {@link warm}, and a `nested`
   *   map on any of them without a transition, cold or warm) is reframed on every streamed frame — a warm map on
   *   every frame of its ease (#454) — so it opens framed and converges in place. Without it a streaming
   *   layout converges wherever the solver centres it — the GPU solve centres the centroid at the origin,
   *   so it would render at the top-left corner until it settles;
   * - a layout with a {@link transition} eases the camera along with the nodes, from the current view to
   *   the one framing the final layout, on the same easing in the same frames — so a re-clustering ends
   *   framed, with no jump. The world rectangle the view shows moves in a straight line, as the nodes do:
   *   the zoom is monotonic, and a node on screen at both ends stays on screen throughout. A resize or a
   *   node-size change mid-ease re-aims the camera from where it is, so it still ends framed, with no jump;
   * - any other layout (`"positions"`, `"force"`, and a state network's layouts alike) is framed once, when it lands.
   *
   * The last frame is the landed layout's exact box, every node included; then the view is the user's
   * again. It is also released — left where it is, never reframed — as soon as the user zooms, pans or
   * grabs a node, or the view is set with `setTransform`, so the camera never moves away from a view the
   * user chose. The engine's own camera moves are not gestures and don't release it. The fit ends with its
   * layout: `stopLayout()`, a new `layout()` or `data()` leave the camera where it is. Default `false`.
   *
   * The box is tight whether LOD is on or off. While a force layout streams it ignores a handful of
   * flung-out stragglers: at most min(64, 0.5% of the nodes) per side, and only when they sit 10-30% or more
   * of the layout's size beyond the rest, so a fling-out cannot shrink the rest to a dot mid-run. A small
   * disconnected component that far out is dropped the same way and streams just outside the frame. A cold
   * nested map streams top-down on the worker, each depth's leaves collapsed onto their module centres, so
   * while it streams it is framed on a box the worker knows its final layout lies in — the root disc, then
   * each depth's placed discs — which only shrinks as depths land: the camera only zooms in, down to the
   * leaves' exact box. A stream with no such bound frames its live leaves, like a force layout. The pad
   * covers the largest node glyph; with LOD on, an aggregate glyph larger than that can overhang the frame's
   * edge margin. Cost: the box is O(nodes) per streamed frame, only while the fit is on; a transition
   * computes it once, when it starts, and moves the camera in O(1) per frame.
   */
  fit?: boolean;
  /**
   * **Nested module layout** (#324) — the "map of modules": with a module hierarchy set
   * (`data(graph, { modules })`, #326, or `lod({ modules })`), lay the module tree out top-down, each
   * module's children inside its own disc, arranged only by their sibling links (the super-edges
   * between them — for an `.ftree` exactly its `*Links` rows, #199). Every module stays a compact
   * region inside its parent, so the map opens on the top modules and expands in place; each depth is
   * final, so a streamed layout never oscillates. Works with LOD off or on any {@link NetworkLODOptions.source}.
   * Once it lands, a LOD cut of the laid-out module tree treats each module as its disc (#329): drawn at
   * the disc's centre, culled by it, and expanded once the disc's diameter on screen reaches `expandPx`.
   * Runs off-thread on `backend: "worker"` (streamed top-down, one frame per depth), on the GPU on
   * `"gpu"` (#355: every module at every depth solved at once, streamed as one animation of all depths
   * converging together; the worker when the device cannot run it, with a warning), and synchronously on
   * `"force"`. `"auto"` runs the same GPU solve wherever `"gpu"` would, and the worker elsewhere without a
   * warning (#375). Ignored without a hierarchy.
   *
   * **Default `true` with a module hierarchy** (#566) on the backends that compute the layout (`"force"`,
   * `"worker"`, `"gpu"`, `"auto"`): a modular network opens as its map of modules. Pass `nested: false` for the flat
   * layout (the module-aware force seed, N8.2). A state network keeps its own default (#182). The default is
   * decided when `layout()` runs: give the hierarchy (`data(graph, { modules })` or `lod({ modules })`) first. Under
   * it, `iterations`, `force` and `multilevel` do not apply, a `transition` does on every backend, a structure or
   * spatial LOD tree is built on the main thread (a worker streams positions only), and a node drag reheats on the
   * main thread (below).
   *
   * `true` sizes discs by node flow (leaf count when the graph has none); pass `{ size: "count" }` to
   * size by leaf count, and `iterations` / `packing` to tune each module's solve. `{ warm: true }` (or
   * {@link warm}) re-lays the map out from the current positions — for a re-clustering (#328), or a switch
   * from another layout (#454).
   *
   * Dragging a node (`interactive({ draggable })`) on a landed nested map reheats it as a flat drag reheats
   * a flat map — the same heat, loop and re-cool, on the main thread whatever the backend — with the nested
   * layout's own forces (and its module links) at every level above the node, and only the node pinned:
   * its module, sibling modules and the discs above all respond; discs follow their members (rings with
   * them). O(the re-solved modules' children + the nodes that moved) per frame. A grab while a landed map
   * still eases in (a {@link transition}, or a warm stream's ease, #454) finishes the ease and drags so too.
   * @see {@link nestedLayout}
   */
  nested?: boolean | NestedLayoutConfig;
  /**
   * **Transition** (#328): ease the nodes from their current positions to the new layout over this
   * many milliseconds (cubic ease-in-out) on the main thread, instead of jumping or streaming. Default
   * `0` (no transition). Applies to every layout computed in one go — `"positions"`, `"force"`, and a
   * `nested` layout on any backend (whose worker then posts only the final layout, no depth frames);
   * the streaming `"worker"` / `"gpu"` / `"auto"` force layouts ignore it (they already animate as they
   * converge), as does a state network's layout.
   *
   * A {@link warm} nested map on a streaming backend with a transition is computed first and then eased to,
   * as before; without one it streams, eased toward frame by frame instead (#454).
   *
   * Each transition frame is a positions-only repaint — one O(nodes) interpolation, the LOD tree's
   * O(tree size) position pass (no style pass) and the normal re-emit — no more than a streamed layout
   * frame. A spatial LOD tree (`lod({ source: "spatial" })`, #343) is refit the same way, not rebuilt,
   * and rebuilt once when the transition ends. {@link Network.whenSettled} resolves when it ends. A new `layout()` or `data()`,
   * {@link Network.stopLayout} and `destroy()` stop it where it is; grabbing a node (`draggable`)
   * finishes it. The camera stays where it is unless {@link fit} is set, which eases it along to frame the
   * final layout (#427) — a re-clustering then ends framed, with no jump — for O(1) per frame.
   */
  transition?: number;
}

/** Tuning for {@link NetworkLayoutOptions.nested}. */
export interface NestedLayoutConfig {
  /** Disc area by subtree `"flow"` (default; leaf count when the graph has no flow) or leaf `"count"`. */
  size?: "flow" | "count";
  /** Force ticks per module solve (default 100). */
  iterations?: number;
  /** Fraction of a parent disc its children cover (default 0.45). */
  packing?: number;
  /**
   * **Warm start** (#328): lay the map out from the nodes' current positions — e.g. after a
   * re-clustering with the same nodes, or a switch from a force layout (#454) — instead of from scratch.
   * Each module's children start at their current centroids and the solve refines that arrangement. No
   * seed disc is placed first. How it arrives:
   * - with a {@link NetworkLayoutOptions.transition}, and on `"force"`, the map is computed in one go and
   *   eased in (or jumped to), placed over the current map by its result: the current one's centroid and
   *   spread, so it stays where it is;
   * - otherwise, on `"worker"` / `"gpu"` / `"auto"`, it **streams from the positions on screen** (#454), at its
   *   natural size — a cold map's root disc, `10·√N` — centred where the current map is (its seed, every
   *   module's children at their current arrangement in their discs, is placed so before the solve
   *   starts), and the engine eases the nodes toward
   *   each frame as it lands — from where they are, on one ease of about 600 ms that starts with the first
   *   frame and moves at once (cubic ease-out), retargeted to every newer frame without a jump; a frame that
   *   lands after it has ended is painted as it comes. The GPU solve streams its ticks; the worker its seed,
   *   then one frame per depth, each with the modules not solved yet at their seeded arrangement (no leaf
   *   collapses onto its module's centre). Until the module tree and the solve are ready (the tree is
   *   built on a worker, #428), the nodes stay where they are. From a force layout the nodes gather into
   *   their modules' discs and the map shrinks to its own size, about a third of a force layout's width:
   *   that is the change to a map of modules, and it shows live. With {@link NetworkLayoutOptions.fit} the
   *   camera follows it, as it follows any stream; from a nested map of the same size (a re-clustering)
   *   the map keeps its size.
   *
   * On a graph never laid out (all positions equal) it is the cold layout. Default `false`.
   */
  warm?: boolean;
}

/**
 * Level-of-detail (#103): an adaptive hierarchy cut so a large network draws only what's visible.
 * Each pan/zoom re-cuts a retained coarsening tree — dense regions collapse to aggregate glyphs and
 * expand into their members as you zoom in, as soon as their glyphs would no longer overlap (#426) —
 * bounding per-frame work to the visible frontier. Opt-in
 * via {@link Network.lod}; off by default (every node/link drawn). The tree's geometry updates as the
 * layout converges (so LOD helps during the solve, not only after), and the zoom-time path re-cuts
 * only the visible frontier. Best paired with `style({ sizeMode: "screen" })`.
 *
 * On the **WebGL** lane the cut re-runs live every pan/zoom frame. On the **Canvas/SVG** (retained)
 * backends the same frontier draws as Scene layers — so `toSVG()` exports a level-of-detail map (#138) —
 * but the retained Scene can't re-tessellate per frame, so there the frontier is static during a gesture
 * and re-cuts on release, and after a programmatic `setTransform` while zoom is enabled (the
 * redraw-on-zoom-end model; force one with {@link Network.syncScreenGeometry}).
 */
export interface NetworkLODOptions {
  /**
   * Which hierarchy the cut draws (#326, #343).
   *
   * - `"modules"` — the default whenever the engine holds a module hierarchy
   *   ({@link Network.data}`(graph, { modules })`) — cuts that module tree: modules expand → sub-modules →
   *   leaves on zoom.
   * - `"structure"` — the default without one — coarsens the graph structurally (heavy-edge matching):
   *   an aggregate is a tightly-linked group of nodes, wherever the layout put its members.
   * - `"spatial"` groups nodes by **where they are**: a quadtree over the layout (up to 8 nodes per bottom
   *   cell), so an aggregate is always a compact region, drawn where its members are. On a force layout
   *   that spreads communities apart (web graphs), the structural tree's aggregates cover the whole view
   *   and the cut draws a large share of the graph at every zoom; the spatial one keeps the frontier bounded
   *   by the screen (a few hundred to ~2k glyphs) and its per-frame cost small. The tree follows the
   *   positions: the `"worker"` backend rebuilds it off the main thread on every streamed frame, and so does
   *   the `"gpu"` backend's LOD worker for every frame the GPU reads back (both stop once the layout has
   *   converged); the other backends rebuild it when a layout lands, and a position transition or a drag
   *   refits it until the nodes come to rest. An aggregate's id changes with each
   *   rebuild, so a selected or hovered aggregate is carried over to the cell in the same place; leaves
   *   keep their ids — read a hit's `members()` when the event fires, as the tree it came from is replaced
   *   by the next streamed frame. Super-edges are summed from the graph's edges per frame (no super-edge
   *   table is built): that costs O(edges of the drawn glyphs' members) whenever the view changes — ~10 ms
   *   at the fit view for 1.5M edges, ~190 ms for 5.8M — so the source suits graphs up to a few hundred
   *   thousand nodes. Aggregates are sized area-additively.
   *
   * An edge-less graph always gets the spatial tree. With a hierarchy, `"structure"` and `"spatial"` still
   * leave it driving the nested layout, the GPU module seed and {@link NetworkHit.path}. An explicit
   * {@link modules} here overrides the source.
   */
  source?: "modules" | "structure" | "spatial";
  /**
   * A module hierarchy scoped to these LOD options — prefer {@link Network.data}`(graph, { modules })`,
   * which the engine keeps across `lod(false)` and every LOD source (#326). Kept as a back-compat alias:
   * when given, it takes priority over the engine hierarchy for the cut and every other module consumer
   * (nested layout, GPU seed, hit paths) while these options are set, and `lod(false)` drops it.
   *
   * Pass Infomap's JSON `nodes` array directly — each record's `id` is the dense node index (aligned
   * with `buildGraph`) and `path` its 1-based module chain. Records must cover every node.
   * @see {@link buildModuleLODTree}
   */
  modules?: ArrayLike<ModuleNode>;
  /**
   * **Module-level links** for {@link modules} (#199) — prefer `data(graph, { modules, moduleLinks })`.
   * Summed into the map's super-edges alongside those derived from the graph's edges. Requires
   * `modules`. @see {@link NetworkDataOptions.moduleLinks}
   */
  moduleLinks?: ArrayLike<ModuleLink>;
  /**
   * Expand threshold (px): an aggregate whose on-screen footprint (`2·extent·k`) reaches this
   * expands into its children; below it it draws as a single glyph — unless its members' glyphs would
   * not overlap at the current zoom, when it expands whatever its size (#426: an aggregate is drawn only
   * where its members would overlap, so a small graph opens on every node). The threshold therefore sets
   * how coarse the map is where members *would* overlap. Larger → coarser (fewer, bigger aggregates).
   * It scales with {@link declutterSpacing} (#561): a module opens once its footprint reaches
   * `expandPx · declutterSpacing`. After a `layout({ nested })`, a module's extent is its disc's radius (#329).
   *
   * **Omit it** to get the tree-adaptive default (#191), which scales with how many children the
   * tree's finest aggregates hold: 48 px for structural coarsening / a spatial quadtree (unchanged),
   * ~190–280 px for a provided module partition — so `lod({ modules })` opens on a map of modules
   * instead of raw nodes. Set it to pin an absolute pixel size (the meaning is unchanged).
   */
  expandPx?: number;
  /** Aggregate-glyph fill (any CSS color). Default = `nodeFill`. */
  aggregateFill?: string;
  /**
   * Cap on an aggregate glyph's draw radius (in the active `sizeMode`'s units). The tree's
   * area-additive radius grows with subtree size — fine in world units, but set this (e.g. ~24) in
   * screen mode so large aggregates stay readable rather than ballooning to hundreds of pixels.
   */
  maxAggregateRadius?: number;
  /**
   * Thin overlapping frontier glyphs in screen space, keeping the most important (by strength) and
   * hiding a glyph whose centre is within `declutterSpacing·(rᵢ + rⱼ)` of a kept glyph — so dense
   * regions stay readable instead of a solid mass. Zoom-dependent (more resolve as you zoom in).
   * Default `true`; `false` hides nothing — and the cut then treats glyphs at their own size (#561): a module
   * opens at {@link expandPx}, not at `expandPx · declutterSpacing`, so the map is finer at the same zoom.
   */
  declutter?: boolean;
  /**
   * Spacing multiplier for {@link declutter}: a glyph is hidden when its centre is within
   * `declutterSpacing·(rᵢ + rⱼ)` of a kept glyph. Default 2: kept glyphs keep a gap around them, so
   * the links between them stay visible. 1 hides only real overlaps. Above 1 the cut treats glyphs at the same
   * spacing, its {@link expandPx} with it (#561): the map at zoom `k` is the one spacing 1 shows at
   * `k / declutterSpacing`, so declutter keeps every glyph the cut opens. Below 1 the cut stays as at 1 and glyphs
   * may overlap partly, less and less, until 0 hides nothing, as `declutter: false`. In a small graph a whole
   * non-overlapping module aggregate can still be hidden (#512).
   */
  declutterSpacing?: number;
  /**
   * Mark **aggregate** glyphs (collapsed modules/subtrees, not leaves) with a thin outline **ring** set
   * a `gap` px outside the glyph, so it reads as expandable — distinguishing a collapsed module from an
   * individual node at intermediate zoom. `width`/`gap` in px (default 1.5 / 2.5), `color` any CSS
   * colour (default a dark neutral), `opacity` 0-1 (default 1).
   *
   * **Default:** with {@link moduleBoundary} set, collapsed modules get the same line as expanded ones
   * (its `width`, `color` and `opacity`, at the default gap), so a module keeps one outline whether it
   * is collapsed or open. Without it, off. Pass an object to style it separately, or `false` to turn it
   * off.
   */
  aggregateOutline?: { width?: number; gap?: number; color?: string; opacity?: number } | false;
  /**
   * Draw a thin **boundary ring** around every **expanded** module in view (#329) — the aggregates the
   * cut has opened into their members (in a {@link crossFade} band: those whose members it draws), so
   * the hierarchy stays readable as a map of nested modules while you zoom in. After a
   * `layout({ nested })` of the tree being cut, the ring is that module's disc — which is then also the
   * module's LOD geometry, so it follows its members through a drag or a transition; otherwise it is
   * centred on the module's members with their extent as its radius. `width` in the active sizeMode's units (constant px in `screen` mode, default
   * 1), `color` any CSS colour (default a dark neutral), `opacity` 0-1 (default 0.5). Rings are drawn
   * **above the links and below the nodes** (#471), so a dense module's links never hide its boundary; they
   * fade with the members they enclose under {@link crossFade}, and export with `toSVG()` / `toPNG()`. Omit
   * to disable.
   *
   * **Per module (#471).** A ring can be styled by its module:
   * - `color: "fill"` — each ring in its module's own fill, the colour the collapsed module is drawn in
   *   (its {@link NetworkStyle.nodeFill} module colour, or {@link aggregateFill}).
   * - `width: (path) => number | undefined` — each ring's width by the module's Infomap `path` (e.g.
   *   `[2, 1]` = sub-module 1 of top module 2), in the active sizeMode's units — e.g. the module's enter
   *   flow through the flow border's scale, so the boundary reads as the flow into the module. `undefined`
   *   (or a tree that is not a module hierarchy, whose aggregates have no path) takes the constant default;
   *   `0` draws no ring.
   *
   * Both are resolved once per module when the style is resolved against the tree (like
   * {@link FlowBorderSpec.moduleFlow}) — again on a `style()` or `lod()` call or a new tree — never per
   * frame. A collapsed module's default {@link aggregateOutline} still takes `moduleBoundary`'s line, with
   * the constant defaults standing in for a width accessor and `"fill"`.
   *
   * With {@link crossLevelEdges} on, a **module link** (`data(graph, { modules, moduleLinks })`, #199)
   * whose endpoint is an expanded module in view — one that no finer pair can carry, as in an Infomap
   * `.ftree` — is drawn to or from that module's ring, with its flow, instead of disappearing when the
   * module opens. Links between two expanded modules run ring to ring. Where the two circles overlap
   * (routine for the centroid + extent rings, or when the other end sits inside the ring) there is no gap
   * to run it across, so it runs between their centres instead. An expanded module whose centre is
   * off-screen keeps the off-screen rule (its links are drawn toward its centre, leaving the view).
   * Links derived from the graph's own edges are unchanged (their flow is drawn at the members), so
   * nothing is counted twice.
   *
   * Per frame the cost is O(1) per module in view the cut expands (it visits them anyway; the walk is
   * the same with rings on or off) plus, when anchoring, their own module links — never the whole tree.
   *
   * **Picking (#476).** A ring is how an open module is pointed at: hover, click and select it on its ring
   * (see {@link Network.interactive}); the hit is the module's own, with `datum.open === true`. A pointer
   * move tests the rings the frame drew, O(rings drawn), allocation-free, and resolves nothing.
   */
  moduleBoundary?: { width?: number | ((path: readonly number[]) => number | undefined); color?: string | "fill"; opacity?: number };
   /**
   * Draw **super-edges**: links between *both-visible* frontier nodes (leaf↔leaf, module↔module, or
   * aggregate↔aggregate — whatever the cut exposes), sized + coloured by their accumulated flow and
   * rendered in the active `linkStyle`. In a ragged module tree, where leaves sit at different depths, a
   * leaf is also linked to a visible *deeper* node (a finer module or a deeper leaf) holding the other end
   * of one of its edges (#325). Default `true`. @see {@link superEdges}
   */
  superEdges?: boolean;
  /**
   * Also draw super-edges between **mixed-level** visible nodes — a visible leaf (or finer aggregate)
   * and a visible *coarser* aggregate at a different cut level (the collapsed↔expanded mismatch). By
   * default such an edge is dropped: when you zoom into one region, its leaves lose their links to the
   * still-collapsed regions until both sides are at the same level again. With this on, the off-frontier
   * on-screen endpoint is projected to its **nearest present ancestor** and the edge is drawn there
   * (flows deduped), so aggregates keep their context across a mixed frontier (#139).
   *
   * **Off by default and zero added cost when off** — the projection (an `O(depth)` ancestor walk per
   * off-frontier on-screen edge + a dedup map) runs only when enabled; the same-level gather is unchanged.
   * Needs the directed super-edge CSR (the cut drawing a module hierarchy); ignored otherwise.
   */
  crossLevelEdges?: boolean;
  /**
   * **Cross-fade** level transitions (#133): the half-width, as a fraction of {@link expandPx}, of the
   * zoom band around the expand threshold over which an aggregate and its children are drawn *together*
   * — the aggregate easing out (opacity 1→0) as its children ease in (0→1, smoothstep) — so a split/merge
   * reads smoothly instead of popping. e.g. `0.3` fades over `[expandPx·0.7, expandPx·1.3]`. Applies to
   * the frontier glyphs, their borders/halos, and the super-edges (which fade with their endpoints).
   *
   * **Off by default and zero added cost when off** (`0`/omitted ⇒ the hard threshold): only the
   * transitioning band of the frontier is doubled, and the per-node alpha pass runs only when set.
   */
  crossFade?: number;
  /** Coarsening granularity for the LOD tree (depth / minimum aggregate size). */
  coarsen?: CoarsenOptions;
  /**
   * Options for the spatial tree (#103, #343): `source: "spatial"`, and every edge-less graph (which cannot
   * be coarsened). `bucket` (default 8) is the most nodes a bottom cell holds.
   */
  spatial?: SpatialLODOptions;
}

/**
 * A **module hierarchy** for {@link Network.data} (#326) — data the engine owns alongside the graph,
 * like `stateNetwork(graph, { modules })` does for a state network. Every module consumer reads it
 * whatever the LOD state: the LOD cut (its default {@link NetworkLODOptions.source}), the nested layout
 * (`layout({ nested })`), the module-aware GPU seed, and {@link NetworkHit.path}. `lod(false)` keeps it;
 * a new `data(graph)` without it clears it.
 */
export interface NetworkDataOptions {
  /**
   * The module assignment (N6 / #104): Infomap's JSON `nodes` array directly — each record's `id` is
   * the dense node index (aligned with `buildGraph`) and `path` its 1-based module chain (`[2, 1, 3]` =
   * top module 2 → sub-module 1 → the node ranked 3). Records must cover every node exactly once;
   * `data()` checks this up front and throws on a misaligned hierarchy. The module tree (and its
   * super-edges) is built lazily, once per graph + hierarchy, the first time a consumer needs it.
   * @see {@link buildModuleLODTree}
   */
  modules?: ArrayLike<ModuleNode>;
  /**
   * **Module-level links** addressed by path (#199), summed into the map's super-edges alongside those
   * derived from the graph's edges. Use it when the input carries inter-module links only in aggregate —
   * an Infomap `.ftree` stores leaf links only inside bottom modules, and each coarser link once per
   * level in its `*Links` sections — so the map draws exactly those links, with no leaf edges invented
   * to stand in for them. Requires `modules`; `data()` checks up front that every endpoint is a module or
   * leaf of that hierarchy and throws otherwise. @see {@link ModuleLink}
   *
   * The flat force layouts (`backend: "force"`, `"worker"`, `"gpu"`, `"auto"`) pull along them too (#455):
   * each is a spring between the centroids of its two endpoints' members (a leaf endpoint is itself), with
   * the leaf springs' strength times its flow over the graph's mean edge weight, and each member of a
   * module shares its pull, so the module moves as one body — in the run and in a drag reheat. A link into
   * its own endpoint's ancestor is no spring, and a link between two leaves is none either (pass it as a
   * graph edge). Module links are summed with the graph's edges, so don't repeat links the graph has.
   */
  moduleLinks?: ArrayLike<ModuleLink>;
}

/**
 * A change to the **flow and the modules** of the network the engine holds, for {@link Network.update} (#547): what
 * a re-clustering (an Infomap run) gives. Indexed per node of the loaded network. A field left out is unchanged.
 */
export interface NetworkUpdateOptions {
  /** The new per-node flow ({@link NetworkGraph.flow}), length `nodeCount`. The engine keeps its own copy. */
  flow?: ArrayLike<number>;
  /** The new module assignment, as {@link NetworkDataOptions.modules} takes it; `null` removes the modules and their
   *  links. New modules come with their own `moduleLinks` or none: the links held until now are addressed in the
   *  old modules' paths, so new modules without `moduleLinks` clear them. */
  modules?: ArrayLike<ModuleNode> | null;
  /** The new module links, as {@link NetworkDataOptions.moduleLinks} takes them; `null` removes them. Requires
   *  modules, given here or held. */
  moduleLinks?: ArrayLike<ModuleLink> | null;
}

/**
 * Options for {@link Network.stateNetwork} (#171). The engine ingests a state network + a per-**state-node**
 * module assignment, derives the physical network's overlapping-module pie wedges + module colours, and lets
 * you toggle the state ↔ physical view with {@link Network.view}.
 */
export interface StateNetworkOptions {
  /** Per-**state-node** module records (Infomap's `nodes` shape; `id` = state-node index). Drives module
   *  colours (every view) and the physical view's overlapping-module pie wedges. Optional (#494): a raw
   *  state network (before Infomap) still switches views, with no pies and the plain node fill. */
  modules?: ArrayLike<ModulePathNode>;
  /**
   * **Module-level links** of the state-node module hierarchy {@link modules} (#533), addressed by path, as
   * `data(graph, { modules, moduleLinks })` takes them ({@link NetworkDataOptions.moduleLinks}): an Infomap state
   * `.ftree` stores its leaf links only inside bottom modules and every coarser link once, in its `*Links` sections.
   * The **state view** draws exactly these links between its modules, and its layouts pull along them, as for a plain
   * network. The physical and both views have none: their modules overlap, so a module link has no single physical
   * endpoint there. Lumped ({@link lump}), a module endpoint keeps its path and a leaf endpoint, a state node, becomes
   * the lump that holds it. Requires `modules`; `stateNetwork()` checks up front that every endpoint is a module or
   * leaf of that hierarchy and throws otherwise. @see {@link ModuleLink}
   */
  moduleLinks?: ArrayLike<ModuleLink>;
  /** Pie-wedge derivation options (grouping level, flow vs count sizing). @see {@link physicalPieWedges} */
  pie?: PieWedgeOptions;
  /** The engine's own module colour scheme (shared by node colours and pie wedges), used while the style
   *  sets no `nodeFill`. To colour modules with your own palette in every view, set
   *  `style({ nodeFill: { by: "module", color } })` instead (#494). @see {@link moduleColors} */
  color?: ModuleColorOptions;
  /** Which view to show first. Default `"physical"` (so the overlapping-module pie glyphs are visible). */
  view?: "state" | "physical" | "both";
  /**
   * Lump each physical node's state nodes in one leaf module into one node in the state and both views (#529), as
   * the map equation codes them. Without `modules` every state node is in the root module, so each physical node's
   * state nodes are one node: the state view draws the physical network. The physical view is the same either way.
   * Toggle it with {@link Network.lump}. Default false. @see {@link lumpStateGraph}
   */
  lump?: boolean;
  /** Radius (world units) of the rosette of state nodes around their physical node that the state view's
   *  layout starts from when the state view is first shown after the physical layout (#495). Default: auto —
   *  a third of the physical layout's spacing. (The `"both"` view's rosette fills its containers instead.)
   *  @see {@link rosettePositions} */
  rosetteRadius?: number;
}

/**
 * What the last LOD declutter pass cost ({@link Network.declutterStats}). `probes` and `cells` are the
 * deterministic cost signature: they depend only on the glyphs and the view, never on machine speed.
 */
export interface NetworkDeclutterStats {
  /** Frontier glyphs the pass thinned (the view-culled cut, before declutter). */
  glyphs: number;
  /** Distance tests the pass ran. */
  probes: number;
  /** Grid cells the pass scanned, empty ones included. */
  cells: number;
  /** Grid cells the engine's reused declutter scratch holds: its high-water mark, 4 bytes each. */
  scratchCells: number;
}

/**
 * Which box a fit-on-layout reframe uses ({@link layoutBox}): while `"streaming"`, the layout's box less a
 * handful of flung-out stragglers, so that one cannot blow the frame up mid-run; once `"settled"`, its exact
 * box, so that the view the user is left with crops no node, a small disconnected component included.
 */
type FitPhase = "streaming" | "settled";

const DEFAULT_NODE_RADIUS = 4;
const DEFAULT_NODE_FILL = "#4878d0";
const DEFAULT_LINK_WIDTH = 1;
const DEFAULT_LINK_STROKE = "#999999";
/** The base lane's layers in draw order: the module-boundary rings above every link layer and below the nodes (#471). */
const LAYER_NAMES = ["leaf-links", "links", SELF_LOOP_LAYER, "module-boundaries", "node-halos", "nodes"] as const;
/** Base-lane layers the shader highlight (#162) drives — nodes + links (the leaf links too, #447), and the
 *  state-network physical view's pie wedges (#175), which dim/keep exactly like the node discs they sit on (no
 *  recolour). Not the aggregate halos, which carry no group/selected and so render un-dimmed. A name with no
 *  layer on the backend (no pie outside the physical view) is a no-op in `styleInstancedLayer`. The `both`
 *  view's physical containers (#315, #494) dim and keep like the pies: a container is kept while it or one of
 *  its state nodes is selected, and lit while it is hovered. */
const HL_LAYERS = ["phys-container", "nodes", "leaf-links", "links", SELF_LOOP_LAYER, "pie"] as const;
/** The empty `hoverInstances` run (#476), shared: pushed after every base emit, so it must not allocate. */
const NO_INSTANCES: [number, number] = [0, 0];
/** The padding between a `both`-view physical node's edge and its outermost state node in screen mode (#509), in
 *  px: twice the physical node's {@link CONTAINER_RING_PX} ring, so the state nodes clear it. To be settled by
 *  visual review (T2). */
const BOTH_PADDING_PX = 2;
/** The padding in world mode (#509, D5), as a share of the physical node's radius: applied after its state nodes
 *  are scaled to fit, so the gap is the same share of every physical node whatever its state nodes' sizes (T2). */
const BOTH_PADDING_SHARE = 0.1;
/** Darkening of a `both`-view container's ring: a darker shade of its own fill, as module glyphs are ringed (#495). */
const CONTAINER_RING_DARKEN = 0.62;
/** A `both`-view container ring's width in screen px at every zoom (#495), as thin as a module boundary ring. */
const CONTAINER_RING_PX = 1;

/** A state network's module hierarchy, or a plain network's (#326): the records with each node's record index. */
type Hierarchy = ModuleHierarchy;

/**
 * One of a state network's two layouts (#495): the physical graph's (drawn by the physical and both views) and the
 * state view's own. The engine works on the active one's fields; a view switch parks the other's state here and
 * restores it on return, so a view keeps its positions, its settled layout (alive for a drag's reheat) and its
 * module tree across switches.
 */
interface ViewLayout {
  /** The graph this layout places: `sg.physical` or `sg.state`, the engine's view of it after an
   *  {@link Network.update} (#547), which keeps the layout. */
  graph: NetworkGraph;
  /** The module hierarchy of that graph (the state view's modules), as `data(graph, { modules })` holds it. */
  hierarchy: Hierarchy | null;
  /** A settled run, parked with its transport alive (a drag reheats it). Never a live run: a switch stops that. */
  handle: WorkerLayoutHandle | null;
  opts: NetworkLayoutOptions;
  laidOut: boolean;
  /** The positions hold a layout or a seed ({@link Network.seedView}). */
  placed: boolean;
  /** A switch stopped its run before it settled: it runs again, warm, when its view is shown. */
  interrupted: boolean;
  /** Where that run stood (#495): it goes on over the ticks it had left at the heat it had reached. Null when its
   *  transport could not say (a nested solve, a transition): it then runs again from full heat. */
  resume: LayoutContinuation | null;
  nestedDiscs: { tree: LODTree; discs: BoundaryDiscs; size: ArrayLike<number> | undefined; drag?: NestedDragCache } | null;
  moduleTree: { graph: NetworkGraph; modules: ArrayLike<ModuleNode>; moduleLinks: ArrayLike<ModuleLink> | undefined; tree: LODTree } | null;
  moduleSprings: { tree: LODTree; graph: NetworkGraph; springs: ModuleSprings | null } | null;
  /** Which LOD tree its run's worker streams, so a drag's reheat after a switch back adopts it again. */
  lodWorkerSource: "structure" | "spatial" | null;
  /** The camera its views had when they were last shown (#495 review): restored when one is shown again, as its
   *  layout is. Null until its views are first left. The physical and both views share it, as they share the
   *  positions it frames. */
  camera: ViewTransform | null;
  /** Its positions were carried over from the other state level by a lump toggle (#529): its next run settles them
   *  where they are and keeps the camera, whatever the app's `fit`. */
  carried: boolean;
}

/** Which layout a state-network view draws (#495): the physical and both views share the physical one. */
function layoutFamily(view: "state" | "physical" | "both"): "state" | "physical" {
  return view === "state" ? "state" : "physical";
}

/**
 * A state network's state level in one of its two forms (#529): its state nodes as given, or lumped. The state and
 * both views draw the active one, held in the engine's fields; the other is parked, with its positions and no running
 * layout: it starts from the active one's picture when it is back ({@link Network.lump}).
 */
interface StateLevel {
  readonly data: StateNetworkGraph;
  readonly modules: ArrayLike<ModulePathNode> | null;
  /** The state view's layout of this level. */
  readonly layout: ViewLayout;
  /** The both view's graph of this level ({@link Network.bothGraph}). */
  readonly both: NetworkGraph;
}

/** The {@link StateLevel} of `data`, with no layout run yet; `moduleLinks` are its state view's module links (#533),
 *  `recordOf` is `modules`' record index, when known. */
function newStateLevel(
  data: StateNetworkGraph,
  modules: ArrayLike<ModulePathNode> | null,
  moduleLinks: ArrayLike<ModuleLink> | null,
  recordOf = modules ? moduleRecordIndex(data.state.nodeCount, modules) : null,
): StateLevel {
  const hierarchy = modules && recordOf ? { modules, moduleLinks: moduleLinks ?? undefined, recordOf } : null;
  // The both view draws the state graph at positions of its own: each state node at its place in its container.
  return { data, modules, layout: newViewLayout(data.state, hierarchy), both: { ...data.state, positions: new Float32Array(2 * data.state.nodeCount) } };
}

/** A state-network layout that has not run yet (#495). */
function newViewLayout(graph: NetworkGraph, hierarchy: Hierarchy | null): ViewLayout {
  return { graph, hierarchy, handle: null, opts: {}, laidOut: false, placed: false, interrupted: false, resume: null, nestedDiscs: null, moduleTree: null, moduleSprings: null, lodWorkerSource: null, camera: null, carried: false };
}

/** Forget what a layout derived from its graph's modules (#547): its module tree, springs and nested discs. */
function dropLayoutModuleCaches(layout: ViewLayout): void {
  layout.moduleTree = null;
  layout.moduleSprings = null;
  layout.nestedDiscs = null;
}

/**
 * Each lump at its state nodes' centroid (#529, #547): `to` gets 2 coordinates per lump of `lumpToState`, from `from`
 * with 2 per state node, or, with `at`, 2 per node `at[s]` drawn for state node `s` (the lump that held it).
 * O(state nodes).
 */
function lumpCentroids(to: Float32Array, lumpToState: PhysicalToState, from: ArrayLike<number>, at?: ArrayLike<number>): void {
  const { offsets, states } = lumpToState;
  for (let l = 0; l + 1 < offsets.length; l++) {
    const start = offsets[l]!, end = offsets[l + 1]!;
    let x = 0, y = 0;
    for (let i = start; i < end; i++) {
      const st = states[i]!;
      const k = at ? (at[st] ?? st) : st;
      x += from[2 * k]!;
      y += from[2 * k + 1]!;
    }
    to[2 * l] = x / (end - start);
    to[2 * l + 1] = y / (end - start);
  }
}

/** `opts` continued from where the nodes are (#495): a warm flat or nested start, for a view laid out on first show
 *  from its seed or again after a switch interrupted its run. */
function warmLayout(opts: NetworkLayoutOptions): NetworkLayoutOptions {
  if (opts.nested) return { ...opts, nested: { ...(typeof opts.nested === "object" ? opts.nested : {}), warm: true } };
  return { ...opts, warm: true };
}

/** What a screen-mode drag of both-view state nodes rewrites in place (#509): the held state nodes' instance runs,
 *  the ids of their links, and those links' runs ({@link instanceRuns}). */
interface DotDragColumns {
  readonly nodeRuns: Uint32Array;
  readonly links: Uint32Array;
  readonly linkRuns: Uint32Array;
}

/** The both view's packing (#509) for one `nodeRadius` spec and `sizeMode`: each state node's drawn radius, its
 *  offset from its physical node (its physical node's radius is {@link NetworkChart.containerRadii}), all in size
 *  units. Screen mode draws the state nodes at the state view's radii; world mode scales each physical node's state
 *  nodes to fit the radius the physical view draws it at (D5). */
interface BothPack {
  /** The spec the radii were resolved from: a new but equal spec keeps the packing (and its dragged state nodes). */
  spec: NodeRadiusSpec;
  readonly sizeMode: "world" | "screen";
  /** Each state node's radius as the state view resolves it: what an equal `style()` is compared against. */
  readonly resolvedRadii: Float32Array;
  /** Each state node's drawn radius: `resolvedRadii` in screen mode, scaled by its physical node's factor in world mode. */
  readonly nodeRadii: Float32Array;
  readonly offsets: Float32Array;
}

/** An empty offset column (#509): the idle highlight ring's in the both view's screen mode. */
const EMPTY_OFFSETS = new Float32Array(0);

/** The offsets of `ids`, gathered from a per-node offset column (#509). O(ids). */
function offsetsAt(ids: Uint32Array, offsets: Float32Array): Float32Array {
  const out = new Float32Array(2 * ids.length);
  for (let k = 0; k < ids.length; k++) {
    const g = ids[k] ?? 0;
    out[2 * k] = offsets[2 * g] ?? 0;
    out[2 * k + 1] = offsets[2 * g + 1] ?? 0;
  }
  return out;
}

/** Whether two arrays hold the same values. O(length). */
function sameValues(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Characteristic node spacing of a laid-out graph (bounding-box diagonal ÷ √count) — the scale the
 *  state-network container radii are sized against (#171). */
function physicalSpacing(positions: Float32Array, count: number): number {
  if (count <= 1) return 1;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let p = 0; p < count; p++) {
    const x = positions[2 * p]!, y = positions[2 * p + 1]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return Math.max(Math.hypot(maxX - minX, maxY - minY) / Math.sqrt(count), 1);
}

/** Shared empty visible-set for selection strategies whose emit draws the whole source directly (no
 *  per-instance gather) — e.g. the no-LOD full-graph lane — so they never allocate an all-indices array. */
const EMPTY_VISIBLE = new Uint32Array(0);

/**
 * The most circles a highlight-lane layer keeps room for while nothing is highlighted (#478): up to it, the idle
 * layer stays registered and empty, so a hover change creates no GL buffer; past it (a large selection, cleared),
 * the idle lane drops the layer and its GL buffers are freed until something is highlighted again. At 36 B per
 * circle, 2.36 MB per layer.
 */
const HIGHLIGHT_IDLE_ROOM_MAX = 65_536;

/** A highlight layer's room after an emit of `count` circles: created at `count` when it was dropped (`null`), else
 *  grown as `InstancedCircles.update` grows it (a shrink keeps the room). */
function roomAfter(count: number, room: number | null): number {
  if (room === null) return count;
  return count > room ? grownCapacity(count, room) : room;
}

/** Shared {@link NetworkHit} for no-LOD label ranking (every node is a single leaf). */
const NO_LOD_INFO: NetworkHit = { aggregate: false, count: 1 };
/** {@link NO_LOD_INFO} in state-network mode (#494): one shared object per level, so the per-frame label
 *  pass still allocates nothing. Also the hit datum of a plain state or physical node. */
const STATE_LEAF_INFO: NetworkHit = { aggregate: false, count: 1, level: "state" };
const PHYSICAL_LEAF_INFO: NetworkHit = { aggregate: false, count: 1, level: "physical" };

/** Resolve a frontier label's text: the user's `labelOf` (may return null/"" to skip a glyph), else a
 *  default (leaf → id, aggregate → "N nodes"). */
function labelText(opts: NetworkLabelOptions, id: number, info: NetworkHit): string | null | undefined {
  if (opts.labelOf) return opts.labelOf(id, info);
  return info.aggregate ? `${info.count} nodes` : String(id);
}
const DEFAULT_FORCE_ITERATIONS = 300;
/** The ease a followed warm nested stream chases its frames on (#454), ms: the length of the old warm transition. */
const FOLLOW_MS = 600;
/** The most a followed stream's ease advances per frame, ms (#454): three 60 Hz frames. */
const FOLLOW_FRAME_MS = 50;

/**
 * What a layout backend asks of the engine, known synchronously from the options (spec §12.2):
 * caller-supplied `"positions"`, a main-thread `"force"` solve, or positions that `"streaming"` in
 * asynchronously — the worker, or the GPU (`"gpu"` / `"auto"`), which may itself resolve to the worker.
 * The fit, transition, nested, state-network and drag decisions need only this; which transport a
 * streaming layout actually runs is known once a GPU device settles ({@link WorkerLayoutHandle.transport}).
 */
function layoutClass(backend: NetworkLayoutOptions["backend"]): "positions" | "force" | "streaming" | null {
  if (backend === "worker" || requestsGpu(backend)) return "streaming";
  return backend ?? null;
}

/** Whether `backend` computes the layout (`"force"`, `"worker"`, `"gpu"`, `"auto"`), rather than taking the caller's
 *  `"positions"` or none: those lay a module hierarchy out nested by default (#566). */
function computesLayout(backend: NetworkLayoutOptions["backend"]): boolean {
  const c = layoutClass(backend);
  return c === "force" || c === "streaming";
}

/**
 * Whether a layout backend asks for the GPU solve (spec §12.2): `"gpu"`, which warns when it falls back
 * to the worker, or `"auto"` (#375), which falls back silently because the worker is an expected outcome.
 * Both start the same run ({@link startGpuLayout}, or {@link startGpuNestedLayout} for a `nested` layout),
 * so everything downstream sees the same handle.
 */
function requestsGpu(backend: NetworkLayoutOptions["backend"]): backend is "gpu" | "auto" {
  return backend === "gpu" || backend === "auto";
}

/** A layout's transition length in ms (#328): `transition` when a positive finite number, else 0. */
function transitionDuration(transition: number | undefined): number {
  return transition !== undefined && Number.isFinite(transition) && transition > 0 ? transition : 0;
}

/** A CSS colour as an `rgba(r,g,b,a)` string at the given 0–255 alpha (for the faint `both`-view container fill). */
function withAlpha(css: string, alpha255: number): string {
  const c = rgb(css);
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${(alpha255 / 255).toFixed(3)})`;
}

/** Any CSS colour → RGBA bytes (for the constant-border colour). */
function rgbaBytes(css: string): [number, number, number, number] {
  const c = rgb(css);
  return [
    Math.round(c.r) & 255,
    Math.round(c.g) & 255,
    Math.round(c.b) & 255,
    Math.round((Number.isNaN(c.opacity) ? 1 : c.opacity) * 255) & 255,
  ];
}

/**
 * The network rendering engine (epic #98). A dedicated engine — nodes, links,
 * layout, and LOD are one coupled system — built on the shared {@link BaseEngine}
 * host/transform/zoom/interaction shell, rendering through the instanced lane (#100)
 * rather than the retained `Scene` path.
 *
 * N2.1 draws nodes as instanced circles. Links (#100 N2.2), the layout contract
 * proper (#101), and LOD (#103) build on this.
 */
export class Network extends BaseEngine {
  private graph: NetworkGraph | null = null;
  private styleOpts: NetworkStyle = {};
  private layoutOpts: NetworkLayoutOptions = {};
  /** Whether retained Scene layers are currently populated (SVG/Canvas path). */
  private sceneActive = false;
  /** Live handle to a running worker layout, if any. */
  private layoutHandle: WorkerLayoutHandle | null = null;
  /** While true (a `layout({ fit: true })` until its layout has landed), the camera follows the layout:
   *  each streamed frame reframes it on the layout's live bounds ({@link fitViewToLayout}) and a transition
   *  eases it along ({@link fitCamera}). Cleared once the layout settles (after a last, exact frame), on the
   *  first user gesture or node grab, by a `setTransform`, or when the layout is stopped ({@link haltLayout}). */
  private fitOnLayout = false;
  /**
   * A bound on a streaming layout's final extent that is known before its leaves are placed, as its
   * transport posts it (#427): a cold nested layout's (#324) root disc, then each streamed depth's placed
   * discs. Its early frames collapse unplaced leaves onto their module centres, so the live bounds would
   * under-frame the map and then zoom out as depths land; this bound only shrinks, down to the leaves' exact
   * box. Null while no transport has posted one — the fit then frames the live leaves. Streamed frames only
   * — a settled layout always frames on its leaves' exact box.
   */
  private fitBound: FitBox | null = null;
  /** The camera of a fitted transition (#427): its target's exact box, measured once when it starts, and
   *  the path from the view it started at to the view framing that box ({@link startTransition}). Null
   *  without one. */
  private fitCamera: { box: FitBox; path: (progress: number, end: ViewTransform) => ViewTransform } | null = null;
  /** The largest leaf radius per resolved style with per-node radii, for the fit's pad
   *  ({@link fitViewToLayout}): O(nodes) once per such style, then read per frame. Weakly keyed, so a
   *  replaced style is never kept alive by it. A constant radius needs no scan ({@link maxLeafRadius}). */
  private readonly fitRadii = new WeakMap<ResolvedNetworkStyle, number>();
  /** A streamed layout frame is waiting for the engine's coalesced frame ({@link scheduleLayoutRepaint}). */
  private streamPending = false;
  /** Bumped by every redraw request and {@link rebuild}: every path that can move positions (a stream, a drag, a
   *  transition, a settle, a data or view change). A zoom frame keeps it, so the LOD frames' loops reuse their
   *  angles over a zoom ({@link selfLoopSubset}). */
  private positionsVersion = 1;
  /** Leaves moved since the last drawn frame by a drag, a transition or a force-drag tick
   *  ({@link repaintDuringDrag}): null = none, `"all"` = every node may have moved, else the held set. */
  private moved: Uint32Array | "all" | null = null;
  /** The running position transition (#328), if any — owned by {@link layoutHandle}, kept here so a
   *  node grab can finish it. */
  private transition: PositionTransition | null = null;
  /**
   * The engine-owned module hierarchy (#326) from `data(graph, { modules, moduleLinks })`, with each
   * node's record index (`recordOf[id]`, from the one-time alignment check). Independent of
   * {@link lodOptions}, so `lod(false)` keeps it; a new `data()` replaces it. Null without one.
   */
  private hierarchy: Hierarchy | null = null;
  /**
   * The module tree last built from a hierarchy (#326), keyed by (graph, modules, moduleLinks) identity,
   * so LOD toggles, source switches and re-layouts reuse it instead of rebuilding. Part of the engine's
   * hierarchy data, so it stays resident once any consumer has built it (the cut, the nested layout, the
   * GPU seed, a hit path) — also after `lod(false)` and under `source: "structure"`, next to the
   * structural tree that cut draws — until `data()` replaces the hierarchy. Memory: ≈ 64 B per tree node
   * (nodes + modules) for its per-node arrays, plus 16 B per super-edge pair (out + in rows; a graph edge
   * adds one pair per level its endpoints' depths differ, #325) and 16 B per module link — measured
   * 119 MB for 1M nodes, 1,050 modules and 3M edges (3.4M pairs), against 564 MB for the structural
   * coarsening tree of the same graph.
   */
  private moduleTreeCache: {
    graph: NetworkGraph;
    modules: ArrayLike<ModuleNode>;
    moduleLinks: ArrayLike<ModuleLink> | undefined;
    tree: LODTree;
  } | null = null;
  /**
   * The module tree a worker is building (#428), keyed like {@link moduleTreeCache}: started by the first
   * consumer that can wait for it — a nested layout on a streaming backend, the GPU seed
   * ({@link moduleTreeLater}) — so the main thread never blocks on the build. It lands in the cache and repaints a cut that draws
   * it. `settle` also hands over a tree built on the main thread meanwhile ({@link moduleTreeOf}), so
   * whoever awaits `tree` never waits on a cancelled worker. Dropped with the graph or on destroy.
   */
  private moduleTreeJob: {
    graph: NetworkGraph;
    modules: ArrayLike<ModuleNode>;
    moduleLinks: ArrayLike<ModuleLink> | undefined;
    tree: Promise<LODTree>;
    settle(tree: LODTree): void;
    cancel(): void;
  } | null = null;
  /**
   * The module links of the last module tree as springs for the flat force layouts (#455), keyed by the tree
   * and graph it was read from; `springs` is null for a tree without module links. Memory: 12 B per module
   * link (the tree's parent array is shared, not copied).
   */
  private moduleSpringsCache: { tree: LODTree; graph: NetworkGraph; springs: ModuleSprings | null } | null = null;
  /** The explicit `lod({ modules })` {@link lod} checked against a graph when it deferred its build (#428),
   *  so the tree job does not check the same records again ({@link moduleSource}). */
  private lodAliasChecked: { options: NetworkLODOptions; graph: NetworkGraph } | null = null;
  /**
   * Whether a `layout()` has run since {@link data} set the current graph. Until one has, the positions
   * are not a layout's, and {@link lod} leaves a from-scratch tree build to the end of the call chain
   * ({@link defersTreeBuild}), where a layout later in the chain may already be building it off the
   * main thread.
   */
  private laidOut = false;
  /** LOD config when enabled (#103), else null (draw every element). */
  private lodOptions: NetworkLODOptions | null = null;
  /** Retained coarsening tree for the current graph (topology built lazily). */
  private lodTree: LODTree | null = null;
  /**
   * The LOD tree streamed by a layout worker (#103), when a streaming run has LOD on — `backend: "worker"`,
   * a `"gpu"` / `"auto"` layout that resolved to the worker (#351, #375), or the GPU solve's own LOD worker
   * (#377). Its `cx`/`cy`/`extent` are computed by the worker for every frame — written live, or applied
   * with the frame's positions — so the main thread skips the O(N) build + geometry pass and only fills
   * the style geometry once + runs the O(visible) cut. Null on the `force`/`positions` backends, the
   * worker's synchronous fallback, a GPU run whose LOD worker failed, or LOD enabled after a streaming run.
   */
  private lodWorkerTree: LODTree | null = null;
  /** Whether the current main-thread `lodTree` was built spatially (a Morton tree over the positions,
   *  #103/#343) — so it is rebuilt, not refit, when the positions change. */
  private lodSpatial = false;
  /** The tree kind the running worker streams (#343): the coarsening tree once, or a spatial tree per
   *  frame. Null when no worker streams a tree. */
  private lodWorkerSource: "structure" | "spatial" | null = null;
  /** The current spatial worker tree's handle (#343): its buffer goes back to the worker once it is no
   *  longer drawn. */
  private lodStreamed: StreamedLODTree | null = null;
  /** Whether a {@link rebuild} has drawn {@link lodStreamed} (registered it with the lane or the Scene). */
  private lodStreamedDrawn = false;
  /** Drawn spatial worker trees replaced since the last {@link rebuild}, released by it — once the lane and
   *  the Scene hold the newer tree, nothing reads them. A tree replaced before any rebuild drew it is
   *  released right away, so at most two frames stay on this side of the worker (see MAX_OUTSTANDING). */
  private lodRetired: StreamedLODTree[] = [];
  /** The root box of the last main-thread spatial tree, kept while the layout fits it (#343). */
  private lodBox: MortonBox | undefined = undefined;
  /** Sort + cell scratch for main-thread spatial rebuilds (#343): ~16 B per leaf once used. */
  private readonly mortonScratch = makeMortonScratch();
  /** Bounding-box scratch for every main-thread position pass (#343): 16 B per aggregate once used. */
  private readonly lodBounds = makeLODBoundsScratch();
  /** Scratch for every main-thread crowding pass (#426): 28 B per aggregate once used, plus ~6 B per child
   *  of each wide module it indexes (see LODCrowdingScratch). */
  private readonly lodCrowding = makeLODCrowdingScratch();
  /** Super-edge gather state for spatial trees (#343, #433): cover stamps, row memo, gather arrays. */
  private readonly lazyScratch = makeLazySuperEdgesScratch();
  /** Leaf-link scratch (#447): a stamp per leaf and the frame's leaf-link edge list, reused (4 B per leaf + 4 B per edge). */
  private readonly leafLinksScratch = makeLeafLinksScratch();
  /** Links the last emit drew as graph edges between two kept leaves (#447), for {@link superEdgeStats}. */
  private leafLinksDrawn = 0;
  /** The graph's per-incidence weights/directions for the lazy gather, built once per graph + direction. */
  private leafIncidence: LeafIncidence | null = null;
  /** Each CSR entry's edge id at its source's entry (#447): the leaf links' index walk, once per graph. */
  private leafEdgeEntries: { graph: NetworkGraph; ids: Uint32Array } | null = null;
  /** The leaf links' per-edge `selected` flags (#447), for one graph, tree, selection and direction (never mutated). */
  private leafLinkSelected: { graph: NetworkGraph; tree: LODTree; sel: ReadonlySet<string | number> | undefined; directed: boolean; flags: Uint8Array } | null = null;
  /** The last cut's frontier before declutter (a view of {@link cutScratch}): the lazy gather's covers. */
  private cutFrontier: Uint32Array = new Uint32Array(0);
  /** Whether a spatial tree's gather (lazy or from rows) has run (so {@link superEdgeStats} reports it). */
  private lazyGathered = false;
  /** Which gather stamped the last frame's kept leaves (#505: the loops on kept leaves test that stamp), if any. */
  private leafKeptBy: "lazy" | "csr" | null = null;
  /** Reusable state for an LOD frame's loops (#505), and the loops the last frame drew (for its picks). */
  private readonly keptLoops = makeKeptLoopsScratch();
  private lodLoopsDrawn: SelfLoopCache | null = null;
  /** Version of the leaf style a worker tree aggregates (#343) and computes its crowding with (#426), bumped
   *  per resolved style and per explicit `expandPx`. */
  private lodStyleVersion = 0;
  /** The view last sent to a spatial stream (#433), whose kept glyphs' super-edge rows its trees carry. */
  private lodViewPosted: LODView | null = null;
  private lodStyleVersionOf: ResolvedNetworkStyle | null = null;
  private lodStyleExpandPx: number | undefined = undefined;
  private lodStyleSpacing = 1;
  /** The leaf style version the worker's LOD stream last received. */
  private lodStylePosted = -1;
  /** Whether the current `lodTree` was built from a provided module hierarchy (N6 / #104). */
  private lodModules = false;
  /** True while a worker-LOD run is in flight (launched, not yet settled/stopped) — it will stream the tree.
   *  A `"gpu"` layout sets it once its device resolves: to the worker fallback (#351), or to the GPU solve,
   *  whose LOD worker streams the tree (#377) — cleared if that worker fails. */
  private lodStreaming = false;
  /** An asynchronous layout (worker, GPU, nested or transition) is running and has not settled (#426): the LOD
   *  tree's crowding is held at `Infinity` meanwhile — the cut opens aggregates by the footprint rule alone —
   *  and computed once when it settles or stops. */
  private layoutLive = false;
  /** Dedup guard for the one-shot deferred main-thread LOD-tree fallback (see {@link scheduleLODFallback}). */
  private lodFallbackScheduled = false;
  /** Whether the queued fallback is a build {@link lod} deferred before any layout (see
   *  {@link defersStructuralBuild}) — the one a synchronous call may pull forward ({@link flushDeferredLayers}). */
  private lodBuildDeferred = false;
  /** Whether `lodTree` has had its geometry computed at least once, so the cut may run. */
  private lodHasGeometry = false;
  /** Reusable cross-fade scratch (#133), indexed by tree-node id; grown as the tree grows, reused per cut to avoid GC. */
  private fadeScratch: Float32Array | null = null;
  /** Engine-owned {@link cut} scratch (#213): reused by every {@link computeFrontier} so the per-frame
   *  visible-set walk allocates nothing steady-state. The returned frontier is a view of it, valid until
   *  the next cut — safe because every consumer (lane select, Scene registration, label refresh) re-selects
   *  before reading and none retains the previous frontier past its own re-select. */
  private readonly cutScratch = makeCutScratch();
  /** Engine-owned {@link declutterFrontier} scratch (#213), same reuse contract as {@link cutScratch}. */
  private readonly declutterFrontierScratch = makeDeclutterFrontierScratch();
  /** Frontier glyphs the last LOD declutter pass was handed; −1 before the first ({@link declutterStats}). */
  private declutterGlyphs = -1;
  /** The expanded modules in view the last {@link computeFrontier} collected for the module-boundary
   *  rings (#329) — `count` 0 when `moduleBoundary` is off. Reused per cut, like {@link cutScratch}. */
  private readonly cutBoundaries: CutBoundaries = makeCutBoundaries();
  /** The module-boundary rings the last frame drew (#476) and the tree they ring — what a pointer move picks
   *  against ({@link pickBoundaryRing}) and where an open module's highlight goes. Null when none were drawn. */
  private drawnRings: FrontierHalosData | null = null;
  private drawnRingsTree: LODTree | null = null;
  /** The LOD node lane (null with LOD off): its retained frontier locates an open module's drawn members (#476). */
  private lodLane: InstancedLane | null = null;
  /** Scratch for {@link descendantRun} (#476). */
  private readonly hoverRun: [number, number] = [0, 0];
  /**
   * The module discs of the nested layout that placed the current positions (#329), for the tree it laid
   * out — that tree's module geometry while it is cut: every position pass places its modules on them
   * ({@link lodDiscs}), so the cut culls and expands a module by its disc and rings it there. O(modules)
   * (three floats each). Dropped by `data()` and by any other `layout()` (and a reheating drag), whose
   * positions no longer come from the nested layout. A drag re-solves one module of it in place
   * ({@link NestedDrag}): `size` is the size metric the layout sized its discs by, and `drag` what drags
   * on this layout reuse (built on the first grab).
   */
  private nestedDiscs: { tree: LODTree; discs: BoundaryDiscs; size: ArrayLike<number> | undefined; drag?: NestedDragCache } | null = null;
  /** Stops the running main-thread drag loop (its re-cool after release included), if any. */
  private stopDragLoop: (() => void) | null = null;
  /** The fade alpha the last {@link computeFrontier} produced (the live `fadeScratch`), or null when cross-fade is off. */
  private fadeAlpha: Float32Array | null = null;
  /** Cached resolved style; invalidated on style()/data() to avoid per-zoom O(n) radii recompute. */
  private resolvedCache: ResolvedNetworkStyle | null = null;
  /** The link colour spec resolved once per style()/data() call: the per-weight colour memo
   *  ({@link resolveLinkColorOf}) and the representative stroke. Kept when only `resolvedCache` is
   *  dropped — the state-network "both" view re-applies its dot radius on every streamed frame, and
   *  rebuilding these there would start the memo cold (and re-run the accessor) once per frame. */
  private linkColors: { colorOf: (weight: number) => RGBAValue; stroke: string } | null = null;
  /** No-LOD style-derived link/arrow attributes cache (#179), keyed by `resolvedCache` identity + graph:
   *  reused on a position-only layout frame so the colour/width scale accessors run O(edges) ONCE per
   *  style version, not per frame. Invalidated implicitly when `resolvedStyleCached` returns a fresh object. */
  private noLodStyleCacheFor: { style: ResolvedNetworkStyle; graph: NetworkGraph } | null = null;
  /** {@link applyLODBorderStyle}'s memo: the flow border's module values + ring colours for one (style, tree). */
  private lodBorderStyle: { style: ResolvedNetworkStyle; tree: LODTree; moduleValues: Float32Array | null; ringColors: Uint8Array | null } | null = null;
  /** {@link boundaryStyle}'s memo for a `moduleBoundary.width` accessor (#471): its per-module ring widths for one (accessor, style, tree). */
  private boundaryWidths: { widthOf: (path: readonly number[]) => number | undefined; style: ResolvedNetworkStyle; tree: LODTree; widths: Float32Array | null } | null = null;
  private noLodStyleCacheVal: NoLodStyleCache | null = null;
  /** No-LOD per-instance `selected` flag columns cache (#240), keyed like the style cache PLUS the
   *  selection version: reference-stable across position-only frames (so the renderer's identity check
   *  skips their O(nodes)+O(edges)-per-layer conversion + re-upload), rebuilt FRESH on any selection
   *  change ({@link onLaneSelectionChanged} / {@link interactive} disable call
   *  {@link invalidateNoLodSelected}) so the changed flags DO upload. Never mutated in place. The key holds
   *  the selection set too: `select()` replaces it, also while the lane waits for a tree and hears no
   *  change (#428). */
  private noLodSelectedCacheFor: { style: ResolvedNetworkStyle; graph: NetworkGraph; selected: ReadonlySet<string | number> | undefined } | null = null;
  private noLodSelectedNodes: Uint8Array | null = null;
  private noLodSelectedLinks: Uint8Array | null = null;
  /** The self-link loops' `selected` flags (#505), gathered from {@link noLodSelectedLinks}; null when stale. */
  private noLodSelectedLoops: Uint8Array | null = null;
  /** The physical-view pie's per-wedge flags (#175), cached on the same contract, plus the wedge set
   *  they were built for (a new {@link stateNetwork} can swap `pieWedges` under the same key). */
  private noLodSelectedPie: { wedges: PhysicalPieWedges; flags: Uint8Array } | null = null;
  /** Registry key for the single network instanced lane (#108-B). */
  private readonly NET_LANE = "network";
  /** Registry key for the companion selection/hover ring overlay lane (#105 N7c-2), drawn on top. */
  private readonly NET_HL_LANE = "network-highlight";
  /** The room (circles) of each highlight-lane layer on the GPU, followed as the lane grows it (`grownCapacity`);
   *  `null` once the idle lane dropped the layer for {@link HIGHLIGHT_IDLE_ROOM_MAX} (#478). */
  private readonly hlRoom: { ring: number | null; boundary: number | null } = { ring: 0, boundary: 0 };
  /** The dispatch layer name node picks resolve to (selection/hover are keyed under it). */
  private readonly NODE_LAYER = "nodes";
  /** The `hit.layer` value link picks resolve to (#141), distinguishing a link hit from a node hit. */
  private readonly LINK_LAYER = "links";
  /** Re-cool tail (ticks) the main-thread `force` drag runs after release before the sim stops (#140). */
  private static readonly DRAG_COOL_FRAMES = 90;
  /** Node interaction opts set via {@link interactive} (selection/hover/tooltip). Null = pick-only.
   *  Datum-typed as {@link NetworkHit} — the node/aggregate a pick resolves to. */
  private interactiveOpts: InteractiveLayerOptions<NetworkHit> | null = null;
  /** GPU-readback link picking opt-in (#141). Off ⇒ links carry no pick model and the lane has no
   *  `gpuPick`, so hover/click never resolves a link (zero added GPU cost). Toggled by {@link pickLinks}. */
  private pickLinksEnabled = false;
  /** Maps a picked link instance index (gl_InstanceID) → a {@link NetworkLinkHit} HoverHit, captured per
   *  emit so it matches the link set currently in the pick FBO. Null when no links are drawn. */
  private linkResolve: ((index: number) => HoverHit | null) | null = null;
  /** No-LOD label candidate source (#212): the lazily-built position grid + its staleness flag.
   *  `stale` is raised by {@link rebuild} and {@link scheduleLayoutRepaint} — the funnels every
   *  position-mutating repaint goes through (layout streaming, drag, settle, data/layout change) —
   *  so a pan/zoom {@link refreshLabels} on settled positions queries the grid in O(visible) while
   *  a refresh over moving positions falls back to the plain scan (see label-candidates.ts). */
  private readonly labelSource: CandidateSource = { grid: null, stale: true };
  /** Reusable candidate-id scratch for {@link refreshLabels} (retained typed buffers — the gather
   *  allocates nothing per frame in the steady state). */
  private readonly labelCand = new CandidateList();
  /** The LOD twin of {@link labelCand}: the in-view frontier ids (frontier order), plus the list-position
   *  scratch {@link descendingInListOrder} ranks them in when a `max` cap applies. */
  private readonly lodLabelCand = new CandidateList();
  private readonly lodLabelRank = new CandidateList();
  /** The LOD lane's last emitted style columns ({@link frontierLayers}): an unchanged column is re-emitted
   *  as the same array so its GPU re-upload is skipped. Cleared whenever the LOD lane stops emitting. */
  private readonly lodColumns = new StableColumns();
  /** The pie layer's columns (#494): an emit hands back the previous array of a column whose values held, so the
   *  WebGL pie skips its upload — a palette `style()` uploads the colours alone, a drag frame the centres. */
  private readonly pieColumns = new StableColumns();
  /** Engine-owned {@link superEdges} scratch (#210): reused every LOD emit so the per-frame gather is
   *  O(frontier + drawn super-edges) — no O(tree.size) allocation per zoom frame. Shared by the WebGL
   *  lane emit and the retained-Scene registration (they never run concurrently; outputs never alias it). */
  private readonly superEdgesScratch = makeSuperEdgesScratch();
  /** Derived parent-pointer cache for the ancestor-aware selection highlight (#162), used only when the
   *  LOD tree carries no `parent` (coarsening/spatial). Keyed by tree identity; see {@link treeParent}. */
  private derivedParentFor: LODTree | null = null;
  private derivedParent: Int32Array | null = null;
  /** The holders of the node selection on the LOD tree (#538, {@link markHolders}): rebuilt when the
   *  selection or the tree changes ({@link holdersOf}), never per frame. `flags` only grows, and a rebuild
   *  clears just the previous marks. `builds` counts the rebuilds, for {@link holderStats}. */
  private readonly holders = { tree: null as LODTree | null, sel: null as ReadonlySet<string | number> | null, stale: true, flags: new Uint8Array(0), marked: [] as number[], builds: 0 };
  /** Frontier label options (#105 N7b); null until {@link labels} is enabled. The overlay itself
   *  ({@link BaseEngine.labelLayer}), its placement/routing, and the export-anchor retention for the
   *  WebGL export-only text stash (#219) all live in the base (shared with plot/geo labels, #223). */
  private labelOpts: NetworkLabelOptions | null = null;
  /** Memoizing text measurer for the current label set (#204): label text is derived per frame from
   *  the frontier, so each distinct string is measured once here and reused on every later frame —
   *  the collision box is real without putting `measureText` on the per-frame path. */
  private labelMeasure: TextMeasurer | null = null;
  /** While a node-drag is active (#140), re-pins the held positions over each worker frame before it
   *  paints — in copy mode the worker's streamed snapshot would otherwise clobber the held nodes the
   *  main thread is holding under the cursor. Null when no drag is in flight. */
  private dragReapply: (() => void) | null = null;
  /** State-network mode (#171): the ingested state network, or null for a plain graph. When set, the
   *  engine renders one of its three views ({@link activeView}), each with the layout it draws ({@link viewLayouts}). */
  private stateData: StateNetworkGraph | null = null;
  /** The state network as given to {@link stateNetwork}, with its modules and module links (#529, #533): what
   *  {@link lump} lumps. */
  private stateSource: { graph: StateNetworkGraph; modules: ArrayLike<ModulePathNode> | null; moduleLinks: ArrayLike<ModuleLink> | null; recordOf: Int32Array | null } | null = null;
  /** The lumped network (#529), built the first time it is drawn and kept for the state network. */
  private lumpedNet: LumpedStateNetwork | null = null;
  /** Whether the state and both views draw {@link lumpedNet} (#529). */
  private lumpActive = false;
  /** The state level not drawn now (#529), parked: null until lumping is first toggled. */
  private otherLevel: StateLevel | null = null;
  /** The state network's two layouts (#495): the physical graph's (the physical and both views) and the state
   *  view's own. The active one's state is in the engine's fields; the other's is parked here. */
  private viewLayouts: { physical: ViewLayout; state: ViewLayout } | null = null;
  /** The `both` view's graph (#495): the state graph's topology with positions of its own, derived from the
   *  physical layout and each state node's place in its physical node ({@link bothPack}). In screen mode each
   *  position is its physical node's (the anchor) and the offset is drawn on the GPU (#509). */
  private bothGraph: NetworkGraph | null = null;
  /** The both view's packing (#509), built once per `nodeRadius` spec and `sizeMode` ({@link ensureBothPack}):
   *  never per zoom or layout frame. Its physical radii are {@link containerRadii}. */
  private bothPack: BothPack | null = null;
  /** The offset ranges a state node drag rewrote in place since the last no-LOD emit (#509), handed to that emit
   *  ({@link attachOffsetChanges}) so it uploads only them. */
  private pendingOffsetChanges: { nodes: Uint32Array; links: Uint32Array } | null = null;
  /** The both view's screen-mode state node positions as the retained Scene bakes them (#509): anchor + offset ÷ k
   *  at the zoom of the last bake ({@link bakedBothGraph}). Reused across re-bakes. */
  private bothBaked: Float32Array | null = null;
  /** The app's last {@link layout} options in state-network mode (#495): what a view never laid out runs with
   *  when it is first shown, and a view whose run a switch interrupted when it is shown again. */
  private lastStateLayout: NetworkLayoutOptions | null = null;
  /** The continuation the run a view switch is starting goes on from (#495), read by {@link startStreamingLayout}
   *  during that call only. */
  private layoutResume: LayoutContinuation | null = null;

  /** The active view of the state network (#171). `physical` = aggregated links + overlapping-module
   *  pie glyphs; `state` = the state graph with its modules, laid out on its own (#495); `both` = state
   *  nodes confined inside their physical node's container disc, with state-level links. Ignored unless
   *  {@link stateData} is set. */
  private activeView: "state" | "physical" | "both" = "physical";
  /** Per-physical-node overlapping-module pie wedges (#171); the physical view draws these as pies. Null
   *  for a state network without modules (#494). */
  private pieWedges: PhysicalPieWedges | null = null;
  /** The state network's per-state-node module records (#494); null without modules. */
  private stateModules: ArrayLike<ModulePathNode> | null = null;
  /** The engine's own module colour scheme ({@link StateNetworkOptions.color}), for the default fill. */
  private stateColorOpts: ModuleColorOptions | undefined = undefined;
  /** The state network's pie options ({@link StateNetworkOptions.pie}): {@link update} derives the pies again (#547). */
  private statePie: PieWedgeOptions | undefined = undefined;
  /** The module each node of a view's graph is coloured by (#494): a state node's enclosing module, a
   *  physical node's (first) module at the pie level. Built once per state network, on first use. */
  private stateNodeModules: { state: NodeModules; physical: NodeModules; wedge: Int32Array; dominant: Int32Array } | null = null;
  /** A plain network's {@link NodeModules} for `nodeFill: { by: "module" }` (#494), per hierarchy. */
  private hierarchyNodeModules: { hierarchy: object; modules: NodeModules } | null = null;
  /** The resolved module fills of a state network (#494), kept across the both view's radius-only
   *  re-resolutions (one per streamed layout frame), so a frame never asks a colour accessor again. Keyed by
   *  the fill spec; dropped by `style()` and a new state network. */
  private stateFills: { spec: NodeFillSpec | undefined; state?: ResolvedNodeFill; physical?: ResolvedNodeFill; pie?: Uint8Array; container?: Uint8Array; palettes: ModulePalette[] } | null = null;
  /** {@link fillSpec}'s result for the style's (nodeFill, moduleColor) and whether a state network has modules. */
  private fillSpecKept: { nodeFill: NodeFillSpec | undefined; moduleColor: ModuleColor | undefined; state: boolean; spec: NodeFillSpec | undefined } | null = null;
  /** The module colours of a module tree's aggregates (#494) under a `{ by: "module" }` fill, per (tree, style):
   *  built when the style is applied to the tree, never per frame. */
  private moduleAggregateFill: { tree: LODTree; palette: ModulePalette; fill: FillAggregate | undefined } | null = null;
  /** `both`-view physical node radii in size units (#509): each encloses its packed state nodes, plus a padding
   *  ({@link ensureBothPack}). */
  private containerRadii: Float32Array | null = null;
  /** The `both` view's container layer columns (#494): built once per (radii, fill) and reused by every
   *  emit, so a drag or layout frame re-emits the same arrays (and the renderer skips their upload). */
  private containerColumns: { radii: Float32Array; fill: Uint8Array | null; colors: Uint8Array; borders: Float32Array; borderColors: Uint8Array; groups: Float32Array } | null = null;
  /** Container `selected` flags (#315) for one selection set: rebuilt on a selection change only. */
  private containerSelected: { selected: ReadonlySet<string | number> | undefined; flags: Uint8Array } | null = null;
  /** `both`-view state-node `groups2` column (#494): `stateCount + physical`, so hovering a container (that
   *  id) keeps its state dots lit. Built once per state network. */
  private bothNodeGroups2: Float32Array | null = null;
  /** The LOD the app asked for in state-network mode (#494), kept across view switches; each view applies the
   *  part it takes ({@link viewLOD}) as {@link lodOptions}. Dropped by a new state network, as `lodOptions` is. */
  private stateLODRequest: NetworkLODOptions | null = null;
  /** The radius (world units) of the rosette the state view's layout starts from on first show (#495); null =
   *  auto from the physical layout scale. */
  private rosetteRadius: number | null = null;
  /** Registry key + layer name for the physical-view pie glyphs (drawn on top of the node discs). */
  private readonly PIE_LAYER = "pie";
  /** Registry key + layer name for the `both`-view physical container discs (drawn under the state nodes). */
  private readonly CONTAINER_LAYER = "phys-container";
  /** Every retained Scene layer the vector path registers ({@link registerNetworkScene}). */
  private readonly SCENE_LAYERS: readonly string[] = [this.CONTAINER_LAYER, "links", "arrows", "module-boundaries", "node-halos", this.NODE_LAYER, this.PIE_LAYER];
  /** Every layer name the base network lane can put on the backend: the standard set plus the
   *  state-network overlays (#171). BOTH lane branches register all of it, whatever the current mode,
   *  because an emit-set change removes only the names the NEW entry lists — so a pie/container drawn by
   *  the previous lane (no-LOD physical view → `lod()` on, or a state network → `data(plainGraph)`) is
   *  dropped instead of lingering, stale, on the backend (#175). Removing an absent layer is a no-op.
   *  A new layer that either branch emits (e.g. #174's frontier pie) must join this list. */
  private readonly LANE_LAYERS: readonly string[] = [this.CONTAINER_LAYER, ...LAYER_NAMES, this.PIE_LAYER];

  constructor(host: HTMLElement, opts: NetworkOptions = {}) {
    super(host, opts);
    // Push whatever data exists once the initial backend is ready: data() may be called
    // before whenReady, and a *first* backend install does not fire onBackendSwapped.
    void this.whenReady().then(() => this.rebuild());
  }

  /**
   * Set the graph to render (built via `buildGraph` / `parseEdgeList`), optionally with its **module
   * hierarchy** (#326): `data(graph, { modules, moduleLinks })`. The engine owns the hierarchy as data,
   * like the graph — the LOD cut draws it by default, `layout({ nested })` and the GPU module seed lay it
   * out, and picks report each target's {@link NetworkHit.path} — whether LOD is on, off, or cutting
   * the graph structurally (`lod({ source: "structure" })`). `lod(false)` keeps it. `data(graph)`
   * without it clears any previous hierarchy (it belongs to the previous data).
   *
   * The records are checked against the graph here, once (every node exactly once), and so are the
   * module links' endpoints (each a module or leaf of that hierarchy) — a bad hierarchy throws here,
   * leaving the engine unchanged; the module tree is built lazily, once, when first needed.
   * Leaves any state-network mode ({@link stateNetwork}) — a plain graph replaces it.
   */
  data(graph: NetworkGraph, opts: NetworkDataOptions = {}): this {
    // Load, then the step update() runs (#547): the module checks and the module handling live there.
    const plan = planNetworkUpdate("network.data", graph.nodeCount, { modules: opts.modules ?? null, moduleLinks: opts.moduleLinks ?? null }, null);
    this.clearStateNetwork();
    this.adoptGraph(graph);
    this.applyUpdate(plan);
    return this.rebuild();
  }

  /**
   * Change the **flow and the modules** of the network the engine holds (#547), keeping its nodes, links, weights and
   * positions: what a re-clustering gives. `net.update({ flow, modules, moduleLinks })` — a field left out is
   * unchanged, `modules: null` removes the modules and their links. Everything is checked first, as {@link data}
   * checks its hierarchy, and a bad change throws with the engine unchanged; so does a call with no network loaded.
   *
   * Kept: the positions and the layout state, the camera, the selected nodes (the same ids), and the style options —
   * spec styles (`{ by: "flow" }`, `{ by: "module" }`) re-resolve against the new flow and modules. Rebuilt: the
   * resolved style and module colours, the module tree (and so a LOD cut drawn from it, with its module links), the
   * module springs and the nested discs. A structural or spatial LOD tree is kept, with its sizes and colours
   * recomputed. New modules without `moduleLinks` clear the held module links: those name the old modules' paths.
   * New modules also drop a selected module (a LOD aggregate) of the old ones, and `on("select")` hears the selection
   * left; an aggregate of a kept tree stays. The hover is cleared, as {@link lump} clears it.
   *
   * A running layout stops, as `data()` stops it, and the positions stay where it left them: continue it warm with
   * {@link layout} if you want to. `update()` itself never lays out. The caller's arrays are never written.
   *
   * O(nodes + total module path length + module links) for the checks and the copied flow — no topology rebuild, no
   * layout — plus the module tree build when a LOD cut draws modules. That build takes the path a reload takes, so
   * the main thread blocks no longer than on one: on a plain network it runs at the end of the call chain, as
   * {@link lod} builds one after {@link data}, so a {@link layout} chained after `update()` that builds the tree on a
   * worker (#428) builds this one there too; nothing is drawn until it lands. On a state network the state view
   * builds it on the main thread, as {@link stateNetwork} and a view switch do.
   *
   * On a {@link stateNetwork} the change is indexed per state node. The physical flow is its state nodes' sum, and
   * the pies, module colours, the state view's modules and module links, and the both view's packing follow the new
   * flow and modules. Every view keeps its positions, its camera and its layout state. The runs stop: the active
   * view's is the caller's to continue, and a parked view whose run had not settled runs again, warm, when it is
   * shown, from full heat (the heat it had reached belonged to the old flow and modules); a settled parked run is
   * stopped. Lumped ({@link lump}), the lumps are made again from the new modules: each starts at its state nodes'
   * centroid in the state view's picture. `update()` starts no layout, so in a lumped state view on screen the new
   * lumps stay there until the caller's warm {@link layout}; a state view shown later settles them with a warm run of
   * the app's last {@link layout} options, as after `lump(true)`. The selected nodes are kept, a lump's mapped
   * through its state nodes, a both-view container's to the same physical node's.
   */
  update(opts: NetworkUpdateOptions): this {
    const graph = this.graph;
    if (!graph) throw new Error("network.update: no network loaded");
    if (this.stateData) return this.updateState(opts);
    const plan = planNetworkUpdate("network.update", graph.nodeCount, opts, this.hierarchy);
    const replaced = this.replacedModuleTree(plan);
    this.clearHover(); // as lump() clears it: the hovered glyph may be an old module
    this.applyUpdate(plan);
    if (this.lodOptions) {
      if (this.lodUsesModules() && !this.moduleTreeBuilt()) {
        // The new module tree is built as lod() builds one after data() (#428): at the end of the call chain, so
        // a layout() chained after this call builds it on a worker instead, and the main thread blocks no longer
        // than on a reload. Nothing is drawn until it lands.
        this.lodTree = null;
        this.lodModules = false;
        this.lodHasGeometry = false;
        this.deferLODBuild();
      } else this.recomputeLODGeometry(); // a kept tree's sizes and colours
    }
    const dropped = this.dropAggregates(replaced);
    this.rebuild();
    if (dropped) this.announceSelection();
    return this;
  }

  /** The module tree drawn now that `plan` replaces (#547): the engine's own, when the modules change. Null when the
   *  cut draws no module tree, an explicit `lod({ modules })` one (kept), or the modules stay. */
  private replacedModuleTree(plan: NetworkUpdatePlan): LODTree | null {
    return plan.hierarchy !== undefined && this.lodModules && !this.lodOptions?.modules ? this.lodTree : null;
  }

  /**
   * Drop the selected aggregates of `tree`, a module tree an {@link update} replaces (#547): their ids belong to the
   * old modules. A node keeps its id. Silent: returns whether the selection changed, for the caller to announce once
   * it has rebuilt. O(selected).
   */
  private dropAggregates(tree: LODTree | null): boolean {
    const sel = this.selectedIds(this.NODE_LAYER);
    if (!tree || !sel) return false;
    const leaves = tree.leafCount;
    let dropped = false;
    for (const id of sel) if (Number(id) >= leaves) dropped = true;
    if (!dropped) return false;
    this.remapLaneIds(this.NODE_LAYER, (id) => (Number(id) >= leaves ? null : id));
    this.invalidateNoLodSelected();
    return true;
  }

  /** Announce the node layer's selection as it stands, through {@link select} (`on("select")` hears it). */
  private announceSelection(): void {
    const sel = this.selectedIds(this.NODE_LAYER);
    this.select(this.NODE_LAYER, sel && sel.size > 0 ? [...sel] : null);
  }

  /**
   * Apply a checked change to the flow and the modules ({@link planNetworkUpdate}) to the loaded graph: the step
   * {@link update} runs, and {@link data} runs after it loads a graph (#547). Stops a running layout, as its run was
   * pulling with the previous modules; keeps the positions and the topology caches. The engine holds its own graph
   * view with the new flow, sharing every other buffer with the caller's graph. The caller rebuilds.
   */
  private applyUpdate(plan: NetworkUpdatePlan): void {
    const graph = this.graph;
    if (!graph) return;
    this.haltLayout();
    this.moved = null; // the rebuild draws the whole graph
    if (plan.flow) this.graph = { ...graph, flow: plan.flow };
    if (plan.hierarchy !== undefined) this.hierarchy = plan.hierarchy;
    this.dropModuleCaches();
    this.dropStyleCaches();
  }

  /**
   * {@link update} on a state network (#547): the checks, the shared step ({@link applyStateUpdate}), then the active
   * view drawn as a view switch shows it, with no layout run. Everything is checked before anything changes, so a bad
   * change throws with the engine unchanged. O(state nodes + total module path length + module links) for the checks,
   * the physical flow and the pies, plus a lumping (O(state nodes + state links)) while lumped, plus the drawn view's
   * LOD tree as a view switch builds it.
   */
  private updateState(opts: NetworkUpdateOptions): this {
    const source = this.stateSource;
    const sg = this.stateData;
    const layouts = this.viewLayouts;
    if (!source || !sg || !layouts) return this;
    const plan = planNetworkUpdate("network.update", source.graph.state.nodeCount, opts, this.heldStateHierarchy());
    const view = this.activeView;
    // Lumped, the selection of the state or both view: its state nodes (a container as `stateCount + p`), mapped to
    // the new lumps below. New modules drop a selected state-view aggregate first: it is an old module.
    const lumpSel = this.lumpActive && view !== "physical" ? this.selectedIds(this.NODE_LAYER) : undefined;
    let selStates: number[] | null = null;
    if (lumpSel && lumpSel.size > 0) {
      const S = sg.state.nodeCount;
      const sel = plan.hierarchy !== undefined && view === "state" ? new Set([...lumpSel].filter((id) => Number(id) < S)) : lumpSel;
      selStates = this.mapLumpSelection(sel, false);
      this.dropNodeInteraction();
    }
    // Unlumped, every id stays but a selected aggregate of the module tree the new modules replace. The app's
    // explicit `modules` in its LOD request is dropped with them, so its tree goes too.
    const replaced = !lumpSel && plan.hierarchy !== undefined && this.lodModules ? this.lodTree : null;
    this.clearHover(); // as lump() clears it
    // The runs were pulling with the previous flow and modules: they stop, and the positions stay. A parked view whose
    // run had not settled runs again, warm, when it is shown; the active view is the caller's to continue.
    this.haltLayout();
    this.stopParkedLayouts(layouts[layoutFamily(view)]);
    this.applyStateUpdate(plan);
    const both = this.bothGraph;
    if (!both) return this;
    // Draw the active view as a view switch shows it ({@link applyView}), with no layout run.
    const layout = layouts[layoutFamily(view)];
    if (this.lumpActive && view === "state") this.restoreLayout(layout); // the new lumps' layout
    this.lodOptions = this.stateLODRequest ? this.viewLOD(this.stateLODRequest) : null;
    this.showGraph(view === "both" ? both : layout.graph);
    this.hierarchy = view === "state" ? layout.hierarchy : null;
    if (view === "both") this.syncBoth();
    if (this.lodOptions) this.recomputeLODGeometry();
    const dropped = this.dropAggregates(replaced);
    this.rebuild();
    const lumpedNet = this.lumpedNet;
    if (lumpSel && lumpSel.size > 0 && lumpedNet) {
      const S = lumpedNet.stateToLump.length;
      const L = lumpedNet.graph.state.nodeCount;
      const mapped = new Set<number>();
      for (const id of selStates ?? []) mapped.add(id < S ? (lumpedNet.stateToLump[id] ?? id) : L + id - S);
      this.select(this.NODE_LAYER, mapped.size > 0 ? [...mapped] : null);
    } else if (dropped) this.announceSelection();
    return this;
  }

  /** The state network's module hierarchy as given, indexed per state node (#547). Null without modules. */
  private heldStateHierarchy(): ModuleHierarchy | null {
    const source = this.stateSource;
    return source?.modules && source.recordOf ? { modules: source.modules, moduleLinks: source.moduleLinks ?? undefined, recordOf: source.recordOf } : null;
  }

  /**
   * Apply a checked change to the flow and the modules ({@link planNetworkUpdate}) to the loaded state network: the
   * step {@link update} runs, and {@link stateNetwork} runs after it loads a network (#547). The engine's own views of
   * the state and physical graphs take the new flow (the physical flow is its state nodes' sum), sharing links,
   * weights, CSR, `stateToPhysical` and every positions buffer with the caller's, which is never written. Derives the
   * pies, the state level's modules and module links and, lumped, new lumps: each starts at its state nodes' centroid
   * in the state view's picture, settled warm when the state view next shows them, as after lump(true). Every view
   * keeps its positions, camera and layout state. The caller stops the runs and draws the active view.
   */
  private applyStateUpdate(plan: NetworkUpdatePlan): void {
    const source = this.stateSource;
    const layouts = this.viewLayouts;
    if (!source || !layouts) return;
    const given = source.graph;
    const graph: StateNetworkGraph = plan.flow
      ? { ...given, state: { ...given.state, flow: plan.flow }, physical: { ...given.physical, flow: groupFlow(plan.flow, given.stateToPhysical, given.physicalCount) } }
      : given;
    const { state, physical } = graph;
    const hierarchy = plan.hierarchy === undefined ? this.heldStateHierarchy() : plan.hierarchy;
    const modules = hierarchy?.modules ?? null;
    const moduleLinks = hierarchy?.moduleLinks ?? null;
    // Lumped, the lumps of the new modules; otherwise they are made again when lumping is next turned on.
    const lumpedNet = this.lumpActive ? lumpStateGraph(graph, modules, moduleLinks) : null;
    this.moved = null; // the rebuild draws the whole graph
    this.dropModuleCaches();
    this.stateSource = { graph, modules, moduleLinks, recordOf: hierarchy?.recordOf ?? null };
    // The pies from the state nodes as given: lumped or not, each wedge's share is the same.
    this.pieWedges = modules ? physicalPieWedges(graph, modules, this.statePie) : null;
    this.pieColumns.clear();
    // An explicit `modules` in the app's LOD request named the previous modules, as on a new state network.
    const request = this.stateLODRequest;
    if (plan.hierarchy !== undefined && request?.modules) this.stateLODRequest = { ...request, modules: undefined, moduleLinks: undefined };
    layouts.physical.graph = physical;
    dropLayoutModuleCaches(layouts.physical);
    // The state level as given, drawn or parked, keeps its layout under the new flow and modules.
    const sg = this.stateData;
    const both = this.bothGraph;
    const asGiven = this.lumpActive ? this.otherLevel : sg && both && { data: sg, modules: this.stateModules, layout: layouts.state, both };
    const givenLevel: StateLevel | null = asGiven ? { data: graph, modules, layout: asGiven.layout, both: { ...state, positions: asGiven.both.positions } } : null;
    if (givenLevel) {
      givenLevel.layout.graph = state;
      givenLevel.layout.hierarchy = hierarchy;
      dropLayoutModuleCaches(givenLevel.layout);
    }
    if (lumpedNet) {
      // New lumps, one state-view picture (#529): each starts at its state nodes' centroid, where their old lumps are
      // drawn, and the state view settles them warm when it next shows them, as after lump(true).
      const left = layouts.state;
      const next = newStateLevel(lumpedNet.graph, lumpedNet.modules, lumpedNet.moduleLinks);
      const old = this.lumpedNet;
      if (left.placed && old) {
        lumpCentroids(next.layout.graph.positions, lumpedNet.lumpToState, left.graph.positions, old.stateToLump);
        next.layout.placed = true;
        next.layout.carried = true;
        next.layout.camera = left.camera;
      }
      this.otherLevel = givenLevel;
      this.lumpedNet = lumpedNet;
      this.stateData = lumpedNet.graph;
      this.stateModules = lumpedNet.modules;
      layouts.state = next.layout;
      this.bothGraph = next.both;
    } else if (givenLevel) {
      this.otherLevel = null; // the old lumps
      this.lumpedNet = null;
      this.stateData = graph;
      this.stateModules = modules;
      this.bothGraph = givenLevel.both;
    }
    // Derived from the flow and the modules drawn: rebuilt as they are next needed.
    this.bothPack = null;
    this.bothBaked = null;
    this.pendingOffsetChanges = null;
    this.containerRadii = null;
    this.containerColumns = null;
    this.containerSelected = null;
    this.bothNodeGroups2 = null;
    this.stateNodeModules = null;
    this.stateFills = null;
  }

  /** Drop the state-network mode and everything derived from it (#494). */
  private clearStateNetwork(): void {
    this.stopParkedLayouts();
    this.viewLayouts = null;
    this.bothGraph = null;
    this.bothPack = null;
    this.bothBaked = null;
    this.lastStateLayout = null;
    this.stateData = null;
    this.stateSource = null;
    this.lumpedNet = null;
    this.lumpActive = false;
    this.otherLevel = null;
    this.pieWedges = null;
    this.stateModules = null;
    this.stateNodeModules = null;
    this.stateFills = null;
    this.containerRadii = null;
    this.containerColumns = null;
    this.containerSelected = null;
    this.bothNodeGroups2 = null;
    this.pieColumns.clear(); // the previous network's wedges
  }

  /** Point the engine at `graph` and drop the per-graph caches (layout, module tree, LOD tree, resolved style,
   *  parent cache); unlike {@link data} it does NOT clear the state-network mode. The caller rebuilds once it is
   *  done with the new graph. */
  private adoptGraph(graph: NetworkGraph): void {
    this.haltLayout(); // any worker layout is tied to the previous graph's buffers
    // …and so is everything the previous graph was laid out with.
    this.dropModuleCaches();
    this.laidOut = false;
    this.showGraph(graph);
  }

  /** Drop what the graph's modules derive for its layouts (#547): the module tree, its springs, the nested discs. */
  private dropModuleCaches(): void {
    this.moduleTreeCache = null;
    this.moduleSpringsCache = null;
    this.cancelModuleTreeJob();
    this.nestedDiscs = null;
  }

  /** Drop the resolved style and what it derives from the flow and the modules (#547): ring and module colours,
   *  module-boundary widths, link colours. */
  private dropStyleCaches(): void {
    this.lodBorderStyle = null; // the tree's ring colours
    this.moduleAggregateFill = null; // and its module colours (#494)
    this.boundaryWidths = null; // and its module-boundary widths
    this.resolvedCache = null;
    this.linkColors = null;
  }

  /**
   * Point the engine at `graph` to draw it, and drop what it drew of the previous one: per-node style arrays sized
   * to it, the LOD trees, the resolved style. Unlike {@link adoptGraph} it leaves the layout alone, so a state
   * network's view switch keeps each view's layout state (#495, {@link applyView}).
   */
  private showGraph(graph: NetworkGraph): void {
    this.moved = null; // leaf ids of the previous graph: the rebuild below draws the new one in full
    this.graph = graph;
    // Drop per-node style arrays sized to the PREVIOUS graph — the idiomatic re-render on a graph swap is
    // `net.data(g).style(s)`, but data() rebuilds first, and resolving a stale-length `flowBorder.flow` /
    // `nodeRadius` array against the new graph would throw (e.g. "flowBorder.flow length 1000 !== nodeCount
    // 2000" when a node-count slider changes). They must be re-supplied for the new graph anyway; the next
    // style() call does that. Accessors / `{ by }` specs are graph-relative and kept.
    const n = graph.nodeCount;
    const fb = this.styleOpts.flowBorder;
    if (fb && fb.flow instanceof Float32Array && fb.flow.length !== n) {
      this.styleOpts = { ...this.styleOpts, flowBorder: undefined };
    }
    if (this.styleOpts.nodeRadius instanceof Float32Array && this.styleOpts.nodeRadius.length !== n) {
      this.styleOpts = { ...this.styleOpts, nodeRadius: undefined };
    }
    // New topology + position buffer: drop the retained LOD tree and the resolved-style cache.
    this.dropStyleCaches();
    this.lodTree = null;
    this.lodWorkerTree = null;
    this.lodWorkerSource = null;
    this.lodStreamed = null;
    this.lodBox = undefined;
    this.leafIncidence = null;
    this.leafEdgeEntries = null;
    this.lodSpatial = false;
    this.lodModules = false;
    this.lodHasGeometry = false;
    this.derivedParentFor = null; this.derivedParent = null; // drop the ancestor-aware parent cache (#162)
    this.fitBound = null; // tied to the old graph
  }

  /**
   * Render a **state (higher-order / memory) network** (#171). The engine ingests the state network
   * (state graph + its engine-derived physical graph, from {@link buildStateGraph}) and a per-**state-node**
   * module assignment, then lets you toggle between three views ({@link view}):
   *  - the **physical view** — the aggregated physical network, where a physical node whose state nodes span
   *    ≥2 modules renders as a **pie chart** (wedges ∝ per-module flow/count, module-coloured) and a
   *    single-module node as a solid disc;
   *  - the **state view** — the state graph as an ordinary network with its modules, exactly what
   *    `data(stateGraph, { modules })` gives (#495): {@link lod} cuts its module tree by default, with module
   *    boundary rings, `layout({ nested })` lays it out by module, and hits carry {@link NetworkHit.path};
   *  - the **both view** — the state nodes inside their physical node's container disc, with state-level links.
   *
   * Each view keeps its own layout (#495): {@link layout} lays out the active view's graph — the physical graph
   * in the physical and both views, which share that layout, the state graph in the state view — and a view
   * switch keeps every view's positions. A view whose layout never ran is laid out when it is first shown, with
   * the app's last {@link layout} options, from where its nodes are: the state view from a rosette of the state
   * nodes around their physical node, the physical view from its state nodes' centroids. In the both view each
   * state node keeps its place in its container, which follows the physical layout. Colours + pie wedges +
   * container radii are derived once here.
   *
   * `modules` are checked against the state graph here, as `data()` checks its hierarchy: a record for every
   * state node, exactly once, and every `moduleLinks` endpoint a module or leaf of it (#533), or this throws with
   * the engine unchanged. The app's {@link lod} request holds
   * (`data()` keeps it too); an explicit `modules` in it named the previous network's, so the new network's own
   * modules take its place.
   */
  stateNetwork(graph: StateNetworkGraph, opts: StateNetworkOptions = {}): this {
    // Load the network without modules, then the step update() runs (#547): the module checks and the module
    // handling live there. Checked first, so a bad hierarchy throws with the engine unchanged.
    const plan = planNetworkUpdate("network.stateNetwork", graph.state.nodeCount, { modules: opts.modules ?? null, moduleLinks: opts.moduleLinks ?? null }, null);
    // Interaction state belongs to the previous network's ids: drop it before the new graph draws.
    if (this.stateData) this.dropNodeInteraction();
    this.clearStateNetwork();
    this.stateSource = { graph, modules: null, moduleLinks: null, recordOf: null };
    // Lumped (#529): the state and both views draw the lumps, which the apply step makes; the physical view, its pies
    // included, is the same. The state level as given is made when lumping is turned off.
    this.lumpActive = opts.lump ?? false;
    const level = this.lumpActive ? null : newStateLevel(graph, null, null, null);
    this.stateData = graph;
    this.stateModules = null;
    this.viewLayouts = { physical: newViewLayout(graph.physical, null), state: level?.layout ?? newViewLayout(graph.state, null) };
    this.bothGraph = level?.both ?? graph.state; // lumped, the lumps' both graph takes its place below
    this.activeView = opts.view ?? "physical";
    this.rosetteRadius = opts.rosetteRadius ?? null;
    this.stateColorOpts = opts.color;
    this.statePie = opts.pie;
    // The app's LOD request holds (#495), as data() keeps it; the apply step drops an explicit `modules` alias in it,
    // keyed to the previous state graph, so the new network's own hierarchy takes its place.
    this.lodOptions = null;
    this.hierarchy = null;
    // Without modules (#494): no pies and no module colours; every view still draws. Packed when the both view is
    // first shown ({@link syncBoth}), and again on a style change of its radii (#509).
    this.applyStateUpdate(plan);
    this.applyView(null);
    return this;
  }

  /** Toggle the active view of the ingested state network (#171): `"physical"` (aggregated network with
   *  overlapping-module pie glyphs), `"state"` (the state graph with its modules, #495), or `"both"` (state nodes
   *  confined inside their physical container disc, state-level links). No-op without {@link stateNetwork}.
   *
   *  The selection follows the switch (#316, #494): a physical node becomes all its state nodes, a state node
   *  (or a `both`-view container's state nodes) its physical node, and `on("select")` hears the mapped
   *  selection. The hover is cleared. The app's {@link lod} carries over: the state view draws it, the others in full.
   *
   *  Each view keeps its layout (#495): the switch keeps the positions of every view, and a settled layout stays
   *  alive for a drag to reheat when its view is shown again. A layout still running when its view is left stops
   *  there and goes on, warm, when the view is shown again; a view never laid out is laid out with the app's
   *  last {@link layout} options as it is first shown ({@link whenSettled} follows that run). Each layout keeps its
   *  camera too: a view shown again comes back at the view (pan and zoom) it was left at; the physical and both
   *  views, which draw the same physical layout, share theirs. A view shown for the first time keeps the current
   *  camera, or is framed by its first layout when the app's layout options have `fit`. */
  view(view: "state" | "physical" | "both"): this {
    if (!this.stateData || view === this.activeView) return this;
    const sel = this.selectedIds(this.NODE_LAYER);
    const mapped = sel && sel.size > 0 ? this.mapSelection(sel, this.activeView, view) : null;
    // Drop the old view's ids (selection and hover) before the new graph draws with them.
    this.dropNodeInteraction();
    const from = this.activeView;
    this.activeView = view;
    this.applyView(from);
    if (mapped) this.select(this.NODE_LAYER, mapped.length > 0 ? mapped : null);
    return this;
  }

  /**
   * Lump the state network's state nodes (#529), or draw them as given: with `on`, the state and both views draw one
   * node per (leaf module, physical node), as the map equation codes them ({@link lumpStateGraph}). The physical
   * view, its layout and its pies are the same either way. Without modules every state node is in the root module,
   * so each physical node's state nodes are one node. No-op without a {@link stateNetwork}.
   *
   * The state view keeps one picture across the toggle: once it has been laid out, the new form starts where the
   * current one's nodes are — each lump at its state nodes' centroid, or a lump's state nodes on a rosette around it —
   * and the state view settles it with a warm run of the app's last {@link layout} options as it shows it (at once in
   * the state view). Before that, the state view starts from a rosette around the physical nodes, as ever. The
   * selection follows the toggle (a state node becomes its lump, a lump its
   * state nodes, a container stays), and `on("select")` hears it; the hover is cleared. The state and both views'
   * hits carry lump ids while lumped: {@link lumped} maps them to state nodes. O(state nodes + state links) the
   * first time, O(nodes) after.
   */
  lump(on: boolean): this {
    const source = this.stateSource;
    const layouts = this.viewLayouts;
    const sg = this.stateData;
    const both = this.bothGraph;
    if (!source || !layouts || !sg || !both || on === this.lumpActive) return this;
    const lumped = (this.lumpedNet ??= lumpStateGraph(source.graph, source.modules, source.moduleLinks));
    const next = this.otherLevel ?? (on ? newStateLevel(lumped.graph, lumped.modules, lumped.moduleLinks) : newStateLevel(source.graph, source.modules, source.moduleLinks));
    const view = this.activeView;
    const statesShown = view !== "physical";
    const sel = statesShown ? this.selectedIds(this.NODE_LAYER) : null;
    const mapped = sel && sel.size > 0 ? this.mapLumpSelection(sel, on) : null;
    if (statesShown) this.dropNodeInteraction();
    const left = layouts.state;
    if (left.placed) {
      // One state-view picture across the toggle: the next form starts where this one's nodes are — each lump at its
      // state nodes' centroid, or a lump's state nodes on a rosette around it — and a warm layout settles it as the
      // state view shows it. Its own earlier run is stale: it never resumes.
      const from = left.graph.positions;
      const to = next.layout.graph.positions;
      const { offsets, states } = lumped.lumpToState;
      if (on) lumpCentroids(to, lumped.lumpToState, from);
      else {
        // The lumps as the state nodes' "physical" level: a rosette of each lump's state nodes around it.
        const L = lumped.graph.state.nodeCount;
        const around: StateNetworkGraph = { state: next.data.state, physical: left.graph, stateToPhysical: lumped.stateToLump, physicalToState: lumped.lumpToState, physicalCount: L };
        to.set(rosettePositions(around, { radius: this.rosetteRadius ?? 0.33 * physicalSpacing(from, L) }));
        // Each lump's rosette moved so its centroid is where the lump was: lumping puts a lump at its state nodes'
        // centroid, so a toggle off and on puts every lump back (a rosette's own centroid is off its centre).
        for (let l = 0; l < L; l++) {
          const start = offsets[l]!, end = offsets[l + 1]!;
          let x = 0, y = 0;
          for (let i = start; i < end; i++) { const st = states[i]!; x += to[2 * st]!; y += to[2 * st + 1]!; }
          const dx = from[2 * l]! - x / (end - start), dy = from[2 * l + 1]! - y / (end - start);
          for (let i = start; i < end; i++) { const st = states[i]!; to[2 * st] = to[2 * st]! + dx; to[2 * st + 1] = to[2 * st + 1]! + dy; }
        }
      }
      const layout = next.layout;
      layout.handle?.stop();
      layout.handle = null;
      layout.laidOut = false;
      layout.interrupted = false;
      layout.resume = null;
      layout.nestedDiscs = null;
      layout.placed = true;
      layout.carried = true;
      layout.camera = view === "state" ? null : left.camera; // the state view's camera carries over too
    }
    this.otherLevel = { data: sg, modules: this.stateModules, layout: left, both };
    this.stateData = next.data;
    this.stateModules = next.modules;
    layouts.state = next.layout;
    this.bothGraph = next.both;
    this.lumpActive = on;
    // Derived from the level drawn: rebuilt as they are next needed.
    this.bothPack = null;
    this.bothBaked = null;
    this.pendingOffsetChanges = null;
    this.containerRadii = null;
    this.containerColumns = null;
    this.containerSelected = null;
    this.bothNodeGroups2 = null;
    this.stateNodeModules = null;
    this.stateFills = null;
    if (statesShown) this.applyView(view, view === "state" ? left : layouts.physical); // the physical view draws the same
    // The level left never resumes its run: it starts from the shown one's picture when it is back. Free its transport.
    left.handle?.stop();
    left.handle = null;
    if (mapped) this.select(this.NODE_LAYER, mapped.length > 0 ? mapped : null);
    return this;
  }

  /** The lumped network the state and both views draw while lumped (#529, {@link lump}): their hits' ids are its
   *  lump ids, which its `lumpToState` maps to state nodes and `stateToLump` back. Null while they draw the state
   *  nodes as given, and without a state network. */
  get lumped(): LumpedStateNetwork | null {
    return this.lumpActive ? this.lumpedNet : null;
  }

  /**
   * The selection `sel` of the state or both view in the ids of the other state level (#529): a state node → its
   * lump, a lump → its state nodes, a both-view container (`stateCount + p`) → the same physical node's, a state-view
   * LOD aggregate → its leaves first. O(selected + their state nodes), on a toggle only.
   */
  private mapLumpSelection(sel: ReadonlySet<string | number>, toLumped: boolean): number[] {
    const sg = this.stateData;
    const lumped = this.lumpedNet;
    if (!sg || !lumped) return [];
    const S = sg.state.nodeCount;
    const nextS = toLumped ? lumped.graph.state.nodeCount : lumped.stateToLump.length;
    const { offsets, states } = lumped.lumpToState;
    const tree = this.activeView === "state" && this.lodReady() ? this.lodTree : null;
    const out = new Set<number>();
    const add = (id: number): void => {
      if (toLumped) out.add(lumped.stateToLump[id]!);
      else for (let i = offsets[id]!; i < offsets[id + 1]!; i++) out.add(states[i]!);
    };
    for (const raw of sel) {
      const id = Number(raw);
      if (!(id >= 0)) continue;
      if (id < S) add(id);
      else if (this.activeView === "both" && id < S + sg.physicalCount) out.add(nextS + id - S);
      else if (tree && id < tree.size) for (const s of leavesUnder(tree, id)) add(s);
    }
    return [...out];
  }

  /** Drop the node layer's selection, hover and tooltip without re-announcing anything (#494): their ids
   *  belong to the graph being replaced. */
  private dropNodeInteraction(): void {
    this.clearHover();
    this.remapLaneIds(this.NODE_LAYER, () => null);
    this.invalidateNoLodSelected();
  }

  /**
   * The selection `sel` of view `from` in the ids of view `to` (#316, #494): a physical node → all its state
   * nodes; a state node → its physical node; a `both`-view container (`stateCount + p`) → its state nodes, or
   * `p`; a state-view LOD aggregate → its leaves first. O(selected + their state nodes), on a view switch only.
   */
  private mapSelection(sel: ReadonlySet<string | number>, from: Network["activeView"], to: Network["activeView"]): number[] {
    const sg = this.stateData;
    if (!sg) return [];
    const S = sg.state.nodeCount;
    const { offsets, states } = sg.physicalToState;
    const tree = from === "state" && this.lodReady() ? this.lodTree : null;
    const out = new Set<number>();
    const addStates = (p: number): void => {
      for (let i = offsets[p]!; i < offsets[p + 1]!; i++) out.add(states[i]!);
    };
    const addState = (s: number): void => {
      if (to === "physical") out.add(sg.stateToPhysical[s]!);
      else out.add(s);
    };
    for (const raw of sel) {
      const id = Number(raw);
      if (!(id >= 0)) continue;
      if (from === "physical") {
        if (id >= sg.physicalCount) continue;
        if (to === "physical") out.add(id);
        else addStates(id);
      } else if (id < S) addState(id);
      else if (from === "both" && id < S + sg.physicalCount) {
        const p = id - S;
        if (to === "physical") out.add(p);
        else addStates(p);
      } else if (tree && id < tree.size) for (const s of leavesUnder(tree, id)) addState(s);
    }
    return [...out];
  }

  /** Whether a state network is loaded, and which of its three views is active (#171). */
  get stateView(): "state" | "physical" | "both" | null {
    return this.stateData ? this.activeView : null;
  }

  /**
   * The positions of the nodes the engine draws, interleaved `[x, y, …]` in world units, indexed by the ids its
   * hits carry: the graph's own `positions` for a plain network; in a state network the active view's (#495) —
   * the physical graph's, the state graph's, or in the both view the state nodes', which no graph holds: under
   * `sizeMode: "world"` where they are drawn, their physical node's position plus their packed offset; under
   * `"screen"` their physical node's position, since their offset is in px and the GPU adds it at every zoom
   * (#509). Live: read it when needed (a layout writes into it, and may replace it).
   * Null without data.
   */
  get positions(): Float32Array | null {
    return this.graph?.positions ?? null;
  }

  /**
   * Show the active view (#495): park the layout of the view left (its settled run alive, a running one stopped
   * to go on later), point the engine at the view's graph — the state view with the state modules as its
   * hierarchy, as `data(state, { modules })` holds them — and restore that view's layout. A view whose nodes were
   * never placed starts from the other view's ({@link seedView}); one never laid out, or whose run a switch
   * stopped, is laid out with the app's last options. `from` is null for a new state network. One rebuild.
   */
  private applyView(from: Network["activeView"] | null, left: ViewLayout | null = from === null ? null : (this.viewLayouts?.[layoutFamily(from)] ?? null)): void {
    const sg = this.stateData;
    const layouts = this.viewLayouts;
    const both = this.bothGraph;
    if (!sg || !layouts || !both) return;
    const to = this.activeView;
    const layout = layouts[layoutFamily(to)];
    // The layout drawn changes: a switch to the other view family, or a lump toggle in the state view (#529), whose
    // `left` is the other level's layout.
    const switching = from === null || (left !== null && left !== layout);
    this.stopDragLoop?.(); // a drag still re-cooling belongs to the view being left
    this.dragReapply = null;
    if (from === null) this.haltLayout(); // whatever ran belongs to the previous network
    else if (switching && left) {
      left.camera = { ...this.latestTransform() }; // its views' camera, for when they are shown again
      this.parkLayout(left);
    }
    // The app's LOD, remembered across switches (#494), applied as far as this view takes it ({@link viewLOD}).
    this.lodOptions = this.stateLODRequest ? this.viewLOD(this.stateLODRequest) : null;
    this.showGraph(to === "both" ? both : layout.graph);
    this.hierarchy = to === "state" ? layout.hierarchy : null;
    if (switching) this.restoreLayout(layout);
    if (!layout.placed) this.seedView(layoutFamily(to));
    // Each layout keeps its camera (#495 review): its own scale, not the other view's. O(1), d3-zoom re-seeded, no
    // gesture. A view shown for the first time keeps the camera, or is framed by its first layout's `fit` below.
    if (from !== null && switching && layout.camera) this.frameView(layout.camera);
    if (to === "both") this.syncBoth();
    // The new graph's tree, built before the one rebuild (as lod() would after the switch): O(tree size), per switch.
    if (this.lodOptions) this.recomputeLODGeometry();
    const last = this.lastStateLayout;
    if (switching && last && last.backend !== "positions" && (layout.interrupted || !layout.laidOut)) {
      // An interrupted run goes on at the heat it had reached, over the ticks it had left (a flat streaming run).
      this.layoutResume = layout.interrupted ? layout.resume : null;
      layout.resume = null;
      const opts = layout.placed ? warmLayout(last) : last;
      // A lump toggle's picture, carried over (#529): settled where it is, the camera where the user left it.
      this.runLayout(layout.carried ? { ...opts, fit: false } : opts); // rebuilds
      layout.carried = false;
      this.layoutResume = null;
      return;
    }
    this.rebuild();
  }

  /**
   * Park the active layout in `layout` as its view is left (#495). A settled run keeps its transport alive (a
   * worker, or a GPU solve on its device), so a drag reheats it when the view is back; a run still going, or a
   * transition still easing, stops where it is and goes on, warm, when the view is shown again.
   */
  private parkLayout(layout: ViewLayout): void {
    if (this.layoutLive || this.transition?.running === true) {
      // Read where it stands before stopping it: it goes on from there, not from full heat.
      layout.resume = this.transition?.running ? null : (this.layoutHandle?.continuation?.() ?? null);
      this.haltLayout();
      layout.handle = null;
      layout.interrupted = true;
    } else {
      layout.handle = this.layoutHandle;
      layout.lodWorkerSource = this.layoutHandle ? this.lodWorkerSource : null;
      this.detachLayout();
    }
    layout.opts = this.layoutOpts;
    layout.laidOut = this.laidOut;
    layout.nestedDiscs = this.nestedDiscs;
    layout.moduleTree = this.moduleTreeCache;
    layout.moduleSprings = this.moduleSpringsCache;
    this.cancelModuleTreeJob(); // a run that waited for it was stopped above
  }

  /** Make `layout` the engine's active layout again (#495): the inverse of {@link parkLayout}. */
  private restoreLayout(layout: ViewLayout): void {
    this.layoutHandle = layout.handle;
    layout.handle = null;
    this.layoutOpts = layout.opts;
    this.laidOut = layout.laidOut;
    this.nestedDiscs = layout.nestedDiscs;
    this.moduleTreeCache = layout.moduleTree;
    this.moduleSpringsCache = layout.moduleSprings;
    this.lodWorkerSource = layout.lodWorkerSource;
  }

  /** Stop the layout parked by a view switch (#495), and drop any run it would resume: {@link stopLayout}, a new
   *  state network, or the engine destroyed. With `active`, the layout of the view drawn ({@link update}, #547): the
   *  other views' runs that had not settled run again, warm and from full heat, when their view is shown — the heat
   *  they had reached belonged to the previous flow and modules. */
  private stopParkedLayouts(active?: ViewLayout): void {
    const layouts = this.viewLayouts;
    if (!layouts) return;
    for (const layout of [layouts.physical, layouts.state, ...(this.otherLevel ? [this.otherLevel.layout] : [])]) {
      layout.handle?.stop();
      layout.handle = null;
      if (!active || layout === active) layout.interrupted = false;
      layout.resume = null;
    }
  }

  /**
   * Place a view's nodes from the other view's, the first time it is shown (#495): the state nodes on a rosette
   * around their physical node ({@link StateNetworkOptions.rosetteRadius}, else a third of the physical layout's
   * spacing), or each physical node at its state nodes' centroid. A no-op while the other view has no positions
   * either. O(state nodes), once per view.
   */
  private seedView(family: "state" | "physical"): void {
    const sg = this.stateData;
    const layouts = this.viewLayouts;
    if (!sg || !layouts || !layouts[family === "state" ? "physical" : "state"].placed) return;
    if (family === "state") {
      const radius = this.rosetteRadius ?? 0.33 * physicalSpacing(sg.physical.positions, sg.physicalCount);
      sg.state.positions.set(rosettePositions(sg, { radius }));
    } else {
      const { offsets, states } = sg.physicalToState;
      const from = sg.state.positions;
      const to = sg.physical.positions;
      for (let p = 0; p < sg.physicalCount; p++) {
        const start = offsets[p]!, end = offsets[p + 1]!;
        if (end === start) continue;
        let x = 0, y = 0;
        for (let i = start; i < end; i++) { const st = states[i]!; x += from[2 * st]!; y += from[2 * st + 1]!; }
        to[2 * p] = x / (end - start);
        to[2 * p + 1] = y / (end - start);
      }
    }
    layouts[family].placed = true;
  }

  /**
   * The app's LOD request `options` as the active state-network view takes it (#494): the state view all of it;
   * the physical view none until its pies are LOD-aware (#174: a cut would hide every pie); the both view none
   * (its containers hold every state node). O(1).
   */
  private viewLOD(options: NetworkLODOptions): NetworkLODOptions | null {
    return !this.stateData || this.activeView === "state" ? options : null;
  }

  /**
   * The both view's packing for the current style (#509): each state node resolved as the state view resolves it
   * (the app's `nodeRadius` spec, in its `sizeMode`'s units) and packed inside its physical node ({@link
   * packStateNodes}). Screen mode draws them at those radii, and each physical node encloses its state nodes ({@link
   * containerRadii}). World mode (D5) draws each physical node at the radius the physical view draws it at, and
   * scales its state nodes (radii and offsets) by one factor per physical node to fit inside it with a padding of
   * {@link BOTH_PADDING_SHARE} of its radius: a switch between the physical and both views keeps every physical
   * node's size and place. Kept while the spec and the sizeMode are: built on a style or data change, never on a
   * zoom or layout frame. O(S log s + P) to build (S state nodes, s the most in one physical node, P physical
   * nodes), O(1) when kept.
   */
  private ensureBothPack(): BothPack | null {
    const sg = this.stateData;
    const both = this.bothGraph;
    if (!sg || !both) return null;
    const spec = this.styleOpts.nodeRadius ?? DEFAULT_NODE_RADIUS;
    const sizeMode = this.styleOpts.sizeMode ?? "world";
    const kept = this.bothPack;
    const keep = kept && kept.sizeMode === sizeMode && this.containerRadii ? kept : null;
    if (keep && keep.spec === spec) return keep;
    // Resolved as the state view resolves them: the same graph topology and flows, the same spec.
    const resolvedRadii = resolveNodeRadii(both, spec);
    // World mode: each physical node's radius as the physical view resolves it. A per-node array sized for the state
    // nodes has no physical-view radius (the physical view cannot draw it): its physical nodes enclose their state nodes.
    const world = sizeMode === "world";
    const physicalRadii = world && !(spec instanceof Float32Array && spec.length !== sg.physicalCount) ? resolveNodeRadii(sg.physical, spec) : null;
    // A new spec object that resolves to the same radii (an app passing an equal spec on every style() call) keeps
    // the packing, and with it the state nodes the user dragged: O(S + P), once per style() call.
    if (keep && sameValues(resolvedRadii, keep.resolvedRadii) && (!physicalRadii || (this.containerRadii && sameValues(physicalRadii, this.containerRadii)))) {
      keep.spec = spec;
      return keep;
    }
    if (!world) {
      const { offsets, radii } = packStateNodes(resolvedRadii, sg.physicalToState, { padding: BOTH_PADDING_PX });
      this.containerRadii = radii;
      return (this.bothPack = { spec, sizeMode, resolvedRadii, nodeRadii: resolvedRadii, offsets });
    }
    // World mode packs without padding, then scales: `packed` (P, reused as the physical radii) holds each physical
    // node's packed radius, and its state nodes are scaled by `(1 - share) · target / packed`.
    const { offsets, radii: packed } = packStateNodes(resolvedRadii, sg.physicalToState);
    const nodeRadii = new Float32Array(resolvedRadii.length);
    const { offsets: starts, states } = sg.physicalToState;
    const fit = 1 - BOTH_PADDING_SHARE;
    for (let p = 0; p < sg.physicalCount; p++) {
      const r = packed[p] ?? 0;
      // A physical-view radius of 0 (or negative or NaN) draws the physical node and its state nodes at 0; a packed
      // radius of 0 (no state nodes, or all of radius 0 at offset 0) leaves its state nodes at 0.
      const v = physicalRadii ? (physicalRadii[p] ?? 0) : r / fit;
      const target = v > 0 && Number.isFinite(v) ? v : 0;
      const f = r > 0 ? (fit * target) / r : 0;
      for (let i = starts[p] ?? 0, end = starts[p + 1] ?? 0; i < end; i++) {
        const s = states[i] ?? 0;
        nodeRadii[s] = (resolvedRadii[s] ?? 0) * f;
        offsets[2 * s] = (offsets[2 * s] ?? 0) * f;
        offsets[2 * s + 1] = (offsets[2 * s + 1] ?? 0) * f;
      }
      packed[p] = target;
    }
    this.containerRadii = packed;
    return (this.bothPack = { spec, sizeMode, resolvedRadii, nodeRadii, offsets });
  }

  /**
   * The both view's state-node positions (#495, #509), in place, on a frame that moved the physical nodes (a
   * layout frame, a physical node drag, a transition) in the both view, and on a style change: O(state nodes),
   * and no style re-resolve. In world mode each state node is at its physical node plus its packed offset (D4); in
   * screen mode it is at its physical node, its anchor, and the GPU adds the offset in px.
   */
  private syncBoth(): void {
    const sg = this.stateData;
    const both = this.bothGraph;
    const pack = this.ensureBothPack();
    if (!sg || !both || !pack) return;
    const phys = sg.physical.positions;
    const pos = both.positions;
    const physicalOf = sg.stateToPhysical;
    const off = pack.sizeMode === "world" ? pack.offsets : null;
    for (let s = 0; s < both.nodeCount; s++) {
      const p = physicalOf[s]!;
      pos[2 * s] = phys[2 * p]! + (off ? off[2 * s]! : 0);
      pos[2 * s + 1] = phys[2 * p + 1]! + (off ? off[2 * s + 1]! : 0);
    }
  }

  /** Set visual style (node radius/fill/sizeMode; link & arrow appearance). */
  style(style: NetworkStyle): this {
    this.styleOpts = { ...this.styleOpts, ...style };
    this.resolvedCache = null; // radii/colours/sizeMode changed
    if (this.activeView === "both") this.syncBoth(); // #509: re-packed when the radii or the sizeMode changed
    this.stateFills = null; // a style() call is where a fill accessor's colours are captured again (#494)
    this.linkColors = null; // the link colour is captured once per style() call
    // Refresh the LOD tree's style geometry (radii/colours) only if a tree already exists. Don't
    // *build* one here: after a data() change the tree is null and the provided modules may not yet
    // match the new graph (lod() supplies fresh ones next) — building now would mismatch and throw.
    if (this.lodOptions && (this.lodTree || this.lodWorkerTree)) this.recomputeLODGeometry();
    return this.rebuild();
  }

  /**
   * Enable (or, with `false`, disable) level-of-detail rendering (#103) — an adaptive hierarchy cut
   * that draws dense regions as aggregate glyphs and expands them into members as you zoom, so
   * per-frame work tracks the visible frontier rather than the whole graph. Works on every render
   * backend: the WebGL lane re-cuts live as you zoom, while Canvas/SVG draw the frontier as retained
   * geometry that re-cuts when a gesture ends or after a `setTransform` with zoom enabled (#138; see
   * {@link syncScreenGeometry}). The tree's geometry follows the layout as it converges.
   *
   * **Call this before `layout({ backend: "worker" })`** (or `"gpu"` / `"auto"`) to get the full win: a
   * worker then builds and streams the LOD tree itself (#103; for the GPU solve its LOD worker, #377), so
   * the main thread never coarsens or runs the O(N) geometry pass. Enabling it *after* a streaming run (or
   * on the `force`/`positions` backends) falls back to building the tree on the main thread from the
   * current positions.
   *
   * Until a layout has run on the graph `data()` set, `lod()` cannot know what comes next, so a tree it
   * would build from scratch waits for the end of the current call chain: a streaming `layout()` in the same
   * chain still gets its structural tree off-thread, a `layout({ nested })` on a streaming backend and a
   * GPU layout's module seed get the module tree built on a worker (#428), and every other path (no layout,
   * `positions`, `force`) has the tree before the next frame — and a synchronous read that needs it
   * (`pick()`, `toSVG()`/`toPNG()`, `selection()`) builds it at once. With a worker building the tree those
   * reads see what they see during any worker-streamed load: no cut until the worker's tree lands.
   * `select()`, `highlight()` and `setStyle()`/`clearStyle()` never build it: while no tree is drawn they
   * keep their state, and the cut draws it when its tree lands, exactly as if they were called then.
   *
   * With a module hierarchy (`data(graph, { modules })`, #326) the cut draws the module tree by
   * default; `{ source: "structure" }` coarsens the graph structurally instead. `{ source: "spatial" }`
   * (#343) groups nodes by position — on the worker and GPU backends a worker rebuilds that tree on every
   * streamed frame, so call this before `layout()` there too. `lod(false)` turns LOD off but keeps the
   * hierarchy, so re-enabling reuses its tree.
   *
   * In state-network mode ({@link stateNetwork}, #494) the request holds across {@link view} switches and applies
   * to the state view only: the physical view draws in full, every pie with it, until pies are LOD-aware (#174),
   * and the both view's containers hold every state node. Call it once, in any view. A new {@link stateNetwork}
   * drops it.
   */
  lod(options: NetworkLODOptions | false): this {
    if (this.stateData) {
      // State-network mode (#494): the request is remembered across view switches and drawn by the state view
      // only ({@link viewLOD}) — so an app calls lod() once, in any view. The physical and both views keep
      // drawing in full (every pie, every container): nothing to change there.
      this.stateLODRequest = options || null;
      const applied = options ? this.viewLOD(options) : null;
      if (!applied && !this.lodOptions) return this;
      options = applied ?? false;
    }
    if (!options) {
      this.releaseStreamedTrees(true); // nothing draws a spatial worker tree any more (#343)
      this.leafIncidence = null;
      this.leafEdgeEntries = null;
      this.lodOptions = null;
      this.lodTree = null;
      this.moduleAggregateFill = null; // holds the tree (#494)
      this.lodWorkerTree = null;
      this.lodWorkerSource = null;
      this.lodSpatial = false;
      this.lodModules = false;
      this.lodHasGeometry = false;
      return this.rebuild();
    }
    this.lodOptions = options;
    // recomputeLODGeometry picks the tree for the (possibly new) source — the cached module tree, or a
    // structural one — dropping a retained tree from the other source. It keeps any worker-streamed
    // coarsening tree from a still-current run for the structural source: reconfiguring LOD options
    // reuses it (cut-time options apply immediately; the style geometry refreshes). data()/layout()
    // drop it on a graph or layout change. It builds a structural tree on the main thread only off the
    // worker backend — on the worker backend that tree comes from the worker (or the settle fallback).
    // Before a layout() on this graph, a from-scratch build is deferred to the end of the call chain
    // instead (see defersTreeBuild). A build deferred there must not be where a bad explicit
    // lod({ modules }) throws: check it now, as data() checks the engine's hierarchy (#326).
    if (this.defersTreeBuild()) {
      if (options.modules && this.graph) {
        moduleRecordIndex(this.graph.nodeCount, options.modules);
        if (options.moduleLinks) checkModuleLinks(this.graph.nodeCount, options.modules, options.moduleLinks);
        this.lodAliasChecked = { options, graph: this.graph }; // once, as data() checks its hierarchy once
      }
      this.deferLODBuild();
    } else this.recomputeLODGeometry();
    return this.rebuild();
  }

  /**
   * Whether {@link lod} should leave the main-thread tree build to the end of the call chain: no
   * `layout()` has run since {@link data} set the graph, and the tree would be built from scratch — a
   * structural tree, which a `layout({ backend: "worker" })` later in this chain streams itself (#103),
   * or a module tree not built yet, which a `layout({ nested })` on a streaming backend later in this
   * chain has built on a worker (#428). Building it here first would block the main thread for the whole
   * build (≈0.5 s structural, ≈0.15 s module, at 325k nodes / 1.5M edges) only to be replaced or
   * duplicated. An existing tree only needs its geometry refreshed, and state-network mode builds from
   * the state view's own graph (#182). Interaction state on the network's layers does not stop it: the
   * layers keep it while they wait ({@link awaitedLayer}).
   */
  private defersTreeBuild(): boolean {
    if (this.laidOut || !this.graph || this.stateData) return false;
    return this.lodUsesModules() ? !this.moduleTreeBuilt() : !this.lodTree;
  }

  /** Queue the deferred build ({@link runLODFallback}) and mark it as one a synchronous read may pull
   *  forward ({@link flushDeferredLayers}). */
  private deferLODBuild(): void {
    this.lodBuildDeferred = true;
    this.scheduleLODFallback();
  }

  /**
   * A call that resolves against the network's layers *now* (see {@link BaseEngine.flushDeferredLayers})
   * runs a build {@link lod} deferred at once, so a synchronous caller sees exactly what an immediate
   * build would have given it. O(1) when nothing is deferred (it also guards every hover pick).
   */
  protected override flushDeferredLayers(): void {
    if (this.lodBuildDeferred) this.runLODFallback();
  }

  /**
   * While LOD waits for a tree ({@link lodAwaitsTree}) — a build {@link lod} deferred, a tree a worker
   * streams or builds (#428) — the network draws none of its layers, and registers them when the tree
   * lands. Interaction state set meanwhile is kept for them (see {@link BaseEngine.awaitedLayer}): on
   * WebGL the node lane takes a selection, once `interactive()` is on (as a registered lane does); on
   * Canvas/SVG the Scene layers take selections, highlights and style overrides. O(1).
   */
  protected override awaitedLayer(name: string): "lane" | "scene" | null {
    if (!this.lodAwaitsTree() || !this.SCENE_LAYERS.includes(name)) return null;
    if (!this.backend()?.setInstancedLayer) return "scene";
    return name === this.NODE_LAYER && this.interactiveOpts ? "lane" : null;
  }

  /**
   * Opt nodes/aggregates into the **visual** hover ring + click-selection (#105 N7c-2). This is
   * separate from `on("hover" | "click")`: those callbacks fire on every pick regardless of this call
   * (use them for your own readout/side-effects); `interactive()` is what draws the hover/selection
   * **ring overlay** on the glyphs and manages the selection set (`selection()`, `on("select")`).
   *
   * Options (each **off by default** — `interactive()` is itself opt-in; omit it entirely and nodes are
   * pick-only, with no ring and no managed selection):
   * - `selectable` — click to select: `true`/`{}` = single (click replaces), `{ multi: true }` =
   *   shift/cmd/ctrl-click toggles add/remove.
   * - `hover` — draw a ring on the hovered node/aggregate.
   * - `tooltip: (datum, id) => content` — shown for the hovered node/aggregate.
   * - `draggable` — grab a node/aggregate and drag it (#140): the held set tracks the cursor with no
   *   lag while the layout reheats around it and re-cools on release. Grab a **selected** node to drag
   *   the **whole selection** together; grab a collapsed module to drag its **whole subtree**. Works on
   *   the `force`, `worker`, `gpu` and `auto` layout backends (reheat) and `positions` (translate-only);
   *   on a landed `nested` map its module and the ones above re-solve around it (see `layout({ nested })`).
   *   Pair with `enableZoom()` and the drag takes precedence over panning when it starts on a glyph. Hold
   *   ⌘ (Ctrl on Windows/Linux) while dragging to **pan** instead, even over a node (#178). That is how
   *   you navigate a dense graph where almost every press lands on a node.
   * - `selection: { selected, others }` — `selected.stroke` overrides the **select** ring colour
   *   (default `#dc2626` red); the hover ring defaults to the same red (override via a `hover`
   *   HighlightStyle's `stroke`). A subtract-marquee preview rings the to-be-removed glyphs `#eab308`
   *   yellow. `others.opacity` (default `0.3`) fades the glyphs that are NOT selected — node discs
   *   (LOD aggregates included), links/arrows and the physical-view pies — while the selected ones keep
   *   full opacity and get a ring, plus their outgoing links. Not dimmed: the LOD aggregate halos and the
   *   `both`-view physical container discs (#315). With LOD off a selection change is a shader uniform
   *   plus an in-place flag write (no geometry rebuild); under LOD it re-emits only the visible frontier.
   *   A colour in `others` is ignored on these instanced glyphs. `hover: { others: { opacity } }` opts
   *   into the same fade while hovering (a uniform push, no re-emit, with LOD on or off).
   *
   * The hit's `datum` is a {@link NetworkHit} (`{ aggregate, count }`); its `members()` lists the leaf
   * node ids the target covers (1 for a leaf, the whole subtree for an aggregate). Observe selection
   * via `on("select", (hits) => …)` or read it back with `selection()`; both carry `members()`.
   *
   * **Open modules (#476).** With `lod({ moduleBoundary })`, a module the cut has opened is hovered,
   * clicked and selected by its **boundary ring**: a pointer on the ring's stroke (widened to 6 px when the
   * ring is thinner) picks the module exactly as it would pick it collapsed — the same id, datum and
   * `members()`, plus `datum.open === true`. A glyph drawn over the ring wins, the deepest of overlapping
   * rings wins, and a pointer inside the disc but off the ring picks no module (so a click there still
   * clears the selection). Its hover / selection highlight is drawn on the ring, its drawn members stay
   * undimmed, and a selected module keeps its highlight as it opens and collapses. With `draggable`, the ring
   * is also a drag handle (#479): a drag starting on it moves the module exactly as a drag of the same module
   * collapsed does. A press inside the disc but off the ring, or with ⌘ / Ctrl held, pans.
   * Pass `false` to disable (clears any current selection).
   */
  interactive(opts: InteractiveLayerOptions<NetworkHit> | false): this {
    this.interactiveOpts = opts || null;
    if (!this.interactiveOpts?.hover) this.syncHoverLabel(); // hover turned off: the full label goes back to its trimmed one (#496)
    if (!this.interactiveOpts) {
      this.clearLayerSelection(this.NODE_LAYER); // disabling clears managed selection
      this.invalidateNoLodSelected(); // #240: bypasses onLaneSelectionChanged, so drop the flag cache here
    }
    this.syncLane(); // re-register the lane with the interactive block + companion highlight lane
    // A click selects and a node-drag starts on pointerdown/up. On WebGL the lane attaches the listeners; Canvas/SVG
    // register no lane, so attach them here by the lane's rule (idempotent), or neither works there (#509).
    if (this.interactiveOpts?.selectable || this.interactiveOpts?.draggable) this.attachSelectPointer();
    // Canvas/SVG: re-register the Scene, whose node layer carries the selection options (`sceneNodeSelection`).
    if (this.sceneActive) this.rebuild();
    else this.render();
    return this;
  }

  /**
   * Enable (or, with `false`, disable) **pixel-exact link picking** (#141) — WebGL only. Nodes are always
   * pickable (CPU, exact on circles); links are thin strips / half-arrows, so resolving "the link you see"
   * needs a GPU pass: the link instances are drawn id-encoded into an offscreen FBO and the pixel under the
   * cursor is read back. Off by default because it adds a per-link-layer pick model + an offscreen readback
   * — opt in only when you handle link hits.
   *
   * Once enabled, `on("hover" | "click")` and {@link Network.pick} resolve a link as a {@link HoverHit}
   * with `layer: "links"` and a {@link NetworkLinkHit} `datum` (when the cursor is over a link and not over
   * a node — nodes are drawn on top and win). Hover uses a stall-free async readback (the result can lag the
   * cursor by one pointer event); clicks read synchronously. There is no per-frame readback stall.
   */
  pickLinks(enabled = true): this {
    this.pickLinksEnabled = enabled;
    this.syncLane(); // re-register so link layers gain/lose their pick model and the lane its gpuPick
    this.render();
    return this;
  }

  /**
   * Show text labels on the LOD frontier (#105 N7b) — leaf/aggregate centroids, re-placed on pan/zoom.
   * **No cap by default** (every visible labelled glyph, thinned by collision); set
   * {@link NetworkLabelOptions.max} to keep only the top-k by importance. The engine owns the
   * frontier→rank→placement wiring; you supply `labelOf` (return `null` to skip a glyph) + styling.
   *
   * Rendered by the **active backend**: WebGL → an HTML overlay (crisp + accessible; styled by a
   * built-in default — dark 11px sans-serif + white halo — with `style` for inline overrides and
   * `className` as the full-CSS path); SVG/Canvas → native `<text>`/`fillText` (styled via
   * `font`/`color`/`halo`, defaulted to the same look). Labels appear in `toSVG()`/`toPNG()` on
   * **every** backend — WebGL composites the placed set into the export at export time (#219).
   * Pass `false` to remove.
   */
  labels(opts: NetworkLabelOptions | false): this {
    if (!opts) {
      this.labelOpts = null;
      this.labelMeasure = null;
      this.clearLabelOverlay(); // destroy overlay + clear backend-native labels (incl. the WebGL export stash)
      this.render(); // repaint so a backend that bakes labels in (Canvas) drops them now
      return this;
    }
    // One default look across backends (#224): backend-native text (SVG/Canvas, incl. export)
    // defaults to the overlay default's equivalent; explicit font/color/halo win. Normalized once
    // here, so refreshLabels() reads plain opts with no per-frame defaulting.
    // One font/colour/halo for the overlay, the native text and the measurement (#577), resolved once here.
    const text = resolveLabelText(opts);
    this.labelOpts = { ...opts, ...text };
    if (this.labelMaxWidth(this.labelOpts) !== undefined) this.attachPointer(); // the full label on hover (#496): the vector backends have no hover lane to attach it
    // Measure label boxes in the font the labels actually render in (explicit `font`, else the
    // overlay's `style.font`, else the shared default) — one memoizing measurer per label set (#204).
    this.labelMeasure = new TextMeasurer(text.font);
    // (Re)create the shared overlay on every call: className/style land once per element at creation
    // (never on the per-transform path), so a styling change must rebuild the elements. Cheap and
    // flash-free — labels() is a call-path, and the synchronous refreshLabels() below repopulates
    // in the same task at O(visible labels), the same order one overlay update already costs.
    this.createLabelOverlay(opts.className, opts.style, text);
    this.refreshLabels();
    this.render(); // bake just-set labels into the frame (Canvas); no-op-ish for the live-DOM backends
    return this;
  }

  /** Re-place the frontier labels at the current transform: pick the top-`max` visible glyphs by
   *  importance and feed their centroids + text to the overlay. Cheap no-op when labels are off.
   *  Called on every {@link afterTransform} (zoom/pan) and after a rebuild (frontier changed). */
  private refreshLabels(): void {
    const opts = this.labelOpts;
    if (!this.labelLayer || !opts || !this.graph) return;
    // Default: NO cap — show every visible glyph that has a label (collision culling thins them where
    // they'd overlap). A finite `max` keeps only the top-k by importance; ranking (the sort below) is
    // therefore done ONLY when capping AND there are more candidates than the cap.
    const max = opts.max ?? Infinity;
    const rect = visibleWorldRect(this.transform, this.width, this.height);
    const inView = (x: number, y: number) => x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY;
    const anchors: LabelAnchor[] = [];
    // Label text is derived per frame here (the frontier/viewport decides it), so the box comes from
    // the memoizing measurer: each distinct string is measured ONCE, every later frame is a lookup —
    // no `measureText` on the per-frame path (#204). Without a real box every label had a zero-area
    // collision box, which is why dense regions rendered as overprinted stacks.
    const measure = this.labelMeasure ?? (this.labelMeasure = new TextMeasurer(canvasFont(opts.font ?? DEFAULT_LABEL_TEXT.font)));
    /** One glyph label: measured box + the centred placement the overlay CSS, the collision box and
     *  native text are all derived from (never a hand-written transform — #58's lesson). */
    const maxW = this.labelMaxWidth(opts);
    const anchorFor = (
      id: string | number,
      refX: number,
      refY: number,
      text: string,
      priority: number,
      offset: [number, number] | undefined,
      opacity?: number,
    ): LabelAnchor => ({
      id, refX, refY,
      text: maxW !== undefined ? (text = measure.trim(text, maxW)) : text, // trimmed text; the box below is its width (#496)
      width: measure.width(text),
      height: measure.height,
      priority,
      offset,
      textAnchor: "middle",
      baseline: "middle",
      opacity,
    });

    if (this.lodReady() && this.lodTree) {
      const tree = this.lodTree;
      // Frontier source: the WebGL lane's retained cut when present, else compute it directly — on a
      // vector backend (SVG/Canvas) the lane isn't registered (#138 draws the cut via the Scene path),
      // so reading a missing lane's `visible` would leave labels empty.
      const lane = this.instancedLanes.get(this.NET_LANE);
      const frontier = lane ? lane.lane.visible : this.computeFrontier(tree, this.resolvedStyleCached(this.graph));
      const fade = this.fadeAlpha; // set by the cut above (lane emit, or the computeFrontier just run)
      const cand = this.lodLabelCand;
      cand.clear();
      for (let i = 0; i < frontier.length; i++) { const g = frontier[i]!; if (inView(tree.cx[g]!, tree.cy[g]!)) cand.push(g); }
      const impOf = opts.importanceOf;
      /** Place glyph `g`'s label; true once the `max` cap is reached. */
      const place = (g: number): boolean => {
        const info = this.lodDatum(tree, g);
        const text = labelText(opts, g, info);
        if (!text) return false; // labelOf returned null/"" — this glyph has no label
        // Importance also decides who WINS a collision, not just who makes a `max` cap — so it is
        // resolved for every candidate (the frontier's own weight when no accessor is given).
        const priority = impOf ? impOf(g, info) : tree.weight[g] ?? 0;
        anchors.push(anchorFor(g, tree.cx[g] ?? 0, tree.cy[g] ?? 0, text, priority, opts.offset, fade ? fade[g] : undefined));
        return anchors.length >= max;
      };
      if (cand.length > max) {
        // Exact top-`max` in the order the old stable sort gave (importance desc, ties in frontier
        // order), without its O(C log C) comparisons — each of which ran `importanceOf` on two freshly
        // allocated hit datums. Keys are resolved once per candidate, then a lazy heap pops ~`max`.
        const next = descendingInListOrder(cand, impOf ? (g) => impOf(g, this.lodDatum(tree, g)) : (g) => tree.weight[g] ?? 0, this.lodLabelRank);
        for (let g = next(); g >= 0; g = next()) if (place(g)) break;
      } else {
        const ids = cand.ids;
        for (let i = 0; i < cand.length; i++) if (place(ids[i] ?? 0)) break;
      }
    } else if (!this.lodAwaitsTree()) {
      // (Skipped while LOD awaits its tree: nothing is drawn then, so there is nothing to label.)
      // No-LOD: rank the nodes in view by strength (weighted degree). The full graph is drawn.
      // Candidate gathering (#212) is O(visible) per pan/zoom frame in the steady state: on settled
      // positions a coarse uniform grid — built at most once per position change, never per frame —
      // answers the in-view query in O(covered cells + their nodes). While positions are moving
      // (layout streaming, drag — `labelSource.stale`), it falls back to the plain O(N) scan those
      // frames already pay elsewhere. Output is identical to the scan (see label-candidates.ts).
      const graph = this.graph, pos = graph.positions, strength = graph.strength;
      // In a state network the info names the level of the ids (#494): one shared object, no allocation.
      const info = !this.stateData ? NO_LOD_INFO : this.activeView === "physical" ? PHYSICAL_LEAF_INFO : STATE_LEAF_INFO;
      // The both view in screen mode draws each state node at its anchor plus a px offset (#509): its label goes
      // there too, at anchor + offset ÷ k. In world mode the positions already hold the offsets (D4).
      const pack = graph === this.bothGraph && this.bothPack?.sizeMode === "screen" ? this.bothPack : null;
      const offs = pack ? pack.offsets : null;
      const inv = 1 / (this.transform.k || 1);
      const xOf = (id: number): number => (pos[2 * id] ?? 0) + (offs ? (offs[2 * id] ?? 0) * inv : 0);
      const yOf = (id: number): number => (pos[2 * id + 1] ?? 0) + (offs ? (offs[2 * id + 1] ?? 0) * inv : 0);
      const cand = this.labelCand;
      const ascending = gatherCandidates(this.labelSource, pos, graph.nodeCount, rect, cand);
      const impOf = opts.importanceOf;
      if (cand.length > max) {
        // Exact top-`max` without a full O(V log V) comparator sort: keys are computed once per
        // candidate (the old comparator re-invoked `importanceOf` on every comparison) and a lazy
        // heap pops key-descending, ties id-ascending — the order the old stable sort produced.
        const ids = cand.ids;
        const keys = cand.keysFor(cand.length);
        if (impOf) for (let i = 0; i < cand.length; i++) keys[i] = impOf(ids[i]!, info);
        else for (let i = 0; i < cand.length; i++) keys[i] = strength[ids[i]!]!;
        const next = descendingByKey(ids, keys, cand.length);
        for (let id = next(); id >= 0; id = next()) {
          const text = labelText(opts, id, info);
          if (!text) continue;
          const priority = impOf ? impOf(id, info) : strength[id] ?? 0;
          anchors.push(anchorFor(id, xOf(id), yOf(id), text, priority, opts.offset));
          if (anchors.length >= max) break;
        }
      } else {
        // Under the cap (or uncapped): anchors go out ascending by id, as the scan always yielded.
        if (!ascending) cand.sortAscending();
        const ids = cand.ids;
        for (let i = 0; i < cand.length; i++) {
          const id = ids[i] ?? 0;
          const text = labelText(opts, id, info);
          if (!text) continue;
          // Uncapped: no ranking sort runs, but each label still needs its collision priority —
          // one accessor read per in-view candidate (a typed `strength` read when none is given).
          const priority = impOf ? impOf(id, info) : strength[id] ?? 0;
          anchors.push(anchorFor(id, xOf(id), yOf(id), text, priority, opts.offset));
        }
      }
    }

    // State-network `both` view (#171): also label the physical nodes, placed just outside each disc
    // (upper-right ≈1:30) so the label clears the state nodes inside. Per-physical-node screen offset =
    // (its radius in px + gap) along the 1:30 direction: R·k for a world-sized disc, R for a screen-sized one
    // (#509), recomputed here so it tracks zoom.
    if (this.stateData && this.activeView === "both" && opts.physical && this.containerRadii) {
      const { labelOf: nameOf, gap = 4 } = opts.physical;
      const toPx = this.bothPack?.sizeMode === "screen" ? 1 : this.transform.k;
      const pos = this.stateData.physical.positions;
      const DX = 0.70710678, DY = -0.70710678; // 1:30 in screen px (x → right, −y → up)
      for (let p = 0; p < this.stateData.physicalCount; p++) {
        const x = pos[2 * p]!, y = pos[2 * p + 1]!;
        if (!inView(x, y)) continue;
        const text = nameOf(p);
        if (!text) continue;
        const dist = this.containerRadii[p]! * toPx + gap;
        anchors.push(anchorFor(`phys:${p}`, x, y, text, 0, [DX * dist, DY * dist]));
      }
    }

    // Route to the active backend (#105 N7b-2, #219): shared placement, live-vs-export-only text
    // routing, and the export-anchor retention for WebGL toPNG()/toSVG() all live in the base
    // (also used by plot/geo data labels, #223). Each anchor declares its own centred placement
    // (`textAnchor`/`baseline` "middle"), which the overlay CSS, the collision box and native text
    // all derive from.
    this.routeLabels(anchors);
    this.syncHoverLabel(); // the hovered glyph may have moved (layout frame, rebuilt cut): re-point its full label
  }

  /** The `maxWidth` in effect: a finite, positive px value, else undefined (labels in full). */
  private labelMaxWidth(opts: NetworkLabelOptions): number | undefined {
    const w = opts.maxWidth;
    return w !== undefined && Number.isFinite(w) && w > 0 ? w : undefined;
  }

  /** The node / aggregate under the pointer (#496), set per hover change in {@link onHoverTarget}. */
  private hoverLabelId: number | null = null;

  protected override wantsHoverTarget(): boolean {
    return !!this.interactiveOpts?.hover && !!this.labelOpts && this.labelMaxWidth(this.labelOpts) !== undefined;
  }

  protected override onHoverTarget(hit: HoverHit | null): void {
    const id = hit && hit.layer === this.NODE_LAYER && this.interactiveOpts?.hover && typeof hit.id === "number" ? hit.id : null;
    if (id === this.hoverLabelId) return;
    this.hoverLabelId = id;
    this.syncHoverLabel();
  }

  /**
   * Show the hovered glyph's label in full (#496), or clear it. Only with `maxWidth` set and
   * `interactive({ hover })` on. Costs O(1): the hovered id (kept per hover change), one `labelOf`, one
   * memoized measure and trim, and one node rewrite — never a re-placement of the other labels, so a hover
   * sweep adds nothing that grows with the labels shown or the graph. Called on every hover change and at
   * the end of {@link refreshLabels}.
   */
  private syncHoverLabel(): void {
    const opts = this.labelOpts;
    if (!this.labelLayer || !opts || !this.graph) return;
    const maxW = this.labelMaxWidth(opts);
    const id = maxW === undefined || !this.interactiveOpts?.hover ? null : this.hoverLabelId; // interactive(false) ends it, whatever the last hover was
    let text: string | null | undefined, x = 0, y = 0, priority = 0;
    if (id !== null) {
      const tree = this.lodTree;
      if (this.lodReady() && tree) {
        if (id < tree.size) { text = labelText(opts, id, this.lodDatum(tree, id)); x = tree.cx[id] ?? 0; y = tree.cy[id] ?? 0; }
      } else if (!this.lodAwaitsTree() && id < this.graph.nodeCount) {
        text = labelText(opts, id, !this.stateData ? NO_LOD_INFO : this.activeView === "physical" ? PHYSICAL_LEAF_INFO : STATE_LEAF_INFO); x = this.graph.positions[2 * id] ?? 0; y = this.graph.positions[2 * id + 1] ?? 0;
      }
    }
    if (id === null || !text || maxW === undefined) { this.setLabelHover(null, ""); return; }
    const measure = this.labelMeasure ?? (this.labelMeasure = new TextMeasurer(canvasFont(opts.font ?? DEFAULT_LABEL_TEXT.font)));
    this.setLabelHover({
      id, refX: x, refY: y, text, width: measure.width(text), height: measure.height, priority,
      offset: opts.offset, textAnchor: "middle", baseline: "middle",
    }, measure.trim(text, maxW));
  }

  protected override afterTransform(): void {
    this.refreshLabels();
  }

  /**
   * Configure layout / supply positions (the pluggable contract proper lands in #101).
   *
   * In state-network mode ({@link stateNetwork}, #495) this lays out the active view's graph like a plain
   * network's: the physical graph in the physical and both views, the state graph — with its modules, so
   * `nested` lays it out by module — in the state view. `"positions"` supplies that graph's positions (one
   * `[x, y]` per node of it), and omitting `backend` runs `"force"`. As for a plain network, the positions are the
   * layout's own, on every backend (#401): `fit: true` frames them with the camera. The options are remembered:
   * a view never laid out runs them when it is first shown.
   */
  layout(opts: NetworkLayoutOptions): this {
    if (this.stateData) this.lastStateLayout = opts;
    return this.runLayout(opts);
  }

  /** {@link layout} without remembering `opts` in state-network mode: a view laid out on show runs this (#495). */
  private runLayout(input: NetworkLayoutOptions): this {
    const sg = this.stateData;
    // A state network's layouts default to the main-thread force (#182), as they always have. Any other network
    // with a module hierarchy lays out as its map of modules by default (#566): nested, unless `nested` is given.
    let opts: NetworkLayoutOptions = input;
    if (sg) {
      if (input.backend === undefined) opts = { ...input, backend: "force" };
    } else if (input.nested === undefined && computesLayout(input.backend) && this.moduleSource()) {
      opts = { ...input, nested: true };
    }
    // The graph the layout places: the active view's, except the both view, which draws the physical layout.
    const graph = sg && this.activeView === "both" ? sg.physical : this.graph;
    if (sg && graph && opts.backend === "positions" && opts.positions && opts.positions.length !== 2 * graph.nodeCount) {
      throw new Error(`network.layout: ${opts.positions.length / 2} positions for the ${this.activeView} view's ${graph.nodeCount} ${graph === sg.state ? "state" : "physical"} nodes`);
    }
    this.layoutOpts = { ...this.layoutOpts, ...opts };
    if (graph) {
      // Any backend change cancels a running worker layout before re-seeding positions. A prior
      // worker-streamed LOD tree belongs to that superseded run, so drop it: the new layout either
      // re-streams one (worker backend) or builds one on the main thread (force/positions).
      this.haltLayout();
      this.laidOut = true;
      this.lodWorkerTree = null;
      this.lodWorkerSource = null;
      this.lodStreamed = null;
      this.nestedDiscs = null; // the new layout places the nodes; a nested one records its discs as it lands (#329)
      // Fit-on-layout (#206, #427): the layout ends framed on its leaves' exact box, on every backend. A
      // streamed layout's camera follows it frame by frame, a transition's eases along with the nodes, and a
      // layout landed in one go is framed once. A streamed layout seeds a box-centred disc up front so the
      // FIRST paint is framed — until the first frame streams back, `graph.positions` would be all-zeros
      // (the GPU solve seeds on-device, so the CPU copy is untouched), which renders as one glyph piled at
      // the origin (top-left). The seed is overwritten by the first streamed frame; each frame then
      // reframes via {@link fitViewToLayout}.
      const fit = opts.fit === true;
      this.fitOnLayout = fit;
      this.fitBound = null;
      // A nested layout on a streaming backend starts once its module tree is built — on a worker unless it
      // is already (#428); the synchronous force solve builds it here.
      const streams = layoutClass(opts.backend) === "streaming";
      const nestedTree = opts.nested && opts.backend !== "positions" ? (streams ? this.moduleTreeLater() : this.moduleTree()) : undefined;
      // A transition (#328) eases from the current positions — so it is not streamed, nor gets the seed
      // disc. Only layouts computed in one go transition.
      const duration = nestedTree || opts.backend === "positions" || opts.backend === "force" ? transitionDuration(opts.transition) : 0;
      // A warm start (#454, #328) continues the positions on screen: no seed disc — unless there are none to
      // continue (a graph never laid out), which makes it the cold layout. O(nodes) once, stopping early.
      const nestedWarm = typeof opts.nested === "object" && opts.nested.warm === true;
      const warm = opts.backend !== "positions" && (opts.warm === true || (!!nestedTree && nestedWarm)) && hasLayout(graph.positions, graph.nodeCount);
      // A flat force layout's first paint sits at the scale it converges to (the force equilibrium). A
      // nested layout ignores `force` — its root disc is 10·√N, the box the camera frames — so it keeps
      // the viewport disc rather than one ~3× wider than that box.
      const streamed = layoutClass(opts.backend) === "streaming" && duration === 0;
      if (fit && streamed && !warm) seedPositions(graph, this.width, this.height, nestedTree ? undefined : { force: opts.force });
      if (nestedTree) {
        this.startNestedLayout(nestedTree, opts, duration, warm);
      } else if (opts.backend === "positions" && opts.positions) {
        if (duration > 0) {
          const target = graph.positions.slice();
          target.set(opts.positions); // a copy: the caller may reuse its buffer while the transition runs
          this.transitionTo(graph, target, duration); // a spatial tree is refit per frame, rebuilt on settle (#343)
        } else {
          graph.positions.set(opts.positions);
          // A spatial tree's topology depends on the positions: recomputeLODGeometry rebuilds it from the
          // new coordinates, carrying a selected aggregate over to its cell (#343); the coarsening tree is
          // position-independent and is kept.
          this.recomputeLODGeometry(); // caller-supplied coordinates are final immediately
        }
      } else if (layoutClass(opts.backend) === "streaming") {
        this.startStreamingLayout(graph, opts, warm);
      } else if (opts.backend === "force") {
        // Main-thread force layout. (Off-thread + progressive convergence via a Web Worker is the
        // next slice.) Multilevel coarsening seeds it by default; opt out for a plain cold start.
        const iterations = opts.iterations ?? DEFAULT_FORCE_ITERATIONS;
        const from = duration > 0 ? graph.positions.slice() : null; // where a transition eases from
        // The module links pull too (#455), warm or cold: the solve's view of the graph carries them as springs.
        const solved = withModuleSprings(graph, this.flatModuleSprings());
        if (warm) {
          new ForceLayout(solved, opts.force).run(iterations, "cool"); // from where the nodes are (#454)
        } else if (opts.multilevel === false) {
          seedPositions(solved, this.width, this.height, { force: opts.force });
          new ForceLayout(solved, opts.force).run(iterations, "hot"); // a cold start untangles at full heat
        } else {
          multilevelLayout(solved, {
            width: this.width,
            height: this.height,
            iterations,
            force: opts.force,
          });
        }
        if (from) {
          const target = graph.positions.slice();
          graph.positions.set(from); // the solve wrote in place: show the old layout until the transition moves it
          this.transitionTo(graph, target, duration);
        } else {
          this.recomputeLODGeometry(); // synchronous solve is done
        }
      }
      // Frame the first paint against the seeded (box-centred) layout so a streaming fit opens framed
      // rather than piled at the origin; each subsequent streamed frame reframes in scheduleLayoutRepaint.
      // Recompute the LOD geometry from the just-seeded positions first: a preceding `lod({ modules })`
      // may have computed the tree geometry from the graph's initial (zero) positions, and the streaming
      // branches don't refresh it before this first fit — using it stale collapses the frame to the origin.
      // A layout already landed (no handle runs) is framed once, exactly. A transition, or a warm map still
      // being computed, leaves the camera where it is until the layout lands ({@link startTransition}, or
      // the settle's {@link releaseFit}) — it never frames the layout being replaced.
      // A nested start still waiting for its module tree (#428) holds the camera: the transport has posted no
      // bound yet, so it is framed when the first one lands ({@link startNestedLayout}) and only zooms in after.
      if (sg) {
        // The view's layout ran (#495); the both view's dots follow the physical nodes it placed.
        const layout = this.viewLayouts?.[layoutFamily(this.activeView)];
        if (layout) { layout.placed = true; layout.interrupted = false; }
        if (this.activeView === "both") this.syncBoth();
      }
      if (this.fitOnLayout) {
        if (streamed) {
          if (!(nestedTree instanceof Promise)) {
            this.recomputeLODGeometry();
            this.fitViewToLayout("streaming");
          }
        } else if (!this.layoutHandle) {
          this.releaseFit();
        }
      }
    }
    return this.rebuild();
  }

  /**
   * The module tree built from `modules` + `moduleLinks` for the current graph — once, then cached per
   * (graph, modules, moduleLinks) identity (#326), so turning LOD off and on, switching its source, or
   * re-running a layout never rebuilds it. O(nodes + edges) on a miss (the super-edge build dominates).
   */
  private moduleTreeOf(modules: ArrayLike<ModuleNode>, moduleLinks: ArrayLike<ModuleLink> | undefined): LODTree | undefined {
    const graph = this.graph;
    if (!graph) return undefined;
    const cached = this.moduleTreeCache;
    if (cached && cached.graph === graph && cached.modules === modules && cached.moduleLinks === moduleLinks) return cached.tree;
    const tree = buildModuleLODTree(graph.nodeCount, modules, graph, moduleLinks);
    this.moduleTreeCache = { graph, modules, moduleLinks, tree };
    // A synchronous consumer could not wait for a worker building this tree (#428): it is built now, so
    // stop the worker and hand the tree to whoever awaits it.
    const job = this.moduleTreeJob;
    if (job && job.graph === graph && job.modules === modules && job.moduleLinks === moduleLinks) {
      this.moduleTreeJob = null;
      job.cancel();
      job.settle(tree);
    }
    return tree;
  }

  /**
   * The module tree every module consumer reads (#326) — the nested layout (#324), the GPU module seed
   * (N8.2), and the cut when it draws modules: an explicit `lod({ modules })`'s (the back-compat alias),
   * else the engine hierarchy's from `data(graph, { modules })`, whatever the LOD state. `undefined`
   * without either. Built on first use, then cached ({@link moduleTreeOf}).
   */
  private moduleTree(): LODTree | undefined {
    const source = this.moduleSource();
    return source ? this.moduleTreeOf(source.modules, source.moduleLinks) : undefined;
  }

  /** The hierarchy the module consumers read (#326): an explicit `lod({ modules })`'s (the back-compat
   *  alias, `checked` once {@link lod} has checked it against this graph), else the engine's from
   *  `data(graph, { modules })` (checked there). */
  private moduleSource(): { modules: ArrayLike<ModuleNode>; moduleLinks: ArrayLike<ModuleLink> | undefined; checked: boolean } | undefined {
    const o = this.lodOptions;
    if (o?.modules) {
      const c = this.lodAliasChecked;
      return { modules: o.modules, moduleLinks: o.moduleLinks, checked: c !== null && c.options === o && c.graph === this.graph };
    }
    const h = this.hierarchy;
    return h ? { modules: h.modules, moduleLinks: h.moduleLinks, checked: true } : undefined;
  }

  /** Whether `entry` is keyed to the current graph and module source ({@link moduleSource}). O(1) and
   *  allocation-free: {@link awaitsModuleTree} runs on the streamed-frame and label paths. */
  private isCurrentModuleTree(entry: { graph: NetworkGraph; modules: ArrayLike<ModuleNode>; moduleLinks: ArrayLike<ModuleLink> | undefined } | null): boolean {
    if (!entry || entry.graph !== this.graph) return false;
    const alias = this.lodOptions?.modules;
    if (alias) return entry.modules === alias && entry.moduleLinks === this.lodOptions?.moduleLinks;
    const h = this.hierarchy;
    return !!h && entry.modules === h.modules && entry.moduleLinks === h.moduleLinks;
  }

  /** Whether the module tree for the current graph and source is built (cached). */
  private moduleTreeBuilt(): boolean {
    return this.isCurrentModuleTree(this.moduleTreeCache);
  }

  /** Whether the cut draws a module tree that a worker is still building (#428). */
  private awaitsModuleTree(): boolean {
    return this.moduleTreeJob !== null && this.lodUsesModules() && this.isCurrentModuleTree(this.moduleTreeJob);
  }

  /**
   * The module tree, for a consumer that can wait for it (#428): the cached tree, or a promise of one
   * built on a worker — this starts the build unless one is under way — so the main thread never blocks
   * on the O(nodes · depth + edges · depth) build. Its share is flattening the records, O(nodes + total path
   * length), and copying the edge buffers into the message, O(edges): at 325k nodes / 1.5M edges 39-43 ms
   * in a production browser build (flattening alone ≈9 ms in Node, warm). The tree lands in the cache and
   * repaints a cut that draws it. `undefined` without a hierarchy. An explicit `lod({ modules })` is checked
   * here, synchronously, where a main-thread build would have thrown. Where no worker can be created the
   * tree is built here and returned synchronously, so the consumer runs as it did before #428.
   */
  private moduleTreeLater(): LODTree | Promise<LODTree> | undefined {
    const graph = this.graph;
    const source = this.moduleSource();
    if (!graph || !source) return undefined;
    if (this.moduleTreeBuilt()) return this.moduleTree();
    const running = this.moduleTreeJob;
    if (running && this.isCurrentModuleTree(running)) return running.tree;
    this.cancelModuleTreeJob();
    const { modules, moduleLinks } = source;
    const build = buildModuleTopologyOffThread(graph.nodeCount, () => {
      const records = flattenModuleRecords(graph.nodeCount, modules); // checks the records, as the build would
      if (moduleLinks?.length && !source.checked) checkModuleLinks(graph.nodeCount, modules, moduleLinks, "buildModuleLODTree");
      return { records, links: moduleLinks?.length ? flattenModuleLinks(moduleLinks) : undefined };
    }, graph);
    if (!build) return this.moduleTree(); // no worker to wait for: build it now
    let settle: (tree: LODTree) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    const tree = new Promise<LODTree>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    const job = { graph, modules, moduleLinks, tree, settle, cancel: build.cancel };
    this.moduleTreeJob = job;
    void build.topology.then((topology) => {
      if (this.moduleTreeJob !== job) return; // cancelled with its graph, or built on the main thread meanwhile
      this.moduleTreeJob = null;
      let built: LODTree;
      try {
        built = topology ? lodTreeFromTopology(topology) : buildModuleLODTree(graph.nodeCount, modules, graph, moduleLinks);
      } catch (error) {
        fail(error); // whoever waits for the tree reports it (whenSettled() rejects) instead of never starting
        return;
      }
      if (this.isCurrentModuleTree(job)) this.moduleTreeCache = { graph, modules, moduleLinks, tree: built };
      settle(built);
      // A cut waiting for it draws it on the next frame — after whoever awaits the tree has started.
      if (this.lodUsesModules()) this.scheduleLayoutRepaint();
    });
    return tree;
  }

  /**
   * Whether the module hierarchy the module consumers read ({@link moduleSource}) carries module links — the
   * flat force layouts then pull along them (#455) and wait for its module tree, which holds them resolved.
   */
  private hasModuleLinks(): boolean {
    return (this.moduleSource()?.moduleLinks?.length ?? 0) > 0;
  }

  /**
   * The module links of `tree` as springs for the flat force layouts (#455), weighted against the current
   * graph's edges — read once per tree ({@link moduleSpringsCache}), O(tree + module links). `undefined`
   * without a tree or without module links.
   */
  private moduleSpringsFor(tree: LODTree | undefined): ModuleSprings | undefined {
    const graph = this.graph;
    if (!tree || !graph) return undefined;
    const cached = this.moduleSpringsCache;
    if (cached && cached.tree === tree && cached.graph === graph) return cached.springs ?? undefined;
    const springs = moduleSpringsOf(tree, graph);
    this.moduleSpringsCache = { tree, graph, springs };
    return springs ?? undefined;
  }

  /**
   * The flat main-thread force layout's module springs (#455): from the module tree, built here if it is not
   * yet (the synchronous solve cannot wait for a worker). `undefined` without module links.
   */
  private flatModuleSprings(): ModuleSprings | undefined {
    return this.hasModuleLinks() ? this.moduleSpringsFor(this.moduleTree()) : undefined;
  }

  /** Stop a module-tree build under way (#428) — its graph or hierarchy is gone. */
  private cancelModuleTreeJob(): void {
    this.moduleTreeJob?.cancel();
    this.moduleTreeJob = null;
  }

  /** Whether the LOD cut draws a module hierarchy (#326): an explicit `lod({ modules })`, or the engine
   *  hierarchy unless `source` is `"structure"` or `"spatial"`. False with LOD off. */
  private lodUsesModules(): boolean {
    const o = this.lodOptions;
    return !!o && (!!o.modules || ((o.source === undefined || o.source === "modules") && !!this.hierarchy));
  }

  /** Which tree the cut draws (#326, #343): a module hierarchy; the spatial tree for `source: "spatial"` or
   *  an edge-less graph (which cannot be coarsened); else the coarsening tree. */
  private lodKind(): "modules" | "spatial" | "structure" {
    if (this.lodUsesModules()) return "modules";
    return this.lodOptions?.source === "spatial" || this.graph?.edgeCount === 0 ? "spatial" : "structure";
  }

  /**
   * The leaf style a spatial tree aggregates (#343) — radii, declutter importance, flow-border metric,
   * colours — plus what a worker tree's crowding needs (#426: the size mode, the explicit `expandPx`, the LOD
   * spacing, #561), and its version, bumped whenever the resolved style, `expandPx` or the spacing changes. A worker-built spatial tree
   * carries the version it was aggregated with, so a stale one is re-aggregated here.
   */
  private lodLeafStyle(graph: NetworkGraph): { style: LeafStyle; version: number } {
    const r = this.resolvedStyleCached(graph);
    const expandPx = this.lodOptions?.expandPx;
    const spacing = this.lodSpacing();
    if (this.lodStyleVersionOf !== r || this.lodStyleExpandPx !== expandPx || this.lodStyleSpacing !== spacing) {
      this.lodStyleVersionOf = r;
      this.lodStyleExpandPx = expandPx;
      this.lodStyleSpacing = spacing;
      this.lodStyleVersion++;
    }
    const links = drawsLinks(graph, r); // the worker builds super-edge rows only for drawn links (#433)
    const crowding = { screenSized: r.sizeMode === "screen", expandPx, spacing };
    return { style: { radii: r.nodeRadii, weight: r.importance, border: r.flowBorder?.metric, borderFlow: r.flowBorder?.flow, colors: r.nodeColors, links, crowding }, version: this.lodStyleVersion };
  }

  /**
   * The tree's crowding (#426) from its current positions and radii — so the cut opens an aggregate whose
   * members would not overlap — computed up to the cut's own expand threshold, at the LOD spacing ({@link crowdingOptionsOf}).
   * O(tree size) plus the cross pairs near sibling borders; run with every position + style pass on a
   * main-thread tree (never per zoom frame) — except while a layout runs ({@link layoutLive}), when the tree
   * gets none (`Infinity`, the footprint rule alone) until it settles, and while a drag reflows a settled one,
   * when it keeps the one it has ({@link applyMovedGeometry}): the pass costs 0.35-1 s at 2M nodes.
   */
  private updateLODCrowding(tree: LODTree): void {
    if (!this.lodOptions || !this.graph) return;
    if (this.layoutLive) {
      tree.clearZoom.fill(Infinity); // while a layout runs, the footprint rule alone (#426)
      return;
    }
    const screenSized = this.resolvedStyleCached(this.graph).sizeMode === "screen";
    computeLODCrowding(tree, crowdingOptionsOf(tree, { screenSized, expandPx: this.lodOptions.expandPx, spacing: this.lodSpacing() }), this.lodCrowding);
  }

  /** The spacing the LOD cut, its crowding and its declutter treat glyphs at ({@link lodSpacing}, #561). */
  private lodSpacing(): number {
    return lodSpacing(this.lodOptions?.declutter, this.lodOptions?.declutterSpacing);
  }

  /**
   * The view the LOD cut runs at (#433): its inputs as a spatial stream needs them to cut each tree it
   * rebuilds the same way — the transform, or `null` while the camera follows the streaming layout's fit (the
   * stream frames each frame's positions with {@link layoutFitTransform} and `fitPad`, as
   * {@link fitViewToLayout} does).
   */
  private lodView(style: ResolvedNetworkStyle): LODView {
    const opts = this.lodOptions;
    const t = this.transform;
    return {
      transform: this.fitOnLayout && !this.fitBound ? null : { k: t.k, x: t.x, y: t.y },
      fitPad: this.maxLeafRadius(style),
      width: this.width,
      height: this.height,
      expandPx: opts?.expandPx,
      maxAggregateRadius: opts?.maxAggregateRadius,
      screenSized: style.sizeMode === "screen",
      fadeBand: opts?.crossFade && opts.crossFade > 0 ? opts.crossFade : 0,
      declutter: opts?.declutter !== false,
      declutterSpacing: opts?.declutterSpacing,
    };
  }

  /** Record {@link lodView} as the one a spatial stream now has, and return it — the stream's start view. */
  private postedLODView(style: ResolvedNetworkStyle): LODView {
    const view = this.lodView(style);
    this.lodViewPosted = view;
    return view;
  }

  /**
   * Send a spatial stream the view the cut runs at when it changed since the last one sent (#433), so the
   * trees it rebuilds carry the super-edge rows of the glyphs kept now. O(1) per repaint; a message only on
   * a change (a gesture, a resize, an option), none while the camera follows the fit.
   */
  private syncLODView(style: ResolvedNetworkStyle): void {
    const send = this.layoutHandle?.setLODView;
    if (!send || this.lodWorkerSource !== "spatial") return;
    const v = this.lodView(style);
    const p = this.lodViewPosted;
    const t = v.transform;
    const pt = p?.transform;
    const same =
      p !== null &&
      (t === null ? pt === null : pt != null && pt.k === t.k && pt.x === t.x && pt.y === t.y) &&
      p.fitPad === v.fitPad &&
      p.width === v.width &&
      p.height === v.height &&
      p.expandPx === v.expandPx &&
      p.maxAggregateRadius === v.maxAggregateRadius &&
      p.screenSized === v.screenSized &&
      p.fadeBand === v.fadeBand &&
      p.declutter === v.declutter &&
      p.declutterSpacing === v.declutterSpacing;
    if (same) return;
    this.lodViewPosted = v;
    send(v);
  }

  /**
   * Adopt a spatial tree the worker rebuilt for a streamed frame (#343). O(1) unless something is selected
   * or hovered (then O(depth) per such aggregate, to carry it over to the rebuilt tree's cell), or the
   * worker aggregated an older style (then one style pass here). The replaced tree's buffer goes back to
   * the worker after the next repaint — until then it is still what the last frame drew — or right away
   * when no repaint drew it (several frames arrived between two repaints, or none is painting).
   */
  private adoptStreamedTree(tree: LODTree, streamed: StreamedLODTree): void {
    const prev = this.lodTree?.morton ? this.lodTree : null; // a worker tree or a main-thread one
    const replaced = this.lodStreamed;
    const replacedDrawn = this.lodStreamedDrawn;
    this.lodStreamed = streamed;
    this.lodStreamedDrawn = false;
    this.lodWorkerTree = tree;
    this.recomputeLODGeometry(); // adopts it while the cut draws the spatial tree
    if (prev && this.lodTree === tree) this.remapToTree(prev, tree);
    // Only now (the remap read `prev`): a drawn tree waits for the next rebuild, an undrawn one goes back.
    if (replaced && replacedDrawn) this.lodRetired.push(replaced);
    else replaced?.release();
  }

  /** Hand the replaced spatial worker trees' buffers back to the worker (#343) — after a repaint, when
   *  nothing reads them any more. `all` also releases the current one (its run ended or LOD changed). */
  private releaseStreamedTrees(all = false): void {
    for (const t of this.lodRetired) t.release();
    this.lodRetired.length = 0;
    if (all && this.lodStreamed) {
      this.lodStreamed.release();
      this.lodStreamed = null;
    }
  }

  /**
   * Carry the selection and hover over to a rebuilt spatial tree (#343): a leaf keeps its id; an aggregate
   * becomes the node for the same cell of the layout ({@link findMortonCell}), or is dropped when that cell
   * emptied. O(depth) per selected or hovered aggregate; nothing when neither is set.
   */
  private remapToTree(prev: LODTree, next: LODTree): void {
    const cells = prev.morton;
    if (!cells || prev.leafCount !== next.leafCount) return;
    const leaves = prev.leafCount;
    this.remapLaneIds(this.NODE_LAYER, (id) => {
      if (typeof id !== "number" || id < leaves) return id;
      const level = cells.level[id - leaves];
      const code = cells.code[id - leaves];
      if (level === undefined || code === undefined) return null;
      const g = findMortonCell(next, cells.box, level, code);
      return g >= 0 ? g : null;
    });
  }

  /** Whether the cut draws the worker-streamed coarsening tree, whose position geometry the worker owns
   *  (#103) — so the main thread skips its own geometry pass. */
  private drawsWorkerTree(): boolean {
    return this.lodWorkerTree !== null && this.lodTree === this.lodWorkerTree;
  }

  /**
   * The flat streaming layout (`backend: "worker"` / `"gpu"` / `"auto"`): off-thread (or on-GPU) force
   * layout with progressive convergence. Every backend gets the SAME worker options, LOD-tree adoption and
   * settle handling, so a `"gpu"` or `"auto"` layout that resolves to the worker (#351, #375) is exactly
   * the run `"worker"` would have started:
   * `multilevel` honoured (#312) and the LOD tree streamed from the worker, so the main thread builds none.
   *
   * The worker can post a frame per tick, so repaints coalesce to one per animation frame
   * ({@link scheduleLayoutRepaint}), always painting the freshest positions. It streams a *coarsening* LOD
   * tree, or the spatial tree rebuilt per frame (#343); a module hierarchy (N6 / #104) is a different source
   * the worker doesn't build, so while the cut draws modules the worker supplies positions only and the main
   * thread builds the module tree.
   *
   * The GPU run uses the WebGL backend's luma.gl Device, passed as a *promise* that waits for the backend
   * to settle (including the `"auto"` → WebGL background upgrade), so `startGpuLayout` sees the real
   * device rather than falling back because it ran before the upgrade finished. With a module hierarchy
   * (`data(graph, { modules })`, #326, or `lod({ modules })`) — whatever the LOD state — its tree seeds the
   * GPU layout top-down over the modules (N8.2); the tree is cached, so the settle handler's
   * recomputeLODGeometry only fills its geometry.
   *
   * With LOD on, the GPU solve streams the tree from a worker too (#377): its LOD worker coarsens while the
   * solver is built and refits the tree to every harvested frame, which is painted with its geometry — or,
   * for the spatial source (#343), rebuilds the spatial tree for every harvested frame, painted with it. The
   * engine adopts that tree exactly as the worker backend's ({@link adoptStreamedTree} for a spatial one), so
   * the main thread builds none and refits none.
   *
   * On settle, the final refresh (the last streamed frame may land before the resolve) forces a
   * main-thread tree when no worker streamed one — the worker-unavailable fallback solved synchronously,
   * or the GPU run's LOD worker failed — and only refreshes the style geometry when a worker did.
   */
  private startStreamingLayout(graph: NetworkGraph, opts: NetworkLayoutOptions, warm: boolean): void {
    const useLod = !!this.lodOptions && !this.lodUsesModules();
    // The spatial tree (#343) is rebuilt by a worker per frame, style aggregated there too — on the worker
    // backend, on a "gpu" layout's worker fallback (#351) and by the GPU layout's LOD worker alike — with the
    // super-edge rows of the glyphs the view the cut runs at keeps (#433). Either tree's crowding (#426) is
    // computed there per frame from the same leaf style.
    const lodSource = useLod ? this.lodKind() : null;
    const leafStyle = useLod ? this.lodLeafStyle(graph) : null;
    this.lodWorkerSource = lodSource === "spatial" ? "spatial" : useLod ? "structure" : null;
    if (leafStyle) this.lodStylePosted = leafStyle.version;
    // A state-network run a view switch stopped goes on where it stood (#495): its ticks left, its heat.
    const resume = warm ? this.layoutResume : null;
    const workerOpts: WorkerLayoutOptions = {
      width: this.width,
      height: this.height,
      iterations: resume?.iterations ?? opts.iterations ?? DEFAULT_FORCE_ITERATIONS,
      force: opts.force,
      multilevel: opts.multilevel,
      // When LOD is on, the worker builds + streams the tree; its coarsening is shared with the
      // multilevel seed so the graph is coarsened once and the main thread never coarsens.
      lod: useLod,
      lodSource: lodSource === "spatial" ? "spatial" : "structure",
      lodStyle: leafStyle?.style,
      lodStyleVersion: leafStyle?.version,
      lodView: lodSource === "spatial" ? this.postedLODView(this.resolvedStyleCached(graph)) : undefined,
      coarsen: this.lodOptions?.coarsen,
      // A warm start (#454) continues the positions on screen — the worker's and the GPU run's own
      // continuation (#311): no disc, no multilevel seed, a fresh cooling schedule from full heat.
      ...(warm ? { warm: resume?.warm ?? { heat: 1, decaying: true } } : {}),
    };
    // …and the nodes chase its frames from where they are, as a warm nested map's (#454) — unless a worker streams
    // the LOD tree, whose geometry is the solve's: then its frames are painted as they land.
    const follower = warm && !useLod ? this.followStream(graph) : null;
    if (follower) workerOpts.follow = follower.follow;
    // Unset until the transport returns, so a callback can never match a cleared `layoutHandle` (null).
    let handle: WorkerLayoutHandle | undefined;
    let settled = false; // this layout's settle handler has run (it clears `lodStreaming` once)
    const onFrame = (): void => this.onStreamedFrame(handle);
    const onLODTree = useLod
      ? (tree: LODTree | null, streamed?: StreamedLODTree): void => {
          if (this.layoutHandle !== handle) { streamed?.release(); return; } // a newer layout superseded this one
          if (!tree) {
            // The GPU run's LOD worker failed, or could not start (#377): nothing streams the tree any more.
            // Keep drawing an adopted one — its topology holds — with the geometry now refit here per frame;
            // without one, build it here.
            this.lodWorkerTree = null;
            this.lodStreaming = false;
            this.recomputeLODGeometry();
            return;
          }
          if (streamed) {
            this.adoptStreamedTree(tree, streamed);
            return;
          }
          // Record the worker's tree; recomputeLODGeometry adopts it while the cut is structural (a switch
          // to modules since launch keeps the module tree). Its geometry arrives with every frame, so the main
          // thread only fills the style geometry once. The next frame renders it; a warm start's tree (#311)
          // lands with the geometry of the positions already on screen.
          this.lodWorkerTree = tree;
          this.recomputeLODGeometry();
        }
      : undefined;
    if (requestsGpu(opts.backend)) {
      const devicePromise = this.whenBackendSettled().then(() => this.gpuDevice());
      // "auto" expects the worker where the GPU is unsupported: it falls back silently (#375).
      const warnUnsupported = opts.backend === "gpu";
      // The module seed waits for its tree as it waits for its device: a worker builds it (#428). Its module
      // links are the run's module springs (#455), for the GPU solve and a worker it falls back or moves to.
      const start = (moduleTopology: LODTree | undefined): WorkerLayoutHandle => startGpuLayout(devicePromise, graph, { ...workerOpts, moduleTopology, moduleSprings: this.moduleSpringsFor(moduleTopology), warnUnsupported }, onFrame, onLODTree,
        () => {
          // Resolved: the worker fallback streams the tree, and so does the GPU solve's LOD worker (#377) — so
          // main builds none meanwhile. Also when the layout moved to either by a backend swap or a lost context
          // (#311) — but not after the layout settled: a move then starts an idle run, whose tree is adopted when
          // it lands, and the settle handler that clears the flag has already run, so a raised flag would block
          // the main-thread LOD fallback until the next layout().
          if (this.layoutHandle === handle && !settled) this.lodStreaming = useLod;
        });
      const tree = this.moduleTreeLater();
      handle = tree instanceof Promise ? deferredLayoutHandle(tree, start, "pending") : start(tree);
    } else {
      this.lodStreaming = useLod; // the worker will stream the tree; main builds none meanwhile
      // With module links the run pulls along them too (#455): it starts once the module tree holding them
      // resolved is built — on a worker (#428), as the GPU's module seed waits for it.
      const start = (tree: LODTree | undefined): WorkerLayoutHandle =>
        startWorkerLayout(graph, tree ? { ...workerOpts, moduleSprings: this.moduleSpringsFor(tree) } : workerOpts, onFrame, onLODTree);
      const tree = this.hasModuleLinks() ? this.moduleTreeLater() : undefined;
      handle = tree instanceof Promise ? deferredLayoutHandle(tree, start) : start(tree);
    }
    this.onLayoutSettled(follower ? this.followHandle(follower.tween, handle) : handle, () => {
      settled = true;
      this.lodStreaming = false;
    });
  }

  /**
   * The streaming layout's resolved transport (spec §12.2): `"worker"` for any `backend: "worker"`
   * layout (nested ones included) and for a `"gpu"` / `"auto"` layout whose device resolved to the worker
   * fallback, `"gpu"` once the GPU solve runs, `"pending"` while a GPU device is unsettled, and `null` for
   * the other backends or a `"gpu"` / `"auto"` layout whose handle reports no transport (none started).
   * The LOD guards key on it rather than on the literal backend: a worker streams the coarsening tree, so
   * the main thread builds none.
   */
  private streamingTransport(): "worker" | "gpu" | "pending" | null {
    const backend = this.layoutOpts.backend;
    if (backend === "worker") return "worker";
    if (!requestsGpu(backend)) return null;
    return this.layoutHandle?.transport ?? null;
  }

  /**
   * Whether a layout worker provides the structural LOD tree, so the main thread builds none (#103): a
   * worker layout; a `"gpu"` / `"auto"` layout waiting for its device, or fallen back to the worker; the GPU
   * solve while its LOD worker streams the tree (#377); and a `"gpu"` / `"auto"` backend with no layout
   * running — `data()` stopped it, and the next such layout streams its tree from a worker whichever
   * transport it resolves to (#375), as the next worker layout would (the deferred fallback builds one if
   * none follows). A GPU solve without that worker (LOD enabled after it started, or the worker failed)
   * keeps a main-thread tree, refit per frame. So does a nested run ({@link WorkerLayoutHandle.nested}): this
   * answers by transport alone, and {@link workerProvidesTree} makes that exception.
   */
  private lodTreeFromWorker(): boolean {
    const transport = this.streamingTransport();
    if (transport === "worker" || transport === "pending") return true;
    if (!requestsGpu(this.layoutOpts.backend)) return false;
    if (!this.layoutHandle) return true;
    return transport === "gpu" && this.lodStreaming;
  }

  /**
   * Whether this layout's worker is the one to provide a tree of `kind` ({@link lodTreeFromWorker}). Never a module
   * tree, which the main thread builds from the hierarchy. Not a nested run's, live or settled, which streams
   * positions only (#324, #389), nor a state network's, nor one streaming the other kind of tree (a source
   * switch mid-run). A spatial tree the worker does not stream (the source
   * switched to "spatial" after launch) follows the positions from the main thread for as long as the worker
   * lives — a drag's reheat moves them after the run settled too (#343). A GPU layout still waiting for its
   * device streams a tree from a worker either way: its fallback's, or its LOD worker's (#377).
   */
  private workerProvidesTree(kind: ReturnType<Network["lodKind"]>): boolean {
    if (kind === "modules" || this.stateData || this.layoutHandle?.nested || !this.lodTreeFromWorker()) return false;
    if (this.lodStreaming && this.lodWorkerSource !== kind) return false;
    const workerLive = this.layoutHandle !== null && this.streamingTransport() === "worker";
    return !(kind === "spatial" && workerLive && this.lodWorkerSource !== "spatial");
  }

  /**
   * Nested module layout (#324): off-thread + streamed per depth on the worker, on the GPU (all depths at
   * once, #355) on gpu/auto where the device can run it (#375), synchronous on force.
   * A warm start (#328) seeds from the current positions. With a `duration` (or on force) it lands in one
   * piece, eased to ({@link positionTween}) or jumped to; otherwise it streams, placed by its seed, and the
   * nodes chase its frames from where they are ({@link followStream}, #454).
   */
  private startNestedLayout(tree: LODTree | Promise<LODTree>, opts: NetworkLayoutOptions, duration: number, warm: boolean): void {
    const graph = this.graph;
    if (!graph) return;
    const cfg = typeof opts.nested === "object" ? opts.nested : {};
    const radius = 10 * Math.sqrt(graph.nodeCount); // a cold root disc, centred on the origin
    // Created before the solve starts: it snapshots the positions it eases from.
    const tween = duration > 0 ? this.positionTween(graph, duration) : null;
    // A warm map streamed (#454): no transition asked for, on a streaming backend.
    const follows = warm && !tween && layoutClass(opts.backend) === "streaming";
    const params: NestedLayoutParams = {
      // A warm map eased in keeps the current map's spread; a streamed one (#454) goes to its natural size, a
      // cold map's root disc, centred where the current map is.
      radius: warm && !follows ? undefined : radius,
      // A snapshot (the transition's, when there is one), not the live buffer: after a shared-memory
      // worker run that buffer is SAB-backed, and posting it would share it with the worker, not copy it.
      initial: warm ? (tween?.from ?? graph.positions.slice()) : undefined,
      iterations: cfg.iterations,
      packing: cfg.packing,
      size: (cfg.size ?? "flow") === "flow" ? (graph.flow ?? undefined) : undefined,
      // Placed before the solve — its seed centred on the current map — so every frame of the stream is placed
      // alike (#454).
      ...(follows ? { placeBy: "seed" as const } : {}),
    };
    if (tree instanceof Promise || layoutClass(opts.backend) === "streaming") {
      const oneFrame = tween !== null;
      // Created now, as the transition is: it eases from the positions on screen when the first frame lands.
      const follower = follows ? this.followStream(graph) : null;
      const awaited = tree instanceof Promise;
      const solveOn = (t: LODTree): WorkerLayoutHandle | null => {
        const { parent } = t;
        if (!parent || this.graph !== graph) return null; // provided module trees always carry their parent map
        const topology = { ...t, parent };
        // A cold map streamed depth by depth frames on the bound the transport posts (#427): the root disc as
        // the stream starts, then each depth's placed discs — shrinking to the leaves' exact box. The engine
        // assumes no bound: a transport that posts none frames the live leaves, as a flat stream does — and a
        // followed warm map (#454) posts none, so its eased leaves are framed. A map eased in is framed once
        // it lands.
        const delivery = {
          stream: !oneFrame,
          onResult: oneFrame ? (positions: Float32Array) => this.landNested(graph, positions, tween) : undefined,
          ...(follower ? { follow: follower.follow } : {}),
          onBoundaries: (discs: BoundaryDiscs) => {
            if (this.graph === graph) this.nestedDiscs = { tree: t, discs, size: params.size }; // the modules' geometry, and their rings' (#329)
          },
          onBounds: (bounds: FitBox) => {
            if (this.graph !== graph) return;
            const first = this.fitBound === null;
            this.fitBound = bounds;
            // A start that waited for its tree (#428) held the camera until now: frame the first bound the
            // transport posts (the root disc), as `layout()` frames it for a start that did not wait.
            if (first && awaited && this.fitOnLayout) this.fitViewToLayout("streaming");
          },
        };
        if (requestsGpu(opts.backend)) {
          // The batched GPU solve (#355): every module at every depth at once, streamed from the GPU; the
          // worker when the device cannot run it — silently on "auto", which expects it there (#375), as the
          // flat layout does. A GPU frame repaints inside the transport's own animation frame
          // ({@link onStreamedFrame}).
          const devicePromise = this.whenBackendSettled().then(() => this.gpuDevice());
          const gpuDelivery = { ...delivery, warnUnsupported: opts.backend === "gpu" };
          const gpu: WorkerLayoutHandle = startGpuNestedLayout(devicePromise, graph, topology, params, () => this.onStreamedFrame(gpu), gpuDelivery);
          return gpu;
        }
        return startNestedWorkerLayout(graph, topology, params, () => this.scheduleLayoutRepaint(), delivery);
      };
      // A module tree still on its way from a worker (#428): the solve starts when it lands.
      const solve = tree instanceof Promise ? deferredLayoutHandle(tree, solveOn) : solveOn(tree);
      if (!solve) {
        follower?.tween.stop();
        return;
      }
      const handle = tween ? this.transitionHandle(tween, solve) : follower ? this.followHandle(follower.tween, solve) : solve;
      handle.nested = true;
      this.onLayoutSettled(handle);
    } else {
      const { parent } = tree;
      if (!parent) return; // provided module trees always carry their parent map
      const topology = { ...tree, parent };
      const result = nestedLayout(topology, params);
      const positions = result.positions;
      this.nestedDiscs = { tree, discs: nestedBoundaryDiscs(topology, result), size: params.size }; // the modules' geometry, and their rings' (#329)
      if (tween) {
        this.onLayoutSettled(this.transitionHandle(tween));
        this.startTransition(graph, tween, positions);
      } else {
        graph.positions.set(positions);
        this.recomputeLODGeometry(); // synchronous solve is done
      }
    }
  }

  /**
   * A worker nested layout's final positions, when it posts only those (a warm start or a transition,
   * #328): ease to them — with `fit`, the camera along ({@link startTransition}) — or jump to them (with
   * `fit`, the settle frames them).
   */
  private landNested(graph: NetworkGraph, positions: Float32Array, tween: PositionTransition | null): void {
    if (tween) {
      this.startTransition(graph, tween, positions);
    } else {
      graph.positions.set(positions);
      this.scheduleLayoutRepaint();
    }
  }

  /**
   * A position transition of `graph` over `duration` ms (#328), snapshotting its positions now. Each
   * frame is the positions-only repaint the drag path uses ({@link repaintDuringDrag}): the O(nodes)
   * interpolation, the LOD tree's O(tree size) position pass (no style pass), then the re-emit. A node
   * grabbed before the transition started (a nested solve, on the worker or the GPU, still computing its
   * target) is held under the cursor over each frame ({@link dragReapply}), and kept where it is dropped.
   */
  private positionTween(graph: NetworkGraph, duration: number, follow?: { ease: (t: number) => number; maxFrameMs: number }): PositionTransition {
    return positionTransition(graph.positions, {
      duration,
      ...(follow ?? {}),
      onFrame: (progress) => {
        if (this.graph !== graph) return;
        this.dragReapply?.();
        // A fitted transition's camera, on the same ease (#427): O(1). It heads for the view framing the
        // target in the viewport and with the glyph pad as they are now, so a resize or restyle re-aims it.
        // A followed stream (#454) has no final box to head for: it frames the live leaves, as a stream does
        // (O(nodes), only while the fit is on).
        const camera = this.fitOnLayout ? this.fitCamera : null;
        if (camera) this.frameView(camera.path(progress, this.fitTransformFor(graph, camera.box)));
        else if (this.fitOnLayout) this.fitViewToLayout("streaming");
        this.repaintDuringDrag();
        this.flushFrame(); // this tick runs inside an animation frame: draw it here (with any pending zoom), not a frame late
      },
    });
  }

  /**
   * Start easing `graph`'s positions to `target` (#328). With a fit on, the camera eases along (#427): from
   * the view now to the one framing `target`'s exact box — the view the settled fit frames — on the
   * transition's own eased progress, in its frames ({@link fitCameraPath}). The box is one O(nodes) pass
   * here, after `to` has applied any nodes the transition keeps where they were dropped; each frame derives
   * the view framing it from the current size and glyph pad, and moves the camera, in O(1).
   */
  private startTransition(graph: NetworkGraph, tween: PositionTransition, target: Float32Array): void {
    tween.to(target);
    const box = this.fitOnLayout ? layoutBox(target, graph.nodeCount) : null;
    this.fitCamera = box ? { box, path: fitCameraPath(this.transform) } : null;
  }

  /** A layout handle for a transition (#328): it settles when the transition ends, and `stop()` also
   *  stops `solve` — the worker computing the transition's target, if any. It reports `solve`'s live
   *  transport (#297), so a GPU nested solve under a transition reads as `"gpu"`. */
  private transitionHandle(tween: PositionTransition, solve?: WorkerLayoutHandle): WorkerLayoutHandle {
    this.transition = tween;
    return {
      shared: false,
      mainThread: !solve,
      get transport() {
        return solve?.transport;
      },
      settled: tween.settled,
      stop: () => {
        solve?.stop();
        tween.stop();
      },
      pin() {},
      unpin() {},
    };
  }

  /**
   * A followed warm stream (#454) — a warm force layout's or a warm nested map's, streamed without a
   * transition: the nodes chase its frames from where they are, on one ease of {@link FOLLOW_MS} (cubic
   * ease-out, so they move at once) that starts with the first frame and is retargeted to each newer one
   * ({@link PositionTransition.retarget}) — continuous, and ending exactly on the latest frame. Its frames are
   * {@link positionTween}'s: the positions-only repaint, with a fit reframing the live leaves. Once the ease
   * has ended the follower hands every frame back and the transport paints it as a streamed frame: the GPU
   * reads it back straight into `graph.positions` again (`follow.target()` is the graph's buffer), the worker's
   * is copied in, or its shared buffer becomes the graph's. The GPU reads frames back in place into one buffer
   * of 2 floats per node while the ease runs (allocated with the first one); a worker frame is its own
   * message's array.
   */
  private followStream(graph: NetworkGraph): { follow: StreamFollow; tween: PositionTransition } {
    // A frame later than FOLLOW_FRAME_MS (a busy main thread: the GPU solve being built, a long repaint) moves
    // the ease on by that much, not by the time that passed: a stall slows the glide instead of skipping it.
    const tween = this.positionTween(graph, FOLLOW_MS, { ease: easeCubicOut, maxFrameMs: FOLLOW_FRAME_MS });
    let buffer: Float32Array | null = null;
    const follow: StreamFollow = {
      target: () => (tween.ended ? graph.positions : (buffer ??= new Float32Array(graph.positions.length))),
      onFrame: (positions) => {
        if (this.graph !== graph) return true; // superseded: nothing paints it
        if (tween.retarget(positions)) return true; // the ease's own frames repaint
        buffer = null;
        return false;
      },
    };
    return { follow, tween };
  }

  /**
   * A followed stream's layout handle (#454): it settles once the solve has settled and the ease has reached
   * its last frame (at once when the ease never started: the solve stopped first). `stop()` stops both, where
   * they are. Everything else is the solve's: its live transport and shared mode, a drag's pins (a grab
   * finishes the ease first, as it finishes a transition), the spatial LOD stream's style and view, a device
   * move.
   */
  private followHandle(tween: PositionTransition, solve: WorkerLayoutHandle): WorkerLayoutHandle {
    this.transition = tween; // a grab finishes it, as it finishes a transition
    const settled = solve.settled.then(
      () => {
        if (!tween.running) tween.stop(); // never started: nothing will end it
        return tween.settled;
      },
      (error: unknown) => {
        tween.stop();
        throw error;
      },
    );
    const handle: WorkerLayoutHandle = {
      get shared() {
        return solve.shared;
      },
      get transport() {
        return solve.transport;
      },
      get streaming() {
        return solve.streaming;
      },
      continuation: () => solve.continuation?.() ?? null,
      settled,
      stop: () => {
        solve.stop();
        tween.stop();
      },
      pin: (ids, positions) => solve.pin(ids, positions),
      unpin: () => solve.unpin(),
    };
    const { setLODStyle, setLODView, moveDevice } = solve;
    if (setLODStyle) handle.setLODStyle = (style, version) => setLODStyle.call(solve, style, version);
    if (setLODView) handle.setLODView = (view) => setLODView.call(solve, view);
    if (moveDevice) handle.moveDevice = (next) => moveDevice.call(solve, next);
    return handle;
  }

  /** Ease `graph`'s positions to an already-computed `target` over `duration` ms (#328). `prepare`
   *  runs on settle, before the final geometry pass. */
  private transitionTo(graph: NetworkGraph, target: Float32Array, duration: number, prepare?: () => void): void {
    const tween = this.positionTween(graph, duration);
    this.onLayoutSettled(this.transitionHandle(tween), prepare);
    this.startTransition(graph, tween, target);
  }

  /** Make `handle` the running layout, and refresh once it settles (unless superseded): exact LOD
   *  geometry, the final reframe + release of a streaming fit, one rebuild. */
  private onLayoutSettled(handle: WorkerLayoutHandle, prepare?: () => void): void {
    this.layoutHandle = handle;
    this.layoutLive = true;
    void handle.settled.then(
      () => {
        if (this.layoutHandle !== handle) return; // a newer layout superseded this one
        this.layoutLive = false; // the crowding is computed from here on: once below, then per position pass
        this.transition = null;
        prepare?.();
        if (this.activeView === "both" && this.stateData) this.syncBoth(); // the dots follow the settled physical layout (#495)
        this.recomputeLODGeometry(true);
        this.releaseFit(); // final reframe on the settled bounds, then hand the view to zoom/pan
        this.rebuild();
      },
      () => {
        // The run never started (#428: no module tree could be built). whenSettled() hands the caller the
        // error; the engine only stops waiting for the run.
        if (this.layoutHandle !== handle) return;
        this.layoutLive = false;
        this.transition = null;
      },
    );
  }

  /** The physical-view pie layer (#171): overlapping (≥2-module) physical nodes as instanced pie wedges,
   *  drawn on top of the node discs. Null off the physical view, without pie wedges, or when none overlap. */
  private pieInstancedLayer(graph: NetworkGraph, resolved: ResolvedNetworkStyle, nodeBorders: Float32Array | undefined): InstancedLayer | null {
    if (this.activeView !== "physical" || !this.pieWedges) return null;
    // The node's border, by the node layer's own `borders` column of this emit (no copy, one rule with the
    // disc's, #507): a flow border or node border with no colour given shows through the pie — each wedge
    // spans the full radius and darkens its own outer band by the border's factor; a border with an explicit
    // colour shows around the pie, drawn at the node's inner radius (#171 review). A flow border, when
    // present, is the node's border (the node border is not drawn then), so its factor wins.
    const flowBorder = resolved.flowBorder;
    const darken = flowBorder ? flowBorder.darken : resolved.constBorder?.darken;
    const border = nodeBorders ? { fractions: nodeBorders, darken } : undefined;
    const pie = physicalPieInstances(this.pieWedges, graph.positions, resolved.nodeRadii, this.pieColors() ?? undefined, border);
    if (pie.count === 0) return null;
    // Unchanged columns go out as the arrays last emitted (one compare pass each, O(wedges), on an emit that is
    // O(wedges) already), so the GPU layer re-uploads only what changed.
    const cols = this.pieColumns;
    pie.centers = cols.float32("centers", pie.centers);
    pie.radii = cols.float32("radii", pie.radii);
    pie.angles = cols.float32("angles", pie.angles);
    pie.colors = cols.uint8("colors", pie.colors);
    if (pie.borders) pie.borders = cols.float32("borders", pie.borders);
    if (pie.groups) pie.groups = cols.float32("groups", pie.groups);
    // #175: the per-wedge `selected` flags travel ON the emit (like the nodes' via attachNoLodHighlight).
    // A flag-less emit would zero-fill the GPU column (HighlightBuffers.write) on the next layout/drag
    // frame and dim the selected pie too. Cached per selection version, so a position-only frame hands
    // back the same array and its upload is skipped.
    pie.selected = this.noLodSelectedFor(this.PIE_LAYER);
    return { name: this.PIE_LAYER, primitive: "pie", pie, sizeMode: resolved.sizeMode };
  }

  /** The node layer's per-node border widths as fractions of the radius (the flow border, else the node
   *  border), as the instanced-circle shader reads them; undefined without a border (#507). */
  private nodeBorderFractions(layers: InstancedLayer[]): Float32Array | undefined {
    for (const l of layers) if (l.name === this.NODE_LAYER && l.primitive === "circles" && !l.circles.bordersPx) return l.circles.borders;
    return undefined;
  }

  /** The `both`-view container layer (#171): faint world-sized discs at each physical node, sized to hold
   *  its confined state rosette — drawn UNDER the state nodes/links so state nodes read as "inside" their
   *  physical node. Null outside the `both` view. Its style columns are kept per (radii, fill), so an emit
   *  allocates nothing for them; its highlight columns (#315: `groups` = `stateCount + p`, the container's hit
   *  id, and `selected`) travel on every emit, as the nodes' do. Each disc is outlined by a ring
   *  {@link CONTAINER_RING_PX} px wide at every zoom, in a darker shade of its own fill (#495): the px width is
   *  a constant column the shader divides by the disc's px radius, so a zoom rewrites nothing. */
  private containerLayer(): InstancedLayer | null {
    const sg = this.stateData;
    const radii = this.containerRadii;
    if (this.activeView !== "both" || !sg || !radii) return null;
    const n = sg.physicalCount;
    const fill = this.containerFill();
    let cols = this.containerColumns;
    if (!cols || cols.radii !== radii || cols.fill !== fill.rgba) {
      const colors = new Uint8Array(n * 4);
      // A thin ring in a darker shade of the disc's own colour makes the faint container visible (#171, #495).
      const borders = new Float32Array(n).fill(CONTAINER_RING_PX);
      const borderColors = new Uint8Array(n * 4);
      const groups = cols?.groups.length === n ? cols.groups : Float32Array.from({ length: n }, (_, p) => sg.state.nodeCount + p);
      const one = rgbaBytes(fill.css);
      for (let p = 0; p < n; p++) {
        const c = fill.rgba;
        colors[4 * p] = c ? c[4 * p]! : one[0];
        colors[4 * p + 1] = c ? c[4 * p + 1]! : one[1];
        colors[4 * p + 2] = c ? c[4 * p + 2]! : one[2];
        colors[4 * p + 3] = 42; // faint — a context backdrop, not a solid glyph
        for (let c = 0; c < 3; c++) borderColors[4 * p + c] = Math.round(colors[4 * p + c]! * CONTAINER_RING_DARKEN);
        borderColors[4 * p + 3] = 255;
      }
      cols = this.containerColumns = { radii, fill: fill.rgba, colors, borders, borderColors, groups };
    }
    const { colors, borders, borderColors, groups } = cols;
    return {
      name: this.CONTAINER_LAYER,
      primitive: "circles",
      // In the state nodes' units (#509): screen-sized physical nodes keep their px size at every zoom.
      sizeMode: this.bothPack?.sizeMode ?? "world",
      circles: { centers: sg.physical.positions, radii, colors, borders, borderColors, bordersPx: true, groups, selected: this.noLodSelectedFor(this.CONTAINER_LAYER), count: n },
    };
  }

  /** A container's fill (#494): its physical node's module colour — the app's `moduleColor` whatever the node
   *  fill; without one, a `{ by: "module" }` fill's colour or the engine's own with no `nodeFill` — else the app's
   *  single colour, else the default. Per-node RGBA or one CSS. */
  private containerFill(): { rgba: Uint8Array | null; css: string } {
    const sg = this.stateData;
    const moduleColor = this.styleOpts.moduleColor;
    if (sg && moduleColor && this.stateModules && this.pieWedges) {
      // The app's module palette whatever the node fill (#494): each container its physical node's colour, by
      // the plain physical disc's rule (its dominant wedge's module), from the levels' palette, once per style.
      const fills = this.stateFillsFor(this.fillSpec());
      fills.container ??= moduleFillColors(this.levelModules().physical, moduleColor, DEFAULT_NODE_FILL, this.statePalette(moduleColor));
      return { rgba: fills.container, css: DEFAULT_NODE_FILL };
    }
    const spec = this.fillSpec();
    if (sg && (spec === undefined || isModuleFill(spec))) {
      const fill = this.resolvedFill(sg.physical);
      return { rgba: fill.nodeColors ?? null, css: fill.nodeFill };
    }
    return { rgba: null, css: typeof spec === "string" ? spec : DEFAULT_NODE_FILL };
  }

  /** Every redraw request may follow a position change: it moves the position version ({@link positionsVersion}). */
  protected override requestRedraw(): void {
    this.positionsVersion++;
    super.requestRedraw();
  }

  /**
   * Coalesce progressive worker frames into at most one repaint per animation frame — the engine's one
   * coalesced frame, shared with pan/zoom and node-drag input, so a frame that streams while the user
   * zooms or drags still cuts and renders once (#367). With a worker-streamed LOD tree the geometry is
   * already fresh (the worker wrote it before posting the frame), so the main thread only re-cuts;
   * otherwise {@link drawFrame} brings the LOD geometry up to the new positions before the cut — LOD tracks
   * the layout *as it converges*, not only once settled (it names the one drag that waits for the settle).
   *
   * State-network mode (#182) is also driven through here when the physical layout streams: the
   * callback re-derives the rosette from the just-streamed physical positions (O(physicalCount) sizing +
   * O(stateCount) placement) before the LOD/render step, so the state/both views track the physical
   * layout live instead of only once it settles.
   *
   * Protected, not private, so an engine-level per-frame guard can drive the streamed frame itself (the
   * transport's position copy, then this) from a subclass, without a cast — a real worker streams too
   * slowly and irregularly at guard scale to time frames by.
   */
  protected scheduleLayoutRepaint(): void {
    // Raised at message time (not in the rAF): a pan between a streamed frame and its coalesced
    // repaint must not label from a grid indexing the pre-stream positions (#212).
    this.labelSource.stale = true;
    this.streamPending = true;
    this.requestRedraw();
  }

  /**
   * The engine's coalesced frame (#367): everything that moved nodes since the last frame — a streamed
   * layout frame, drag moves, a transition or force-drag tick — is folded into the LOD geometry, then ONE
   * {@link rebuild} cuts and renders at the frame's transform (a pending pan/zoom transform is already set).
   */
  protected override drawFrame(): void {
    if (this.streamPending) {
      this.streamPending = false;
      this.dragReapply?.(); // hold the dragged nodes under the cursor over the worker's snapshot (#140, copy mode)
      if (this.activeView === "both" && this.stateData) this.syncBoth(); // the physical layout streamed a frame (#495)
      // The worker streams its own tree's geometry: main only re-cuts. A main-thread tree follows every node here:
      // through a drag's reheat as in a `force` drag (#565), else — the initial run, and the frame that shows the
      // nodes at rest — with a full geometry pass. Either covers a drag move still pending. A structural tree
      // turned on after a flat worker layout settled follows only the held nodes until that last frame: the worker
      // would stream it had LOD been on at the launch, so the main thread takes on no O(tree) pass per frame.
      if (this.reheating()) {
        if (!this.workerProvidesTree(this.lodKind())) this.moved = "all";
        this.applyMovedGeometry();
      } else {
        this.moved = null;
        if (!this.drawsWorkerTree()) this.recomputeLODGeometry();
      }
      // Fit-on-layout: reframe the camera to the layout's freshly-updated bounds BEFORE the rebuild, so
      // the LOD cut + render run once at the framed transform (no extra emit). Cleared on settle/gesture.
      if (this.fitOnLayout) this.fitViewToLayout("streaming");
    } else {
      // Every physical node may have moved (a container drag's reheat, a transition): the dots follow (#495). A held
      // set is state dots the drag placed itself.
      if (this.moved === "all" && this.activeView === "both" && this.stateData) this.syncBoth();
      this.applyMovedGeometry();
    }
    this.rebuild(); // also hands the spatial trees this repaint replaced back to the worker (#343)
  }

  /** Whether a drag's reheat of the settled layout is still streaming frames (#565): on the worker or the GPU, from
   *  the grab to the frame that shows the nodes at rest again. */
  private reheating(): boolean {
    return !this.layoutLive && this.layoutHandle?.streaming === true;
  }

  /**
   * A streaming layout delivered a frame. The worker posts one per message, so its repaints join the
   * engine's coalesced frame ({@link scheduleLayoutRepaint}, #367). The GPU transport (#352) calls this from
   * inside its own animation frame, after it harvested positions and at most once per frame (it throttles
   * repaints itself), so that frame is drawn right here ({@link flushFrame}) — together with any pending
   * pan/zoom or drag move, still one draw: the harvested positions reach the screen in this frame, not the
   * next, and the transport measures the repaint to size its throttle.
   */
  private onStreamedFrame(handle: WorkerLayoutHandle | undefined): void {
    this.scheduleLayoutRepaint();
    if (handle?.transport === "gpu") this.flushFrame();
  }

  /**
   * Reframe the camera on the layout's bounds ({@link fitTransformFor}) and re-seed the zoom gesture to
   * match. Called for a `layout({ fit: true })` run on the first paint and each streamed frame
   * (`"streaming"`), and once on the landed layout (`"settled"`, {@link releaseFit}), unless the view was
   * taken over first (a user gesture or node grab, or a `setTransform`). Sets the transform *state* only (no
   * render) — the caller's `rebuild()` renders once at the framed transform. Bounds come from
   * {@link layoutFitBox}: O(nodes) per streamed frame, and only while the fit is on.
   */
  private fitViewToLayout(phase: FitPhase): void {
    if (!this.graph || !this.backend()) return;
    const box = this.layoutFitBox(this.graph, phase);
    if (box) this.frameView(this.fitTransformFor(this.graph, box));
  }

  /**
   * The view that frames `box` (world units) for the fit: box centre → view centre, longest side → ~85% of
   * the view, padded by the drawn leaf radius so the outermost glyphs stay inside the frame — in world units
   * a world-sized glyph grows the box, a screen-sized one keeps that many pixels free around it. O(1) (the
   * radius is cached per style, {@link maxLeafRadius}).
   */
  private fitTransformFor(graph: NetworkGraph, box: FitBox): ViewTransform {
    const style = this.resolvedStyleCached(graph);
    return layoutFitTransform(box, this.width, this.height, this.maxLeafRadius(style), style.sizeMode === "screen");
  }

  /**
   * Move the camera for the fit: the transform *state* only (no render — the caller's repaint renders once
   * at `t`), with the zoom gesture re-seeded to it so an interaction never jumps. Not {@link setTransform}:
   * that is an explicit view, which takes the fit over; and the re-seed is not a gesture (#309).
   */
  private frameView(t: ViewTransform): void {
    const backend = this.backend();
    if (!backend) return;
    this.transform = t;
    backend.setTransform(t);
    this.syncZoomToView();
  }

  /** The largest leaf radius of `style` (resolved from the current style options), in its `sizeMode`'s
   *  units. A constant `nodeRadius` is its own maximum: O(1). Other per-node radii are scanned once per resolved
   *  style, O(nodes). */
  private maxLeafRadius(style: ResolvedNetworkStyle): number {
    const spec = this.styleOpts.nodeRadius ?? DEFAULT_NODE_RADIUS;
    if (typeof spec === "number") return Math.max(0, spec);
    let r = this.fitRadii.get(style);
    if (r === undefined) {
      r = 0;
      for (const v of style.nodeRadii) if (v > r) r = v;
      this.fitRadii.set(style, r);
    }
    return r;
  }

  /**
   * The layout's world-space bounding box `[minX, minY, maxX, maxY]` for {@link fitViewToLayout}: the box
   * of the live **leaf positions** ({@link layoutBox}) — tight whether LOD is on or off, and recomputed on
   * every streamed frame so it follows the layout as it grows. While `"streaming"` it drops a handful of
   * flung-out stragglers — or, for a streamed nested map, is the bound its final layout is known to lie in
   * ({@link fitBound}); `"settled"` it is always the exact box, so a small far component the stream left
   * just outside the frame is framed once the layout settles. O(nodes) per call with no typed-array
   * allocation; called only while a fit is on. Null if no position is finite.
   *
   * While streaming a spatial tree whose super-edge rows the worker cut at the fit of the tree's own positions
   * (#433), it frames that box instead (the frame header's `fitBox`): the cut is then the one the rows
   * were built for, even in shared mode, where the live positions are newer than the tree by the time it is
   * drawn. O(1), and the same box as the leaf positions' in copy mode.
   */
  private layoutFitBox(graph: NetworkGraph, phase: FitPhase): FitBox | null {
    if (phase === "streaming" && this.fitBound) return this.fitBound;
    const cutAt = phase === "streaming" && this.lodStreamed && this.lodTree === this.lodWorkerTree ? this.lodStreamed.header.fitBox : undefined;
    return cutAt ?? layoutBox(graph.positions, graph.nodeCount, { trimStragglers: phase === "streaming" });
  }

  /** Final reframe + release of the fit (once the layout has landed): fit once more to the layout's exact
   *  bounds, then stop following it so the view is the user's to pan/zoom (the gesture is already seeded to
   *  it). Skipped when the view was taken over first — a user gesture ({@link setInteracting}), a node grab
   *  or a `setTransform` — so it never undoes the user's view. After a fitted transition this is the view
   *  its camera already reached. */
  private releaseFit(): void {
    if (!this.fitOnLayout) return;
    this.fitViewToLayout("settled");
    this.fitOnLayout = false;
    this.fitCamera = null;
  }

  /**
   * The luma.gl Device from the live WebGL backend, or null on Canvas/SVG/SSR backends.
   * Used by `startGpuLayout` to decide whether the GPU path is available.
   */
  private gpuDevice(): import("@luma.gl/core").Device | null {
    const b = this.handle?.backend;
    return b instanceof WebGLBackend ? b.gpuDevice : null;
  }

  /** Stop a running worker layout or position transition (no-op if none). The last computed — or
   *  eased — positions are kept, and so is the camera: a `fit` ends with its layout, where it stopped
   *  (#427). A nested layout's transition stopped mid-ease leaves the nodes between
   *  two layouts, so its discs no longer hold: the modules (and their rings) fall back to their members'
   *  centroid + extent (#329). A spatial LOD tree, refit through the transition, is rebuilt where the
   *  nodes stopped (#343), and any tree's crowding (#426), held through it, is recomputed there.
   *
   *  In a state network it stops every view's layout (#495): no view goes on with a run on its own afterwards,
   *  and a drag then moves the nodes it holds, as after a plain network's stop. A view never laid out is still
   *  laid out when it is first shown. */
  stopLayout(): this {
    const running = this.transition?.running === true;
    const live = this.layoutLive || this.reheating();
    const interrupted = running && this.nestedDiscs !== null;
    this.haltLayout();
    // A state network's hidden view stops too (#495 review): its settled run is stopped, and a run a switch
    // interrupted no longer goes on when its view is back. Only a view never laid out still gets its first layout
    // on first show (it has no positions otherwise).
    this.stopParkedLayouts();
    if (interrupted) this.nestedDiscs = null;
    // The modules and rings redraw around where the members stopped; a spatial tree is rebuilt there, and
    // the crowding follows the nodes to where they stopped. A streamed run or reheat stopped mid-way held the
    // crowding (#426, #565): its tree — the worker's, or one the main thread refit per frame — gets it now, as at a settle.
    if (running) this.settleLODPositions();
    else if (live && this.lodTree) {
      this.recomputeLODGeometry(true);
      this.requestRedraw();
    }
    return this;
  }

  /** {@link stopLayout} without its repaint, for the callers that go on to set new state and rebuild. */
  private haltLayout(): void {
    this.layoutHandle?.stop();
    this.detachLayout();
  }

  /** Let go of the layout's handle without stopping it — a settled state-network layout parked by a view switch
   *  (#495) stays alive for a drag — and clear what belonged to its run. */
  private detachLayout(): void {
    this.layoutHandle = null;
    this.layoutLive = false;
    this.transition = null;
    // The fit lives exactly as long as its layout: a stopped one leaves the camera where it is, and nothing
    // after the stop — a late repaint request, the next frame — may reframe it.
    this.fitOnLayout = false;
    this.fitCamera = null;
    this.lodStreaming = false; // no worker run is in flight to stream the LOD tree any more
    this.lodRetired.length = 0; // their worker is gone: the buffers stay here, for the collector
    this.streamPending = false; // a streamed frame still waiting to draw belongs to the halted run…
    if (this.moved === null) this.withdrawRedraw(); // …and so does its redraw, unless a drag move waits too
  }

  /** Resolves when the current worker layout converges — or its position transition ends (#328) — or
   *  is stopped (immediately if none runs). */
  whenSettled(): Promise<void> {
    return this.layoutHandle?.settled ?? Promise.resolve();
  }

  /** Tear down the engine, cancelling any worker layout first. */
  override destroy(): void {
    this.haltLayout();
    this.stopParkedLayouts(); // a state network's other view's layout (#495)
    // Cancel a queued LOD build: with the worker stopped nothing streams a tree any more, and a destroyed
    // engine must not coarsen its graph (a React StrictMode re-mount destroys it within the call chain).
    this.lodFallbackScheduled = false;
    this.lodBuildDeferred = false;
    this.cancelModuleTreeJob(); // nor build its module tree (#428)
    super.destroy(); // base tears down the shared label overlay (#105 N7b, #223)
  }

  /**
   * Which tree currently drives LOD rendering: `"worker"` when the active tree is the one a layout
   * worker built and streams — the worker backend's, or the GPU layout's LOD worker's (#377) — so the main
   * thread does no coarsening or O(N) geometry pass,
   * `"modules"` when it's a module hierarchy (N6 / #104 — `data(graph, { modules })` or
   * `lod({ modules })`, #326), `"spatial"` when it's the spatial tree the main thread built over the
   * node positions (`source: "spatial"` or an edge-less graph, #343), `"main"` when it's the coarsening tree
   * built on the main thread (`force`/`positions` backends, the worker fallback, a GPU run whose LOD worker
   * failed, or LOD enabled after a streaming run), or
   * `"none"` when LOD is off or no geometry exists yet — including while a worker is about to stream
   * its tree and while a build `lod()` deferred to the end of the call chain is pending. Introspection
   * for debugging and tests; reading it never builds anything.
   */
  get lodSource(): "worker" | "modules" | "spatial" | "main" | "none" {
    if (!this.lodOptions || !this.lodTree || !this.lodHasGeometry) return "none";
    if (this.drawsWorkerTree()) return "worker";
    if (this.lodModules) return "modules";
    return this.lodSpatial ? "spatial" : "main";
  }

  /** LOD is on, no tree is ready yet, and nothing is drawn until one is: the WebGL lane draws nothing
   *  meanwhile ({@link syncLane}) — a worker is about to stream the tree, or {@link lod} deferred the
   *  build — and a vector backend draws nothing while that deferred build is pending, or while a worker
   *  builds the module tree the cut draws (#428) ({@link rebuild}).
   *  (A vector backend awaiting a streamed tree otherwise draws the full graph.) */
  private lodAwaitsTree(): boolean {
    return !!this.lodOptions && !this.lodReady() && (this.lodBuildDeferred || this.awaitsModuleTree() || !!this.backend()?.setInstancedLayer);
  }

  /**
   * What the last LOD declutter pass cost: the frontier glyphs it thinned, the distance tests and grid
   * cells it ran, and how many grid cells the engine's reused scratch holds. `null` until LOD with
   * declutter has drawn a frame. Introspection for debugging and tests: the per-frame guards read it
   * after each `setTransform` to assert the declutter's cost signature through the real trigger.
   */
  get declutterStats(): NetworkDeclutterStats | null {
    if (this.declutterGlyphs < 0) return null;
    const grid = this.declutterFrontierScratch.grid;
    // declutterFrontier hands a frontier of 0-1 glyphs straight back without a pass.
    const ran = this.declutterGlyphs > 1;
    return { glyphs: this.declutterGlyphs, probes: ran ? (grid.probes ?? 0) : 0, cells: ran ? (grid.cells ?? 0) : 0, scratchCells: grid.head.length };
  }

  /**
   * What the last super-edge gather on a spatial tree did (#343, `lod({ source: "spatial" })`): the kept
   * glyphs whose links the per-tree row memo answered (`hits`), the rows it rebuilt from the graph's edges
   * under a glyph (`misses`), and the edge incidences those rebuilds walked (`visits`); on a tree a layout
   * streamed with its worker-built rows (#433), the row entries — plus the kept leaves' own graph edges — it
   * read from them instead (`entries`): at the view the rows were built for, a repaint rebuilds nothing
   * (`misses: 0, visits: 0`); and the links it drew as graph edges between two kept leaves (`leafLinks`, #447),
   * which bypass the gather as the full-detail path draws them, with the CSR entries a separate walk read to list
   * them (`leafEntries`: 0 where the gather listed them), and the kept leaves' rows it built from their edges
   * (`leafRows`, #463: 0 on a held view, whose rows the memo answers). `null` until a spatial tree has drawn links.
   * Introspection for debugging and tests: a re-emit of an unchanged view reports `misses: 0, visits: 0`.
   */
  get superEdgeStats(): { hits: number; misses: number; visits: number; entries: number; leafLinks: number; leafEntries: number; leafRows: number } | null {
    if (!this.lazyGathered) return null;
    const sc = this.lazyScratch;
    return { hits: sc.hits, misses: sc.misses, visits: sc.visits, entries: sc.entries, leafLinks: this.leafLinksDrawn, leafEntries: this.leafLinksScratch.entries, leafRows: sc.leafRows };
  }

  /**
   * The holders of the node selection under LOD (#538): the modules a selected node is collapsed into, which
   * the cut rings faintly and keeps undimmed where it draws them. `builds` counts how often they were marked
   * (once per selection or tree change, never per frame), `holders` how many the last marking found.
   * Introspection for debugging and tests: a zoom sweep under an unchanged selection leaves `builds` as it was.
   */
  get holderStats(): { builds: number; holders: number } {
    return { builds: this.holders.builds, holders: this.holders.marked.length };
  }

  /**
   * Which position transport the active layout uses:
   * - `"gpu"` — running on the WebGL GPU path (the handle's `transport` field is `"gpu"`).
   * - `"shared"` — CPU worker, positions stream zero-copy via a `SharedArrayBuffer` (cross-origin isolated page).
   * - `"copy"` — CPU worker, positions are posted as per-frame snapshots (no COOP/COEP isolation, or
   *   the worker fell back to a synchronous solve).
   * - `"none"` — no layout active (`force`/`positions` backends, or before `layout()`).
   *
   * It reports the **live** transport (#297): a worker error that falls back to a synchronous solve turns
   * `"shared"` into `"copy"`, and a `backend: "gpu"` / `"auto"` layout that resolves to the worker (#351,
   * #375) reports the worker's transport. For a `"gpu"` / `"auto"` layout it resolves **asynchronously**:
   * it is `"copy"` until the device promise settles, then `"gpu"` or the fallback worker's
   * `"shared"`/`"copy"`. A GPU run whose programs compile in parallel first (#385) reads `"gpu"` while they
   * compile, and moves to the worker's transport if a link, the float-blend probe or the context then fails.
   * Read it after `await net.whenSettled()` for the value the run ended on. The environment's *capability* (independent of any run) is
   * {@link sharedMemoryAvailable}.
   */
  get layoutTransport(): "gpu" | "shared" | "copy" | "none" {
    if (!this.layoutHandle || this.layoutHandle.mainThread) return "none";
    if (this.layoutHandle.transport === "gpu") return "gpu";
    return this.layoutHandle.shared ? "shared" : "copy";
  }

  /**
   * Re-emit the instanced layers to the backend and repaint. A no-op until a graph is set and a
   * backend exposing the instanced lane is live — on non-WebGL backends this draws through the
   * PathContext seam instead (small-N / export, #100 N2.3). When LOD is active and settled, the
   * emitted layers are the cut frontier rather than the full graph.
   */
  private rebuild(): this {
    if (!this.graph) return this;
    // Every position-mutating repaint funnels through here (drag, settle, data/layout/view change;
    // streamed frames additionally mark at message time in scheduleLayoutRepaint) — so the no-LOD
    // label grid must not be trusted until rebuilt from the new coordinates (#212). Conservative
    // for style-only rebuilds (those are click-frequency, not per-frame): the next settled label
    // refresh rebuilds the grid once, O(nodeCount), never per frame.
    this.labelSource.stale = true;
    this.positionsVersion++;
    const backend = this.backend();
    if (!backend) return this;
    // "auto" mode's placeholder canvas (#201). The Scene branch below exists only because a vector
    // backend has no instanced lane, so at scale it tessellates + paints a full graph that the
    // WebGL backend landing moments later throws away — a 611k-edge graph blocked the main thread
    // for ~9.5 s per rebuild before showing anything. Withhold it and let the upgrade paint the
    // first frame; if WebGL never arrives, BaseEngine re-installs canvas and this rebuilds for real.
    if (!backend.setInstancedLayer && this.skipPlaceholderEmit(this.graph.nodeCount + this.graph.edgeCount)) {
      this.unregisterLanes();
      this.clearNetworkScene();
      // Nothing is drawn, so nothing is labelled — and `refreshLabels` would scan every node to
      // place labels over an empty canvas. `routeLabels` no-ops when labels are off (#223 seam).
      this.routeLabels([]);
      this.render();
      return this;
    }
    const style = this.resolvedStyleCached(this.graph);
    // A streamed spatial tree drawn from here on is held by the lane / Scene until the next rebuild (#343).
    if (this.lodStreamed && this.lodTree === this.lodWorkerTree) this.lodStreamedDrawn = true;

    if (backend.setInstancedLayer) {
      // WebGL: register the active instanced lane via BaseEngine's registry. Clear any Scene geometry
      // left from a previous non-WebGL backend so a backend switch doesn't double-draw.
      if (this.sceneActive) {
        this.registerNetworkScene(this.graph, style, false);
        this.sceneActive = false;
      }
      this.syncLane();
      // LOD on, a worker is meant to stream the tree (a worker run, a GPU layout, #377), no tree yet —
      // schedule the main-thread fallback build (it stands down if a run streams one).
      if (this.lodOptions && this.lodTreeFromWorker() && this.streamingTransport() !== "pending" && !this.lodReady()) {
        this.scheduleLODFallback();
      }
    } else {
      // SVG/Canvas: emit the glyphs through the PathContext seam as Scene layers, so the
      // existing pipeline renders them and toSVG() produces publication output. With LOD on they
      // draw the cut once a tree is ready (#138), else the full graph.
      this.unregisterLanes();
      if (this.lodAwaitsTree()) {
        // lod() deferred its build to the end of the call chain: that build draws the cut before the
        // next frame (or a worker layout that took over streams it), so the full graph would be
        // tessellated here only for a frame nobody sees. Draw nothing meanwhile, as the WebGL lane does.
        this.clearNetworkScene();
      } else {
        this.registerNetworkScene(this.graph, style, true);
        this.sceneActive = true;
      }
    }
    // Set labels BEFORE the render so a backend that bakes them into the frame (Canvas) draws the
    // current labels in this render rather than one rebuild behind.
    this.refreshLabels(); // the frontier just changed (data/layout/lod/backend) — re-place labels
    this.render();
    // The lane and the Scene now hold the current tree: the spatial worker trees it replaced go back (#343).
    this.releaseStreamedTrees();
    return this;
  }

  /**
   * Register the active instanced lane for the current backend/LOD state (LOD = dynamic, no-LOD =
   * static), or unregister on a vector backend. Replaces the old `this.lane` field + the
   * `setTransform`/`pick` overrides — BaseEngine now drives re-emit and pick-resolution. (#108-B)
   */
  private syncLane(): void {
    const backend = this.backend();
    if (!backend?.setInstancedLayer || !this.graph) { this.unregisterLanes(); return; }
    if (this.lodReady() && this.lodTree) {
      const tree = this.lodTree;
      const maxAgg = this.lodOptions!.maxAggregateRadius ?? Infinity;
      const strategy: SelectionStrategy = {
        select: () => this.computeFrontier(tree, this.resolvedStyleCached(this.graph!)),
        // The drawn glyphs first (they are drawn above the rings), then the module-boundary rings the frame
        // drew (#476), before any link: a ring hit is returned past every tree id, as `tree.size + ring`.
        pick: (x, y, t, visible) => {
          const g = pickFrontier(tree, visible, x, y, t, { screenSized: this.resolvedStyleCached(this.graph!).sizeMode === "screen", maxAggregateRadius: this.lodOptions!.maxAggregateRadius });
          if (g >= 0) return g;
          const ring = this.pickRing(tree, x, y, t);
          return ring >= 0 ? tree.size + ring : -1;
        },
        pickRegion: (rect, t, visible) => regionFrontier(tree, visible, rect, t), // marquee (#159): frontier centres in rect
      };
      const lane = new InstancedLane(strategy, (visible) => this.frontierLayers(tree, this.resolvedStyleCached(this.graph!), visible));
      this.lodLane = lane;
      this.registerInstancedLane(this.NET_LANE, {
        // LANE_LAYERS lists the state-network overlays although the frontier never emits them (pies are
        // not LOD-aware yet, #174), so switching LOD on drops the pie the no-LOD lane drew (#175).
        lane, layerNames: this.LANE_LAYERS, dynamic: true,
        resolve: (g) => (g >= tree.size ? this.ringHit(tree, g - tree.size) : { layer: this.NODE_LAYER, id: g, datum: this.lodDatum(tree, g) }),
        interactive: this.laneInteractive((g) => this.lodDatum(tree, g), (g) => leavesUnder(tree, g)),
        // Link picking (#141): frontierLayers sets `linkResolve` per emit (it has the super-edge ids/flows).
        gpuPick: this.pickLinksEnabled ? (id) => this.linkResolve?.(id) ?? null : undefined,
      });
      // Ring overlay reads the same radius the glyph draws at (frontierCircles): leaves/1-child uncapped,
      // aggregates capped at maxAggregateRadius — so the ring hugs the glyph exactly at any zoom.
      this.syncHighlightLane(lane, (g) => [tree.cx[g]!, tree.cy[g]!], (g) => (g < tree.leafCount || tree.count[g] === 1 ? tree.radius[g]! : Math.min(tree.radius[g]!, maxAgg)), true);
    } else if (!this.lodOptions) {
      this.lodLane = null;
      this.lodColumns.clear(); // the full-detail lane replaces the LOD one — drop its retained columns
      const graph = this.graph;
      const strategy: SelectionStrategy = {
        // No-LOD: the full graph is drawn directly by networkLayers and picked by pickNodes — both scan
        // the graph and ignore `visible` — so select returns the shared empty sentinel rather than
        // building (and retaining in lane.visible) an N-length all-indices array per register.
        select: () => EMPTY_VISIBLE,
        // A drawn node first; in the `both` view, then the container under it (#494), as `nodeCount + p`.
        pick: (x, y, t) => {
          const both = this.pickBoth(x, y, t);
          if (both !== null) return both;
          const resolved = this.resolvedStyleCached(graph);
          return pickNodes(graph.positions, resolved.nodeRadii, graph.nodeCount, x, y, t, resolved.sizeMode === "screen");
        },
        // Marquee (#159): node centres in rect; the both view's state nodes where they are drawn (#509).
        pickRegion: (rect, t) => {
          const both = this.bothStateNodes();
          return both ? regionBothNodes(both, graph.nodeCount, rect, t) : regionNodes(graph.positions, graph.nodeCount, rect, t);
        },
      };
      // No-LOD: instance i of every link layer is edge i (parallel emit), so the resolve is static; the
      // self-link loops (#505) pick from `edgeCount` on (their layers' pickBase), instance j = loop j.
      this.linkResolve = (i) => (i < graph.edgeCount ? this.noLodLinkHit(graph, i) : this.selfLoopHit(graph, i - graph.edgeCount));
      const leafDatum = this.leafDatumOf();
      const members = this.leafMembersOf();
      const lane = new InstancedLane(strategy, () => {
        const resolved = this.resolvedStyleCached(graph);
        const base = this.attachNoLodHighlight(this.flagPickableLinks(this.noLodLayers(graph, resolved), graph.edgeCount), this.noLodCache(graph, resolved));
        this.attachOffsetChanges(base);
        // State-network overlays (#171), build-once per emit: the `both`-view physical **container** discs
        // draw UNDER the nodes/links (backdrop), the physical-view **pie** wedges draw ON TOP (cover the disc).
        const container = this.containerLayer();
        const pie = this.pieInstancedLayer(graph, resolved, this.nodeBorderFractions(base));
        return [...(container ? [container] : []), ...base, ...(pie ? [pie] : [])];
      });
      this.registerInstancedLane(this.NET_LANE, {
        // Overlay layer names must be in layerNames so a view switch removes them (emit-set-change re-adds).
        lane, layerNames: this.LANE_LAYERS, dynamic: false,
        resolve: (i) => ({ layer: this.NODE_LAYER, id: i, datum: leafDatum(i) }),
        interactive: this.laneInteractive(leafDatum, members),
        gpuPick: this.pickLinksEnabled ? (id) => this.linkResolve?.(id) ?? null : undefined,
      });
      // No-LOD: the whole graph is drawn, so every selected/hovered node index is "visible" (source=null).
      this.syncHighlightLane(null, (i) => [graph.positions[2 * i]!, graph.positions[2 * i + 1]!], (i) => this.resolvedStyleCached(graph).nodeRadii[i]!, false, () => this.bothStateNodes()?.offsets ?? null);
    } else {
      // LOD on but no tree yet (worker streaming) — draw nothing, not pickable.
      this.unregisterLanes();
    }
  }

  /** Drop every retained Scene layer the vector path registers, in one pass. Unlike
   *  `registerNetworkScene(graph, style, false)` — which registers the same slots *empty* and
   *  therefore still pays O(nodeCount + edgeCount) for the id arrays and id→index maps — this is
   *  O(layers) plus one re-push of what is left: the right clear when the Scene must not cost anything
   *  at all (#201). */
  private clearNetworkScene(): void {
    // Only until the layers are drawn again (a tree landing, the WebGL upgrade): they keep their
    // selection, highlights and style overrides meanwhile (#428).
    this.removeLayers(this.SCENE_LAYERS, true);
    this.sceneActive = false;
    this.drawnRings = null; // nothing drawn, nothing to pick (#476)
  }

  /** Unregister both the node lane and its companion ring overlay (backend switch / no graph). */
  private unregisterLanes(): void {
    this.unregisterInstancedLane(this.NET_HL_LANE);
    this.unregisterInstancedLane(this.NET_LANE);
    this.lodLane = null;
    this.lodColumns.clear();
  }

  private lodDatum(tree: LODTree, g: number): NetworkHit {
    const aggregate = g >= tree.leafCount;
    const count = tree.count[g]!;
    // State network (#494): the cut is over the active view's graph — state nodes, or the physical view's.
    const level = !this.stateData ? undefined : this.activeView === "physical" ? "physical" : "state";
    if (tree.branch && tree.parent) return new ModuleTreeHit(tree.parent, tree.branch, g, aggregate, count, level);
    if (level === "physical") return aggregate ? { aggregate, count, level } : { aggregate, count, level, physical: g };
    // A structural cut over a graph with a hierarchy (#326) — the state view's included (#495): a leaf still
    // reports its own path.
    const h = this.hierarchy;
    if (h && !aggregate) return new LeafRecordHit(h.modules[h.recordOf[g]!]!, level);
    if (level === "state") return aggregate ? { aggregate, count, level } : STATE_LEAF_INFO;
    return { aggregate, count };
  }

  /** The module-boundary ring under host CSS px (x, y) the last frame drew for `tree` (#476): its index in
   *  {@link drawnRings}, or −1. O(rings drawn), allocation-free; no ring is tested when none was drawn. */
  private pickRing(tree: LODTree, x: number, y: number, t: ViewTransform): number {
    const rings = this.drawnRingsTree === tree ? this.drawnRings : null;
    return rings ? pickBoundaryRing(tree, rings, x, y, t) : -1;
  }

  /** The hit for ring `i` of {@link drawnRings} (#476): the hit its module gives collapsed (layer `nodes`, id
   *  `g`, the module's own datum), plus `open: true`. `members()` is attached by the caller. */
  private ringHit(tree: LODTree, i: number): HoverHit | null {
    const rings = this.drawnRings;
    if (!rings || this.drawnRingsTree !== tree || i >= rings.count) return null;
    const g = rings.ids[i]!;
    const count = tree.count[g]!;
    const aggregate = g >= tree.leafCount; // always: only an aggregate opens
    const datum: NetworkHit = tree.branch && tree.parent ? new OpenModuleTreeHit(tree.parent, tree.branch, g, aggregate, count) : { aggregate, count, open: true };
    return { layer: this.NODE_LAYER, id: g, datum };
  }

  /** The hit datum of leaf node `i` outside a module tree (the no-LOD lane): its own record path when
   *  the engine holds a hierarchy (#326), else a plain leaf. O(1) per hit — no tree is built. In a state
   *  network it names its level (#494): a state node, a physical node (its own id), or a `both`-view
   *  container (`stateCount + p`: an aggregate of its state nodes). */
  private leafDatumOf(): (i: number) => NetworkHit {
    const sg = this.stateData;
    const h = this.hierarchy;
    if (sg) {
      if (this.activeView === "physical") return (p) => ({ aggregate: false, count: 1, level: "physical", physical: p });
      // The state view holds the state modules as its hierarchy (#495): a state node reports its path.
      if (this.activeView === "state" && h) return (i) => new LeafRecordHit(h.modules[h.recordOf[i]!]!, "state");
      const S = sg.state.nodeCount;
      const { offsets } = sg.physicalToState;
      return (i) => (i < S ? STATE_LEAF_INFO : { aggregate: true, count: offsets[i - S + 1]! - offsets[i - S]!, level: "physical", physical: i - S });
    }
    if (!h) return () => ({ aggregate: false, count: 1 });
    const { modules, recordOf } = h;
    return (i) => new LeafRecordHit(modules[recordOf[i]!]!);
  }

  /** The members of a no-LOD hit id: the node itself, or a `both`-view container's state nodes (#494). */
  private leafMembersOf(): (i: number) => number[] {
    const sg = this.stateData;
    if (!sg || this.activeView !== "both") return (i) => [i];
    const S = sg.state.nodeCount;
    const { offsets, states } = sg.physicalToState;
    return (i) => (i < S ? [i] : Array.from(states.subarray(offsets[i - S]!, offsets[i - S + 1]!)));
  }

  /** The both view's state nodes as drawn (#509): their positions, their radii and, in screen mode, their px
   *  offsets. Null outside the both view. O(1). */
  private bothStateNodes(): BothStateNodes | null {
    const pack = this.activeView === "both" && this.stateData ? this.bothPack : null;
    const both = this.bothGraph;
    if (!pack || !both) return null;
    return { positions: both.positions, radii: pack.nodeRadii, offsets: pack.sizeMode === "screen" ? pack.offsets : null };
  }

  /** The both view's hit under host CSS px (x, y) (#494, #509): a state node as drawn, else its physical node as
   *  `stateCount + p`, else −1; null outside the both view. O(physical nodes + the state nodes of the physical
   *  nodes under the pointer) per pointer move ({@link pickBothNodes}). */
  private pickBoth(x: number, y: number, t: ViewTransform): number | null {
    const sg = this.stateData;
    const radii = this.containerRadii;
    const state = this.bothStateNodes();
    const pack = this.bothPack;
    if (!sg || !radii || !state || !pack) return null;
    const physical = { positions: sg.physical.positions, radii, count: sg.physicalCount };
    return pickBothNodes(state, physical, sg.physicalToState, sg.state.nodeCount, x, y, t, pack.sizeMode === "screen");
  }

  /**
   * Assemble the no-LOD full-graph layers (#179). On a **position-only** layout frame — the resolved
   * style object is identity-unchanged from the last full emit — rebuild ONLY the position-derived
   * endpoints/node-centres and reuse the cached style-derived attributes (colours/widths/radii/sizes),
   * so the colour/width scale accessors run O(edges) ONCE per style version, not per frame. On a full
   * change (`data`/`style`/`lod`) `resolvedStyleCached` hands back a fresh object, invalidating the
   * cache, and we run the full derivation (populating the cache for the next position frame).
   */
  private noLodLayers(graph: NetworkGraph, resolved: ResolvedNetworkStyle): InstancedLayer[] {
    return networkLayersFromCache(graph, resolved, this.noLodCache(graph, resolved));
  }

  /** Get-or-create the no-LOD cache (#179 style attrs + #214 highlight group columns) for the current
   *  (graph, resolved-style) version. First emit for a version computes it ONCE; position-only frames
   *  hit the valid branch (O(1)). A `data`/`style` change hands back a fresh `resolved` object,
   *  invalidating the cache — so the cached arrays are reference-stable exactly while they are valid. */
  private noLodCache(graph: NetworkGraph, resolved: ResolvedNetworkStyle): NoLodStyleCache {
    const cached = this.noLodStyleCacheVal;
    if (cached != null && this.noLodStyleCacheFor?.style === resolved && this.noLodStyleCacheFor?.graph === graph) return cached;
    const cache = noLodStyleCache(graph, resolved);
    this.noLodStyleCacheVal = cache;
    this.noLodStyleCacheFor = { style: resolved, graph };
    return cache;
  }

  /** Flag every link layer (lines/half-arrows; not node circles) into the GPU pick pass (#141) when link
   *  picking is on. A whole arrow's head is part of its instance (#542), so a head pixel picks its link.
   *  Mutates the freshly-built layers in place (they're per-emit, never shared). The self-link loops'
   *  layer (#505) picks from `edgeCount` on, so its ids decode apart from the edges'. */
  private flagPickableLinks(layers: InstancedLayer[], edgeCount: number): InstancedLayer[] {
    if (this.pickLinksEnabled)
      for (const l of layers)
        if (l.primitive === "lines" || l.primitive === "arrows" || l.primitive === "half-arrows") l.pickable = true;
        else if (l.primitive === "loops") {
          l.pickable = true;
          l.pickBase = edgeCount;
        }
    return layers;
  }

  /** Attach the shader-highlight columns (#162) to the **no-LOD** full-graph layers, in place — so a
   *  hover/selection restyle is a uniform / flag-buffer update, never a geometry rebuild. Instance order
   *  is the parallel emit: the `nodes` circles layer's instance `i` is node `i`; every link layer
   *  (`lines`, `arrows` — a directed `line` link, #542 — or `half-arrows`) instance `e` is graph edge `e`. The group columns (`groups` =
   *  node id / link source id; `groups2` = the link target, undirected incident hover) are
   *  position-independent, so they come from the {@link noLodCache} (#214) — the SAME array instances
   *  across position-only frames, letting the renderer skip their per-frame upload. `selected` follows
   *  the *selection* version instead: {@link noLodSelectedFor} caches it until the selection changes
   *  (#240), so position-only frames also skip its upload, while a selection change refreshes the GPU
   *  flags in place (via writeSelected) AND hands later emits the fresh arrays. */
  private attachNoLodHighlight(layers: InstancedLayer[], cache: NoLodStyleCache): InstancedLayer[] {
    let linkSelected: Uint8Array | undefined; // one build shared by all link layers
    for (const l of layers) {
      if (l.primitive === "circles") {
        // The only circles layer in the no-LOD path is `nodes` (no aggregate halos). Instance i = node i.
        l.circles.groups = cache.nodeGroups;
        l.circles.selected = this.noLodSelectedFor(this.NODE_LAYER);
        // `both` view (#494): a hovered container (id `stateCount + p`) keeps its state dots lit.
        const groups2 = this.bothGroups2();
        if (groups2) l.circles.groups2 = groups2;
      } else if (l.primitive === "loops") {
        // The self-link loops (#505): their groups (the loop's node) come with the layer; instance j = loop j.
        l.loops.selected = this.noLodSelectedFor(SELF_LOOP_LAYER);
      } else if (l.primitive === "lines" || l.primitive === "arrows" || l.primitive === "half-arrows") {
        // One set of columns per link: a whole arrow's head dims and lights with its shaft (#542).
        const link = l.primitive === "lines" ? l.lines : l.primitive === "arrows" ? l.arrows : l.halfArrows;
        link.groups = cache.groupSource;
        if (cache.groupTarget) link.groups2 = cache.groupTarget;
        link.selected = linkSelected ??= this.noLodSelectedFor("links");
      }
      // A "pie" layer (#171 physical view) is not part of the standard node/link set: its per-wedge groups
      // (physical node id) come from physicalPieInstances and its `selected` flags are attached where it
      // is built ({@link pieInstancedLayer}, #175).
    }
    return layers;
  }

  /** The `both` view's state-node `groups2` column: each state node's container id, `stateCount + p`
   *  (#494). Built once per state network; null outside the both view. */
  private bothGroups2(): Float32Array | null {
    const sg = this.stateData;
    if (this.activeView !== "both" || !sg) return null;
    const S = sg.state.nodeCount;
    return (this.bothNodeGroups2 ??= Float32Array.from(sg.stateToPhysical, (p) => S + p));
  }

  /** Resolve a picked link instance (#141) under LOD: instance i → super-edge `ids[i]` (the directed
   *  tree-node pair) + summed `flows[i]`. Returns a HoverHit with `layer: "links"`, or null if out of range. */
  private lodLinkHit(tree: LODTree, ids: ArrayLike<number>, flows: ArrayLike<number> | undefined, index: number): HoverHit | null {
    if (index < 0 || index >= ids.length) return null;
    const pair = ids[index]!;
    const source = Math.floor(pair / tree.size);
    const target = pair - source * tree.size;
    const datum: NetworkLinkHit = {
      source,
      target,
      aggregate: source >= tree.leafCount || target >= tree.leafCount,
      weight: flows?.[index] ?? 0,
    };
    return { layer: this.LINK_LAYER, id: pair, datum };
  }

  /** Resolve a picked self-link loop (#505) with LOD off: loop j reports its node's FIRST self-link as the
   *  link's id, with the summed weight of the node's self-links (the weight the loop is drawn with), since
   *  a node's duplicate self-links draw as that one loop. */
  private selfLoopHit(graph: NetworkGraph, j: number): HoverHit | null {
    const loops = this.noLodCache(graph, this.resolvedStyleCached(graph)).loops?.loops;
    if (!loops || j < 0 || j >= loops.count) return null;
    const node = loops.nodes[j] ?? 0;
    const datum: NetworkLinkHit = { source: node, target: node, aggregate: false, weight: loops.weights[j] ?? 0 };
    return { layer: this.LINK_LAYER, id: loops.edges[j] ?? 0, datum };
  }

  /** Resolve a picked link instance (#141) with LOD off: instance i is graph edge i directly. */
  private noLodLinkHit(graph: NetworkGraph, index: number): HoverHit | null {
    if (index < 0 || index >= graph.edgeCount) return null;
    const datum: NetworkLinkHit = {
      source: graph.source[index]!,
      target: graph.target[index]!,
      aggregate: false,
      weight: graph.weight[index]!,
    };
    return { layer: this.LINK_LAYER, id: index, datum };
  }

  /** Build the lane interaction block for the node layer (#105 N7c-2), or undefined when no
   *  `interactive()` opts are set (pick-only). `datumOf`/`members` are keyed by the node/aggregate id. */
  private laneInteractive(datumOf: (id: number) => NetworkHit, members: (id: number) => number[]): LaneInteractive<NetworkHit> | undefined {
    const opts = this.interactiveOpts;
    if (!opts) return undefined;
    return {
      layer: this.NODE_LAYER,
      options: opts,
      highlightLane: this.NET_HL_LANE,
      datumOf: (id) => datumOf(id as number),
      members: (id) => members(id as number),
    };
  }

  /**
   * Register (or drop) the companion ring overlay lane. Its `select` returns the highlighted node ids
   * currently visible — intersected with the source lane's frontier (LOD) or taken directly (no-LOD,
   * full graph drawn) — and short-circuits to empty when nothing is highlighted (O(1) per frame). Its
   * `emit` builds one transparent-fill ring circle per highlighted glyph; never itself pickable. With
   * nothing highlighted it emits the same layers empty (#478), so they keep their GL buffers between hovers,
   * except a layer with room for more than {@link HIGHLIGHT_IDLE_ROOM_MAX} circles, which it drops.
   */
  private syncHighlightLane(source: InstancedLane | null, centerOf: (g: number) => [number, number], radiusOf: (g: number) => number, lod: boolean, offsetsOf?: () => Float32Array | null): void {
    const room = this.hlRoom;
    if (!this.interactiveOpts) {
      this.unregisterInstancedLane(this.NET_HL_LANE);
      room.ring = room.boundary = 0;
      return;
    }
    const colors = resolveRingColors(this.interactiveOpts);
    const ringName = `${this.NET_HL_LANE}:ring`;
    const boundaryName = `${this.NET_HL_LANE}:boundary`;
    const sizeMode = this.resolvedStyleCached(this.graph!).sizeMode;
    // Nothing highlighted (#478): the same layers at count 0 (nothing drawn or written). Dropped, they were
    // re-created on the next hover (~9 GL buffers per change); kept, a hover updates them in place.
    const none = ringCircles(EMPTY_VISIBLE, centerOf, radiusOf, () => false, colors);
    // The both view's screen mode (#509): each ring sits on its state node as drawn, at its px offset. The idle ring
    // layer then carries an empty offset column, so a hover change writes the ring's offsets in place.
    const noneShifted: InstancedCirclesData = { ...none, offsets: EMPTY_OFFSETS };
    const shifted = (layers: InstancedLayer[]): InstancedLayer[] =>
      layers.map((l) => (l.name === ringName && l.primitive === "circles" ? { ...l, circles: noneShifted } : l));
    const idleRings: InstancedLayer = { name: ringName, primitive: "circles", sizeMode, circles: none };
    const idleBoundary: InstancedLayer = { name: boundaryName, primitive: "circles", sizeMode: "world", circles: none };
    const idle: InstancedLayer[] = [idleRings];
    const idleWithBoundary: InstancedLayer[] = [idleBoundary, idleRings];
    const idleBoundaryOnly: InstancedLayer[] = [idleBoundary];
    const idleNone: InstancedLayer[] = [];
    const strategy: SelectionStrategy = { select: () => this.highlightVisible(source, lod), pick: () => -1 };
    this.registerInstancedLane(this.NET_HL_LANE, {
      lane: new InstancedLane(strategy, (visible) => {
        const offsets = offsetsOf?.() ?? null;
        // Open modules (#476): a hovered or selected module the cut has expanded is highlighted on its
        // boundary ring, under the glyph rings. Both layers go out together whenever boundaries are on, drawn
        // or not (either may be empty), so neither a hover change nor a frame without rings drops one.
        const boundaries = lod && !!this.lodOptions?.moduleBoundary;
        const rings = lod && this.drawnRingsTree === this.lodTree ? this.drawnRings : null;
        if (visible.length === 0 && !(rings && this.hasHighlight(this.NODE_LAYER))) {
          // A layer with room past the bound (a large selection, cleared) is left out: the lane drops it and frees
          // its GL buffers. It comes back, sized to what it draws, with the next highlight.
          if (room.ring !== null && room.ring > HIGHLIGHT_IDLE_ROOM_MAX) room.ring = null;
          if (!boundaries) room.boundary = 0; // not emitted: absent, and created empty when boundaries come back
          else if (room.boundary !== null && room.boundary > HIGHLIGHT_IDLE_ROOM_MAX) room.boundary = null;
          const keepBoundary = boundaries && room.boundary !== null;
          if (room.ring === null) return keepBoundary ? idleBoundaryOnly : idleNone;
          const kept = keepBoundary ? idleWithBoundary : idle;
          return offsets ? shifted(kept) : kept;
        }
        const selected = this.selectedIds(this.NODE_LAYER);
        const remove = this.removeIds(this.NODE_LAYER); // subtract-marquee preview (#140) — ring these yellow
        // Selected vs hover-only colour: ancestor-aware under LOD, so an expanded selected aggregate's
        // children ring in the selection colour too (#162) — matching the kept-link/dim highlight.
        const isSel = lod && this.lodTree && selected?.size ? this.makeSelectedPredicate(this.lodTree, selected) : null;
        const selColored = (g: number): boolean => (isSel ? isSel(g) : !!selected?.has(g));
        const hovered = this.hoveredIds(this.NODE_LAYER);
        // A glyph ringed only because it holds a selected node (#538) takes the faint ring.
        const held = isSel && this.lodTree && selected ? this.holdersOf(this.lodTree, selected) : null;
        const faint = held ? (g: number): boolean => held[g] === 1 && !selColored(g) && !hovered?.has(g) : undefined;
        const ringed = ringCircles(visible, centerOf, radiusOf, selColored, colors, remove ? (g) => remove.has(g) : undefined, faint);
        const glyphRings: InstancedLayer = { name: ringName, primitive: "circles", sizeMode, circles: offsets ? { ...ringed, offsets: offsetsAt(visible, offsets) } : ringed };
        room.ring = roomAfter(glyphRings.circles.count, room.ring);
        if (!boundaries) {
          room.boundary = 0;
          return [glyphRings];
        }
        const lit = (g: number): boolean => !!selected?.has(g) || !!hovered?.has(g);
        const circles = rings ? boundaryHighlightCircles(rings, lit, (g) => (selColored(g) ? colors.select : colors.hover), this.transform.k) : none;
        room.boundary = roomAfter(circles.count, room.boundary);
        return [{ name: boundaryName, primitive: "circles", sizeMode: "world", circles }, glyphRings];
      }),
      layerNames: [boundaryName, ringName], dynamic: true,
      resolve: () => null,
    });
  }

  /** Highlighted node ids currently on screen: (selection ∪ hover) ∩ frontier (LOD, **ancestor-aware** —
   *  an expanded selected aggregate's children count, #162 — and with the glyphs that hold a selected node,
   *  #538) or taken directly (no-LOD). Returns the
   *  shared empty sentinel when nothing is highlighted, so the per-frame ring re-emit costs O(1) until
   *  the user selects/hovers something. */
  private highlightVisible(source: InstancedLane | null, lod: boolean): Uint32Array {
    if (!this.hasHighlight(this.NODE_LAYER)) return EMPTY_VISIBLE;
    const sel = this.selectedIds(this.NODE_LAYER);
    const hov = this.hoveredIds(this.NODE_LAYER);
    if (lod && source && this.lodTree) {
      const isSel = sel && sel.size ? this.makeSelectedPredicate(this.lodTree, sel) : null;
      const held = sel && sel.size ? this.holdersOf(this.lodTree, sel) : null;
      const vis = source.visible;
      const out: number[] = [];
      for (let i = 0; i < vis.length; i++) { const g = vis[i]!; if ((isSel && isSel(g)) || held?.[g] === 1 || hov?.has(g)) out.push(g); }
      return out.length ? Uint32Array.from(out) : EMPTY_VISIBLE;
    }
    const ids = new Set<number>();
    const add = this.containerIdsTo(ids);
    if (sel) for (const id of sel) add(id as number);
    if (hov) for (const id of hov) add(id as number);
    if (ids.size === 0) return EMPTY_VISIBLE;
    const n = this.graph!.nodeCount;
    const out: number[] = [];
    for (const id of ids) if (id >= 0 && id < n) out.push(id);
    return Uint32Array.from(out);
  }

  /** Adds a highlighted no-LOD id to `ids`: a `both`-view container (`stateCount + p`) as its state nodes,
   *  so their rings show (#494); any other id as itself. */
  private containerIdsTo(ids: Set<number>): (id: number) => void {
    const sg = this.activeView === "both" ? this.stateData : null;
    if (!sg) return (id) => void ids.add(id);
    const S = sg.state.nodeCount;
    const { offsets, states } = sg.physicalToState;
    return (id) => {
      if (id < S || id >= S + sg.physicalCount) ids.add(id);
      else for (let i = offsets[id - S]!; i < offsets[id - S + 1]!; i++) ids.add(states[i]!);
    };
  }

  /** The single hovered node id, or null — used to recolour that node's links (#162). Null during a
   *  multi-node marquee preview (which also writes `laneHilite`) and when the layer isn't hover-enabled. */
  private singleHoveredId(): number | null {
    if (!this.interactiveOpts?.hover) return null;
    const hov = this.hoveredIds(this.NODE_LAYER);
    if (!hov || hov.size !== 1) return null;
    return hov.values().next().value as number;
  }

  /** Opacity to fade non-highlighted glyphs to while hovering (#162), from `hover.others` — the hover
   *  analogue of `selection.others`, opt-in. Null when off or nothing is hovered. */
  private hoverDimOpacity(): number | null {
    if (this.singleHoveredId() == null) return null;
    const others = hoverParts(this.interactiveOpts?.hover).others;
    const op = others?.opacity;
    return op != null && op < 1 ? op : null;
  }

  /** The base lane's live shader-highlight uniforms (#162): the hovered group id, and the dim state from
   *  `selection.others` (a selection is active) OR `hoverDimOthers` (fade-on-hover). No geometry — these
   *  drive the vertex shader, so a hover is just a uniform change even on a full (LOD-off) draw. */
  private laneHighlightUniforms(): { hoverGroup: number; dimActive: boolean; dimOpacity: number } {
    const op = this.othersDim(this.NODE_LAYER) ?? this.hoverDimOpacity();
    return { hoverGroup: this.singleHoveredId() ?? -1, dimActive: op != null, dimOpacity: op ?? 1 };
  }

  /** Push the current highlight uniforms (and, when `selectedFor` is given, the refreshed per-instance
   *  `selected` flags) to the base lane's shader layers — no geometry rebuild. Does NOT render (callers do). */
  private pushLaneHighlight(selectedFor?: (layer: string) => Uint8Array | undefined): void {
    const backend = this.backend();
    if (!backend?.styleInstancedLayer) return;
    const u = this.laneHighlightUniforms();
    // An open module hovered by its ring (#476) keeps its drawn members undimmed: they are one run of the
    // frontier, passed by instance index (only the dim reads it — a highlighted node keeps its colour).
    const run = u.dimActive ? this.openHoverRun() : null;
    for (const layer of HL_LAYERS) {
      const hoverInstances: [number, number] | undefined = layer === "nodes" ? (run ?? NO_INSTANCES) : undefined;
      backend.styleInstancedLayer(layer, { hoverGroup: u.hoverGroup, hoverInstances, dimActive: u.dimActive, dimOpacity: u.dimOpacity, selected: selectedFor?.(layer) });
    }
  }

  /**
   * The frontier run `[lo, hi)` of the hovered module's drawn members when it is an **open** module, hovered
   * by its boundary ring (#476), else null. O(rings drawn) to tell it is open, then O(frontier · depth) for
   * the run — on a hover change, or a frame while such a hover dims (as the highlight lane's own scan is).
   */
  private openHoverRun(): [number, number] | null {
    const g = this.singleHoveredId();
    const tree = this.lodTree;
    const rings = this.drawnRings;
    const lane = this.lodLane;
    if (g == null || !tree || !rings || !lane || this.drawnRingsTree !== tree || g < tree.leafCount) return null;
    let ringed = false;
    for (let i = 0; i < rings.count && !ringed; i++) ringed = rings.ids[i] === g;
    if (!ringed) return null;
    const [lo, hi] = descendantRun(lane.visible, g, this.treeParent(tree), this.hoverRun);
    return hi > lo ? [lo, hi] : null;
  }

  /** Per-instance `selected` flags for a no-LOD base layer from the current selection (#162) — refreshed
   *  in place on a selection change instead of rebuilding geometry. `nodes`: node i selected; link layers:
   *  edge e's source (directed) / either endpoint (undirected) selected; `pie` (#175): wedge w's physical
   *  node selected (physical view only, else undefined). Cached per (graph, style,
   *  selection) version (#240): position-only frames get the SAME array instances back (the renderer
   *  skips their re-upload by reference identity); a selection change invalidates
   *  ({@link invalidateNoLodSelected}), so the next call builds FRESH arrays that do upload. */
  private noLodSelectedFor(layer: string): Uint8Array | undefined {
    const graph = this.graph;
    if (!graph) return undefined;
    const style = this.resolvedStyleCached(graph);
    const sel = this.selectedIds(this.NODE_LAYER);
    const key = this.noLodSelectedCacheFor;
    if (!key || key.graph !== graph || key.style !== style || key.selected !== sel) {
      this.invalidateNoLodSelected(); // data/style/selection version changed — flag lengths/semantics may differ
      this.noLodSelectedCacheFor = { style, graph, selected: sel };
    }
    if (layer === this.PIE_LAYER) {
      // Physical view only: the active graph is `sg.physical`, so a selected node id IS the physical id
      // the pie's wedges are grouped by. No pie layer ⇒ no flags (and nothing for writeSelected to hit).
      const wedges = this.activeView === "physical" ? this.pieWedges : null;
      if (!wedges) return undefined;
      if (this.noLodSelectedPie?.wedges === wedges) return this.noLodSelectedPie.flags;
      const flags = physicalPieSelected(wedges, sel?.size ? (p) => sel.has(p) : null);
      this.noLodSelectedPie = { wedges, flags };
      return flags;
    }
    // `both` view (#494): a selected container (`stateCount + p`) selects its state nodes, as an aggregate does.
    const sg = this.activeView === "both" ? this.stateData : null;
    const S = graph.nodeCount;
    const s2p = sg ? sg.stateToPhysical : null;
    const isSel = !sel || sel.size === 0 ? null : s2p ? (i: number) => sel.has(i) || sel.has(S + s2p[i]!) : (i: number) => sel.has(i);
    if (layer === this.CONTAINER_LAYER) {
      // A container is kept while it, or one of its state nodes, is selected (#315).
      if (!sg) return undefined;
      const kept = this.containerSelected;
      if (kept && kept.selected === sel) return kept.flags;
      const flags = new Uint8Array(sg.physicalCount);
      if (isSel) for (let s = 0; s < S; s++) if (isSel(s)) flags[sg.stateToPhysical[s]!] = 1;
      this.containerSelected = { selected: sel, flags };
      return flags;
    }
    if (layer === this.NODE_LAYER) {
      if (this.noLodSelectedNodes) return this.noLodSelectedNodes;
      const out = new Uint8Array(graph.nodeCount);
      if (isSel) for (let i = 0; i < graph.nodeCount; i++) out[i] = isSel(i) ? 1 : 0;
      this.noLodSelectedNodes = out;
      return out;
    }
    if (layer === SELF_LOOP_LAYER) {
      // The loops (#505) follow their edge's flag (a loop's node is its source): O(S) on a selection change.
      const loops = this.noLodCache(graph, style).loops?.loops;
      const links = loops ? this.noLodSelectedFor(this.LINK_LAYER) : undefined;
      if (!loops || !links) return undefined;
      return (this.noLodSelectedLoops ??= selfLoopSelected(loops, links));
    }
    if (this.noLodSelectedLinks) return this.noLodSelectedLinks;
    const out = new Uint8Array(graph.edgeCount);
    if (isSel) for (let e = 0; e < graph.edgeCount; e++) out[e] = isSel(graph.source[e]!) || (!style.directed && isSel(graph.target[e]!)) ? 1 : 0;
    this.noLodSelectedLinks = out;
    return out;
  }

  /** Drop the cached no-LOD `selected` flag columns (#240) — the selection they encode changed, so the
   *  next {@link noLodSelectedFor} builds fresh arrays (new references ⇒ the renderer uploads them). */
  private invalidateNoLodSelected(): void {
    this.noLodSelectedNodes = null;
    this.noLodSelectedLinks = null;
    this.noLodSelectedLoops = null;
    this.noLodSelectedPie = null;
    this.containerSelected = null;
    this.leafLinkSelected = null;
  }

  /** Shader-highlight columns for the emitted LOD super-edges (#162): `groups` = source tree-node,
   *  `groups2` = target (undirected incident hover only), `selected` = outgoing-from-a-selected-(sub)tree
   *  (ancestor-aware). Parallel to `ids` (shared by all link layers). */
  private linkHighlightColumns(ids: ArrayLike<number>, size: number, isSel: ((g: number) => boolean) | null, directed: boolean): { groups: Float32Array; groups2?: Float32Array; selected: Uint8Array } {
    const n = ids.length;
    const groups = new Float32Array(n);
    const groups2 = directed ? undefined : new Float32Array(n);
    const selected = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const pair = ids[k]!;
      const s = Math.floor(pair / size);
      const t = pair - s * size;
      groups[k] = s;
      if (groups2) groups2[k] = t;
      if (isSel) selected[k] = isSel(s) || (!directed && isSel(t)) ? 1 : 0;
    }
    return groups2 ? { groups, groups2, selected } : { groups, selected };
  }

  // ── Shader-highlight lane hooks (#162) — hover/selection restyle without a geometry rebuild ─────────
  /** Hover changed: the ring overlay (cheap) + the base-lane hover uniform. No base re-emit. */
  protected override onLaneHoverChanged(_layer: string): void {
    this.emitInstancedLane(this.NET_HL_LANE);
    this.pushLaneHighlight();
    this.render();
  }
  /** Selection changed: LOD re-emits the base (rebuilds the ancestor-aware `selected` flags for the
   *  current frontier, O(visible); {@link onInstancedLaneEmitted} re-applies uniforms); no-LOD refreshes
   *  the `selected` flag buffers in place — neither rebuilds the full geometry on a click. */
  protected override onLaneSelectionChanged(_layer: string): void {
    this.invalidateNoLodSelected(); // #240: the cached flag columns encode the OLD selection
    this.holders.stale = true; // #538: and so do the holders (a click toggles the set in place)
    if (this.lodReady() && this.lodTree) this.emitInstancedLane(this.NET_LANE);
    else this.pushLaneHighlight((layer) => this.noLodSelectedFor(layer));
    this.emitInstancedLane(this.NET_HL_LANE);
    this.render();
  }
  /** A fresh `setInstancedLayer` resets the highlight uniforms to their defaults — re-apply the live ones
   *  after any base-lane emit (per-frame LOD cut, selection re-emit, layout frame). Uniform-only, no render. */
  protected override onInstancedLaneEmitted(name: string): void {
    if (name === this.NET_LANE) this.pushLaneHighlight();
  }

  /** Ancestor-aware "is this frontier node selected" predicate over the LOD tree (#162) — a node counts
   *  if it OR any ancestor is in `sel`, so a selected module's expanding children stay highlighted while
   *  the selection set stays literal. Delegates to the pure {@link ancestorAwareSelected} (tested for the
   *  O(frontier·depth) bound), with parent pointers from {@link treeParent}. */
  private makeSelectedPredicate(tree: LODTree, sel: ReadonlySet<string | number>): (g: number) => boolean {
    return ancestorAwareSelected(this.treeParent(tree), (g) => sel.has(g));
  }

  /** Holder flags of `sel` on `tree` (#538): `flags[g] === 1` when a selected node is collapsed into tree node
   *  `g`. Marked by the pure {@link markHolders} in O(selected + holders) when the selection or the tree has
   *  changed since the last call, so the per-frame callers read one byte per frontier glyph. */
  private holdersOf(tree: LODTree, sel: ReadonlySet<string | number>): Uint8Array {
    const h = this.holders;
    if (h.stale || h.tree !== tree || h.sel !== sel) {
      if (h.flags.length < tree.size) {
        h.flags = new Uint8Array(tree.size);
        h.marked.length = 0;
      }
      markHolders(this.treeParent(tree), sel, h.flags, h.marked);
      h.tree = tree;
      h.sel = sel;
      h.stale = false;
      h.builds++;
    }
    return h.flags;
  }

  /** Parent-pointer array for the LOD tree: the tree's own `parent` (provided-module trees) or one
   *  derived once from the children CSR (coarsening/spatial trees), cached by tree identity. O(tree size)
   *  on first need under a selection; not per frame. */
  private treeParent(tree: LODTree): Int32Array {
    if (tree.parent) return tree.parent;
    if (this.derivedParentFor === tree && this.derivedParent) return this.derivedParent;
    const parent = new Int32Array(tree.size).fill(-1);
    for (let g = 0; g < tree.size; g++) {
      for (let p = tree.childOffset[g]!; p < tree.childOffset[g + 1]!; p++) parent[tree.children[p]!] = g;
    }
    this.derivedParentFor = tree;
    this.derivedParent = parent;
    return parent;
  }

  // ── Node-drag (#140) ──────────────────────────────────────────────────────────────────────────
  /** The node/aggregate under host CSS px (x,y) when `interactive({ draggable })` is set — gates the
   *  d3-zoom pan filter and the pointerdown grab (#140). A drawn glyph, or an open module by its boundary
   *  ring (#479): the ring hit carries the module's tree id and `members()`, as the collapsed glyph's does,
   *  so every drag path grabs the same leaves. A link hit (#141) returns null, so a drag starting there pans. */
  protected override pickDraggable(x: number, y: number): HoverHit | null {
    if (!this.interactiveOpts?.draggable || !this.graph) return null;
    const hit = this.pick(x, y);
    return hit && hit.layer === this.NODE_LAYER ? hit : null;
  }

  /**
   * {@link BaseEngine.pick}, plus the module-boundary rings on Canvas/SVG (#476). On WebGL the node lane
   * tests the rings itself, after the glyphs and before the links. On Canvas/SVG the retained Scene picks
   * the glyphs and links, and the rings (a decorative layer, never in a hit index) are tested here with the
   * same shared {@link pickBoundaryRing}, in the same order: a glyph wins, then a ring, then a link.
   */
  override pick(x: number, y: number, exact = true): HoverHit | null {
    const hit = super.pick(x, y, exact);
    if (hit?.layer === this.NODE_LAYER || this.backend()?.setInstancedLayer) return hit;
    const tree = this.lodTree;
    if (!tree || !this.lodOptions) return hit;
    const ring = this.pickRing(tree, x, y, this.transform);
    const ringHit = ring >= 0 ? this.ringHit(tree, ring) : null;
    if (!ringHit || !this.drawnRings) return hit;
    const g = this.drawnRings.ids[ring]!;
    ringHit.members = () => leavesUnder(tree, g);
    return ringHit;
  }

  /**
   * The members of a Scene node-layer glyph (#481). Under LOD the Canvas/SVG node layer's ids are tree ids,
   * so a glyph's members are the leaves under it ({@link leavesUnder}), as the WebGL lane's and a ring hit's
   * are: a drag of a collapsed module then holds its leaves, and `selection()` lists them. Lazy, as the base:
   * O(leaves under the glyph) per `members()` call, nothing per frame.
   */
  protected override sceneMembers(layer: string, id: string | number): (string | number)[] {
    const tree = this.lodTree;
    if (layer !== this.NODE_LAYER || !tree || !this.lodOptions || typeof id !== "number" || id >= tree.size) return super.sceneMembers(layer, id);
    return leavesUnder(tree, id);
  }

  /**
   * Begin dragging the grabbed node/aggregate (#140). Resolves the **held leaf set** — the whole
   * current selection if the grabbed glyph is part of it, else the grabbed glyph alone (an aggregate
   * expands to its subtree leaves; an unselected grab also *becomes* the single selection) — snapshots
   * their start positions, then holds them under the cursor while the layout reheats around them:
   *
   * - **force**: a main-thread {@link ForceLayout} pinned to the held set ticks in an rAF loop,
   *   reflowing neighbours; on release it re-cools for a short tail of ticks, then stops.
   * - **worker / gpu / auto**: the backend pins + reflows the rest (worker off-thread, gpu on the GPU) via
   *   {@link WorkerLayoutHandle.pin}; the main thread writes the held positions every move (zero-lag)
   *   and re-pins them over each streamed frame ({@link dragReapply}, copy mode). Released via
   *   {@link WorkerLayoutHandle.unpin}.
   * - **positions** (or a worker fallback with no live handle): no sim — the held set just translates.
   *
   * On a landed nested map (any of the reheating backends) none of those runs: {@link runDragLoop}
   * re-solves only the held node's module around it, on the main thread ({@link NestedDrag}).
   *
   * Each view of a state network drags its own layout (#495), as a plain network does: the physical view the
   * physical layout, the state view its own. In the both view a held container is its physical node, held in the
   * physical layout while that reheats around it, its state dots keeping their places in it; any other held
   * state dot moves inside its container, held within its disc ({@link placeDots}), the layout left alone.
   */
  protected override beginNodeDrag(hit: HoverHit, sx: number, sy: number): NodeDragSession | null {
    if (!this.graph || !this.interactiveOpts?.draggable) return null;
    const leaves = this.heldLeavesFor(hit);
    if (leaves.length === 0) return null;
    const sg = this.stateData;
    const containers = this.heldContainersFor(hit);
    const dots = sg && this.activeView === "both" ? this.freeDots(leaves, containers) : null;
    const graph = sg && dots ? sg.physical : this.graph;
    const held = dots ? containers : leaves;
    // A grab takes the view over, as a zoom/pan gesture does: the camera must hold still under the cursor,
    // so a fit stops following the layout (#427) — a fitted transition finished below keeps the view it has.
    this.fitOnLayout = false;
    // A running position transition (#328) would overwrite the held nodes every frame: finish it, so the
    // drag starts from the final layout. One still waiting for its target (a nested solve, on the worker
    // or the GPU) instead holds the grabbed nodes over its frames once it starts, and keeps them where
    // they are dropped. A streamed nested frame (a worker depth, a GPU harvest) re-holds them too.
    if (this.transition?.running) this.transition.finish();
    const pending = this.transition;
    this.stopDragLoop?.(); // a previous drag still re-cooling: this grab starts from where it is

    const grabbed = graph.positions;
    const start = new Float32Array(held.length * 2); // world positions at grab time
    for (let k = 0; k < held.length; k++) { const id = held[k]!; start[k * 2] = grabbed[id * 2]!; start[k * 2 + 1] = grabbed[id * 2 + 1]!; }
    const t0 = this.transform;
    const worldStartX = (sx - t0.x) / t0.k, worldStartY = (sy - t0.y) / t0.k;
    let dx = 0, dy = 0; // world-space cursor delta since grab

    const heldIds = Uint32Array.from(held);
    const heldPos = new Float32Array(held.length * 2); // interleaved held positions, for the worker pin message
    // The both view's free state nodes (#495), moved inside their physical nodes by the same cursor delta, from their
    // offsets at grab time (#509).
    const dotIds = dots ? Uint32Array.from(dots) : null;
    const dotOffsets = dotIds ? this.bothPack?.offsets : undefined;
    const dotStart = dotIds && dotOffsets ? Float32Array.from({ length: 2 * dotIds.length }, (_, i) => dotOffsets[2 * (dotIds[i >> 1] ?? 0) + (i & 1)] ?? 0) : null;
    const dotDrag = dotIds ? this.dotDragColumns(dotIds) : null;
    // Hold every grabbed leaf at (start + cursor delta), mirrored into `heldPos` for the worker pin. Reads
    // `graph.positions` per call, not once per drag: a GPU layout moved to a shared-memory worker mid-drag
    // swaps it for a view of the shared buffer (#311), and a shared-mode pin sends ids only.
    const applyHeld = (): void => {
      const pos = graph.positions;
      for (let k = 0; k < held.length; k++) {
        const id = held[k]!;
        const px = start[k * 2]! + dx, py = start[k * 2 + 1]! + dy;
        pos[id * 2] = px; pos[id * 2 + 1] = py;
        heldPos[k * 2] = px; heldPos[k * 2 + 1] = py;
      }
      if (dotIds && dotStart) this.placeDots(dotIds, dotStart, dx, dy, dotDrag);
    };
    // What moved: in the both view every dot of a held container ("all": they follow it), else the held set alone.
    const repaintHeld = (): void => {
      if (dotIds && held.length > 0) this.repaintDuringDrag();
      else this.repaintDuringDrag(dotIds ?? heldIds);
    };
    // The grab maps through the DRAWN view (`t0`: what the grab's hit was picked against); each move through
    // the view the next frame draws, so a pinch/scroll mid-drag — even one whose frame has not run yet (#367)
    // — keeps the held set under the cursor at the drawn view.
    const setDelta = (mx: number, my: number): void => {
      const t = this.latestTransform();
      dx = (mx - t.x) / t.k - worldStartX;
      dy = (my - t.y) / t.k - worldStartY;
    };

    // Each state-network view drags the layout it draws (#495); a both-view drag of state dots alone moves them
    // inside their containers and leaves the physical layout alone.
    const backend = dots && held.length === 0 ? "positions" : this.layoutOpts.backend;
    const handle = this.layoutHandle;

    // A settled nested map (any layout backend): re-solve the grabbed node's module around it, on the main
    // thread, and keep the map nested. A grab of the whole map (the root) translates it.
    const nested = backend !== "positions" ? this.nestedDragState(graph) : null;
    if (nested) {
      const drag = NestedDrag.start(nested.cache, nested.state.discs, graph.positions, held);
      if (drag) {
        const { state } = nested;
        return this.runDragLoop({
          sim: drag,
          frame: () => {
            // The module tree's own geometry moves with its subtrees; any other tree (a spatial or structural
            // cut) is refit along the leaves this tick moved.
            const tree = this.lodReady() && this.lodTree === state.tree ? this.lodTree : null;
            drag.tick(graph.positions, tree);
            if (tree) this.requestRedraw();
            else this.repaintDuringDrag(drag.movedLeaves);
          },
          release: (ticks) => drag.release(ticks),
          done: () => this.settleLODPositions(),
          alive: () => this.graph === graph && this.nestedDiscs === state,
          move: (mx, my) => { setDelta(mx, my); drag.setDelta(dx, dy); },
        });
      }
      return {
        move: (mx, my) => { setDelta(mx, my); applyHeld(); repaintHeld(); },
        end: () => this.settleLODPositions(),
      };
    }

    // force: the shared drag loop ticks the pinned sim + repaints, so neighbours follow; re-cools on release.
    if (backend === "force") {
      this.nestedDiscs = null; // the reheat re-lays every node out: a nested layout's discs no longer hold (#329)
      // The layout's own forces, module links included (#455): a module linked to the held set follows it.
      const sim = new ForceLayout(withModuleSprings(graph, this.flatModuleSprings()), this.layoutOpts.force);
      sim.setPinned(held);
      sim.hold(DRAG_HEAT); // reflow at the drag heat the worker / gpu backends use
      return this.runDragLoop({
        sim,
        frame: (holding) => {
          if (holding) applyHeld(); // hold under the cursor; once released, let the held set settle freely
          sim.tick();
          this.repaintDuringDrag();
        },
        release: (ticks) => { sim.setPinned(null); sim.cool(ticks, DRAG_HEAT); },
        // The drag frames refit a spatial tree (#343) and held every tree's crowding (#426) while the whole layout
        // reflowed; settle both once the nodes have come to rest, as a release does on the other backends.
        done: () => this.settleLODPositions(),
        alive: () => !!this.graph,
        move: setDelta,
      });
    }

    // worker / gpu: the layout backend reflows the rest (worker off-thread, gpu on the GPU) while the
    // main thread holds the grabbed set crisply. Both expose the same pin/unpin handle (#140, #183).
    if (layoutClass(backend) === "streaming" && handle) {
      applyHeld();
      handle.pin(heldIds, heldPos);
      this.dragReapply = applyHeld;
      repaintHeld(); // only the held set moved; streamed frames repaint in full (#211)
      return {
        move: (mx, my) => { setDelta(mx, my); applyHeld(); handle.pin(heldIds, heldPos); repaintHeld(); },
        end: () => {
          handle.unpin();
          this.dragReapply = null;
          if (pending === this.transition) pending?.keep(heldIds);
          if (!this.reheating()) this.settleLODPositions(); // else the re-cool's last frame settles them (#565)
        },
      };
    }

    // positions / no live worker: translate the held set under the cursor, no reheat.
    return {
      move: (mx, my) => { setDelta(mx, my); applyHeld(); repaintHeld(); },
      end: () => this.settleLODPositions(),
    };
  }

  /**
   * The nested layout a drag re-solves in place, when the current positions are a landed nested map of the
   * current module tree. Its discs are recorded only once the solve has landed (every `layout()` and `data()`
   * drops them), so a grab while the solve still runs finds none and is held over its frames instead. A grab
   * while a landed map still eases in — a transition's ease, or a followed warm stream's tail (#454) — has
   * finished that ease first ({@link beginNodeDrag}), so the positions are the landed map's.
   */
  private nestedDragState(graph: NetworkGraph): { state: NonNullable<Network["nestedDiscs"]>; cache: NestedDragCache } | null {
    const state = this.nestedDiscs;
    // The laid-out tree must be the current one — and already built: a grab never builds one (#428).
    if (!state || !this.moduleTreeBuilt() || state.tree !== this.moduleTree()) return null;
    const { tree } = state;
    const parent = tree.parent;
    if (!parent || tree.leafCount !== graph.nodeCount) return null;
    state.drag ??= new NestedDragCache({ ...tree, parent }, state.size);
    return { state, cache: state.drag };
  }

  /**
   * The drag loop both main-thread drags run (#140): the `force` backend's pinned {@link ForceLayout} and a
   * nested map's re-solve ({@link NestedDrag}). Each animation frame runs `frame` — one tick at the drag
   * heat, and its repaint request — and draws it; the release calls `release` with the re-cool budget
   * ({@link DRAG_COOL_FRAMES} ticks from `DRAG_HEAT`, on the sim's own cooling schedule), and the loop stops
   * once the sim has converged or the budget is spent, then calls `done`. A newer grab, or `alive()` turning
   * false (the engine destroyed, the layout replaced), stops it at once.
   */
  private runDragLoop(opts: {
    sim: { readonly converged: boolean };
    frame: (holding: boolean) => void;
    release: (ticks: number) => void;
    done: () => void;
    alive: () => boolean;
    move: (mx: number, my: number) => void;
  }): NodeDragSession {
    const { sim, frame, release, done, alive } = opts;
    // A frame id is rAF's number, or the timeout fallback's handle (a `Timeout` under Node), which only `clearTimeout` takes.
    const rafFn: (cb: FrameRequestCallback) => number | ReturnType<typeof setTimeout> =
      typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb) => setTimeout(() => cb(0), 16);
    const cafNumber: (id: number) => void = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id) => clearTimeout(id);
    const cafFn = (id: number | ReturnType<typeof setTimeout>): void => (typeof id === "number" ? cafNumber(id) : clearTimeout(id));
    let raf: number | ReturnType<typeof setTimeout> = 0;
    let cool = -1; // -1 while held; ≥0 counts down the re-cool tail after release
    const stop = (): void => {
      if (raf) cafFn(raf);
      raf = 0;
      if (this.stopDragLoop === stop) this.stopDragLoop = null;
    };
    const step = (): void => {
      raf = 0;
      if (this.stopDragLoop !== stop) return;
      if (!alive() || !this.backend()) { stop(); return; } // engine destroyed / backend gone / layout replaced
      frame(cool < 0);
      this.flushFrame(); // this tick runs inside an animation frame: draw it here (with any pending zoom), not a frame late
      if (cool >= 0 && (--cool <= 0 || sim.converged)) {
        stop(); // re-cooled (or the budget's ticks spent)
        done();
        return;
      }
      raf = rafFn(step);
    };
    this.stopDragLoop?.();
    this.stopDragLoop = stop;
    raf = rafFn(step);
    return {
      move: opts.move,
      end: () => {
        cool = Network.DRAG_COOL_FRAMES;
        release(cool);
        if (!raf && this.stopDragLoop === stop) raf = rafFn(step);
      },
    };
  }

  /** The leaf node ids a grabbed hit drags (#140): the whole selection if the grab is part of it,
   *  else the grabbed glyph's own leaves (an aggregate → its subtree; an unselected grab also becomes
   *  the single selection, so a subsequent drag of it moves it alone). */
  /** The physical nodes whose containers a drag of `hit` holds (#494): the grabbed `both`-view container, or
   *  every container in the selection the grab belongs to. Empty outside the both view. */
  private heldContainersFor(hit: HoverHit): number[] {
    const sg = this.stateData;
    if (!sg || this.activeView !== "both") return [];
    const S = sg.state.nodeCount;
    const isContainer = (id: number): boolean => id >= S && id < S + sg.physicalCount;
    const id = hit.id as number;
    const selected = this.selectedIds(this.NODE_LAYER);
    if (selected?.has(id)) return [...selected].map(Number).filter(isContainer).map((c) => c - S);
    return isContainer(id) ? [id - S] : [];
  }

  /** The held state dots of a both-view drag (#495) that no held container carries: they move in their containers. */
  private freeDots(leaves: readonly number[], containers: readonly number[]): number[] {
    const sg = this.stateData;
    if (!sg || containers.length === 0) return [...leaves];
    const carried = new Set(containers);
    return leaves.filter((s) => !carried.has(sg.stateToPhysical[s]!));
  }

  /**
   * The offset columns a screen-mode drag of both-view state nodes rewrites in place (#509): the held state nodes'
   * instance runs, and their links (every link with a held end) with their runs. Null in world mode, where the
   * offsets are baked into the positions (D4). O(links) once per grab, never per move.
   */
  private dotDragColumns(ids: Uint32Array): DotDragColumns | null {
    const both = this.bothGraph;
    if (!both || this.bothPack?.sizeMode !== "screen") return null;
    const held = new Uint8Array(both.nodeCount);
    for (const s of ids) held[s] = 1;
    const links: number[] = [];
    for (let e = 0; e < both.edgeCount; e++) if (held[both.source[e] ?? 0] || held[both.target[e] ?? 0]) links.push(e);
    const sorted = Uint32Array.from(ids).sort();
    const linkIds = Uint32Array.from(links);
    return { nodeRuns: instanceRuns(sorted), links: linkIds, linkRuns: instanceRuns(linkIds) };
  }

  /**
   * Move both-view state nodes to their grab-time offsets plus the cursor delta (`dx`, `dy` world units; px at the
   * zoom in screen mode), clamped inside their physical node less their own radius, in size units, and keep each
   * there as its offset in the packing (#495, #509): O(state nodes moved) per move, plus O(their links) in screen
   * mode. World mode also writes the positions (D4). Screen mode rewrites the offset columns in place, which the
   * renderer holds by reference, and names the changed ranges for the next emit ({@link pendingOffsetChanges}), so a
   * move uploads the held state nodes' and their links' offsets, not the columns.
   */
  private placeDots(ids: Uint32Array, start: Float32Array, dx: number, dy: number, columns: DotDragColumns | null): void {
    const sg = this.stateData;
    const both = this.bothGraph;
    const pack = this.bothPack;
    const radii = this.containerRadii;
    if (!sg || !both || !pack || !radii) return;
    const screen = pack.sizeMode === "screen";
    const scale = screen ? this.latestTransform().k : 1;
    const places = pack.offsets;
    const dots = pack.nodeRadii;
    const phys = sg.physical.positions;
    const pos = both.positions;
    for (let k = 0; k < ids.length; k++) {
      const s = ids[k] ?? 0;
      const p = sg.stateToPhysical[s] ?? 0;
      let ox = (start[2 * k] ?? 0) + dx * scale, oy = (start[2 * k + 1] ?? 0) + dy * scale;
      const room = Math.max(0, (radii[p] ?? 0) - (dots[s] ?? 0));
      const d = Math.hypot(ox, oy);
      if (d > room) {
        const f = d > 0 ? room / d : 0;
        ox *= f;
        oy *= f;
      }
      places[2 * s] = ox;
      places[2 * s + 1] = oy;
      if (screen) continue;
      pos[2 * s] = (phys[2 * p] ?? 0) + ox;
      pos[2 * s + 1] = (phys[2 * p + 1] ?? 0) + oy;
    }
    if (!columns) return;
    const ends = this.noLodStyleCacheVal?.ends;
    if (ends) {
      const { sourceOffsets, targetOffsets } = ends;
      for (const e of columns.links) {
        const a = 2 * (both.source[e] ?? 0), b = 2 * (both.target[e] ?? 0);
        sourceOffsets[2 * e] = places[a] ?? 0;
        sourceOffsets[2 * e + 1] = places[a + 1] ?? 0;
        targetOffsets[2 * e] = places[b] ?? 0;
        targetOffsets[2 * e + 1] = places[b + 1] ?? 0;
      }
    }
    this.pendingOffsetChanges = { nodes: columns.nodeRuns, links: columns.linkRuns };
  }

  /** Hand the next no-LOD emit the offset ranges a state node drag rewrote in place (#509), once: on the node
   *  circles and on every link layer that carries end offsets (the `loops` layer carries its own, #505). O(layers). */
  private attachOffsetChanges(layers: InstancedLayer[]): void {
    const changes = this.pendingOffsetChanges;
    if (!changes) return;
    this.pendingOffsetChanges = null;
    for (const l of layers) {
      if (l.primitive === "circles" && l.name === this.NODE_LAYER && l.circles.offsets) l.circles.offsetsChanged = changes.nodes;
      else if (l.primitive === "lines" && l.lines.sourceOffsets) l.lines.endOffsetsChanged = changes.links;
      else if (l.primitive === "arrows" && l.arrows.sourceOffsets) l.arrows.endOffsetsChanged = changes.links;
      else if (l.primitive === "half-arrows" && l.halfArrows.sourceOffsets) l.halfArrows.endOffsetsChanged = changes.links;
    }
  }

  private heldLeavesFor(hit: HoverHit): number[] {
    const id = hit.id as number;
    const selected = this.selectedIds(this.NODE_LAYER);
    if (selected?.has(id)) {
      const leaves = new Set<number>(); // union of every selected entry's leaves
      for (const h of this.selection()) if (h.layer === this.NODE_LAYER) for (const m of h.members?.() ?? [h.id]) leaves.add(m as number);
      return [...leaves];
    }
    if (this.interactiveOpts?.selectable) this.select(this.NODE_LAYER, [id]); // unselected grab → single selection
    return (hit.members?.() ?? [id]) as number[];
  }

  /**
   * Nodes moved — repaint them in the engine's next coalesced frame (#367). The per-frame paint shared by
   * every drag backend (#140) and the position transition (#328). A drag move is a continuous pointer
   * interaction that can fire several times per frame, so a move only records what moved: O(1). The frame
   * folds it into the LOD geometry once ({@link applyMovedGeometry}) and cuts + renders once, with any
   * pending zoom or streamed layout frame. `held` = only these leaves moved (the same session's array on
   * every move); omitted = every node may have moved.
   */
  private repaintDuringDrag(held?: Uint32Array): void {
    this.moved = held && (this.moved === null || this.moved === held) ? held : "all";
    this.requestRedraw();
  }

  /**
   * Fold the nodes moved since the last frame ({@link repaintDuringDrag}) into the LOD geometry, once per
   * frame. It must never run O(tree size) work for a drag (#211):
   *
   * - **Worker-streamed tree**: skipped entirely — the worker owns the geometry.
   * - **A held set** (positions / worker / gpu drag moves — only the held leaves moved since the last
   *   pass): incremental {@link updateLODPositionsForLeaves} along the held leaves' ancestor chains,
   *   O(held · depth). Extents widen conservatively; {@link settleLODPositions} makes them exact on
   *   release.
   * - **`"all"`** (the `force` drag's rAF tick, a worker or GPU drag's streamed reheat frame ({@link reheating},
   *   #565) of a tree no worker provides ({@link workerProvidesTree}), a transition frame — *every* free node
   *   moved): one full
   *   {@link computeLODPositions} pass — O(tree size), matching the tick's own O(nodes + edges).
   *
   * Style-derived geometry (`radius`/`weight`/`border`/`color`) is position-independent, so no
   * drag frame recomputes it (the old full `recomputeLODGeometry` re-ran it — with its O(tree)
   * HCL colour aggregation — on every move). The tree-build fallback stays for a drag that starts
   * before any geometry pass ran.
   *
   * A **spatial** tree (#343) is refit like any other here, not rebuilt: a rebuild re-sorts every node and
   * re-aggregates the style (O(nodes) + O(tree) colour work per frame). Its extents grow while members
   * leave their cells, so the frontier can widen for the length of the gesture; {@link settleLODPositions}
   * (drag release, the `force` drag's cool-down tail), a streamed reheat's last frame ({@link drawFrame}) and a
   * transition's settle rebuild it once.
   *
   * The crowding (#426, {@link LODTree.clearZoom}) is held too — it is an O(tree) pass, like the style — so
   * the aggregates the view opened stay open through the gesture; the same settle recomputes it where the
   * nodes came to rest.
   */
  private applyMovedGeometry(): void {
    const moved = this.moved;
    this.moved = null;
    const graph = this.graph;
    if (!moved || !graph || this.drawsWorkerTree()) return;
    const tree = this.lodReady() ? this.lodTree : null;
    if (!tree) this.recomputeLODGeometry(); // no tree/geometry yet — build once (no-op when LOD is off)
    else if (moved !== "all") updateLODPositionsForLeaves(tree, graph.positions, moved, this.treeParent(tree));
    else computeLODPositions(tree, graph.positions, this.lodDiscs(tree), this.lodBounds); // a spatial tree too: rebuilt on settle (#343)
  }

  /** One exact position-geometry pass when a drag releases (#211), replacing the drag's grow-only
   *  conservative extents with exact ones (a full {@link computeLODPositions} — O(tree size), once
   *  per release, click-frequency), and when a stopped transition drops the nested discs (#329).
   *  Skipped on a worker-streamed tree (the worker owns it — its next frame is exact) and when LOD has
   *  no main-thread geometry. A drag whose release leaves a reheat streaming does not call it: the frame that
   *  shows the nodes at rest runs the full pass (#565). */
  private settleLODPositions(): void {
    if (this.drawsWorkerTree() || !this.lodReady() || !this.lodTree || !this.graph) return;
    // A spatial tree is rebuilt (#343): the moved nodes may have left their cells. Either way the crowding
    // (#426), held through the gesture, is recomputed where the nodes came to rest.
    if (this.lodSpatial) this.recomputeLODGeometry();
    else {
      computeLODPositions(this.lodTree, this.graph.positions, this.lodDiscs(this.lodTree), this.lodBounds);
      this.updateLODCrowding(this.lodTree);
    }
    this.moved = null; // the exact pass covers a drag move still waiting for its frame
    this.requestRedraw();
    this.flushFrame(); // draw now — and only once, if that frame (or a zoom) was pending
  }

  /** The nested layout's discs when they laid out `tree` (#329): its position passes place the modules on them. */
  private lodDiscs(tree: LODTree): BoundaryDiscs | undefined {
    return this.nestedDiscs?.tree === tree ? this.nestedDiscs.discs : undefined;
  }

  /** Whether the LOD cut can run (enabled, tree built, geometry computed at least once). */
  private lodReady(): boolean {
    return !!(this.lodOptions && this.lodHasGeometry && this.lodTree);
  }

  /**
   * Cut the LOD frontier at the live transform, then declutter it. The single per-frame visible-set
   * computation shared by the WebGL instanced lane (the {@link InstancedLane}'s select; see
   * {@link syncLane}) and the vector retained-Scene path ({@link registerLODScene}, #138) — so the
   * two backends draw the byte-identical aggregate map and can't drift. Cost ∝ the visible frontier,
   * not the graph size.
   */
  private computeFrontier(tree: LODTree, style: ResolvedNetworkStyle): Uint32Array {
    const opts = this.lodOptions!;
    this.syncLODView(style); // a spatial stream builds its next trees' super-edge rows for this cut (#433)
    // Cross-fade (#133): when a band is set, give the cut a reusable scratch (indexed by tree-node id) to
    // write per-node alpha into. The cut only writes frontier nodes; downstream readers only read those,
    // so no per-frame reset is needed. Off ⇒ null, and the cut takes its zero-cost hard-threshold path.
    const fadeBand = opts.crossFade && opts.crossFade > 0 ? opts.crossFade : 0;
    if (fadeBand > 0) {
      if (!this.fadeScratch || this.fadeScratch.length < tree.size) this.fadeScratch = new Float32Array(tree.size);
      this.fadeAlpha = this.fadeScratch;
    } else {
      this.fadeAlpha = null;
    }
    // Module boundaries (#329): the cut also collects the expanded modules in view. After a nested layout
    // their geometry is their discs already ({@link lodDiscs}); the rings are drawn at the discs' radii.
    const bnd = this.cutBoundaries;
    bnd.count = 0;
    bnd.radius = this.lodDiscs(tree)?.r;
    let frontier = cut(tree, this.transform, this.width, this.height, {
      expandPx: opts.expandPx,
      spacing: this.lodSpacing(), // every glyph counts as `declutterSpacing` times its size, so declutter keeps what this opens (#561)
      screenSized: style.sizeMode === "screen",
      maxAggregateRadius: opts.maxAggregateRadius,
      fadeBand,
      fadeAlpha: this.fadeAlpha ?? undefined,
      boundaries: opts.moduleBoundary ? bnd : undefined,
      // A spatial tree's lazy super-edges (#343) need the culled roots too: the cut's covers.
      recordCulled: tree.leafOrder !== undefined && !tree.superEdgeOffset,
    }, this.cutScratch); // #213: reused per frame — the walk allocates nothing steady-state
    this.cutFrontier = frontier;
    if (opts.declutter !== false) {
      this.declutterGlyphs = frontier.length;
      frontier = declutterFrontier(tree, frontier, this.transform, this.width, this.height, {
        screenSized: style.sizeMode === "screen",
        k: this.transform.k,
        maxAggregateRadius: opts.maxAggregateRadius,
        spacing: opts.declutterSpacing,
        // Cross-fade (#133): transitioning glyphs are exempt, so a fading parent never culls its fading-in children.
        fadeAlpha: this.fadeAlpha ?? undefined,
      }, this.declutterFrontierScratch); // #213: reused per frame, distinct from the cut's buffers
    }
    return frontier;
  }

  /**
   * The resolved module-boundary ring style (#329) for `tree` at the live zoom, or null when
   * `moduleBoundary` is off. `color: "fill"` (#471) points the rings at what the collapsed modules are
   * filled with — the tree's own per-node `color` under per-node fills (no copy), else the constant
   * aggregate fill — and a `width` accessor at {@link boundaryWidthsOf}'s memoised table, so the per-frame
   * ring build only looks either up.
   */
  private boundaryStyle(style: ResolvedNetworkStyle, tree: LODTree): ModuleBoundaryResolved | null {
    const mb = this.lodOptions?.moduleBoundary;
    if (!mb) return null;
    const fill = mb.color === "fill";
    const treeFill = fill && !!style.nodeColors; // what frontierCircles fills the glyphs from (`useTreeColor`)
    const resolved: ModuleBoundaryResolved = {
      width: typeof mb.width === "number" ? mb.width : 1,
      widths: typeof mb.width === "function" ? this.boundaryWidthsOf(tree, style, mb.width) : null,
      color: fill ? (this.lodOptions?.aggregateFill ?? style.nodeFill) : (mb.color ?? "#3a3f52"),
      colors: treeFill ? tree.color : null,
      opacity: mb.opacity ?? 0.5,
      screen: style.sizeMode === "screen",
      k: this.transform.k,
    };
    if (fill && !treeFill) resolved.leafColor = style.nodeFill; // a one-leaf module is drawn as its leaf
    return resolved;
  }

  /**
   * The per-module ring widths of a `moduleBoundary.width` accessor (#471) — {@link boundaryModuleWidths},
   * built on first use and memoised per (accessor, style, tree), so its O(modules × depth) calls are paid on
   * a `lod()` / `style()` call or a new tree, never per frame. Null for a tree that is not a module tree
   * (no paths): every ring then takes the constant default.
   */
  private boundaryWidthsOf(tree: LODTree, style: ResolvedNetworkStyle, widthOf: (path: readonly number[]) => number | undefined): Float32Array | null {
    const memo = this.boundaryWidths;
    if (memo && memo.widthOf === widthOf && memo.style === style && memo.tree === tree) return memo.widths;
    const widths = boundaryModuleWidths(tree, widthOf, 1);
    this.boundaryWidths = { widthOf, style, tree, widths };
    return widths;
  }

  /** The expanded modules module links anchor at (#329) — the cut's collection when both
   *  `moduleBoundary` and `crossLevelEdges` are on (superEdges ignores it without module links). */
  private anchorBoundaries(): CutBoundaries | undefined {
    const opts = this.lodOptions;
    return opts?.moduleBoundary && opts.crossLevelEdges ? this.cutBoundaries : undefined;
  }

  /**
   * The super-edges among `frontier` — the glyphs the last {@link computeFrontier} kept — for both emit
   * paths (the WebGL lane and the retained Scene). From the tree's super-edge CSR ({@link superEdges},
   * #210: zero O(tree.size) work per zoom frame), or, on a spatial tree (#343), which carries no CSR,
   * gathered by {@link lazySuperEdges} with the cut's covers and the per-tree row memo: from the super-edge
   * rows a streaming layout built with the tree off the main thread (#433: O(the kept glyphs' rows) at the
   * view they were built for), else from the graph's edges through the leaf runs — O(Σ degree of the kept
   * glyphs' nodes) when the cut changed a row's covers — and O(row length) on a held view.
   */
  /**
   * The frame's super-edges. Where the tree's leaves are the graph's nodes, the links between two kept leaves
   * are not gathered (#447): they are the graph edges, drawn as the full-detail path draws them. `combine`
   * (the Canvas/SVG Scene) appends them to the result as copies of that path's cached columns
   * ({@link withLeafLinks}); the WebGL lane draws them with the full-detail link layer itself instead
   * ({@link leafLinkLayers}) and takes the gathered links alone.
   */
  private frontierSuperEdges(tree: LODTree, frontier: Uint32Array, style: ResolvedNetworkStyle, combine = true): SuperEdgesData {
    const opts = this.lodOptions;
    const edgeStyle: SuperEdgeStyleResolved = {
      linkStyle: style.linkStyle,
      directed: style.directed,
      widthOf: style.linkWidthOf,
      colorOf: style.linkColorOf,
      bend: style.linkBend,
      arrowSize: style.arrowSize,
      maxAggregateRadius: opts?.maxAggregateRadius,
      crossLevelEdges: opts?.crossLevelEdges,
      anchor: this.anchorBoundaries(),
      fadeAlpha: this.fadeAlpha ?? undefined,
      leafLinks: false,
    };
    const view = visibleWorldRect(this.transform, this.width, this.height);
    const graph = this.graph;
    // The gathers keep the links that touch an aggregate (#447), where the tree's leaves are the graph's nodes.
    const leaves = graph !== null && graph.nodeCount === tree.leafCount ? graph : null;
    edgeStyle.leafLinks = leaves !== null;
    let gathered: SuperEdgesData;
    let listed = false;
    if (tree.leafOrder && !tree.superEdgeOffset && leaves) {
      const sc = this.cutScratch;
      const covers = { drawn: this.cutFrontier, kept: frontier, culled: sc.culled.subarray(0, sc.culledCount), split: sc.split.subarray(0, sc.splitCount) };
      this.lazyGathered = true;
      // The gather lists the links between two kept leaves as it reads their rows (#447): no second walk.
      gathered = lazySuperEdges(tree, covers, edgeStyle, view, leaves.csr, this.incidenceOf(leaves, style.directed), this.lazyScratch, this.sourceEdgesOf(leaves));
      listed = true;
    } else {
      gathered = superEdges(tree, frontier, edgeStyle, view, this.superEdgesScratch);
    }
    this.leafLinksDrawn = leaves ? this.listLeafLinks(leaves, frontier, listed) : 0;
    this.leafKeptBy = !leaves ? null : listed ? "lazy" : "csr";
    if (!leaves || !combine) return gathered;
    return withLeafLinks(tree, leaves, this.leafLinksDrawn, this.noLodCache(leaves, style), gathered, this.fadeAlpha ?? undefined, this.leafLinksScratch);
  }

  /**
   * The links between two kept leaves of this cut (#447), into `leafLinksScratch.edges[0..m)` in edge order
   * (the order the full-detail path draws them in, so overlapping links stack as they do with LOD off); returns
   * `m`. After a lazy gather (`listed`) they are its listing, sorted ({@link sortLeafLinks}); after the CSR gather,
   * which gathers pairs, not edges, a walk of the kept leaves' rows ({@link leafLinkEdges}). Either way O(Σ degree
   * of the kept leaves) plus the sort, never O(edges).
   */
  private listLeafLinks(graph: NetworkGraph, frontier: Uint32Array, listed: boolean): number {
    const sc = this.leafLinksScratch;
    if (listed) {
      sc.entries = 0; // read with the gather's rows
      return this.sortLeafLinks(this.lazyScratch.leafEdges, this.lazyScratch.leafLinks, graph.edgeCount);
    }
    return leafLinkEdges(graph, frontier, this.sourceEdgesOf(graph), sc);
  }

  /** Sort a listing of leaf links into edge order (#447): radix passes, O(m + 4096) each. */
  private sortLeafLinks(list: Uint32Array, m: number, edgeCount: number): number {
    return sortEdgeIds(list, m, edgeCount, this.leafLinksScratch);
  }

  /** Each CSR entry's edge id at its source's entry (#447, {@link incidenceSourceEdges}): 8 B per edge, once per graph. */
  private sourceEdgesOf(graph: NetworkGraph): Uint32Array {
    let entries = this.leafEdgeEntries;
    if (!entries || entries.graph !== graph) {
      entries = { graph, ids: incidenceSourceEdges(graph.csr, graph) };
      this.leafEdgeEntries = entries;
    }
    return entries.ids;
  }

  /** The graph's per-incidence weights (and directions, for directed links) the lazy gather sums (#343),
   *  built once per graph + direction: 0-10 B per edge (nothing extra for an unweighted undirected graph). */
  private incidenceOf(graph: NetworkGraph, directed: boolean): LeafIncidence {
    const inc = this.leafIncidence;
    if (inc && inc.graph === graph && inc.directed === directed) return inc;
    const built = buildLeafIncidence(graph, directed);
    this.leafIncidence = built;
    return built;
  }

  /**
   * The self-link loops of this cut's kept leaves (#505), as their own {@link SelfLoopCache} (the full-detail
   * cache's style, this frame's centres and ends); null for a graph without self-links. Call after
   * {@link frontierSuperEdges}, whose gather stamped the kept leaves. O(min(S, frontier)) to list them, then
   * O(m) for the m drawn, plus the degree of each whose angle is stale (positions moved since it was solved: never on
   * a zoom frame); a frame that changes none of their values uploads nothing, the centres included (the loop lane
   * uploads them only as a new array, which `StableColumns` hands out only for changed values).
   */
  private lodLoopSubsetFor(tree: LODTree, graph: NetworkGraph, style: ResolvedNetworkStyle, frontier: Uint32Array, linkSelected: Uint8Array | undefined): SelfLoopCache | null {
    const c = this.noLodCache(graph, style).loops;
    if (!c) return (this.lodLoopsDrawn = null);
    const n = graph.nodeCount;
    const lazy = this.lazyScratch;
    const csr = this.leafLinksScratch;
    const gen = csr.gen;
    const isKept = this.leafKeptBy === "lazy" ? (v: number) => keptByLastGather(lazy, v) : this.leafKeptBy === "csr" ? (v: number) => csr.kept[v] === gen : null;
    const m = keptLeafLoops(c.loops, n, frontier, isKept, this.keptLoops);
    const frame = { cx: tree.cx, cy: tree.cy, fade: this.fadeAlpha, linkSelected, nodeOffsets: style.nodeOffsets, positionsVersion: this.positionsVersion };
    return (this.lodLoopsDrawn = selfLoopSubset(c, graph, m, frame, this.lodColumns, this.keptLoops));
  }

  /** The hit for loop `j` of the last LOD frame (#505): its node's first self-link, with the summed weight. */
  private lodLoopHit(j: number): HoverHit | null {
    const loops = this.lodLoopsDrawn?.loops;
    if (!loops || j < 0 || j >= loops.count) return null;
    const node = loops.nodes[j] ?? 0;
    const datum: NetworkLinkHit = { source: node, target: node, aggregate: false, weight: loops.weights[j] ?? 0 };
    return { layer: this.LINK_LAYER, id: loops.edges[j] ?? 0, datum };
  }

  /**
   * The links between two kept leaves (#447), drawn as the full-detail path draws them: by **edge id** from
   * that path's cached per-edge style columns ({@link noLodCache}: widths, colours, radii, bends, highlight
   * groups — the same arrays, so the GPU packs them into its resident tables once per style), for the edges
   * whose two ends are kept leaves of this cut, as the frame's gather listed them ({@link listLeafLinks}: in the
   * same read of the kept leaves' rows, then sorted into edge order). Per frame, per shown link: its edge id (4 B), its ends at the leaves' drawn
   * centres (16 B) and, in a cross-fade band, its fade (4 B; a link's alpha follows its least-visible end, as a
   * gathered one's does) — each handed back unchanged when its values are ({@link StableColumns.float32Into}),
   * so a frame that moves and re-cuts nothing uploads nothing. A selection change rebuilds the per-edge
   * `selected` flags once (ancestor-aware, as every LOD glyph's). Emitted on every frame while links draw,
   * an empty list included (it draws nothing), so the GPU builds the tables and sizes its per-instance lanes
   * for every edge once, when the lane registers, and never creates a GPU object while the view or the layout
   * changes. Memory: 8 B per edge for the entry map (once per graph), 1 B per edge for the flags, and
   * 2 × 20-24 B per shown link of columns, reused.
   */
  private leafLinkLayers(
    tree: LODTree,
    graph: NetworkGraph,
    style: ResolvedNetworkStyle,
    sel: ReadonlySet<string | number> | undefined,
    isSel: ((g: number) => boolean) | null,
    pick: true | undefined,
  ): InstancedLayer | null {
    const cache = this.noLodCache(graph, style);
    if (cache.kind === "no-links") return null;
    const E = graph.edgeCount;
    const src = graph.source;
    const tgt = graph.target;
    // Listed with the frame's gather ({@link listLeafLinks}), in edge order.
    const m = this.leafLinksDrawn;
    const list = this.leafLinksScratch.edges;
    const memo = this.lodColumns;
    const index = memo.float32Into("leaf-links.index", m, (out) => {
      for (let i = 0; i < m; i++) out[i] = list[i] ?? 0;
    });
    const cx = tree.cx;
    const cy = tree.cy;
    const sources = memo.float32Into("leaf-links.sources", 2 * m, (out) => {
      for (let i = 0; i < m; i++) {
        const a = src[list[i] ?? 0] ?? 0;
        out[2 * i] = cx[a] ?? 0;
        out[2 * i + 1] = cy[a] ?? 0;
      }
    });
    const targets = memo.float32Into("leaf-links.targets", 2 * m, (out) => {
      for (let i = 0; i < m; i++) {
        const b = tgt[list[i] ?? 0] ?? 0;
        out[2 * i] = cx[b] ?? 0;
        out[2 * i + 1] = cy[b] ?? 0;
      }
    });
    const fa = this.fadeAlpha;
    const fade = fa
      ? memo.float32Into("leaf-links.fade", m, (out) => {
          for (let i = 0; i < m; i++) {
            const e = list[i] ?? 0;
            out[i] = Math.min(fa[src[e] ?? 0] ?? 1, fa[tgt[e] ?? 0] ?? 1);
          }
        })
      : undefined;
    // Ancestor-aware, as every LOD glyph's: a link is selected with its source's leaf (directed) or either end.
    let selected: Uint8Array | undefined;
    if (isSel) {
      const key = this.leafLinkSelected;
      if (key && key.graph === graph && key.tree === tree && key.sel === sel && key.directed === style.directed) selected = key.flags;
      else {
        const n = graph.nodeCount;
        const leafSel = new Uint8Array(n);
        for (let v = 0; v < n; v++) leafSel[v] = isSel(v) ? 1 : 0;
        const directed = style.directed;
        const flags = new Uint8Array(E);
        for (let e = 0; e < E; e++) flags[e] = leafSel[src[e] ?? 0] || (!directed && leafSel[tgt[e] ?? 0]) ? 1 : 0;
        this.leafLinkSelected = { graph, tree, sel, directed, flags };
        selected = flags;
      }
    }
    const inst = { index, tableCount: E, sources, targets, fade, count: m, groups: cache.groupSource, groups2: cache.groupTarget, selected };
    const sizeMode = style.sizeMode;
    const ha = cache.halfArrows;
    if (cache.kind === "half-arrows" && ha) {
      const halfArrows: InstancedHalfArrowsData = { ...inst, radii: ha.radii, widths: ha.widths, bends: ha.bends, colors: ha.colors };
      return { name: "leaf-links", primitive: "half-arrows", pickable: pick, pickBase: 0, halfArrows, sizeMode };
    }
    const ln = cache.lines;
    if (!ln) return null;
    const lines: LineBatch = { ...inst, widths: ln.widths, colors: ln.colors };
    if (ln.bends) {
      lines.bends = ln.bends;
      lines.samples = ln.samples;
    }
    // A directed line is a whole arrow (#542): the per-edge target radii, indexed by edge as every column here is
    // (the cache's array, so the same one each frame).
    if (ln.radii && ln.arrowSize !== undefined) {
      lines.radii = ln.radii;
      lines.arrowSize = ln.arrowSize;
    }
    return lineBatchLayer("leaf-links", lines, sizeMode, pick, 0);
  }

  /**
   * Build the instanced layers for a given LOD frontier (the index-compacted visible set). The emit
   * body the {@link InstancedLane} (see {@link syncLane}) feeds the cut's visible set into, shared
   * with the vector retained-Scene path ({@link registerLODScene}). Cost ∝ the visible frontier, not
   * the graph size.
   */
  private frontierLayers(tree: LODTree, style: ResolvedNetworkStyle, frontier: Uint32Array): InstancedLayer[] {
    const opts = this.lodOptions!;
    const layers: InstancedLayer[] = [];
    this.linkResolve = null; // no super-edges drawn this emit ⇒ nothing to link-pick (until set below)
    // Selection/hover highlight (#162) is applied in the SHADER from per-instance columns (below) + lane
    // uniforms (see onInstancedLaneEmitted) — NO per-instance CPU colour pass here, so a hover/selection
    // restyle never rebuilds this geometry. Bake only the `selected` flag (ancestor-aware, so an expanded
    // selected aggregate's children count) + the group ids the shader matches against the hovered id.
    const sel = this.selectedIds(this.NODE_LAYER);
    const isSel = sel && sel.size ? this.makeSelectedPredicate(tree, sel) : null;
    // Super-edges first (drawn under the nodes), among the visible frontier only. Skipped whole when
    // the style draws no links (#157: linkStyle "none" / a constant linkWidth 0 / an edgeless graph) —
    // the gather, the highlight columns and the GPU upload are all avoided, not hidden.
    const graph = this.graph;
    if (opts.superEdges !== false && graph && drawsLinks(graph, style)) {
      // One super-edge path for both structural and module trees: gathered from the flow-weighted
      // super-edge CSR and rendered per linkStyle — fused half-arrows, or bent/straight lines +
      // (directed) arrowheads, the same glyph the non-LOD path uses. A node keeps edges to on-frontier
      // or off-screen neighbours (the same visible rect the cut uses); both half-arrow and line
      // arrowheads honour sizeMode in-shader (the tip sets back to the node boundary in either space).
      // Links between two kept leaves (#447) are drawn by edge id from the full-detail link columns
      // ({@link leafLinkLayers}); the gathered links touch an aggregate and pick after them (ids offset by the edge count).
      const leafGraph = graph.nodeCount === tree.leafCount ? graph : null;
      const leafBase = leafGraph ? leafGraph.edgeCount : 0;
      const { halfArrows, lines, ids, flows } = this.frontierSuperEdges(tree, frontier, style, leafGraph === null);
      // #162: attach the shader-highlight columns — group = link source id (matched against the hovered
      // id → recolour that node's outgoing links), group2 = target for undirected incident hover, selected
      // = outgoing-from-a-selected-(sub)tree flag. The shader recolours/dims from these; no CPU colour
      // pass. Half-arrows OR lines is present (linkStyle picks one); a directed line carries its head (#542).
      const lh = this.linkHighlightColumns(ids, tree.size, isSel, style.directed);
      // Unchanged style columns go out as the SAME arrays as last frame, so the GPU layers' identity
      // skip drops their re-upload: a held view, a pan within the cut, or a streamed frame that moved
      // nothing on screen uploads only the endpoints. One compare pass per column (O(drawn edges)).
      const memo = this.lodColumns;
      const groups = memo.float32("links.groups", lh.groups);
      const groups2 = lh.groups2 && memo.float32("links.groups2", lh.groups2);
      const selected = memo.uint8("links.selected", lh.selected);
      for (const d of [halfArrows, lines]) {
        if (!d) continue;
        d.groups = groups;
        d.selected = selected;
        if (groups2) d.groups2 = groups2;
      }
      if (halfArrows) {
        halfArrows.radii = memo.float32("half-arrows.radii", halfArrows.radii);
        halfArrows.widths = memo.float32("half-arrows.widths", halfArrows.widths);
        halfArrows.bends = memo.float32("half-arrows.bends", halfArrows.bends);
        halfArrows.colors = memo.uint8("half-arrows.colors", halfArrows.colors);
      }
      if (lines) {
        lines.widths = memo.float32("lines.widths", lines.widths);
        lines.colors = memo.uint8("lines.colors", lines.colors);
        if (lines.bends) lines.bends = memo.float32("lines.bends", lines.bends);
        if (lines.radii) lines.radii = memo.float32("lines.radii", lines.radii);
      }
      const pick = this.pickLinksEnabled || undefined; // flag link layers into the GPU pick pass (#141)
      const leaf = leafGraph ? this.leafLinkLayers(tree, leafGraph, style, sel, isSel, pick) : null;
      if (leaf) layers.push(leaf);
      // Emitted even when empty: the gathered links touch an aggregate (#447), so a cut of kept leaves, or a view
      // with nothing on it, gathers none. An empty layer updates in place at count 0 and keeps its GPU buffers;
      // dropped, it would be destroyed there and rebuilt (9 buffers) on the next frame that gathers one.
      if (halfArrows) layers.push({ name: "links", primitive: "half-arrows", pickable: pick, pickBase: leafBase, halfArrows, sizeMode: style.sizeMode });
      if (lines) layers.push(lineBatchLayer("links", lines, style.sizeMode, pick, leafBase));
      // #505: the self-link loops of the kept leaves (none for a graph without self-links; aggregates draw none),
      // above the links, picked past the gathered links (instance j = the frame's loop j).
      const loopBase = leafBase + ids.length;
      const loops = leafGraph ? this.lodLoopSubsetFor(tree, leafGraph, style, frontier, isSel ? this.leafLinkSelected?.flags : undefined) : null;
      if (loops) layers.push(...selfLoopLayers(loops, pick, loopBase));
      // Link picking (#141): instance i (gl_InstanceID) of every emitted link layer is super-edge i, so
      // one resolve maps the decoded id → its directed tree-node pair (ids[i]) + summed flow (flows[i]).
      // A leaf link's id is its edge (below `leafBase`): the same hit LOD off returns for it (#447).
      if (this.pickLinksEnabled) {
        this.linkResolve = leafGraph
          ? (i) => (i < leafBase ? this.noLodLinkHit(leafGraph, i) : i < loopBase ? this.lodLinkHit(tree, ids, flows, i - leafBase) : this.lodLoopHit(i - loopBase))
          : (i) => this.lodLinkHit(tree, ids, flows, i);
      }
    }
    // Module-boundary rings (#329): one per expanded module the cut collected, above every link layer and
    // under the nodes (#471), so a dense module's links never paint over its boundary. World-sized circles
    // (the boundary is a world region); a screen-mode ring width is px at this zoom.
    // They are also what a pointer picks an open module by, and where its highlight goes (#476): retained as drawn.
    const boundaryStyle = this.boundaryStyle(style, tree);
    this.drawnRings = null;
    if (boundaryStyle) {
      const rings = boundaryRings(tree, this.cutBoundaries, boundaryStyle, visibleWorldRect(this.transform, this.width, this.height));
      // Emitted even when empty (#483): a view with no open module in it (every module collapsed, or nothing in view)
      // has no ring. An empty layer updates in place at count 0 and keeps its GPU buffers; dropped, it would be
      // destroyed there and rebuilt on the next frame with a ring, as the halos were before #482. Nothing to pick then.
      layers.push({ name: "module-boundaries", primitive: "circles", circles: rings, sizeMode: "world" });
      if (rings.count > 0) {
        this.drawnRings = rings;
        this.drawnRingsTree = tree;
      }
    }
    // Aggregate-outline affordance: a halo ring behind collapsed-module glyphs (not leaves), under the
    // nodes, so a module reads as expandable. WebGL/LOD-only (the vector full-graph draw has no aggregates).
    const outline = aggregateOutlineOf(opts);
    if (outline) {
      const halos = frontierHalos(tree, frontier, {
        ...outline,
        maxAggregateRadius: opts.maxAggregateRadius,
        fadeAlpha: this.fadeAlpha ?? undefined,
      });
      // Emitted even when empty (#482): a frontier of leaves only (every module in view open, or nothing in view) has
      // no halo. An empty layer updates in place at count 0 and keeps its GPU buffers; dropped, it would be destroyed
      // there and rebuilt on the next frame with a collapsed module, as the gathered links were before #470.
      layers.push({ name: "node-halos", primitive: "circles", circles: halos, sizeMode: style.sizeMode });
    }
    const circles = frontierCircles(tree, frontier, {
      nodeFill: style.nodeFill,
      aggregateFill: opts.aggregateFill ?? style.nodeFill,
      maxAggregateRadius: opts.maxAggregateRadius,
      border: style.flowBorder,
      borderColors: this.lodRingColors(tree, style),
      constBorder: style.constBorder,
      useTreeColor: !!style.nodeColors, // categorical module colours, propagated to aggregates
      fadeAlpha: this.fadeAlpha ?? undefined,
    });
    // #162: attach the shader-highlight columns for the frontier nodes — group = tree-node id (the hovered
    // id matches its own node); selected = ancestor-aware, or holding a selected node (#538: kept undimmed,
    // while the link flags above stay the selected nodes' own). The shader dims non-highlighted + keeps
    // selected/hovered from these + the lane uniforms, so a hover/selection never rebuilds these buffers.
    circles.groups = this.lodColumns.float32("nodes.groups", Float32Array.from(frontier));
    if (isSel) {
      const held = sel ? this.holdersOf(tree, sel) : null;
      const s = new Uint8Array(frontier.length);
      for (let i = 0; i < frontier.length; i++) {
        const g = frontier[i]!;
        s[i] = isSel(g) || held?.[g] === 1 ? 1 : 0;
      }
      circles.selected = this.lodColumns.uint8("nodes.selected", s);
    }
    layers.push({ name: "nodes", primitive: "circles", circles, sizeMode: style.sizeMode });
    return layers;
  }

  /**
   * (Re)compute the LOD tree's geometry from the *current* positions + style. No-op when LOD is off.
   *
   * Three modes:
   * - **Worker-streamed tree** (`lodWorkerTree`): the worker owns the position-derived geometry
   *   (`cx`/`cy`/`extent`, written live each frame), so the main thread only (re)derives the
   *   style-derived geometry (`radius`/`weight`) — once on adoption, and again when the radii change.
   *   Never per frame (see {@link scheduleLayoutRepaint}).
   * - **Awaiting a worker tree** (`backend: "worker"`, no tree yet): the worker is about to stream the
   *   tree, so the main thread builds *nothing* — it would only duplicate the worker's O(N)/O(E) work
   *   and be discarded. Pass `forceMain` (from the settle handler) to build anyway when the worker
   *   fell back to a synchronous main-thread solve and never streamed a tree. **Exempt in state-network
   *   mode** (#182): there `layoutOpts.backend` names the *physical* graph's layout transport, but
   *   `this.graph` (whose tree this method builds) is the state/both view's own graph — no worker ever
   *   streams a tree for it, so the skip would otherwise starve state-view LOD of a tree forever.
   * - **Main-thread tree** (`force`/`positions` backends, the worker fallback, or a module hierarchy on
   *   any backend): build the tree lazily (a module tree comes from the per-hierarchy cache, #326), then
   *   the full geometry from the current positions + style; tracks convergence.
   *
   * It also picks the tree for the current source ({@link NetworkLODOptions.source}), so a source switch
   * or LOD toggle lands here. O(tree size); the zoom-time cut does not call this (it reuses the geometry).
   */
  private recomputeLODGeometry(forceMain = false): void {
    if (!this.lodOptions || !this.graph) return;
    // The cut draws a module tree a worker is still building (#428): nothing to draw until it lands, and
    // it repaints then. Not even `forceMain` builds it here — the worker is already doing that work.
    if (this.awaitsModuleTree()) {
      this.lodTree = null;
      this.lodModules = false;
      this.lodSpatial = false;
      this.lodHasGeometry = false;
      return;
    }
    const resolved = this.resolvedStyleCached(this.graph);
    const nodeRadii = resolved.nodeRadii;
    const leafBorder = resolved.flowBorder?.metric; // per-leaf flow metric; sum-aggregated onto the tree
    const leafBorderFlow = resolved.flowBorder?.flow; // share mode (#510): the leaf flow, summed likewise
    const leafColors = resolved.nodeColors; // per-leaf RGBA; averaged onto aggregates
    // When sizing by an additive metric, aggregates size by the leaf scale on their summed value
    // (flow-sized modules); else null ⇒ the area-additive √Σr² fallback.
    const radiusAggregate = resolved.nodeRadiusAggregate ?? undefined;
    // `nodeFill: { by, scale }` (#445): aggregates fill by the scale on their summed metric, likewise; and under
    // `{ by: "module" }` a module tree's aggregates take their own module's colour (#494, {@link lodFillAggregate}).
    // Declutter importance (per-leaf, summed up the tree): defaults to the size metric — see resolveImportance.
    const leafWeight = resolved.importance;
    // Tree choice — the priority chain (epic #98): a module hierarchy (an explicit `lod({ modules })`,
    // else the engine's unless `source` is "structure" or "spatial", #326) → structural coarsening, or the
    // spatial tree for `source: "spatial"` and edge-less graphs (#343). A module tree (N6 / #104) is
    // position-independent, like coarsening, and cached per hierarchy, so a source switch or LOD toggle
    // re-adopts it without a rebuild.
    const kind = this.lodKind();
    // The spatial tree drawn so far — worker-streamed or main-thread (#343): a rebuild carries its selected
    // and hovered aggregates over by cell, whichever side built either tree.
    const prevSpatial = this.lodTree?.morton ? this.lodTree : null;
    if (kind !== "spatial") this.leafIncidence = null; // only a spatial tree's gathers read it (2-10 B per edge)
    const moduleTree = kind === "modules" ? this.moduleTree() : undefined;
    if (!moduleTree && this.lodWorkerTree && this.lodWorkerSource === kind) {
      // Send the worker a newer style (and crowding inputs, #426) for the frames still to come.
      const { style, version } = this.lodLeafStyle(this.graph);
      if (this.lodStylePosted !== version && this.layoutHandle?.setLODStyle) {
        this.layoutHandle.setLODStyle(style, version);
        this.lodStylePosted = version;
      }
      if (kind === "spatial") {
        // The worker aggregated the style of the version it had, and computed the crowding on a settled frame
        // only (#426); redo the style here for a newer one, and the crowding for a newer style or a tree that
        // has none once the layout has settled (a relayed GPU frame, or a run stopped mid-way).
        const header = this.lodStreamed?.header;
        if (header && header.styleVersion !== version) {
          computeLODStyle(this.lodWorkerTree, nodeRadii, leafWeight, leafBorder, leafColors, undefined, undefined, leafBorderFlow);
          header.styleVersion = version;
          header.crowding = false;
        }
        if (header && !header.crowding && !this.layoutLive) {
          this.updateLODCrowding(this.lodWorkerTree);
          header.crowding = true;
        }
      } else {
        computeLODStyle(this.lodWorkerTree, nodeRadii, leafWeight, leafBorder, leafColors, radiusAggregate, this.lodFillAggregate(this.lodWorkerTree, resolved), leafBorderFlow);
        this.applyLODBorderStyle(this.lodWorkerTree, resolved);
        // A streaming worker writes no crowding (#426); once it has settled (idle, writing nothing) the
        // crowding is computed here, once — at the settle, and for a new style.
        if (!this.lodStreaming) this.updateLODCrowding(this.lodWorkerTree);
      }
      this.lodTree = this.lodWorkerTree;
      this.lodModules = false;
      this.lodSpatial = false;
      this.lodHasGeometry = true;
      return;
    }
    // A tree of another kind than the cut now draws — a module tree retained from before a source switch,
    // the worker's tree of the other kind, or a main-thread tree of the other kind — is the wrong tree.
    const wrongWorker = this.lodTree !== null && this.lodTree === this.lodWorkerTree;
    const wrongMain = this.lodTree !== null && !this.lodModules && !wrongWorker && this.lodSpatial !== (kind === "spatial");
    if ((!moduleTree && this.lodModules) || wrongWorker || wrongMain) {
      this.lodTree = null;
      this.lodModules = false;
      this.lodSpatial = false;
      this.lodHasGeometry = false;
    }
    // A worker streams the tree on this backend; don't build one on the main thread (the whole point of
    // worker-LOD). The settle handler / deferred fallback force a build when no worker streamed one. Once no
    // layout runs, a tree already built here (LOD turned on, or switched to structure, after the settle) is
    // this thread's to refresh: no worker provides another (#389, #565).
    if (!forceMain && (this.layoutLive || !this.lodTree) && this.workerProvidesTree(kind)) return;
    const graph = this.graph;
    if (moduleTree) {
      // Carries flow-weighted super-edges from the graph's directed edges (the sum of subsumed edge
      // weights per module pair, #104 N6c) plus any module links (#199), for the half-arrow map links.
      if (this.lodTree !== moduleTree) {
        this.lodTree = moduleTree;
        this.lodModules = true;
        this.lodSpatial = false;
      }
    } else if (kind === "spatial") {
      // The spatial tree follows the positions (#343): rebuilt from them on every call — O(nodes), never per
      // zoom frame — in the last build's root box while the layout still fits it, so its cells stay put and
      // a selected aggregate is carried over to the same cell. Aggregates are sized area-additively.
      const box = mortonRootBox(graph.positions, graph.nodeCount, this.lodBox);
      this.lodBox = box;
      const tree = buildMortonLODTree(graph.positions, graph.nodeCount, { ...this.lodOptions.spatial, box }, this.mortonScratch);
      computeLODGeometry(tree, graph, nodeRadii, leafWeight, leafBorder, leafColors, undefined, undefined, this.lodBounds, undefined, leafBorderFlow);
      this.updateLODCrowding(tree);
      this.lodTree = tree;
      this.lodSpatial = true;
      this.lodModules = false;
      this.lodHasGeometry = true;
      if (prevSpatial) this.remapToTree(prevSpatial, tree);
      return;
    } else if (!this.lodTree) {
      this.lodTree = buildLODTree(graph, this.lodOptions.coarsen);
      this.lodSpatial = false;
      this.lodModules = false;
    }
    computeLODGeometry(this.lodTree, graph, nodeRadii, leafWeight, leafBorder, leafColors, radiusAggregate, this.lodDiscs(this.lodTree), this.lodBounds, this.lodFillAggregate(this.lodTree, resolved), leafBorderFlow);
    this.applyLODBorderStyle(this.lodTree, resolved);
    this.updateLODCrowding(this.lodTree);
    this.lodHasGeometry = true;
  }

  /**
   * The flow border's per-tree style (#445), after a style pass on a module or structural tree: a module
   * tree's `moduleFlow` values replace the members' sums, and a colour accessor's per-tree-node ring
   * colours are built from the values drawn. Both are resolved once per (style, tree) and memoised, so
   * the O(modules) accessor calls and the O(tree) colour table are paid on a style change or a new tree,
   * never per frame; a repeated style pass only re-applies the memoised module values (O(modules)). A
   * spatial tree skips this (a layout worker may rebuild it every frame): it sums, and its aggregates take
   * the representative ring colour.
   */
  private applyLODBorderStyle(tree: LODTree, resolved: ResolvedNetworkStyle): void {
    const memo = this.lodBorderStyle;
    if (memo && memo.style === resolved && memo.tree === tree) {
      if (memo.moduleValues) applyModuleBorder(tree, memo.moduleValues);
      return;
    }
    const moduleValues = moduleBorderValues(tree, resolved.flowBorder);
    if (moduleValues) applyModuleBorder(tree, moduleValues);
    this.lodBorderStyle = { style: resolved, tree, moduleValues, ringColors: treeBorderColors(tree, resolved.flowBorder) };
  }

  /** The per-tree-node ring colours of {@link applyLODBorderStyle} for `tree` under `style`, if any. */
  private lodRingColors(tree: LODTree, style: ResolvedNetworkStyle): Uint8Array | null {
    const memo = this.lodBorderStyle;
    return memo && memo.style === style && memo.tree === tree ? memo.ringColors : null;
  }

  /**
   * Defer one main-thread LOD-tree build by a microtask. Scheduled when LOD is on, the backend is
   * `worker`, and no tree exists yet — but only fires if, after the current synchronous call chain,
   * no worker run has taken over the streaming path (i.e. LOD was toggled on after a run settled).
   * The microtask delay lets an imminent `layout({ backend: "worker" })` in the same chain win first,
   * so the common path never builds a tree the worker would replace. {@link lod} schedules it too, for
   * the build it defers before any layout ({@link defersStructuralBuild}).
   */
  private scheduleLODFallback(): void {
    if (this.lodFallbackScheduled) return;
    this.lodFallbackScheduled = true;
    const defer: (cb: () => void) => void =
      typeof queueMicrotask === "function" ? queueMicrotask : (cb) => void Promise.resolve().then(cb);
    defer(() => this.runLODFallback());
  }

  /** The scheduled build itself — at the end of the call chain, or pulled forward by a synchronous call
   *  ({@link flushDeferredLayers}). A queued run that finds nothing scheduled any more (already pulled
   *  forward, or cancelled by {@link destroy}) does nothing. */
  private runLODFallback(): void {
    if (!this.lodFallbackScheduled) return;
    const deferred = this.lodBuildDeferred;
    this.lodFallbackScheduled = false;
    this.lodBuildDeferred = false;
    // A worker is now streaming, LOD was turned off, or a tree already landed — nothing to do; the normal
    // path renders it. A GPU layout whose device is pending streams one from a worker either way (its
    // fallback's, or its LOD worker's, #377): wait for it, a build lod() deferred included. The fallback
    // also stands down when no worker is meant to stream the tree any more (#351, #377); a build lod()
    // deferred runs whatever else came next (no layout, positions mid-transition), as lod() would have.
    if (!this.lodOptions || this.lodStreaming || this.lodReady()) return;
    if (this.streamingTransport() === "pending") return;
    if (this.awaitsModuleTree()) return; // a worker is building the module tree; it repaints the cut when it lands (#428)
    if (!deferred && !this.lodTreeFromWorker()) return;
    this.recomputeLODGeometry(true); // no live worker: build the tree on the main thread
    this.rebuild();
  }

  /**
   * Re-bake the SVG/Canvas **screen-sizeMode half-arrow** geometry to the *current* zoom, so a vector
   * backend reproduces the WebGL screen look at any zoom (the retained Scene can't recompute a
   * screen-space shape per frame, so it's baked into world coords at the active transform; see
   * {@link registerNetworkScene}). **No-op on WebGL** (the shader does it live) and when not drawing
   * screen-mode half-arrows. Called automatically on backend switch, at interaction-end, and after a
   * programmatic `setTransform` while zoom is enabled; call it explicitly for a "refit" button, after a
   * `setTransform` without zoom, or before a programmatic export at a chosen transform.
   */
  syncScreenGeometry(): this {
    const backend = this.backend();
    // Only the retained (vector) backends need re-baking; the WebGL instanced lane is live.
    if (backend && !backend.setInstancedLayer && this.sceneActive) this.rebuild();
    return this;
  }

  /** Re-bake the vector-backend screen-mode geometry when a pan/zoom gesture ends (cheap, O(edges)).
   *  A gesture START also takes over a fit-on-layout — streaming or transitioning (#427) — so it stops
   *  auto-framing and doesn't fight the pan/zoom (the gesture is already seeded to the framed view — each
   *  fit frame calls syncZoomToView). Only a real user gesture gets here: the engine's own zoom re-seeds
   *  are not gestures (#309, #327). */
  protected override setInteracting(v: boolean): void {
    const ending = this.interacting && !v;
    if (v) this.fitOnLayout = false;
    super.setInteracting(v);
    if (ending) this.syncScreenGeometry();
  }

  /** Adopt a view. An explicit view — a gesture frame, a zoom-to-module, a saved camera — also takes over a
   *  fit-on-layout: no later streamed or transition frame, nor the settle, may reframe away from it. Every
   *  `setTransform` and every coalesced gesture frame comes through here, including one that draws together
   *  with a streamed frame (#367). The fit itself never does ({@link frameView} sets the view directly). */
  protected override adoptTransform(t: ViewTransform): void {
    this.fitOnLayout = false;
    super.adoptTransform(t);
  }

  /** With zoom enabled, a programmatic view change (a zoom-to) settles like a gesture's end: the Canvas/SVG
   *  LOD frontier and screen-mode bake re-cut to the new view (O(drawn nodes + edges), once per call, never
   *  per gesture frame). A no-op on WebGL, whose lane re-cuts live. */
  protected override afterProgrammaticTransform(): void {
    super.afterProgrammaticTransform();
    this.syncScreenGeometry();
  }

  /**
   * The both view's state nodes where screen mode draws them at the current zoom (#509), for the retained Scene:
   * each at its anchor (`graph.positions`, its physical node) plus its px offset ÷ k, in a buffer kept across
   * re-bakes. Returns `graph` with those positions; its topology arrays are shared, not copied. O(state nodes).
   */
  private bakedBothGraph(graph: NetworkGraph, offsets: Float32Array): NetworkGraph {
    const anchors = graph.positions;
    let pos = this.bothBaked;
    if (!pos || pos.length !== anchors.length) pos = this.bothBaked = new Float32Array(anchors.length);
    const inv = 1 / (this.transform.k || 1);
    for (let i = 0; i < anchors.length; i++) pos[i] = (anchors[i] ?? 0) + (offsets[i] ?? 0) * inv;
    return { ...graph, positions: pos };
  }

  /**
   * Register the network as retained Scene layers (links under arrows under nodes) via the
   * PathContext glyph emitters. With `emit: false` the layers are registered empty — used to
   * clear tessellated geometry when switching to the WebGL instanced lane.
   */
  private registerNetworkScene(graph: NetworkGraph, style: ResolvedNetworkStyle, emit: boolean): void {
    // LOD on a vector backend (#138): draw the cut frontier as retained Scene layers instead of the full
    // graph, so Canvas/SVG show the same aggregate map as the WebGL lane and toSVG() exports an LOD
    // network. Same branch for emit:false (clears the frontier on a backend switch / LOD toggle).
    if (this.lodReady()) {
      this.registerLODScene(this.lodTree!, style, emit);
      return;
    }
    // With no links to draw (#157: linkStyle "none", a constant linkWidth 0, or an edgeless graph) the
    // links/arrows slots register EMPTY — no per-edge id array, no id→index map, no tessellation — while
    // still existing in canonical order so switching back to `"line"` re-fills the same slots.
    const drawLinks = drawsLinks(graph, style);
    const edgeIds = drawLinks ? Array.from({ length: graph.edgeCount }, (_, e) => e) : [];
    const nodeIds = Array.from({ length: graph.nodeCount }, (_, i) => i);
    // `both`-view physical container backdrop (#171): faint discs at the physical nodes, drawn FIRST so
    // the state nodes/links (registered below) sit on top. Always registered (empty off the `both` view)
    // so a view switch clears it. Keyed by physical id → faint dominant-module colour.
    const containers = this.activeView === "both" && this.stateData && this.containerRadii ? this.stateData : null;
    const containerIds = containers ? Array.from({ length: containers.physicalCount }, (_, p) => p) : [];
    const containerFill = containers ? this.containerFill() : null;
    const containerCss = (p: number): string => (containerFill?.rgba ? rgbaCss(containerFill.rgba, p) : (containerFill?.css ?? DEFAULT_NODE_FILL));
    // The physical nodes are sized in the state nodes' units (#509), as the WebGL lane draws them: px in screen mode.
    const containerMode = containers ? (this.bothPack?.sizeMode ?? "world") : "world";
    // The ring the WebGL lane draws (#495): CONTAINER_RING_PX px at every zoom, a darker shade of the disc's colour,
    // traced as one ring-encoded circle (radius R − w/2, stroke w). In world mode the Scene re-registers at a
    // gesture's end to keep it 1 px.
    const ring = containerMode === "screen" ? CONTAINER_RING_PX : CONTAINER_RING_PX / (this.transform.k || 1);
    // Screen mode draws each state node at its physical node (its anchor) plus a px offset (#509). The retained
    // Scene has no per-instance px offset, so the state nodes and their links bake at `anchor + offset / k` and
    // re-bake when a gesture ends, as the screen-mode arrows do (D3): O(state nodes) beside the O(nodes + links)
    // emit that re-bake already pays. World mode needs nothing: syncBoth bakes the offsets into the positions (D4).
    const drawn = emit && style.nodeOffsets ? this.bakedBothGraph(graph, style.nodeOffsets) : graph;
    this.registerLayer({
      name: this.CONTAINER_LAYER,
      data: containerIds,
      ids: containerIds,
      sizeMode: containerMode,
      fill: (p) => withAlpha(containerCss(p as number), 42),
      stroke: (p) => {
        const c = rgb(containerCss(p as number));
        const d = (v: number): number => Math.round(v * CONTAINER_RING_DARKEN);
        return rgb(d(c.r), d(c.g), d(c.b)).formatHex();
      },
      build: (g) => {
        const radii = this.containerRadii;
        if (emit && containers && radii)
          for (let p = 0; p < containers.physicalCount; p++) {
            const r = radii[p]!, w = Math.min(r, ring);
            g.point(p, containers.physical.positions[2 * p]!, containers.physical.positions[2 * p + 1]!, r - w / 2, w);
          }
      },
    });
    // Per-edge link colour (encodes weight/flow); the arrowhead shares it.
    // A self-link's loop (#505) is drawn with the summed weight of its node's self-links (its drawable is keyed
    // by the first one); the `s === t` test keeps graphs without self-links on the plain lookup.
    const loops = drawLinks ? (this.noLodCache(graph, style).loops ?? null) : null;
    const linkColorAt = (e: number): string => {
      if (loops && graph.source[e] === graph.target[e]) {
        const j = selfLoopOfEdge(loops.loops, e);
        if (j >= 0) return style.linkStrokeOf(loops.loops.weights[j] ?? 0);
      }
      return style.linkStrokeOf(graph.weight[e] ?? 0);
    };
    // The map glyph (`half-arrow`, directed) is one *filled* shape per link — the head is part of it,
    // so the "links" layer fills and the "arrows" layer stays empty. A directed `line` link fills too (#542,
    // below); an undirected one strokes.
    const halfArrow = style.linkStyle === "half-arrow" && style.directed;
    // SVG/Canvas half-arrows are always world-sized: a screen-mode shape that spans two
    // independently-projected node anchors can't be expressed by the retained Scene's per-drawable
    // anchor (only the WebGL lane recomputes it per frame). To still match the WebGL *screen* look for
    // export, we BAKE the shape at the current zoom: emitHalfLinks solves it in pixel space (positions ×
    // k, px sizes) and scales the result by 1/k, so the Scene's ×k view transform reproduces the exact
    // constant-px render — including the non-linear tip/bend terms a naive per-size ÷k would distort
    // (the gap would grow with zoom). Refreshed on backend switch (here), at interaction-end
    // (setInteracting) and on demand (syncScreenGeometry).
    const linkMode = style.sizeMode;
    const bake = halfArrow && linkMode === "screen" ? this.transform.k || 1 : 1;
    // A directed `line` link is ONE filled arrow, shaft + head (#542), baked the same way: its tip setback,
    // head and width are px in screen mode, so the outline is solved at k in world coords and re-baked on zoom-end.
    const arrowLine = !halfArrow && style.directed;
    const arrowBake = arrowLine && linkMode === "screen" ? this.transform.k || 1 : 1;
    const filled = halfArrow || arrowLine;
    this.registerLayer({
      name: "links",
      data: edgeIds,
      ids: edgeIds,
      sizeMode: filled ? "world" : linkMode,
      // A filled link keeps the stroke's pick pad, so a thin one is as easy to hover as a stroked one. Baked
      // in screen mode, its world-unit pad is 1/bake: 1 px at the bake zoom, re-set by each zoom-end re-bake.
      padFillPick: filled,
      pickTolerance: 1 / (halfArrow ? bake : arrowBake),
      ...(filled ? { fill: (e) => linkColorAt(e as number) } : { stroke: (e) => linkColorAt(e as number) }),
      build: (g) => {
        if (!emit || !drawLinks) return;
        if (halfArrow) emitHalfLinks(g, drawn, style.nodeRadii, style.linkWidthOf, style.linkBend, bake);
        else if (arrowLine) emitArrowLinks(g, drawn, style.linkWidthOf, style.arrowSize, style.nodeRadii, style.linkBend, arrowBake);
        else emitLinks(g, drawn, style.linkWidthOf, style.linkBend);
        // The self-link loops (#505), over the no-LOD cache's columns, which the WebGL lane's emit also writes.
        if (loops) {
          // `drawn`: in the both view's screen mode each state node's offset is baked into it (#509), as for its links.
          updateSelfLoops(drawn, loops);
          // Each loop is ONE shape too (#542), filled and baked as its group's links.
          if (halfArrow) emitSelfLoopHalfArrows(g, loops, bake);
          else if (arrowLine) emitSelfLoopArrows(g, loops, arrowBake);
          else emitSelfLoops(g, loops);
        }
      },
    });
    // The arrows group stays registered (empty) for its canonical slot: every link's head is part of its own shape (#542).
    this.registerLayer({ name: "arrows", data: [], ids: [], sizeMode: linkMode, build: () => {} });
    // Module-boundary rings (#329): only the LOD Scene path draws into it; registered empty here so the
    // slot exists in canonical order (above the links, under the nodes, #471) whichever path registers first.
    this.registerLayer({ name: "module-boundaries", data: [], ids: [], sizeMode: "world", build: () => {} });
    // Aggregate-outline halo ring: only the LOD Scene path ({@link registerLODScene}) draws into it,
    // but it's registered empty here too so the layer slot exists in canonical order (links < arrows <
    // module-boundaries < node-halos < nodes) — so a backend switch / LOD toggle re-registers into the same
    // slot and the ring never lingers above the nodes nor draws on a full-graph view.
    this.registerLayer({ name: "node-halos", data: [], ids: [], sizeMode: style.sizeMode, build: () => {} });
    // Per-node fill: a single colour, or the per-node accessor (categorical module colours, #104 rework).
    const fillSpec = this.styleOpts.nodeFill;
    const nodeColors = style.nodeColors;
    const fillOf =
      typeof fillSpec === "function"
        ? (i: number) => fillSpec(i, graph)
        : nodeColors
          ? (i: number) => rgbaCss(nodeColors, i) // `{ by, scale }`: the colours resolved once per style()
          : () => style.nodeFill;

    // Border (#104 N6/rework, #269): the instanced lane draws the ring in-shader; the Scene path draws
    // the SAME ring encoding — one circle per node, filled with the node colour and stroked
    // `radius − inner` wide on the ring centreline. Handles both the flow border (per-node width) and
    // the constant border (fixed px); with no border `innerRadii === style.nodeRadii`, so the stroke
    // width is 0 and the glyph is a plain filled disc — no separate layer to toggle or clear.
    const flow = style.flowBorder;
    const cb = style.constBorder;
    const borderColorCss = flow
      ? flow.colorCss
      : cb
        ? `rgba(${cb.color[0]},${cb.color[1]},${cb.color[2]},${cb.color[3] / 255})`
        : style.nodeFill;
    // Per-node ring colour: a darker shade of each node's own fill (a flow or node border with no colour
    // given, #506), an accessor's per-node colours (ring ∝ a metric), else the single representative colour.
    const flowColors = flow?.colors;
    const darken = flow ? flow.darken : cb?.darken;
    // The darkened ring reads the fill bytes the instanced lane darkens (`nodeColors`, or the one fill),
    // alpha kept: no colour parse per node, and the same ring as WebGL's.
    const singleDarkCss = darken !== undefined && !nodeColors ? darkenedCss(rgbaBytes(style.nodeFill), 0, darken) : "";
    const borderColorAt =
      darken !== undefined
        ? nodeColors
          ? (i: number) => darkenedCss(nodeColors, i, darken)
          : () => singleDarkCss
        : flowColors
          ? (i: number) => `rgba(${flowColors[i * 4]},${flowColors[i * 4 + 1]},${flowColors[i * 4 + 2]},${flowColors[i * 4 + 3]! / 255})`
          : () => borderColorCss;
    const innerRadii = flow
      ? flowBorderInnerRadii(style.nodeRadii, flow.metric, flow.scale, flow.flow)
      : cb
        ? Float32Array.from(style.nodeRadii, (r) => Math.max(0, r - Math.min(r, cb.width)))
        : style.nodeRadii;
    this.registerLayer({
      name: "nodes",
      data: nodeIds,
      ids: nodeIds,
      sizeMode: style.sizeMode,
      ...this.sceneNodeInteraction(this.leafDatumOf()),
      fill: (i) => fillOf(i as number),
      stroke: (i) => borderColorAt(i as number),
      build: (g) => {
        if (emit) emitNodes(g, drawn, style.nodeRadii, innerRadii);
      },
    });
    // Physical view of a state network (#171): overlapping-module physical nodes as filled arc-wedge pies,
    // drawn (and exported by toSVG) on top of the node discs. Keyed by flat wedge index → wedges.color.
    // Always registered (empty in the state view / when no pie wedges) so a view switch clears it.
    const wedges = this.activeView === "physical" ? this.pieWedges : null;
    const pieRGBA = wedges ? this.pieColors() : null; // the WebGL pie's colours (#494)
    // A flow border or node border with no colour given shows through the pie (#507): each wedge spans the full
    // radius and its outer band, from the node's inner radius out, is its own drawable (id `bandIds + k`) in its
    // colour with RGB × the border's factor — the WebGL pie shader's band. A border with an explicit colour shows
    // around the pie: traced at the INNER radius, as around a single-module disc (#171 review).
    const bandDarken = darken;
    const bandIds = wedges ? wedges.end.length : 0;
    const pieIds: number[] = [];
    if (wedges) {
      for (let p = 0; p < wedges.wedgeCount.length; p++) {
        if (wedges.wedgeCount[p]! < 2) continue;
        for (let k = wedges.offset[p]!; k < wedges.offset[p + 1]!; k++) {
          pieIds.push(k);
          if (bandDarken !== undefined) pieIds.push(bandIds + k);
        }
      }
    }
    const wedgeCss = (k: number): string => (pieRGBA ? rgbaCss(pieRGBA, k) : DEFAULT_NODE_FILL);
    this.registerLayer({
      name: this.PIE_LAYER,
      data: pieIds,
      ids: pieIds,
      sizeMode: style.sizeMode,
      fill: (id) => {
        const k = id as number;
        if (k < bandIds || bandDarken === undefined) return wedgeCss(k);
        return pieRGBA ? darkenedCss(pieRGBA, k - bandIds, bandDarken) : DEFAULT_NODE_FILL;
      },
      build: (g) => {
        if (!emit || !wedges) return;
        const screen = style.sizeMode === "screen";
        if (bandDarken !== undefined) tracePieWedges(g, wedges, graph.positions, style.nodeRadii, screen, { inner: innerRadii, bandIds });
        else tracePieWedges(g, wedges, graph.positions, innerRadii, screen);
      },
    });
  }

  /**
   * Register the LOD cut frontier as retained Scene layers (#138) — the vector-backend twin of the
   * WebGL {@link frontierLayers} emit. Computes the same {@link computeFrontier} and traces the *same* SoA
   * ({@link superEdges}/{@link frontierHalos}/{@link frontierCircles}/{@link boundaryRings}) into Scene
   * drawables, keyed by **stable tree-node id** (frontier node, module, or directed super-edge pair) so the
   * retained-scene diff is stable across re-cuts. Layers are registered in canonical draw order
   * (links < arrows < module-boundaries < node-halos < nodes), each into the same slot the full-graph path uses, so toggling LOD or swapping
   * backends never reorders or leaves stale geometry. With `emit: false` every layer registers empty (the
   * frontier clear). Re-run at each interaction-end via {@link syncScreenGeometry} — the retained Scene
   * can't re-tessellate per frame, so the frontier is static during a gesture and snaps on release (the
   * agreed redraw-on-zoom-end model).
   */
  private registerLODScene(tree: LODTree, style: ResolvedNetworkStyle, emit: boolean): void {
    const opts = this.lodOptions!;
    const screen = style.sizeMode === "screen";
    const frontier = emit ? this.computeFrontier(tree, style) : new Uint32Array(0);

    // --- Super-edges (drawn under the nodes), among the visible frontier only. ---
    // Same skip as the WebGL frontier emit (#157): with no links to draw the gather never runs and both
    // layers register empty (so a style change back to `"line"` re-fills the same slots).
    const graph = this.graph;
    const se =
      emit && opts.superEdges !== false && graph && drawsLinks(graph, style)
        ? this.frontierSuperEdges(tree, frontier, style) // shared with the lane emit — they never run concurrently
        : { ids: [] as number[] };
    // The Scene keys its drawables by an array of ids: the pair id, or for a leaf link (#447) its graph edge
    // past every pair id (two parallel edges share a pair), copied once here from the frame's typed ids.
    const seIds: number[] = Array.from(se.ids);
    const leafEdges = "leafEdges" in se ? se.leafEdges : undefined;
    if (leafEdges) {
      const past = tree.size * tree.size;
      for (let i = 0; i < leafEdges.length; i++) seIds[i] = past + (leafEdges[i] ?? 0);
    }
    // Screen-mode super-edge shapes BAKE at the current zoom (constant-px tip/setback/bend terms), the
    // same trick the full-graph path uses; lines need no bake (world endpoints + per-line px width).
    const seBake = screen ? this.transform.k || 1 : 1;
    const isHalf = !!se.halfArrows;
    // #505: the self-link loops of the kept leaves, after the frame's links, keyed past every pair id by their
    // node's first self-link, as a leaf link is by its edge (none for a graph without self-links).
    const seCount = seIds.length;
    const leafLoops = leafEdges && graph && graph.nodeCount === tree.leafCount ? this.lodLoopSubsetFor(tree, graph, style, frontier, undefined) : null;
    const drawLoops = leafLoops !== null && leafLoops.halfArrow === isHalf;
    if (leafLoops && drawLoops) {
      const past = tree.size * tree.size;
      for (let i = 0; i < leafLoops.loops.count; i++) seIds.push(past + (leafLoops.loops.edges[i] ?? 0));
    }
    const loopCss = (i: number): string => (leafLoops ? rgbaCss(leafLoops.colors, i - seCount) : "");
    // A directed `line` link is ONE filled arrow, shaft + head (#542), as on the full-detail path: its tip setback,
    // head and width are px in screen mode, so the outline is baked at k in world coords (re-baked on zoom-end).
    const arrowLine = !isHalf && style.directed && style.linkStyle !== "half-arrow";
    const arrowBake = arrowLine && screen ? this.transform.k || 1 : 1;
    const filled = isHalf || arrowLine;
    this.registerLayer({
      name: "links",
      data: seIds,
      ids: seIds,
      // A half-arrow or a directed line is one filled shape (baked to world in screen mode); a plain line keeps the sizeMode.
      sizeMode: filled ? "world" : style.sizeMode,
      // The pick pad is 1 px at the bake zoom (1/bake world units), as on the full-detail path.
      padFillPick: filled,
      pickTolerance: 1 / (isHalf ? seBake : arrowBake),
      ...(isHalf
        ? { fill: (_d, i) => (i >= seCount ? loopCss(i) : se.halfArrows ? rgbaCss(se.halfArrows.colors, i) : "") }
        : arrowLine
          ? { fill: (_d, i) => (i >= seCount ? loopCss(i) : se.lines ? rgbaCss(se.lines.colors, i) : "") }
          : { stroke: (_d, i) => (i >= seCount ? loopCss(i) : se.lines ? rgbaCss(se.lines.colors, i) : "") }),
      build: (g) => {
        if (se.halfArrows) traceSuperHalfArrows(g, se.halfArrows, seIds, seBake);
        else if (se.lines && arrowLine && isArrowBatch(se.lines)) traceSuperArrowLines(g, se.lines, seIds, arrowBake);
        else if (se.lines) traceSuperLines(g, se.lines, seIds);
        if (leafLoops && drawLoops) {
          const past = tree.size * tree.size;
          // Each loop is ONE shape too (#542), filled and baked as its group's links.
          if (isHalf) emitSelfLoopHalfArrows(g, leafLoops, seBake, past);
          else if (leafLoops.arrowheads) emitSelfLoopArrows(g, leafLoops, arrowBake, past);
          else emitSelfLoops(g, leafLoops, past);
        }
      },
    });
    // The arrows group stays registered (empty) for its canonical slot, as on the full-detail path: every link's
    // head is part of its own shape (#542).
    this.registerLayer({ name: "arrows", data: [], ids: [], sizeMode: style.sizeMode, build: () => {} });

    // --- Module-boundary rings (#329), above the links and under the nodes (#471): the same ring-encoded
    // world circles as the WebGL lane (a screen-mode width baked at this zoom, re-baked at interaction end). ---
    const boundaryStyle = emit ? this.boundaryStyle(style, tree) : null;
    const rings = boundaryStyle ? boundaryRings(tree, this.cutBoundaries, boundaryStyle, visibleWorldRect(this.transform, this.width, this.height)) : null;
    // Retained as drawn: {@link pick} tests a pointer against them on their stroke (#476).
    this.drawnRings = rings && rings.count > 0 ? rings : null;
    this.drawnRingsTree = tree;
    const ringIds = rings ? Array.from(rings.ids) : [];
    this.registerLayer({
      name: "module-boundaries",
      data: ringIds,
      ids: ringIds,
      sizeMode: "world",
      // Not in a hit index: a ring's hit disc would cover the module's whole interior and shadow the
      // background there. {@link pick} tests the stroke alone instead (#476), as the WebGL lane does.
      pickable: false,
      fill: () => "rgba(0, 0, 0, 0)",
      stroke: (_d, i) => (rings ? rgbaCss(rings.borderColors, i) : ""),
      build: (g) => {
        if (rings) traceBoundaryRings(g, rings);
      },
    });

    // --- Aggregate-outline halo rings, behind collapsed-module glyphs only (under the nodes). ---
    const outline = emit ? aggregateOutlineOf(opts) : null;
    const halos = outline
      ? frontierHalos(tree, frontier, {
          ...outline,
          maxAggregateRadius: opts.maxAggregateRadius,
          fadeAlpha: this.fadeAlpha ?? undefined,
        })
      : null;
    const haloIds = halos ? Array.from(halos.ids) : [];
    this.registerLayer({
      name: "node-halos",
      data: haloIds,
      ids: haloIds,
      sizeMode: style.sizeMode,
      // Decoration, like its WebGL twin: an instanced circles layer no pick resolves.
      pickable: false,
      fill: () => "rgba(0, 0, 0, 0)",
      stroke: (_d, i) => (halos?.borderColors ? rgbaCss(halos.borderColors, i) : ""),
      build: (g) => {
        if (halos) traceFrontierHalos(g, halos);
      },
    });

    // --- Frontier glyphs: one ring-encoded circle each (fill disc + the border as its stroke, #269). ---
    const circles = emit
      ? frontierCircles(tree, frontier, {
          nodeFill: style.nodeFill,
          aggregateFill: opts.aggregateFill ?? style.nodeFill,
          maxAggregateRadius: opts.maxAggregateRadius,
          border: style.flowBorder,
          borderColors: this.lodRingColors(tree, style),
          constBorder: style.constBorder,
          useTreeColor: !!style.nodeColors, // categorical module colours, propagated to aggregates
          fadeAlpha: this.fadeAlpha ?? undefined,
        })
      : null;
    const circleIds = circles ? Array.from(frontier) : [];
    this.registerLayer({
      name: "nodes",
      data: circleIds,
      ids: circleIds,
      sizeMode: style.sizeMode,
      ...this.sceneNodeInteraction((g) => this.lodDatum(tree, g)),
      fill: (_d, i) => (circles ? rgbaCss(circles.colors, i) : ""),
      stroke: (_d, i) => (circles?.borderColors ? rgbaCss(circles.borderColors, i) : ""),
      build: (g) => {
        if (circles) traceFrontierGlyphs(g, circles, frontier);
      },
    });
  }

  /** The `interactive()` options for the Canvas/SVG Scene's node layer, where no lane carries them: a click selects
   *  there, a selection dims the others as on WebGL (#509), and a hover draws the hovered node's highlight and shows
   *  the tooltip (#519). The layer's datum is the glyph id, so the tooltip and a custom hover draw get the lane's
   *  {@link NetworkHit} through `datumOf`: O(1), once per hover change. */
  private sceneNodeInteraction(datumOf: (id: number) => NetworkHit): Partial<Pick<LayerSpec, "selectable" | "selection" | "hover" | "tooltip">> {
    const opts = this.interactiveOpts;
    if (!opts) return {};
    const tip = opts.tooltip;
    return {
      selectable: opts.selectable,
      selection: opts.selection,
      hover: sceneHover(opts.hover, datumOf),
      tooltip: tip && ((_d, id) => (typeof id === "number" ? tip(datumOf(id), id) : null)),
    };
  }

  /** Resolved style, memoised until style()/data() invalidates it (radii resolution is O(n)). */
  private resolvedStyleCached(graph: NetworkGraph): ResolvedNetworkStyle {
    return (this.resolvedCache ??= this.resolvedStyle(graph));
  }

  /** Apply style defaults (drawn order is decided by {@link networkLayers}). */
  private resolvedStyle(graph: NetworkGraph): ResolvedNetworkStyle {
    // linkWidth: a constant, a (weight)=>width scale, or {by,scale}. `linkWidthOf` is the per-edge
    // function; `linkWidth` is a representative scalar (the weight-1 width), used only for the
    // arrow-size default below.
    const lwSpec = this.styleOpts.linkWidth ?? DEFAULT_LINK_WIDTH;
    const linkWidthOf = resolveLinkWidthOf(lwSpec);
    const linkWidth = typeof lwSpec === "number" ? lwSpec : linkWidthOf(1) || DEFAULT_LINK_WIDTH;
    // linkStroke: a single colour, or a (weight)=>colour scale. `linkColorOf` packs RGBA bytes for
    // the WebGL lane; `linkStrokeOf` gives the CSS for the Scene path; `linkStroke` is representative.
    const lsSpec: LinkColorSpec = this.styleOpts.linkStroke ?? DEFAULT_LINK_STROKE;
    const linkStrokeOf = resolveLinkStrokeOf(lsSpec);
    const { colorOf: linkColorOf, stroke: linkStroke } = (this.linkColors ??= {
      colorOf: resolveLinkColorOf(lsSpec),
      stroke: typeof lsSpec === "string" ? lsSpec : linkStrokeOf(1),
    });
    // nodeFill: a single colour, a per-node accessor, { by, scale } or { by: "module" } → packed RGBA (+ how
    // aggregates fill). In a state network, per level and kept across radius-only re-resolutions (#494).
    const { nodeFill, nodeColors, fillAggregate: nodeFillAggregate, modulePalette: nodeModulePalette } = this.resolvedFill(graph);
    // The both view draws its state nodes at the state view's radii, packed inside their physical nodes (#509).
    const pack = this.stateData && this.activeView === "both" && graph === this.bothGraph ? this.ensureBothPack() : null;
    // Constant border (px). flowBorder wins if both are set.
    const nb = this.styleOpts.nodeBorder;
    const constBorder: ConstBorder | null = nb && !this.styleOpts.flowBorder ? resolveNodeBorder(nb, nodeFill) : null;
    const nodeRadiusSpec = this.styleOpts.nodeRadius ?? DEFAULT_NODE_RADIUS;
    const appSizeMode = this.styleOpts.sizeMode ?? "world";
    return {
      nodeRadii: pack ? pack.nodeRadii : resolveNodeRadii(graph, nodeRadiusSpec),
      nodeRadiusAggregate: pack ? null : resolveNodeRadiusAggregate(graph, nodeRadiusSpec),
      importance: resolveImportance(graph, this.styleOpts.importance, nodeRadiusSpec),
      nodeFill,
      nodeColors,
      nodeFillAggregate,
      nodeModulePalette,
      linkWidth,
      linkWidthOf,
      linkStroke,
      linkColorOf,
      linkStrokeOf,
      linkStyle: this.styleOpts.linkStyle ?? "line",
      // Default arrow size derived from link width like the half-arrow tip (10·width^⅓): the triangle
      // is 2·size long, so size = 5·width^⅓ gives a head comparable to the half-arrow's and stays
      // visible for thin links (sublinear) without ballooning for thick ones.
      arrowSize: this.styleOpts.arrowSize ?? 5 * Math.cbrt(linkWidth),
      directed: this.styleOpts.directed ?? graph.directed,
      sizeMode: appSizeMode,
      // Screen mode draws each state node at its anchor plus its px offset on the GPU (#509); world mode bakes it.
      ...(pack && pack.sizeMode === "screen" ? { nodeOffsets: pack.offsets } : {}),
      flowBorder: this.styleOpts.flowBorder ? resolveFlowBorder(graph, this.styleOpts.flowBorder, nodeFill) : null,
      constBorder,
      linkBend: this.styleOpts.linkBend ?? 0,
      selfLinks: this.styleOpts.selfLinks ?? true,
      // Clamped so a loop stays finite: a 0° spread puts its centre at infinity, a negative leg has no loop.
      selfLinkSpread: resolveLoopSpread(this.styleOpts.selfLinkSpread),
      selfLinkLength: resolveLoopLength(this.styleOpts.selfLinkLength),
    };
  }

  /**
   * How `tree`'s aggregates are filled under `resolved` (#445, #494): `{ by, scale }` by the scale on their summed
   * metric; a module colour on a module tree by each aggregate's own module's colour (`color(hit.path)`, from the
   * nodes' {@link ModulePalette}, so a module they resolved is not asked again) — kept per (tree, palette), so a
   * frame's style pass copies it and asks no accessor; anything else (a spatial or structural tree, whose
   * aggregates are no modules) by its members' colour mean.
   */
  private lodFillAggregate(tree: LODTree, resolved: ResolvedNetworkStyle): FillAggregate | undefined {
    const palette = resolved.nodeModulePalette;
    if (!palette || !tree.branch) return resolved.nodeFillAggregate;
    const kept = this.moduleAggregateFill;
    if (kept && kept.tree === tree && kept.palette === palette) return kept.fill;
    const aggregateRGBA = moduleAggregateColors(tree, palette.paths, (m) => paletteRGBA(palette, m), (path) => pathRGBA(palette, path));
    const fill = aggregateRGBA ? { aggregateRGBA } : undefined;
    this.moduleAggregateFill = { tree, palette, fill };
    return fill;
  }

  /**
   * The node fill the style resolves (#494): `nodeFill`, except that a `{ by: "module" }` without its own `color`
   * takes the style's `moduleColor`, and a state network with modules and no `nodeFill` colours its modules by
   * `moduleColor` when the app set one (else by the engine's own palette). Kept per (nodeFill, moduleColor), so
   * its identity keys the kept fills. O(1).
   */
  private fillSpec(): NodeFillSpec | undefined {
    const { nodeFill, moduleColor } = this.styleOpts;
    const state = !!this.stateModules;
    const kept = this.fillSpecKept;
    if (kept && kept.nodeFill === nodeFill && kept.moduleColor === moduleColor && kept.state === state) return kept.spec;
    const byPalette = moduleColor && ((isModuleFill(nodeFill) && !nodeFill.color) || (nodeFill === undefined && state));
    const spec: NodeFillSpec | undefined = byPalette ? { by: "module", color: moduleColor } : nodeFill;
    this.fillSpecKept = { nodeFill, moduleColor, state, spec };
    return spec;
  }

  /**
   * The node fill of `graph` (#494). A plain network resolves the style's fill ({@link fillSpec}), a module fill
   * through the hierarchy `data()` holds. In a state network, each level (the state graph, the physical graph) is
   * resolved once per style and kept: the both view re-resolves its style on every streamed layout frame for
   * its dot radii, and must not ask a colour accessor again each time. With no fill and no `moduleColor`, a state
   * network with modules takes the engine's own module colours ({@link StateNetworkOptions.color}).
   */
  private resolvedFill(graph: NetworkGraph): ResolvedNodeFill {
    const spec = this.fillSpec();
    const sg = this.stateData;
    if (!sg) return resolveNodeFill(graph, spec, DEFAULT_NODE_FILL, isModuleFill(spec) ? this.hierarchyModules() : null);
    const level = graph === sg.physical ? "physical" : "state";
    const fills = this.stateFillsFor(spec);
    const kept = fills[level];
    if (kept) return kept;
    const resolved = this.resolveLevelFill(graph, spec, level);
    fills[level] = resolved;
    return resolved;
  }

  /** {@link stateFills} for `spec`: the kept fills while the spec is the same object, else a fresh entry. */
  private stateFillsFor(spec: NodeFillSpec | undefined): NonNullable<Network["stateFills"]> {
    if (!this.stateFills || this.stateFills.spec !== spec) this.stateFills = { spec, palettes: [] };
    return this.stateFills;
  }

  /** The state network's {@link ModulePalette} of `color` for this style (#494), over its interned modules: one per
   *  colour function, shared by both levels, the pies and the state view's module aggregates. */
  private statePalette(color: ModuleColor): ModulePalette {
    const fills = this.stateFillsFor(this.fillSpec());
    const known = fills.palettes.find((p) => p.color === color);
    if (known) return known;
    const palette = modulePalette(this.levelModules().state.paths, color, DEFAULT_NODE_FILL);
    fills.palettes.push(palette);
    return palette;
  }

  /** Resolve `spec` for one level of the state network: O(nodes of that level), plus one colour per module. */
  private resolveLevelFill(graph: NetworkGraph, spec: NodeFillSpec | undefined, level: "state" | "physical"): ResolvedNodeFill {
    if (spec !== undefined && !isModuleFill(spec)) return resolveNodeFill(graph, spec, DEFAULT_NODE_FILL);
    const modules = this.stateModules;
    const wedges = this.pieWedges;
    if (!modules || !wedges) return { nodeFill: DEFAULT_NODE_FILL };
    if (spec) {
      if (!spec.color) return { nodeFill: DEFAULT_NODE_FILL }; // `{ by: "module" }` with no colour anywhere
      const palette = this.statePalette(spec.color);
      return { nodeFill: DEFAULT_NODE_FILL, nodeColors: moduleFillColors(this.levelModules()[level], spec.color, DEFAULT_NODE_FILL, palette), modulePalette: palette };
    }
    // No fill: the engine's own module colours — a state node its module's, a physical disc its dominant wedge's.
    const dominant = level === "state" ? null : this.levelModules().dominant;
    const css = !dominant ? moduleColors(modules, this.stateColorOpts) : Array.from({ length: graph.nodeCount }, (_, p) => wedges.color[dominant[p] ?? -1] ?? DEFAULT_NODE_FILL);
    return { nodeFill: DEFAULT_NODE_FILL, nodeColors: resolveNodeColors(graph, (i) => css[i] ?? DEFAULT_NODE_FILL) };
  }

  /**
   * Per-wedge RGBA of the physical view's pies for the current style (#494). The app's module colour reaches the
   * wedges whatever the node fill: `style({ moduleColor })`, else a `{ by: "module" }` fill's `color`; each wedge
   * takes its module's colour from the levels' {@link statePalette} (once per module). With neither, the wedges
   * keep their own colours ({@link StateNetworkOptions.pie}). Kept per style: O(wedges) once, never per frame.
   */
  private pieColors(): Uint8Array | null {
    const wedges = this.pieWedges;
    if (!wedges) return null;
    const spec = this.fillSpec();
    const fills = this.stateFillsFor(spec);
    if (fills.pie) return fills.pie;
    const total = wedges.end.length;
    const out = new Uint8Array(total * 4);
    const color = this.styleOpts.moduleColor ?? (isModuleFill(spec) ? spec.color : undefined);
    const palette = color ? this.statePalette(color) : null;
    const wedgeModule = palette ? this.levelModules().wedge : null;
    for (let w = 0; w < total; w++) {
      const m = wedgeModule ? (wedgeModule[w] ?? -1) : -1;
      const c: ArrayLike<number> = !palette ? rgbaBytes(wedges.color[w]!) : m >= 0 ? paletteRGBA(palette, m) : pathRGBA(palette, wedges.modulePath[w] ?? []);
      out.set(c, 4 * w);
    }
    fills.pie = out;
    return out;
  }

  /** The module each node of the state and the physical graph is coloured by, and each pie wedge's (#494), as
   *  indices into the state graph's interned modules, so one palette colours them all. Built once per state
   *  network: a state node's enclosing module; a physical node's dominant wedge's module, the one holding most of
   *  its flow (its only one, for a disc), and that wedge's index ({@link dominantWedges}; a tie goes to the lower
   *  module). O(state nodes + wedges + modules · depth); the path index is dropped when it returns. */
  private levelModules(): { state: NodeModules; physical: NodeModules; wedge: Int32Array; dominant: Int32Array } {
    if (this.stateNodeModules) return this.stateNodeModules;
    const sg = this.stateData;
    const records = this.stateModules;
    const wedges = this.pieWedges;
    const empty: NodeModules = { moduleOf: new Int32Array(0), paths: [] };
    if (!sg || !records || !wedges) return { state: empty, physical: empty, wedge: new Int32Array(0), dominant: new Int32Array(0) };
    const state = nodeModules(sg.state.nodeCount, records);
    const index = new Map<string, number>();
    for (let m = 0; m < state.paths.length; m++) index.set((state.paths[m] ?? []).join(","), m);
    // A wedge's path array is shared per module: look each one up once.
    const byPath = new Map<readonly number[], number>();
    const wedge = new Int32Array(wedges.end.length).fill(-1);
    for (let w = 0; w < wedge.length; w++) {
      const path = wedges.modulePath[w] ?? [];
      let m = byPath.get(path);
      if (m === undefined) byPath.set(path, (m = index.get(path.join(",")) ?? -1));
      wedge[w] = m;
    }
    const dominant = dominantWedges(wedges);
    const moduleOf = new Int32Array(sg.physicalCount).fill(-1);
    for (let p = 0; p < sg.physicalCount; p++) {
      const k = dominant[p] ?? -1;
      if (k >= 0) moduleOf[p] = wedge[k] ?? -1;
    }
    this.stateNodeModules = { state, physical: { moduleOf, paths: state.paths }, wedge, dominant };
    return this.stateNodeModules;
  }

  /** A plain network's {@link NodeModules} for a module fill (#494), built once per hierarchy; null without one. */
  private hierarchyModules(): NodeModules | null {
    const h = this.hierarchy;
    const graph = this.graph;
    if (!h || !graph) return null;
    if (this.hierarchyNodeModules?.hierarchy !== h) this.hierarchyNodeModules = { hierarchy: h, modules: nodeModules(graph.nodeCount, h.modules) };
    return this.hierarchyNodeModules.modules;
  }

  /**
   * A backend swap is about to destroy the outgoing backend and its WebGL device (#311). A GPU layout runs
   * on that device, so it moves now, while the device is alive: it frees its textures and fences there and
   * continues warm on the next backend's device once that has settled — the GPU again on WebGL (including
   * after an `"auto"` upgrade), else the CPU worker — with its remaining ticks and heat, or idle (alive for a
   * drag) if it had settled. The handle stays the same, so a drag in progress and the settle handler keep
   * working. A worker layout is not bound to a device and keeps running.
   */
  protected override onBeforeBackendSwap(): void {
    const device = (): Promise<import("@luma.gl/core").Device | null> => this.whenBackendSettled().then(() => this.gpuDevice());
    this.layoutHandle?.moveDevice?.(device());
    // A state network's parked layout (#495) runs on the same device: it moves too, and stays idle for a drag.
    const layouts = this.viewLayouts;
    if (layouts) for (const layout of [layouts.physical, layouts.state]) layout.handle?.moveDevice?.(device());
    this.otherLevel?.layout.handle?.moveDevice?.(device()); // the other state level's (#529)
  }

  /** Re-push instanced layers after a backend swap (the first install doesn't fire this). */
  protected onBackendSwapped(): void {
    this.rebuild();
  }
}

/** Create a {@link Network} engine on `host`. */
export function network(host: HTMLElement, opts: NetworkOptions = {}): Network {
  return new Network(host, opts);
}

/** `interactive({ hover })` for a Scene node layer (#519), whose datum is the glyph id: a custom hover draw gets the
 *  node's {@link NetworkHit} through `datumOf`, as on the WebGL lane; `true`, a style and `others` pass through. */
function sceneHover(hover: InteractiveLayerOptions<NetworkHit>["hover"], datumOf: (id: number) => NetworkHit): LayerSpec["hover"] {
  const { hovered: own, others } = hoverParts(hover);
  const hovered: HoverOption | undefined = typeof own === "function" ? (d, b) => { if (typeof d === "number") own(datumOf(d), b); } : own;
  return others ? { hovered: hovered === true ? undefined : hovered, others } : hovered;
}
