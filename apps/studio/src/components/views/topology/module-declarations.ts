import { checkName, DiagnosticSeverity } from "@telorun/analyzer";

/**
 * The module root's own declarations — what a module SAYS, as opposed to what it
 * runs.
 *
 * None of it is graph data: `imports`, `variables`, `secrets` and `ports`
 * reference nothing and are referenced by nothing, so no edge carries them and
 * no node can hold them. The boot sequence and a Library's exports are the
 * exceptions: the canvas draws them as nodes (`boot-targets.ts`,
 * `module-graph-view/exports-node.ts`).
 *
 * This module is the data half: what the bar lists, and the edits it applies to
 * the root's fields. Rendering and navigation live in `ModuleBar`.
 */

/** A name-keyed declaration block on the module root. */
export type BindingBlock = "variables" | "secrets" | "ports";

export interface DeclarationChip {
  name: string;
  /** Secondary line: the bound env var, or a re-export's declared origin. */
  detail?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Entries of one binding block, in declared order. The detail is the bound env
 *  var where there is one — a Library's `variables` bind nothing, so it stays
 *  empty rather than showing a placeholder. */
export function bindingChips(fields: Record<string, unknown>, block: BindingBlock): DeclarationChip[] {
  return Object.entries(asRecord(fields[block])).map(([name, entry]) => {
    const env = asRecord(entry).env;
    return { name, ...(typeof env === "string" && env ? { detail: env } : {}) };
  });
}

/** A name no entry of `block` uses yet. `base2`, `base3`, … rather than a
 *  random suffix, so a second entry added in a row reads as the second one. */
export function freshBindingName(fields: Record<string, unknown>, block: BindingBlock, base: string): string {
  const taken = asRecord(fields[block]);
  if (!(base in taken)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}${i}`;
    if (!(candidate in taken)) return candidate;
  }
}

/** The environment variable a port named `name` is read from: `PORT` for `http`,
 *  else the name in upper snake case with `_PORT`; one a sibling already binds
 *  gets the longer form, and a counter if that is taken too. */
function portEnvFor(name: string, taken: ReadonlySet<string>): string {
  const snake = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
  const preferred = name === "http" ? "PORT" : `${snake}_PORT`;
  if (!taken.has(preferred)) return preferred;
  const longer = `${snake}_PORT`;
  if (!taken.has(longer)) return longer;
  for (let i = 2; ; i++) {
    if (!taken.has(`${longer}_${i}`)) return `${longer}_${i}`;
  }
}

/** A port entry usable as created: an env name derived from its key that no
 *  other entry binds — a variable's or a secret's included — and the first number from 8080 on that no sibling already defaults to. */
function newPortEntry(name: string, fields: Record<string, unknown>): Record<string, unknown> {
  const entries = Object.entries(asRecord(fields.ports))
    .filter(([key]) => key !== name)
    .map(([, entry]) => asRecord(entry));
  const bound = [...entries, ...[fields.variables, fields.secrets].flatMap((block) => Object.values(asRecord(block)).map(asRecord))];
  const envs = new Set(bound.map((entry) => entry.env).filter((env) => typeof env === "string"));
  const used = new Set(entries.map((entry) => entry.default));
  let port = 8080;
  while (used.has(port)) port++;
  return { env: portEnvFor(name, envs as Set<string>), protocol: "http", default: port };
}

/** Root fields with one binding entry added. A variable or secret carries the
 *  minimum its schema requires and nothing more — a half-filled default would be
 *  written to the manifest as if the author had meant it — while a port is
 *  made usable, since an empty `env` is refused at once. */
export function withBinding(
  fields: Record<string, unknown>,
  block: BindingBlock,
  name: string,
  isApplication: boolean,
): Record<string, unknown> {
  const entry: Record<string, unknown> =
    block === "ports"
      ? newPortEntry(name, fields)
      : isApplication
        ? { env: "", type: "string" }
        : { type: "string" };
  return { ...fields, [block]: { ...asRecord(fields[block]), [name]: entry } };
}

/**
 * Why `next` cannot be this entry's key, or undefined when it can.
 *
 * The grammar comes from the analyzer, not from a pattern restated here: a
 * binding name is read through a CEL scope, so `db-connection` parses as
 * subtraction and `in` is a keyword — exactly the failures `checkName` exists to
 * name, and a second copy of that rule would eventually disagree with the one
 * `telo check` runs. Only its ERRORS block; the camelCase tier is a warning
 * there, so it must not be a wall here either — a name is occasionally dictated
 * from outside.
 *
 * The collision check is local because a key is a map key: two entries of one
 * block cannot share a name, and silently overwriting the other one is the
 * failure mode of not checking.
 */
export function bindingNameError(
  fields: Record<string, unknown>,
  block: BindingBlock,
  current: string,
  next: string,
): string | undefined {
  if (next === current) return undefined;
  if (next === "") return "A name is required.";
  const violation = checkName(next, "value", block.replace(/s$/, ""));
  if (violation && violation.severity === DiagnosticSeverity.Error) return violation.message;
  if (next in asRecord(fields[block])) return `${block} already declares '${next}'.`;
  return undefined;
}

/**
 * Root fields with one binding entry removed, and the BLOCK removed with its
 * last entry.
 *
 * An empty `variables:` means nothing at all — and left behind, the diff deletes
 * only the last child, so the key survives with no value and reparses as `null`
 * rather than as an empty map.
 */
export function withoutBinding(
  fields: Record<string, unknown>,
  block: BindingBlock,
  name: string,
): Record<string, unknown> {
  const { [name]: _removed, ...rest } = asRecord(fields[block]);
  if (Object.keys(rest).length > 0) return { ...fields, [block]: rest };
  const { [block]: _emptied, ...withoutBlock } = fields;
  return withoutBlock;
}
