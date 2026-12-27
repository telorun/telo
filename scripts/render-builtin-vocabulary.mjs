#!/usr/bin/env node
// Derives the built-in vocabulary from `sdk/builtins/` into `@telorun/analyzer`'s
// source tree.
//
// The entries are canonical at `sdk/builtins/` — one JSON file per built-in
// document, and one per shared schema fragment under `fragments/` — because both
// analyzers, both kernels and the editor support read the same vocabulary, and a
// copy written as one language's code would be a second vocabulary.
//
// One field is DERIVED rather than written: `{ "$catalog": "libraries" }` becomes one
// schema property per library of the CEL function catalog, the version it may be
// named at. Every other field is copied unchanged, so the derived entry is the source
// entry with its marker resolved. The role roster — the built-in `Telo.Abstract`
// entries carrying `declarable`, a role being one that states its `entryPoint` — is
// checked here: an entry point is one of the closed set, every role states when
// it reports observed state, and a role's `dispatchTargets` maps template body keys
// to roster entries.
//
// From the same derivation it renders the ARCHIVE — the `Telo.Builtins` YAML
// stream `kernel/specs/builtin-vocabulary.md` specifies, the bytes a telo release
// publishes as `oci://ghcr.io/telorun/telo@<version>` — into
// `analyzer/nodejs/src/builtin-vocabulary/`: `builtins.yaml`, a byte copy of
// `sdk/LICENSE` beside it, and `index.ts` exporting the same bytes as
// `BUILTIN_VOCABULARY_ARCHIVE`. The archive's version is the identity
// `version-line.mjs` computes for this tree: `V+unreleased`, or exactly `V` under
// `--published`, which only `@telorun/analyzer`'s `prepack` passes. Its YAML comes from the fixed emitter below, never from a
// library, so the bytes depend on nothing installed. Beside them it writes
// `analyzer/nodejs/builtin-vocabulary-slices.json`: every name `telo builtins`
// selects with the exact text it must print, recorded as the archive is emitted —
// the expectation both CLIs' slicers are tested against.
//
// Dependency-free, so it runs wherever nothing is installed or built: the root
// `prepare`, `@telorun/analyzer`'s own `build` and `prepack`, and the CI job
// that builds the Rust CLI all run it. Every destination is gitignored; the repo
// holds one copy of each entry.
//
// Usage: node scripts/render-builtin-vocabulary.mjs [--published]

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { teloGeneration } from "./version-line.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "sdk", "builtins");
const FRAGMENT_SRC = join(SRC, "fragments");
const DEST = join(ROOT, "analyzer", "nodejs", "src", "builtin-entries");
const ARCHIVE_DEST = join(ROOT, "analyzer", "nodejs", "src", "builtin-vocabulary");
const SLICES_DEST = join(ROOT, "analyzer", "nodejs", "builtin-vocabulary-slices.json");
const SECTION_SRC = {
  valueTypes: join(ROOT, "sdk", "value-types"),
  zoneAttributes: join(ROOT, "sdk", "zone-attributes"),
  formats: join(ROOT, "sdk", "formats"),
  errorCodes: join(ROOT, "sdk", "error-codes"),
  translations: join(ROOT, "sdk", "translations"),
  browserEntries: join(ROOT, "sdk", "builtins", "browser-entries"),
};
const LICENSE_SRC = join(ROOT, "sdk", "LICENSE");
// The signature data the CEL engine registers its function catalog from.
const CATALOG_SRC = join(ROOT, "cel", "nodejs", "src", "signatures", "function-catalog.json");

const CATALOG_MARKER = "$catalog";

function fail(message) {
  throw new Error(message);
}

// A missing source directory is a packaging mistake: a build shipping no
// built-ins would register no `Telo.*` kind at all.
function assertSources() {
  for (const path of [SRC, FRAGMENT_SRC, ...Object.values(SECTION_SRC), LICENSE_SRC, CATALOG_SRC]) {
    if (!existsSync(path)) {
      fail(
        `'${path}' does not exist. The built-in vocabulary is data that ships beside the ` +
          `language halves — if this is a container or package build, its file allowlist ` +
          `has to include 'sdk/builtins', 'sdk/value-types', 'sdk/zone-attributes', ` +
          `'sdk/formats', 'sdk/error-codes', 'sdk/translations', 'sdk/LICENSE' and ` +
          `'cel/nodejs/src/signatures'.`,
      );
    }
  }
}

function readEntries(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => {
      const text = readFileSync(join(dir, file), "utf8");
      try {
        return { file, data: JSON.parse(text) };
      } catch (err) {
        fail(`${join(dir, file)} is not JSON: ${err instanceof Error ? err.message : err}`);
      }
    });
}

/** The built-in documents and fragments, held to the rules a document and a role state. */
function readDocuments() {
  const documents = readEntries(SRC);
  const fragments = readEntries(FRAGMENT_SRC);

  for (const { file, data } of documents) {
    const name = data?.metadata?.name;
    if (`${name}.json` !== file) {
      fail(`sdk/builtins/${file}: an entry is named by its metadata.name ('${name}.json').`);
    }
  }

  // The roster: built-in abstracts carrying `declarable`. Read from the entries
  // alone, never from anything a module declares. A role states its entry point.
  const roster = documents
    .map(({ data }) => data)
    .filter((data) => data.kind === "Telo.Abstract" && Object.hasOwn(data, "declarable"));
  const ENTRY_POINTS = ["invoke", "run", "start", "provide", "call", "write", "mount", "none"];
  // When a resource of a role reports observed state: every role states it.
  const OBSERVED_STATES = ["dispatch", "init", "none"];
  // The keys of a template body that name what dispatching a kind enters.
  const DISPATCH_KEYS = ["invoke", "run", "targets", "provide", "mount"];
  const ROSTER_NAMES = new Set(roster.map((data) => `Telo.${data.metadata.name}`));
  for (const data of roster) {
    const where = `sdk/builtins/${data.metadata.name}.json`;
    if (Object.hasOwn(data, "dispatchTargets")) {
      const targets = data.dispatchTargets;
      if (!Object.hasOwn(data, "entryPoint")) fail(`${where}: 'dispatchTargets' is stated only by a role, one stating 'entryPoint'.`);
      if (!targets || typeof targets !== "object" || Array.isArray(targets)) {
        fail(`${where}: 'dispatchTargets' maps template body keys to roster kinds; found ${JSON.stringify(targets)}.`);
      }
      for (const [key, kinds] of Object.entries(targets)) {
        if (!DISPATCH_KEYS.includes(key)) fail(`${where}: a 'dispatchTargets' key is one of ${DISPATCH_KEYS.join(", ")}; found '${key}'.`);
        if (
          !Array.isArray(kinds) ||
          kinds.length === 0 ||
          !kinds.every((kind) => ROSTER_NAMES.has(kind)) ||
          new Set(kinds).size !== kinds.length
        ) {
          fail(`${where}: 'dispatchTargets.${key}' is a non-empty list of distinct roster entries; found ${JSON.stringify(kinds)}.`);
        }
      }
    }
    if (!Object.hasOwn(data, "entryPoint")) continue;
    if (!ENTRY_POINTS.includes(data.entryPoint)) {
      fail(`${where}: 'entryPoint' is one of ${ENTRY_POINTS.join(", ")}; found ${JSON.stringify(data.entryPoint)}.`);
    }
    if (!OBSERVED_STATES.includes(data.observedState)) {
      fail(
        `${where}: a role states 'observedState', one of ${OBSERVED_STATES.join(", ")}; found ` +
          `${JSON.stringify(data.observedState)}.`,
      );
    }
    if (typeof data.acquiresAtInit !== "boolean") {
      fail(`${where}: a role states 'acquiresAtInit', true or false; found ${JSON.stringify(data.acquiresAtInit)}.`);
    }
  }
  return { documents, fragments };
}

/** One schema property per library of the function catalog, admitting each version that
 *  exists — every version from 1 to the newest one a function joined at. */
function derivedCatalogLibraries(where) {
  const newest = new Map();
  for (const { library } of JSON.parse(readFileSync(CATALOG_SRC, "utf8")).functions) {
    if (library) newest.set(library.name, Math.max(newest.get(library.name) ?? 0, library.version));
  }
  if (newest.size === 0) fail(`${where}: the function catalog records no library.`);
  return Object.fromEntries(
    [...newest.entries()]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([name, top]) => [name, { type: "integer", enum: Array.from({ length: top }, (_, i) => i + 1) }]),
  );
}

/** Replace every `{ "$catalog": "libraries" }` with the catalog's libraries. */
function derive(node, where) {
  if (Array.isArray(node)) return node.map((item, i) => derive(item, `${where}[${i}]`));
  if (!node || typeof node !== "object") return node;
  if (Object.hasOwn(node, CATALOG_MARKER)) {
    if (Object.keys(node).length !== 1 || node[CATALOG_MARKER] !== "libraries") {
      fail(`${where}: a '${CATALOG_MARKER}' marker stands alone and names 'libraries'.`);
    }
    return derivedCatalogLibraries(where);
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, derive(value, `${where}.${key}`)]),
  );
}

// The derived data is written as literals rather than imported as JSON modules:
// a loader's JSON interop is not one behaviour — under jiti's `interopDefault`
// (how Docusaurus loads its config) an entry with a top-level `default` key, as
// `RetryAttempts` has, comes back holding itself under `default`.
const literal = (data) => JSON.stringify(data, null, 2).replace(/\n/g, "\n  ");

/** The source of `builtin-entries/index.ts`. */
function entriesModule(documents, fragments, translations) {
  const documentTuples = documents
    .map(({ file, data }) => `  ["${file}", ${literal(derive(data, file))}],`)
    .join("\n");
  const translationTuples = Object.keys(translations)
    .sort()
    .map((lang) => `  ["${lang}", ${literal(translations[lang])}],`)
    .join("\n");
  const fragmentTuples = fragments
    .map(
      ({ file, data }) =>
        `  ["${file.slice(0, -".json".length)}", ${literal(derive(data, `fragments/${file}`))}],`,
    )
    .join("\n");

  return `// GENERATED by scripts/render-builtin-vocabulary.mjs — do not edit, and do not commit.
// Source: sdk/builtins/*.json and sdk/builtins/fragments/*.json (lexically ordered),
// with every \`$catalog\` marker derived.

/** Every built-in document, by file, in lexical order. */
export const BUILTIN_DOCUMENT_FILES: ReadonlyArray<readonly [file: string, data: unknown]> = [
${documentTuples}
];

/** Every shared schema fragment, by name, in lexical order. */
export const BUILTIN_FRAGMENT_FILES: ReadonlyArray<readonly [name: string, data: unknown]> = [
${fragmentTuples}
];

/** Every built-in translation catalog, by language, in lexical order — the
 *  archive's \`translations\` section. Source: sdk/translations/*.json. */
export const BUILTIN_TRANSLATION_FILES: ReadonlyArray<readonly [lang: string, data: unknown]> = [
${translationTuples}
];
`;
}

// ---------------------------------------------------------------------------
// The archive
// ---------------------------------------------------------------------------

/** What the root document says about the vocabulary itself. The description is
 *  hub search text, under the root CLAUDE.md's description rules. */
const ROOT_DESCRIPTION =
  "Everything a Telo manifest can use without an import, for one telo release: the " +
  "documents that declare applications, libraries, kinds, imports and needs; the lifecycle " +
  "roles a kind may take; log and trace destinations; named schema shapes, CEL " +
  "functions and ordered step sequences; public address needs; and the schema fragments, value types, zone " +
  "attributes and string formats they reference; the browser entries it ships; and the error codes the runtime raises " +
  "itself, with the text a person is shown for each and its translations.";

/**
 * The fixed YAML emitter. Block style, two-space indent, LF, no anchors, tags or
 * comments; keys in the order given. A string is written plain only when it
 * matches one conservative rule — a letter, `_` or `$`, then letters, digits and
 * `_ $ . / -`, and not a word any YAML schema reads as a boolean or null — and
 * as a JSON string otherwise, which every YAML 1.2 reader reads back as the same
 * text. An empty map or list is written `{}` / `[]`. No line is ever folded, so
 * a value is always one line and a block's extent is its indentation.
 */
const PLAIN = /^[A-Za-z_$][A-Za-z0-9_$./-]*$/;
const NOT_PLAIN = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function scalarText(value, where) {
  if (value === null) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(`${where}: ${value} has no YAML spelling.`);
    return String(value);
  }
  if (typeof value === "string") {
    return PLAIN.test(value) && !NOT_PLAIN.test(value) ? value : JSON.stringify(value);
  }
  fail(`${where}: a ${typeof value} is not JSON data.`);
}

function inlineText(value, where) {
  if (Array.isArray(value)) return "[]";
  if (isMap(value)) return "{}";
  return scalarText(value, where);
}

const nonEmpty = (value) =>
  Array.isArray(value) ? value.length > 0 : isMap(value) && Object.keys(value).length > 0;

function mappingLines(map, indent, where) {
  const pad = " ".repeat(indent);
  const lines = [];
  for (const [key, value] of Object.entries(map)) {
    const at = `${where}.${key}`;
    const head = `${pad}${scalarText(key, at)}:`;
    if (nonEmpty(value)) {
      lines.push(head, ...blockLines(value, indent + 2, at));
    } else {
      lines.push(`${head} ${inlineText(value, at)}`);
    }
  }
  return lines;
}

function sequenceLines(list, indent, where) {
  const pad = " ".repeat(indent);
  const lines = [];
  list.forEach((item, i) => {
    const at = `${where}[${i}]`;
    if (isMap(item) && nonEmpty(item)) {
      const inner = mappingLines(item, indent + 2, at);
      inner[0] = `${pad}- ${inner[0].slice(indent + 2)}`;
      lines.push(...inner);
    } else if (Array.isArray(item) && nonEmpty(item)) {
      lines.push(`${pad}-`, ...sequenceLines(item, indent + 2, at));
    } else {
      lines.push(`${pad}- ${inlineText(item, at)}`);
    }
  });
  return lines;
}

function blockLines(value, indent, where) {
  return Array.isArray(value) ? sequenceLines(value, indent, where) : mappingLines(value, indent, where);
}

const text = (lines) => `${lines.join("\n")}\n`;

/** One section of the root document: its entries keyed by name (an error
 *  code's by its `code`), lexically. Each entry is its data file verbatim. */
function readSection(section, dir, key = "name") {
  const entries = {};
  for (const { file, data } of readEntries(dir)) {
    const name = data?.[key];
    if (typeof name !== "string" || name === "") {
      fail(`${dir}/${file}: an entry of '${section}' declares no string '${key}'.`);
    }
    if (Object.hasOwn(entries, name)) fail(`${dir}/${file}: '${section}' declares '${name}' twice.`);
    if (section === "translations" && file !== `${name}.json`) {
      fail(`${dir}/${file}: a catalog is named by its lang ('${name}.json').`);
    }
    entries[name] = data;
  }
  return entries;
}

function sortedByKey(map) {
  return Object.fromEntries(Object.keys(map).sort().map((key) => [key, map[key]]));
}

function readBrowserEntries() {
  const browserEntries = readSection("browserEntries", SECTION_SRC.browserEntries, "specifier");
  for (const [specifier, entry] of Object.entries(browserEntries)) {
    const where = `sdk/builtins/browser-entries: '${specifier}'`;
    if (!/^[a-z]+-[0-9]+$/.test(entry.abi ?? "")) fail(`${where} declares no \`abi\` of the form <family>-<version>.`);
    const names = entry.exports;
    if (!Array.isArray(names) || names.length === 0 || names.some((n) => typeof n !== "string" || n === "")) {
      fail(`${where} declares no non-empty \`exports\` list of names.`);
    }
    if ([...names].sort().join("\n") !== names.join("\n") || new Set(names).size !== names.length) {
      fail(`${where}: \`exports\` is sorted and holds no name twice.`);
    }
    if (Object.keys(entry).some((key) => !["specifier", "abi", "exports"].includes(key))) {
      fail(`${where} declares a key other than specifier, abi and exports.`);
    }
  }
  return browserEntries;
}

const SECTION_CLASS = {
  $defs: "fragment",
  valueTypes: "value type",
  zoneAttributes: "zone attribute",
  formats: "format",
  errorCodes: "error code",
  translations: "translation",
  browserEntries: "browser entry",
};

/** The archive of `version`, and every selectable entry in archive order: the names that
 *  select it and the exact text `telo builtins` prints for it. */
function renderArchive({ documents, fragments, translations, version }) {
  const derivedFragments = Object.fromEntries(
    fragments.map(({ file, data }) => [file.slice(0, -".json".length), derive(data, `fragments/${file}`)]),
  );
  const sections = {
    $defs: sortedByKey(derivedFragments),
    valueTypes: sortedByKey(readSection("valueTypes", SECTION_SRC.valueTypes)),
    zoneAttributes: sortedByKey(readSection("zoneAttributes", SECTION_SRC.zoneAttributes)),
    formats: sortedByKey(readSection("formats", SECTION_SRC.formats)),
    errorCodes: sortedByKey(readSection("errorCodes", SECTION_SRC.errorCodes, "code")),
    translations: sortedByKey(translations),
    browserEntries: sortedByKey(readBrowserEntries()),
  };

  const selectable = [];
  const rootLines = mappingLines(
    {
      kind: "Telo.Builtins",
      metadata: { name: "Telo", version, description: ROOT_DESCRIPTION, license: "MIT" },
    },
    0,
    "root",
  );
  for (const [section, entries] of Object.entries(sections)) {
    const head = `${scalarText(section, "root")}:`;
    if (Object.keys(entries).length === 0) {
      rootLines.push(`${head} {}`);
      continue;
    }
    rootLines.push(head);
    for (const [name, value] of Object.entries(entries)) {
      if (!nonEmpty(value) || !isMap(value)) {
        fail(`${section}.${name}: an entry is a non-empty map, so its block is its indentation.`);
      }
      const block = mappingLines({ [name]: value }, 2, section);
      rootLines.push(...block);
      selectable.push({ class: SECTION_CLASS[section], names: [name], text: text([head, ...block]) });
    }
  }

  const documentTexts = [text(rootLines)];
  for (const { file, data } of documents) {
    const derived = derive(data, file);
    const keys = Object.keys(derived);
    if (keys[0] !== "kind" || keys[1] !== "metadata" || Object.keys(derived.metadata)[0] !== "name") {
      fail(
        `sdk/builtins/${file}: a document starts with 'kind', then 'metadata' with 'name' first — ` +
          `that prefix is how a reader of the archive finds a document's identity.`,
      );
    }
    const documentText = text(mappingLines(derived, 0, file));
    documentTexts.push(documentText);
    const name = derived.metadata.name;
    selectable.push({ class: "kind", names: [name, `Telo.${name}`], text: documentText });
  }
  const archive = documentTexts.join("---\n");

  // One name selects one entry: a name two entries answer to would make what
  // `telo builtins <name>` prints depend on lookup order.
  const owners = new Map();
  for (const entry of selectable) {
    for (const name of entry.names) {
      const other = owners.get(name);
      if (other) {
        fail(
          `the name '${name}' selects both the ${other.class} '${other.names[0]}' and the ` +
            `${entry.class} '${entry.names[0]}'. Rename one: every name of the vocabulary selects one entry.`,
        );
      }
      owners.set(name, entry);
    }
  }
  return { archive, selectable };
}

/** The module holding the archive's bytes, which a published bundle answers with its own version's
 *  (`publishedVersionPlugin`). */
export const ARCHIVE_MODULE = join(ARCHIVE_DEST, "index.ts");

/**
 * Everything the script writes, rendered from this checkout's data and written
 * nowhere: the entries module, the archive, the module exporting it and the
 * selectable slices. Throws for data the vocabulary may not hold.
 */
export function renderBuiltinVocabulary({ published = false } = {}) {
  assertSources();
  const { documents, fragments } = readDocuments();
  const translations = readSection("translations", SECTION_SRC.translations, "lang");
  const version = teloGeneration({ published }).identity;
  const { archive, selectable } = renderArchive({ documents, fragments, translations, version });
  return {
    version,
    summary: `${documents.length} documents, ${fragments.length} fragments`,
    entriesModule: entriesModule(documents, fragments, translations),
    archive,
    archiveModule: `// GENERATED by scripts/render-builtin-vocabulary.mjs — do not edit, and do not commit.

/** The built-in vocabulary this build implements, byte for byte the
 *  \`builtins.yaml\` beside this module: the \`Telo.Builtins\` archive of telo
 *  ${version}. */
export const BUILTIN_VOCABULARY_ARCHIVE: string = ${JSON.stringify(archive)};
`,
    slices: `${JSON.stringify(
      {
        $comment:
          "GENERATED by scripts/render-builtin-vocabulary.mjs from the archive it emitted: every selectable entry, the names selecting it and the exact text `telo builtins <name>` prints. Both CLIs' slicers are tested against it.",
        entries: selectable,
      },
      null,
      2,
    )}\n`,
  };
}

/** Write only what changed, so a no-op run leaves every mtime alone — the Rust
 *  CLI's build script re-runs on a change to the archive — and a change lands whole
 *  (a temporary file renamed over it), so a concurrent reader never sees half a file. */
function writeIfChanged(path, content) {
  if (existsSync(path) && readFileSync(path).equals(Buffer.from(content))) return;
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function main() {
  // A checkout holding no analyzer (an image's build context) has no archive to render.
  if (!existsSync(join(ROOT, "analyzer", "nodejs", "package.json"))) {
    console.log("render-builtin-vocabulary: this checkout holds no analyzer/nodejs; nothing to render.");
    return;
  }
  const rendered = renderBuiltinVocabulary({ published: process.argv.includes("--published") });
  // The directory is never removed: a build renders it (the analyzer's `build`) while
  // the kernel compiles against the analyzer's source, so a reader must always find it.
  mkdirSync(DEST, { recursive: true });
  writeIfChanged(join(DEST, "index.ts"), rendered.entriesModule);
  mkdirSync(ARCHIVE_DEST, { recursive: true });
  writeIfChanged(join(ARCHIVE_DEST, "builtins.yaml"), rendered.archive);
  writeIfChanged(join(ARCHIVE_DEST, "LICENSE"), readFileSync(LICENSE_SRC));
  writeIfChanged(ARCHIVE_MODULE, rendered.archiveModule);
  writeIfChanged(SLICES_DEST, rendered.slices);
  // What a former render left that this one does not write (a temporary file is another run's).
  for (const entry of readdirSync(DEST)) {
    if (entry !== "index.ts" && !entry.endsWith(".tmp")) rmSync(join(DEST, entry), { recursive: true, force: true });
  }
  console.log(
    `render-builtin-vocabulary: ${rendered.summary} → ` +
      `analyzer/nodejs/src/builtin-entries/; archive ${rendered.version} → analyzer/nodejs/src/builtin-vocabulary/`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error(`render-builtin-vocabulary: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
