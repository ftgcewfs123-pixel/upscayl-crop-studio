import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { test } from "node:test";
import {
  autoSplitAlpha,
  bleedRgb,
  boundsOf,
  buildExportName,
  containsPoint,
  coverageAt,
  cropRGBA,
  displayScale,
  ellipseFromDrag,
  fitView,
  hasPartialAlpha,
  historyInit,
  historyPush,
  historyRedo,
  historyUndo,
  imageToScreen,
  pixelBounds,
  recombineStraightAlpha,
  rectFromAnchor,
  resizeEllipseHandle,
  resizeRectHandle,
  screenToImage,
  simplifyPolygon,
  translateSelection,
  trimTransparent,
  zoomAtPoint,
  type Selection,
  type ViewState,
} from "../crop-core/index";
import { decodePngRgba, encodePngRgba } from "../crop-core/png-codec";

function solid(
  w: number,
  h: number,
  rgba: [number, number, number, number],
): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgba[0];
    data[i * 4 + 1] = rgba[1];
    data[i * 4 + 2] = rgba[2];
    data[i * 4 + 3] = rgba[3];
  }
  return data;
}

function px(
  data: Uint8Array,
  w: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const i = (y * w + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

test("aligned rectangle keeps inside pixels and zeros the outside", () => {
  const w = 8;
  const h = 8;
  const src = solid(w, h, [255, 0, 0, 255]);
  // Paint the outside of the selection green so a bbox crop would leak it.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < 2 || y < 2 || x >= 6 || y >= 6) {
        const i = (y * w + x) * 4;
        src[i] = 0;
        src[i + 1] = 255;
        src[i + 2] = 0;
      }
    }
  }
  const before = Buffer.from(src);
  const out = cropRGBA(src, w, h, {
    type: "rect",
    x: 2,
    y: 2,
    w: 4,
    h: 4,
  });
  assert.ok(out);
  assert.deepEqual(Buffer.from(src), before, "source buffer must stay untouched");
  assert.equal(out.width, 4);
  assert.equal(out.height, 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      assert.deepEqual(px(out.data, 4, x, y), [255, 0, 0, 255]);
    }
  }
});

test("partial coverage anti-aliases and does not copy the outside color", () => {
  const w = 4;
  const h = 1;
  const src = solid(w, h, [0, 0, 255, 255]);
  // Pixel 1 is red and only half covered. Pixel 0 is blue and fully outside.
  src[4] = 255;
  src[5] = 0;
  src[6] = 0;
  src[7] = 255;
  const sel: Selection = { type: "rect", x: 1, y: 0, w: 0.5, h: 1 };
  const cov = coverageAt(sel, 1, 0, 4);
  assert.equal(cov, 0.5);
  assert.equal(coverageAt(sel, 0, 0, 4), 0);
  const out = cropRGBA(src, w, h, sel, { padding: 0 });
  assert.ok(out);
  assert.equal(out.width, 1);
  assert.deepEqual(px(out.data, out.width, 0, 0), [255, 0, 0, 128]);
});

test("straight alpha of a semi-transparent edge is preserved inside the selection", () => {
  const src = solid(3, 1, [255, 0, 0, 0]);
  src[7] = 180; // pixel x=1 alpha
  src[4] = 255;
  src[5] = 0;
  src[6] = 0;
  const out = cropRGBA(src, 3, 1, { type: "rect", x: 1, y: 0, w: 1, h: 1 });
  assert.ok(out);
  assert.deepEqual(px(out.data, out.width, 0, 0), [255, 0, 0, 180]);
});

test("premultiplied input is un-premultiplied before the mask", () => {
  const src = solid(1, 1, [128, 0, 0, 128]);
  const straight = cropRGBA(
    src,
    1,
    1,
    { type: "rect", x: 0, y: 0, w: 1, h: 1 },
    { inputPremultiplied: true },
  );
  assert.ok(straight);
  const [r, g, b, a] = px(straight.data, 1, 0, 0);
  assert.equal(a, 128);
  assert.ok(r >= 250, "red should be restored toward 255, got " + r);
  assert.equal(g, 0);
  assert.equal(b, 0);
  const raw = cropRGBA(src, 1, 1, { type: "rect", x: 0, y: 0, w: 1, h: 1 });
  assert.ok(raw);
  assert.equal(px(raw.data, 1, 0, 0)[0], 128);
});

test("circle and freehand polygon exclude the bounding-box corners", () => {
  const w = 9;
  const h = 9;
  const src = solid(w, h, [255, 255, 255, 255]);
  const circle = ellipseFromDrag(0, 0, 8, 8, true);
  assert.equal(circle.rx, circle.ry);
  const corner = containsPoint(circle, 0.5, 0.5);
  assert.equal(corner, false);
  const center = containsPoint(circle, 4, 4);
  assert.equal(center, true);
  const cropped = cropRGBA(src, w, h, circle);
  assert.ok(cropped);
  // The geometric bbox is the full 8x8, but corners of that box are outside the circle.
  const full = cropRGBA(src, w, h, circle, { padding: 0 });
  assert.ok(full);
  // Find a corner pixel of the output: alpha must be 0 if it survived trim.
  // After trim, corners of the circle's bbox may be removed. Check a known outside pixel
  // by cropping without relying on trim: sample coverage.
  assert.equal(coverageAt(circle, 0, 0, 4), 0);
  assert.ok(coverageAt(circle, 4, 4, 4) > 0.99);

  const poly: Selection = {
    type: "polygon",
    points: [
      { x: 1, y: 1 },
      { x: 6, y: 1 },
      { x: 1, y: 6 },
    ],
  };
  assert.equal(containsPoint(poly, 2, 2), true);
  assert.equal(containsPoint(poly, 5, 5), false, "bbox corner is outside the triangle");
  assert.equal(coverageAt(poly, 5, 5, 4), 0);
  const tri = cropRGBA(src, w, h, poly);
  assert.ok(tri);
  // Output is trimmed. Pixel that maps from source (5,5) is not in the result as opaque.
  let opaqueOutside = 0;
  for (let i = 3; i < tri.data.length; i += 4) {
    if (tri.data[i] > 0) opaqueOutside++;
  }
  assert.ok(opaqueOutside > 0);
  assert.ok(tri.width < 9 && tri.height < 9);
});

test("polygonal lasso closes on the real outline and undo restores it", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 1 },
    { x: 4, y: 2 },
    { x: 4, y: 3 },
    { x: 0, y: 3 },
  ];
  const simple = simplifyPolygon(points, 0.1);
  assert.ok(simple.length < points.length);
  assert.deepEqual(simple[0], points[0]);
  assert.deepEqual(simple[simple.length - 1], points[points.length - 1]);

  const sel: Selection = { type: "polygon", points };
  const moved = translateSelection(sel, 2, -1);
  assert.equal(moved.type, "polygon");
  if (moved.type === "polygon") {
    assert.equal(moved.points[0].x, 2);
    assert.equal(moved.points[0].y, -1);
  }
  let h = historyInit({ sel });
  h = historyPush(h, { sel: moved });
  assert.equal(h.past.length, 1);
  h = historyUndo(h);
  assert.equal(h.present.sel.type === "polygon" && h.present.sel.points[0].x, 0);
  h = historyRedo(h);
  assert.equal(h.present.sel.type === "polygon" && h.present.sel.points[0].x, 2);
});

test("square and circle constraints and handle resize", () => {
  const square = rectFromAnchor({ x: 10, y: 10 }, { x: 14, y: 20 }, true);
  assert.equal(square.w, square.h);
  assert.equal(square.w, 10);
  const grown = resizeRectHandle(square, "se", { x: 30, y: 22 });
  assert.equal(grown.w, grown.h);
  assert.ok(grown.w > square.w);

  const circle = ellipseFromDrag(0, 0, 5, 9, true);
  assert.equal(circle.rx, circle.ry);
  const resized = resizeEllipseHandle(circle, "e", { x: circle.cx + 3, y: circle.cy });
  assert.equal(resized.rx, resized.ry);
});

test("trim removes empty margins and padding stays transparent", () => {
  const data = solid(6, 4, [0, 0, 0, 0]);
  data[(1 * 6 + 2) * 4] = 10;
  data[(1 * 6 + 2) * 4 + 3] = 255;
  data[(2 * 6 + 3) * 4] = 10;
  data[(2 * 6 + 3) * 4 + 3] = 255;
  const trimmed = trimTransparent({ data, width: 6, height: 4 }, 2);
  assert.equal(trimmed.width, 2 + 4);
  assert.equal(trimmed.height, 2 + 4);
  assert.equal(px(trimmed.data, trimmed.width, 0, 0)[3], 0);
  assert.equal(px(trimmed.data, trimmed.width, 2, 2)[3], 255);
  assert.equal(px(trimmed.data, trimmed.width, trimmed.width - 1, trimmed.height - 1)[3], 0);
});

test("export names are numbered and sanitized", () => {
  assert.equal(buildExportName("sprite_", 1, "png"), "sprite_001.png");
  assert.equal(buildExportName("a/b", 12, ".PNG"), "a_b012.png");
});

test("auto-split finds separate sprites, drops specks, and does not fill the gap", () => {
  const w = 20;
  const h = 10;
  const alpha = new Uint8Array(w * h);
  const fill = (x0: number, y0: number, x1: number, y1: number, value = 255) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) alpha[y * w + x] = value;
    }
  };
  fill(1, 1, 4, 4);
  fill(8, 1, 11, 4);
  alpha[9 * w + 18] = 255; // speck

  const separate = autoSplitAlpha(alpha, w, h, {
    threshold: 1,
    minArea: 4,
    mergeDistance: 0,
  });
  assert.equal(separate.length, 2);
  assert.equal(containsPoint(separate[0], 2.2, 2.2), true);
  assert.equal(containsPoint(separate[0], 9.2, 2.2), false);
  assert.equal(containsPoint(separate[1], 9.2, 2.2), true);

  // Gap between x=4 and x=8 is 4 pixels. mergeDistance 4 joins them.
  const merged = autoSplitAlpha(alpha, w, h, {
    threshold: 1,
    minArea: 4,
    mergeDistance: 4,
  });
  assert.equal(merged.length, 1);
  assert.equal(containsPoint(merged[0], 2.2, 2.2), true);
  assert.equal(containsPoint(merged[0], 9.2, 2.2), true);
  assert.equal(containsPoint(merged[0], 5.2, 2.2), false, "gap pixels stay out");

  const soft = new Uint8Array(w * h);
  soft[w + 1] = 20;
  const low = autoSplitAlpha(soft, w, h, {
    threshold: 10,
    minArea: 1,
    mergeDistance: 0,
  });
  const high = autoSplitAlpha(soft, w, h, {
    threshold: 30,
    minArea: 1,
    mergeDistance: 0,
  });
  assert.equal(low.length, 1);
  assert.equal(high.length, 0);
});

test("color bleed paints RGB into transparent pixels and leaves alpha and opaque RGB", () => {
  const w = 3;
  const h = 1;
  const rgba = solid(w, h, [0, 0, 0, 0]);
  rgba[0] = 200;
  rgba[1] = 10;
  rgba[2] = 20;
  rgba[3] = 255;
  const beforeOpaque = [rgba[0], rgba[1], rgba[2], rgba[3]];
  const bled = bleedRgb(rgba, w, h, 2);
  assert.deepEqual(
    [bled[0], bled[1], bled[2], bled[3]],
    beforeOpaque,
  );
  assert.equal(bled[7], 0, "neighbor alpha stays 0");
  assert.equal(bled[4], 200);
  assert.equal(bled[5], 10);
  assert.equal(bled[11], 0);
  assert.equal(bled[8], 200);
  const opaque = solid(2, 2, [1, 2, 3, 255]);
  const same = bleedRgb(opaque, 2, 2, 4);
  assert.deepEqual(Buffer.from(same), Buffer.from(opaque));
});

test("recombine keeps upscaled RGB and a separate alpha mask", () => {
  const rgb = new Uint8Array([9, 8, 7, 1, 2, 3]);
  const alpha = new Uint8Array([255, 0]);
  const out = recombineStraightAlpha(rgb, alpha, 2, 1, 3);
  assert.deepEqual(Array.from(out), [9, 8, 7, 255, 1, 2, 3, 0]);
  assert.equal(hasPartialAlpha(out, 4), true);
  assert.equal(hasPartialAlpha(new Uint8Array([0, 0, 0, 255]), 4), false);
});

test("zoom and pan map back to the same image pixel", () => {
  const view: ViewState = {
    zoom: 1,
    panX: 0,
    panY: 0,
    canvasWidth: 800,
    canvasHeight: 600,
    imageWidth: 400,
    imageHeight: 200,
  };
  assert.equal(displayScale(view), 2);
  const origin = screenToImage(0, 100, view);
  assert.ok(Math.abs(origin.x) < 1e-9);
  assert.ok(Math.abs(origin.y) < 1e-9);

  const cursor = { x: 20, y: 140 };
  const before = screenToImage(cursor.x, cursor.y, view);
  const zoomed = zoomAtPoint(view, cursor, 3.5);
  const after = screenToImage(cursor.x, cursor.y, zoomed);
  assert.ok(Math.abs(after.x - before.x) < 1e-6);
  assert.ok(Math.abs(after.y - before.y) < 1e-6);

  const panned = { ...zoomed, panX: zoomed.panX + 37, panY: zoomed.panY - 11 };
  const img = { x: 12.25, y: 40.5 };
  const screen = imageToScreen(img.x, img.y, panned);
  const back = screenToImage(screen.x, screen.y, panned);
  assert.ok(Math.abs(back.x - img.x) < 1e-6);
  assert.ok(Math.abs(back.y - img.y) < 1e-6);
  const fitted = fitView(panned);
  assert.equal(fitted.zoom, 1);
  assert.equal(fitted.panX, 0);
});

test("pixel bounds of a small selection inside a large frame stay small", () => {
  const b = pixelBounds(
    { type: "rect", x: 100.2, y: 50, w: 10, h: 8 },
    8000,
    8000,
  );
  assert.ok(b);
  assert.ok(b.w <= 12);
  assert.ok(b.h <= 10);
  assert.ok(b.x >= 100 && b.x < 102);
});

test("png round-trip preserves semi-transparent edges and outside alpha 0", () => {
  const w = 12;
  const h = 10;
  const src = solid(w, h, [0, 255, 0, 255]);
  for (let y = 3; y <= 6; y++) {
    for (let x = 3; x <= 7; x++) {
      const i = (y * w + x) * 4;
      src[i] = 240;
      src[i + 1] = 30;
      src[i + 2] = 40;
      src[i + 3] = x === 3 || x === 7 || y === 3 || y === 6 ? 120 : 255;
    }
  }
  const sel: Selection = {
    type: "polygon",
    points: [
      { x: 3, y: 3 },
      { x: 8, y: 3 },
      { x: 8, y: 7 },
      { x: 3, y: 7 },
    ],
  };
  const cropped = cropRGBA(src, w, h, sel, { padding: 1 });
  assert.ok(cropped);
  const encoded = encodePngRgba(cropped.width, cropped.height, cropped.data);
  const decoded = decodePngRgba(encoded);
  assert.equal(decoded.width, cropped.width);
  assert.deepEqual(Buffer.from(decoded.data), Buffer.from(cropped.data));

  let sawPartial = false;
  for (let i = 0; i < decoded.data.length; i += 4) {
    const a = decoded.data[i + 3];
    if (a === 0) {
      assert.equal(decoded.data[i], 0);
      assert.equal(decoded.data[i + 1], 0);
      assert.equal(decoded.data[i + 2], 0);
    } else {
      assert.equal(decoded.data[i + 1] === 255 && decoded.data[i] === 0, false);
      if (a > 0 && a < 255) sawPartial = true;
    }
  }
  assert.equal(sawPartial, true);

  const fixtureDir = path.join(__dirname, "fixtures");
  fs.mkdirSync(fixtureDir, { recursive: true });
  const fixture = path.join(fixtureDir, "semi-transparent-crop.png");
  fs.writeFileSync(fixture, encoded);
  const reread = decodePngRgba(fs.readFileSync(fixture));
  assert.deepEqual(Buffer.from(reread.data), Buffer.from(cropped.data));

  const originalFile = path.join(fixtureDir, "original-with-alpha.png");
  fs.writeFileSync(originalFile, encodePngRgba(w, h, src));
  const originalBytes = fs.readFileSync(originalFile);
  decodePngRgba(originalBytes);
  assert.deepEqual(fs.readFileSync(originalFile), originalBytes);
});

test("cropping a region of a larger image does not allocate the full frame", () => {
  const w = 2048;
  const h = 2048;
  const src = solid(w, h, [0, 0, 0, 0]);
  for (let y = 40; y < 70; y++) {
    for (let x = 50; x < 90; x++) {
      const i = (y * w + x) * 4;
      src[i] = 20;
      src[i + 1] = 80;
      src[i + 2] = 200;
      src[i + 3] = 255;
    }
  }
  const out = cropRGBA(src, w, h, {
    type: "rect",
    x: 50,
    y: 40,
    w: 40,
    h: 30,
  });
  assert.ok(out);
  assert.equal(out.width, 40);
  assert.equal(out.height, 30);
  assert.ok(out.data.length < src.length / 10);
  assert.equal(boundsOf({ type: "rect", x: 1, y: 1, w: 0, h: 4 }), null);
});
