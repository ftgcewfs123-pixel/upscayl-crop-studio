import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import {
  acceptThumbUpdate,
  applySelectionOp,
  cachedDisplayMask,
  cropRGBA,
  historyInit,
  historyPush,
  historyRedo,
  historyShortcut,
  historyUndo,
  syncDisplayMask,
  type DisplayMask,
  type Selection,
  type ShapeSelection,
} from "../crop-core/index";

function shapeAt(i: number, w: number, h: number): ShapeSelection {
  const x = (i % 7) * (w / 9) + 2;
  const y = ((i * 3) % 5) * (h / 7) + 2;
  const rw = Math.max(8, w / 8);
  const rh = Math.max(8, h / 8);
  const kind = i % 6;
  if (kind === 0) return { type: "rect", x, y, w: rw, h: rh };
  if (kind === 1) return { type: "rect", x, y, w: rw, h: rw };
  if (kind === 2) {
    return { type: "ellipse", cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rh / 2 };
  }
  if (kind === 3) {
    return { type: "ellipse", cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rw / 2 };
  }
  const points = [];
  const n = kind === 4 ? 12 : 40;
  for (let k = 0; k < n; k++) {
    const t = (k / n) * Math.PI * 2;
    points.push({
      x: x + (rw / 2) * (1 + Math.cos(t)),
      y: y + (rh / 2) * (1 + Math.sin(t) * (k % 2 === 0 ? 1 : 0.7)),
    });
  }
  return { type: "polygon", points };
}

function replay(count: number, w: number, h: number): Selection[] {
  const steps: Selection[] = [];
  let current: Selection | null = null;
  for (let i = 0; i < count; i++) {
    const mode = i === 0 ? "new" : i % 5 === 0 ? "subtract" : "add";
    current = applySelectionOp(current, shapeAt(i, w, h), mode);
    steps.push(current);
  }
  return steps;
}

test("undo and redo restore cached masks and the same geometry", () => {
  const steps = replay(52, 7680, 4320);
  const cache = new Map<string, DisplayMask>();
  const seen: Uint8Array[] = [];
  let prev: DisplayMask | null = null;
  for (const selection of steps) {
    if (selection.type !== "compound") {
      seen.push(new Uint8Array());
      prev = null;
      continue;
    }
    const mask = cachedDisplayMask(cache, "asset", prev, selection);
    assert.ok(mask);
    if (!mask) return;
    seen.push(new Uint8Array(mask.data));
    prev = mask;
  }
  const undoTimes: number[] = [];
  for (let i = steps.length - 2; i >= 0; i--) {
    const t0 = performance.now();
    const restored = cachedDisplayMask(cache, "asset", prev, steps[i]);
    undoTimes.push(performance.now() - t0);
    if (steps[i].type !== "compound") {
      assert.equal(restored, null);
      prev = null;
      continue;
    }
    assert.ok(restored);
    if (!restored) return;
    assert.equal(restored.data.length, seen[i].length);
    for (let p = 0; p < restored.data.length; p++) {
      assert.equal(restored.data[p], seen[i][p]);
    }
    prev = restored;
  }
  undoTimes.sort((a, b) => a - b);
  const median = undoTimes[Math.floor(undoTimes.length / 2)];
  const p95 = undoTimes[Math.min(undoTimes.length - 1, Math.ceil(undoTimes.length * 0.95) - 1)];
  assert.ok(median < 100, `median ${median}`);
  assert.ok(p95 < 100, `p95 ${p95}`);

  for (let i = 1; i < steps.length; i++) {
    const restored = cachedDisplayMask(cache, "asset", prev, steps[i]);
    if (steps[i].type !== "compound") continue;
    assert.ok(restored);
    if (!restored) return;
    for (let p = 0; p < restored.data.length; p++) {
      assert.equal(restored.data[p], seen[i][p]);
    }
    prev = restored;
  }
});

test("export after undo matches a fresh replay of that step", () => {
  const width = 96;
  const height = 64;
  const steps = replay(52, width, height);
  type Snap = { assets: { id: string; selection: Selection }[]; activeAssetId: string | null };
  let history = historyInit<Snap>({ assets: [], activeAssetId: null });
  for (const selection of steps) {
    history = historyPush(history, {
      assets: [{ id: "asset", selection }],
      activeAssetId: "asset",
    });
  }
  for (let i = 0; i < 20; i++) history = historyUndo(history);
  const restored = history.present.assets[0].selection;
  const fresh = replay(steps.length - 20, width, height).at(-1);
  assert.ok(fresh);
  assert.deepEqual(restored, fresh);
  const src = new Uint8Array(width * height * 4);
  src.fill(255);
  const fromHistory = cropRGBA(src, width, height, restored, { samples: 2 });
  const fromReplay = cropRGBA(src, width, height, fresh as Selection, { samples: 2 });
  assert.ok(fromHistory && fromReplay);
  if (!fromHistory || !fromReplay) return;
  assert.equal(fromHistory.width, fromReplay.width);
  assert.equal(fromHistory.height, fromReplay.height);
  assert.deepEqual(fromHistory.data, fromReplay.data);
  for (let i = 0; i < 20; i++) history = historyRedo(history);
  assert.deepEqual(history.present.assets[0].selection, steps[steps.length - 1]);
});

test("deleting an asset undoes back to one list entry and does not duplicate it", () => {
  type Snap = { assets: { id: string }[]; activeAssetId: string | null };
  let history = historyInit<Snap>({ assets: [], activeAssetId: null });
  history = historyPush(history, { assets: [{ id: "a" }], activeAssetId: "a" });
  history = historyPush(history, {
    assets: [{ id: "a" }, { id: "b" }],
    activeAssetId: "b",
  });
  history = historyPush(history, { assets: [{ id: "a" }], activeAssetId: "a" });
  assert.equal(history.present.assets.length, 1);
  history = historyUndo(history);
  assert.deepEqual(
    history.present.assets.map((asset) => asset.id),
    ["a", "b"],
  );
  history = historyUndo(history);
  assert.deepEqual(
    history.present.assets.map((asset) => asset.id),
    ["a"],
  );
  history = historyRedo(history);
  assert.equal(history.present.assets.length, 2);
});

test("undo shortcuts and stale thumbnail results", () => {
  assert.equal(historyShortcut({ key: "z", ctrlKey: true }), "undo");
  assert.equal(historyShortcut({ key: "z", ctrlKey: true, shiftKey: true }), "redo");
  assert.equal(historyShortcut({ key: "y", ctrlKey: true }), "redo");
  assert.equal(historyShortcut({ key: "Z", metaKey: true }), "undo");
  assert.equal(historyShortcut({ key: "z" }), null);
  assert.equal(acceptThumbUpdate(3, 3, "sel", "sel"), true);
  assert.equal(acceptThumbUpdate(3, 4, "sel", "sel"), false);
  assert.equal(acceptThumbUpdate(3, 3, "next", "prev"), false);
});

test("cached undo mask matches a full rebuild when the first shape covers the frame", () => {
  const cover: ShapeSelection = { type: "rect", x: 0, y: 0, w: 400, h: 300 };
  let selection: Selection = cover;
  const cache = new Map<string, DisplayMask>();
  let prev = cachedDisplayMask(cache, "asset", null, selection);
  for (let i = 1; i <= 12; i++) {
    selection = applySelectionOp(
      selection,
      shapeAt(i, 400, 300),
      i % 4 === 0 ? "subtract" : "add",
    );
    prev = cachedDisplayMask(cache, "asset", prev, selection);
  }
  const fresh = syncDisplayMask(null, selection);
  assert.ok(prev && fresh);
  if (!prev || !fresh) return;
  assert.equal(prev.data.length, fresh.data.length);
  for (let i = 0; i < prev.data.length; i++) assert.equal(prev.data[i], fresh.data[i]);
});
