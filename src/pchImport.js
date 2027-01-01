// ─── Opening .pch files ─────────────────────────────────────────────────────
// The original's patch files are text: sections of whole numbers between [Name]
// and [/Name]. readPch turns one into a patch of ours, and says what differs.
// It builds nothing, so a file that cannot be read leaves the open patch alone.
// What each module, jack and control is here stands in pchModules.js.

import { SLAVE_LFOS } from "./lfoRates";
import { LAYOUT_VERSION, MODULE_WIDTH, getModuleHeight } from "./moduleLayout";
import { titleOf } from "./moduleNames";
import { PCH_MISSING, PCH_MODULES } from "./pchModules";
import { PITCH_VERSION, SIGNAL_VERSION } from "./patchMigration";

const MAX_VOICES = 32;
const POLY = 1; // the area each voice has a copy of
const COMMON = 0;
const MORPHS = 2; // in the list of controllers: not a module but a morph group
const TOP = 127;
const ROW = 15; // pixels
const MARGIN = 20;
const AREA_GAP = 45;
const FARTHEST = 500; // columns and rows; no real patch comes near
const MORPH_GROUPS = 4;
const MOD_WHEEL = 1; // the MIDI controller
const PLAIN_HEADER = { keyLow: 0, keyHigh: 127, velocityLow: 0, velocityHigh: 127 };

const isPch = (text) => /^\uFEFF?\s*\[(Header|ModuleDump)\]/i.test(text);

// ─── Reading ────────────────────────────────────────────────────────────────

// Sections in the order of the file. One is read to its own end, so brackets in
// the notes start nothing.
function sections(text) {
  const found = [];
  const pattern = /^\[(\w+)\][^\S\n]*\n([\s\S]*?)^\[\/\1\]/gm;
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let m = pattern.exec(clean); m; m = pattern.exec(clean)) found.push({ name: m[1], body: m[2] });
  return found;
}

function numbers(body, name) {
  return (body.match(/\S+/g) || []).map((word) => {
    if (!/^-?\d+$/.test(word)) throw new Error(`.pch: "${word}" in ${name} is not a number`);
    return Number(word);
  });
}

// Entries of `size` numbers, after the one that names the area. Older files put
// that one on the line of the first entry, so line ends mean nothing.
function entries(list, size, name) {
  if (list.length % size) throw new Error(`.pch: ${name} ends in the middle of an entry`);
  return Array.from({ length: list.length / size }, (_, i) => list.slice(i * size, (i + 1) * size));
}

// Entries that say how many values follow: `lead` numbers, then the count.
function valueLists(list, lead, name) {
  const lists = new Map();
  for (let i = 0; i < list.length;) {
    const count = list[i + lead];
    const end = i + lead + 1 + count;
    if (!(count >= 0) || end > list.length) throw new Error(`.pch: ${name} ends in the middle of an entry`);
    lists.set(list[i], list.slice(i + lead + 1, end));
    i = end;
  }
  return lists;
}

function parse(text) {
  const areas = { [POLY]: { modules: [], cables: [], params: new Map(), custom: new Map() }, [COMMON]: { modules: [], cables: [], params: new Map(), custom: new Map() } };
  const file = { areas, header: null, notes: [], used: new Set(), morphs: [], morphsAt: [], links: [], morphKeys: [] };
  sections(text).forEach(({ name, body }) => {
    if (body.trim()) file.used.add(name);
    if (name === "Header") {
      const line = body.split("\n").find((l) => /^\s*-?\d[\d\s-]*$/.test(l));
      const [keyLow, keyHigh, velocityLow, velocityHigh, bend, portamento, , voices, , octave] = numbers(line || "", name);
      file.header = { keyLow, keyHigh, velocityLow, velocityHigh, bend, portamento, voices, octave };
    }
    if (name === "CurrentNoteDump") file.notes = numbers(body, name);
    if (name === "MorphMapDump") {
      const list = numbers(body, name);
      file.morphsAt = list.slice(0, MORPH_GROUPS);
      file.morphs = entries(list.slice(MORPH_GROUPS), 5, name).map(([area, id, index, group, range]) => ({ area, id, index, group, range }));
    }
    if (name === "CtrlMapDump") file.links = entries(numbers(body, name), 4, name).map(([area, id, index, controller]) => ({ area, id, index, controller }));
    if (name === "KeyboardAssignment") file.morphKeys = numbers(body, name);
    if (!["ModuleDump", "CableDump", "ParameterDump", "CustomDump"].includes(name)) return;
    const [area, ...list] = numbers(body, name);
    if (area === undefined) return;
    const into = areas[area];
    if (!into) throw new Error(`.pch: there is no area ${area}`);
    if (name === "ModuleDump") into.modules.push(...entries(list, 4, name));
    if (name === "CableDump") into.cables.push(...entries(list, 7, name));
    if (name === "ParameterDump") valueLists(list, 2, name).forEach((v, id) => into.params.set(id, v));
    if (name === "CustomDump") valueLists(list, 1, name).forEach((v, id) => into.custom.set(id, v));
  });
  if (!areas[POLY].modules.length && !areas[COMMON].modules.length) throw new Error(".pch: no modules in it");
  return file;
}

// ─── Cables ─────────────────────────────────────────────────────────────────

// Cables join jacks into nets, and an input can pass a signal on to the next.
// Whatever outputs a net has reach all of its inputs. Nets keep the file's order.
function nets(cables) {
  const netOf = new Map();
  const jack = (id, index, isOutput) => ({ key: `${id} ${index} ${isOutput}`, id, index, isOutput: isOutput === 1 });
  cables.forEach(([, toId, toIndex, toKind, fromId, fromIndex, fromKind]) => {
    const ends = [jack(toId, toIndex, toKind), jack(fromId, fromIndex, fromKind)];
    const joined = new Map(ends.flatMap((end) => [...(netOf.get(end.key) || new Map([[end.key, end]]))]));
    joined.forEach((_, key) => netOf.set(key, joined));
  });
  return [...new Set(netOf.values())].map((net) => {
    const all = [...net.values()];
    return { outputs: all.filter((j) => j.isOutput), inputs: all.filter((j) => !j.isOutput) };
  });
}

// ─── Converting ─────────────────────────────────────────────────────────────

// Counts what is said about each kind of module, so it is said once.
function createNotes() {
  const said = new Map();
  return {
    reading: false,
    add(type, words, id) {
      const line = `${titleOf(type)}: ${words}`;
      if (!said.has(line)) said.set(line, new Set());
      said.get(line).add(id);
    },
    lines: () => [...said].map(([line, ids]) => (ids.size > 1 ? `${line} (${ids.size} modules)` : line)),
  };
}

const wholeKnob = (v) => Math.max(0, Math.min(127, v));

function convertModule(id, entry, values, custom, notes, hasCable) {
  const { type, controls, fixed } = entry;
  const module = { id, type, params: { ...fixed } };
  const cut = new Set();
  const read = (list, given) => {
    const all = given.map(wholeKnob);
    list.forEach((control, i) => {
      if (i >= all.length) return;
      const v = all[i];
      control.put?.(v, module, all);
      if (control.reading && v) notes.reading = true;
      const words = control.gap || control.near;
      if (words && control.lost(v, all, hasCable)) notes.add(type, words, id);
      const port = control.cuts?.(v);
      if (port) cut.add(port);
    });
    if (all.length < list.length) notes.add(type, "some of its settings are not in the file", id);
  };
  read(controls, values || []);
  if (custom) read(entry.custom, custom);
  if (entry.note) notes.add(type, entry.note, id);
  return { module, cut };
}

// What turning one control from `a` to `b` does to our params, as { param, from,
// to }. None if it does nothing here.
function turnControl(entry, values, custom, index, a, b) {
  const at = (v) => {
    const turned = values.map((old, i) => (i === index ? v : old));
    return convertModule("", entry, turned, custom, createNotes(), () => false).module.params;
  };
  const [from, to] = [at(a), at(b)];
  return Object.keys(to).filter((key) => from[key] !== to[key]).map((param) => ({ param, from: from[param], to: to[param] }));
}

function convertArea({ modules, cables, params, custom }, area, newId, notes, missing) {
  const entryOf = new Map();
  const idOf = new Map();
  modules.forEach(([id, type]) => {
    if (idOf.has(id)) throw new Error(`.pch: two modules have the number ${id}`);
    idOf.set(id, newId());
    if (Object.prototype.hasOwnProperty.call(PCH_MODULES, type)) entryOf.set(id, PCH_MODULES[type]);
    else {
      const name = PCH_MISSING[type] || `unknown (number ${type})`;
      missing.set(name, (missing.get(name) || 0) + 1);
    }
  });

  let unfed = 0;
  let toMissing = 0;
  const connections = nets(cables).flatMap(({ outputs, inputs }) => {
    if (!outputs.length) {
      unfed += inputs.length - 1;
      return [];
    }
    return outputs.flatMap((from) => inputs.flatMap((to) => {
      const [source, target] = [entryOf.get(from.id), entryOf.get(to.id)];
      if (!source || !target) {
        toMissing += 1;
        return [];
      }
      const [out, into] = [source.outputs[from.index], target.inputs[to.index]];
      if (!out || !into) throw new Error(`.pch: a cable goes to a jack that ${titleOf((out ? target : source).type)} does not have`);
      [[source, out, from], [target, into, to]].forEach(([entry, jack, end]) => {
        // One side of a pan: exact at the same side of an output, where it is told apart.
        const oneSide = jack.side && !(target.type === "Output" && into.port === jack.side);
        if (oneSide) notes.add(entry.type, "its L and R are one stereo output here, so both sides go down the cable", idOf.get(end.id));
        if (jack.gap || jack.near) notes.add(entry.type, `${jack.gap || jack.near}${jack.gap ? ", so its cable is left out" : ""}`, idOf.get(end.id));
      });
      if (!out.port || !into.port) return [];
      // Our grey cables fit nothing else, and only slave LFOs take another signal
      // at Mst (AudioEngine.connect).
      const signalAtMst = into.port === "Mst" && SLAVE_LFOS.includes(target.type);
      if ((out.port === "Slv") !== (into.port === "Mst") && !signalAtMst) {
        if (out.port === "Slv") notes.add(source.type, "its grey Slv output only fits a grey jack here, so that cable is left out", idOf.get(from.id));
        else notes.add(target.type, "only a grey Slv output fits its Mst jack here, so that cable is left out", idOf.get(to.id));
        return [];
      }
      return [{ fromId: idOf.get(from.id), fromPort: out.port, toId: idOf.get(to.id), toPort: into.port }];
    }));
  });

  const cut = new Set();
  const converted = modules.filter(([id]) => entryOf.has(id)).map(([oldId, , column, row]) => {
    const id = idOf.get(oldId);
    const hasCable = (port) => connections.some((c) => c.toId === id && c.toPort === port);
    const { module, cut: ports } = convertModule(id, entryOf.get(oldId), params.get(oldId), custom.get(oldId), notes, hasCable);
    ports.forEach((port) => cut.add(`${id} ${port}`));
    const sides = ["InL", "InR"].filter(hasCable);
    if (module.type === "Output" && sides.length === 1 && module.params.dest !== "CVA") {
      notes.add(module.type, "with one cable it plays on both sides here, not on one", id);
    }
    const [x, y] = [column, row].map((n) => Math.max(0, Math.min(FARTHEST, n)));
    return { ...module, x: x * MODULE_WIDTH, y: y * ROW, area, ...(area === COMMON ? { common: true } : {}) };
  });
  // The way for a morph or a controller to turn a control: `ends` gets where it is.
  // Null if we have nothing that it would move.
  const turn = (id, index, ends) => {
    const values = params.get(id);
    if (!entryOf.has(id) || values?.[index] === undefined) return null;
    const [a, b] = ends(wholeKnob(values[index])).map(wholeKnob);
    if (a === b) return []; // at the end of its travel already
    const turns = turnControl(entryOf.get(id), values, custom.get(id), index, a, b);
    return turns.length ? turns.map((t) => ({ id: idOf.get(id), ...t })) : null;
  };
  return { modules: converted, connections: connections.filter((c) => !cut.has(`${c.toId} ${c.toPort}`)), unfed, toMissing, turn };
}

// The morph groups, and what the mod wheel moves (morphs.js). `lost` counts the
// ranges and links to the wheel that do nothing here.
function convertMorphs({ morphs, morphsAt, links }, turnIn) {
  let lost = 0;
  const turn = ({ area, id, index }, ends) => {
    const turns = turnIn[area]?.(id, index, ends);
    if (!turns) lost += 1;
    return turns || [];
  };
  const isGroup = ({ area }) => area === MORPHS;
  const byWheel = links.filter(({ controller }) => controller === MOD_WHEEL);
  const groups = Array.from({ length: MORPH_GROUPS }, (_, i) => ({
    at: wholeKnob(morphsAt[i] ?? 0),
    ...(byWheel.some((link) => isGroup(link) && link.index === i) ? { wheel: true } : {}),
  }));
  const moves = morphs.filter(({ group, range }) => range && groups[group])
    .flatMap((morph) => turn(morph, (at) => [at, at + morph.range]).map((t) => ({ group: morph.group, ...t })));
  const knobs = byWheel.filter((link) => !isGroup(link)).flatMap((link) => turn(link, () => [0, TOP]));
  return { lost, morphs: moves.length || knobs.length ? { groups, moves, links: knobs } : null };
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function readPch(text) {
  const file = parse(text);
  const { areas, header, notes: heldNotes, used } = file;
  let last = 0;
  const newId = () => `mod_${(last += 1)}`;
  const notes = createNotes();
  const missing = new Map();
  const parts = [POLY, COMMON].map((area) => convertArea(areas[area], area, newId, notes, missing));
  const modules = parts.flatMap((p) => p.modules);
  // Two outputs of the original can be one of ours, and then a cable comes twice.
  const seen = new Set();
  const connections = parts.flatMap((p) => p.connections).filter((c) => {
    const key = JSON.stringify(c);
    return !seen.has(key) && seen.add(key);
  });
  const { morphs, lost } = convertMorphs(file, { [POLY]: parts[0].turn, [COMMON]: parts[1].turn });
  const total = (key) => parts.reduce((sum, p) => sum + p[key], 0);

  // With several voices the first note is one too many: it repeats another.
  const voices = Math.max(1, Math.min(MAX_VOICES, header?.voices || 1));
  // Each is a note, its velocity and its release velocity.
  const saved = heldNotes.flatMap((note, i) => (i % 3 === 0 ? [[note, heldNotes[i + 1] ?? 0]] : []));
  const rest = (voices > 1 && saved.length > 1 ? saved.slice(1) : saved).slice(0, voices);
  const common = areas[COMMON].modules.length;

  const differences = [];
  const say = (condition, line) => { if (condition) differences.push(line); };
  missing.forEach((n, name) => say(true, `Missing module: ${name}${n > 1 ? ` (${n} times)` : ""}`));
  say(total("toMissing"), `${count(total("toMissing"), "cable")} to missing modules left out`);
  say(total("unfed"), `${count(total("unfed"), "cable")} left out, because no output feeds ${total("unfed") === 1 ? "it" : "them"}`);
  const keyboards = modules.filter((m) => m.type === "Keyboard");
  if (header) {
    const { bend, portamento, octave } = header;
    say(portamento > 0, "The patch's own portamento is not here");
    say(Object.entries(PLAIN_HEADER).some(([key, v]) => header[key] !== undefined && header[key] !== v), "The patch's key range and velocity range are not here: every key plays");
    keyboards.forEach((m) => {
      if (Number.isFinite(bend)) m.params.bend = Math.max(0, Math.min(24, bend));
      if (Number.isFinite(octave)) m.params.octave = Math.max(-2, Math.min(2, octave - 2));
    });
    say(!keyboards.length && Number.isFinite(bend) && bend !== 2, `The pitch wheel's range is 2 semitones without a Keyboard, and the patch has ${bend}`);
    say(!keyboards.length && Number.isFinite(octave) && octave !== 2, "The patch's octave shift needs a Keyboard here");
  }
  say(common, voices > 1
    ? `The common area is placed under the rest, and does not work with ${voices} voices yet. So the patch plays one voice: of a chord you hear one note`
    : "The common area is placed under the rest. With one voice it works the same");
  say(lost, `${count(lost, "morph or link to the mod wheel does", "morphs or links to the mod wheel do")} nothing, because what it moves is not here`);
  file.morphKeys.forEach((how, group) => say(
    how && morphs?.moves.some((m) => m.group === group),
    `Morph group ${group + 1} is moved by the keys in the patch, and here only by its knob in the top bar`,
  ));
  say(used.has("KnobMapDump"), "Its links to the front panel's knobs are not here");
  say(file.links.some(({ controller }) => controller !== MOD_WHEEL), "Its links to MIDI controllers other than the mod wheel are not here");
  differences.push(...notes.lines());
  say(notes.reading, "Some displays count in other units than in the patch, such as Hz for notes");

  return {
    patch: {
      layoutVersion: LAYOUT_VERSION,
      pitchVersion: PITCH_VERSION,
      signalVersion: SIGNAL_VERSION,
      ...(voices > 1 ? { voices } : {}),
      ...(rest.length && rest.flat().every((n) => n >= 0 && n <= 127)
        ? { restNotes: rest.map(([note]) => note), restVelocities: rest.map(([, velocity]) => velocity) } : {}),
      ...(morphs ? { morphs } : {}),
      modules,
      connections,
    },
    report: { modules: modules.length, cables: connections.length, differences },
  };
}

// ─── Placing ────────────────────────────────────────────────────────────────

// Our strips make some modules taller than the original's, so those below them
// move down, and only as far as they must. `modules` need all their params, which
// decide their height. The common area goes under the lowest module of the other.
function placeModules(modules) {
  const placed = new Map();
  let top = MARGIN;
  [POLY, COMMON].forEach((area) => {
    const bottoms = new Map();
    modules.filter((m) => m.area === area).sort((a, b) => a.y - b.y).forEach((m) => {
      const y = Math.max(top + m.y, bottoms.get(m.x) ?? 0);
      const bottom = y + getModuleHeight(m.type, m.params);
      bottoms.set(m.x, bottom);
      placed.set(m.id, { x: MARGIN + m.x, y });
    });
    if (bottoms.size) top = Math.max(...bottoms.values()) + AREA_GAP;
  });
  return modules.map(({ area, ...m }) => ({ ...m, ...placed.get(m.id) }));
}

export { isPch, placeModules, readPch };
