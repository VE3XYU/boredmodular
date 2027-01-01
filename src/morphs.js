// ─── Morph groups ───────────────────────────────────────────────────────────
// A morph group turns several knobs at once, each through a range of its own
// (v3.0 manual, pages 40 and 84). A patch has four. The range counts from
// wherever the knob stands, so turning the knob takes its range along.
//
// In a patch:
//   groups  { at, wheel }                   where each stands, 0 to 127, and
//                                           whether the mod wheel moves it
//   moves   { group, id, param, from, to }  the range, as two values of the param
//   links   { id, param, from, to }         a knob that the mod wheel turns itself

import { knobPosition, knobValue, roundParam } from "./modulePanels";

const GROUPS = 4;
const TOP = 127;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const unit = (v) => Math.max(0, Math.min(1, v));

// Some of our knobs turn in equal steps of Hz, seconds or gain. The original's go
// by ratio, and its drum decays by the envelopes' table, and so must a morph.
const DRUM_TIMES = ["masterDecay", "slaveDecay", "filterDecay", "bendDecay"];
const RATIOS = /^(frequency|filterFreq|masterPitch|slaveRatio|decay|level|tune\d)$/;
function taperOf(key, { taper, min }) {
  if (taper) return taper;
  if (DRUM_TIMES.includes(key)) return "envelope";
  return RATIOS.test(key) && min > 0 ? "log" : undefined;
}

// Where a value sits in the travel of its control, 0 to 1, and the value there.
const placeOf = (key, param, value) => (param.options
  ? param.options.indexOf(value) / Math.max(1, param.options.length - 1)
  : knobPosition({ ...param, taper: taperOf(key, param), value }));
function valueAt(key, param, place) {
  if (param.options) return param.options[Math.round(unit(place) * (param.options.length - 1))];
  return roundParam(key, knobValue({ ...param, taper: taperOf(key, param) }, unit(place)));
}

// What of a file's morphs fits its modules. Files are not to be trusted.
function readMorphs(saved, modules) {
  const list = (key) => (Array.isArray(saved?.[key]) ? saved[key] : []).filter((entry) => entry && typeof entry === "object");
  const given = Array.isArray(saved?.groups) ? saved.groups : [];
  const groups = Array.from({ length: GROUPS }, (_, i) => ({
    at: Number.isFinite(given[i]?.at) ? Math.max(0, Math.min(TOP, given[i].at)) : 0,
    wheel: given[i]?.wheel === true,
  }));
  const fits = ({ id, param, from, to }) => {
    const params = modules.get(id)?.params;
    if (!params || !own(params, param)) return false;
    const { options } = params[param];
    return [from, to].every((v) => (options ? options.includes(v) : Number.isFinite(v)));
  };
  const range = ({ id, param, from, to }) => ({ id, param, from, to });
  return {
    groups,
    moves: list("moves").filter((m) => own(groups, m.group) && fits(m)).map((m) => ({ group: Number(m.group), ...range(m) })),
    links: list("links").filter(fits).map(range),
  };
}

// Where a knob that stands at `value` ends up. `moves` are those of this knob.
function morphed(key, param, value, moves, groups) {
  const turn = moves.reduce((sum, { group, from, to }) => sum + (groups[group].at / TOP) * (placeOf(key, param, to) - placeOf(key, param, from)), 0);
  return turn ? valueAt(key, param, placeOf(key, param, value) + turn) : value;
}

// Where a move takes a knob that stands at `value`, with its group all the way up.
const morphEnd = (key, param, value, move) => morphed(key, param, value, [{ ...move, group: 0 }], [{ at: TOP }]);

// Where the wheel puts a knob that is linked to it. `at` is 0 to 1.
function linked({ param: key, from, to }, param, at) {
  const start = placeOf(key, param, from);
  return valueAt(key, param, start + at * (placeOf(key, param, to) - start));
}

export { TOP as MORPH_TOP, linked, morphEnd, morphed, readMorphs };
