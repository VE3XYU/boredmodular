// The canvas view: { x, y, zoom }. A canvas point p is drawn at x + p.x * scale,
// y + p.y * scale, measured from the svg's top left corner. `zoom` is what the
// zoom control reads, 1 for 100%, where a canvas unit is FULL_SIZE pixels.

const FULL_SIZE = 1.05;
const scaleOf = (view) => view.zoom * FULL_SIZE;

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3;
const STEP = 5; // percent

// Space left between the patch and the window's edge.
const EDGE = 20;

const toCanvas = (point, view) => ({
  x: (point.x - view.x) / scaleOf(view),
  y: (point.y - view.y) / scaleOf(view),
});

// Change the zoom while the canvas point under `at` (svg pixels) stays put.
function zoomAt(view, at, zoom) {
  const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  if (next === view.zoom) return view;
  const p = toCanvas(at, view);
  const scale = next * FULL_SIZE;
  return { x: at.x - p.x * scale, y: at.y - p.y * scale, zoom: next };
}

// The next multiple of 5% up (dir 1) or down (dir -1). A pinch can stop between
// them; within half a percent of one counts as being on it.
function stepZoom(zoom, dir) {
  const steps = (zoom * 100) / STEP;
  const next = dir > 0 ? Math.floor(steps + 0.1) + 1 : Math.ceil(steps - 0.1) - 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, (next * STEP) / 100));
}

// Shift the view so the patch (bounds in canvas units, null when empty) is
// whole when it fits in the window, and leaves no empty side when it does not.
function keepInView(view, bounds, size) {
  if (!bounds) return view;
  const scale = scaleOf(view);
  const shift = (offset, from, to, room) => {
    const atStart = EDGE - from * scale;
    const atEnd = room - EDGE - to * scale;
    return Math.max(Math.min(atStart, atEnd), Math.min(Math.max(atStart, atEnd), offset));
  };
  return {
    x: shift(view.x, bounds.left, bounds.right, size.width),
    y: shift(view.y, bounds.top, bounds.bottom, size.height),
    zoom: view.zoom,
  };
}

export { FULL_SIZE, MAX_ZOOM, MIN_ZOOM, keepInView, scaleOf, stepZoom, toCanvas, zoomAt };
