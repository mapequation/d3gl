/**
 * Per-frame guard for ROTATING a globe (#290): `enableRotation`'s drag and wheel.
 *
 * A pan or zoom is a transform the backend absorbs, but a rotation changes the projected coordinates, so a
 * drawn frame has to re-project: O(vertices of the visible layers), through `geoPath`, the accessors, the
 * hit index and the backend's upload. What is avoidable is doing that more than once per frame. A
 * high-rate pointer delivers several moves per animation frame, and a rebuild that pushes after each layer
 * uploads and paints every layer once per layer.
 *
 * Asserted per drawn frame, on every backend, as exact counts (true at any size and on any machine, so
 * the fixture is small and there is no wall-clock budget):
 *   1. no pointer or wheel event re-projects or paints; the frame does, once, whatever arrived before it;
 *   2. each visible feature is streamed through the projection once and each accessor runs once; a
 *      `hideOnInteraction` layer costs nothing during the gesture;
 *   3. one paint per frame, not one per layer, so a pass-through layer is also projected only once;
 *   4. at most one layer's old geometry is alive beside its new one: when a layer is built, the backend no
 *      longer holds the old geometry of the layers rebuilt before it;
 *   5. `onRotate` is told once per frame, with the rotation drawn;
 *   6. the release draws the last rotation at once, every layer included, leaves no frame behind it, and
 *      what it draws is exactly what a new map declared at that rotation draws.
 */
import { describe, it, expect, afterEach } from "vitest";
import { geoOrthographic, type GeoProjection, type GeoStream } from "d3-geo";
import { GeoMap } from "./geo-map.js";
import type { RenderLayer } from "../core/backend.js";
import type { Angles } from "../geo/versor.js";

const SIZE = 240;
const CELLS = 200;
const DENSE = 50;
const DOTS = 30;
const FRAMES = 4;
const EVENTS_PER_FRAME = 8;

const hosts: HTMLElement[] = [];
function host(): HTMLElement {
  const el = document.createElement("div");
  el.style.cssText = `position:absolute;left:0;top:0;width:${SIZE}px;height:${SIZE}px`;
  document.body.appendChild(el);
  hosts.push(el);
  return el;
}

/** Stands in for `requestAnimationFrame` while installed: frames run only when {@link flushFrames} says. */
const queued = new Map<number, FrameRequestCallback>();
let nextId = 0;
let restore: (() => void) | null = null;
function holdFrames(): void {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    queued.set(++nextId, cb);
    return nextId;
  };
  globalThis.cancelAnimationFrame = (id) => void queued.delete(id);
  restore = () => {
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = caf;
  };
}
function flushFrames(): void {
  const due = [...queued.values()];
  queued.clear();
  for (const cb of due) cb(performance.now());
}
afterEach(() => {
  restore?.();
  restore = null;
  queued.clear();
  for (const h of hosts) h.remove();
  hosts.length = 0;
});

/** `n` small quads around the front of the globe, exterior rings CLOCKWISE in [lon, lat]. */
function cells(n: number): GeoJSON.Polygon[] {
  const cols = Math.ceil(Math.sqrt(n));
  return Array.from({ length: n }, (_, i) => {
    const lon = -60 + (i % cols) * (120 / cols);
    const lat = 60 - Math.floor(i / cols) * (120 / cols);
    const d = 60 / cols;
    return { type: "Polygon", coordinates: [[[lon, lat], [lon + d, lat], [lon + d, lat - d], [lon, lat - d], [lon, lat]]] };
  });
}

/** `superseded`: times a layer was built while the backend still held the old geometry of a layer rebuilt before it. */
const NOTHING = { streams: 0, cellFills: 0, denseFills: 0, dotFills: 0, paints: 0, superseded: 0 };
type Work = typeof NOTHING;
/** One pass over what the gesture draws: the sphere, the cells and `dots` pass-through points. */
const onePass = (dots: number): Work => ({ ...NOTHING, streams: 1 + CELLS, cellFills: CELLS, dotFills: dots, paints: 1 });
/** The same with the `hideOnInteraction` layer back. */
const settled = (dots: number): Work => ({ ...onePass(dots), streams: 1 + CELLS + DENSE, denseFills: DENSE });
const degrees = (a: Angles): string => a.map((v) => v.toFixed(9)).join(" "); // d3 stores radians

/** An orthographic projection at `rotation`; `geoPath` calls its `stream` once per feature it projects. */
const orthographic = (rotation: Angles = [0, 0, 0]): GeoProjection =>
  geoOrthographic().fitSize([SIZE, SIZE], { type: "Sphere" }).rotate(rotation);

async function globe(backend: "webgl" | "canvas" | "svg", projection: GeoProjection): Promise<{ map: GeoMap; el: HTMLElement; take: () => Work }> {
  let work: Work = { ...NOTHING };
  class CountingMap extends GeoMap {
    override render(): this {
      work.paints++;
      return super.render();
    }
    /** Follow what the live backend holds, in {@link held}. */
    trackHeld(): void {
      const live = this.handle?.backend;
      if (!live) throw new Error("no live backend");
      const setLayers = live.setLayers.bind(live);
      const updateLayer = live.updateLayer.bind(live);
      live.setLayers = (layers) => {
        held.clear();
        for (const l of layers) held.set(l.name, l);
        setLayers(layers);
      };
      live.updateLayer = (name, layer) => {
        held.set(name, layer);
        updateLayer(name, layer);
      };
    }
  }
  /** The layers the backend holds now, and those it held when the pass under way began. */
  const held = new Map<string, RenderLayer>();
  let atPassStart = new Map<string, RenderLayer>();
  /** Runs as layer `name` gets its colours: every layer declared before it is rebuilt by then. */
  const building = (name: "ocean" | "cells" | "dense"): void => {
    if (name === "ocean") atPassStart = new Map(held);
    const rebuilt = name === "ocean" ? [] : name === "cells" ? ["ocean"] : ["ocean", "cells"];
    for (const n of rebuilt) if (held.has(n) && held.get(n) === atPassStart.get(n)) work.superseded++;
  };
  const el = host();
  const map = new CountingMap(el, { width: SIZE, height: SIZE, projection, backend });
  await map.whenReady();
  map.trackHeld();
  const stream = projection.stream.bind(projection);
  projection.stream = (sink: GeoStream): GeoStream => {
    work.streams++;
    return stream(sink);
  };
  map.layer("ocean", [{ type: "Sphere" }], {
    fill: () => { building("ocean"); return "rgb(210,230,245)"; },
  });
  map.layer("cells", cells(CELLS), {
    fill: () => { building("cells"); work.cellFills++; return "rgb(60,120,80)"; },
    stroke: "rgb(20,40,30)", lineWidth: 0.5, clipTo: "ocean",
  });
  map.layer("dense", cells(DENSE), {
    fill: () => { building("dense"); work.denseFills++; return "rgb(200,60,40)"; },
    hideOnInteraction: true,
  });
  if (backend !== "svg") map.layer("dots", Array.from({ length: DOTS }, (_, i): GeoJSON.Point => ({ type: "Point", coordinates: [i - DOTS / 2, 0] })), {
    fill: () => { work.dotFills++; return "rgb(30,30,200)"; },
    passThrough: true,
  });
  /** The work since the last call. */
  const take = (): Work => {
    const done = work;
    work = { ...NOTHING };
    return done;
  };
  return { map, el, take };
}

function pointer(el: HTMLElement, type: string, x: number, y: number): void {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, bubbles: true }));
}

describe.each(["webgl", "canvas", "svg"] as const)("rotating a globe re-projects once per animation frame (#290) — %s", (backend) => {
  const dots = backend === "svg" ? 0 : DOTS; // the SVG backend has no pass-through layers

  it(`draws ${EVENTS_PER_FRAME} pointer moves as one pass, and the release exactly at the last rotation`, async () => {
    const projection = orthographic();
    const { map, el, take } = await globe(backend, projection);
    const before = map.toSVG();
    const told: Angles[] = [];
    map.enableRotation({ onRotate: (r) => told.push(r) });
    holdFrames();

    pointer(el, "pointerdown", 120, 120);
    take(); // the gesture boundary drops the hideOnInteraction layer
    let x = 120;
    for (let f = 1; f <= FRAMES; f++) {
      for (let m = 0; m < EVENTS_PER_FRAME; m++) pointer(el, "pointermove", ++x, 120 + f);
      expect(take(), "pointer moves drew before their frame").toEqual(NOTHING);
      flushFrames();
      expect(take(), `frame ${f}`).toEqual(onePass(dots));
      expect(told).toHaveLength(f);
      expect(degrees(told.at(-1) ?? [0, 0, 0])).toBe(degrees(projection.rotate()));
    }

    // The release arrives before the frame of the moves ahead of it.
    pointer(el, "pointermove", 170, 90);
    pointer(el, "pointermove", 175, 85);
    pointer(el, "pointerup", 175, 85);
    expect(take(), "the release").toEqual(settled(dots));
    expect(told).toHaveLength(FRAMES + 1);
    expect(degrees(told.at(-1) ?? [0, 0, 0])).toBe(degrees(projection.rotate()));
    flushFrames();
    expect(take(), "a frame was left behind the release").toEqual(NOTHING);

    const fresh = await globe(backend, orthographic(projection.rotate()));
    const drawn = map.toSVG();
    expect(drawn).not.toBe(before);
    expect(drawn).toBe(fresh.map.toSVG());
    fresh.map.destroy();
    map.destroy();
  });

  it(`draws ${EVENTS_PER_FRAME} wheel ticks as one pass`, async () => {
    const projection = orthographic();
    const { map, el, take } = await globe(backend, projection);
    map.enableRotation();
    holdFrames();
    const tick = (): void => void el.dispatchEvent(new WheelEvent("wheel", { deltaY: -20, bubbles: true, cancelable: true }));
    tick(); // opens the gesture
    flushFrames();
    take();

    const scale = projection.scale();
    for (let i = 0; i < EVENTS_PER_FRAME; i++) tick();
    expect(take(), "wheel ticks drew before their frame").toEqual(NOTHING);
    flushFrames();
    expect(take()).toEqual(onePass(dots));
    expect(projection.scale()).toBeCloseTo(scale * Math.exp(EVENTS_PER_FRAME * 0.02), 6);
    map.destroy();
  });
});
