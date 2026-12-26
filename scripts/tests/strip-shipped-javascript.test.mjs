// What a build leaves for V8 to load, and what it leaves for people to read.
// Run: node --test scripts/tests/strip-shipped-javascript.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "strip-shipped-javascript.mjs");
const strip = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

it("strips every .js file, keeps a notice beside its file, and changes nothing a second time", () => {
  const dir = mkdtempSync(join(tmpdir(), "strip-shipped-"));
  mkdirSync(join(dir, "nested"));
  writeFileSync(join(dir, "a.js"), "/*! © Acme */\n// why\nexport const a = '—';\n");
  writeFileSync(join(dir, "nested/b.js"), "export const b = 1; /* — */\n");
  writeFileSync(join(dir, "a.d.ts"), "/** — */\nexport declare const a: string;\n");
  const read = () => Object.fromEntries(
    readdirSync(dir, { recursive: true }).filter((file) => file !== "nested").map((file) => [file, readFileSync(join(dir, file), "utf8")]),
  );

  for (let run = 0; run < 2; run++) {
    assert.equal(strip(dir).status, 0);
    assert.deepEqual(read(), {
      "a.js": "\n\nexport const a = '\\u2014';\n",
      "a.js.LEGAL.txt": "/*! © Acme */\n",
      "a.d.ts": "/** — */\nexport declare const a: string;\n",
      [join("nested", "b.js")]: "export const b = 1;\n",
    });
  }
});

it("fails on a directory nothing was built into, and names a file it cannot read", () => {
  const dir = mkdtempSync(join(tmpdir(), "strip-shipped-"));
  assert.equal(strip(dir).status, 1);
  writeFileSync(join(dir, "broken.js"), "let = ;");
  const broken = strip(dir);
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /broken\.js: .*1:/);
});
