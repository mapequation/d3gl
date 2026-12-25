import { describe, it, expect } from "vitest";
import { nodeCircles, linkLines, linkHeads, halfArrowLinks, networkLayers, networkLayersFromCache, noLodStyleCache, drawsLinks, pickNodes, resolveNodeRadii, resolveImportance, resolveLinkColorOf, resolveLinkStrokeOf, rgbaCss, type ResolvedNetworkStyle } from "../glyphs.js";
import { buildGraph } from "../graph.js";
import { LOOP_LEG, LOOP_SPREAD } from "../../core/loop-drop.js";
import { scaleSqrt } from "d3-scale";
import { rgb } from "d3-color";

/** A resolved style with a uniform radius for `n` nodes (defaults applied elsewhere). */
const style = (n: number): ResolvedNetworkStyle => ({
  nodeRadii: new Float32Array(n).fill(4),
  nodeRadiusAggregate: null,
  importance: new Float32Array(n).fill(1),
  nodeFill: "#000000",
  linkWidth: 1,
  linkWidthOf: () => 1,
  linkStroke: "#999999",
  linkColorOf: () => [153, 153, 153, 255],
  linkStyle: "line",
  arrowSize: 3,
  directed: false,
  sizeMode: "world",
  flowBorder: null,
  constBorder: null,
  linkBend: 0,
  selfLinks: true,
  selfLinkSpread: LOOP_SPREAD,
  selfLinkLength: LOOP_LEG,
});

describe("resolveImportance", () => {
  it("defaults to the nodeRadius size metric (so the biggest glyph wins overlaps)", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], nodeFlow: new Float32Array([0.5, 0.25, 0.125]) });
    const imp = resolveImportance(g, undefined, { by: "flow", scale: (v) => v });
    expect(Array.from(imp)).toEqual([0.5, 0.25, 0.125]); // per-node flow (exact in Float32)
  });

  it("falls back to flat input order for a constant size", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2] });
    expect(Array.from(resolveImportance(g, undefined, 5))).toEqual([1, 1, 1]);
  });

  it("honours an explicit metric or per-node array", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2] }); // node 1 has degree 2
    expect(Array.from(resolveImportance(g, "degree", 5))).toEqual([1, 2, 1]);
    const custom = new Float32Array([9, 8, 7]);
    expect(resolveImportance(g, custom, 5)).toBe(custom); // used as-is, no copy
  });
});

describe("link colour {by,scale} parity", () => {
  it("resolves the {by,scale} form to per-weight CSS (Scene) and RGBA (WebGL)", () => {
    const scale = (w: number) => (w > 5 ? "#000000" : "#ffffff"); // a stand-in colour scale of the weight
    expect(resolveLinkStrokeOf({ by: "weight", scale })(10)).toBe("#000000");
    expect(Array.from(resolveLinkColorOf({ by: "weight", scale })(10))).toEqual([0, 0, 0, 255]);
    expect(Array.from(resolveLinkColorOf({ by: "weight", scale })(1))).toEqual([255, 255, 255, 255]);
  });

  it("still accepts a bare colour and a (weight)=>css function", () => {
    expect(resolveLinkStrokeOf("#abcdef")(99)).toBe("#abcdef");
    expect(resolveLinkStrokeOf((w) => (w > 1 ? "#111111" : "#eeeeee"))(2)).toBe("#111111");
  });
});

describe("rgbaCss", () => {
  it("parses back to the same bytes, low channels and every alpha included (#366)", () => {
    for (let a = 1; a < 256; a++) {
      const c = rgb(rgbaCss(Uint8Array.from([9, 9, 9, 9, 0, 7, 255, a]), 1));
      expect([c.r, c.g, c.b, Math.round(c.opacity * 255)]).toEqual([0, 7, 255, a]);
    }
    expect(rgb(rgbaCss(Uint8Array.from([1, 2, 3, 0]), 0)).opacity).toBe(0);
  });
});

describe("link colour resolution is memoised per style (per-frame colour parse)", () => {
  // The d3 colour scale the Network Navigator passes: an interpolated rgba() string per weight.
  const scale = scaleSqrt<string>().domain([0, 40]).range(["rgba(90,100,120,0.12)", "rgba(60,70,90,0.85)"]).clamp(true);
  const parsed = (css: string): number[] => {
    const c = rgb(css);
    return [Math.round(c.r) & 255, Math.round(c.g) & 255, Math.round(c.b) & 255, Math.round((Number.isNaN(c.opacity) ? 1 : c.opacity) * 255) & 255];
  };

  it("runs the colour accessor once per distinct weight, not once per call — same RGBA as parsing every call", () => {
    let calls = 0;
    const colorOf = resolveLinkColorOf((w: number) => {
      calls++;
      return scale(w);
    });
    // A super-edge sweep revisits the same accumulated weights frame after frame.
    const weights = [1, 2, 3, 5, 8, 13, 21, 34, 55, 1.5, 0.25];
    for (let frame = 0; frame < 20; frame++) {
      for (const w of weights) expect(Array.from(colorOf(w)), `w=${w}`).toEqual(parsed(scale(w)));
    }
    expect(calls).toBe(weights.length);
  });

  it("allocates nothing on a memo hit: every hit fills the resolver's one tuple (#364)", () => {
    // The super-edge gather colours every drawn pair per frame and reads the tuple at once; a fresh tuple
    // per hit was the largest allocation left in it (5.95 MB per call at the Network Navigator's view).
    const colorOf = resolveLinkColorOf((w: number) => scale(w));
    for (const w of [1, 2, 3]) colorOf(w); // misses: resolve and remember
    const first = colorOf(1);
    expect(Array.from(first)).toEqual(parsed(scale(1)));
    for (const w of [2, 3, 1, 2]) {
      const hit = colorOf(w);
      expect(hit, `w=${w}`).toBe(first); // no allocation: the same tuple, refilled
      expect(Array.from(hit), `w=${w}`).toEqual(parsed(scale(w)));
    }
  });

  it("parses a constant stroke once for the style", () => {
    const colorOf = resolveLinkColorOf("rgba(10, 20, 30, 0.5)");
    expect(Array.from(colorOf(1))).toEqual([10, 20, 30, 128]);
    expect(colorOf(2)).toBe(colorOf(7)); // one resolved tuple, whatever the weight
  });

  it("stays exact past its bound (a weight set larger than the memo)", () => {
    let calls = 0;
    const colorOf = resolveLinkColorOf((w: number) => {
      calls++;
      return scale(w);
    });
    const n = 50_000; // more distinct weights than the memo holds
    for (let i = 0; i < n; i++) {
      const w = i / 1000;
      const got = colorOf(w);
      if (i % 997 === 0) expect(Array.from(got), `w=${w}`).toEqual(parsed(scale(w)));
    }
    expect(calls).toBe(n); // every distinct weight resolved once; nothing is dropped or reused wrongly
    expect(Array.from(colorOf(0.5))).toEqual(parsed(scale(0.5)));
  });

  it("memoises the next working set again after starting over (it never freezes on stale weights)", () => {
    let calls = 0;
    const colorOf = resolveLinkColorOf((w: number) => {
      calls++;
      return scale(w);
    });
    for (let i = 0; i < 50_000; i++) colorOf(i / 1000); // overflow the memo with one region's flows
    const before = calls;
    const region = Array.from({ length: 2_000 }, (_, i) => 60 + i / 7); // then zoom to unseen flows
    for (let frame = 0; frame < 10; frame++) {
      for (const w of region) expect(Array.from(colorOf(w)), `w=${w}`).toEqual(parsed(scale(w)));
    }
    // Once each, plus at most once more if the memo filled up and started over inside the region.
    expect(calls - before).toBeLessThanOrEqual(2 * region.length);
  });

  it("resolves odd weights exactly: NaN, ±0, ±Infinity, tiny and huge flows", () => {
    const colorOf = resolveLinkColorOf((w: number) => scale(w));
    const odd = [Number.NaN, 0, -0, Infinity, -Infinity, 5e-324, 1e-300, 1e300, 2 ** 53, 1 / 3];
    for (let pass = 0; pass < 2; pass++) {
      for (const w of odd) expect(Array.from(colorOf(w)), `w=${w}`).toEqual(parsed(scale(w)));
    }
  });

});

describe("nodeCircles", () => {
  it("shares both the positions buffer and the resolved radii buffer (no copies)", () => {
    const g = buildGraph({ nodeCount: 2, source: [0], target: [1] });
    g.positions.set([10, 20, 30, 40]);
    const radii = new Float32Array([5, 9]);

    const c = nodeCircles(g, { radii, fill: "#ff0000" });

    expect(c.count).toBe(2);
    expect(c.centers).toBe(g.positions); // shares the buffer — no copy
    expect(c.radii).toBe(radii); // shares the resolved radii — no copy
    expect(Array.from(c.colors)).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
  });

  it("parses named/rgb colours and applies opacity to the alpha byte", () => {
    const g = buildGraph({ nodeCount: 1, source: [], target: [] });
    const c = nodeCircles(g, { radii: new Float32Array([3]), fill: "rgba(0, 128, 255, 0.5)" });

    expect(Array.from(c.colors)).toEqual([0, 128, 255, 128]);
  });
});

describe("linkLines", () => {
  it("gathers each edge's endpoints from node positions by index", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2] });
    g.positions.set([0, 0, 10, 10, 20, 20]); // nodes 0,1,2

    const l = linkLines(g, { widthOf: () => 2, colorOf: () => [0, 0, 0, 255] });

    expect(l.count).toBe(2);
    expect(Array.from(l.sources)).toEqual([0, 0, 10, 10]); // edge0 src=node0, edge1 src=node1
    expect(Array.from(l.targets)).toEqual([10, 10, 20, 20]); // edge0 tgt=node1, edge1 tgt=node2
    expect(Array.from(l.widths)).toEqual([2, 2]);
    expect(Array.from(l.colors)).toEqual([0, 0, 0, 255, 0, 0, 0, 255]);
  });
});

describe("linkHeads (#542)", () => {
  it("carries the arrow size and the *target* node's radius per edge (the tip sets back in-shader)", () => {
    const g = buildGraph({ nodeCount: 2, source: [0], target: [1], directed: true });
    // node0 radius 5, node1 (the target) radius 2 → setback uses the target's 2, not the source's 5.
    const h = linkHeads(g, 4, new Float32Array([5, 2]));
    expect(h.arrowSize).toBe(4);
    expect(Array.from(h.radii)).toEqual([2]);
  });
});

describe("drawsLinks (#157)", () => {
  const g2 = buildGraph({ nodeCount: 2, source: [0], target: [1] });
  const g0 = buildGraph({ nodeCount: 2, source: [], target: [] });

  it("is true for the ordinary line / half-arrow styles with a positive width", () => {
    expect(drawsLinks(g2, style(2))).toBe(true);
    expect(drawsLinks(g2, { ...style(2), linkStyle: "half-arrow", directed: true })).toBe(true);
  });

  it("is false for an edgeless graph, linkStyle:'none', and a constant linkWidth 0", () => {
    expect(drawsLinks(g0, style(2))).toBe(false);
    expect(drawsLinks(g2, { ...style(2), linkStyle: "none" })).toBe(false);
    expect(drawsLinks(g2, { ...style(2), linkWidth: 0 })).toBe(false);
    expect(drawsLinks(g2, { ...style(2), linkStyle: "half-arrow", directed: true, linkWidth: 0 })).toBe(false);
  });

  it("is true for a width SCALE that returns 0 for some weights — only a constant 0 opts out", () => {
    // `resolvedStyle` keeps the representative `linkWidth` non-zero for any function/{by,scale} spec,
    // so a scale bottoming out at 0 dims individual links but never skips the whole layer.
    expect(drawsLinks(g2, { ...style(2), linkWidth: 1, linkWidthOf: (w) => (w > 5 ? 0 : 2) })).toBe(true);
  });
});

describe("networkLayers", () => {
  it("emits links then nodes for an undirected graph (no arrows)", () => {
    const g = buildGraph({ nodeCount: 2, source: [0], target: [1] });
    const layers = networkLayers(g, { ...style(2), directed: false });

    expect(layers.map((l) => l.name)).toEqual(["links", "nodes"]);
    expect(layers.map((l) => l.primitive)).toEqual(["lines", "circles"]);
  });

  it("draws a directed line link as a whole arrow: ONE arrows layer, shaft + head per link (#542)", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: true });
    const s = { ...style(3), directed: true };
    s.nodeRadii = new Float32Array([3, 5, 7]);
    const layers = networkLayers(g, s);

    expect(layers.map((l) => l.name)).toEqual(["links", "nodes"]);
    expect(layers.map((l) => l.primitive)).toEqual(["arrows", "circles"]);
    const links = layers[0];
    if (links?.primitive !== "arrows") throw new Error("expected an arrows layer");
    expect(links.arrows.arrowSize).toBe(s.arrowSize);
    expect(Array.from(links.arrows.radii)).toEqual([5, 7]); // the TARGET node's radius per edge
    // The position-frame path draws the same arrows, with the radii cached once per style version.
    const cache = noLodStyleCache(g, s);
    const a = networkLayersFromCache(g, s, cache);
    const b = networkLayersFromCache(g, s, cache);
    expect(a.map((l) => l.name)).toEqual(["links", "nodes"]);
    const la = a[0], lb = b[0];
    if (la?.primitive !== "arrows" || lb?.primitive !== "arrows") throw new Error("expected arrows layers");
    expect(la.arrows.arrowSize).toBe(s.arrowSize);
    expect(Array.from(la.arrows.radii)).toEqual([5, 7]);
    expect(lb.arrows.radii).toBe(la.arrows.radii); // same array ⇒ no per-frame upload
    // Undirected links are headless lines.
    const u = networkLayers(g, { ...s, directed: false })[0];
    if (u?.primitive !== "lines") throw new Error("expected a lines layer");
    expect("arrowSize" in u.lines).toBe(false);
  });

  it("emits only nodes when there are no edges", () => {
    const g = buildGraph({ nodeCount: 1, source: [], target: [] });
    const layers = networkLayers(g, { ...style(1), directed: true });

    expect(layers.map((l) => l.name)).toEqual(["nodes"]);
  });

  it("threads sizeMode to nodes and links (the whole-arrow shader honours it in-shader)", () => {
    const g = buildGraph({ nodeCount: 2, source: [0], target: [1], directed: true });
    const layers = networkLayers(g, { ...style(2), directed: true, sizeMode: "screen" });

    const bySize = Object.fromEntries(layers.map((l) => [l.name, l.sizeMode]));
    expect(bySize).toEqual({ links: "screen", nodes: "screen" });
  });

  it("emits ONLY nodes for linkStyle:'none' — the link/arrow layers are never built (#157)", () => {
    const g = buildGraph({ nodeCount: 2, source: [0, 1], target: [1, 0], directed: true });
    for (const s of [
      { ...style(2), directed: true, linkStyle: "none" as const },
      { ...style(2), directed: true, linkStyle: "half-arrow" as const, linkBend: 30, linkWidth: 0 },
      { ...style(2), directed: true, linkWidth: 0 }, // a constant 0 width takes the same skip path
    ]) {
      const layers = networkLayers(g, s);
      expect(layers.map((l) => l.name)).toEqual(["nodes"]);
      // From the cache path too — and the cache itself holds no per-edge arrays.
      const cache = noLodStyleCache(g, s);
      expect(cache.kind).toBe("no-links");
      expect(cache.lines).toBeUndefined();
      expect(cache.halfArrows).toBeUndefined();
      expect(networkLayersFromCache(g, s, cache).map((l) => l.name)).toEqual(["nodes"]);
    }
  });

  it("emits one fused half-arrow links layer (no separate arrows) for linkStyle:'half-arrow'", () => {
    const g = buildGraph({ nodeCount: 2, source: [0, 1], target: [1, 0], directed: true });
    const layers = networkLayers(g, { ...style(2), directed: true, linkStyle: "half-arrow", linkBend: 30 });

    // The arrowhead is part of the filled shape, so there is no "arrows" layer; world-sized.
    expect(layers.map((l) => l.name)).toEqual(["links", "nodes"]);
    expect(layers.map((l) => l.primitive)).toEqual(["half-arrows", "circles"]);
    expect(layers.find((l) => l.name === "links")?.sizeMode).toBe("world");
  });
});

describe("halfArrowLinks", () => {
  it("packs per-edge endpoints, [r0,r1] radii, and pairs reciprocal widths via oppositeWidth", () => {
    const g = buildGraph({ nodeCount: 2, source: [0, 1], target: [1, 0], weight: [5, 2], directed: true });
    g.positions.set([0, 0, 10, 0]);
    const d = halfArrowLinks(g, {
      nodeRadii: new Float32Array([3, 1]),
      widthOf: (w) => w, // width == weight, so we can read pairing directly
      colorOf: () => [1, 2, 3, 255],
      bend: 30,
    });

    expect(d.count).toBe(2);
    // edge 0 (0→1): r0=node0=3, r1=node1=1; edge 1 (1→0): r0=node1=1, r1=node0=3.
    expect(Array.from(d.radii)).toEqual([3, 1, 1, 3]);
    // widths = [width, oppositeWidth]: edge0 carries 5 with opposite 2; edge1 carries 2 with opposite 5.
    expect(Array.from(d.widths)).toEqual([5, 2, 2, 5]);
    expect(Array.from(d.bends)).toEqual([30, 30]);
    expect(Array.from(d.colors)).toEqual([1, 2, 3, 255, 1, 2, 3, 255]);
  });

  it("falls back oppositeWidth to the edge's own width when there is no reciprocal link", () => {
    const g = buildGraph({ nodeCount: 2, source: [0], target: [1], weight: [4], directed: true });
    const d = halfArrowLinks(g, { nodeRadii: new Float32Array([2, 2]), widthOf: (w) => w, colorOf: () => [0, 0, 0, 255], bend: 10 });
    expect(Array.from(d.widths)).toEqual([4, 4]); // no 1→0 edge ⇒ oppositeWidth = own width
  });

  it("takes the last of parallel reciprocal links as the opposite width", () => {
    const g = buildGraph({ nodeCount: 2, source: [0, 1, 1], target: [1, 0, 0], weight: [5, 2, 3], directed: true });
    const d = halfArrowLinks(g, { nodeRadii: new Float32Array([2, 2]), widthOf: (w) => w, colorOf: () => [0, 0, 0, 255], bend: 10 });
    expect(Array.from(d.widths)).toEqual([5, 3, 2, 5, 3, 5]);
  });
});

describe("noLodStyleCache highlight group columns (#214)", () => {
  // The #162 shader-highlight group columns are position-independent copies of the immutable edge
  // list, so they live on the #179 cache: built ONCE per (graph, style) version and reference-stable
  // across position-only frames — the invariant the renderer's reference-identity check needs to skip
  // their per-frame GPU upload. A fresh cache (data/style change) must hand back FRESH instances so
  // the changed columns DO upload.

  it("carries source ids, target ids (undirected incident hover), and the node-identity column", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2] });
    const c = noLodStyleCache(g, { ...style(3), directed: false });
    expect(Array.from(c.groupSource ?? [])).toEqual([0, 1]);
    expect(Array.from(c.groupTarget ?? [])).toEqual([1, 2]);
    expect(Array.from(c.nodeGroups)).toEqual([0, 1, 2]);
  });

  it("omits groupTarget when directed (links match on source alone) — including half-arrows", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: true });
    const c = noLodStyleCache(g, { ...style(3), directed: true });
    expect(c.kind).toBe("arrow-lines");
    expect(Array.from(c.groupSource ?? [])).toEqual([0, 1]);
    expect(c.groupTarget).toBeUndefined();
    const h = noLodStyleCache(g, { ...style(3), directed: true, linkStyle: "half-arrow" });
    expect(h.kind).toBe("half-arrows");
    expect(Array.from(h.groupSource ?? [])).toEqual([0, 1]);
    expect(h.groupTarget).toBeUndefined();
    expect(Array.from(h.nodeGroups)).toEqual([0, 1, 2]);
  });

  it("still carries the node column for an edgeless graph (no-links kind, no per-edge columns)", () => {
    const g = buildGraph({ nodeCount: 2, source: [], target: [] });
    const c = noLodStyleCache(g, style(2));
    expect(c.kind).toBe("no-links");
    expect(c.groupSource).toBeUndefined(); // nothing to attach them to (#157)
    expect(c.groupTarget).toBeUndefined();
    expect(Array.from(c.nodeGroups)).toEqual([0, 1]);
  });

  it("columns are identity-stable across position-only frames, fresh per cache version", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2] });
    const s = { ...style(3), directed: false };
    const c = noLodStyleCache(g, s);
    const { groupSource, groupTarget, nodeGroups } = c;

    // Position-only frames rebuild layers from the SAME cache — the columns must be untouched, the
    // same array instances (reference-stable ⟺ upload skipped by the renderer's identity check).
    g.positions.set([5, 5, 15, 15, 25, 25]);
    networkLayersFromCache(g, s, c);
    g.positions.set([6, 6, 16, 16, 26, 26]);
    networkLayersFromCache(g, s, c);
    expect(c.groupSource).toBe(groupSource);
    expect(c.groupTarget).toBe(groupTarget);
    expect(c.nodeGroups).toBe(nodeGroups);

    // Invalidation: a fresh cache version (data/style change) allocates FRESH instances, so the new
    // columns are a new reference and DO upload.
    const c2 = noLodStyleCache(g, s);
    expect(c2.groupSource).not.toBe(groupSource);
    expect(c2.groupTarget).not.toBe(groupTarget);
    expect(c2.nodeGroups).not.toBe(nodeGroups);
    expect(Array.from(c2.groupSource ?? [])).toEqual(Array.from(groupSource ?? [])); // same content, new identity
  });
});

describe("networkLayersFromCache (#179 position-only frame)", () => {
  // The cache split must be output-identical to the full path: reusing the cached style attributes
  // and rebuilding only endpoints/centres from moved positions yields exactly what networkLayers would.
  function linkOf(layers: ReturnType<typeof networkLayers>) {
    const l = layers.find((x) => x.name === "links")!;
    return l.primitive === "lines" ? l.lines : l.primitive === "arrows" ? l.arrows : l.primitive === "half-arrows" ? l.halfArrows : null;
  }

  /** The links layer's half-arrow batch, or `undefined` when the links are drawn as another primitive. */
  function halfArrowsOf(layers: ReturnType<typeof networkLayers>) {
    const l = layers.find((x) => x.name === "links");
    return l?.primitive === "half-arrows" ? l.halfArrows : undefined;
  }

  it("undirected lines: cached path reuses style bytes, rebuilds endpoints from new positions", () => {
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], weight: [3, 7] });
    g.positions.set([0, 0, 10, 10, 20, 20]);
    const s = { ...style(3), directed: false, linkWidthOf: (w: number) => w, linkColorOf: (w: number) => [w, 0, 0, 255] as [number, number, number, number] };

    const full = networkLayers(g, s);
    const cache = noLodStyleCache(g, s);
    // Move node positions (a layout tick), then rebuild from the cache.
    g.positions.set([5, 5, 15, 15, 25, 25]);
    const cached = networkLayersFromCache(g, s, cache);
    const fullMoved = networkLayers(g, s); // ground truth at the new positions

    const cl = linkOf(cached)!;
    const fl = linkOf(fullMoved)!;
    expect(Array.from(cl.sources)).toEqual(Array.from(fl.sources)); // endpoints tracked the move
    expect(Array.from(cl.targets)).toEqual(Array.from(fl.targets));
    expect(Array.from(cl.widths)).toEqual(Array.from(fl.widths));    // style bytes identical
    expect(Array.from(cl.colors)).toEqual(Array.from(fl.colors));
    // And the cached style bytes match the ORIGINAL emit's (weight-derived, position-independent).
    expect(Array.from(cl.colors)).toEqual(Array.from(linkOf(full)!.colors));
  });

  it("directed half-arrows: cached path is output-identical to the full path at moved positions", () => {
    const g = buildGraph({ nodeCount: 2, source: [0, 1], target: [1, 0], weight: [5, 2], directed: true });
    g.positions.set([0, 0, 10, 0]);
    const s: ResolvedNetworkStyle = { ...style(2), directed: true, linkStyle: "half-arrow", linkBend: 30, linkWidthOf: (w) => w, linkColorOf: (w) => [w, 1, 2, 255] };

    const cache = noLodStyleCache(g, s);
    g.positions.set([2, 3, 12, 3]);
    const cached = networkLayersFromCache(g, s, cache);
    const full = networkLayers(g, s);

    const ch = halfArrowsOf(cached);
    const fh = halfArrowsOf(full);
    expect(ch).toBeDefined();
    expect(fh).toBeDefined();
    if (!ch || !fh) return;
    expect(Array.from(ch.sources)).toEqual(Array.from(fh.sources));
    expect(Array.from(ch.targets)).toEqual(Array.from(fh.targets));
    expect(Array.from(ch.widths)).toEqual(Array.from(fh.widths));
    expect(Array.from(ch.radii)).toEqual(Array.from(fh.radii));
    expect(Array.from(ch.colors)).toEqual(Array.from(fh.colors));
  });
});

describe("resolveNodeRadii", () => {
  // star: node 1 is the hub (degree 3, strength 6 via weights 1/2/3); leaves degree 1.
  const star = () => buildGraph({ nodeCount: 4, source: [0, 1, 1], target: [1, 2, 3], weight: [1, 2, 3] });

  it("fills a constant radius for a number", () => {
    expect(Array.from(resolveNodeRadii(star(), 7))).toEqual([7, 7, 7, 7]);
  });

  it("uses a supplied Float32Array as-is (no copy) and validates its length", () => {
    const g = star();
    const radii = new Float32Array([1, 2, 3, 4]);
    expect(resolveNodeRadii(g, radii)).toBe(radii);
    expect(() => resolveNodeRadii(g, new Float32Array([1, 2]))).toThrow(/length 2 !== nodeCount 4/);
  });

  it("passes the node's degree to a function accessor (a bare d3 scale fits here)", () => {
    const g = star();
    // degree-driven: radius = 2 * degree. Hub (deg 3) → 6; leaves (deg 1) → 2.
    const radii = resolveNodeRadii(g, (degree) => 2 * degree);
    expect(Array.from(radii)).toEqual([2, 6, 2, 2]);
  });

  it("scales by degree / strength / a custom metric via { by, scale }", () => {
    const g = star();
    const double = (v: number) => v * 2;
    expect(Array.from(resolveNodeRadii(g, { by: "degree", scale: double }))).toEqual([2, 6, 2, 2]);
    // strength = summed incident weights: node0=1, hub=1+2+3=6, node2=2, node3=3.
    expect(Array.from(resolveNodeRadii(g, { by: "strength", scale: double }))).toEqual([2, 12, 4, 6]);
    expect(Array.from(resolveNodeRadii(g, { by: (i) => i, scale: double }))).toEqual([0, 2, 4, 6]);
  });

  it("sizes by app-provided flow, and errors clearly when none was supplied", () => {
    const withFlow = buildGraph({ nodeCount: 4, source: [0, 1, 1], target: [1, 2, 3], nodeFlow: [0.1, 0.4, 0.2, 0.3] });
    const radii = resolveNodeRadii(withFlow, { by: "flow", scale: (v) => v * 10 });
    expect(Array.from(radii)).toEqual([1, 4, 2, 3]);
    expect(() => resolveNodeRadii(star(), { by: "flow", scale: (v) => v })).toThrow(/requires nodeFlow/);
  });
});

describe("pickNodes (#105 N7a — no-LOD full-graph hit-test)", () => {
  const positions = Float32Array.from([0, 0, 100, 0, 200, 0]);
  const radii = Float32Array.from([4, 4, 4]);
  const id = { k: 1, x: 0, y: 0 };

  it("resolves the node under the point, −1 on a miss", () => {
    expect(pickNodes(positions, radii, 3, 0, 0, id, false)).toBe(0);
    expect(pickNodes(positions, radii, 3, 100, 0, id, false)).toBe(1);
    expect(pickNodes(positions, radii, 3, 50, 0, id, false)).toBe(-1);
    expect(pickNodes(positions, radii, 3, 5, 0, id, false)).toBe(-1); // dist 5 > radius 4
  });

  it("applies the transform (world radius ×k) and the screenSized (constant px) modes", () => {
    const t = { k: 2, x: 0, y: 0 };
    expect(pickNodes(positions, radii, 3, 200, 0, t, false)).toBe(1); // node1 → screen 200, radius 8
    expect(pickNodes(positions, radii, 3, 207, 0, t, false)).toBe(1); // dist 7 < 8
    expect(pickNodes(positions, radii, 3, 209, 0, t, false)).toBe(-1); // dist 9 > 8
    expect(pickNodes(positions, radii, 3, 3, 0, t, true)).toBe(0); // screenSized: radius stays 4px
    expect(pickNodes(positions, radii, 3, 5, 0, t, true)).toBe(-1);
  });

  it("returns the topmost (last) node when circles overlap", () => {
    const p = Float32Array.from([0, 0, 2, 0]); // both radius 4 → overlap; (1,0) inside both
    expect(pickNodes(p, Float32Array.from([4, 4]), 2, 1, 0, id, false)).toBe(1);
  });
});
