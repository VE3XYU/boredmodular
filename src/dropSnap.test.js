import { applyDropSnap, resolveDropSnap } from "./dropSnap";
import { MODULE_WIDTH as W, getModuleHeight } from "./moduleLayout";

// Dropping a module near another one puts them edge to edge. LogicInv is 30
// tall and ADSREnv is much taller; neither needs its params for its height here.

const at = (id, x, y, type = "LogicInv") => ({ id, type, x, y, params: {} });
const H = getModuleHeight("LogicInv", {});

// Drops `d` and returns where every module that moved ended up.
const drop = (d, ...others) => {
  const before = [d, ...others];
  const snapped = resolveDropSnap({ ...d, ignoreId: d.id, modules: before });
  const after = snapped ? applyDropSnap(before, d.id, snapped) : before;
  return Object.fromEntries(after.filter((m, i) => m.x !== before[i].x || m.y !== before[i].y).map((m) => [m.id, [m.x, m.y]]));
};

test("a drop near the bottom or top of a module goes edge to edge with it", () => {
  expect(drop(at("d", 10, H + 7), at("a", 0, 0))).toEqual({ d: [0, H] });
  expect(drop(at("d", 10, 200 - H - 7), at("b", 0, 200))).toEqual({ d: [0, 200 - H] });
});

test("a drop far from everything stays where it is", () => {
  expect(drop(at("d", 0, 300), at("a", 0, 0))).toEqual({});
  expect(drop(at("d", 100, H + 5), at("a", 0, 0))).toEqual({});
});

test("a drop close to a module, but not touching it, stays where it is", () => {
  expect(drop(at("d", 0, H + 10), at("a", 0, 0))).toEqual({});
  expect(drop(at("d", 0, 200 - H - 10), at("b", 0, 200))).toEqual({});
  expect(drop(at("d", W + 10, 0), at("a", 0, 0))).toEqual({});
  expect(drop(at("d", -W - 10, 0), at("a", 0, 0))).toEqual({});
  expect(drop(at("d", 0, H + 10), at("a", 0, 0), at("b", 0, 2 * H + 20))).toEqual({});
});

test("a snap does not land on a module that was out of range", () => {
  // Overlaps the one above by 15 and stands 10 clear of the one below.
  expect(drop(at("d", 0, H - 15), at("a", 0, 0), at("b", 0, 2 * H - 5))).toEqual({ d: [0, H], b: [0, 2 * H] });
  // Stands 10 clear of the one above and overlaps the one below by 15.
  expect(drop(at("d", 0, H + 10), at("a", 0, 0), at("b", 0, 2 * H - 5))).toEqual({ d: [0, H], b: [0, 2 * H] });
});

test("a drop between two modules pushes the lower one down to make room", () => {
  expect(drop(at("d", 0, H), at("a", 0, 0), at("b", 0, H + 5))).toEqual({ b: [0, 2 * H] });
});

test("a stack that is pushed stays together, and a gap below it takes up the push", () => {
  const moved = drop(at("d", 0, H + 1), at("a", 0, 0), at("b", 0, H + 10), at("c", 0, 2 * H + 10), at("far", 0, 400));
  expect(moved).toEqual({ d: [0, H], b: [0, 2 * H], c: [0, 3 * H] });
});

describe("modules in the next column", () => {
  const right = W + 10;
  test("do not move when the drop makes room in its own column", () => {
    const moved = drop(at("d", 0, H + 1), at("a", 0, 0), at("b", 0, H + 10), at("r1", right, H + 10), at("r2", right, 200), at("l", -right, H + 10));
    expect(moved).toEqual({ d: [0, H], b: [0, 2 * H] });
  });
  test("do not count as the module below", () => {
    expect(drop(at("d", 0, H + 5), at("a", 0, 0), at("r", right, H + 8, "ADSREnv"), at("r2", right, 300), at("under", 0, 300))).toEqual({ d: [0, H] });
  });
  test("do not get in the way of a snap to the module above", () => {
    expect(drop(at("d", 0, H + 7), at("a", 0, 0), at("r", right, H + 5))).toEqual({ d: [0, H] });
    expect(drop(at("d", 0, H + 7), at("a", 0, 0), at("r", right, H + 2))).toEqual({ d: [0, H] });
  });
});

describe("a drop beside a module", () => {
  test("goes edge to edge with it, on either side, with their tops in line", () => {
    expect(drop(at("d", W + 7, 40), at("a", 0, 0, "ADSREnv"))).toEqual({ d: [W, 0] });
    expect(drop(at("d", -W - 7, 40), at("a", 0, 0, "ADSREnv"))).toEqual({ d: [-W, 0] });
    expect(drop(at("d", W + 7, -20), at("a", 0, 0))).toEqual({ d: [W, 0] });
  });
  test("closes a small overlap as well", () => {
    expect(drop(at("d", W - 30, 40), at("a", 0, 0, "ADSREnv"))).toEqual({ d: [W, 0] });
  });
  test("lines up with the nearest top when there are several beside it", () => {
    const left = [at("a", 0, 0), at("b", 0, H), at("c", 0, 2 * H)];
    expect(drop(at("d", W + 7, H + 8), ...left)).toEqual({ d: [W, H] });
    expect(drop(at("d", W + 7, 2 * H - 8), ...left)).toEqual({ d: [W, 2 * H] });
  });
  test("keeps its height when another module is in the way of lining up", () => {
    const tall = at("a", 0, 0, "ADSREnv");
    expect(drop(at("d", W + 7, H + 30), tall, at("up", W, 0))).toEqual({ d: [W, H + 30] });
  });
  test("fits a gap exactly as tall as itself", () => {
    expect(drop(at("d", W + 7, 40), at("a", 0, 0, "ADSREnv"), at("up", W, -H))).toEqual({ d: [W, 0] });
  });
  test("stays put when it is too far away, or not level with the module", () => {
    expect(drop(at("d", W + 30, 40), at("a", 0, 0, "ADSREnv"))).toEqual({});
    expect(drop(at("d", W + 7, H + 5), at("a", 0, 0))).toEqual({});
  });
  test("goes to the nearer of two neighbours", () => {
    expect(drop(at("d", W + 7, 0), at("a", 0, 0), at("b", 2 * W + 12, 0))).toEqual({ d: [W + 12, 0] });
  });
  test("lines up with its own column first", () => {
    expect(drop(at("d", W + 7, H + 5), at("a", 0, 0, "ADSREnv"), at("up", W + 6, 0))).toEqual({ d: [W + 6, H] });
  });
  test("fits between a module above and one below it, and pushes that one", () => {
    const moved = drop(at("d", W + 7, H + 5), at("a", 0, 0, "ADSREnv"), at("up", W - 25, 0), at("under", W - 25, H + 8));
    expect(moved).toEqual({ d: [W, H], under: [W - 25, 2 * H] });
  });

  // Polyphonic Drift: the next column starts 20 to the right, with 15 between
  // the modules in it.
  describe("whose neighbours stand in a column a little further away", () => {
    const S = getModuleHeight("NoteSeqA", {});
    const clk = at("clk", 0, 0, "ClkGen");
    const keys = at("keys", 0, 60, "Keyboard");
    const osc = at("osc", W + 20, S + 15);
    const seq = (x, y) => at("seq", x, y, "NoteSeqA");

    test("lines up with it, and not with the module below", () => {
      [-10, 0, 4, 8].forEach((dx) => [-10, 1, 10, 20].forEach((y) => {
        expect([dx, y, drop(seq(W + dx, y), clk, keys, osc)]).toEqual([dx, y, { seq: [W, 0] }]);
      }));
    });
    test("goes under the module above, but stays edge to edge", () => {
      const above = at("above", W + 20, 0, "NoteSeqA");
      expect(drop(at("osc", W + 6, S + 7), clk, keys, above)).toEqual({ osc: [W, S] });
    });
    test("stays in that column when it is dropped closer to it, under a module", () => {
      const above = at("above", W + 12, 0, "NoteSeqA");
      expect(drop(at("osc", W + 8, S + 7), clk, keys, above)).toEqual({ osc: [W + 12, S] });
    });
  });
});
