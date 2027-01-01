import AudioEngine from "./AudioEngine";
import { MODULE_DEFS } from "./moduleDefs";
import { MODULE_WIDTH, getModuleHeight } from "./moduleLayout";
import { formatParam, shownValue } from "./modulePanels";
import { PITCH_VERSION, SIGNAL_VERSION } from "./patchMigration";
import { isPch, placeModules, readPch } from "./pchImport";
import { PCH_MODULES } from "./pchModules";
import { fakeContext } from "./testAudio";
import { E4_FREQ as E4, noteFreq } from "./units";

// Builds the text of a patch. Modules are [id, type, column, row, values, custom].
const section = (name, lines) => `[${name}]\n${lines.join("\n")}\n[/${name}]\n`;
const area = (n, { modules = [], cables = [] } = {}) => ({
  modules: section("ModuleDump", [n, ...modules.map(([id, type, x = 0, y = 0]) => `${id} ${type} ${x} ${y} `)]),
  cables: section("CableDump", [n, ...cables.map((c) => c.join(" "))]),
  params: section("ParameterDump", [n, ...modules.filter((m) => m[4]).map(([id, type, , , v]) => `${id} ${type} ${v.length} ${v.join(" ")} `)]),
  custom: section("CustomDump", [n, ...modules.filter((m) => m[5]).map(([id, , , , , v]) => `${id} ${v.length} ${v.join(" ")} `)]),
});
const HEADER = [0, 127, 0, 127, 2, 0, 0, 1, 600, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
function pch(poly, { common, header = HEADER, notes = [64, 0, 0, 64, 0, 0], more = "" } = {}) {
  const [a, b] = [area(1, poly), area(0, common)];
  return section("Header", ["Version=Modular patch 3.0", header.join(" ")])
    + a.modules + b.modules + section("CurrentNoteDump", [notes.join(" ")])
    + a.cables + b.cables + a.params + b.params + b.custom + a.custom + more;
}
// A cable as the file has it: colour, input, output (or another input).
const cable = (toId, input, fromId, output, type = 1) => [0, toId, input, 0, fromId, output, type];
const one = (type, values, custom) => {
  const { patch, report } = readPch(pch({ modules: [[1, type, 0, 0, values, custom]] }));
  return { ...patch.modules[0], report };
};
const ends = (patch) => patch.connections.map((c) => {
  const type = (id) => patch.modules.find((m) => m.id === id).type;
  return `${type(c.fromId)}.${c.fromPort} > ${type(c.toId)}.${c.toPort}`;
});
const differences = (report) => report.differences.join("\n");

// ─── The table ──────────────────────────────────────────────────────────────

const VOCODER = 108;
const types = Object.keys(PCH_MODULES).map(Number);

test("the table covers all 108 modules we have, each once", () => {
  expect(types).toHaveLength(108);
  expect(types).not.toContain(VOCODER);
  const ours = Object.values(PCH_MODULES).map((m) => m.type);
  expect(new Set(ours).size).toBe(108);
  expect(Object.keys(MODULE_DEFS).filter((type) => !ours.includes(type))).toEqual(["Delay"]); // our own
});

describe.each(types.map((t) => [PCH_MODULES[t].type, t]))("%s", (name, type) => {
  const { inputs, outputs, controls } = PCH_MODULES[type];
  let mod;
  beforeEach(async () => {
    const engine = new AudioEngine();
    engine.ctx = fakeContext();
    engine.masterGain = engine.ctx.createGain();
    mod = await engine.createModule("m", name);
  });

  test("its jacks are ours", () => {
    expect(inputs.filter((j) => j.port && !(j.port in mod.inputs))).toEqual([]);
    expect(outputs.filter((j) => j.port && !(j.port in mod.outputs))).toEqual([]);
    expect([...inputs, ...outputs].filter((j) => !j.port && !j.gap)).toEqual([]);
  });

  test.each([0, 1, 64, 127])("with every control at %s, each setting is one the module can have", (v) => {
    const { params } = one(type, controls.map(() => v));
    Object.entries(params).forEach(([key, value]) => {
      const p = mod.params[key];
      expect([key, Boolean(p)]).toEqual([key, true]);
      if (p.options) expect(p.options).toContain(value);
      else {
        expect([key, value]).toEqual([key, expect.any(Number)]);
        expect(value).toBeGreaterThanOrEqual(p.min - 1e-9);
        expect(value).toBeLessThanOrEqual(p.max + 1e-9);
      }
    });
  });

  test("a setting without a match is named", () => {
    controls.filter((c) => c.gap).forEach((c) => expect(c.gap).toEqual(expect.any(String)));
  });
});

// ─── Scales ─────────────────────────────────────────────────────────────────

test("an oscillator is tuned in semitones from C-1, and 128 steps to a semitone", () => {
  const hz = ({ params: p }) => p.frequency * Math.pow(2, (p.coarse + p.fine / 100) / 12);
  expect(hz(one(97, [64, 64, 1, 0, 0]))).toBeCloseTo(E4, 6);
  expect(hz(one(97, [0, 64, 1, 0, 0]))).toBeCloseTo(noteFreq(0), 6);
  expect(hz(one(97, [127, 64, 1, 0, 0]))).toBeCloseTo(noteFreq(127), 3);
  expect(one(97, [64, 0, 1, 0, 0]).params.fine).toBe(-50);
  // Where our coarse stops short, the frequency makes up for it.
  [8, 107].forEach((type) => [0, 24, 100, 127].forEach((v) => {
    expect(hz(one(type, [v, 64]))).toBeCloseTo(noteFreq(v), 3);
  }));
});

test("a slave reaches as far from its master, down and up", () => {
  const ratio = ({ params: p }) => Math.pow(2, (p.detune + p.fine / 100) / 12);
  [0, 52, 64, 71, 127].forEach((v) => expect(ratio(one(12, [v, 64, 0, 0]))).toBeCloseTo(Math.pow(2, (v - 64) / 12), 6));
});

test("KBT: off, Key and twice", () => {
  expect([0, 64, 127].map((v) => one(7, [64, 64, v]).params.kbt)).toEqual([0, 1, 2]);
  expect([0, 1].map((v) => one(97, [64, 64, v]).params.kbt)).toEqual(["off", "on"]);
});

test("times, levels and choices use the manual's scales", () => {
  expect(one(20, [1, 0, 77, 127, 127, 1]).params).toMatchObject({
    attackCurve: "lin", attack: 0.0005, decay: 0.52, sustain: 1, release: 45, invert: "on",
  });
  expect(one(81, [0]).params.level).toBe(0.25);
  expect(one(81, [64]).params.level).toBe(1);
  expect(one(81, [127]).params.level).toBeCloseTo(4);
  expect(one(103, [60, 64, 0, 0, 127]).params).toMatchObject({ frequency: expect.closeTo(470.6, 0), eqGain: 0, bandwidth: 2, InAtten: 1 });
  expect(one(37, [64]).params.time).toBeCloseTo(0.138, 3);
  expect(one(24, [64, 2, 4, 0, 0, 0, 96, 0]).params).toMatchObject({ speed: 64, range: "hi", waveform: "square", phase: 90 });
  expect(one(51, [3, 0, 0, 60, 64, 0, 0, 0, 0, 0]).params).toMatchObject({ filterType: "notch", slope: "12dB", gainComp: "off" });
  expect(one(68, [96, 1]).params).toMatchObject({ bpm: 152, active: "on" });
  expect(one(69, [15]).params.divider).toBe(16);
  expect(one(111, [100, 1]).params).toMatchObject({ unipolar: "on", gain: 73 }); // reads 100 of 127
  expect(one(21, [0, 0, 42, 66, 42, 24]).params).toMatchObject({ threshold: 12, ratio: 80, reference: 12, limiter: 12 });
});

test("a gain control passes nothing without its control signal, and oscillators play at full level", () => {
  expect(one(44, [1]).params).toEqual({ level: 0, unipolar: "on" });
  expect(one(13, [64, 64, 0, 0]).params.level).toBe(1);
});

test("a sequencer's steps go into its pattern", () => {
  const row = (...on) => Array.from({ length: 16 }, (_, i) => (on.includes(i) ? 1 : 0));
  expect(one(17, [7, 1, 0, 0, ...row(0, 4), ...row(2)])).toMatchObject({
    params: { steps: 8 },
    internalState: { triggers1: row(0, 4).map(Boolean), triggers2: row(2).map(Boolean) },
  });
  const steps = Array.from({ length: 16 }, (_, i) => 60 + i);
  expect(one(15, [...steps, 15, 0, 0, 0, 1]).internalState.pitchValues).toEqual(steps);
  expect(one(91, [...steps.map(() => 100), 15, 0, 1]).internalState.values[0]).toBe(36);
  expect(one(91, [...steps.map(() => 100), 15, 1, 1]).internalState.values[0]).toBe(50);
});

test("M mutes the module", () => {
  expect(one(14, [64, 64, 0, 0, 1]).mute).toBe(true);
  expect(one(14, [64, 64, 0, 0, 0]).mute).toBeUndefined();
});

// ─── Cables ─────────────────────────────────────────────────────────────────

test("a chain of inputs is wired to the output it leads back to", () => {
  const modules = [[1, 97], [2, 12], [3, 13], [4, 12], [5, 19]];
  const { patch, report } = readPch(pch({
    modules,
    cables: [cable(4, 0, 3, 0, 0), cable(3, 0, 2, 0, 0), cable(2, 0, 1, 0), cable(5, 0, 2, 0), cable(5, 1, 5, 2, 0)],
  }));
  expect(ends(patch).sort()).toEqual([
    "MasterOsc.Slv > OscSlvD.Mst", "MasterOsc.Slv > OscSlvD.Mst", "MasterOsc.Slv > OscSlvE.Mst", "OscSlvD.Out > Mixer3.In1",
  ]);
  expect(report.cables).toBe(4);
  expect(differences(report)).toMatch(/1 cable .*no output/);
});

test("older files name the output first, and put the area on the line of the first entry", () => {
  const text = pch({ modules: [[1, 97], [2, 12]], cables: [[3, 1, 0, 1, 2, 0, 0]] }).replace("[ModuleDump]\n1\n", "[ModuleDump]\n1 ");
  expect(ends(readPch(text).patch)).toEqual(["MasterOsc.Slv > OscSlvD.Mst"]);
});

test("a cable to a jack we lack is left out and named", () => {
  const { patch, report } = readPch(pch({ modules: [[1, 24], [2, 8]], cables: [cable(2, 3, 1, 1), cable(2, 0, 1, 1)] }));
  expect(ends(patch)).toEqual(["LFOA.Out > OscB.FmMod"]);
  expect(differences(report)).toMatch(/OscB.*pulse width/i);
});

test("a cable our jacks would refuse is left out and named, never lost on the way", () => {
  const { patch, report } = readPch(pch({ modules: [[1, 97], [2, 26], [3, 85], [4, 111]], cables: [cable(3, 2, 2, 1), cable(3, 0, 4, 0)] }));
  expect(patch.connections).toEqual([]);
  expect(report.cables).toBe(0);
  expect(differences(report)).toMatch(/LFOC: .*Slv/);
  expect(differences(report)).toMatch(/OscSlvFM: .*Mst/);
});

test("an ordinary signal into a slave LFO's Mst comes along, and the engine takes it", async () => {
  const { patch, report } = readPch(pch({ modules: [[1, 28], [2, 80], [3, 34]], cables: [cable(2, 0, 1, 0), cable(3, 0, 1, 0)] }));
  expect(ends(patch).sort()).toEqual(["LFOSlvC.Out > LFOSlvA.Mst", "LFOSlvC.Out > RndStepGen.Mst"]);
  expect(differences(report)).not.toMatch(/Mst/);
  const engine = new AudioEngine();
  engine.ctx = fakeContext();
  engine.masterGain = engine.ctx.createGain();
  for (const m of patch.modules) await engine.createModule(m.id, m.type);
  patch.connections.forEach((c) => expect(engine.connect(c.fromId, c.fromPort, c.toId, c.toPort)).toBe(true));
});

test("a pan's two sides reach the two sides of an output, and only elsewhere is that a difference", () => {
  const modules = [[1, 47], [2, 4], [3, 19]];
  const straight = readPch(pch({ modules, cables: [cable(2, 0, 1, 0), cable(2, 1, 1, 1)] }));
  expect(ends(straight.patch)).toEqual(["Panner.Out > Output.InL", "Panner.Out > Output.InR"]);
  expect(differences(straight.report)).not.toMatch(/stereo/);
  const mixed = readPch(pch({ modules, cables: [cable(3, 0, 1, 0)] }));
  expect(ends(mixed.patch)).toEqual(["Panner.Out > Mixer3.In1"]);
  expect(differences(mixed.report)).toMatch(/Pan.*stereo/);
});

// ─── Where modules go ───────────────────────────────────────────────────────

// As the app does it: with every param the module has, because they set its height.
const place = async ({ patch }) => {
  const engine = new AudioEngine();
  engine.ctx = fakeContext();
  engine.masterGain = engine.ctx.createGain();
  const whole = [];
  for (const m of patch.modules) whole.push({ ...m, params: (await engine.createModule(m.id, m.type)).params });
  return placeModules(whole);
};

test("columns and order are kept, nothing overlaps, and the common area goes below", async () => {
  const placed = await place(readPch(pch(
    { modules: [[1, 12, 0, 0], [2, 12, 0, 3], [3, 12, 0, 20], [4, 12, 2, 1]] },
    { common: { modules: [[1, 4, 1, 0]] } },
  )));
  expect(placed.map((m) => !!m.common)).toEqual([false, false, false, false, true]);
  const [a, b, c, d, e] = placed;
  expect([a, b, c, d, e].map((m) => m.x - a.x)).toEqual([0, 0, 0, 2, 1].map((n) => n * MODULE_WIDTH));
  const h = getModuleHeight("OscSlvD", a.params);
  expect(b.y - a.y).toBeGreaterThan(45); // our strip pushes it down
  expect(c.y - a.y).toBe(300); // there was room, so it stays
  expect(d.y - a.y).toBe(15);
  expect(e.y).toBeGreaterThanOrEqual(c.y + h);
  expect(new Set(placed.map((m) => m.id)).size).toBe(5);
  expect(placed.some((m) => "area" in m)).toBe(false);
});

test("no two modules overlap, whatever was above them", async () => {
  let bottom = 0;
  (await place(readPch(pch({ modules: types.map((type, i) => [i + 1, type, 0, i]) })))).forEach((m) => {
    expect(m.y).toBeGreaterThanOrEqual(bottom);
    bottom = m.y + getModuleHeight(m.type, m.params);
  });
});

// ─── What it reports ────────────────────────────────────────────────────────

test("a patch that fits reports no difference", () => {
  const { report } = readPch(pch({ modules: [[1, 97, 0, 0, [64, 64, 1, 0, 0]], [2, 4, 1, 0, [100, 0, 0]]] }));
  expect(report).toEqual({ modules: 2, cables: 0, differences: [] });
});

test("everything left out is named", () => {
  const { patch, report } = readPch(pch(
    { modules: [[1, VOCODER], [2, 51, 0, 9, [2, 1, 127, 60, 64, 0, 0, 1, 0, 1]], [3, 250], [4, 1]], cables: [cable(2, 2, 1, 0)] },
    {
      common: { modules: [[1, 4]] },
      header: HEADER.map((v, i) => ({ 0: 36, 5: 40, 7: 3 }[i] ?? v)),
      more: section("MorphMapDump", ["10 2 0 0", "1 2 9 0 1"]) + section("KnobMapDump", ["1 2 3 0"]) + section("CtrlMapDump", ["1 2 3 14"]),
    },
  ));
  expect(patch.modules.map((m) => m.type)).toEqual(["FilterE", "Keyboard", "Output"]);
  const said = differences(report);
  [/Vocoder/, /unknown.*250/i, /FilterE.*[Bb]ypass/, /3 voices/, /[Mm]orph/, /common area/i, /[Pp]ortamento/, /key range/i, /knob/i, /controller/i]
    .forEach((line) => expect(said).toMatch(line));
  expect(report.modules).toBe(3);
});

test("the same difference on several modules is said once, with a count", () => {
  const { report } = readPch(pch({ modules: [1, 2, 3].map((id) => [id, 94, 0, id, [64, 64, 1]]) }));
  expect(report.differences.filter((d) => /[Bb]ypass/.test(d))).toEqual([expect.stringMatching(/3 modules/)]);
});

test("displays that count in other units get one line", () => {
  const { report } = readPch(pch({ modules: [[1, 97, 0, 0, [64, 64, 1, 0, 0], [1]], [2, 12, 0, 5, [64, 64, 0, 0], [2]]] }));
  expect(report.differences).toEqual([expect.stringMatching(/displays/)]);
});

test("settings missing from the file are said to be missing", () => {
  expect(differences(one(97).report)).toMatch(/MasterOsc.*not in the file/);
});

// ─── Morph groups and the mod wheel ─────────────────────────────────────────

const SPECTRAL = [60, 64, 40, 0, 64, 0, 0, 0, 1, 0];
const morphed = (values, map, more = "") => readPch(pch({ modules: [[3, 107, 0, 0, SPECTRAL], [4, 51, 0, 9, values]] }, { more: section("MorphMapDump", map) + more }));
const FILTER = [2, 1, 127, 60, 64, 0, 0, 1, 0, 0];
const WHEEL_1 = section("CtrlMapDump", ["2 1 0 1"]);

test("morph groups come along, with where they stand and what each knob goes to", () => {
  const { patch, report } = morphed(FILTER, ["10 0 0 0", "1 3 6 0 127 1 4 3 1 -12"], WHEEL_1);
  expect(patch.morphs).toEqual({
    groups: [{ at: 10, wheel: true }, { at: 0 }, { at: 0 }, { at: 0 }],
    moves: [
      { group: 0, id: "mod_1", param: "fmDepth", from: 0, to: 1000 },
      { group: 1, id: "mod_2", param: "frequency", from: 330, to: 165 },
    ],
    links: [],
  });
  expect(differences(report)).not.toMatch(/morph|controller/i);
});

test("a morph past the end of a knob stops there, and one of no length is nothing", () => {
  expect(morphed(FILTER, ["0 0 0 0", "1 3 2 0 100"]).patch.morphs.moves[0].to).toBe(1);
  const { patch, report } = morphed(FILTER, ["0 0 0 0", "1 3 2 0 0"]);
  expect(patch.morphs).toBeUndefined();
  expect(differences(report)).not.toMatch(/morph/i);
});

test("a morph that has no way to go is not reported as missing", () => {
  const { patch, report } = morphed(FILTER.map((v, i) => (i === 2 ? 127 : v)), ["0 0 0 0", "1 4 2 0 30"]);
  expect(patch.morphs).toBeUndefined();
  expect(differences(report)).not.toMatch(/morph/i);
});

test("a knob linked straight to the mod wheel goes from end to end", () => {
  const { patch, report } = readPch(pch({ modules: [[12, 39, 0, 0, [127]]] }, { more: section("CtrlMapDump", ["1 12 0 1"]) }));
  expect(patch.morphs.links).toEqual([{ id: "mod_1", param: "time", from: 0.00032, to: 0.318 }]);
  expect(patch.modules[0].params.time).toBeCloseTo(0.318);
  expect(report.differences).toEqual([]);
});

test("what the morphs and the wheel cannot do here is said", () => {
  expect(differences(morphed(FILTER, ["0 0 0 0", "1 4 9 0 1"]).report)).toMatch(/1 morph/);
  expect(differences(morphed(FILTER, ["0 0 0 0", "1 99 0 0 5"]).report)).toMatch(/1 morph/);
  const keys = morphed(FILTER, ["0 0 0 0", "1 3 6 1 127"], section("KeyboardAssignment", ["1 1 0 0"]));
  expect(differences(keys.report)).toMatch(/Morph group 2.*keys/);
  expect(differences(keys.report)).not.toMatch(/group 1/); // it moves nothing
  expect(differences(morphed(FILTER, ["0 0 0 0"], section("CtrlMapDump", ["2 1 0 1 1 3 2 7"])).report)).toMatch(/other than the mod wheel/);
});

test("half an entry in the morph map is refused", () => {
  expect(() => morphed(FILTER, ["0 0 0 0", "1 3 6"])).toThrow();
});

// ─── Files ──────────────────────────────────────────────────────────────────

test("the kind of file is told by what is in it", () => {
  expect(isPch(pch({ modules: [[1, 97]] }))).toBe(true);
  expect(isPch(`\uFEFF\r\n${pch({ modules: [[1, 97]] })}`)).toBe(true);
  ['{"modules":[]}', "", "hello", "[1, 2]"].forEach((text) => expect(isPch(text)).toBe(false));
});

test("the patch is marked as current, starts on the first saved note, and takes the bend range", () => {
  const { patch } = readPch(pch({ modules: [[1, 1]] }, { notes: [48, 41, 64, 52, 52, 64], header: HEADER.map((v, i) => (i === 4 ? 12 : v)) }));
  expect(patch).toMatchObject({ pitchVersion: PITCH_VERSION, signalVersion: SIGNAL_VERSION, layoutVersion: 2, restNotes: [48], restVelocities: [41] });
  expect(patch.voices).toBeUndefined();
  expect(patch.modules[0].params.bend).toBe(12);
});

// The first saved note is one too many: in the public patches it repeats another.
test("a patch with several voices keeps their number and a note for each", () => {
  const voices = (n) => HEADER.map((v, i) => (i === 7 ? n : v));
  const saved = (...notes) => notes.flatMap((n) => [n, 64, 64]);
  const { patch, report } = readPch(pch({ modules: [[1, 97, 0, 0, [64, 64, 1, 0, 0]]] }, { notes: saved(48, 52, 55, 48), header: voices(3) }));
  expect(patch).toMatchObject({ voices: 3, restNotes: [52, 55, 48], restVelocities: [64, 64, 64] });
  expect(report.differences).toEqual([]);
  expect(readPch(pch({ modules: [[1, 97]] }, { notes: saved(60, 60, 52, 64, 64), header: voices(2) })).patch.restNotes).toEqual([60, 52]);
});

test("Mono is read from the file", () => {
  expect(one(26, [64, 1, 0, 0, 1, 0]).params.mono).toBe("on");
  expect(one(26, [64, 1, 0, 0, 0, 0]).params.mono).toBe("off");
});

test("Windows line ends, unknown sections and brackets in the notes do no harm", () => {
  const text = pch({ modules: [[1, 97]] }, { more: section("Notes", ["see [ModuleDump]", "[ModuleDump]", "1", "1 4 0 0", "[/ModuleDump]"]) + section("Future", ["x y"]) });
  expect(readPch(text.replace(/\n/g, "\r\n")).patch.modules.map((m) => m.type)).toEqual(["MasterOsc"]);
});

test.each([
  ["no modules", pch({})],
  ["words for numbers", pch({ modules: [[1, 97]] }).replace("1 97", "1 toString")],
  ["half an entry", pch({ modules: [[1, 97]] }).replace("1 97 0 0", "1 97 0")],
  ["a file cut short", pch({ modules: [[1, 97]] }).split("[/ModuleDump]")[0]],
])("%s: refused before anything is built", (_, text) => {
  expect(() => readPch(text)).toThrow();
});

test("values far out of range are held inside it", () => {
  expect(one(20, [9, 999, -5, 500, 128, 7]).params).toMatchObject({ attack: 45, decay: 0.0005, sustain: 1, release: 45 });
});

// ─── Matthew's patch, against a picture of the original showing it ──────────

test("a small drone reads as it did in the original", () => {
  const { patch, report } = readPch(pch({
    modules: [
      [1, 97, 0, 0, [64, 64, 1, 19, 0], [0]], [2, 12, 0, 3, [64, 64, 0, 0], [0]], [5, 51, 0, 14, [1, 0, 0, 80, 64, 0, 78, 1, 14, 0], [0]],
      [6, 12, 0, 6, [64, 68, 44, 0], [0]], [7, 30, 0, 20, [31], [0]], [8, 12, 0, 9, [64, 60, 0, 0], [0]],
    ],
  }));
  const [master, first, filter, second, lfo, third] = patch.modules.map((m) => m.params);
  expect(formatParam("MasterOsc", "frequency", master.frequency * Math.pow(2, (master.coarse + master.fine / 100) / 12))).toBe("329.6Hz");
  const ratio = ({ detune, fine }) => formatParam("OscSlvD", "partials", shownValue("partials", { partials: { value: 1 }, detune: { value: detune }, fine: { value: fine } }));
  expect([first, second, third].map(ratio)).toEqual(["1:1", "x1.002", "x0.998"]);
  expect(filter.resonance).toBe(78);
  expect(formatParam("FilterE", "frequency", filter.frequency)).toMatch(/^1\.0[45]\d*kHz$/);
  expect(Math.pow(2, (lfo.speed - 64) / 12).toFixed(3)).toBe("0.149");
  expect(lfo.unit).toBe("ratio");
  expect(report.differences).toEqual([]);
});
