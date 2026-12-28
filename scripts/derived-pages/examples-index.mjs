// `examples/INDEX.md`, rendered from `examples/`: the catalog's tracks in reading
// order, each example with its command and its tests as links, one a line.

import fs from "node:fs";
import path from "node:path";
import { parseAllDocuments } from "yaml";

import { readApplicationArguments, renderArgumentSynopsis } from "../../analyzer/nodejs/src/index.ts";
import { catalogProblems, catalogShapeProblems } from "../example-catalog.mjs";
import { byText } from "./text-order.mjs";

// The page is committed, so it runs what `main` holds; a build of a release reads its own tag.
const GITHUB_RAW_BASE = "https://raw.githubusercontent.com/telorun/telo/refs/heads/main/examples";
const STUDIO_BASE = "https://studio.telo.run";

function readExampleMetadata(absPath) {
  const raw = fs.readFileSync(absPath, "utf8");
  const docs = parseAllDocuments(raw, { logLevel: "silent" });
  for (const doc of docs) {
    const value = doc.toJS();
    if (
      value &&
      typeof value === "object" &&
      typeof value.kind === "string" &&
      (value.kind === "Telo.Application" || value.kind === "Telo.Library")
    ) {
      const metadata = value.metadata ?? {};
      const name =
        typeof metadata.name === "string" ? metadata.name : path.basename(absPath, ".yaml");
      const description =
        typeof metadata.description === "string" ? metadata.description.trim() : null;
      const { tokens: argTokens, shown } = collectArgTokens(value);
      const envBindings = [
        ...collectEnvBindings(value.variables, "variable", shown),
        ...collectEnvBindings(value.secrets, "secret", shown),
      ];
      const synopsis = value.kind === "Telo.Application" ? renderArgumentSynopsis(value) : "";
      const categories = Array.isArray(metadata.categories)
        ? metadata.categories.filter((c) => typeof c === "string")
        : [];
      return {
        file: absPath,
        name,
        description,
        envBindings,
        synopsis,
        argTokens,
        categories,
        title: name,
        tests: [],
        readme: null,
      };
    }
  }
  return null;
}

/** Walk a `variables:` or `secrets:` block on the application/library doc and
 * pull out every entry that binds to an env var. Entries with a `default:`
 * are skipped — the manifest already has a fallback, so the docs don't need
 * to ask the reader to set them. */
function collectEnvBindings(block, kind, shownAsArgument) {
  if (!block || typeof block !== "object" || Array.isArray(block)) return [];
  const out = [];
  for (const raw of Object.values(block)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    if (shownAsArgument.has(raw)) continue;
    const spec = raw;
    const envKey = typeof spec.env === "string" ? spec.env : null;
    if (!envKey) continue;
    if (spec.default !== undefined) continue;
    out.push({ envKey, value: placeholderValue(kind, envKey, spec) });
  }
  return out;
}

/**
 * The arguments to append to an example's command: every `arg:` entry that
 * declares `examples:` — which is how an author chooses what the docs
 * demonstrate. (An entry only the command line could supply needs a default, so
 * none is required to run.) A position is shown only with every position before
 * it, so the command stays one the application accepts. `shown` names the
 * entries rendered here, so the env prefix does not supply them twice.
 */
function collectArgTokens(doc) {
  if (doc.kind !== "Telo.Application") return { tokens: [], shown: new Set() };
  const specOf = (binding) => doc[binding.block][binding.name] ?? {};
  const wanted = (spec) => Array.isArray(spec.examples);

  const { bindings } = readApplicationArguments(doc);
  const positions = bindings.filter((b) => b.form === "position");
  const lastWanted = positions.map((b) => wanted(specOf(b))).lastIndexOf(true);
  const tokens = [];
  const shown = new Set();
  for (const binding of bindings) {
    const spec = specOf(binding);
    const include =
      binding.form === "position" ? binding.position <= lastWanted : wanted(spec);
    if (!include) continue;
    shown.add(spec);
    const values = exampleValues(binding, spec);
    if (binding.form === "position") {
      tokens.push(...values);
    } else if (binding.valueType === "boolean") {
      tokens.push(values[0] === "false" ? `--no-${binding.flag}` : `--${binding.flag}`);
    } else {
      for (const value of values) tokens.push(`--${binding.flag}`, value);
    }
  }
  return { tokens: tokens.map(argQuote), shown };
}

/** The value(s) one binding shows: its `examples[0]` (every element, for an
 *  array), else the same placeholder an env binding would get. */
function exampleValues(binding, spec) {
  const example = Array.isArray(spec.examples) ? spec.examples[0] : undefined;
  const scalar = (v) =>
    typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  if (Array.isArray(example) && binding.repeated) return example.filter(scalar).map(String);
  if (scalar(example)) return [String(example)];
  const key = binding.block === "ports" ? "PORT" : binding.name.toUpperCase();
  const type = binding.block === "ports" ? "integer" : binding.valueType;
  return [placeholderValue("variable", key, { ...spec, type, examples: undefined })];
}

/** A token that needs no quoting stays bare, so the command reads the way a
 *  person would type it. */
function argQuote(value) {
  return /^[A-Za-z0-9._/:@%+=,-]+$/.test(value) ? value : shellQuote(value);
}

/** Pick a placeholder value for an env-bound variable/secret. Order of
 * preference: schema `examples[0]` → type-based defaults → string heuristics
 * keyed off the env name so common shapes (URLs, ports, API keys) render
 * sensibly. Secrets get clearly-fake values so the docs never imply a real
 * credential. */
function placeholderValue(kind, envKey, spec) {
  const examples = Array.isArray(spec.examples) ? spec.examples : null;
  if (examples && examples.length > 0) {
    const first = examples[0];
    if (typeof first === "string" || typeof first === "number" || typeof first === "boolean") {
      return String(first);
    }
  }
  const type = typeof spec.type === "string" ? spec.type : "string";
  if (type === "integer") return "42";
  if (type === "number") return "3.14";
  if (type === "boolean") return "true";
  if (type === "object") return "{}";
  if (type === "array") return "[]";
  const key = envKey.toUpperCase();
  if (kind === "secret") {
    if (key.includes("OPENAI")) return "sk-your-openai-key";
    if (key.includes("STRIPE")) return "sk_test_your_stripe_key";
    return "your-secret-value";
  }
  if (key.includes("URL")) return "https://api.example.com";
  if (key.includes("HOST")) return "localhost";
  if (key.includes("PORT")) return "8080";
  if (key.endsWith("_KEY") || key.endsWith("_TOKEN") || key.endsWith("_ID")) {
    return "your-" + envKey.toLowerCase().replace(/_/g, "-") + "-value";
  }
  return "example-value";
}

/** Numeric and boolean literals can be left bare in `KEY=val cmd` form;
 * everything else gets single-quoted so values containing spaces, URLs with
 * `&`, JSON literals like `{}`/`[]`, etc. survive the shell unchanged. */
function shellQuote(value) {
  if (/^-?\d+(\.\d+)?$/.test(value) || value === "true" || value === "false") return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatEnvPrefix(bindings) {
  if (bindings.length === 0) return "";
  return bindings.map((b) => `${b.envKey}=${shellQuote(b.value)}`).join(" ") + " ";
}

/** Flat scan: every `*.yaml` directly inside `dir` (an example's `tests/`). */
function scanDirectory(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const name of fs.readdirSync(dir).sort(byText)) {
    if (!name.endsWith(".yaml")) continue;
    const abs = path.join(dir, name);
    const entry = readExampleMetadata(abs);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** The example directories: every immediate subdirectory holding a `telo.yaml`. */
function exampleDirectoryNames(root) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .sort(byText)
    .filter(
      (name) =>
        fs.statSync(path.join(root, name)).isDirectory() &&
        fs.existsSync(path.join(root, name, "telo.yaml")),
    );
}

/** The first `# ` heading outside a fence. */
function readmeTitle(readme) {
  let fence = false;
  for (const line of fs.readFileSync(readme, "utf8").split("\n")) {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) fence = !fence;
    else if (!fence) {
      const match = /^# +(.+?)\s*$/.exec(line);
      if (match) return match[1];
    }
  }
  return null;
}

function readExample(root, name) {
  const dir = path.join(root, name);
  const entry = readExampleMetadata(path.join(dir, "telo.yaml"));
  if (!entry) {
    throw new Error(`examples/${name}/telo.yaml holds no Telo.Application or Telo.Library`);
  }
  entry.tests = scanDirectory(path.join(dir, "tests"));
  const readme = path.join(dir, "README.md");
  if (fs.existsSync(readme)) {
    entry.readme = readme;
    entry.title = readmeTitle(readme) ?? entry.title;
  }
  return entry;
}

/**
 * A description is CommonMark, where an indented block cannot interrupt a
 * paragraph — so the `Run, then:` + indented command a manifest description
 * carries would render as one run-on paragraph. Each such block becomes a
 * fenced one; indented continuation lines of a list item are left alone.
 */
function fenceIndentedBlocks(text) {
  const lines = text.split("\n");
  const out = [];
  const indented = (line) => line !== undefined && /^ {4}/.test(line);
  let inList = false;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (indented(line) && !inList) {
      const block = [];
      while (
        i < lines.length &&
        (indented(lines[i]) || (lines[i].trim() === "" && indented(lines[i + 1])))
      ) {
        block.push(lines[i].slice(4));
        i++;
      }
      if (out.length > 0 && out[out.length - 1].trim() !== "") out.push("");
      out.push("```sh", ...block, "```");
      if (i < lines.length && lines[i].trim() !== "") out.push("");
      continue;
    }
    if (line.trim() === "") inList = false;
    else if (/^\s*([-*+·]|\d+[.)])\s/.test(line)) inList = true;
    else if (!/^\s/.test(line)) inList = false;
    out.push(line);
    i++;
  }
  return out.join("\n");
}

function firstParagraph(text) {
  return text.split(/\n\s*\n/)[0];
}

function renderCommand(entry, rel, sourceUrl) {
  const lines = [`\`\`\`sh title="${rel}"`];
  if (entry.synopsis) lines.push(`# telo <url> ${entry.synopsis}`);
  const args = entry.argTokens.length > 0 ? ` ${entry.argTokens.join(" ")}` : "";
  lines.push(`${formatEnvPrefix(entry.envBindings)}telo ${sourceUrl}${args}`);
  lines.push(`\`\`\``);
  return lines;
}

/** The path of a file beneath `examples/`, as the index links to it. */
function relativeToExamples(examplesRoot, file) {
  return path.relative(examplesRoot, file).replace(/\\/g, "/");
}

function renderTests(tests, examplesRoot) {
  const lines = ["**Tests** — each test is an application of its own:", ""];
  for (const test of tests) {
    const rel = relativeToExamples(examplesRoot, test.file);
    const summary = test.description
      ? ` — ${firstParagraph(test.description).replace(/\s+/g, " ")}`
      : "";
    lines.push(`- [${test.name}](./${rel})${summary}`);
  }
  lines.push("");
  return lines;
}

function renderEntry(entry, examplesRoot) {
  const rel = relativeToExamples(examplesRoot, entry.file);
  const sourceUrl = `${GITHUB_RAW_BASE}/${rel}`;
  const studioUrl = `${STUDIO_BASE}/?open=${encodeURIComponent(sourceUrl)}`;
  const lines = [`### ${entry.title}`, ""];
  if (entry.categories.length > 0) {
    lines.push(`Labels: ${entry.categories.map((c) => `\`${c}\``).join(" · ")}`, "");
  }
  if (entry.description) {
    lines.push(fenceIndentedBlocks(firstParagraph(entry.description)), "");
  }
  lines.push(...renderCommand(entry, rel, sourceUrl));
  const links = [`[Open in Telo Studio →](${studioUrl})`, `[View \`${rel}\` on GitHub →](./${rel})`];
  if (entry.readme) {
    links.push(`[Read the walkthrough →](./${relativeToExamples(examplesRoot, entry.readme)})`);
  }
  lines.push("", links.join(" · "), "");
  if (entry.tests.length > 0) lines.push(...renderTests(entry.tests, examplesRoot));
  return lines.join("\n");
}

export function renderExamplesIndex(examplesRoot) {
  const catalog = JSON.parse(fs.readFileSync(path.join(examplesRoot, "examples.json"), "utf8"));
  const shape = catalogShapeProblems(catalog);
  const problems =
    shape.length > 0
      ? shape
      : catalogProblems({ catalog, directories: exampleDirectoryNames(examplesRoot) });
  if (problems.length > 0) {
    throw new Error(`examples/examples.json disagrees with the examples:\n  ${problems.join("\n  ")}`);
  }

  const sections = [
    "---",
    "slug: /examples",
    "---",
    "",
    "# Examples",
    "",
    "Runnable Telo applications, grouped into tracks. Start with the first track and",
    "read on in order. To run an example, install [`@telorun/cli`](../cli/README.md),",
    "and run `telo <file-url>` to execute it. Most examples carry their own tests,",
    "linked beneath the example.",
    "",
  ];

  for (const track of catalog.tracks) {
    sections.push(`## ${track.title}`, "", track.description, "");
    for (const name of track.examples) {
      sections.push(renderEntry(readExample(examplesRoot, name), examplesRoot));
    }
  }

  return sections.join("\n").replace(/\n+$/, "\n");
}
