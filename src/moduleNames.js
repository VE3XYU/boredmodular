// Every module on the canvas carries a number, shown after its name: OscA1,
// OscA2. Numbers run per printed name, as in the manual, where the 3-input and
// the 8-input mixer on one page are Mixer1 and Mixer2.

import { PANELS } from "./modulePanels";

const MAX_NUMBER = 999;

const titleOf = (type) => PANELS[type]?.title || type;

const moduleName = ({ type, num }) => `${titleOf(type)}${num ?? ""}`;

// The lowest number no module of the same name has.
function numberFor(type, modules) {
  const taken = new Set(modules.filter((m) => titleOf(m.type) === titleOf(type)).map((m) => m.num));
  let num = 1;
  while (taken.has(num)) num += 1;
  return num;
}

// Number the modules of a loaded patch. Patches from before numbers have none,
// and an edited file can repeat one or hold nonsense: keep what is usable.
function numberModules(modules) {
  const seen = new Set();
  const kept = modules.map((m) => {
    const name = moduleName(m);
    const usable = Number.isInteger(m.num) && m.num >= 1 && m.num <= MAX_NUMBER && !seen.has(name);
    if (usable) seen.add(name);
    return { ...m, num: usable ? m.num : null };
  });
  kept.forEach((m) => {
    if (m.num === null) m.num = numberFor(m.type, kept);
  });
  return kept;
}

export { moduleName, numberFor, numberModules, titleOf };
