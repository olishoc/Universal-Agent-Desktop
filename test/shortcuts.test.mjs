import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateSymbol, projectMap } from "../desktop/shortcuts.mjs";

test("locate_symbol finds JS/Python definitions, bodies, callers, and blocks outside-project traversal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "uad-short-"));
  const proj = join(dir, "proj");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(proj, "src"), { recursive: true });
  await writeFile(
    join(proj, "src", "math.mjs"),
    `export function computeThrust(mass, accel) {\n  const force = mass * accel;\n  return force + 1;\n}\nconst helper = () => computeThrust(2, 9.8);\n`,
  );
  await writeFile(
    join(proj, "src", "sim.py"),
    `def run_sweep(n):\n    total = n * 2\n    return total\n\nclass AeroModel:\n    pass\n`,
  );

  const res = await locateSymbol(proj, {
    query: "computeThrust",
    includeBody: true,
    callers: true,
  });
  assert.equal(res.definitions.length, 1);
  assert.equal(res.definitions[0].file, "src/math.mjs");
  assert.equal(res.definitions[0].line, 1);
  assert.match(res.definitions[0].body, /return force \+ 1;/);
  assert.equal(res.callers.length, 1);
  assert.equal(res.callers[0].line, 5);

  const py = await locateSymbol(proj, {
    query: "run_sweep",
    includeBody: true,
  });
  assert.equal(py.definitions[0].kind, "def");
  assert.match(py.definitions[0].body, /return total/);

  const map = await projectMap(proj);
  assert.equal(map.files, 2);
  assert.match(map.map, /src\/math\.mjs .*computeThrust/);
  assert.match(map.map, /src\/sim\.py .*run_sweep/);

  await assert.rejects(
    () => locateSymbol(proj, { query: "x", path: "..", allowOutside: false }),
    /outside/i,
  );
});
