import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { geoEquirectangular } from "d3-geo";
import { GeoMap } from "./GeoMap.js";
import { Plot } from "./Plot.js";

/** #600: both wrappers hand the engine option `onContextUnrestored` through, always calling the latest prop. */

interface CaseProps {
  onReady: () => void;
  onContextUnrestored: () => void;
}

const projection = geoEquirectangular().scale(30).translate([60, 60]);
const wrappers: [string, (p: CaseProps) => ReactElement][] = [
  ["GeoMap", (p) => <GeoMap width={120} height={120} projection={projection} backend="webgl" {...p} />],
  ["Plot", (p) => <Plot width={120} height={120} backend="webgl" {...p} />],
];

afterEach(() => {
  vi.useRealTimers();
});

describe("onContextUnrestored on the React wrappers (#600)", () => {
  it.each(wrappers)("<%s> calls the latest prop once when a lost context does not come back", async (_name, element) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      const first = vi.fn();
      const latest = vi.fn();
      const ready = vi.fn();
      await new Promise<void>((resolve) => {
        ready.mockImplementation(() => resolve());
        root.render(element({ onReady: ready, onContextUnrestored: first }));
      });
      const canvas = host.querySelector("canvas");
      const ext = canvas?.getContext("webgl2")?.getExtension("WEBGL_lose_context");
      if (!canvas || !ext) throw new Error("WEBGL_lose_context unavailable");

      // The engine's wait for the context starts in its own (earlier) listener for this event.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const lost = new Promise((resolve) => canvas.addEventListener("webglcontextlost", resolve, { once: true }));
      ext.loseContext();
      await lost;
      flushSync(() => root.render(element({ onReady: ready, onContextUnrestored: latest })));
      expect(latest).not.toHaveBeenCalled();

      vi.advanceTimersByTime(60_000); // well past the engine's wait
      expect(latest).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      expect(latest).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
      // The new callback needed no new engine.
      expect(ready).toHaveBeenCalledTimes(1);
      expect(host.querySelector("canvas")).toBe(canvas);
    } finally {
      root.unmount();
      host.remove();
    }
  });
});
