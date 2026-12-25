import { describe, it, expect } from "vitest";
import { network } from "../network.js";
import { buildGraph } from "../graph.js";
import { leavesUnder } from "../lod.js";
import { buildStateGraph } from "../state-graph.js";
import type { HoverHit } from "../../map/base-engine.js";
import type { Network, NetworkHit } from "../network.js";

function host(): HTMLElement {
  const el = document.createElement("div");
  el.style.width = "200px";
  el.style.height = "200px";
  document.body.appendChild(el);
  return el;
}

// N7c-2: nodes/aggregates on the instanced lane gain managed selection + hover ring + members().
// The ring rendering rides the lane emit (exercised here — it must not throw); the observable
// contract (selection()/on("select")/members()/pick) is asserted directly.
describe("network interactive lane (#105 N7c-2)", () => {
  it("opt-in is required: select() is a no-op until interactive() is set", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 6 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });

    net.select("nodes", [1]); // no interactive() → ignored
    expect(net.selection()).toEqual([]);
    net.destroy();
  });

  it("programmatic select + on('select') carry the datum and leaf members()", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 6 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: { multi: true }, hover: true });

    const fired: Array<Array<{ id: string | number; members: (string | number)[] | undefined }>> = [];
    net.on("select", (hits) => fired.push(hits.map((h) => ({ id: h.id, members: h.members?.() }))));

    net.select("nodes", [1]); // exercises the ring overlay emit (must not throw)
    const sel = net.selection();
    expect(sel.map((h) => h.id)).toEqual([1]);
    expect(sel[0]!.datum).toEqual({ aggregate: false, count: 1 });
    expect(sel[0]!.members?.()).toEqual([1]); // a leaf represents itself
    expect(fired.at(-1)).toEqual([{ id: 1, members: [1] }]);

    net.select("nodes", null); // clear
    expect(net.selection()).toEqual([]);
    net.destroy();
  });

  it("on(event, null) removes the callback (#558)", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 8 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: { multi: true } });

    const calls = { hover: 0, click: 0, select: 0 };
    net.on("hover", () => calls.hover++).on("click", () => calls.click++).on("select", () => calls.select++);
    const { left, top } = h.getBoundingClientRect();
    const tap = (x: number, y: number) => {
      const init = { clientX: left + x, clientY: top + y, bubbles: true, pointerId: 1 };
      h.dispatchEvent(new PointerEvent("pointermove", init));
      h.dispatchEvent(new PointerEvent("pointerdown", init));
      h.dispatchEvent(new PointerEvent("pointerup", init));
    };

    tap(10, 10); // node 0: every callback is live before it is removed
    expect(calls.hover).toBeGreaterThan(0);
    expect(calls.click).toBe(1);
    expect(calls.select).toBe(1);

    net.on("hover", null).on("click", null).on("select", null);
    const before = { ...calls };
    tap(90, 90); // node 1: selection still changes, but nobody is called
    net.select("nodes", [2]);
    expect(net.selection().map((s) => s.id)).toEqual([2]);
    expect(calls).toEqual(before);
    net.destroy();
    h.remove();
  });

  it("pick resolves a node hit carrying members()", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 8 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: true });

    const hit = net.pick(10, 10); // node 0 at world/screen (10,10)
    expect(hit?.layer).toBe("nodes");
    expect(hit?.id).toBe(0);
    expect(hit?.members?.()).toEqual([0]);
    net.destroy();
  });

  it("on a module-LOD frontier, picking/selecting an aggregate yields its subtree leaves via members()", async () => {
    const net = network(host(), { width: 200, height: 200 }); // webgl
    await net.whenReady();
    // Two tight modules of two nodes each (mirrors the #138 SVG LOD test): at k=1 each module
    // collapses to ONE aggregate glyph on the frontier.
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [
      { id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] },
    ];
    net
      .data(g)
      .style({ directed: true, nodeRadius: 8 }) // each module's two members (15 apart) overlap, so it stays collapsed (#426)
      .lod({ modules, expandPx: 20 })
      .layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) });
    net.interactive({ selectable: { multi: true }, hover: true });

    net.setTransform({ k: 1, x: 0, y: 0 }); // zoom out → two collapsed aggregates on the frontier

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const tree = (net as any).lodTree;
    const visible = (net as any).instancedLanes.get("network").lane.visible as Uint32Array;
    // The frontier should be the two module aggregates (global ids ≥ leafCount), not the 4 leaves.
    const aggregates = [...visible].filter((id) => id >= tree.leafCount);
    expect(aggregates.length).toBe(2);

    const aggId = aggregates[0]!;
    // Pick at the aggregate's centroid (k=1 ⇒ screen == world).
    const hit = (net as any).pick(tree.cx[aggId], tree.cy[aggId]);
    expect(hit?.layer).toBe("nodes");
    expect((hit?.datum as { aggregate: boolean }).aggregate).toBe(true);
    expect((hit?.datum as { count: number }).count).toBe(2);
    expect(hit?.members?.().length).toBe(2); // the module's two leaf nodes
    /* eslint-enable @typescript-eslint/no-explicit-any */

    // Selecting the aggregate exposes the same leaf members through selection().
    net.select("nodes", [aggId]);
    const sel = net.selection();
    expect(sel.map((h) => h.id)).toEqual([aggId]);
    expect(sel[0]!.members?.().length).toBe(2);
    // The companion ring overlay now has geometry for the selected aggregate (proves the ring renders,
    // not just that select() didn't throw): its visible set contains the selected frontier id.
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const ringVisible = (net as any).instancedLanes.get("network-highlight").lane.visible as Uint32Array;
    expect([...ringVisible]).toContain(aggId);
    // Clearing the selection empties the ring.
    net.select("nodes", null);
    (net as any).instancedLanes.get("network-highlight").lane.update({ k: 1, x: 0, y: 0 }, 200, 200);
    expect((net as any).instancedLanes.get("network-highlight").lane.visible.length).toBe(0);
    /* eslint-enable @typescript-eslint/no-explicit-any */
    net.destroy();
  });

  it("REPRO: example call order — interactive() before data(), screen sizeMode, enableZoom", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [
      { id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] },
    ];
    // Mirror the modular-lod example exactly: interactive() + on() are set in `setup`, BEFORE the
    // render chain (data/style/lod/layout). enableZoom is also wired in setup.
    net.enableZoom([0.1, 40]);
    net.interactive({ selectable: { multi: true }, hover: true });
    net.data(g).style({ sizeMode: "screen", nodeRadius: 8 }).lod({ modules, expandPx: 120, maxAggregateRadius: 26 }).layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) }); // members 15 apart overlap (#426)

    /* eslint-disable @typescript-eslint/no-explicit-any */
    // 1. Is the source lane actually interactive after the chain?
    const entry = (net as any).instancedLanes.get("network");
    expect(entry).toBeTruthy();
    expect(entry.interactive).toBeTruthy();
    expect(entry.interactive.options.selectable).toBeTruthy();
    // 2. Is the companion highlight lane registered?
    expect((net as any).instancedLanes.has("network-highlight")).toBe(true);

    net.setTransform({ k: 1, x: 0, y: 0 });
    const tree = (net as any).lodTree;
    const visible = entry.lane.visible as Uint32Array;
    const agg = [...visible].find((id) => id >= tree.leafCount);
    expect(agg).toBeDefined();
    // 3. Does pick hit the aggregate?
    const hit = (net as any).pick(tree.cx[agg!], tree.cy[agg!]);
    expect(hit?.layer).toBe("nodes");
    // 4. Does selecting it light up the ring lane?
    net.select("nodes", [agg!]);
    expect([...(net as any).instancedLanes.get("network-highlight").lane.visible]).toContain(agg);
    /* eslint-enable @typescript-eslint/no-explicit-any */
    net.destroy();
  });

  it("REPRO via real pointer events: hover rings, click selects (the path the example drives)", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [
      { id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] },
    ];
    const selFired: number[] = [];
    net.enableZoom([0.1, 40]);
    net.interactive({ selectable: { multi: true }, hover: true }).on("select", (hits) => selFired.push(hits.length));
    net.data(g).style({ sizeMode: "screen", nodeRadius: 8 }).lod({ modules, expandPx: 120, maxAggregateRadius: 26 }).layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) }); // members 15 apart overlap (#426)
    net.setTransform({ k: 1, x: 0, y: 0 });

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const tree = (net as any).lodTree;
    const agg = [...((net as any).instancedLanes.get("network").lane.visible as Uint32Array)].find((id) => id >= tree.leafCount)!;
    const rect = h.getBoundingClientRect();
    const cx = rect.left + tree.cx[agg], cy = rect.top + tree.cy[agg];

    // Count actual backend repaints — a hover/click at a static transform must REPAINT, not just push
    // the ring buffer (the bug: emitHighlightFor pushed the ring but never render()ed, so it stayed
    // invisible until the next zoom). Asserting lane.visible alone misses this — we assert render() ran.
    const backend = (net as any).handle.backend;
    const origRender = backend.render.bind(backend);
    let renders = 0;
    backend.render = () => { renders++; return origRender(); };
    const ringVisible = () => [...((net as any).instancedLanes.get("network-highlight").lane.visible as Uint32Array)];

    // Hover: a pointermove over the aggregate must light the hover ring AND repaint.
    let before = renders;
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: cx, clientY: cy, bubbles: true }));
    expect(ringVisible()).toContain(agg);
    expect(renders).toBeGreaterThan(before); // canvas was actually repainted with the ring

    // Click (down+up, no move) over the aggregate must select it, fire on("select"), AND repaint.
    before = renders;
    h.dispatchEvent(new PointerEvent("pointerdown", { clientX: cx, clientY: cy, bubbles: true }));
    h.dispatchEvent(new PointerEvent("pointerup", { clientX: cx, clientY: cy, bubbles: true }));
    expect(net.selection().map((s) => s.id)).toContain(agg);
    expect(selFired.at(-1)).toBeGreaterThan(0);
    expect(renders).toBeGreaterThan(before);
    /* eslint-enable @typescript-eslint/no-explicit-any */
    net.destroy();
    h.remove();
  });

  it("works after a canvas→WebGL upgrade, where empty placeholder Scene specs would shadow the lane", async () => {
    // The website harness defaults to backend:"auto" (canvas first, then WebGL). On the upgrade the
    // network keeps empty "nodes"/"links"/… Scene specs (geometry cleared) — these must NOT shadow the
    // interactive lane in selection/hover dispatch. Reproduce via an explicit canvas→webgl swap.
    const net = network(host(), { width: 200, height: 200, backend: "canvas" });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [
      { id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] },
    ];
    net.interactive({ selectable: { multi: true }, hover: true });
    net.data(g).style({ sizeMode: "screen", nodeRadius: 8 }).lod({ modules, expandPx: 120, maxAggregateRadius: 26 }).layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) }); // members 15 apart overlap (#426)
    net.setBackend("webgl");
    await net.whenReady();
    net.setTransform({ k: 1, x: 0, y: 0 });

    /* eslint-disable @typescript-eslint/no-explicit-any */
    // A placeholder Scene "nodes" spec is present from the canvas phase…
    expect((net as any).specs.some((s: { name: string }) => s.name === "nodes")).toBe(true);
    const tree = (net as any).lodTree;
    const agg = [...((net as any).instancedLanes.get("network").lane.visible as Uint32Array)].find((id) => id >= tree.leafCount)!;
    expect(agg).toBeDefined();

    // …yet selection resolves through the LANE (aggregate members = subtree leaves, not [id]) and the
    // ring lights up — i.e. the placeholder spec does not shadow the lane.
    net.select("nodes", [agg]);
    const sel = net.selection();
    expect(sel.map((s) => s.id)).toEqual([agg]);
    // members = the aggregate's subtree leaves (count > 1) — would be 1 ([agg]) if the placeholder
    // Scene spec shadowed the lane (sceneMembers has no winners for "nodes" → returns [id]).
    expect(sel[0]!.members?.().length).toBe(tree.count[agg]);
    expect(tree.count[agg]).toBeGreaterThan(1);
    expect([...(net as any).instancedLanes.get("network-highlight").lane.visible]).toContain(agg);
    // And the gesture path is selectable through the lane (not the non-selectable placeholder spec).
    const hit = (net as any).pick(tree.cx[agg], tree.cy[agg]);
    expect((hit?.datum as { aggregate: boolean }).aggregate).toBe(true);
    /* eslint-enable @typescript-eslint/no-explicit-any */
    net.destroy();
  });

  it("selection ring coexists with flowBorder + aggregateOutline on a collapsed module (modular-map combo)", async () => {
    // The directed-map-of-modules example combines per-node flow borders + an aggregate outline with
    // interactive selection/hover/drag (#140). Assert that combo renders an aggregate's selection ring
    // (separate companion lane) without throwing — the rings are independent of the glyph borders.
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({
      nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true,
      nodeFlow: new Float32Array([0.4, 0.3, 0.2, 0.1]),
    });
    const modules = [
      { id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] },
    ];
    const ringW = (f: number) => f * 8; // enter/exit-flow ring scale
    net
      .data(g)
      .style({
        directed: true, sizeMode: "screen", linkStyle: "half-arrow",
        nodeRadius: { by: "flow", scale: (f: number) => 8 + f * 10 }, // each module's two members (15 apart) overlap, so it stays collapsed (#426)
        flowBorder: { flow: new Float32Array([0.5, 0.2, 0.3, 0.1]), scale: ringW },
      })
      .lod({ modules, expandPx: 20, superEdges: true, aggregateOutline: { width: 1.5, gap: 3 } })
      .layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) });
    net.interactive({ selectable: { multi: true }, draggable: true, hover: true });
    net.setTransform({ k: 1, x: 0, y: 0 }); // collapse to two module aggregates

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const tree = (net as any).lodTree;
    const agg = [...((net as any).instancedLanes.get("network").lane.visible as Uint32Array)].find((id) => id >= tree.leafCount)!;
    expect(agg).toBeDefined();
    net.select("nodes", [agg]); // ring the collapsed, flow-bordered, outlined module
    // The companion ring lane renders the selected aggregate (coexisting with flowBorder + aggregateOutline).
    expect([...(net as any).instancedLanes.get("network-highlight").lane.visible]).toContain(agg);
    expect(net.selection()[0]!.members?.().length).toBe(tree.count[agg]); // its subtree leaves
    /* eslint-enable @typescript-eslint/no-explicit-any */
    net.destroy();
  });

  it("toggling interactive(false) returns to pick-only (no managed selection)", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 6 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: true });
    net.select("nodes", [0]);
    expect(net.selection().map((h) => h.id)).toEqual([0]);

    net.interactive(false);
    net.select("nodes", [1]);
    expect(net.selection()).toEqual([]); // pick-only again
    net.destroy();
  });

  // Canvas/SVG register no instanced lane, so `interactive()` must attach the click listeners and hand its options to
  // the Scene's node layer, or a click there selects nothing (#509); and a hit there must be the hit WebGL gives (#332).
  // `selectable` alone, with no other listener: a hover option or an `on()` handler could attach what is missing.
  type Seen = { id: string | number; aggregate?: boolean; count?: number; path?: readonly number[]; members?: (string | number)[] };
  const isNetworkHit = (d: unknown): d is NetworkHit => typeof d === "object" && d !== null && "aggregate" in d;
  const seen = (hit: HoverHit | null): Seen | null => {
    if (!hit) return null;
    const d = isNetworkHit(hit.datum) ? hit.datum : undefined;
    return { id: hit.id, aggregate: d?.aggregate, count: d?.count, path: d?.path, members: hit.members?.() };
  };
  // Two modules of two overlapping nodes each: with LOD on, each is one collapsed glyph at its members' centre.
  const modules = [{ id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] }];
  const twoModules = async (backend: "webgl" | "canvas" | "svg", lod: boolean) => {
    const h = host();
    const net = network(h, { width: 200, height: 200, backend });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    net.data(g, { modules }).style({ directed: true, nodeRadius: 8 }).lod(lod ? { expandPx: 20 } : false)
      .layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) });
    const r = h.getBoundingClientRect();
    const send = (type: string, x: number, y: number): void => {
      h.dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, bubbles: true, button: 0, pointerId: 1 }));
    };
    return { h, net, send };
  };
  const cases = [
    { lod: false, x: 68, y: 90, hit: { id: 0, aggregate: false, count: 1, path: [1, 1], members: [0] } },
    { lod: true, x: 77.5, y: 90, hit: { id: 4, aggregate: true, count: 2, path: [1], members: [0, 1] } },
  ];
  for (const backend of ["webgl", "canvas", "svg"] as const) {
    for (const { lod, x, y, hit } of cases) {
      it(`${backend}, LOD ${lod ? "on" : "off"}: a click selects a node, a background click clears it (#332)`, async () => {
        const { h, net, send } = await twoModules(backend, lod);
        net.interactive({ selectable: true });
        net.setTransform({ k: 1, x: 0, y: 0 });
        send("pointerdown", x, y);
        send("pointerup", x, y);
        expect(net.selection().map(seen)).toEqual([hit]);
        // Panned out of view the glyph leaves the LOD cut, but the selection still knows what it holds.
        net.setTransform({ k: 1, x: 5000, y: 0 });
        net.syncScreenGeometry();
        expect(net.selection().map(seen), "selected, out of view").toEqual([hit]);
        net.setTransform({ k: 1, x: 0, y: 0 });
        net.syncScreenGeometry();
        send("pointerdown", 10, 10);
        send("pointerup", 10, 10);
        expect(net.selection()).toEqual([]);
        net.destroy();
        h.remove();
      });

      it(`${backend}, LOD ${lod ? "on" : "off"}: pick, tooltip and hover draw get the same hit (#332)`, async () => {
        const { h, net, send } = await twoModules(backend, lod);
        const tips: (readonly number[] | undefined)[] = [];
        const drawn: (readonly number[] | undefined)[] = [];
        net.interactive({ tooltip: (d) => { tips.push(d.path); return "tip"; }, hover: (d) => { drawn.push(d.path); } });
        net.setTransform({ k: 1, x: 0, y: 0 });
        expect(seen(net.pick(x, y))).toEqual(hit);
        send("pointermove", x, y);
        expect(tips).toEqual([hit.path]);
        expect(drawn).toEqual(backend === "webgl" ? [] : [hit.path]); // WebGL draws its hover as a ring
        net.destroy();
        h.remove();
      });
    }

    // The selection keeps an id the drawn graph no longer holds: it has no datum, and stands for itself only.
    const plain = (net: Network) => net.selection().map((s) => ({ id: s.id, datum: s.datum, members: s.members?.() }));
    it(`${backend}: a selected module has no datum once LOD is off (#332)`, async () => {
      const { h, net, send } = await twoModules(backend, true);
      net.interactive({ selectable: true });
      net.setTransform({ k: 1, x: 0, y: 0 });
      send("pointerdown", 77.5, 90);
      send("pointerup", 77.5, 90);
      expect(net.selection().map((s) => s.id)).toEqual([4]);
      net.lod(false);
      expect(plain(net)).toEqual([{ id: 4, datum: null, members: [4] }]);
      net.destroy();
      h.remove();
    });

    for (const lod of [false, true]) {
      it(`${backend}, LOD ${lod ? "on" : "off"}: a selected id past a smaller new graph has no datum (#332)`, async () => {
        const { h, net } = await twoModules(backend, lod);
        net.interactive({ selectable: true });
        net.select("nodes", [6]); // the root under LOD
        net.data(buildGraph({ nodeCount: 2, source: [0], target: [1], directed: true }));
        const gone = [{ id: 6, datum: null, members: [6] }];
        expect(plain(net), "before the new graph is drawn").toEqual(gone);
        net.layout({ backend: "positions", positions: new Float32Array([70, 90, 130, 110]) });
        net.pick(0, 0); // builds a pending tree
        expect(plain(net), "drawn").toEqual(gone);
        net.destroy();
        h.remove();
      });
    }

    for (const lod of [false, true]) {
      it(`${backend}, LOD ${lod ? "on" : "off"}: a selected id past a smaller new graph is not dragged with the rest (#332)`, async () => {
        const { h, net, send } = await twoModules(backend, lod);
        net.interactive({ selectable: { multi: true }, draggable: true });
        const g = buildGraph({ nodeCount: 2, source: [0], target: [1], directed: true });
        net.data(g).layout({ backend: "positions", positions: new Float32Array([70, 90, 130, 110]) });
        net.setTransform({ k: 1, x: 0, y: 0 }).pick(0, 0);
        net.select("nodes", [0, 6]);
        send("pointerdown", 70, 90);
        send("pointermove", 90, 100);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // draw a frame mid-drag
        send("pointerup", 90, 100);
        expect(Array.from(g.positions)).toEqual([90, 100, 130, 110]);
        expect(net.pick(90, 100)?.id).toBe(0);
        net.destroy();
        h.remove();
      });
    }

    it(`${backend}: an id past the both view's containers has no datum (#332)`, async () => {
      const h = host();
      const net = network(h, { width: 200, height: 200, backend });
      await net.whenReady();
      const graph = buildStateGraph({ stateCount: 4, stateToPhysical: [0, 0, 1, 2], source: [0, 1, 2], target: [1, 2, 3], directed: false });
      net.stateNetwork(graph, { view: "both" });
      net.layout({ backend: "positions", positions: new Float32Array([40, 40, 100, 100, 160, 60]) });
      net.interactive({ selectable: { multi: true } });
      net.select("nodes", [6, 7]); // the last container (`stateCount + 2`), and the first id past it
      expect(plain(net)).toEqual([
        { id: 6, datum: { aggregate: true, count: 1, level: "physical", physical: 2 }, members: [3] },
        { id: 7, datum: null, members: [7] },
      ]);
      net.destroy();
      h.remove();
    });

    it(`${backend}: a selected both-view container lists its state nodes (#332)`, async () => {
      const h = host();
      const net = network(h, { width: 200, height: 200, backend });
      await net.whenReady();
      const graph = buildStateGraph({ stateCount: 4, stateToPhysical: [0, 0, 1, 2], source: [0, 1, 2], target: [1, 2, 3], directed: false });
      net.stateNetwork(graph, { view: "both" });
      net.layout({ backend: "positions", positions: new Float32Array([40, 40, 100, 100, 160, 60]) });
      net.interactive({ selectable: true });
      net.select("nodes", [4]); // physical node 0's container: `stateCount + 0`
      const [hit] = net.selection();
      expect(hit?.datum).toEqual({ aggregate: true, count: 2, level: "physical", physical: 0 });
      expect(hit?.members?.()).toEqual([0, 1]);
      net.destroy();
      h.remove();
    });
  }
});

// #162: shader-driven selection.others dim + outgoing-link emphasis on the instanced node lane. The
// highlight is applied in the vertex shader from per-instance `groups`/`selected` columns (baked into the
// emit) + lane uniforms, so a hover/selection restyle never rebuilds geometry (the large-scale lag fix).
describe("network shader highlight: selection.others dim + outgoing links (#162)", () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const baseLane = (net: any) => net.instancedLanes.get("network").lane;
  const hlLane = (net: any) => net.instancedLanes.get("network-highlight").lane;
  const T = { k: 1, x: 0, y: 0 };
  const emit = (lane: any): any[] => lane.update(T, 200, 200); // pure re-emit (returns layer data; no backend calls)
  const layer = (layers: any[], name: string) => layers.find((l) => l.name === name);
  const linkData = (l: any) => (l.primitive === "lines" ? l.lines : l.primitive === "half-arrows" ? l.halfArrows : l.arrows);
  const BASE = new Set(["nodes", "links", "arrows"]);
  /** Record backend layer calls so a test can prove a hover is a uniform update, not a geometry re-emit. */
  const spyBackend = (net: any) => {
    const b = net.handle.backend;
    const rec = { set: [] as string[], update: [] as string[], style: [] as { name: string; h: any }[], reset() { this.set.length = 0; this.update.length = 0; this.style.length = 0; } };
    const os = b.setInstancedLayer.bind(b);
    b.setInstancedLayer = (l: any) => { rec.set.push(l.name); return os(l); };
    if (b.updateInstancedLayer) { const ou = b.updateInstancedLayer.bind(b); b.updateInstancedLayer = (l: any) => { rec.update.push(l.name); return ou(l); }; }
    const ot = b.styleInstancedLayer.bind(b);
    b.styleInstancedLayer = (n: string, hh: any) => { rec.style.push({ name: n, h: hh }); return ot(n, hh); };
    return rec;
  };

  it("#1 selecting a node bakes its `selected` flag + `groups`, and pushes the dim uniform (default 0.3)", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 6 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: true }); // default selection.others = { opacity: 0.3 }
    net.setTransform(T);

    const spy = spyBackend(net);
    spy.reset();
    net.select("nodes", [1]);
    const nodes = layer(emit(baseLane(net)), "nodes").circles;
    expect([...(nodes.groups as Float32Array)]).toEqual([0, 1, 2]); // a_group = node id
    expect([...(nodes.selected as Uint8Array)]).toEqual([0, 1, 0]); // only node 1 flagged selected
    expect(nodes.colors[7]).toBe(255); // a_color stays BASE (dim is in the shader, not the buffer)
    // The dim is pushed to the base layers as uniforms — no geometry re-emit of nodes/links.
    const nodeStyle = spy.style.filter((s) => s.name === "nodes");
    expect(nodeStyle.some((s) => s.h.dimActive === true && s.h.dimOpacity === 0.3)).toBe(true);
    expect(spy.set.filter((n) => BASE.has(n))).toEqual([]); // no setInstancedLayer on the base geometry
    expect(spy.update.filter((n) => BASE.has(n))).toEqual([]);

    net.select("nodes", null); // clearing pushes dimActive=false
    expect(spy.style.filter((s) => s.name === "nodes").at(-1)!.h.dimActive).toBe(false);
    net.destroy();
  });

  it("#1 honors a custom selection.others.opacity (uniform value)", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 6 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: true, selection: { others: { opacity: 0.5 } } });
    net.setTransform(T);
    const spy = spyBackend(net);
    spy.reset();
    net.select("nodes", [0]);
    expect(spy.style.filter((s) => s.name === "nodes").some((s) => s.h.dimActive === true && s.h.dimOpacity === 0.5)).toBe(true);
    net.destroy();
  });

  it("#2 a selected node's outgoing links are flagged `selected` (directed source-only)", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    // Directed chain 0→1→2: node 0's only outgoing edge is edge 0 (0→1).
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: true });
    net.data(g).style({ nodeRadius: 6, directed: true }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: true });
    net.setTransform(T);

    net.select("nodes", [0]);
    const links = linkData(layer(emit(baseLane(net)), "links"));
    expect([...(links.groups as Float32Array)]).toEqual([0, 1]); // a_group = link source
    expect([...(links.selected as Uint8Array)]).toEqual([1, 0]); // edge 0 (from 0) flagged; edge 1 (from 1) not
    net.destroy();
  });

  it("#3 hovering drives a shader UNIFORM, not a geometry re-emit (the large-scale lag fix)", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: true });
    net.data(g).style({ nodeRadius: 8, directed: true }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ selectable: true, hover: true });
    net.setTransform(T);

    const spy = spyBackend(net);
    spy.reset();
    const rect = h.getBoundingClientRect();
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: rect.left + 10, clientY: rect.top + 10, bubbles: true })); // hover node 0

    // The core regression guard: NO base geometry (re)emit on hover — only a uniform update.
    expect(spy.set.filter((n) => BASE.has(n))).toEqual([]);
    expect(spy.update.filter((n) => BASE.has(n))).toEqual([]);
    const styled = spy.style.filter((s) => BASE.has(s.name));
    expect(styled.length).toBeGreaterThan(0);
    expect(styled.some((s) => s.h.hoverGroup === 0)).toBe(true); // the hovered node id is pushed as u_hoverGroup

    // Move off → hoverGroup clears to -1.
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: rect.left + 199, clientY: rect.top + 199, bubbles: true }));
    expect(spy.style.filter((s) => s.name === "nodes").at(-1)!.h.hoverGroup).toBe(-1);
    net.destroy();
    h.remove();
  });

  it("#162 fade-others-on-hover is opt-in (hover.others) and is a uniform, not a re-emit", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200 });
    await net.whenReady();
    const g = buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false });
    net.data(g).style({ nodeRadius: 8 }).layout({ backend: "positions", positions: new Float32Array([10, 10, 90, 90, 170, 30]) });
    net.interactive({ hover: { others: { opacity: 0.4 } } });
    net.setTransform(T);
    const spy = spyBackend(net);
    spy.reset();
    const rect = h.getBoundingClientRect();
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: rect.left + 10, clientY: rect.top + 10, bubbles: true })); // hover node 0
    const nodeStyle = spy.style.filter((s) => s.name === "nodes");
    expect(nodeStyle.some((s) => s.h.dimActive === true && s.h.dimOpacity === 0.4 && s.h.hoverGroup === 0)).toBe(true);
    expect(spy.set.filter((n) => BASE.has(n))).toEqual([]); // still no geometry re-emit
    net.destroy();
    h.remove();
  });

  it("#162 ancestor-aware: zooming into a selected aggregate flags its expanded children `selected`", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    // Two modules of two nodes; at k=1 each collapses to one aggregate glyph.
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [{ id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] }];
    net.data(g).style({ directed: true, nodeRadius: 8 }).lod({ modules, expandPx: 20 }).layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) }); // each module's two members (15 apart) overlap, so it stays collapsed (#426)
    net.interactive({ selectable: { multi: true } });
    net.setTransform({ k: 1, x: 0, y: 0 });

    const tree = (net as any).lodTree;
    const agg = [...(baseLane(net).visible as Uint32Array)].find((id) => id >= tree.leafCount)!;
    net.select("nodes", [agg]);
    expect([...(hlLane(net).visible as Uint32Array)]).toContain(agg); // zoomed out: the aggregate itself rings

    // Zoom into the module so it expands into its leaves; ancestor-aware ⇒ the children are flagged selected.
    const k = 12;
    net.setTransform({ k, x: 100 - tree.cx[agg] * k, y: 100 - tree.cy[agg] * k });
    const nodesLayer = layer(baseLane(net).update({ k, x: 100 - tree.cx[agg] * k, y: 100 - tree.cy[agg] * k }, 200, 200), "nodes");
    const frontier = [...(baseLane(net).visible as Uint32Array)];
    const groups = nodesLayer.circles.groups as Float32Array;
    const selected = nodesLayer.circles.selected as Uint8Array;
    const childrenOnFrontier = leavesUnder(tree, agg).filter((l) => frontier.includes(l));
    expect(childrenOnFrontier.length).toBeGreaterThan(0); // the aggregate actually expanded
    for (const child of childrenOnFrontier) {
      const i = [...groups].indexOf(child);
      expect(selected[i]).toBe(1); // a descendant of the selected module is flagged selected (ancestor-aware)
    }
    net.destroy();
  });

  it("#538 a selected node collapsed into a module: the module rings faintly and stays undimmed, its links unlit", async () => {
    const net = network(host(), { width: 200, height: 200 });
    await net.whenReady();
    // Two modules of two nodes; at k=1 each collapses to one aggregate glyph. Edge 1→2 joins the modules.
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [{ id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] }];
    net.data(g).style({ directed: true, nodeRadius: 8 }).lod({ modules, expandPx: 20 }).layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) }); // each module's two members (15 apart) overlap, so it stays collapsed (#426)
    net.interactive({ selectable: { multi: true } });
    net.setTransform(T);

    const tree = (net as any).lodTree;
    const frontier = [...(baseLane(net).visible as Uint32Array)];
    const holder = frontier.find((id) => id >= tree.leafCount && leavesUnder(tree, id).includes(0))!;
    const other = frontier.find((id) => id >= tree.leafCount && id !== holder)!;
    expect(holder).toBeDefined();
    expect(other).toBeDefined();
    expect(frontier).not.toContain(0); // leaf 0 is collapsed into `holder`

    net.select("nodes", [0]);
    // The module holding leaf 0 rings, in the faint select colour (red at 0.45 of its alpha).
    expect([...(hlLane(net).visible as Uint32Array)]).toEqual([holder]);
    const ring = layer(emit(hlLane(net)), "network-highlight:ring").circles;
    expect(ring.count).toBe(1);
    expect([...(ring.borderColors as Uint8Array).subarray(0, 4)]).toEqual([220, 38, 38, Math.round(255 * 0.45)]);
    // It is kept undimmed; the other module is not.
    const base = emit(baseLane(net));
    const nodes = layer(base, "nodes").circles;
    const groups = [...(nodes.groups as Float32Array)];
    expect((nodes.selected as Uint8Array)[groups.indexOf(holder)]).toBe(1);
    expect((nodes.selected as Uint8Array)[groups.indexOf(other)]).toBe(0);
    // Its links are not lit: only a selected node's own links are (the module's carry its whole flow).
    const links = linkData(layer(base, "links"));
    expect(links.count).toBeGreaterThan(0);
    expect([...(links.selected as Uint8Array).subarray(0, links.count)].every((f) => f === 0)).toBe(true);
    // Marked once for this selection: the emits and a zoom frame read the holders, they do not re-mark them.
    const builds = net.holderStats.builds;
    expect(net.holderStats.holders).toBe(2); // the module and the root above it
    net.setTransform({ k: 1.01, x: 0, y: 0 });
    emit(hlLane(net));
    expect(net.holderStats.builds).toBe(builds);

    // Zoomed in on leaf 0, it is drawn and takes the full select ring, and its module no ring.
    const k = 12;
    const zoomed = { k, x: 100 - tree.cx[0] * k, y: 100 - tree.cy[0] * k };
    net.setTransform(zoomed);
    baseLane(net).update(zoomed, 200, 200);
    expect([...(baseLane(net).visible as Uint32Array)]).toContain(0);
    expect([...(hlLane(net).visible as Uint32Array)]).toEqual([0]);
    const leafRing = layer(hlLane(net).update(zoomed, 200, 200), "network-highlight:ring").circles;
    expect([...(leafRing.borderColors as Uint8Array).subarray(0, 4)]).toEqual([220, 38, 38, 255]);

    // Cleared, no holder rings.
    net.select("nodes", null);
    net.setTransform(T);
    expect([...(hlLane(net).visible as Uint32Array)]).toEqual([]);
    net.destroy();
  });

  it("#3 modular-map: hovering an aggregate pushes its group id as the hover uniform (no re-emit)", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200 });
    await net.whenReady();
    // Two modules; the inter-module edge 1→2 becomes a super-edge between the two aggregates at k=1.
    const g = buildGraph({ nodeCount: 4, source: [0, 2, 1], target: [1, 3, 2], directed: true });
    const modules = [{ id: 0, path: [1, 1] }, { id: 1, path: [1, 2] }, { id: 2, path: [2, 1] }, { id: 3, path: [2, 2] }];
    net.data(g).style({ directed: true, linkStyle: "half-arrow", linkStroke: "#999999", nodeRadius: 8 }).lod({ modules, expandPx: 20, superEdges: true }).layout({ backend: "positions", positions: new Float32Array([70, 90, 85, 90, 115, 110, 130, 110]) }); // members 15 apart overlap (#426)
    net.interactive({ selectable: { multi: true }, hover: true });
    net.setTransform({ k: 1, x: 0, y: 0 });

    const base = baseLane(net);
    const tree = (net as any).lodTree;
    expect(layer(emit(base), "links").primitive).toBe("half-arrows"); // the rich map glyph, not plain lines
    // The links carry a_group = super-edge source tree-node, so the shader recolours the hovered aggregate's out-edges.
    const links = linkData(layer(emit(base), "links"));
    expect(links.groups.length).toBe(links.count);

    const aggs = [...(base.visible as Uint32Array)].filter((id) => id >= tree.leafCount);
    const srcAgg = aggs.find((a) => leavesUnder(tree, a).includes(1))!;
    const spy = spyBackend(net);
    spy.reset();
    const r = h.getBoundingClientRect();
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + tree.cx[srcAgg], clientY: r.top + tree.cy[srcAgg], bubbles: true }));
    expect(spy.style.filter((s) => s.name === "links").some((s) => s.h.hoverGroup === srcAgg)).toBe(true);
    expect(spy.set.filter((n) => BASE.has(n))).toEqual([]); // half-arrow geometry not rebuilt on hover
    net.destroy();
    h.remove();
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

// #519: `interactive({ hover, tooltip })` alone — no `on(...)` handler — must hover a node on every backend. WebGL's
// instanced lane attaches the pointer listeners and carries the options; Canvas/SVG register no lane, so the engine
// must attach them and hand the hover options to the Scene's node layer, or a pointer move does nothing there.
describe("interactive({ hover, tooltip }) without an on() handler (#519)", () => {
  const plain = (net: Network): void => {
    net.data(buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false })).style({ nodeRadius: 8 })
      .layout({ backend: "positions", positions: new Float32Array([40, 40, 100, 100, 160, 60]) });
  };
  // A state network in its state view (a plain network of state nodes): 4 state nodes over 3 physical nodes. The
  // physical nodes are placed; the state view starts from its rosette, where state node 2, alone in physical node 1,
  // sits on that physical node's centre (100, 100).
  const state = (net: Network): void => {
    const graph = buildStateGraph({ stateCount: 4, stateToPhysical: [0, 0, 1, 2], source: [0, 1, 2], target: [1, 2, 3], directed: false });
    net.style({ nodeRadius: 8 }).stateNetwork(graph, { view: "physical" });
    net.layout({ backend: "positions", positions: new Float32Array([40, 40, 100, 100, 160, 60]) });
    net.view("state");
  };
  const cases = [["plain", plain, 1], ["state", state, 2]] as const;
  for (const backend of ["webgl", "canvas", "svg"] as const) {
    for (const [kind, setup, hovered] of cases) {
      it(`${backend}, ${kind} network: a pointer move over a node shows its tooltip and hover highlight`, async () => {
        const h = host();
        const net = network(h, { width: 200, height: 200, backend });
        await net.whenReady();
        setup(net);
        const tipped: (string | number)[] = [];
        net.interactive({ hover: true, tooltip: (_d, id) => { tipped.push(id); return `node ${id}`; } });
        net.setTransform({ k: 1, x: 0, y: 0 });
        // The drawn shapes of the export: the hover highlight adds one (an empty overlay group may stay behind).
        const shapes = (): number => net.toSVG().match(/<(circle|path|ellipse)\b/g)?.length ?? 0;
        const before = shapes();
        const r = h.getBoundingClientRect();
        h.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + 100, clientY: r.top + 100, bubbles: true }));
        expect(tipped).toEqual([hovered]); // the tooltip callback fired, once, for the hovered node
        const tip = h.querySelector<HTMLElement>(".d3gl-tooltip");
        expect(tip?.textContent).toBe(`node ${hovered}`);
        expect(tip?.style.display).not.toBe("none");
        expect(shapes(), "the hover highlight was drawn").toBeGreaterThan(before);
        h.dispatchEvent(new PointerEvent("pointerleave", { clientX: r.left + 199, clientY: r.top + 199, bubbles: true }));
        expect(tip?.style.display).toBe("none");
        expect(shapes(), "the hover highlight was cleared").toBe(before);
        net.destroy();
        h.remove();
      });
    }
  }
});

// #519: on Canvas/SVG a hover change repaints only the hover overlay slot — Canvas puts back the pixels it kept
// under the old highlight, SVG rewrites one group. These pin that the slot leaves no ghost and agrees with a full
// repaint, also after a full repaint (a zoom step, a layout frame) happened while a node was hovered.
describe("Canvas/SVG hover overlay slot (#519)", () => {
  const positions = new Float32Array([40, 40, 100, 100, 160, 60]);
  const setup = (net: Network): void => {
    net.data(buildGraph({ nodeCount: 3, source: [0, 1], target: [1, 2], directed: false })).style({ nodeRadius: 8 })
      .layout({ backend: "positions", positions });
    net.interactive({ hover: true });
    net.setTransform({ k: 1, x: 0, y: 0 });
  };
  const move = (h: HTMLElement, x: number, y: number): void => {
    const r = h.getBoundingClientRect();
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + x, clientY: r.top + y, bubbles: true }));
  };
  const leave = (h: HTMLElement): void => {
    const r = h.getBoundingClientRect();
    h.dispatchEvent(new PointerEvent("pointerleave", { clientX: r.left + 199, clientY: r.top + 199, bubbles: true }));
  };

  // Canvas: the live pixels, and how many bytes differ between two captures.
  const pixels = (h: HTMLElement): Uint8ClampedArray => {
    const cv = h.querySelector("canvas");
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) throw new Error("no 2D canvas");
    return ctx.getImageData(0, 0, cv.width, cv.height).data;
  };
  const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
    let n = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
    return n;
  };

  it("canvas: the highlight appears, leaves no ghost, and matches a full repaint after a move, a zoom step and a layout frame", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200, backend: "canvas" });
    await net.whenReady();
    setup(net);
    net.render();
    const clean = pixels(h);

    move(h, 100, 100); // node 1
    const on1 = pixels(h);
    expect(diff(on1, clean), "the highlight was painted").toBeGreaterThan(0);
    net.render(); // a full repaint paints the same highlight from the stored overlay
    expect(diff(pixels(h), on1), "slot paint === full repaint").toBe(0);

    move(h, 160, 60); // straight to node 2: node 1's highlight must go
    const on2 = pixels(h);
    net.render();
    expect(diff(pixels(h), on2), "after a move: slot === full repaint (no ghost of node 1)").toBe(0);
    leave(h);
    expect(diff(pixels(h), clean), "after leaving: the clean scene, byte for byte").toBe(0);

    // A zoom step while hovered repaints everything; the slot keeps fresh pixels and still clears exactly.
    move(h, 100, 100);
    net.setTransform({ k: 1.25, x: -10, y: -10 });
    const zoomedOn = pixels(h);
    leave(h);
    const zoomedOff = pixels(h);
    expect(diff(zoomedOn, zoomedOff), "the highlight was drawn again after the zoom").toBeGreaterThan(0);
    net.render();
    expect(diff(pixels(h), zoomedOff), "after the zoom: no ghost").toBe(0);

    // A layout frame while hovered (new positions): no ghost of the highlight at the old place.
    net.setTransform({ k: 1, x: 0, y: 0 });
    move(h, 100, 100);
    net.layout({ backend: "positions", positions: new Float32Array([40, 40, 110, 120, 160, 60]) });
    move(h, 110, 120);
    leave(h);
    const afterFrame = pixels(h);
    net.render();
    expect(diff(pixels(h), afterFrame), "after a layout frame: no ghost").toBe(0);
    net.destroy();
    h.remove();
  });

  it("svg: a hover change rewrites only the overlay group, leaves no ghost, and survives a zoom step and a layout frame", async () => {
    const h = host();
    const net = network(h, { width: 200, height: 200, backend: "svg" });
    await net.whenReady();
    setup(net);
    const svg = h.querySelector("svg");
    if (!svg) throw new Error("no svg");
    const clean = svg.innerHTML;
    // Count the elements a change adds to the document: the overlay's few, never the scene's.
    let added = 0;
    const mo = new MutationObserver((rs) => {
      for (const r of rs) for (const n of r.addedNodes) if (n instanceof Element) added += 1 + n.querySelectorAll("*").length;
    });
    mo.observe(svg, { childList: true, subtree: true });
    const flush = (): number => { for (const r of mo.takeRecords()) for (const n of r.addedNodes) if (n instanceof Element) added += 1 + n.querySelectorAll("*").length; const a = added; added = 0; return a; };

    move(h, 100, 100);
    const onCount = flush();
    expect(onCount, "the highlight was written").toBeGreaterThan(0);
    expect(onCount, "and only the highlight (a few elements, not the 3 nodes + 2 links again)").toBeLessThan(5);
    const on1 = svg.innerHTML;
    move(h, 160, 60);
    flush();
    move(h, 100, 100);
    expect(svg.innerHTML, "back on node 1: the same document, no ghost of node 2").toBe(on1);
    leave(h);
    expect(svg.innerHTML, "after leaving: the clean document").toBe(clean);

    move(h, 100, 100);
    net.setTransform({ k: 1.25, x: -10, y: -10 });
    // The overlay group: the root's 4th child (defs, scene, screen-size scene, overlays, labels, hover label).
    const overlayShapes = (): number => svg.children[3]?.querySelectorAll("circle, path, ellipse").length ?? -1;
    expect(overlayShapes(), "the highlight was written again after the zoom").toBeGreaterThan(0);
    leave(h);
    expect(overlayShapes(), "the overlay group is empty after leaving").toBe(0);

    net.setTransform({ k: 1, x: 0, y: 0 });
    move(h, 100, 100);
    net.layout({ backend: "positions", positions: new Float32Array([40, 40, 110, 120, 160, 60]) });
    move(h, 110, 120);
    leave(h);
    const afterFrame = svg.innerHTML;
    net.setTransform({ k: 1, x: 0, y: 0 });
    expect(svg.innerHTML, "after a layout frame: no ghost").toBe(afterFrame);
    mo.disconnect();
    net.destroy();
    h.remove();
  });
});
