import { MAX_ZOOM, MIN_ZOOM, keepInView, scaleOf, stepZoom, toCanvas, zoomAt } from "./canvasView";

const toScreen = (p, v) => ({ x: v.x + p.x * scaleOf(v), y: v.y + p.y * scaleOf(v) });

describe("toCanvas", () => {
  test("undoes the pan and the zoom", () => {
    const view = { x: 30, y: -12, zoom: 2.5 };
    const p = toCanvas(toScreen({ x: 140, y: 75 }, view), view);
    expect(p.x).toBeCloseTo(140);
    expect(p.y).toBeCloseTo(75);
  });
});

describe("zoomAt", () => {
  test("the spot under the pointer stays under the pointer", () => {
    const at = { x: 412, y: 233 };
    const before = { x: -55, y: 18, zoom: 1.25 };
    const after = zoomAt(before, at, 2);
    expect(after.zoom).toBe(2);
    const a = toCanvas(at, before);
    const b = toCanvas(at, after);
    expect(b.x).toBeCloseTo(a.x);
    expect(b.y).toBeCloseTo(a.y);
  });

  test("stops at both ends of the range, without drifting", () => {
    const at = { x: 100, y: 100 };
    const top = { x: 5, y: 6, zoom: MAX_ZOOM };
    const bottom = { x: 5, y: 6, zoom: MIN_ZOOM };
    expect(zoomAt(top, at, 99)).toBe(top);
    expect(zoomAt(bottom, at, 0.01)).toBe(bottom);
  });
});

describe("stepZoom", () => {
  test("moves 5% at a time, all the way up and back", () => {
    const every5 = Array.from({ length: 56 }, (_, i) => (25 + i * 5) / 100);
    let z = MIN_ZOOM;
    const up = [z];
    while (z < MAX_ZOOM) up.push((z = stepZoom(z, 1)));
    expect(up).toEqual(every5);
    const down = [z];
    while (z > MIN_ZOOM) down.push((z = stepZoom(z, -1)));
    expect(down.reverse()).toEqual(every5);
  });

  test("goes to the next multiple of 5% from anywhere a pinch can stop, and holds at the ends", () => {
    expect(stepZoom(1.37, 1)).toBe(1.4);
    expect(stepZoom(1.37, -1)).toBe(1.35);
    expect(stepZoom(1.5000001, -1)).toBe(1.45);
    expect(stepZoom(1.4999999, 1)).toBe(1.55);
    expect(stepZoom(0.62, 1)).toBe(0.65);
    expect(stepZoom(0.62, -1)).toBe(0.6);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });
});

describe("keepInView", () => {
  const size = { width: 1000, height: 600 };
  const edges = (v, b) => ({ ...toScreen({ x: b.left, y: b.top }, v), right: v.x + b.right * scaleOf(v), bottom: v.y + b.bottom * scaleOf(v) });

  test("a small patch in the corner is still whole after magnifying", () => {
    const b = { left: 60, top: 40, right: 315, bottom: 150 };
    const zoomed = zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 500, y: 300 }, 3);
    expect(edges(zoomed, b).x).toBeLessThan(0);
    const e = edges(keepInView(zoomed, b, size), b);
    expect(e.x).toBeGreaterThanOrEqual(0);
    expect(e.y).toBeGreaterThanOrEqual(0);
    expect(e.right).toBeLessThanOrEqual(size.width);
    expect(e.bottom).toBeLessThanOrEqual(size.height);
  });

  test("a patch too big for the window is whole once zoomed out far enough", () => {
    const b = { left: 20, top: 20, right: 2300, bottom: 1400 };
    const e = edges(keepInView(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 500, y: 300 }, 0.4), b, size), b);
    expect(e.x).toBeGreaterThanOrEqual(0);
    expect(e.y).toBeGreaterThanOrEqual(0);
    expect(e.right).toBeLessThanOrEqual(size.width);
    expect(e.bottom).toBeLessThanOrEqual(size.height);
  });

  test("a patch bigger than the window fills it", () => {
    const b = { left: 0, top: 0, right: 900, bottom: 500 };
    const e = edges(keepInView({ x: 400, y: -2000, zoom: 2 }, b, size), b);
    expect(e.x).toBeLessThanOrEqual(20);
    expect(e.bottom).toBeGreaterThanOrEqual(size.height - 20);
  });

  test("changes nothing when the patch is already well placed, or there is none", () => {
    const view = { x: 10, y: 10, zoom: 1 };
    expect(keepInView(view, { left: 100, top: 100, right: 400, bottom: 300 }, size)).toEqual(view);
    expect(keepInView(view, null, size)).toBe(view);
  });
});
