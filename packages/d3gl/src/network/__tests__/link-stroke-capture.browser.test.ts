import { describe, it, expect } from "vitest";
import { scaleLinear } from "d3-scale";
import { rgb } from "d3-color";
import { network, type NetworkStyle } from "../network.js";
import { buildGraph, type NetworkGraph } from "../graph.js";

function host(): HTMLElement {
  const el = document.createElement("div");
  el.style.width = "200px";
  el.style.height = "200px";
  document.body.appendChild(el);
  return el;
}

const POS = new Float32Array([40, 40, 100, 100, 160, 60, 60, 160]);
/** Six links over three weights, plus two self-links of one node (drawn as ONE loop of their summed weight, 7). */
const graph = (directed: boolean): NetworkGraph =>
  buildGraph({
    nodeCount: 4,
    source: [0, 1, 2, 3, 0, 1, 2, 2],
    target: [1, 2, 3, 0, 2, 3, 2, 2],
    weight: [2, 3, 5, 2, 3, 5, 3, 4],
    directed,
  });

const LINKS: { name: string; directed: boolean; style: NetworkStyle }[] = [
  { name: "lines", directed: false, style: { linkStyle: "line" } },
  { name: "arrow lines", directed: true, style: { linkStyle: "line" } },
  { name: "half-arrows", directed: true, style: { linkStyle: "half-arrow" } },
];

/** A translucent d3 colour scale of the weight. */
const scale = scaleLinear<string>().domain([2, 7]).range(["rgba(200,40,10,0.35)", "rgba(20,60,220,0.9)"]);

/** The parsed RGBA (alpha in 1/255) of every link path in an exported document, in drawing order. The WebGL lane
 *  keeps a zero-length line at each self-link's own slot (its loop is drawn apart): it shows nothing, so skip it. */
function linkColors(svg: string): number[][] {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const drawn = Array.from(doc.querySelectorAll("path")).filter((p) => p.getTotalLength() > 0);
  return drawn.map((p) => {
    const stroke = p.getAttribute("stroke");
    const c = rgb(stroke && stroke !== "none" ? stroke : (p.getAttribute("fill") ?? ""));
    return [c.r, c.g, c.b, Math.round(c.opacity * 255)];
  });
}

describe("linkStroke is captured once per style() on every draw path (#366)", () => {
  for (const backend of ["canvas", "svg"] as const) {
    for (const { name, directed, style } of LINKS) {
      it(`${backend}, ${name}, LOD off: one call per distinct weight, none on a rebuild`, async () => {
        const calls: number[] = [];
        const net = network(host(), { width: 200, height: 200, backend });
        await net.whenReady();
        net.data(graph(directed)).layout({ backend: "positions", positions: POS });
        net.style({
          ...style,
          linkStroke: (w) => {
            calls.push(w);
            return scale(w);
          },
        });
        for (let f = 1; f <= 5; f++) net.layout({ backend: "positions", positions: POS.map((v) => v + f) });
        expect(linkColors(net.toSVG()).length).toBeGreaterThanOrEqual(7); // six links and the loop are drawn
        // The self-links' own weights (3, 4) are resolved with the other links'; 7 is the loop's sum.
        expect(calls.sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 7]);
        net.destroy();
      });
    }
  }

  for (const { name, directed, style } of LINKS) {
    it(`${name}: WebGL, Canvas and SVG export the same link colours`, async () => {
      const exported: number[][][] = [];
      for (const backend of ["webgl", "canvas", "svg"] as const) {
        const net = network(host(), { width: 200, height: 200, backend });
        await net.whenReady();
        net.data(graph(directed)).style({ ...style, linkStroke: scale }).layout({ backend: "positions", positions: POS });
        exported.push(linkColors(net.toSVG()));
        net.destroy();
      }
      const [webgl, canvas, svg] = exported;
      const first = rgb(scale(2));
      expect(canvas?.[0]).toEqual([first.r, first.g, first.b, Math.round(first.opacity * 255)]);
      expect(canvas).toEqual(webgl);
      expect(svg).toEqual(webgl);
    });
  }

  for (const backend of ["webgl", "canvas", "svg"] as const) {
    it(`${backend}: a function hides a link with "transparent"; a string that is no colour draws black`, async () => {
      const strokes = new Map([[2, "transparent"], [3, ""], [5, "none"], [7, "bogus"]]);
      const net = network(host(), { width: 200, height: 200, backend });
      await net.whenReady();
      net.data(graph(false)).style({ linkStroke: (w) => strokes.get(w) ?? "red" }).layout({ backend: "positions", positions: POS });
      // An invisible link is exported without a paint, which parses to a NaN alpha.
      const drawn = linkColors(net.toSVG()).filter(([, , , alpha = 0]) => alpha > 0);
      // Two links of weight 3, two of weight 5 and the loop (7); the two of weight 2 show nothing.
      expect(drawn).toEqual(Array.from({ length: 5 }, () => [0, 0, 0, 255]));
      net.destroy();
    });
  }
});
