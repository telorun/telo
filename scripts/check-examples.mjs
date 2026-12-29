#!/usr/bin/env node
// Holds every example under `examples/` to the rules in `examples/CLAUDE.md`, and
// the starters to the ones named for them:
//
//   1  catalog       a directory holding a `telo.yaml` is listed in `examples/examples.json`
//                    exactly once, and every listed name is such a directory
//   2  readme        one H1, then exactly the five H2s in their order
//   3  try-this      every "Try this" item links a test under the example's `tests/`; the
//                    example has a test outside `tests/live/`
//   4  deprecated    `telo check` reports no `DEPRECATED_*` diagnostic and applies no migration
//                    (core entries' codes from `analyzer/migrations/`, libraries' from `migrations:`)
//   5  test-ports    a test (`tests/**`) of an example or starter names no port: an `App.Instance`
//                    `ports:` entry other than `0`, or a `url` / `baseUrl` with a loopback host:port
//   6  run-command   a README runs an example at its `stable` URL, or from a checkout its "Run it"
//                    clones; the file exists
//   7  purpose       a listed example's root manifest declares `metadata.purpose: example`; a
//                    starter listed in `starters/starters.json` declares `purpose: starter`
//   8  category      a `starters.json` `category` agrees with its root kind (`app` for
//                    `Telo.Application`, `library` for `Telo.Library`)
//   0  argument      a named argument is not an example directory
//
// Usage: node scripts/check-examples.mjs [<example> ...]   (exit 1 on any finding)
// Names narrow rules 2-7 to those examples (starters are then not read); rule 1 always
// reads the whole directory.
// Env: TELO_CLI overrides the command running the CLI (see release-imports.mjs).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { LineCounter, isMap, isScalar, parseAllDocuments, visit } from "yaml";

import { catalogOrder, catalogProblems, catalogShapeProblems } from "./example-catalog.mjs";
import { resolveCli } from "./release-imports.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const README_SECTIONS = ["What you'll see", "Run it", "Try this", "How it works", "Change it"];

/** Directory names under `examples` holding a `telo.yaml`. */
export function exampleDirectories(examples) {
  return readdirSync(examples)
    .sort()
    .filter((name) => statSync(join(examples, name)).isDirectory() && existsSync(join(examples, name, "telo.yaml")));
}

const CATEGORY_KINDS = { app: "Telo.Application", library: "Telo.Library" };

/** The module document of a manifest, as data; undefined when it holds none. */
function moduleDocument(file) {
  for (const doc of parseAllDocuments(readFileSync(file, "utf8"), { logLevel: "silent" })) {
    const value = doc.toJS();
    if (Object.values(CATEGORY_KINDS).includes(value?.kind)) return value;
  }
  return undefined;
}

/** Rule 7: what a catalogued module's `metadata.purpose` must say. */
function purposeProblems(module, purpose) {
  const declared = module?.metadata?.purpose;
  if (declared === purpose) return [];
  const found = declared === undefined ? "none" : JSON.stringify(declared);
  return [`telo.yaml must declare \`metadata.purpose: ${purpose}\`, found ${found}`];
}

/** Rules 7 and 8 over `starters/starters.json`: `[{ starter, rule, message }]`. */
export function starterProblems({ starters }) {
  const catalogFile = join(starters, "starters.json");
  if (!existsSync(catalogFile)) return [{ starter: "starters.json", rule: 7, message: "the catalog is missing" }];
  const listed = JSON.parse(readFileSync(catalogFile, "utf8")).starters;
  if (!Array.isArray(listed)) {
    return [{ starter: "starters.json", rule: 7, message: "starters.json must be an object with a `starters` list" }];
  }
  const found = [];
  for (const { id, category, path } of listed) {
    const add = (rule, message) => found.push({ starter: id, rule, message });
    const manifest = typeof path === "string" ? join(starters, ...path.split("/")) : undefined;
    if (manifest === undefined || !existsSync(manifest)) {
      add(7, `starters.json lists ${path}, which does not exist`);
      continue;
    }
    const module = moduleDocument(manifest);
    for (const message of purposeProblems(module, "starter")) add(7, message);
    const kind = Object.hasOwn(CATEGORY_KINDS, category) ? CATEGORY_KINDS[category] : undefined;
    if (kind === undefined) {
      add(8, `starters.json category must be "app" or "library", found ${JSON.stringify(category)}`);
    } else if (module?.kind !== kind) {
      add(8, `starters.json category "${category}" needs a ${kind} root, found ${module?.kind ?? "no module document"}`);
    }
  }
  return found;
}

/** Markdown lines outside fenced code, with their 1-based numbers. */
function proseLines(text) {
  const out = [];
  let fence = null;
  text.split("\n").forEach((line, index) => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (fence === null) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      return;
    }
    if (fence === null) out.push({ line: index + 1, text: line });
  });
  return out;
}

/** Rule 2: the README's headings. */
export function readmeProblems(text) {
  const lines = proseLines(text);
  const h1 = lines.filter((l) => /^# +\S/.test(l.text));
  const h2 = lines.filter((l) => /^## +\S/.test(l.text)).map((l) => l.text.replace(/^## +/, "").trim());
  const problems = [];
  if (h1.length !== 1) problems.push(`README needs exactly one H1, found ${h1.length}`);
  if (h2.join("\n") !== README_SECTIONS.join("\n")) {
    problems.push(`README H2s must be exactly ${README_SECTIONS.map((s) => `"${s}"`).join(", ")} in order, found ${h2.length === 0 ? "none" : h2.map((s) => `"${s}"`).join(", ")}`);
  }
  return problems;
}

/** The numbered items of the "Try this" section, each with its text. */
function tryThisItems(text) {
  const items = [];
  let inSection = false;
  for (const { text: line } of proseLines(text)) {
    if (/^## +/.test(line)) {
      inSection = line.replace(/^## +/, "").trim() === "Try this";
      continue;
    }
    if (!inSection) continue;
    if (/^\d+[.)]\s/.test(line)) items.push(line);
    else if (items.length > 0) items[items.length - 1] += `\n${line}`;
  }
  return items;
}

/** Link destinations in a text: inline `](dest)` and `<a href>`. */
function destinations(text) {
  const found = [];
  for (const m of text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) found.push(m[1]);
  for (const m of text.matchAll(/href\s*=\s*"([^"]+)"/g)) found.push(m[1]);
  return found;
}

/** Test files of an example: `tests/**.yaml`, fixtures aside. */
function testFiles(dir) {
  const tests = join(dir, "tests");
  if (!existsSync(tests)) return [];
  const found = [];
  const walk = (current, rel) => {
    for (const name of readdirSync(current).sort()) {
      const abs = join(current, name);
      if (statSync(abs).isDirectory()) {
        if (name !== "__fixtures__") walk(abs, `${rel}${name}/`);
      } else if (name.endsWith(".yaml")) found.push(`${rel}${name}`);
    }
  };
  walk(tests, "");
  return found;
}

/** Rule 3: "Try this" is pinned by tests, and the normal suite covers the example. */
export function tryThisProblems({ dir, readme }) {
  const problems = [];
  const items = tryThisItems(readme);
  if (items.length === 0) problems.push(`"Try this" has no numbered steps`);
  items.forEach((item, index) => {
    const step = `"Try this" step ${index + 1}`;
    const links = destinations(item)
      .map((dest) => dest.replace(/[?#].*$/, ""))
      .filter((dest) => dest !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(dest))
      .map((dest) => ({ dest, rel: posix.normalize(dest) }))
      .filter(({ rel }) => rel.startsWith("tests/"));
    if (links.length === 0) {
      problems.push(`${step} links no file under tests/`);
      return;
    }
    for (const { dest, rel } of links) {
      if (!existsSync(join(dir, ...rel.split("/"))) || statSync(join(dir, ...rel.split("/"))).isDirectory()) {
        problems.push(`${step} links ${dest}, which does not exist`);
      }
    }
  });
  if (!testFiles(dir).some((file) => !file.startsWith("live/"))) {
    problems.push("no test outside tests/live/ — the normal suite would not cover this example");
  }
  return problems;
}

const STABLE_EXAMPLES = "https://raw.githubusercontent.com/telorun/telo/stable/examples/";
const CLONES_STABLE = /^git clone\b.*\s--branch stable\s/m;

/** Rule 6: every command a README gives runs with the released telo, on a file that exists. */
export function runCommandProblems({ examples, readme }) {
  const cloned = CLONES_STABLE.test(readme);
  const problems = [];
  for (const [command, target] of readme.matchAll(/(?<!pnpm run )\btelo (?:run|check|package) ([^-\s`][^\s`]*)/g)) {
    const local = target.startsWith("./examples/");
    const prefix = local ? "./examples/" : STABLE_EXAMPLES;
    if (!target.startsWith(prefix) || (local && !cloned)) {
      problems.push(`\`${command}\` runs neither a ${STABLE_EXAMPLES}<path> URL nor a file of a checkout "Run it" clones with --branch stable`);
    } else {
      const file = join(examples, ...target.slice(prefix.length).split("/"));
      const runs = existsSync(file) && (local && statSync(file).isDirectory() ? existsSync(join(file, "telo.yaml")) : statSync(file).isFile());
      if (!runs) problems.push(`\`${command}\` names a file that does not exist`);
    }
  }
  return problems;
}

const LOOPBACK_ADDRESS = /\b(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):\d+/;

/** Rule 5: the findings of one test manifest, each `{ line, message }`. */
export function testPortProblems(text) {
  const found = [];
  const lineCounter = new LineCounter();
  for (const doc of parseAllDocuments(text, { lineCounter, logLevel: "silent" })) {
    const lineOf = (node) => lineCounter.linePos(node.range[0]).line;
    visit(doc, {
      Map(_, map) {
        if (map.get("kind") !== "App.Instance") return;
        const ports = map.get("ports", true);
        if (!isMap(ports)) return;
        for (const pair of ports.items) {
          if (isScalar(pair.value) && typeof pair.value.value === "number" && pair.value.value !== 0) {
            found.push({
              line: lineOf(pair.value),
              message: `App.Instance ports.${pair.key.value} is ${pair.value.value} — supply 0 and read resources.<instance>.status.ports.${pair.key.value} where the test needs the number`,
            });
          }
        }
      },
      Pair(_, pair) {
        if (!isScalar(pair.key) || !["url", "baseUrl"].includes(pair.key.value)) return;
        if (isScalar(pair.value) && typeof pair.value.value === "string" && LOOPBACK_ADDRESS.test(pair.value.value)) {
          found.push({
            line: lineOf(pair.value),
            message: `${pair.key.value} names a literal port (${pair.value.value.match(LOOPBACK_ADDRESS)[0]}) — build it with !interpolate from resources.<instance>.status.ports.<name> or a root port declared \`default: 0\``,
          });
        }
      },
    });
  }
  return found;
}

/** Rule 5 over every manifest under a `tests/` directory of `dir`: `[{ file, line, message }]`, file relative to `dir`. */
export function testPortProblemsUnder(dir) {
  const found = [];
  const walk = (current, rel, inTests) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(join(current, entry.name), `${rel}${entry.name}/`, inTests || entry.name === "tests");
      } else if (inTests && entry.name.endsWith(".yaml")) {
        for (const finding of testPortProblems(readFileSync(join(current, entry.name), "utf8"))) {
          found.push({ file: `${rel}${entry.name}`, ...finding });
        }
      }
    }
  };
  if (existsSync(dir)) walk(dir, "", false);
  return found;
}

/** Core migration codes: the diagnostic an applied migration reports carries its entry's code. */
export function coreMigrationCodes(root = ROOT) {
  const dir = join(root, "analyzer", "migrations");
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")).code)
      .filter((code) => typeof code === "string"),
  );
}

/** Library migration codes: the keys of the `migrations:` map of every `Telo.Library` under `modules/`. */
export function libraryMigrationCodes(root = ROOT) {
  const codes = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!["node_modules", "tests", "__fixtures__", "dist"].includes(entry.name)) walk(join(dir, entry.name));
      } else if (entry.name === "telo.yaml") {
        const text = readFileSync(join(dir, entry.name), "utf8");
        if (!/^migrations:/m.test(text)) continue;
        for (const doc of parseAllDocuments(text)) {
          const value = doc.toJS();
          if (value?.kind !== "Telo.Library" || typeof value.migrations !== "object" || value.migrations === null) continue;
          for (const code of Object.keys(value.migrations)) codes.add(code);
        }
      }
    }
  };
  if (existsSync(join(root, "modules"))) walk(join(root, "modules"));
  return codes;
}

/** Every code an applied migration reports: the core entries' and the libraries'. */
export function migrationCodes(root = ROOT) {
  return new Set([...coreMigrationCodes(root), ...libraryMigrationCodes(root)]);
}

/** Rule 4: the diagnostics of `telo check -o json` that name a deprecated or migrated spelling. */
export function deprecationProblems(diagnostics, migrationCodes) {
  return diagnostics
    .filter((d) => typeof d.code === "string" && (d.code.startsWith("DEPRECATED_") || migrationCodes.has(d.code)))
    .map((d) => `${d.code} at ${d.file}:${d.line} — ${String(d.message).split("\n")[0]}`);
}

/** `telo check <manifest...> -o json`'s diagnostics, the CLI's machine surface. */
export function lintWithCli(manifests) {
  const cli = resolveCli();
  const run = spawnSync(cli.command, [...cli.prefix, "check", ...manifests, "-o", "json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  let result;
  try {
    result = JSON.parse(run.stdout);
  } catch {
    throw new Error(`telo check printed no JSON (exit ${run.status}): ${run.stderr || run.stdout}`);
  }
  return result.diagnostics ?? [];
}

/**
 * Every finding: `{ example, rule, message }`.
 * @param {{ examples: string, only?: string[], lint?: (manifests: string[]) => object[], migrationCodes?: Set<string> }} args
 */
export function examplesProblems({ examples, only = [], lint = lintWithCli, migrationCodes: codes = migrationCodes() }) {
  const found = [];
  const add = (example, rule, message) => found.push({ example, rule, message });

  const directories = exampleDirectories(examples);
  for (const name of only.filter((n) => !directories.includes(n))) {
    add(name, 0, "not an example directory (no examples/" + name + "/telo.yaml)");
  }
  const catalogFile = join(examples, "examples.json");
  const listed = new Set();
  if (!existsSync(catalogFile)) {
    add("examples.json", 1, "the catalog is missing");
  } else {
    const catalog = JSON.parse(readFileSync(catalogFile, "utf8"));
    const shape = catalogShapeProblems(catalog);
    for (const message of shape.length > 0 ? shape : catalogProblems({ catalog, directories })) {
      add("examples.json", 1, message);
    }
    if (shape.length === 0) for (const name of catalogOrder(catalog)) listed.add(name);
  }

  const selected = directories.filter((n) => only.length === 0 || only.includes(n));
  // One invocation shares a session, so the whole set is checked in the time of a few.
  const diagnostics = selected.length > 0 ? lint(selected.map((name) => join(examples, name, "telo.yaml"))) : [];
  const own = (name) => (d) => resolve(ROOT, String(d.file)).startsWith(join(examples, name) + sep);

  for (const name of selected) {
    const dir = join(examples, name);
    const readmeFile = join(dir, "README.md");
    if (!existsSync(readmeFile)) {
      add(name, 2, "no README.md");
      add(name, 3, "no README.md, so no \"Try this\" steps");
    } else {
      const readme = readFileSync(readmeFile, "utf8");
      for (const message of readmeProblems(readme)) add(name, 2, message);
      for (const message of tryThisProblems({ dir, readme })) add(name, 3, message);
      for (const message of runCommandProblems({ examples, readme })) add(name, 6, message);
    }
    for (const message of deprecationProblems(diagnostics.filter(own(name)), codes)) add(name, 4, message);
    for (const { file, line, message } of testPortProblemsUnder(dir)) add(name, 5, `${file}:${line} ${message}`);
    if (listed.has(name)) {
      for (const message of purposeProblems(moduleDocument(join(dir, "telo.yaml")), "example")) add(name, 7, message);
    }
  }
  return found;
}

function main() {
  const only = process.argv.slice(2);
  const examples = join(ROOT, "examples");
  const found = examplesProblems({ examples, only });
  for (const { example, rule, message } of found) console.log(`examples/${example}  rule ${rule}  ${message}`);
  const starters = only.length === 0 ? testPortProblemsUnder(join(ROOT, "starters")) : [];
  for (const { file, line, message } of starters) console.log(`starters/${file}  rule 5  line ${line} ${message}`);
  found.push(...starters);
  const catalogued = only.length === 0 ? starterProblems({ starters: join(ROOT, "starters") }) : [];
  for (const { starter, rule, message } of catalogued) console.log(`starters/${starter}  rule ${rule}  ${message}`);
  found.push(...catalogued);
  if (found.length > 0) {
    console.log(`${found.length} finding${found.length === 1 ? "" : "s"}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
