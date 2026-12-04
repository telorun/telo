import {
  readApplicationArguments,
  renderArgumentSynopsis,
  type ArgBinding,
} from "@telorun/analyzer";
import fs from "node:fs";
import path from "node:path";
import { parseAllDocuments } from "yaml";

import {
  catalogProblems,
  catalogShapeProblems,
  type Catalog,
} from "../../scripts/example-catalog.mjs";

// Links point at the tag being built (TELO_SITE_TAG, see docusaurus.config.ts).
const SITE_TAG = process.env.TELO_SITE_TAG || "main";
const GITHUB_RAW_BASE = `https://raw.githubusercontent.com/telorun/telo/${
  process.env.TELO_SITE_TAG ? `refs/tags/${SITE_TAG}` : "refs/heads/main"
}/examples`;
const GITHUB_BLOB_BASE = `https://github.com/telorun/telo/blob/${SITE_TAG}/examples`;
const STUDIO_BASE = "https://studio.telo.run";

interface EnvBinding {
  envKey: string;
  value: string;
}

interface ExampleEntry {
  file: string;
  name: string;
  description: string | null;
  /** Env keys bound by required `variables:` / `secrets:` on the application
   * doc, with synthesized placeholder values. Rendered as a `KEY=val …`
   * prefix on the `telo <url>` line so the docs show a runnable command. */
  envBindings: EnvBinding[];
  /** Every command-line argument the application accepts, in the notation its
   *  `--help` prints — rendered as a comment above the command. */
  synopsis: string;
  /** Arguments appended to the `telo <url>` line: every `arg:` entry that
   *  declares `examples:`. */
  argTokens: string[];
  /** `metadata.categories`, shown as the example's labels. */
  categories: string[];
  /** The README's H1, else `metadata.name` while the example has no README. */
  title: string;
  /** The example's own `tests/*.yaml`, each an application of its own. */
  tests: ExampleEntry[];
  /** `README.md` beside the entry point, when the example has a walkthrough. */
  readme: string | null;
}

function readExampleMetadata(absPath: string): ExampleEntry | null {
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
        ? metadata.categories.filter((c: unknown): c is string => typeof c === "string")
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

type BindingKind = "variable" | "secret";

/** Walk a `variables:` or `secrets:` block on the application/library doc and
 * pull out every entry that binds to an env var. Entries with a `default:`
 * are skipped — the manifest already has a fallback, so the docs don't need
 * to ask the reader to set them. */
function collectEnvBindings(
  block: unknown,
  kind: BindingKind,
  shownAsArgument: ReadonlySet<unknown>,
): EnvBinding[] {
  if (!block || typeof block !== "object" || Array.isArray(block)) return [];
  const out: EnvBinding[] = [];
  for (const raw of Object.values(block as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    if (shownAsArgument.has(raw)) continue;
    const spec = raw as Record<string, unknown>;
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
function collectArgTokens(doc: Record<string, unknown>): {
  tokens: string[];
  shown: Set<unknown>;
} {
  if (doc.kind !== "Telo.Application") return { tokens: [], shown: new Set() };
  const specOf = (binding: ArgBinding) =>
    ((doc[binding.block] as Record<string, Record<string, unknown>>)[binding.name] ?? {});
  const wanted = (spec: Record<string, unknown>) => Array.isArray(spec.examples);

  const { bindings } = readApplicationArguments(doc);
  const positions = bindings.filter((b) => b.form === "position");
  const lastWanted = positions.map((b) => wanted(specOf(b))).lastIndexOf(true);
  const tokens: string[] = [];
  const shown = new Set<unknown>();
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
function exampleValues(binding: ArgBinding, spec: Record<string, unknown>): string[] {
  const example = Array.isArray(spec.examples) ? spec.examples[0] : undefined;
  const scalar = (v: unknown) =>
    typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  if (Array.isArray(example) && binding.repeated) return example.filter(scalar).map(String);
  if (scalar(example)) return [String(example)];
  const key = binding.block === "ports" ? "PORT" : binding.name.toUpperCase();
  const type = binding.block === "ports" ? "integer" : binding.valueType;
  return [placeholderValue("variable", key, { ...spec, type, examples: undefined })];
}

/** A token that needs no quoting stays bare, so the command reads the way a
 *  person would type it. */
function argQuote(value: string): string {
  return /^[A-Za-z0-9._/:@%+=,-]+$/.test(value) ? value : shellQuote(value);
}

/** Pick a placeholder value for an env-bound variable/secret. Order of
 * preference: schema `examples[0]` → type-based defaults → string heuristics
 * keyed off the env name so common shapes (URLs, ports, API keys) render
 * sensibly. Secrets get clearly-fake values so the docs never imply a real
 * credential. */
function placeholderValue(
  kind: BindingKind,
  envKey: string,
  spec: Record<string, unknown>,
): string {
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
function shellQuote(value: string): string {
  if (/^-?\d+(\.\d+)?$/.test(value) || value === "true" || value === "false") return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatEnvPrefix(bindings: ReadonlyArray<EnvBinding>): string {
  if (bindings.length === 0) return "";
  return bindings.map((b) => `${b.envKey}=${shellQuote(b.value)}`).join(" ") + " ";
}

/** Flat scan: every `*.yaml` directly inside `dir` (an example's `tests/`). */
function scanDirectory(dir: string): ExampleEntry[] {
  if (!fs.existsSync(dir)) return [];
  const entries: ExampleEntry[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const abs = path.join(dir, name);
    const entry = readExampleMetadata(abs);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** The example directories: every immediate subdirectory holding a `telo.yaml`. */
function exampleDirectoryNames(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .sort()
    .filter(
      (name) =>
        fs.statSync(path.join(root, name)).isDirectory() &&
        fs.existsSync(path.join(root, name, "telo.yaml")),
    );
}

/** The first `# ` heading outside a fence. */
function readmeTitle(readme: string): string | null {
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

function readExample(root: string, name: string): ExampleEntry {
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
function fenceIndentedBlocks(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  const indented = (line: string | undefined) => line !== undefined && /^ {4}/.test(line);
  let inList = false;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (indented(line) && !inList) {
      const block: string[] = [];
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

function firstParagraph(text: string): string {
  return text.split(/\n\s*\n/)[0];
}

/** A fence longer than any backtick run in `text`, so the text cannot close it. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

function renderCommand(entry: ExampleEntry, rel: string, sourceUrl: string): string[] {
  const lines = [`\`\`\`sh title="${rel}"`];
  if (entry.synopsis) lines.push(`# telo <url> ${entry.synopsis}`);
  const args = entry.argTokens.length > 0 ? ` ${entry.argTokens.join(" ")}` : "";
  lines.push(`${formatEnvPrefix(entry.envBindings)}telo ${sourceUrl}${args}`);
  lines.push(`\`\`\``);
  return lines;
}

function renderTests(tests: ReadonlyArray<ExampleEntry>, examplesRoot: string): string[] {
  const lines = [
    "**Tests** — each test is an application of its own, runnable by URL like the example:",
    "",
  ];
  for (const test of tests) {
    const rel = path.relative(examplesRoot, test.file).replace(/\\/g, "/");
    const summary = test.description
      ? ` — ${fenceIndentedBlocks(firstParagraph(test.description))}`
      : "";
    lines.push(`**[${test.name}](${GITHUB_BLOB_BASE}/${rel})**${summary}`, "");
    lines.push(...renderCommand(test, rel, `${GITHUB_RAW_BASE}/${rel}`), "");
    const source = fs.readFileSync(test.file, "utf8").replace(/\n+$/, "");
    const fence = fenceFor(source);
    lines.push(
      "<details>",
      `<summary>Show <code>${path.basename(rel)}</code></summary>`,
      "",
      `${fence}yaml`,
      source,
      fence,
      "",
      "</details>",
      "",
    );
  }
  return lines;
}

function renderEntry(entry: ExampleEntry, examplesRoot: string): string {
  const rel = path.relative(examplesRoot, entry.file).replace(/\\/g, "/");
  const sourceUrl = `${GITHUB_RAW_BASE}/${rel}`;
  const blobUrl = `${GITHUB_BLOB_BASE}/${rel}`;
  const studioUrl = `${STUDIO_BASE}/?open=${encodeURIComponent(sourceUrl)}`;
  const lines = [`### ${entry.title}`, ""];
  if (entry.categories.length > 0) {
    lines.push(`Labels: ${entry.categories.map((c) => `\`${c}\``).join(" · ")}`, "");
  }
  if (entry.description) {
    lines.push(fenceIndentedBlocks(firstParagraph(entry.description)), "");
  }
  lines.push(...renderCommand(entry, rel, sourceUrl));
  const links = [
    `[Open in Telo Studio →](${studioUrl})`,
    `[View \`${rel}\` on GitHub →](${blobUrl})`,
  ];
  if (entry.readme) {
    const readmeRel = path.relative(examplesRoot, entry.readme).replace(/\\/g, "/");
    links.push(`[Read the walkthrough →](${GITHUB_BLOB_BASE}/${readmeRel})`);
  }
  lines.push("", links.join(" · "), "");
  if (entry.tests.length > 0) lines.push(...renderTests(entry.tests, examplesRoot));
  return lines.join("\n");
}

export function generateExamplesIndex(examplesRoot: string, outFile: string): void {
  const catalog: Catalog = JSON.parse(
    fs.readFileSync(path.join(examplesRoot, "examples.json"), "utf8"),
  );
  const shape = catalogShapeProblems(catalog);
  const problems =
    shape.length > 0
      ? shape
      : catalogProblems({ catalog, directories: exampleDirectoryNames(examplesRoot) });
  if (problems.length > 0) {
    throw new Error(`examples/examples.json disagrees with the examples:\n  ${problems.join("\n  ")}`);
  }

  const sections: string[] = [
    "---",
    "slug: /examples",
    "---",
    "",
    "# Examples",
    "",
    "Runnable Telo applications, grouped into tracks. Start with the first track and",
    "read on in order. To run an example, install [`@telorun/cli`](/learn/telo-cli),",
    "and run `telo <file-url>` to execute it. Most examples carry their own tests,",
    "listed beneath the example with the same one-line command.",
    "",
  ];

  for (const track of catalog.tracks) {
    sections.push(`## ${track.title}`, "", track.description, "");
    for (const name of track.examples) {
      sections.push(renderEntry(readExample(examplesRoot, name), examplesRoot));
    }
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, sections.join("\n").replace(/\n+$/, "\n"), "utf8");
}
