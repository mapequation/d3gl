---
"@mapequation/d3gl": patch
---

The React components `<GeoMap>` and `<Plot>` take an `onContextUnrestored` prop (#600). It is called once when the browser has taken the WebGL context away and not given it back, so a React app can tell its user or switch to Canvas. A new callback on a re-render is used without rebuilding the engine.

The React `<D3GL>` component uses less GPU memory (#304): its `MapController` now creates the offscreen image it reads pixels, picks and PNGs from on the first such call instead of at start. That saves 4 bytes per CSS pixel, about 8.3 MB at 1920×1080, for every map that never asks for one.
