import { TEXT_HALO_MITER_LIMIT, type VectorLayer, type ViewTransform, type DrawableVector, type TextData, type HoverText } from "../core/index.js";
import { SvgPathContext } from "./svg-context.js";

function rgba([r, g, b, a]: readonly [number, number, number, number]): string {
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(4)})`;
}

function escapeXml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/** The group attributes every label inherits: a halo stroke painted behind the fill, joined as the WebGL
 *  overlay joins it (#571). Set once per group, not per `<text>`, since the SVG backend re-serializes
 *  the placed labels on every pan/zoom. */
const TEXT_GROUP = ` stroke-linejoin="miter" stroke-miterlimit="${TEXT_HALO_MITER_LIMIT}" paint-order="stroke"`;

/** Serialize screen-space text labels (#105 N7b-2) to `<text>` elements (coords already in screen px,
 *  so no view-transform wrapper), in a group carrying {@link TEXT_GROUP}. */
export function serializeTexts(texts: readonly TextData[]): string {
  if (texts.length === 0) return "";
  return `<g${TEXT_GROUP}>${textElements(texts)}</g>`;
}

function textElements(texts: readonly TextData[]): string {
  const els = texts.map((td) => {
    const anchor = td.align === "middle" ? "middle" : td.align === "end" ? "end" : "start";
    const fill = td.color ?? "#000";
    const op = td.opacity != null && td.opacity < 1 ? ` opacity="${td.opacity.toFixed(3)}"` : "";
    const halo = td.halo && td.halo.width > 0 ? ` stroke="${td.halo.color}" stroke-width="${td.halo.width * 2}"` : "";
    // A rotated label (#580) turns about its anchor; SVG's rotate() takes clockwise degrees.
    const rotate = td.rotation ? ` transform="rotate(${Number(((td.rotation * 180) / Math.PI).toFixed(3))} ${td.x} ${td.y})"` : "";
    return `<text x="${td.x}" y="${td.y}" text-anchor="${anchor}" dominant-baseline="central"${rotate} style="font:${td.font ?? "12px sans-serif"}" fill="${fill}"${halo}${op}>${escapeXml(td.text)}</text>`;
  });
  return els.join("");
}

/** The hovered label (#496): a solid chip under the text, so it covers the trimmed label beneath. */
export function serializeHoverText(h: HoverText | null): string {
  if (!h) return "";
  const { text: td, width, height } = h;
  const pad = td.halo?.width ?? 2;
  const left = td.align === "middle" ? td.x - width / 2 : td.align === "end" ? td.x - width : td.x;
  const chip = `<rect x="${left - pad}" y="${td.y - height / 2 - 1}" width="${width + 2 * pad}" height="${height + 2}" fill="${td.halo?.color ?? "#fff"}"/>`;
  return `<g${TEXT_GROUP}>${chip}${textElements([td])}</g>`;
}

function pathD(d: DrawableVector): string {
  const ctx = new SvgPathContext();
  for (const s of d.subpaths) {
    const p = s.points;
    if (p.length < 2) continue;
    ctx.moveTo(p[0]!, p[1]!);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i]!, p[i + 1]!);
    if (s.closed) ctx.closePath();
  }
  return ctx.toPath();
}

/** Path d-string for an anchored glyph at a constant pixel size: each vertex offset from
 *  the anchor is kept as-is around the anchor's projected screen position (ox, oy). */
function pathDScreen(d: DrawableVector, ax: number, ay: number, ox: number, oy: number): string {
  const ctx = new SvgPathContext();
  for (const s of d.subpaths) {
    const p = s.points;
    if (p.length < 2) continue;
    ctx.moveTo(ox + (p[0]! - ax), oy + (p[1]! - ay));
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(ox + (p[i]! - ax), oy + (p[i + 1]! - ay));
    if (s.closed) ctx.closePath();
  }
  return ctx.toPath();
}

/** SVG stroke attributes (color, width, join, miter limit, butt cap) matching the WebGL
 *  stroke geometry + the Canvas backend. SVG's own defaults differ (miter limit 4), so set
 *  them explicitly. Empty string when the drawable has no visible stroke. */
function strokeAttrs(d: DrawableVector, width: number): string {
  if (!(d.stroke[3] > 0 && d.lineWidth > 0)) return "";
  const miter = d.lineJoin === "miter" ? ` stroke-miterlimit="${d.miterLimit}"` : "";
  return ` stroke="${rgba(d.stroke)}" stroke-width="${width}" stroke-linejoin="${d.lineJoin}" stroke-linecap="${d.lineCap}"${miter}`;
}

/** Render one drawable's fill/stroke attributes as a string of SVG elements. */
function drawableElements(d: DrawableVector): string {
  const fill = d.fill[3] > 0 ? rgba(d.fill) : "none";
  const sa = strokeAttrs(d, d.lineWidth);
  if (d.circles.length > 0) {
    // Circle drawable: emit a <circle> per center.
    return d.circles
      .map((c) => `<circle cx="${c.x}" cy="${c.y}" r="${c.r}" fill="${fill}"${sa} />`)
      .join("");
  }
  // Path drawable.
  return `<path d="${pathD(d)}" fill="${fill}"${sa} />`;
}

/**
 * The serialized pieces of the scene body, split by how they relate to the view
 * transform so a backend can update the transform cheaply:
 * - `defs`: clipPath defs (world coords; transform-independent).
 * - `world`: drawables in world coordinates, meant to sit inside a single
 *   `<g transform="…">` — so a pan/zoom is just that group's `transform` attribute.
 * - `screen`: screen-sizeMode content (constant-pixel circles/glyphs) with the
 *   transform BAKED into coordinates; it must be re-serialized when the view moves.
 * - `hasScreen`: true if any layer is screen sizeMode — i.e. `world`/stroke widths
 *   also depend on the transform, so the whole body must be re-serialized on a move
 *   (no O(1) transform fast path). False ⇒ `world` is transform-independent.
 */
export function svgBody(
  layers: readonly VectorLayer[],
  t: ViewTransform,
  /** Where a layer's `clipTo` source is looked up (the hover overlays clip to a scene layer, #519). */
  clipSources: readonly VectorLayer[] = layers,
): { defs: string; world: string; screen: string; hasScreen: boolean } {
  const defs: string[] = [];
  const groups: string[] = [];
  const screenCircleGroups: string[] = [];
  buildGroups(layers, t, defs, groups, screenCircleGroups, clipSources);
  return {
    defs: defs.join(""),
    world: groups.join(""),
    screen: screenCircleGroups.join(""),
    hasScreen: layers.some((l) => l.sizeMode === "screen"),
  };
}

/** The view-group transform string for a `ViewTransform`. */
export function viewTransform(t: ViewTransform): string {
  return `translate(${t.x}, ${t.y}) scale(${t.k})`;
}

/** A full SVG document for the given layers under a view transform, with optional screen-space text
 *  labels (#105 N7b-2) drawn on top so `toSVG()` exports include them. */
export function svgFromLayers(width: number, height: number, layers: readonly VectorLayer[], t: ViewTransform, texts: readonly TextData[] = []): string {
  const { defs, world, screen } = svgBody(layers, t);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<defs>${defs}</defs><g transform="${viewTransform(t)}">${world}</g>` +
    screen +
    serializeTexts(texts) +
    `</svg>`
  );
}

/** Shared serialization used by both svgBody and svgFromLayers. */
function buildGroups(
  layers: readonly VectorLayer[],
  t: ViewTransform,
  defs: string[],
  groups: string[],
  screenCircleGroups: string[],
  clipSources: readonly VectorLayer[] = layers,
): void {
  for (const layer of layers) {
    // A clipPath def referencing the named clip layer's silhouette.
    let clipAttr = "";
    if (layer.clipTo) {
      const src = clipSources.find((l) => l.name === layer.clipTo);
      if (src) {
        const id = clipId(layer);
        defs.push(`<clipPath id="${id}">${clipShapes(src.drawables)}</clipPath>`);
        clipAttr = ` clip-path="url(#${id})"`;
      }
    }

    // Written even when empty, so an append finds its group by the layer's position (#82).
    const { world, screen } = layerElements(layer, layer.drawables, t);
    groups.push(`<g${clipAttr}>${world}</g>`);
    if (layer.sizeMode === "screen") screenCircleGroups.push(`<g>${screen}</g>`);
  }
}

/** The id of the clipPath def that clips `layer`. */
export function clipId(layer: VectorLayer): string {
  return `clip-${layer.name}`;
}

/** The clip silhouette of a clip layer's `drawables`: the contents of a clipPath def. */
export function clipShapes(drawables: readonly DrawableVector[]): string {
  return drawables
    .filter((d) => (d.flags & 1) !== 0)
    .map((d) => {
      if (d.circles.length > 0) {
        return d.circles.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="${c.r}" />`).join("");
      }
      return `<path d="${pathD(d)}" />`;
    })
    .join("");
}

/** The elements of some of a layer's `drawables` (all of them, or an appended tail), split into the
 *  contents of the layer's `world` group and, for a screen sizeMode layer, of its `screen` group. */
export function layerElements(layer: VectorLayer, drawables: readonly DrawableVector[], t: ViewTransform): { world: string; screen: string } {
  if (layer.sizeMode !== "screen") {
    return { world: drawables.filter((d) => (d.flags & 1) !== 0).map(drawableElements).join(""), screen: "" };
  }
  // Screen sizeMode: circles and anchored glyphs render at constant pixel size in an
  // untransformed group; non-anchored paths stay in the transformed group but with a
  // constant pixel stroke width (divide by k, which the group's scale(k) re-multiplies).
  const screenEls: string[] = [];
  const worldEls: string[] = [];
  for (const d of drawables) {
    if ((d.flags & 1) === 0) continue;
    const fill = d.fill[3] > 0 ? rgba(d.fill) : "none";
    if (d.circles.length > 0) {
      const sa = strokeAttrs(d, d.lineWidth);
      screenEls.push(d.circles.map((c) => `<circle cx="${t.k * c.x + t.x}" cy="${t.k * c.y + t.y}" r="${c.r}" fill="${fill}"${sa} />`).join(""));
    } else if (d.anchor) {
      const [ax, ay] = d.anchor;
      const sa = strokeAttrs(d, d.lineWidth);
      screenEls.push(`<path d="${pathDScreen(d, ax, ay, t.k * ax + t.x, t.k * ay + t.y)}" fill="${fill}"${sa} />`);
    } else {
      const sa = strokeAttrs(d, d.lineWidth / t.k);
      worldEls.push(`<path d="${pathD(d)}" fill="${fill}"${sa} />`);
    }
  }
  return { world: worldEls.join(""), screen: screenEls.join("") };
}
