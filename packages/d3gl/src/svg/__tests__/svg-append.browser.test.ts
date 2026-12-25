import { describe, it, expect } from "vitest";
import { geoEquirectangular } from "d3-geo";
import { Scene, type GroupBuilder, type RenderLayer } from "../../core/index.js";
import { geoMap } from "../../map/geo-map.js";
import { SvgBackend } from "../svg-backend.js";

/** One layer of a case: what it starts with, and what each append adds to it. */
interface LayerCase {
  name: string;
  sizeMode?: "world" | "screen";
  clipTo?: string;
  initial: (g: GroupBuilder) => void;
  appends?: ((g: GroupBuilder) => void)[];
  /** Ids to hide, whenever they are added. */
  hidden?: string[];
}

const VIEW = { k: 2, x: 7, y: 9 };
const NOTHING = (): void => {};
const point = (id: string, x: number) => (g: GroupBuilder): void => g.point(id, x, 10, 3);
const rect = (id: string, x: number) => (g: GroupBuilder): void => g.drawable(id, (c) => c.rect(x, 0, 8, 8), { lineWidth: 1 });
const glyph = (id: string, x: number) => (g: GroupBuilder): void =>
  g.drawable(id, (c) => c.rect(x, 0, 8, 8), { lineWidth: 1, anchor: [x + 4, 4] });
const all = (...adds: ((g: GroupBuilder) => void)[]) => (g: GroupBuilder): void => adds.forEach((add) => add(g));

function paint(scene: Scene, { name, hidden = [] }: LayerCase): void {
  scene.drawables(name).forEach(({ id }, i) => {
    scene.setFill(name, id, `rgb(${i * 20}, 100, 50)`);
    scene.setStroke(name, id, "rgb(0, 0, 200)");
    if (hidden.includes(String(id))) scene.setFlag(name, id, 0);
  });
}

function renderLayer(scene: Scene, { name, clipTo, sizeMode }: LayerCase): RenderLayer {
  return { name, clipTo, sizeMode, buffers: scene.buffers(name), drawables: scene.drawables(name) };
}

function mount(): { host: HTMLElement; backend: SvgBackend } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const backend = new SvgBackend(host, 100, 100);
  backend.setTransform(VIEW);
  return { host, backend };
}

/** Draw the initial layers, then hand the backend every append as the engine does. */
function drawAppended(cases: LayerCase[], beforeAppend: (backend: SvgBackend, scene: Scene) => void = NOTHING) {
  const scene = new Scene();
  const { host, backend } = mount();
  for (const c of cases) { scene.group(c.name, c.initial); paint(scene, c); }
  backend.setLayers(cases.map((c) => renderLayer(scene, c)));
  backend.render();
  const before = shapes(host);
  beforeAppend(backend, scene);
  for (const c of cases) {
    for (const add of c.appends ?? []) {
      const from = scene.drawableCount(c.name);
      scene.appendToGroup(c.name, add);
      paint(scene, c);
      backend.appendToLayer({
        name: c.name, clipTo: c.clipTo, sizeMode: c.sizeMode,
        buffers: scene.appendedBuffers(c.name, from), drawables: scene.drawables(c.name, from),
      });
    }
  }
  return { scene, host, backend, before };
}

/** Draw the same final scene from scratch. */
function drawFull(scene: Scene, cases: LayerCase[]) {
  const { host, backend } = mount();
  backend.setLayers(cases.map((c) => renderLayer(scene, c)));
  backend.render();
  return { host, backend };
}

const shapes = (host: HTMLElement): Element[] => [...host.querySelectorAll("path, circle")];

const CASES: Record<string, LayerCase[]> = {
  "a world layer under another": [
    { name: "a", initial: all(rect("a0", 0), point("a1", 20)), appends: [rect("a2", 30), all(point("a3", 40), rect("a4", 50))] },
    { name: "b", initial: rect("b0", 5), appends: [rect("b1", 15)] },
  ],
  "screen-size layers of circles, glyphs and plain paths": [
    { name: "a", sizeMode: "screen", initial: point("a0", 0), appends: [all(point("a1", 10), glyph("a2", 20), rect("a3", 30))] },
    { name: "w", initial: rect("w0", 5), appends: [rect("w1", 15)] },
    { name: "b", sizeMode: "screen", initial: rect("b0", 5), appends: [glyph("b1", 15), rect("b2", 25)] },
  ],
  "layers that start empty": [
    { name: "a", sizeMode: "screen", initial: NOTHING, appends: [all(point("a0", 0), rect("a1", 10))] },
    { name: "b", initial: NOTHING, appends: [rect("b0", 5)] },
    { name: "c", sizeMode: "screen", initial: all(point("c0", 1), rect("c1", 11)) },
  ],
  "clipped layers and the layer they clip to": [
    { name: "land", initial: rect("l0", 0), appends: [all(rect("l1", 20), point("l2", 40))] },
    { name: "a", clipTo: "land", initial: rect("a0", 0), appends: [rect("a1", 10)] },
    { name: "b", clipTo: "land", sizeMode: "screen", initial: rect("b0", 0), appends: [rect("b1", 10)] },
  ],
  "hidden drawables": [
    { name: "land", initial: rect("l0", 0), appends: [all(rect("l1", 20), rect("l2", 40))], hidden: ["l1"] },
    { name: "a", clipTo: "land", initial: rect("a0", 0), appends: [rect("a1", 10), rect("a2", 20)], hidden: ["a0", "a1"] },
  ],
};

describe("SvgBackend.appendToLayer (#82)", () => {
  for (const [title, cases] of Object.entries(CASES)) {
    it(`keeps the drawn nodes and ends as a full redraw does: ${title}`, () => {
      const appended = drawAppended(cases);
      const full = drawFull(appended.scene, cases);
      const after = new Set(shapes(appended.host));
      expect(after.size).toBeGreaterThan(appended.before.length);
      expect(appended.before.filter((node) => !after.has(node))).toEqual([]);
      expect(appended.host.innerHTML).toBe(full.host.innerHTML);
      expect(appended.backend.toSVG()).toBe(full.backend.toSVG());

      // A later move draws the appended shapes too (screen-size layers are written anew).
      for (const { backend } of [appended, full]) { backend.setTransform({ k: 3, x: 1, y: 2 }); backend.render(); }
      expect(appended.host.innerHTML).toBe(full.host.innerHTML);
      appended.backend.destroy();
      full.backend.destroy();
    });
  }

  it("draws an append once when a full redraw is already due", () => {
    const cases: LayerCase[] = [{ name: "a", initial: rect("a0", 0), appends: [rect("a1", 10), rect("a2", 20)] }];
    const appended = drawAppended(cases, (backend, scene) => {
      scene.setFill("a", "a0", "rgb(1, 2, 3)");
      backend.updateLayerStyles("a", scene.styleTables("a"), scene.drawables("a"));
    });
    paint(appended.scene, { name: "a", initial: NOTHING });
    expect(shapes(appended.host).length).toBe(3);
    expect(shapes(appended.host)[0]?.getAttribute("fill")).toBe("rgba(1, 2, 3, 1.0000)");
    appended.backend.destroy();
  });

  it("LayerHandle.append adds only the new nodes to the page", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const at = (lon: number): GeoJSON.Feature => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [lon, 0] } });
    const map = geoMap(host, { width: 200, height: 200, projection: geoEquirectangular().scale(50).translate([100, 100]), backend: "svg" });
    await map.whenReady();
    const layer = map.layer("occ", [at(0), at(10)], { pointRadius: 4, fill: "rgb(255,0,0)" });
    map.render();

    const observer = new MutationObserver(NOTHING);
    observer.observe(host, { childList: true, subtree: true });
    layer.append([at(20), at(30), at(40)]);
    const records = observer.takeRecords();
    observer.disconnect();
    expect(records.reduce((n, r) => n + r.removedNodes.length, 0)).toBe(0);
    expect(records.reduce((n, r) => n + r.addedNodes.length, 0)).toBe(3);
    expect(host.querySelectorAll("circle").length).toBe(5);
    map.destroy();
  });
});
