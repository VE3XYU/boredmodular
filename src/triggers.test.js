import AudioEngine from "./AudioEngine";
import { migrateSignals, migrateTriggers } from "./patchMigration";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";

// Envelopes and drums start on what arrives at their own inputs, whatever sent
// it: above 0 is high, and going from low to high is a trigger (manual, page 30).

const params = (Processor, set) => Object.fromEntries(
  Processor.parameterDescriptors.map((d) => [d.name, [set[d.name] ?? d.defaultValue]]),
);
// Runs a processor over whole blocks. A signal is a function of the sample.
const run = (file, { inputs, outputs = 1, blocks, set = {}, setAt }) => {
  const Processor = loadProcessor(file);
  const node = new Processor();
  const out = Array.from({ length: outputs }, () => []);
  for (let b = 0; b < blocks; b++) {
    const ins = inputs.map((f) => (f ? [Float32Array.from({ length: BLOCK }, (_, i) => f(b * BLOCK + i))] : []));
    const outs = out.map(() => [new Float32Array(BLOCK)]);
    node.process(ins, outs, params(Processor, { ...set, ...setAt?.(b) }));
    outs.forEach(([ch], k) => out[k].push(...ch));
  }
  return out;
};
const between = (from, to) => (i) => (i >= from && i < to ? 1 : 0);
const seconds = (samples) => samples / RATE;

describe("the envelope processor", () => {
  const TIMES = { attack: seconds(1000), decay: seconds(1000), sustain: 0.5, release: seconds(1000) };
  const env = (gate, more = {}) => run("envelope-processor.js", { inputs: [gate, more.retrig], blocks: 60, set: { ...TIMES, ...more.set }, setAt: more.setAt })[0];

  test("rises, falls to the sustain level, holds, and releases when the gate drops", () => {
    const out = env(between(100, 4000));
    expect(out[99]).toBe(0);
    expect(out[100]).toBeGreaterThan(0); // on the very sample
    expect(out[600]).toBeCloseTo(0.5, 2);
    expect(out[1100]).toBeCloseTo(1, 2);
    expect(out[1600]).toBeCloseTo(0.75, 2);
    expect(out[3999]).toBeCloseTo(0.5, 3);
    expect(out[4500]).toBeCloseTo(0.25, 2);
    expect(out[5100]).toBe(0);
  });

  test("any level above 0 is high, 0 and below are low", () => {
    const at = (level) => Math.max(...env((i) => (i < 100 ? 0 : level)));
    expect(at(0.001)).toBeCloseTo(1, 2);
    expect(at(0)).toBe(0);
    expect(at(-1)).toBe(0);
  });

  test("releases from any stage", () => {
    const out = env(between(0, 500));
    expect(out[499]).toBeCloseTo(0.5, 2);
    expect(out[1000]).toBeCloseTo(0.25, 2);
  });

  test("starts again from the level it is at", () => {
    const out = env((i) => (between(0, 3000)(i) || between(3400, 9000)(i)));
    expect(out[3400]).toBeCloseTo(0.3, 2); // 0.5 less 0.4 of the release
    expect(Math.min(...out.slice(3400, 4000))).toBeGreaterThan(0.29);
    expect(out[4100]).toBeCloseTo(1, 2); // the attack time is for the whole rise
  });

  test("Retrig starts it again, but only while the gate is high", () => {
    const retrig = (i) => between(3000, 3100)(i) || between(6000, 6100)(i);
    const out = env(between(0, 5000), { retrig });
    expect(out[2999]).toBeCloseTo(0.5, 3);
    expect(out[3500]).toBeCloseTo(1, 2);
    expect(Math.max(...out.slice(6000))).toBe(0);
  });

  test("the page's own gate opens it with nothing patched in", () => {
    const out = env(null, { setAt: (b) => ({ held: b >= 1 && b < 20 ? 1 : 0 }) });
    expect(out[127]).toBe(0);
    expect(out[128 + 1000]).toBeCloseTo(1, 2);
    expect(out[20 * 128 + 1000]).toBeLessThan(0.01);
  });

  test("a note under the space bar still starts it, and it closes when both let go", () => {
    const out = env(between(4000, 5000), { setAt: (b) => ({ held: b < 45 ? 1 : 0 }) });
    expect(out[3999]).toBeCloseTo(0.5, 3);
    expect(out[4500]).toBeCloseTo(1, 2);
    expect(out[5700]).toBeCloseTo(0.5, 1);
    expect(out[7000]).toBe(0);
  });

  test("exponential stages reach the same levels in the same times", () => {
    const out = env(between(0, 4000), { set: { attackCurve: 2, decayCurve: 2, releaseCurve: 2 } });
    expect(out[500]).toBeLessThan(0.1);
    expect(out[1000]).toBeCloseTo(1, 1);
    expect(out[1500]).toBeCloseTo(0.5 + 0.5 / (1 + Math.exp(3.3 / 2)), 2);
    expect(out[3999]).toBeCloseTo(0.5, 2);
    expect(out[5010]).toBe(0);
  });

  test("turning the sustain knob moves a held note without a step", () => {
    const out = env(between(0, 9000), { setAt: (b) => ({ sustain: b < 30 ? 0.2 : 0.9 }) });
    const steps = out.slice(3000).map((v, i, a) => (i ? Math.abs(v - a[i - 1]) : 0));
    expect(Math.max(...steps)).toBeLessThan(0.01);
    expect(out[7600]).toBeCloseTo(0.9, 1);
  });

  test.each([0, 1])("a sustain level of %s stays in range, and finite", (sustain) => {
    [0, 2].forEach((decayCurve) => {
      env(between(0, 4000), { set: { sustain, decayCurve } }).forEach((v) => {
        expect(v >= 0 && v <= 1).toBe(true);
      });
    });
  });
});

describe("the hit processor", () => {
  const set = { from0: 1, to0: 0.0001, time0: seconds(1000), from1: 4, to1: 1, time1: seconds(1000), from2: 0 };
  const hit = (trig, more) => run("hit-processor.js", { inputs: [trig], outputs: 3, blocks: 30, set: { ...set, ...more } });

  test("falls from one level to the other after a rising edge", () => {
    const [level, bend, off] = hit(between(100, 200));
    expect(level[99]).toBe(0);
    expect(level[100]).toBeCloseTo(1, 5);
    expect(level[600]).toBeCloseTo(0.01, 3);
    expect(level[1200]).toBe(0);
    expect(bend[0]).toBe(1); // no hit yet: the plain pitch
    expect(bend[100]).toBeCloseTo(4, 5);
    expect(bend[600]).toBeCloseTo(2, 2);
    expect(bend[1200]).toBe(1);
    expect(Math.max(...off)).toBe(0);
  });

  test("a gate that stays up hits once, and the next one hits again", () => {
    const [level] = hit((i) => between(0, 1500)(i) || between(2000, 3000)(i));
    expect(level[1400]).toBe(0);
    expect(level[2000]).toBeCloseTo(1, 5);
  });
});

test("a drum's own triggers still hit under the space bar", () => {
  const [level] = run("hit-processor.js", { inputs: [between(2000, 2100)], blocks: 20, set: { from0: 1, time0: seconds(1000), held: 1 } });
  expect(level[0]).toBeCloseTo(1, 5);
  expect(level[1999]).toBe(0);
  expect(level[2000]).toBeCloseTo(1, 5);
});

describe("in the engine", () => {
  let engine;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
  });
  const add = async (id, type, set = {}) => {
    const mod = await engine.createModule(id, type);
    Object.entries(set).forEach(([k, v]) => engine.setParam(id, k, v));
    return mod;
  };
  const plug = (...cable) => expect(engine.connect(...cable)).toBe(true);
  const QUICK = { attack: 0.001, decay: 0.001, sustain: 0.5, release: 0.001 };
  // How far an envelope or a drum is open, a few blocks on.
  const open = (mod) => {
    let level;
    for (let i = 0; i < 8; i++) level = mod._hits ? mod._hits.node.level(0) : mod.outputs.Out.gain.level();
    return level;
  };
  const signal = (id, value) => {
    const Out = engine.ctx.createConstantSource();
    Out.offset.value = value;
    engine.modules.set(id, { id, type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
    return Out.offset;
  };

  test.each([["ADSREnv", "Gate"], ["PercOsc", "Trig"], ["DrumSynth", "Trig"]])("a Keyboard's gate through OnOff opens %s", async (type, port) => {
    const kbd = await add("kbd", "Keyboard");
    await add("sw", "OnOff", { on: "on" });
    const mod = await add("m", type, type === "ADSREnv" ? QUICK : {});
    plug("kbd", "Gate", "sw", "In");
    plug("sw", "Out", "m", port);
    expect(open(mod)).toBe(0);
    kbd.playNote(60);
    expect(open(mod)).toBeGreaterThan(0.1);
  });

  test("any signal can start an envelope", async () => {
    const env = await add("env", "ADSREnv", QUICK);
    const lfo = signal("lfo", -0.5);
    plug("lfo", "Out", "env", "Gate");
    expect(open(env)).toBe(0);
    lfo.value = 0.5;
    expect(open(env)).toBeCloseTo(0.5, 2);
    lfo.value = -0.5;
    expect(open(env)).toBe(0);
  });

  test("a gate at the audio input starts nothing", async () => {
    const env = await add("env", "ADSREnv", QUICK);
    signal("gate", 1);
    plug("gate", "Out", "env", "In");
    expect(open(env)).toBe(0);
  });

  test("the space bar opens every envelope and drum, and closes the envelopes", async () => {
    const env = await add("env", "ADSREnv", QUICK);
    const drum = await add("drum", "PercOsc");
    engine.triggerEnvelopes();
    expect(open(env)).toBeCloseTo(0.5, 2);
    expect(open(drum)).toBeGreaterThan(0.1);
    engine.releaseEnvelopes();
    expect(open(env)).toBe(0);
  });

  test("a muted Keyboard opens nothing", async () => {
    const kbd = await add("kbd", "Keyboard");
    const env = await add("env", "ADSREnv", QUICK);
    plug("kbd", "Gate", "env", "Gate");
    engine.setMute("kbd", true);
    kbd.playNote(60);
    expect(open(env)).toBe(0);
  });

  test("a second key drops the gate for a moment, so the envelope starts again", async () => {
    const kbd = await add("kbd", "Keyboard");
    const set = jest.spyOn(kbd.outputs.Gate.offset, "setValueAtTime");
    kbd.playNote(60);
    expect(set.mock.calls).toEqual([[1, 0]]);
    set.mockClear();
    engine.ctx.currentTime = 1;
    kbd.playNote(64);
    expect(set.mock.calls).toEqual([[0, 1], [1, expect.any(Number)]]);
    const back = set.mock.calls[1][1];
    expect(back).toBeGreaterThan(1);
    set.mockClear();
    kbd.releaseNote(60); // not the one that sounds
    expect(set).not.toHaveBeenCalled();
    kbd.releaseNote(64); // before the gate is back up: the note still sounds, briefly
    expect(set.mock.calls).toEqual([[0, expect.any(Number)]]);
    expect(set.mock.calls[0][1]).toBeGreaterThan(back);
  });

  test("text where a drum expects a number does not stop a patch from loading", async () => {
    await add("drum", "DrumSynth");
    const { parameters } = engine.modules.get("drum")._hits.node;
    engine.setParam("drum", "masterDecay", "nonsense");
    expect(parameters.get("time0").value).toBeCloseTo(0.15, 6);
  });

  test("removing an envelope stops its processor", async () => {
    const env = await add("env", "ADSREnv");
    const node = env._nodes.find((n) => n.name === "envelope-processor");
    engine.removeModule("env");
    expect(node.processor.running).toBe(false);
  });
});

describe("old patches", () => {
  const convert = (modules, cables, more = {}) => {
    const out = migrateTriggers({
      modules: modules.map(([id, type, params]) => ({ id, type, params })),
      connections: cables.map(([fromId, fromPort, toId, toPort]) => ({ fromId, fromPort, toId, toPort })),
      ...more,
    });
    return { out, cables: out.connections.map((c) => [c.fromId, c.fromPort, c.toId, c.toPort]) };
  };
  const PLAYED = [["k", "Keyboard"], ["o", "OscA"], ["e", "Envelope", { attack: 0.3, sustain: 0.1 }]];

  test("Envelope opens as ADSREnv with its settings, and its gate moves to Gate", () => {
    const { out, cables } = convert(PLAYED, [["o", "Out", "e", "In"], ["k", "Gate", "e", "In"]]);
    expect(out.modules[2]).toEqual({ id: "e", type: "ADSREnv", params: { attack: 0.3, sustain: 0.1 } });
    expect(cables).toEqual([["o", "Out", "e", "In"], ["k", "Gate", "e", "Gate"]]);
  });

  test("an Envelope that shaped only the gate still has it to shape", () => {
    const { cables } = convert(PLAYED, [["k", "Gate", "e", "In"]]);
    expect(cables).toEqual([["k", "Gate", "e", "In"], ["k", "Gate", "e", "Gate"]]);
  });

  test("a gate that started a module from another jack gets a cable to the right one", () => {
    const { cables } = convert(
      [["s", "EventSeq"], ["n", "NoteSeqA"], ["e", "ADSREnv"], ["d", "DrumSynth"]],
      [["n", "Gate", "e", "Retrig"], ["s", "Out2", "d", "VelMod"], ["s", "Out1", "d", "Trig"], ["n", "Note", "d", "PitchMod"]],
    );
    expect(cables).toEqual([
      ["n", "Gate", "e", "Retrig"], ["n", "Gate", "e", "Gate"],
      ["s", "Out2", "d", "VelMod"], ["s", "Out2", "d", "Trig"],
      ["s", "Out1", "d", "Trig"], ["n", "Note", "d", "PitchMod"],
    ]);
  });

  test("a gate already at the right jack is not doubled", () => {
    const old = [["k", "Gate", "e", "Gate"], ["k", "Gate", "e", "Retrig"]];
    expect(convert([["k", "Keyboard"], ["e", "ADSREnv"]], old).cables).toEqual(old);
  });

  test("a patch saved since is left alone, and so is one from the version before by migrateSignals", () => {
    const now = { modules: [{ id: "k", type: "Keyboard" }, { id: "e", type: "ADSREnv" }], connections: [{ fromId: "k", fromPort: "Gate", toId: "e", toPort: "Retrig" }], signalVersion: 3 };
    expect(migrateTriggers(now)).toBe(now);
    const before = { ...now, signalVersion: 2 };
    expect(migrateSignals(before)).toBe(before);
  });

  test("a patch without connections loads", () => {
    expect(migrateTriggers({ modules: [{ id: "e", type: "Envelope" }] }).modules[0].type).toBe("ADSREnv");
  });
});
