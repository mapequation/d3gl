import type { GroupBuffers, GroupBufferDelta, DrawableVector, StyleTables } from "./scene.js";
import type { Subpath } from "./path-context.js";

/** Transient, GPU/Canvas-ready point data. Owned by no one — built per repaint and discarded. */
export interface PointBatch {
  /** [x, y] per point, in projected world coords (pre view-transform). */
  positions: Float32Array;
  /** radius (reference px) per point. */
  radii: Float32Array;
  /** RGBA bytes per point (4 per point), parallel to positions. */
  colors: Uint8Array;
  /** number of points actually packed (after culling). */
  count: number;
}

/** One projected path feature, ready to draw. Canvas draws natively; WebGL tessellates per frame. */
export interface ProjectedPath {
  subpaths: Subpath[];
  fill: [number, number, number, number] | null;   // RGBA bytes; null = no fill
  stroke: [number, number, number, number] | null; // RGBA bytes; null = no stroke
  lineWidth: number;                                // 0 = no stroke geometry
}

/** Generalized transient pass-through payload (built per repaint, discarded). */
export interface DrawBatch {
  points: PointBatch | null;
  paths: ProjectedPath[] | null;
}

/** What a PassThroughSpec yields per datum (generalizes the point-only project()). */
export type DrawItem =
  | { kind: "points"; centers: [number, number][]; radius: number; color: string }
  | { kind: "path"; subpaths: Subpath[]; fill: string | null; stroke: string | null; lineWidth: number };

/** Identifies a pass-through layer to a backend (no retained geometry). */
export interface PassThroughLayer {
  name: string;
  sizeMode?: "world" | "screen";
  clipTo?: string;
}

/** View transform applied on top of project-once geometry: scale k, translate (x, y). */
export interface ViewTransform {
  k: number;
  x: number;
  y: number;
}

/**
 * A named layer's **vector view** — everything a CPU rasterizer or serializer needs, with no GPU
 * buffers. {@link RenderLayer} is this plus the buffers; the export-only stash a backend keeps for
 * `toSVG()` ({@link Backend.setExportLayers}, #200) is this alone, since instanced-lane content is
 * never uploaded as Scene geometry.
 */
export interface VectorLayer {
  name: string;
  drawables: DrawableVector[];
  /** Name of an earlier layer whose filled silhouette clips this one. */
  clipTo?: string;
  /**
   * "world" (default): geometry scales with zoom. "screen": constant pixel size — points and
   * anchored glyphs keep a constant radius/size around their projected anchor, and strokes
   * keep a constant pixel width about their world centerline. Applies to all geometry types.
   */
  sizeMode?: "world" | "screen";
}

/** One named layer handed to a backend: GPU buffers + the vector view + optional clip. */
export interface RenderLayer extends VectorLayer {
  buffers: GroupBuffers;
}

/**
 * An incremental append for one layer: only the drawables added at/after
 * `buffers.fromDrawable`. `buffers` are the delta GPU buffers (for WebGL), `drawables`
 * the matching new vector views (for Canvas/SVG draw-on-top). Index values in
 * `buffers` are group-absolute, so a backend whose buffers mirror the group appends
 * verbatim. `clipTo`/`sizeMode` mirror the layer's current settings.
 */
export interface RenderDelta {
  name: string;
  buffers: GroupBufferDelta;
  drawables: DrawableVector[];
  clipTo?: string;
  sizeMode?: "world" | "screen";
}

/**
 * Shader-driven highlight state for an instanced layer (#162). Passed to {@link Backend.styleInstancedLayer},
 * it maps to vertex-shader uniforms so hover/selection restyle costs **no** geometry rebuild:
 * - `hoverGroup` — the hovered node's group id (matched against each instance's `groups`); `-1` = none.
 * - `hoverInstances` — `[lo, hi)`: instances highlighted with the hover by their index in the layer
 *   (#476 — an open module's drawn members, one contiguous run of the frontier); `[0, 0]` = none.
 * - `dimActive` / `dimOpacity` — fade every non-highlighted instance's alpha by `dimOpacity` when active.
 * - `recolor` — RGB (0..1) a highlighted instance is tinted toward, preserving luminance (so a weight-
 *   encoded link keeps its weight); `null`/absent ⇒ highlighted instances keep their colour (e.g. nodes).
 * - `selected` — optional per-instance flag buffer (0/1) to upload in place (a selection change), instead
 *   of re-emitting the layer. Length must equal the layer's instance count.
 */
export interface InstancedHighlight {
  hoverGroup?: number;
  hoverInstances?: [number, number];
  dimActive?: boolean;
  dimOpacity?: number;
  recolor?: [number, number, number] | null;
  selected?: Uint8Array;
}

/** SoA for a batch of instanced circles (e.g. network nodes). Plain typed arrays. */
export interface InstancedCirclesData {
  /** [x, y] world coords per circle, length `2 * count`. */
  centers: Float32Array;
  /** radius per circle, length `count`. */
  radii: Float32Array;
  /** RGBA bytes per circle, length `4 * count`. */
  colors: Uint8Array;
  /**
   * Optional flow-border ring (#104 N6): per-circle thickness as a fraction of the radius
   * (`0`/absent ⇒ no ring, a plain filled disc), length `count`.
   */
  borders?: Float32Array;
  /** Optional RGBA ring colour bytes per circle, length `4 * count`. Paired with {@link borders}. */
  borderColors?: Uint8Array;
  /** {@link borders} are ring widths in screen px, the same at every zoom (#495), instead of fractions of the
   *  radius: a thin outline of a world-sized disc. The zoom is applied where the ring is drawn (a shader uniform on
   *  WebGL, the bake on the vector paths), so no column is rewritten per frame. */
  bordersPx?: boolean;
  /** Optional per-instance **group id** for shader-driven highlight (#162): the node id a circle is,
   *  so the vertex shader can match `u_hoverGroup` / index the selected set. Length `count`. */
  groups?: Float32Array;
  /** Optional second per-instance group id (#494): the circle is also lit while this group is hovered — a
   *  state network's state node while its physical container is. Length `count`; absent ⇒ none. */
  groups2?: Float32Array;
  /** Optional per-instance **selected flag** (0/1) for shader-driven dim/recolour (#162). Length `count`. */
  selected?: Uint8Array;
  /**
   * Optional per-circle offset from its centre (#509), in the layer's size units: the circle is drawn at
   * `project(centre) + offset` px in `screen` mode and at `centre + offset` in `world` mode. Length `2 * count`;
   * absent ⇒ no offset, with no buffer and no upload. Uploaded only when the array is a new object, so hand a new
   * array to change it; a reference-stable column costs nothing per frame.
   */
  offsets?: Float32Array;
  /**
   * The instances whose {@link offsets} were rewritten in place since the last emit of this layer (#509), as flat
   * `[start, end)` instance ranges: only those are uploaded, when `offsets` is the array the layer already holds
   * (a state node drag moves one state node, not the column). Ignored with a new array, which uploads whole.
   */
  offsetsChanged?: Uint32Array;
  count: number;
}

/**
 * SoA for a batch of instanced **headless** lines (e.g. undirected network links); straight, or bent via
 * {@link bends}. A `lines` layer never draws a head: a directed link with its head is an `arrows` layer
 * ({@link InstancedArrowsData}), a one-sided one a `half-arrows` layer ({@link InstancedHalfArrowsData}).
 */
export interface InstancedLinesData {
  /** [x, y] world source per line, length `2 * count`. */
  sources: Float32Array;
  /** [x, y] world target per line, length `2 * count`. */
  targets: Float32Array;
  /** width per line, length `count`. */
  widths: Float32Array;
  /** RGBA bytes per line, length `4 * count`. */
  colors: Uint8Array;
  /**
   * Optional per-line **bend** (#104 N6c): the quadratic-bezier control offset ⟂ to the chord, as a
   * fraction of chord length (`0`/absent ⇒ straight). Length `count`.
   */
  bends?: Float32Array;
  /**
   * Path samples (M) for the strip — `2` (straight, default) up to ~16–32 for a smooth bend. A draw
   * setting, not per-instance; bent layers raise it, straight layers keep `2` to stay cheap at scale.
   */
  samples?: number;
  /** Per-instance highlight group (#162): the link's **source** node id, matched against `u_hoverGroup`
   *  / used to index the selected set so the vertex shader recolours a highlighted node's links. Length `count`. */
  groups?: Float32Array;
  /** The link's **target** node id (#162) — the OTHER endpoint, so an undirected hover matches incident
   *  links on either side; `-1`/absent for directed links (matched on `groups`/source alone). Length `count`. */
  groups2?: Float32Array;
  /** Per-instance selected flag (0/1) for shader-driven dim/recolour (#162). Length `count`. */
  selected?: Uint8Array;
  /**
   * **Indexed draw** (#447): with `index`, the style arrays above (everything but `sources`/`targets`,
   * `groups`/`groups2`/`selected` included) are instead per-**edge** tables of `tableCount` entries, kept
   * resident on the GPU and re-uploaded only when an array reference changes; `index` lists the edges to
   * draw — `count` of them, one instance each, whose pick id is its edge id — and `sources`/`targets` stay
   * per instance (the listed edges' ends, which move with the layout). Edge ids must be below 2^24 (float-exact).
   */
  index?: Float32Array;
  tableCount?: number;
  /** Indexed draw only: a per-instance alpha multiplier (the cross-fade band); absent = 1. Length `count`. */
  fade?: Float32Array;
  /**
   * Optional per-instance offsets of the two ends (#509), in the layer's size units: an end is drawn at
   * `project(P) + offset` px in `screen` mode and at `P + offset` in `world` mode; the bend and the setbacks follow
   * the offset ends. Length `2 * count` each; absent ⇒ no offset, with no buffer and no upload. Uploaded only when
   * the array is a new object. Plain draws only: an indexed draw (`index`) takes no offsets.
   */
  sourceOffsets?: Float32Array;
  targetOffsets?: Float32Array;
  /** The instances whose end offsets were rewritten in place since the last emit (#509), as flat `[start, end)`
   *  ranges, uploaded alone while the arrays are the ones the layer holds (see `InstancedCirclesData.offsetsChanged`). */
  endOffsetsChanged?: Uint32Array;
  count: number;
}

/**
 * SoA for a batch of instanced **whole arrows** (#542, directed links): every field of {@link InstancedLinesData},
 * each arrow drawn as ONE shape, the shaft trimmed at the head's base plus the head (`core/arrowhead.ts`), so a
 * translucent link does not double-blend where they meet. The tip sits {@link radii} back from the target along the
 * curve's own end tangent (a bent link's head follows its curve); the head is `2·arrowSize` long and reaches half
 * the line width plus `2·√width` out on each side.
 */
export interface InstancedArrowsData extends InstancedLinesData {
  /** Arrow size, in the layer's size units like the widths: the head is `2·arrowSize` long. One value per layer
   *  (a uniform). */
  arrowSize: number;
  /** The target node's radius per arrow (per edge with `index`), in size units: the tip's setback from the
   *  target. Uploaded only when the array is a new object. */
  radii: Float32Array;
}

/**
 * SoA for a batch of instanced **half-arrow** links (#104 N6) — the "map of networks" directed-link
 * glyph: one filled shape per link, pinched to the source centre and ending in a barbed arrowhead on
 * the target boundary, bowed around a shared centre curve (see network/half-link.ts). All world units.
 */
export interface InstancedHalfArrowsData {
  /** [x, y] world source centre per link, length `2 * count`. */
  sources: Float32Array;
  /** [x, y] world target centre per link, length `2 * count`. */
  targets: Float32Array;
  /** [r0, r1] source/target node radii per link, length `2 * count` (the tip lands on r1). */
  radii: Float32Array;
  /** [width, oppositeWidth] per link, length `2 * count` (opposite width spaces the source foot). */
  widths: Float32Array;
  /** Bend per link (⟂ offset as a fraction of the chord, #296; sign picks the bow side), length `count`. */
  bends: Float32Array;
  /** RGBA bytes per link, length `4 * count`. */
  colors: Uint8Array;
  /** Path samples (M) per bezier edge of the strip; a draw setting, not per-instance. Default 24. */
  samples?: number;
  /** Per-instance highlight group (#162): the link's **source** node id. Length `count`. */
  groups?: Float32Array;
  /** The other endpoint (target) id for undirected hover (#162); `-1`/absent when unused. Length `count`. */
  groups2?: Float32Array;
  /** Per-instance selected flag (0/1) for shader-driven dim/recolour (#162). Length `count`. */
  selected?: Uint8Array;
  /**
   * **Indexed draw** (#447): with `index`, the style arrays above (everything but `sources`/`targets`,
   * `groups`/`groups2`/`selected` included) are instead per-**edge** tables of `tableCount` entries, kept
   * resident on the GPU and re-uploaded only when an array reference changes; `index` lists the edges to
   * draw — `count` of them, one instance each, whose pick id is its edge id — and `sources`/`targets` stay
   * per instance (the listed edges' ends, which move with the layout). Edge ids must be below 2^24 (float-exact).
   */
  index?: Float32Array;
  tableCount?: number;
  /** Indexed draw only: a per-instance alpha multiplier (the cross-fade band); absent = 1. Length `count`. */
  fade?: Float32Array;
  /**
   * Optional per-instance offsets of the two ends (#509), in the layer's size units: an end is drawn at
   * `project(P) + offset` px in `screen` mode and at `P + offset` in `world` mode; the bend and the setbacks follow
   * the offset ends. Length `2 * count` each; absent ⇒ no offset, with no buffer and no upload. Uploaded only when
   * the array is a new object. Plain draws only: an indexed draw (`index`) takes no offsets.
   */
  sourceOffsets?: Float32Array;
  targetOffsets?: Float32Array;
  /** The instances whose end offsets were rewritten in place since the last emit (#509), as flat `[start, end)`
   *  ranges, uploaded alone while the arrays are the ones the layer holds (see `InstancedCirclesData.offsetsChanged`). */
  endOffsetsChanged?: Uint32Array;
  count: number;
}

/**
 * SoA for a batch of instanced **self-link loops** (#505, #542, `core/loop-drop.ts`): one loop per instance, a
 * teardrop on its node drawn as ONE shape. A loop leaves its node's rim at its start, runs straight out, bends round
 * on a cubic and comes back straight to the rim at its end, where it ends as {@link InstancedLoopHead.head} says.
 * With `r` the distance from the centre to the rim ends and `u0` / `u1` the unit directions to them, the straight
 * pieces run from the centre to `E_k = centre + (r + h)·u_k` (drawn from the rim out) and the cubic is `E0`,
 * `E0 + ℓ·u0`, `E1 + ℓ·u1`, `E1` with `ℓ = legLength·r`; `h = max(2·arrowSize, 10·∛width)` in every variant (see
 * {@link InstancedLoopHead}), so the path is the same with or without a head.
 * Plain draws only: no `index`, so every column is per loop.
 */
export interface InstancedLoopColumns {
  /** [x, y] world centre of each loop's node, length `2 * count`. Uploaded whole every update, as line positions are,
   *  unless {@link offsetsChanged} is given while this is the array the layer holds: then only those ranges (none for
   *  an empty array). */
  centers: Float32Array;
  /**
   * Where each loop leaves its node: the rim point as an offset from its centre (#509), in the layer's size units —
   * drawn at `project(centre) + offset` px in `screen` mode and at `centre + offset` in `world` mode. Length
   * `2 * count`. Uploaded only when the array is a new object, or by {@link offsetsChanged}.
   */
  startOffsets: Float32Array;
  /** Where each loop comes back to its node (the head's tip, on the rim), as {@link startOffsets}. The two ends sit
   *  {@link spread} apart round the centre: the loop's centre is recovered from them. Length `2 * count`. */
  endOffsets: Float32Array;
  /** The loops whose {@link centers} / {@link startOffsets} / {@link endOffsets} were rewritten in place since the last emit (#509), as
   *  flat `[start, end)` ranges, uploaded alone while the arrays are the ones the layer holds (see
   *  `InstancedCirclesData.offsetsChanged`). */
  offsetsChanged?: Uint32Array;
  /** Line width per loop, in the layer's size units; length `count`. */
  widths: Float32Array;
  /** RGBA bytes per loop, length `4 * count`. */
  colors: Uint8Array;
  /** The length of the loops' cubic arms `ℓ`, in multiples of each loop's radius `r` (the centre-to-rim distance).
   *  One value per layer (a uniform). Absent ⇒ 1 (`LOOP_LEG`). */
  legLength?: number;
  /** The angle between each loop's two straight pieces at the centre, in radians: the angle between its rim ends.
   *  One value per layer (a uniform). Absent ⇒ 25° (`LOOP_SPREAD`). */
  spread?: number;
  /** Path samples (M) along the cubic; a draw setting, not per-instance. Default 2. */
  samples?: number;
  /** Per-loop highlight group (#162): the loop's node id. Length `count`. */
  groups?: Float32Array;
  /** Per-loop selected flag (0/1) for shader-driven dim/recolour (#162). Length `count`. */
  selected?: Uint8Array;
  count: number;
}

/** How every loop of an {@link InstancedLoopsData} layer ends (#542), and its arrow size. One per layer. */
export interface InstancedLoopHead {
  /** The end: `"none"` a stroked loop, back at the centre; `"arrow"` the line-style arrowhead, `2·arrowSize` long, its
   *  tip on the rim (filled, shaft and head one outline); `"half"` the half-arrow band (one width on the outside) and
   *  its one-sided head, `10·∛width` long, filled. */
  head: "none" | "arrow" | "half";
  /** Arrow size, in the layer's size units, whatever the head: each loop's straight pieces run
   *  `h = max(2·arrowSize, 10·∛width)` past the rim, long enough for either head, which sits at the piece's end. */
  arrowSize: number;
}

/** SoA for instanced self-link loops: the columns ({@link InstancedLoopColumns}) and the head
 *  ({@link InstancedLoopHead}). */
export type InstancedLoopsData = InstancedLoopColumns & InstancedLoopHead;

/**
 * SoA for a batch of instanced **pie wedges** (#171) — the physical-view glyph for a state network's
 * overlapping module membership. **One instance per wedge** (not per pie): a wedge is an angular
 * `[startFrac, endFrac]` sector of a disc, so a physical node spanning `w` modules contributes `w`
 * wedge instances sharing a centre/radius. Reuses the circle's quad+SDF-disc positioning; the fragment
 * discards outside the disc **and** outside the wedge's angular range, so there is no per-fragment loop
 * and no wedge texture — it draws in one instanced call and updates in place like {@link InstancedCirclesData}.
 * (Single-module physical nodes stay on the {@link InstancedCirclesData} lane as solid discs.)
 */
/** SoA for instanced pie wedges. On an update the WebGL layer re-uploads a column only when it is a different
 *  array from the last one it uploaded (#494), so hand a new array to change a column; never mutate one in place. */
export interface InstancedPieData {
  /** [x, y] world centre per wedge (a pie's wedges share a centre), length `2 * count`. */
  centers: Float32Array;
  /** radius per wedge, length `count`. */
  radii: Float32Array;
  /** [startFrac, endFrac] angular range in `[0, 1]` per wedge (cumulative fractions), length `2 * count`. */
  angles: Float32Array;
  /** RGBA bytes per wedge, length `4 * count`. */
  colors: Uint8Array;
  /** Per-wedge outer band as a fraction of its radius (#507): from `radius · (1 − border)` out to `radius`
   *  the wedge is drawn in its own colour with RGB × {@link InstancedPieData.borderDarken}, so a node's
   *  flow border shows each wedge's darker shade. Length `count`; absent: no band. */
  borders?: Float32Array;
  /** The RGB factor of the band ({@link InstancedPieData.borders}); default 1 (no darkening). */
  borderDarken?: number;
  /** Per-instance highlight group (#162) = the wedge's **physical node id**, so a hover/select lights the
   *  whole pie (all its wedges share the id). Length `count`. */
  groups?: Float32Array;
  /** Per-instance selected flag (0/1) for shader-driven dim/recolour (#162). Length `count`. */
  selected?: Uint8Array;
  count: number;
}

/**
 * A named GPU-instanced primitive layer — the network rendering lane (#100).
 *
 * The link primitives (#542): `lines` are headless lines, `arrows` whole arrows (shaft + head as one shape), and
 * `half-arrows` one-sided arrows; `loops` are self-link loops ({@link InstancedLoopsData}).
 *
 * `pickable` (#141) opts a link layer into the GPU-readback pick pass: the backend also builds an
 * id-encoded pick model (one extra Model, no extra instance buffers — the id is `gl_InstanceID`) and
 * renders it into an offscreen pick FBO, so {@link Backend.pickInstanced} resolves a screen pixel to
 * the topmost link instance. Only the link primitives (lines/arrows/half-arrows/loops) carry it; nodes
 * (circles, pie) are CPU-picked exactly on the screen-bounded frontier and never enter the GPU pick pass.
 */
/** A link layer's `pickBase` (#447) offsets its instances' pick ids, so two pickable link layers decode to disjoint ids. */
export type InstancedLayer =
  | { name: string; sizeMode?: "world" | "screen"; primitive: "circles"; circles: InstancedCirclesData }
  | { name: string; sizeMode?: "world" | "screen"; primitive: "pie"; pie: InstancedPieData }
  | { name: string; sizeMode?: "world" | "screen"; primitive: "lines"; pickable?: boolean; pickBase?: number; lines: InstancedLinesData }
  | { name: string; sizeMode?: "world" | "screen"; primitive: "arrows"; pickable?: boolean; pickBase?: number; arrows: InstancedArrowsData }
  | { name: string; sizeMode?: "world" | "screen"; primitive: "half-arrows"; pickable?: boolean; pickBase?: number; halfArrows: InstancedHalfArrowsData }
  | { name: string; sizeMode?: "world" | "screen"; primitive: "loops"; pickable?: boolean; pickBase?: number; loops: InstancedLoopsData };

/**
 * One backend-rendered text label (#105 N7b-2). Positioned in **screen pixels** (the caller projects
 * the world anchor and applies the view transform) and drawn at a **constant pixel** font, so labels
 * stay readable at any zoom — re-pushed each `setTransform`, like the HTML overlay it mirrors. Drawn
 * live by the SVG (`<text>`) and Canvas (`fillText`) backends; the WebGL backend keeps the HTML overlay
 * on screen (GPU/MSDF text is #69) but retains the set for export (#219), so labels survive
 * `toSVG()`/`toPNG()` on all three backends.
 */
export interface TextData {
  /** Screen-space anchor (CSS px). Horizontal placement relative to it follows {@link align}; the text
   *  is vertically centred on it (baseline middle). */
  x: number;
  y: number;
  text: string;
  /** CSS font shorthand, e.g. `"600 11px sans-serif"`. Defaults to `"12px sans-serif"`. */
  font?: string;
  /** CSS fill colour. Defaults to black. */
  color?: string;
  /** 0–1 opacity (e.g. an LOD cross-fade alpha). Defaults to 1. */
  opacity?: number;
  /** Which side of `x` the text runs from (`"start"`/`"middle"`/`"end"`). Defaults to `"start"`. */
  align?: "start" | "middle" | "end";
  /** Clockwise rotation in radians about (`x`, `y`) (#580): the text runs along the rotated axis, as
   *  the WebGL overlay draws an oriented label. Defaults to 0 (horizontal). */
  rotation?: number;
  /** A halo stroked behind the fill for legibility on busy backgrounds — the same halo the WebGL
   *  overlay strokes in CSS (#571). `width` is the half-stroke in px; 0 draws none. Joins are miter,
   *  limited to {@link TEXT_HALO_MITER_LIMIT}. */
  halo?: { color: string; width: number };
}

/**
 * The miter limit of every label halo: Canvas `miterLimit`, SVG `stroke-miterlimit` and the WebGL
 * overlay's CSS. Halos join miter on every backend because Chromium strokes HTML text with miter joins
 * at this limit and ignores `stroke-linejoin` there, so the overlay can't draw any other join (#571).
 */
export const TEXT_HALO_MITER_LIMIT = 4;

/**
 * The one label shown in full while its glyph is hovered (#496): a {@link TextData} of `width` × `height`
 * px on a solid chip ({@link hoverChip}), so it covers the trimmed twin drawn beneath it. Set and cleared
 * on its own, never through the placed set.
 */
export interface HoverText {
  text: TextData;
  width: number;
  height: number;
}

/**
 * The chip under a {@link HoverText}, in the text's own frame: `x`/`y` are relative to the text's anchor,
 * before its `rotation` about that anchor, so a backend turns the chip as it turns the text (#585). `pad` is
 * how far the chip reaches past each end of the text.
 */
export function hoverChip({ text, width, height }: HoverText): { x: number; y: number; width: number; height: number; pad: number; color: string } {
  const pad = text.halo?.width ?? 2;
  const left = text.align === "middle" ? -width / 2 : text.align === "end" ? -width : 0;
  return { x: left - pad, y: -height / 2 - 1, width: width + 2 * pad, height: height + 2, pad, color: text.halo?.color ?? "#fff" };
}

/** A renderer for a Scene, implemented per target (WebGL / Canvas / SVG). */
export interface Backend {
  setLayers(layers: RenderLayer[]): void;
  updateLayer(name: string, layer: RenderLayer): void;
  /**
   * The highlight-overlay slot (#519), optional: the engine's hover/`highlight()` overlays, kept apart
   * from {@link setLayers}' scene layers so a hover change repaints only them. A backend that has it is
   * handed the overlays here (never in `setLayers`) and draws them after the scene on every `render()`;
   * {@link renderOverlays} repaints only the overlays (Canvas puts back the pixels kept under the old
   * ones and keeps the rectangle under the new; SVG rewrites one group), O(overlay drawables) instead of
   * O(scene). `toSVG()` exports them after the scene layers, as WebGL's export of its overlay layers does. WebGL leaves it unimplemented: its
   * overlays are ordinary layers re-uploaded in place (#218) and a frame redraws everything anyway.
   */
  setOverlays?(layers: readonly RenderLayer[]): void;
  /** Repaint only the overlays set by {@link setOverlays}. Both are implemented together or not at all. */
  renderOverlays?(): void;
  /**
   * Styles-only fast path (optional): the per-drawable color/flag tables changed but
   * geometry did not (recolor / dim / show-hide). `drawables` is the refreshed vector
   * view (same drawables, same order) so vector-reading consumers (Canvas redraw, SVG
   * serialize, toSVG export) stay in sync with the raster output. Backends without it
   * are driven through `updateLayer` (full re-upload).
   *
   * `drawables` may be omitted (`undefined`): the caller does this on a backend that doesn't
   * render from the vector view (see {@link stylesNeedDrawables}) to skip an O(n) rebuild on a
   * hot path (e.g. per-frame declutter). Such a backend must keep its previously-stored vector
   * view; consumers that read it (e.g. `toSVG`) may then lag the tables until the next update
   * that does pass `drawables`.
   */
  updateLayerStyles?(name: string, tables: StyleTables, drawables?: DrawableVector[]): void;
  /**
   * Whether {@link updateLayerStyles} actually *renders* from its `drawables` argument (Canvas
   * and SVG repaint from the vector view) vs. only stashing it for export (WebGL draws from the
   * GPU flag/color tables). When `false`, the engine may omit `drawables` on hot paths. Absent
   * ⇒ treated as `true` (safe default: always pass the vector view).
   */
  readonly stylesNeedDrawables?: boolean;
  /**
   * True once the browser has taken the backend's WebGL context away (#599): the backend draws nothing
   * from then on, so the engine treats it as not current and replaces it. Absent means never lost (Canvas, SVG).
   */
  readonly contextLost?: boolean;
  /**
   * Flags-only fast path (optional): ONLY the per-drawable visibility flags changed —
   * colours and geometry did not (the per-frame declutter show/hide, #208). `flags` is a
   * LIVE view of the Scene's persistent flags table (one byte per drawable, drawableId-
   * indexed, bit 0 = visible), passed by REFERENCE: the caller allocates and copies
   * nothing per frame, and the view's contents stay current until the layer's drawable
   * set changes — which always reaches the backend as a `setLayers`/`updateLayer`/
   * `appendToLayer` call first. Backends must not mutate it. Backends without this
   * method are driven through the `updateLayerStyles` path (full tables).
   */
  updateLayerFlags?(name: string, flags: Uint8Array): void;
  /**
   * Append-only fast path (optional). Same observable result as a full re-upload,
   * but the backend uploads/draws only the appended tail (`delta`) — O(new) instead
   * of O(total). Backends that don't implement it are driven via `updateLayer`
   * (full re-upload); the engine still calls `updateLayer` for non-append changes.
   */
  appendToLayer?(delta: RenderDelta): void;
  /** Register/replace a pass-through layer (no buffers). Backends opt in. */
  setPassThroughLayer?(layer: PassThroughLayer): void;
  /** Remove a pass-through layer. */
  removePassThroughLayer?(name: string): void;
  /**
   * Draw a batch into the layer's accumulation buffer.
   * `mode: "replace-first"` clears the layer's buffer first (start of a full repaint),
   * `"replace-rest"` continues a chunked full repaint without clearing,
   * `"append"` draws on top (incremental).
   */
  drawPassThrough?(name: string, batch: DrawBatch, mode: "replace-first" | "replace-rest" | "append"): void;
  /** Snapshot current accumulation for snapshot-pan (called on interaction start). */
  snapshotPassThrough?(): void;
  /** True if this backend supports pass-through (canvas/webgl yes, svg no). */
  readonly supportsPassThrough?: boolean;
  /**
   * Register/replace a GPU-instanced primitive layer (the network rendering lane).
   * Optional — only the WebGL backend implements it; other backends omit it, so network
   * instanced rendering is WebGL-only (small-N / export go through the PathContext emitter).
   */
  setInstancedLayer?(layer: InstancedLayer): void;
  /**
   * Update an instanced layer in place when the primitive supports it, or fall back to
   * destroy+recreate otherwise. Optional — only the WebGL backend implements it; when absent,
   * `emitInstancedLane` falls back to `setInstancedLayer`. All four primitive types
   * (circles/lines/arrows/half-arrows) now support in-place `update()` — falling back to
   * recreate only when a structural property changes (e.g. `samples` or `half` flag on
   * arrows/lines) or the primitive type itself changes.
   */
  updateInstancedLayer?(layer: InstancedLayer): void;
  /** Remove an instanced primitive layer by name. */
  removeInstancedLayer?(name: string): void;
  /**
   * Move the named instanced layers, in this order, after every other instanced layer (the draw order), with
   * no GPU work — so a lane whose set of layers changed keeps the ones that persist (and their uploaded data)
   * rather than recreating them to re-establish its order. Optional; without it the engine recreates the lane's layers.
   */
  orderInstancedLayers?(names: readonly string[]): void;
  /**
   * Shader-driven selection/hover styling for an instanced layer (#162) — applies the highlight WITHOUT
   * rebuilding geometry, so a hover is just a uniform change (no CPU rebuild, no GPU re-upload) even on a
   * full-graph (LOD-off) draw. Sets the given uniforms; when `selected` is present, updates only that
   * per-instance flag buffer. No-op when the layer/backend doesn't support it. WebGL-only.
   */
  styleInstancedLayer?(name: string, highlight: InstancedHighlight): void;
  /**
   * GPU-readback pick (#141): resolve a screen point (CSS px) to the topmost `pickable` instanced
   * link instance by reading its id-encoded colour from an offscreen pick FBO. Returns the decoded
   * instance index (`gl_InstanceID` within the pickable link layers, which the network emits in edge
   * order), `-1` for background (no link), or `undefined` when unsupported or no pickable layer is
   * registered. `exact: false` (hover) uses double-buffered async PBO readback — returns the *previous*
   * pointer position's result with no GPU pipeline stall; `exact: true` (click) reads synchronously at
   * (x, y). WebGL-only; other backends omit it (network instanced rendering is WebGL-only).
   */
  pickInstanced?(x: number, y: number, exact: boolean): number | undefined;
  /**
   * Set the screen-space text labels to draw on top of the scene (#105 N7b-2). Optional — the SVG
   * (`<text>`) and Canvas (`fillText`) backends implement it and render the set live, so the engine
   * routes labels here (instead of the HTML overlay) and they appear in `toSVG()`/`toPNG()`. The WebGL
   * backend implements it as an **export-only stash** (see {@link textLayerMode}): the set is retained
   * for `toPNG()`/`toSVG()` but never drawn to screen — the engine keeps the HTML overlay live and
   * pushes the placed set only at export time (#219). Replaces the whole set; pass `[]` to clear.
   */
  setTextLayer?(texts: readonly TextData[]): void;
  /**
   * The one-label hover slot (#496), optional: show `hover` in full over the placed labels, or clear it
   * (`null`). **O(1) in the placed labels:** the placed set is not re-pushed and not re-serialized. SVG
   * writes one dedicated element; Canvas paints the chip and text over the live canvas and restores the
   * small rectangle under them on clear (no repaint of the scene). Not called on an export-only text
   * backend (WebGL: the HTML overlay shows the hovered label).
   */
  setHoverText?(hover: HoverText | null): void;
  /**
   * How {@link setTextLayer} text is rendered (#219). `"live"` (default when absent): the backend
   * draws the set on screen (SVG `<text>` / Canvas `fillText`), so the engine routes labels away from
   * the HTML overlay and re-pushes them each `setTransform`. `"export-only"` (WebGL): the backend only
   * retains the set for `toPNG()`/`toSVG()` — the engine must keep its own live label rendering (the
   * HTML overlay) and needs to push the set only when exporting, NOT per transform (zero per-frame cost).
   */
  readonly textLayerMode?: "live" | "export-only";
  /**
   * Export-only **vector stash** for content this backend draws outside the retained Scene (#200) —
   * the GPU-instanced lanes (network glyphs/links, decluttered plot points). Implemented by the WebGL
   * backend only: the layers are never rendered (the GPU already drew them), they are appended after
   * the retained layers in {@link toSVG} so the export shows the same view the screen does. The engine
   * pushes them at export time alone — like the {@link setTextLayer} stash, this costs nothing per
   * frame. Replaces the whole set; pass `[]` to clear. Absent on Canvas/SVG, which have no instanced
   * lanes (those backends draw the same content as retained Scene layers, already in their export).
   */
  setExportLayers?(layers: readonly VectorLayer[]): void;
  setTransform(t: ViewTransform): void;
  /**
   * Resize the rendering surface to a new CSS size (px). Re-reads the device pixel ratio
   * and reconciles the backing buffer / framebuffers; the engine re-pushes layers and
   * re-renders afterwards. A no-op when the size is unchanged.
   */
  resize(width: number, height: number): void;
  render(): void;
  toPNG(): string;
  toSVG(): string;
  destroy(): void;
}
