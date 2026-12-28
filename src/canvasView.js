// The canvas view: { x, y, zoom }. A canvas point p is drawn at x + p.x * zoom,
// y + p.y * zoom, measured from the svg's top left corner.

const ZOOM_LEVELS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MIN_ZOOM = ZOOM_LEVELS[0];
const MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

// Space left between the patch and the window's edge.
const EDGE = 20;

const toCanvas = (point, view) => ({
  x: (point.x - view.x) / view.zoom,
  y: (point.y - view.y) / view.zoom,
});

// Change the zoom while the canvas point under `at` (svg pixels) stays put.
function zoomAt(view, at, zoom) {
  const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  if (next === view.zoom) return view;
  const p = toCanvas(at, view);
  return { x: at.x - p.x * next, y: at.y - p.y * next, zoom: next };
}

// The next level up (dir 1) or down (dir -1). A pinch can stop between levels.
function stepZoom(zoom, dir) {
  return dir > 0
    ? ZOOM_LEVELS.find((z) => z > zoom + 0.005) ?? MAX_ZOOM
    : [...ZOOM_LEVELS].reverse().find((z) => z < zoom - 0.005) ?? MIN_ZOOM;
}

// Shift the view so the patch (bounds in canvas units, null when empty) is
// whole when it fits in the window, and leaves no empty side when it does not.
function keepInView(view, bounds, size) {
  if (!bounds) return view;
  const shift = (offset, from, to, room) => {
    const atStart = EDGE - from * view.zoom;
    const atEnd = room - EDGE - to * view.zoom;
    return Math.max(Math.min(atStart, atEnd), Math.min(Math.max(atStart, atEnd), offset));
  };
  return {
    x: shift(view.x, bounds.left, bounds.right, size.width),
    y: shift(view.y, bounds.top, bounds.bottom, size.height),
    zoom: view.zoom,
  };
}

export { MAX_ZOOM, MIN_ZOOM, ZOOM_LEVELS, keepInView, stepZoom, toCanvas, zoomAt };
