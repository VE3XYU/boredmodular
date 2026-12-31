import AudioEngine from "./AudioEngine";
import { linked } from "./morphs";
import { readPch } from "./pchImport";
import { PCH_MODULES } from "./pchModules";
import { fakeContext } from "./testAudio";

// Halfway through a morph a control must stand where it would in the original:
// at the value of its middle position, whatever the scale of the knob.
const section = (name, lines) => `[${name}]\n${lines.join("\n")}\n[/${name}]\n`;
const open = (type, values, link = "") => readPch(
  section("ModuleDump", ["1", `1 ${type} 0 0`]) + section("ParameterDump", ["1", `1 ${type} ${values.length} ${values.join(" ")}`]) + link,
).patch;
const RANGES = [[24, 104], [4, 44]]; // the second for controls with few positions
// Scales that are said to be only roughly the same, or follow from other values.
// DrumSynth's resonance bends near its bottom end. ClkGen has steps of 1 and of 2
// bpm, so a morph across both is a few bpm out.
const ROUGH = ["timbre", "baseOctave", "filterRes", "bpm"];

test.each(Object.entries(PCH_MODULES).filter(([, m]) => m.controls.length).map(([t, m]) => [m.type, t, m]))("%s", async (name, type, { controls }) => {
  const engine = new AudioEngine();
  engine.ctx = fakeContext();
  engine.masterGain = engine.ctx.createGain();
  const { params } = await engine.createModule("m", name);
  const off = [];
  controls.forEach((_, i) => RANGES.forEach(([START, END]) => {
    const at = (v) => controls.map((__, j) => (j === i ? v : 64));
    const { morphs } = open(type, at(START), section("MorphMapDump", ["127 0 0 0", `1 1 ${i} 0 ${END - START}`]));
    const middle = open(type, at((START + END) / 2)).modules[0].params;
    const beforeEnd = open(type, at(END - 2)).modules[0].params; // the same past the last position
    const afterStart = open(type, at(START + 2)).modules[0].params; // and before the first
    (morphs?.moves || []).filter((m) => typeof m.from === "number" && beforeEnd[m.param] !== m.to && afterStart[m.param] !== m.from && !ROUGH.includes(m.param)).forEach((m) => {
      const got = linked(m, params[m.param], 0.5);
      const error = Math.abs(got - middle[m.param]) / Math.abs(m.to - m.from);
      if (error > 0.03) off.push(`${m.param}: ${got}, not ${middle[m.param]}`);
    });
  }));
  expect(off).toEqual([]);
});
