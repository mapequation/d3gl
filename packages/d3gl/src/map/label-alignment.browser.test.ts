import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { page, cdp } from "vitest/browser";
import type {} from "@vitest/browser-playwright"; // types cdp()'s session
import { network } from "../network/network.js";
import { buildGraph } from "../network/graph.js";
import { plot } from "./plot.js";

// #578: a WebGL overlay label sits exactly where Canvas draws the same label. Both engines are captured in ONE
// screenshot at a real device scale factor (the browser's own, so the overlay's text snaps to device pixels as on
// that screen), and each label's dark ink is compared by its centroid. The labels sit at y values spread over a
// whole CSS px, because the browser rounds a text baseline: an offset can show at some fractions only.

const W = 120;
const ROW = 24;
const X = 20.3;
const FRACTIONS = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
const POINTS = FRACTIONS.map((f, i): [number, number] => [X + f, ROW * i + ROW / 2 + f]);
const H = ROW * POINTS.length;
const TEXT = "Hxgp 169";
/** CSS px, from the issue. */
const MAX_OFFSET = 0.5;

type Backend = "webgl" | "canvas";
type Engine = { destroy(): void };
interface Look { font?: string; style?: { lineHeight: string } }

async function plotLabels(host: HTMLElement, backend: Backend, look: Look): Promise<Engine> {
  const p = plot(host, { width: W, height: H, backend });
  await p.whenReady();
  p.labels(POINTS, { labelOf: () => TEXT, anchorOf: (d) => d, ...look });
  return p;
}

async function networkLabels(host: HTMLElement, backend: Backend, look: Look): Promise<Engine> {
  const net = network(host, { width: W, height: H, backend });
  await net.whenReady();
  net
    .data(buildGraph({ nodeCount: POINTS.length, source: [], target: [], directed: false }))
    .style({ nodeRadius: 2, nodeFill: () => "#ffffff" })
    .layout({ backend: "positions", positions: new Float32Array(POINTS.flat()) });
  net.labels({ labelOf: () => TEXT, offset: [X + 10, 0], ...look });
  net.setTransform({ k: 1, x: 0, y: 0 });
  return net;
}

/** Give the page a real device scale factor (width and height 0 keep its size). */
async function setDeviceScale(ratio: number): Promise<void> {
  await cdp().send("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: ratio, mobile: false });
}

/** The top-left 2W × H CSS px of the test frame in device pixels (`page.screenshot` returns CSS pixels). */
async function capture(): Promise<ImageBitmap> {
  const frame = window.frameElement?.getBoundingClientRect();
  const clip = { x: frame?.x ?? 0, y: frame?.y ?? 0, width: 2 * W, height: H, scale: 1 };
  const { data } = await cdp().send("Page.captureScreenshot", { format: "png", clip });
  return createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
}

/** Per label, the overlay's ink centroid minus Canvas's, in CSS px. */
async function offsets(make: typeof plotLabels, ratio: number, look: Look): Promise<{ dx: number; dy: number }[]> {
  const row = document.createElement("div");
  row.style.cssText = `position:absolute;left:0;top:0;display:flex;width:${2 * W}px;height:${H}px;background:#fff`;
  const hosts = [document.createElement("div"), document.createElement("div")] as const;
  for (const h of hosts) { h.style.cssText = `position:relative;flex:none;width:${W}px;height:${H}px;overflow:hidden`; row.appendChild(h); }
  document.body.appendChild(row);
  const engines = [await make(hosts[0], "webgl", look), await make(hosts[1], "canvas", look)];
  expect(hosts[0].querySelectorAll("[data-label-id]").length).toBe(POINTS.length);
  const bitmap = await capture();
  for (const e of engines) e.destroy();
  row.remove();

  expect([bitmap.width, bitmap.height]).toEqual([2 * W * ratio, H * ratio]); // device pixels, not rescaled
  const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  const ink = (panel: number, i: number): { x: number; y: number } => {
    const w = W * ratio, h = ROW * ratio;
    const p = ctx.getImageData(panel * w, i * h, w, h).data;
    let m = 0, sx = 0, sy = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dark = 255 - p[(y * w + x) * 4 + 1]!; // the halo is white on white: the text alone
        m += dark; sx += dark * x; sy += dark * y;
      }
    }
    expect(m).toBeGreaterThan(1000);
    return { x: sx / m / ratio, y: sy / m / ratio };
  };
  return POINTS.map((_, i) => {
    const overlay = ink(0, i), canvas = ink(1, i);
    return { dx: overlay.x - canvas.x, dy: overlay.y - canvas.y };
  });
}

describe("WebGL overlay labels sit where Canvas draws them (#578)", () => {
  beforeAll(async () => {
    await page.viewport(2 * W + 40, H + 40);
  });
  afterEach(async () => {
    await cdp().send("Emulation.clearDeviceMetricsOverride");
  });

  const looks: [string, Look][] = [
    ["the default font", {}],
    ["a larger serif", { font: "15px Georgia, serif" }],
    ["style.lineHeight 1.6", { style: { lineHeight: "1.6" } }],
  ];
  for (const ratio of [1, 2]) {
    for (const [name, make] of [["plot", plotLabels], ["network", networkLabels]] as const) {
      it.each(looks)(`${name} labels at device scale ${ratio}, %s`, async (_look, look) => {
        await setDeviceScale(ratio);
        expect(window.devicePixelRatio).toBe(ratio);
        const off = await offsets(make, ratio, look);
        const worst = (k: "dx" | "dy") => Math.max(...off.map((o) => Math.abs(o[k])));
        const shown = off.map((o) => `${o.dx.toFixed(2)},${o.dy.toFixed(2)}`).join(" ");
        expect(worst("dy"), `dx,dy per label: ${shown}`).toBeLessThanOrEqual(MAX_OFFSET);
        expect(worst("dx"), `dx,dy per label: ${shown}`).toBeLessThanOrEqual(MAX_OFFSET);
      });
    }
  }
});
