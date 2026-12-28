// `docs/cel-reference.md`, rendered from the function catalog of this checkout's
// `@telorun/templating`, so the page cannot drift from what the runtime registers.

import {
  buildCelEnvironment,
  celBuiltinFunctions,
  celFunctionCatalog,
} from "../../templating/nodejs/src/index.ts";
import { byText } from "./text-order.mjs";

const CATEGORY_LABELS = {
  conversion: "Conversion",
  time: "Time",
  uuid: "UUID",
  string: "Strings",
  math: "Math",
  collection: "Collections",
  json: "JSON",
  encoding: "Encoding",
  hashing: "Hashing",
  formatting: "Formatting",
  null: "Null handling",
};

function tags(fn) {
  const t = [];
  if (!fn.deterministic) t.push("non-deterministic");
  if (fn.hostBacked) t.push("host");
  if (fn.deprecated) t.push("deprecated");
  if (fn.library) t.push(`library ${fn.library.name} ${fn.library.version}`);
  return t.length ? ` _(${t.join(", ")})_` : "";
}

/** What replaces a deprecated function, one `call` → `replacement` pair per signature. */
function deprecation(fn) {
  if (!fn.deprecated) return "";
  const pairs = Object.entries(fn.deprecated.replacedBy).map(
    ([signature, replacement]) => `\`${cell(signature.split(":")[0])}\` → \`${cell(replacement)}\``,
  );
  return ` **Deprecated:** ${cell(fn.deprecated.reason)}. Write ${pairs.join(", ")}.`;
}

export function renderCelReference() {
  const byCategory = new Map();
  for (const fn of celFunctionCatalog()) {
    const label = CATEGORY_LABELS[fn.category] ?? fn.category;
    if (!byCategory.has(label)) byCategory.set(label, []);
    byCategory.get(label).push(fn);
  }

  const lines = [
    "---",
    "slug: /cel",
    "description: Every CEL function available in a Telo manifest expression — strings, math, formatting, collections, JSON, encoding, hashing, time and UUIDs — generated from the runtime registry.",
    "---",
    "",
    "# CEL Functions",
    "",
    'Functions available in Telo CEL expressions (`!cel "..."` tags and the `${{ }}`',
    "holes of `!interpolate`). This page is generated from the runtime registry, so it",
    "matches what the kernel actually provides. Locally, `telo cel functions`",
    'prints the same list and `telo cel eval "<expr>"` evaluates an expression.',
    "",
    "`non-deterministic` functions re-evaluate per call (in an `x-telo-eval:",
    "compile` field they bake once at load, which `telo check` warns about).",
    "`deprecated` functions still work and warn `DEPRECATED_FUNCTION`; the current",
    "instant is read as the `clock.now` value instead of called.",
    "`library <name> <n>` marks a function of a versioned library, the version it joined at: an",
    "evaluator outside the kernel (the browser renderer of a page) supplies a function only when it",
    "names that library at that version or later, and a function with no library is always available.",
    "`host` functions need the kernel's host handlers (Node `crypto` / `Buffer`).",
    "",
    "## Call form",
    "",
    "**A signature's shape is how you must call it.** `upper(string): string` is a",
    "global function — `upper(name)`; `string.startsWith(string): bool` is a method",
    "on its receiver — `name.startsWith('x')`. Writing one as the other does not",
    "type-check, and no cast repairs it. Some names exist in both forms (`trim`,",
    "`split`, `size`, `join`), some in only one.",
    "",
    "Telo's own functions below are global. CEL's built-ins are mostly methods and",
    "are listed after them, followed by the macros.",
    "",
    "> CEL has no assignment or statements. Reuse a subexpression with the",
    "> `cel.bind(name, init, expr)` macro, and use `default(value, fallback)` /",
    "> optional access (`x.?field.orValue(d)`) where you'd reach for `??`.",
    "",
  ];

  for (const label of [...byCategory.keys()].sort(byText)) {
    lines.push(`## ${label}`, "");
    lines.push("| Signature | Description |", "| --- | --- |");
    for (const fn of byCategory.get(label).sort((a, b) => byText(a.signature, b.signature))) {
      lines.push(`| \`${cell(fn.signature)}\` | ${cell(fn.summary)}${tags(fn)}${deprecation(fn)} |`);
    }
    lines.push("");
  }

  lines.push(...builtinSections(), ...macroSection());

  return lines.join("\n").replace(/\n+$/, "\n");
}

/** CEL's own built-ins — everything registered before Telo's catalog is added.
 *  They carry no description, category or determinism (that metadata exists
 *  only for Telo's entries), so they are listed as bare signatures grouped by
 *  receiver type. A signature carries that the function exists and how to call it. */
function builtinSections() {
  const byReceiver = new Map();
  for (const fn of celBuiltinFunctions()) {
    const key = fn.receiverType ?? GLOBAL;
    const group = byReceiver.get(key);
    if (group) group.push(fn.signature);
    else byReceiver.set(key, [fn.signature]);
  }
  if (byReceiver.size === 0) return [];

  const lines = ["## CEL built-ins", "", "Provided by CEL itself, grouped by what they are called on.", ""];
  for (const receiver of [...byReceiver.keys()].sort(receiverOrder)) {
    lines.push(`### ${receiver === GLOBAL ? "Global functions" : `On \`${receiver}\``}`, "");
    for (const signature of byReceiver.get(receiver).sort(byText)) lines.push(`- \`${signature}\``);
    lines.push("");
  }
  return lines;
}

/** The macros: constructs written as calls that are not functions, so neither
 *  the catalog nor the built-in listing holds them. */
function macroSection() {
  const lines = [
    "## Macros",
    "",
    "Written like calls and expanded by CEL itself: a macro can name a variable",
    "for an expression to read, or ask a question of its argument's shape.",
    "",
    "| Signature | Description |",
    "| --- | --- |",
  ];
  const rows = buildCelEnvironment()
    .definitions()
    .macros.map((macro) => {
      const signatures = macro.signatures.map((signature) => `\`${cell(signature)}\``).join("<br />");
      return `| ${signatures} | ${cell(macro.summary)} |`;
    });
  lines.push(...rows.sort(byText), "");
  return lines;
}

/** Map key for "no receiver". A parenthesised name cannot collide with a
 *  receiver type, and unlike a control character it leaves the file text. */
const GLOBAL = "(global)";

/** Globals first, then receiver types alphabetically. */
const receiverOrder = (a, b) => (a === GLOBAL ? -1 : b === GLOBAL ? 1 : byText(a, b));

/** A table cell's text, its pipes escaped so a union signature stays one cell. */
function cell(text) {
  return text.replaceAll("|", "\\|");
}
