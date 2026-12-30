import AudioEngine from "./AudioEngine";
import { BLOCK, RATE, fakeContext } from "./testAudio";

// Web Audio silences a loop of nodes without a delay in it, so the cable that
// closes a loop goes through a short one.
let engine, made;
beforeEach(async () => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
  made = [];
  const { createDelay } = engine.ctx;
  engine.ctx.createDelay = (max) => {
    made.push(createDelay(max));
    return made[made.length - 1];
  };
  for (const id of ["a", "b", "c", "d"]) await engine.createModule(id, "Mixer8");
});
const cable = (from, to, port = "In1") => [from, "Out", to, port];
const plug = (...c) => expect(engine.connect(...c)).toBe(true);
const jack = ([, , to, port]) => engine.modules.get(to).inputs[port];
const feeds = (c) => jack(c).sources.map((s) => s.node);
const delayed = (c) => feeds(c).filter((n) => made.includes(n));
const delays = () => ["a", "b", "c", "d"].flatMap((id) => [1, 2, 3].flatMap((n) => delayed(cable("", id, `In${n}`)))).length;

test("the cable that closes a loop gets one delay of 128 samples", () => {
  plug(...cable("a", "b"));
  expect(delays()).toBe(0);
  plug(...cable("b", "a"));
  expect(delays()).toBe(1);
  const [delay] = delayed(cable("b", "a"));
  expect(delay.delayTime.value).toBeCloseTo(BLOCK / RATE, 9);
  expect(delay.sources).toHaveLength(1);
});

test("a module patched into itself counts as a loop", () => {
  plug(...cable("a", "a"));
  expect(delays()).toBe(1);
});

test("cables that only branch and rejoin get none", () => {
  plug(...cable("a", "b"));
  plug(...cable("a", "c"));
  plug(...cable("b", "d"));
  plug(...cable("c", "d", "In2"));
  expect(delays()).toBe(0);
});

test("breaking the loop elsewhere takes the delay out and keeps the cable", () => {
  plug(...cable("a", "b"));
  plug(...cable("b", "c"));
  plug(...cable("c", "a"));
  expect(delayed(cable("c", "a"))).toHaveLength(1);
  engine.disconnect(...cable("a", "b"));
  expect(delays()).toBe(0);
  expect(feeds(cable("c", "a"))).toHaveLength(1);
});

test("a loop still has its delay after another of its cables is pulled and put back", () => {
  plug(...cable("a", "b"));
  plug(...cable("b", "a"));
  engine.disconnect(...cable("a", "b"));
  plug(...cable("a", "b"));
  expect(delays()).toBe(1);
  expect(feeds(cable("a", "b"))).toHaveLength(1);
  expect(feeds(cable("b", "a"))).toHaveLength(1);
});

test("a cable shared by two loops keeps its delay until both are open", () => {
  plug(...cable("a", "b"));
  plug(...cable("a", "c"));
  plug(...cable("b", "d"));
  plug(...cable("c", "d", "In2"));
  plug(...cable("d", "a"));
  engine.disconnect(...cable("a", "b"));
  expect(delays()).toBe(1);
  engine.disconnect(...cable("a", "c"));
  expect(delays()).toBe(0);
});

test("pulling the delayed cable, or removing a module, leaves no delay behind", () => {
  plug(...cable("a", "b"));
  plug(...cable("b", "a"));
  engine.disconnect(...cable("b", "a"));
  expect(feeds(cable("b", "a"))).toEqual([]);
  expect(made[0].sources).toEqual([]);
  plug(...cable("b", "a"));
  engine.removeModule("b");
  expect(feeds(cable("b", "a"))).toEqual([]);
  expect(made[1].sources).toEqual([]);
  expect(engine.connections).toEqual([]);
});

test("a slave that modulates its own master's sound is no loop, because Slv carries only the pitch", async () => {
  await engine.createModule("mst", "OscB");
  await engine.createModule("slv", "OscSlvE");
  plug("mst", "Slv", "slv", "Mst");
  plug("slv", "Out", "mst", "FmMod");
  expect(made.filter((d) => d.sources.length)).toHaveLength(0);
  engine.disconnect("slv", "Out", "mst", "FmMod");
  plug("slv", "Out", "mst", "Pitch1"); // this does come back out at Slv
  expect(made.filter((d) => d.sources.length)).toHaveLength(1);
});

test.each([[0.5, 0.5], [-3.9, -3.9], [1000, 4], [-1e38, -4]])("a level of %s goes round a loop as %s: it clips at the headroom, so feedback cannot run away", (level, expected) => {
  const { createWaveShaper } = engine.ctx;
  engine.ctx.createWaveShaper = () => {
    const node = createWaveShaper();
    // As the browser does it: held to -1..1, then read off the curve.
    node.level = () => {
      const at = ((Math.max(-1, Math.min(1, node.input())) + 1) / 2) * (node.curve.length - 1);
      const i = Math.min(Math.floor(at), node.curve.length - 2);
      return node.curve[i] + (at - i) * (node.curve[i + 1] - node.curve[i]);
    };
    return node;
  };
  plug(...cable("a", "a"));
  const { delay } = engine.connections[0];
  const source = engine.ctx.createConstantSource();
  source.offset.value = level;
  delay.input.sources = []; // the loop itself has no steady level
  source.connect(delay.input);
  expect(delay.output.level()).toBeCloseTo(expected, 5);
});
