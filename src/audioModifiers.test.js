import { renderToStaticMarkup } from "react-dom/server";
import AudioEngine from "./AudioEngine";
import { MODULE_DEFS, getPortSignalType } from "./moduleDefs";
import { RATIOS, compressorOut, expanderOut } from "./dynamics";
import { phaserDb } from "./filterCurves";
import { PANELS, formatParam, knobPosition, knobValue, roundParam, shownValue, stepKnob } from "./modulePanels";
import { GainMeter, PanelGraph, reductionWidth } from "./PanelControls";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";

// The manual, v3.0, pages 157 to 167. 1 is 64 units, which is 0 dB.

const dB = (v) => 20 * Math.log10(Math.abs(v));
const gain = (level) => Math.pow(10, level / 20);
const sine = (hz, level = 1) => (i) => level * Math.sin((2 * Math.PI * hz * i) / RATE);
const peak = (samples) => samples.reduce((top, v) => Math.max(top, Math.abs(v)), 0);

// Runs a processor over whole blocks. A signal is a function of the sample; the
// result is one list of samples per output, and what the processor posted.
function run(file, { kind, inputs, outputs = 1, seconds = 0.2, set = {} }) {
  const Processor = loadProcessor(file);
  const node = new Processor({ processorOptions: { kind } });
  const posted = [];
  node.port.postMessage = (data) => posted.push(data);
  const params = Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [set[d.name] ?? d.defaultValue]]));
  const out = Array.from({ length: outputs }, () => []);
  for (let b = 0; b < (seconds * RATE) / BLOCK; b++) {
    const ins = inputs.map((f) => (f ? [Float32Array.from({ length: BLOCK }, (_, i) => f(b * BLOCK + i))] : []));
    const blocks = out.map(() => new Float32Array(BLOCK));
    expect(node.process(ins, blocks.map((x) => [x]), params)).toBe(true);
    blocks.forEach((x, k) => out[k].push(...x));
  }
  out.posted = posted;
  return out;
}

describe("Sample&Hold", () => {
  const hold = (x, trig, seconds) => run("control-processor.js", { kind: "SampleHold", inputs: [x, trig], seconds })[0];
  test("takes a sample when the trigger rises, and keeps it", () => {
    const out = hold((i) => i / 1000, (i) => (i >= 100 && i < 150) || i >= 300 ? 1 : 0, 0.02);
    expect([out[0], out[99]]).toEqual([0, 0]);
    [100, 149, 150, 299].forEach((i) => expect(out[i]).toBeCloseTo(0.1, 5));
    expect(out[300]).toBeCloseTo(0.3, 5);
    expect(out[900]).toBeCloseTo(0.3, 5);
  });
  test("any signal going above 0 will do", () => {
    const out = hold((i) => i / 1000, (i) => (i < 200 ? -1 : 0.01), 0.02);
    expect(out[199]).toBe(0);
    expect(out[500]).toBeCloseTo(0.2, 5);
  });
});

describe("Digitizer", () => {
  const digitize = (x, set, mod) => run("digitizer-processor.js", { inputs: [x, mod], set, seconds: 0.1 })[0];
  const changes = (out) => out.filter((v, i) => i && v !== out[i - 1]).length;
  test("samples at its own rate", () => {
    const ramp = (i) => i / 10000;
    expect(Math.abs(changes(digitize(ramp, { sampleRate: 1000, quantOff: 1 })) - 100)).toBeLessThan(4);
    expect(Math.abs(changes(digitize(ramp, { sampleRate: 1000, quantOff: 1 }, () => 12 / 64)) - 200)).toBeLessThan(4);
  });
  test("Off leaves the rate alone, and so does a rate above the browser's", () => {
    const x = sine(440, 0.7);
    [{ sampleRate: 40, sampleOff: 1 }, { sampleRate: 50180 }].forEach((set) => {
      digitize(x, { ...set, quantOff: 1 }).forEach((v, i) => expect(v).toBeCloseTo(x(i), 5));
    });
  });
  test("a runaway signal at the rate does not freeze it", () => {
    const out = digitize((i) => i / 10000, { quantOff: 1 }, (i) => (i < 200 ? 1e6 : i < 400 ? NaN : 0));
    expect(changes(out.slice(1000))).toBeGreaterThan(50);
  });
  test("keeps the top bits, as the Quantizer does", () => {
    const steps = (bits, quantOff = 0) => new Set(digitize(sine(100, 0.999), { bits, quantOff, sampleOff: 1 })).size;
    expect([steps(1), steps(3)]).toEqual([2, 8]);
    expect(steps(3, 1)).toBeGreaterThan(100);
  });
});

describe("Phaser", () => {
  const phase = (x, set, { freq, spread, seconds = 0.4 } = {}) =>
    run("phaser-processor.js", { inputs: [x, freq, spread], set: { depth: 0, ...set }, seconds })[0];
  const levelAt = (hz, set, opts) => dB(peak(phase(sine(hz), set, opts).slice(-4800)));
  const VALUES = { frequency: 1290, peaks: 6, spread: 0.5, feedback: 0 };
  const dips = (values) => {
    const at = Array.from({ length: 4000 }, (_, i) => 20 * Math.pow(1000, i / 4000));
    const level = at.map((f) => phaserDb(values, f));
    return at.filter((_, i) => level[i] < -12 && level[i] < level[i - 1] && level[i] <= level[i + 1]);
  };

  test.each([1, 2, 3, 4, 5, 6])("%s peaks make as many notches, around the center", (peaks) => {
    const found = dips({ ...VALUES, peaks });
    expect(found.length).toBe(peaks);
    expect(Math.sqrt(found[0] * found[peaks - 1])).toBeGreaterThan(1290 * 0.97);
    expect(Math.sqrt(found[0] * found[peaks - 1])).toBeLessThan(1290 * 1.03);
  });
  test("Spread moves them apart, and at 12 o'clock they stand as in the manual's picture", () => {
    const width = (spread) => { const f = dips({ ...VALUES, spread }); return Math.log2(f[5] / f[0]); };
    expect(width(0.5)).toBeGreaterThan(2.6);
    expect(width(0.5)).toBeLessThan(3.3);
    expect(width(1)).toBeGreaterThan(width(0.5) + 1);
  });
  test("the graph shows what is heard", () => {
    [[150, {}], [860, {}], [1290, { peaks: 1 }], [1500, { feedback: 0.6 }], [700, { feedback: -0.6 }], [6711, { feedback: 0.8 }], [9429, { frequency: 6000, peaks: 2, feedback: 0.8 }], [1700, { peaks: 3.5 }]].forEach(([hz, set]) => {
      const heard = levelAt(hz, { ...VALUES, ...set });
      const drawn = phaserDb({ ...VALUES, ...set }, hz);
      expect([hz, Math.max(-30, drawn) - Math.max(-30, heard) < 2.5 && Math.max(-30, heard) - Math.max(-30, drawn) < 2.5]).toEqual([hz, true]);
    });
  });
  test("full feedback either way stays bounded", () => {
    [1, -1].forEach((feedback) => {
      let seed = 1;
      const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5) - 1;
      const out = phase(noise, { ...VALUES, feedback, depth: 1, lfoOn: 1, rate: 24.4 }, { seconds: 1 });
      expect(out.every(Number.isFinite)).toBe(true);
      expect(peak(out)).toBeLessThan(8);
    });
  });
  test("no modulation, however fast, makes it run away", () => {
    const FULL = { frequency: 100, peaks: 6, spread: 0.5, feedback: 1 };
    const cases = [
      [{ ...FULL, depth: 1, lfoOn: 1, rate: 24.4 }, {}],
      [{ ...FULL, frequency: 150, spread: 1, feedback: -1, depth: 1, lfoOn: 1, rate: 24.4 }, {}],
      [VALUES, { freq: sine(660) }], [{ ...VALUES, feedback: 0.5 }, { freq: sine(165, 0.5) }],
      [{ ...VALUES, feedback: 1 }, { freq: sine(3000) }],
      [{ ...VALUES, feedback: 1 }, { spread: sine(200) }], [{ ...VALUES, feedback: 1 }, { spread: sine(1000) }],
      [{ ...VALUES, feedback: -1 }, { freq: sine(440), spread: sine(1000) }],
    ];
    cases.forEach(([set, opts], i) => {
      const out = phase(sine(110, 0.5), { depth: 0, ...set }, { ...opts, seconds: 2 });
      expect([i, out.every(Number.isFinite) && peak(out) < 8]).toEqual([i, true]);
    });
  });
  test("a broken sample does not stay in it", () => {
    const out = phase((i) => (i === 100 ? NaN : i === 200 ? Infinity : sine(300)(i)), { ...VALUES, feedback: 1 });
    expect(out.slice(300).every(Number.isFinite)).toBe(true);
  });
  test("more peaks do not bring back an old sound", () => {
    const Processor = loadProcessor("phaser-processor.js");
    const node = new Processor({ processorOptions: {} });
    const params = Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [d.defaultValue]]));
    const block = (level, peaks) => {
      const out = new Float32Array(BLOCK);
      node.process([[Float32Array.from({ length: BLOCK }, (_, i) => level * Math.sin(i / 5))], [], []], [[out]], { ...params, peaks: [peaks] });
      return peak(out);
    };
    for (let i = 0; i < 50; i++) block(1, 6);
    for (let i = 0; i < 700; i++) block(0, 1);
    expect(block(0, 6)).toBeLessThan(1e-4);
  });
  test("the inputs move the center by semitones and the spread by its travel", () => {
    const one = { ...VALUES, peaks: 1 };
    expect(levelAt(1290, one)).toBeLessThan(-25);
    expect(levelAt(2580, one, { freq: () => 12 / 64 })).toBeLessThan(-25);
    expect(levelAt(1290, one, { freq: () => 12 / 64 })).toBeGreaterThan(-6);
    expect(phase(sine(300), VALUES, { spread: () => 0.25 })).toEqual(phase(sine(300), { ...VALUES, spread: 0.75 }));
  });
  test("the LFO sweeps it only while it is on", () => {
    const level = (lfoOn) => {
      const out = phase(sine(1290), { ...VALUES, peaks: 1, depth: 0.5, rate: 5, lfoOn }, { seconds: 0.5 });
      return peak(out.slice(12000));
    };
    expect(level(0)).toBeLessThan(0.05);
    expect(level(1)).toBeGreaterThan(0.8);
  });
  test("is silent, not stuck, with nothing patched in", () => {
    expect(peak(phase(null, { ...VALUES, feedback: 1 }))).toBe(0);
  });
});

const COMP = { attack: 0.0005, release: 0.25, threshold: -12, ratio: 4, reference: 0, limiter: 0 };

describe("Compressor", () => {
  const press = (inputs, set, seconds = 1) => run("dynamics-processor.js", { kind: "Compressor", inputs, outputs: 2, set: { ...COMP, ...set }, seconds });
  const settled = (level, set) => dB(peak(press([sine(1000, gain(level))], { release: 1, ...set })[0].slice(-4800)));

  test("the curve goes through the reference level, as in the manual's picture", () => {
    expect(compressorOut(0, COMP)).toBeCloseTo(0);
    expect(compressorOut(-12, COMP)).toBeCloseTo(-3);
    expect(compressorOut(-30, COMP)).toBeCloseTo(-21); // 9 dB up
    expect(compressorOut(8, COMP)).toBeCloseTo(0); // held by the limiter
    expect(compressorOut(8, { ...COMP, limiter: 12 })).toBeCloseTo(2);
  });
  test("a reference below the threshold raises nothing, and Off does nothing at all", () => {
    expect(compressorOut(-20, { ...COMP, reference: -20 })).toBeCloseTo(-20);
    expect(compressorOut(0, { ...COMP, reference: -20 })).toBeCloseTo(-9);
    [-20, 6].forEach((v) => expect(compressorOut(v, { ...COMP, threshold: 12, limiter: 12 })).toBe(v));
  });
  test.each([-40, -20, -12, -6, 0, 6])("%s dB comes out where the curve says", (level) => {
    [{}, { limiter: 12 }, { threshold: 12, limiter: 12 }, { ratio: 80, limiter: 12 }].forEach((set) => {
      expect(Math.abs(settled(level, set) - compressorOut(level, { ...COMP, ...set }))).toBeLessThan(0.7);
    });
  });
  test("nothing gets past the limiter, however sudden and however slow the attack", () => {
    const burst = (i) => (i % 9600 < 4800 ? 4 * Math.sin(i / 7) : 0.01);
    [0, 1].forEach((k) => expect(peak(press([burst, burst], { attack: 0.767, limiter: -6 })[k])).toBeLessThanOrEqual(gain(-6) + 1e-6));
  });
  test("Attack is how long it takes to act and Release to let go", () => {
    const step = (i) => (i < 24000 ? 1 : gain(-30));
    const out = press([step], { attack: 0.1, release: 0.4, reference: -12, limiter: 12 }, 1.2)[0];
    expect(dB(out[200])).toBeGreaterThan(-1);
    expect(dB(out[4800])).toBeCloseTo(-9, 0);
    expect(dB(out[24100])).toBeLessThan(-37);
    expect(dB(out[24000 + 19200])).toBeCloseTo(-30, 0);
  });
  test("the louder side sets the gain of both", () => {
    const [left, right] = press([sine(500, 1), sine(500, 0.1)], { reference: -12, limiter: 12 });
    expect(peak(right.slice(-4800)) / peak(left.slice(-4800))).toBeCloseTo(0.1, 3);
    expect(dB(peak(left.slice(-4800)))).toBeCloseTo(-9, 0);
  });
  test("Act listens to the side chain instead, Mon plays it, B passes everything", () => {
    const quiet = sine(500, 0.1);
    const side = sine(200, 1);
    const set = { reference: -12, limiter: 12 };
    const level = (more) => dB(peak(press([quiet, quiet, side], { ...set, ...more })[0].slice(-4800)));
    expect(level({})).toBeCloseTo(-20, 0);
    expect(level({ sideOn: 1 })).toBeCloseTo(-29, 0);
    const mon = press([quiet, quiet, side], { ...set, monitor: 1 });
    [0, 1].forEach((k) => mon[k].slice(0, 500).forEach((v, i) => expect(v).toBeCloseTo(side(i), 5)));
    const through = press([quiet, side, side], { ...set, monitor: 1, bypass: 1 });
    [quiet, side].forEach((f, k) => through[k].slice(0, 500).forEach((v, i) => expect(v).toBeCloseTo(f(i), 5)));
  });
  test("the meter shows how far it turned the sound down, and when the limiter works", () => {
    const last = (level, set) => { const { posted } = press([sine(1000, gain(level))], { release: 1, ...set }); return posted[posted.length - 1]; };
    expect(last(0, { limiter: 12 }).dB).toBeCloseTo(9, 0);
    expect(last(0, { limiter: 12 }).active).toBe(false);
    expect(last(6, { limiter: 0 }).active).toBe(true);
    expect(press([null, null, null], {}).posted.length).toBeLessThanOrEqual(1);
  });
  test("the limiter leaves bass clean", () => {
    const out = press([sine(40, 1)], { threshold: 12, limiter: -12, release: 0.125 })[0].slice(-24000);
    const part = (hz) => Math.hypot(...[Math.sin, Math.cos].map((f) => out.reduce((sum, v, i) => sum + v * f((2 * Math.PI * hz * i) / RATE), 0)));
    expect(dB(part(120) / part(40))).toBeLessThan(-40);
  });
  test.each(["Compressor", "Expander"])("a broken sample does not stay in %s", (kind) => {
    const clean = (i) => 0.01 * Math.sin(i / 7);
    const go = (x) => run("dynamics-processor.js", { kind, inputs: [x], outputs: 2, set: { ...COMP, threshold: -30, gateLevel: -60 }, seconds: 2 })[0].slice(-4800);
    const [broken, whole] = [(i) => (i === 100 ? NaN : i === 200 ? Infinity : clean(i)), clean].map((x) => peak(go(x)));
    expect(broken).toBeCloseTo(whole, 4);
  });
  test("is silent with nothing patched in", () => {
    press([null, null, null], {}).forEach((out) => expect(peak(out)).toBe(0));
  });
});

const EXP = { attack: 0.0005, release: 0.25, threshold: -60, ratio: 4, gateLevel: -84, gateHold: 0 };

describe("Expander", () => {
  const expand = (inputs, set, seconds = 1) => run("dynamics-processor.js", { kind: "Expander", inputs, outputs: 2, set: { ...EXP, ...set }, seconds });
  const settled = (level, set) => dB(peak(expand([sine(1000, gain(level))], set)[0].slice(-4800)));

  test("falls faster below the threshold, and to silence below the gate", () => {
    expect(expanderOut(-20, EXP)).toBe(-20);
    expect(expanderOut(-66, EXP)).toBeCloseTo(-84);
    expect(expanderOut(-66, { ...EXP, threshold: -84 })).toBe(-66);
    expect(expanderOut(-41, { ...EXP, gateLevel: -40 })).toBe(-Infinity);
    expect(expanderOut(-39, { ...EXP, gateLevel: -40 })).toBe(-39);
  });
  test.each([-6, -28, -33, -36])("%s dB comes out where the curve says", (level) => {
    const set = { threshold: -30, ratio: 3 };
    expect(Math.abs(settled(level, set) - expanderOut(level, { ...EXP, ...set }))).toBeLessThan(0.7);
  });
  test("Attack opens it and Release closes it", () => {
    const x = (i) => (i >= 12000 && i < 36000 ? 0.5 : 0.001);
    const set = { gateLevel: -40, threshold: -84 };
    const [fast] = expand([x], set, 1.5);
    expect(peak(fast.slice(6000, 12000))).toBe(0);
    expect(fast[12000 + 48]).toBeGreaterThan(0.49);
    const [slow] = expand([x], { ...set, attack: 0.2 }, 1.5);
    expect(slow[12000 + 480]).toBeLessThan(0.2);
    expect(slow[12000 + 9600]).toBeGreaterThan(0.48);
    expect(fast[36000 + 1500] / 0.001).toBeGreaterThan(0.4); // still closing
    expect(fast[36000 + 16000] / 0.001).toBeLessThan(0.02);
  });
  test("Hold keeps the gate open through short gaps", () => {
    const x = (i) => (i < 24000 || i >= 24000 + 9600 ? 0.5 : 0.001); // a gap of 200 ms
    const inGap = (gateHold) => expand([x], { gateLevel: -40, threshold: -84, release: 0.125, gateHold })[0][24000 + 9500] / 0.001;
    expect(inGap(0)).toBeLessThan(0.1);
    expect(inGap(300)).toBeCloseTo(1, 2);
  });
  test("the light says that the gate is shut", () => {
    const last = (level, gateLevel) => { const { posted } = expand([sine(1000, gain(level))], { gateLevel }); return posted[posted.length - 1]; };
    expect(last(-50, -40)).toEqual({ dB: 60, active: true });
    expect(last(-10, -40).active).toBe(false);
    expect(last(-70, -84).active).toBe(false);
    expect(last(-66, -84).dB).toBeCloseTo(18, 0);
  });
  test("Off settings and an empty input make no noise and no NaN", () => {
    expand([null, null, null], { threshold: -84, ratio: 1 }).forEach((out) => expect(peak(out)).toBe(0));
    expect(settled(-70, { threshold: -84 })).toBeCloseTo(-70, 1);
  });
});

describe("in the engine and on the panel", () => {
  const GROUP = ["SampleHold", "Phaser", "Compressor", "Expander", "Digitizer"];
  let engine;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
  });
  const add = (type) => engine.createModule(type, type);
  const signal = (id, value) => {
    const node = engine.ctx.createConstantSource();
    node.offset.value = value;
    engine.modules.set(id, { id, type: "Signal", node, outputNode: node, outputs: { Out: node }, inputs: {}, params: {}, _nodes: [node] });
  };
  const settle = (node) => { let v; for (let i = 0; i < 200; i++) v = node.level(); return v; };

  test.each(GROUP)("%s has the ports and params that its definition and panel name, and nothing in the strip", async (type) => {
    const mod = await add(type);
    const { inputs, modInputs, outputs } = MODULE_DEFS[type];
    expect(Object.keys(mod.inputs).sort()).toEqual([...inputs, ...modInputs].sort());
    expect(Object.keys(mod.outputs).sort()).toEqual([...outputs].sort());
    const { knobs = {}, lcds = {}, buttons = [], ports } = PANELS[type];
    const placed = [...Object.keys(knobs), ...Object.keys(lcds), ...buttons.map((b) => b.key)];
    Object.keys(mod.params).forEach((key) => expect(placed).toContain(key));
    expect(Object.keys(ports).sort()).toEqual([...new Set([...inputs, ...modInputs, ...outputs])].sort());
  });

  test("a new one starts with the original's settings", async () => {
    const shown = async (type) => {
      const { params } = await add(type);
      return Object.fromEntries(Object.keys(params).map((k) => [k, params[k].options ? params[k].value : formatParam(type, k, shownValue(k, params), params)]));
    };
    expect(await shown("Compressor")).toEqual({
      attack: "Fast", release: "250m", threshold: "-12dB", ratio: "4.0:1", reference: "0dB", limiter: "0dB", sideOn: "off", monitor: "off", bypass: "off",
    });
    expect(await shown("Expander")).toEqual({
      attack: "Fast", release: "250m", threshold: "-60dB", ratio: "4.0:1", gateLevel: "Off", gateHold: "Off", sideOn: "off", monitor: "off", bypass: "off",
    });
    expect(await shown("Phaser")).toMatchObject({ speed: "0.51Hz", lfo: "on", frequency: "1.29kHz", peaks: "6", feedback: "0.00", bypass: "off", FreqModAtten: "0.00", InAtten: "1.00" });
    expect(await shown("Digitizer")).toEqual({ bits: "12", sampleRate: "1.319kHz", quantOff: "off", sampleOff: "off", RateModAtten: "0.00" });
  });

  test("the ends of the ranges read as the manual gives them", async () => {
    const ends = async (type, key) => { const { min, max } = (await add(type)).params[key]; return [min, max].map((v) => formatParam(type, key, v)); };
    expect(await ends("Compressor", "threshold")).toEqual(["-30dB", "Off"]);
    expect(await ends("Compressor", "limiter")).toEqual(["-12dB", "Off"]);
    expect(await ends("Compressor", "reference")).toEqual(["-30dB", "12dB"]);
    expect(await ends("Compressor", "attack")).toEqual(["Fast", "767m"]);
    expect(await ends("Compressor", "release")).toEqual(["125m", "10.20s"]);
    expect(await ends("Compressor", "ratio")).toEqual(["1.0:1", "80:1"]);
    expect(await ends("Expander", "threshold")).toEqual(["Off", "0dB"]);
    expect(await ends("Expander", "gateLevel")).toEqual(["Off", "-12dB"]);
    expect(await ends("Expander", "gateHold")).toEqual(["Off", "508ms"]);
    expect(await ends("Digitizer", "sampleRate")).toEqual(["32.70Hz", "50.18kHz"]);
    const { params } = await add("Phaser");
    expect([0, 127].map((value) => formatParam("Phaser", "speed", shownValue("speed", { ...params, speed: { ...params.speed, value } }), { ...params, speed: { ...params.speed, value } }))).toEqual(["62.9s", "24.4Hz"]);
    expect([params.frequency.min, params.frequency.max]).toEqual([100, 16000]);
  });

  test("the ratio has the original's 67 positions, and other knobs their steps", async () => {
    expect(RATIOS.length).toBe(67);
    expect([RATIOS[0], RATIOS[20], RATIOS[66]]).toEqual([1, 4, 80]);
    const { params } = await add("Compressor");
    expect(knobPosition(params.ratio)).toBeCloseTo(20 / 66);
    expect(knobValue(params.ratio, 0.5)).toBe(RATIOS[33]);
    expect([1, -1].map((dir) => stepKnob("Compressor", "ratio", params, dir))).toEqual([4.2, 3.8]);
    expect(roundParam("ratio", 4.13)).toBe(4.2);
    expect(stepKnob("Compressor", "threshold", params, 1)).toBe(-11);
    const expander = (await add("Expander")).params;
    expect(stepKnob("Expander", "gateHold", expander, 1)).toBe(4);
    expect(roundParam("gateHold", 9)).toBe(8);
    const digitizer = (await add("Digitizer")).params;
    expect(stepKnob("Digitizer", "sampleRate", digitizer, 1) / digitizer.sampleRate.value).toBeCloseTo(2 ** (1 / 12), 3);
  });

  test("colours: triggers yellow, modulation blue, sound red", () => {
    expect(getPortSignalType("Trig", "modInput", "SampleHold")).toBe("logic");
    [["Phaser", "FreqMod"], ["Phaser", "SpreadMod"], ["Digitizer", "RateMod"]].forEach(([type, port]) => expect(getPortSignalType(port, "modInput", type)).toBe("control"));
    ["L", "R"].forEach((port) => expect(getPortSignalType(port, "output", "Compressor")).toBe("audio"));
    expect(getPortSignalType("Side", "input", "Expander")).toBe("audio");
  });

  test("cables and controls reach the processors", async () => {
    signal("s", 1);
    const comp = await add("Compressor");
    engine.connect("s", "Out", "Compressor", "InR");
    expect(settle(comp.outputs.R)).toBeCloseTo(1, 2);
    engine.setParam("Compressor", "limiter", -6);
    expect(settle(comp.outputs.R)).toBeCloseTo(gain(-6), 2);
    expect(comp.outputs.L.level()).toBe(0);
    engine.setParam("Compressor", "bypass", "on");
    expect(settle(comp.outputs.R)).toBeCloseTo(1, 5);
    engine.setParam("Compressor", "bypass", "off");
    engine.setParam("Compressor", "monitor", "on");
    expect(settle(comp.outputs.R)).toBe(0);

    const phaser = await add("Phaser");
    engine.connect("s", "Out", "Phaser", "In");
    engine.setParam("Phaser", "InAtten", 0.5);
    expect(settle(phaser.outputs.Out)).toBeCloseTo(0.5, 2);
    engine.setParam("Phaser", "speed", 127);
    expect(phaser.node.parameters.get("rate").value).toBeCloseTo(24.4, 3);
    engine.setParam("Phaser", "lfo", "off");
    expect(phaser.node.parameters.get("lfoOn").value).toBe(0);

    const digitizer = await add("Digitizer");
    signal("x", 0.3);
    engine.connect("x", "Out", "Digitizer", "In");
    engine.setParam("Digitizer", "bits", 1);
    expect(settle(digitizer.outputs.Out)).toBe(0);
    engine.setParam("Digitizer", "quantOff", "on");
    expect(settle(digitizer.outputs.Out)).toBeCloseTo(0.3, 5);

    const held = await add("SampleHold");
    engine.connect("x", "Out", "SampleHold", "In");
    expect(settle(held.outputs.Out)).toBe(0);
    engine.connect("s", "Out", "SampleHold", "Trig");
    expect(settle(held.outputs.Out)).toBeCloseTo(0.3, 5);
  });

  test("the graphs stay in their boxes at any setting", async () => {
    for (const type of ["Phaser", "Compressor", "Expander"]) {
      const { params } = await add(type);
      const { x, y, w, h } = PANELS[type].graph;
      [0, 1, "min", "max"].forEach((end) => {
        const set = Object.fromEntries(Object.entries(params).map(([k, p]) => [k, p.options || !(end in p) ? p : { ...p, value: p[end] }]));
        const svg = renderToStaticMarkup(<PanelGraph {...PANELS[type].graph} params={set} />);
        expect(svg).not.toMatch(/NaN|undefined|Infinity/);
        svg.match(/d="M([^"]*)" stroke="#8df59a"/)[1].split("L").map((p) => p.split(" ").map(Number)).forEach(([px, py]) => {
          expect(px >= x && px <= x + w && py >= y && py <= y + h).toBe(true);
        });
      });
    }
  });

  test("the meter fills from the right, along its printed numbers", async () => {
    const { meter } = PANELS.Compressor;
    expect(reductionWidth(meter, 0)).toBe(0);
    meter.marks.forEach(([level, at]) => expect(reductionWidth(meter, level)).toBeCloseTo(Math.min(meter.w, meter.x + meter.w - at)));
    expect(reductionWidth(meter, 99)).toBe(meter.w);
    expect(renderToStaticMarkup(<GainMeter {...meter} read={() => ({ dB: 0, active: false })} />)).not.toMatch(/NaN|undefined/);
  });
});
