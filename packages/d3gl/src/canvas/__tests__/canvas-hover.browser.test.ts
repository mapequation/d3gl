import { describe, it, expect } from "vitest";
import { CanvasBackend } from "../canvas-backend.js";
import type { TextData } from "../../core/index.js";

// The one-label hover slot (#496) keeps the pixels under the hovered label and puts them back on clear. Its
// kept rectangle must cover everything the label paints, including the halo's miter spikes at sharp glyph
// corners, which reach up to TEXT_HALO_MITER_LIMIT × the halo width beyond the glyphs (#571).
// A rotated label's chip is turned with its text, so it covers the trimmed label beneath (#585).

const SIZE = 400;
const FONT = "16px sans-serif";
const TEXT = "WVWVW MNMN 1477"; // acute corners: their miter spikes reach farthest
const CASES: Pick<TextData, "align" | "rotation">[] = [
  { align: "start" },
  { align: "start", rotation: Math.PI / 6 },
  { align: "middle", rotation: Math.PI / 2 },
  { align: "end", rotation: -0.8 },
];

function setup() {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  document.body.appendChild(canvas);
  const backend = new CanvasBackend(canvas, SIZE, SIZE);
  backend.render(); // an empty frame: every pixel transparent
  const ctx = canvas.getContext("2d")!;
  ctx.font = FONT;
  const width = ctx.measureText(TEXT).width;
  /** The alpha of every pixel. */
  const alpha = () => ctx.getImageData(0, 0, SIZE, SIZE).data.filter((_, i) => i % 4 === 3);
  return { backend, width, alpha, end: () => { backend.destroy(); canvas.remove(); } };
}

const painted = (alpha: Uint8ClampedArray): number => alpha.filter((a) => a > 0).length;

describe.each(CASES)("Canvas hover slot, align $align, rotation $rotation", (placed) => {
  const td: TextData = { x: 200, y: 200, text: TEXT, font: FONT, color: "#000", halo: { color: "#00f", width: 3 }, ...placed };

  it("restores every pixel the hover painted, halo spikes included", () => {
    const { backend, width, alpha, end } = setup();
    backend.setHoverText({ text: td, width, height: 16 });
    expect(painted(alpha())).toBeGreaterThan(100); // the hover drew its chip and label
    backend.setHoverText(null);
    expect(painted(alpha())).toBe(0);
    end();
  });

  it("the chip covers the text, and no more than the text's padded box", () => {
    const { backend, width, alpha, end } = setup();
    backend.setTextLayer([{ ...td, halo: undefined }]);
    backend.render();
    const ink = alpha();
    backend.setTextLayer([]);
    backend.render();
    backend.setHoverText({ text: { ...td, text: "" }, width, height: 16 }); // the chip alone
    const chip = alpha();
    expect(painted(ink)).toBeGreaterThan(100);
    expect(ink.filter((a, i) => a > 0 && chip[i] !== 255).length, "text pixels off the chip").toBe(0);
    const box = (width + 6) * 18; // 3 px of halo each side, 1 px above and below
    expect(Math.abs(chip.reduce((sum, a) => sum + a / 255, 0) / box - 1)).toBeLessThan(0.02);
    end();
  });
});
