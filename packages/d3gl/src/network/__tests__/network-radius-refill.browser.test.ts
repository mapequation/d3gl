import { afterEach, describe, expect, it } from "vitest";
import { network, type Network } from "../network.js";
import { buildGraph } from "../graph.js";
import { buildStateGraph } from "../state-graph.js";

/**
 * An app's own `nodeRadius` array refilled in place (#524): every backend and `pick()` keep the radii of the last
 * `style()` call until the next one, which draws the new values, in a state network's both view too (#509).
 */

const W = 300;
const BACKENDS = ["webgl", "canvas", "svg"] as const;
const nets: Network[] = [];
afterEach(() => {
  for (const net of nets.splice(0)) net.destroy();
  document.body.replaceChildren();
});

function chart(backend: (typeof BACKENDS)[number]): Network {
  const el = document.createElement("div");
  el.style.width = `${W}px`;
  el.style.height = `${W}px`;
  document.body.appendChild(el);
  const net = network(el, { width: W, height: W, backend });
  nets.push(net);
  return net;
}

/** The drawn (non-transparent) area of the frame, in CSS px². */
async function drawnArea(net: Network, svg = false): Promise<number> {
  const img = new Image();
  img.src = svg ? `data:image/svg+xml,${encodeURIComponent(net.toSVG())}` : net.toPNG();
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, img.width, img.height);
  let alpha = 0;
  for (let i = 3; i < data.length; i += 4) alpha += data[i] ?? 0;
  return (alpha / 255) * (W / img.width) ** 2;
}

const discs = (count: number, r: number): number => count * Math.PI * r * r;

describe("an app's nodeRadius array refilled in place (#524)", () => {
  for (const backend of BACKENDS) {
    it(`${backend}: the drawing and pick() keep the style() call's radii, and the next style() draws the new ones`, async () => {
      const net = chart(backend);
      await net.whenReady();
      const positions = new Float32Array([75, 75, 225, 75, 75, 225, 225, 225]);
      const graph = buildGraph({ nodeCount: 4, source: [], target: [], directed: false });
      const radii = new Float32Array(4).fill(10);
      net.data(graph).style({ nodeRadius: radii, sizeMode: "screen", linkStyle: "none", nodeFill: "#000" }).layout({ backend: "positions", positions });
      const svg = backend === "svg"; // an SVG chart exports no PNG
      expect(Math.abs((await drawnArea(net, svg)) - discs(4, 10))).toBeLessThan(150);

      radii.fill(20);
      net.layout({ backend: "positions", positions: positions.map((v) => v + 1) }); // a position frame, no style()
      const area = await drawnArea(net, svg);
      const hit = net.pick(76 + 15, 76); // 15 px from a centre: inside a 20 px disc, outside a 10 px one
      expect({ area: Math.round(area / 200) * 200, hit: hit !== null }).toEqual({ area: 1200, hit: false });

      net.style({ nodeRadius: radii });
      expect(Math.abs((await drawnArea(net, svg)) - discs(4, 20))).toBeLessThan(250);
      expect(net.pick(76 + 15, 76)).not.toBeNull();
    });
  }

  for (const sizeMode of ["world", "screen"] as const) {
    it(`both view, ${sizeMode} mode: the next style() packs the new radii as a fresh chart does`, async () => {
      const draw = async (from: number, to: number): Promise<number> => {
        const net = chart("webgl");
        await net.whenReady();
        const radii = new Float32Array(4).fill(from);
        const graph = buildStateGraph({ stateCount: 4, stateToPhysical: [0, 0, 1, 1], source: [0], target: [2], directed: false });
        net
          .style({ nodeRadius: radii, sizeMode, linkStyle: "none", nodeFill: "#000" })
          .stateNetwork(graph, { view: "both" })
          .layout({ backend: "positions", positions: new Float32Array([80, 150, 220, 150]) });
        await drawnArea(net);
        radii.fill(to);
        net.style({ nodeRadius: radii });
        return drawnArea(net);
      };
      const [refilled, fresh] = [await draw(4, 12), await draw(12, 12)];
      expect(Math.abs(refilled - fresh)).toBeLessThan(5);
    });
  }
});
