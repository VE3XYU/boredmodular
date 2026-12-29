import { migrateStereo } from "./patchMigration";

const patch = (...cables) => ({
  modules: [{ id: "c", type: "Chorus" }, { id: "f", type: "FilterC" }, { id: "o", type: "Output" }],
  connections: cables.map(([fromId, fromPort, toId, toPort]) => ({ fromId, fromPort, toId, toPort })),
});
const cables = (p) => p.connections.map((c) => [c.fromId, c.fromPort, c.toId, c.toPort]);

test("a cable from the Chorus's old single output moves to its L jack, or to R when it goes to the right", () => {
  const old = patch(["f", "Out", "c", "In"], ["c", "Out", "f", "In"], ["c", "Out", "o", "InL"], ["c", "Out", "o", "InR"]);
  expect(cables(migrateStereo(old))).toEqual([
    ["f", "Out", "c", "In"], ["c", "L", "f", "In"], ["c", "L", "o", "InL"], ["c", "R", "o", "InR"],
  ]);
});

test("a patch without that output is left alone", () => {
  const now = patch(["c", "L", "o", "InL"], ["c", "R", "o", "InR"], ["f", "Out", "o", "InL"]);
  expect(cables(migrateStereo(now))).toEqual(cables(now));
  expect(migrateStereo({ modules: [] }).modules).toEqual([]);
});
