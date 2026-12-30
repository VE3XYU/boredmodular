import { MODULE_WIDTH, getModuleHeight } from "./moduleLayout";

// Magnetic distance for drop-snap. If a dropped module's bbox (inflated by
// this margin on all sides) overlaps another module's bbox, the dropped
// module snaps edge to edge with that neighbour. Far drops keep
// their exact cursor position. Small enough that two modules can stand close
// together without touching.
const SNAP_MARGIN = 8;

// Snap will never shove a module sideways by more than this. Roughly one
// centimetre at 96 DPI, so a misaligned column to either side does not
// yank the dropped module to a column it was clearly not aiming at.
const MAX_SNAP_X_SHIFT = 40;

// Modules whose left edges are closer than this stand in one column. A module
// beside the dropped one is neither above nor below it, however near it is.
const sameColumn = (a, b) => Math.abs(a.x - b.x) < MODULE_WIDTH / 2;

function rectsOverlap(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

// The nearest module above a dropped one and the nearest below it, in its
// column, going by their centres. Either may be null. `near` says that it is
// within SNAP_MARGIN of the dropped one, or overlaps it.
function findColumnNeighbours(dragged, others) {
  const dcy = dragged.y + dragged.h / 2;
  let above = null;
  let below = null;
  for (const o of others) {
    if (!sameColumn(o, dragged)) continue;
    const h = getModuleHeight(o.type, o.params);
    const dist = Math.abs(o.y + h / 2 - dcy);
    const near = rectsOverlap(
      dragged.x - SNAP_MARGIN, dragged.y - SNAP_MARGIN, dragged.w + 2 * SNAP_MARGIN, dragged.h + 2 * SNAP_MARGIN,
      o.x, o.y, MODULE_WIDTH, h,
    );
    if (o.y + h / 2 < dcy) {
      if (!above || dist < above.dist) above = { mod: o, h, dist, near };
    } else if (!below || dist < below.dist) below = { mod: o, h, dist, near };
  }
  return { above, below };
}

// Moves a column of modules down by `delta`. A gap between two of them takes up
// as much of the move as it can, so what stands further down may not move at all.
function makeRoom(column, delta) {
  const pushed = new Map();
  let bottom = Infinity; // of the modules so far, before the move
  for (const o of [...column].sort((a, b) => a.y - b.y)) {
    delta -= Math.max(0, o.y - bottom);
    if (delta <= 0) break;
    pushed.set(o.id, o.y + delta);
    const end = o.y + getModuleHeight(o.type, o.params);
    bottom = bottom === Infinity ? end : Math.max(bottom, end);
  }
  return pushed;
}

// Where a dropped module lands in the column at `x`: under the module above it
// if that is in range, otherwise on top of the one below, or null if neither is.
// It never lands on a module: it stays clear of the one above, and the ones under
// it in its column make room. Where they end up is in `pushed`, a Map of id to y.
// `under` says that it is against the module above.
function snapInColumn(x, y, h, others) {
  const { above, below } = findColumnNeighbours({ x, y, w: MODULE_WIDTH, h }, others);
  const target = above?.near ? above : below?.near ? below : null;
  if (!target || Math.abs(target.mod.x - x) > MAX_SNAP_X_SHIFT) return null;

  const ceiling = above ? above.mod.y + above.h : -Infinity;
  const snapX = target.mod.x;
  const snapY = target === above ? ceiling : Math.max(ceiling, below.mod.y - h);
  let pushed = new Map();
  if (below) {
    const column = others.filter((o) => sameColumn(o, { x: snapX }) && o.y >= below.mod.y);
    pushed = makeRoom(column, Math.max(0, snapY + h - below.mod.y));
  }
  return { x: snapX, y: snapY, pushed, under: snapY === ceiling };
}

// The spot edge to edge with the nearest module beside a dropped one, their tops
// in line, or null. A module counts if the two share some height. Of several on
// that side, the one with the nearest top is chosen.
function findBeside(x, y, h, others) {
  let best = null;
  for (const o of others) {
    if (y >= o.y + getModuleHeight(o.type, o.params) || y + h <= o.y) continue;
    for (const [sideX, gap] of [[o.x + MODULE_WIDTH, x - o.x - MODULE_WIDTH], [o.x - MODULE_WIDTH, o.x - MODULE_WIDTH - x]]) {
      if (gap > SNAP_MARGIN || gap < -MAX_SNAP_X_SHIFT) continue;
      const nearer = best === null ? -1 : Math.abs(sideX - x) - Math.abs(best.x - x);
      if (nearer < 0 || (nearer === 0 && Math.abs(o.y - y) < Math.abs(best.y - y))) best = { x: sideX, y: o.y };
    }
  }
  return best;
}

// Resolve a dropped module's final position. Returns the snapped (x, y) if a
// neighbour is in magnetic range, otherwise null (caller keeps the raw drop
// coordinates). Two columns can pull at it: the one it stands in, and the one
// edge to edge with a module beside it. The first wins only if there is a module
// above to go under and that column is closer; one below does not count, or
// nothing could go beside a module at the top of a patch.
function resolveDropSnap({ x, y, type, params, ignoreId, modules }) {
  const h = getModuleHeight(type, params);
  const others = modules.filter((m) => m.id !== ignoreId);
  const own = snapInColumn(x, y, h, others);
  const beside = findBeside(x, y, h, others);
  if (!beside) return own;
  if (own?.under && Math.abs(own.x - x) < Math.abs(beside.x - x)) return own;

  const there = snapInColumn(beside.x, y, h, others);
  if (there?.under && there.x === beside.x) return there;
  const blocked = others.some((o) => rectsOverlap(beside.x, beside.y, MODULE_WIDTH, h, o.x, o.y, MODULE_WIDTH, getModuleHeight(o.type, o.params)));
  if (!blocked) return { ...beside, pushed: new Map() };
  return there ? { ...there, x: beside.x } : { x: beside.x, y, pushed: new Map() };
}

// Apply a resolved drop-snap to the module list: move the dragged module to
// the snapped position, and the ones that make room for it to theirs.
function applyDropSnap(modules, draggedId, { x, y, pushed }) {
  return modules.map((m) => {
    if (m.id === draggedId) return { ...m, x, y };
    return pushed.has(m.id) ? { ...m, y: pushed.get(m.id) } : m;
  });
}

export { applyDropSnap, resolveDropSnap };
