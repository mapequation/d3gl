---
"@mapequation/d3gl": patch
---

The React components `<GeoMap>` and `<Plot>` take an `onContextUnrestored` prop (#600). It is called once when the browser has taken the WebGL context away and not given it back, so a React app can tell its user or switch to Canvas. A new callback on a re-render is used without rebuilding the engine.
