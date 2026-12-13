/**
 * Static validation of the `x-telo-type` annotation itself — the strict half of
 * the accessor split, and the `validate-ref-slots.ts` precedent.
 *
 * `readValueTypeSlot` is deliberately lenient: it reports whatever it can read,
 * returning a slot with no `entry` for a name it does not know. That leniency is
 * what lets every surface keep working; this pass is what stops it becoming
 * silence. Before the unification an unrecognized brand simply resolved to
 * `undefined` and the slot quietly lost its identity — the same class of failure
 * `X_TELO_REF_INVALID_USE` exists to prevent for `use` tokens.
 *
 * The vocabulary is CLOSED and `Telo.`-qualified, so there is nothing here to
 * resolve against an alias scope: a name is a built-in or it is a mistake. A
 * SHAPE is a different thing entirely and is named with the reference tag, which
 * carries its own resolution and its own diagnostics — this pass never sees one,
 * because `resolveSchemaTypeRefs` has already turned it into a `$ref`.
 *
 * Scoping follows `X_TELO_REF_UNRESOLVED`: reported only for manifests in the
 * entry's own modules, since a published dependency is not the consumer's to fix.
 *
 * Browser-safe: no Node built-ins.
 */
import {
  HOST_ENTRY_KINDS,
  hostContainsArgumentRefusal,
  integerFormText,
  PLAIN_ENCODINGS,
  readValueTypeAnnotation,
  valueTypeBoundsOf,
  VALUE_TYPES,
  X_TELO_TYPE,
  type ResourceManifest,
  type ValueTypeEntry,
  type ValueTypeMemberArgument,
  type ValueTypeParameter,
} from "@telorun/sdk";
import { appendConcreteKey } from "@telorun/sdk";
import { re2Pattern } from "@telorun/cel";
import { distance } from "./levenshtein.js";
import { isInSchemaRegion } from "./schema-region.js";

/** Whether `written` is a token, or a non-empty list of tokens, each matching `pattern`. */
function isTokenSet(written: unknown, pattern: string): boolean {
  const tokens = Array.isArray(written) ? written : [written];
  return tokens.length > 0 && tokens.every((token) => typeof token === "string" && tokenMatches(pattern, token));
}

/** The parameter of a member's value type a member argument is handed to — read off the
 *  first type the member may carry that declares it (the entry's reader holds every one
 *  to declaring it). */
function memberArgumentTarget(entry: ValueTypeEntry, argument: ValueTypeMemberArgument): ValueTypeParameter | undefined {
  const picked = entry.parameters.find((p) => p.memberType?.member === argument.member)?.memberType;
  const own = entry.members?.[argument.member]?.[X_TELO_TYPE];
  const names = picked ? Object.values(picked.types) : [typeof own === "string" ? own : (own as { name?: string } | undefined)?.name];
  for (const name of names) {
    const parameter = name === undefined ? undefined : VALUE_TYPES.get(name)?.parameters.find((p) => p.name === argument.parameter);
    if (parameter) return parameter;
  }
  return undefined;
}

/** Whether `token` fully matches a token parameter's RE2 `pattern`. */
function tokenMatches(pattern: string, token: string): boolean {
  const compiled = re2Pattern(`^(?:${pattern})$`);
  if ("refused" in compiled) {
    throw new Error(`value-type token pattern '${pattern}' is not an RE2 pattern: ${compiled.refused.message}`);
  }
  return compiled.pattern.matcher(token).find();
}

export interface ValueTypeSlotIssue {
  code:
    | "X_TELO_TYPE_UNKNOWN"
    | "X_TELO_TYPE_ARGUMENT_UNKNOWN"
    | "X_TELO_TYPE_ARGUMENT_INVALID"
    | "X_TELO_TYPE_BASE_MISMATCH";
  manifest: ResourceManifest;
  /** Dotted path to the annotated schema node, e.g. `schema.properties.body`. */
  path: string;
  message: string;
  /** The whole-value replacement that repairs it, when one is derivable. A
   *  misspelled name has a single correct spelling and the annotation's value is
   *  that name, so the repair is the primitive `DiagnosticFix` already carries —
   *  computing a suggestion and printing it in prose alone leaves the author to
   *  retype what the analyzer already knows. Only for the bare-name spelling: the
   *  object form's name is nested, and a whole-value replacement there would
   *  discard the type arguments beside it. */
  fix?: { replacement: string };
}

/** Schema regions are reached by ANCESTRY, not by root key — see
 *  `schema-region.ts`. Walking a manifest's root fields covers only a fraction of
 *  the sites an author writes a schema at: an API route's `request.schema.body`
 *  sits under `routes`, and a check that never reaches it is a hole in exactly
 *  the diagnostic that exists to stop an unknown name degrading silently. */

/** The closest declared type name within an edit-distance threshold, or
 *  undefined. Mirrors `computeSuggestKind`: case-sensitive, and silent on a tie,
 *  because a coin-flip suggestion is worse than none. */
function suggestValueType(name: string): string | undefined {
  if (!name) return undefined;
  const threshold = Math.min(3, Math.floor(name.length / 3));
  if (threshold < 1) return undefined;
  let best: string | undefined;
  let bestDist = threshold + 1;
  let tied = false;
  for (const candidate of VALUE_TYPES.keys()) {
    const d = distance(name, candidate);
    if (d < bestDist) {
      best = candidate;
      bestDist = d;
      tied = false;
    } else if (d === bestDist) {
      tied = true;
    }
  }
  return !best || bestDist > threshold || tied ? undefined : best;
}

/** The closest token within an edit-distance threshold, silent on a tie. */
function suggestToken(token: string, vocabulary: readonly string[]): string | undefined {
  const threshold = Math.max(1, Math.min(3, Math.floor(token.length / 3)));
  let best: string | undefined;
  let bestDist = threshold + 1;
  let tied = false;
  for (const candidate of vocabulary) {
    const d = distance(token, candidate);
    if (d < bestDist) {
      best = candidate;
      bestDist = d;
      tied = false;
    } else if (d === bestDist) {
      tied = true;
    }
  }
  return !best || tied ? undefined : best;
}

function declaredNames(): string {
  return [...VALUE_TYPES.keys()].join(", ");
}

const JSON_TYPES: ReadonlySet<string> = new Set([
  "string",
  "integer",
  "number",
  "boolean",
  "object",
  "array",
  "null",
]);

/** Report the annotation on one schema node. */
function checkNode(
  node: Record<string, unknown>,
  manifest: ResourceManifest,
  path: string,
  issues: ValueTypeSlotIssue[],
): void {
  const slot = readValueTypeAnnotation(node);
  if (!slot) return;

  if (!slot.entry) {
    const suggestion = suggestValueType(slot.name);
    // Only the bare-name spelling can carry the repair: it IS the annotation's
    // whole value, which is the only shape `DiagnosticFix` describes.
    const bareName = typeof (node as Record<string, unknown>)[X_TELO_TYPE] === "string";
    issues.push({
      code: "X_TELO_TYPE_UNKNOWN",
      manifest,
      path,
      message:
        `'${slot.name || "(missing name)"}' is not a value type. ` +
        (suggestion ? `Did you mean '${suggestion}'? ` : "") +
        `Declared types: ${declaredNames()}. A value type names how a value is ` +
        `REPRESENTED and is kernel-owned; to name a shape, reference it with !ref.`,
      ...(suggestion && bareName ? { fix: { replacement: suggestion } } : {}),
    });
    return;
  }

  // A brand refines its base JSON type, so a `type:` beside it naming another
  // makes the node unsatisfiable: every value fails one of the two.
  const base = slot.entry.representation === "json" ? slot.entry.base : undefined;
  const declaredTypes = typeof node.type === "string" ? [node.type] : node.type;
  // A misspelt type name is the schema check's to report, not a disagreement.
  if (
    base !== undefined &&
    Array.isArray(declaredTypes) &&
    declaredTypes.every((t) => typeof t === "string" && JSON_TYPES.has(t))
  ) {
    const fits = declaredTypes.includes(base) || (base === "integer" && declaredTypes.includes("number"));
    if (!fits) {
      issues.push({
        code: "X_TELO_TYPE_BASE_MISMATCH",
        manifest,
        path,
        message:
          `'${slot.entry.name}' is ${/^[aeiou]/.test(base) ? "an" : "a"} ${base}, but this node declares type ` +
          `'${declaredTypes.join(" | ")}', so no value satisfies both. Declare type: ${base}.`,
      });
    }
  }

  const declared = new Set(slot.entry.parameters.map((p) => p.name));
  // A bound is a value of the type itself, so it must read through the type's encoding.
  const unreadBounds = new Set(valueTypeBoundsOf(slot).invalid);
  for (const argument of Object.keys(slot.args)) {
    if (unreadBounds.has(argument)) {
      const encoding = slot.entry.encoding === undefined ? undefined : PLAIN_ENCODINGS[slot.entry.encoding];
      const integer = integerFormText(slot.entry);
      issues.push({
        code: "X_TELO_TYPE_ARGUMENT_INVALID",
        manifest,
        path,
        message:
          `'${slot.entry.name}' parameter '${argument}' is a bound, written as a ${slot.entry.name} ` +
          `(${encoding?.form ?? "its plain encoding"}${integer ? `, or ${integer}` : ""}), ` +
          `not ${JSON.stringify(slot.args[argument])}.`,
      });
      continue;
    }
    const parameter = slot.entry.parameters.find((p) => p.name === argument);
    if (parameter?.hostEntry) {
      const token = slot.args[argument];
      if ((HOST_ENTRY_KINDS as readonly unknown[]).includes(token)) continue;
      const suggestion = typeof token === "string" ? suggestToken(token, HOST_ENTRY_KINDS) : undefined;
      issues.push({
        code: "X_TELO_TYPE_ARGUMENT_INVALID",
        manifest,
        path,
        message:
          `'${slot.entry.name}' parameter '${argument}' takes ${HOST_ENTRY_KINDS.map((k) => `'${k}'`).join(" or ")}, ` +
          `not ${JSON.stringify(token)}.` +
          (suggestion ? ` Did you mean '${suggestion}'?` : ""),
      });
      continue;
    }
    // A member argument takes the form of the parameter it is handed to.
    const target = parameter?.memberArgument ? memberArgumentTarget(slot.entry, parameter.memberArgument) : undefined;
    const token = parameter?.token ?? target?.token;
    if (token) {
      const written = slot.args[argument];
      if (isTokenSet(written, token.pattern)) continue;
      issues.push({
        code: "X_TELO_TYPE_ARGUMENT_INVALID",
        manifest,
        path,
        message:
          `'${slot.entry.name}' parameter '${argument}' takes a token matching ${token.pattern}, ` +
          `or a non-empty list of them, not ${JSON.stringify(written)}.`,
      });
      continue;
    }
    if (parameter?.memberType) {
      const written = slot.args[argument];
      const tokens = Object.keys(parameter.memberType.types);
      if (typeof written === "string" && tokens.includes(written)) continue;
      const suggestion = typeof written === "string" ? suggestToken(written, tokens) : undefined;
      issues.push({
        code: "X_TELO_TYPE_ARGUMENT_INVALID",
        manifest,
        path,
        message:
          `'${slot.entry.name}' parameter '${argument}' takes ${tokens.map((k) => `'${k}'`).join(" or ")}, ` +
          `not ${JSON.stringify(written)}.` +
          (suggestion ? ` Did you mean '${suggestion}'?` : ""),
      });
      continue;
    }
    if (parameter?.hostMediaType) {
      const token = slot.args[argument];
      const mediaTypes = Object.keys(parameter.signatures ?? {});
      if (typeof token === "string" && mediaTypes.includes(token)) continue;
      const suggestion = typeof token === "string" ? suggestToken(token, mediaTypes) : undefined;
      issues.push({
        code: "X_TELO_TYPE_ARGUMENT_INVALID",
        manifest,
        path,
        message:
          `'${slot.entry.name}' parameter '${argument}' takes a media type it knows the signature of ` +
          `(${mediaTypes.join(", ")}), not ${JSON.stringify(token)}.` +
          (suggestion ? ` Did you mean '${suggestion}'?` : ""),
      });
      continue;
    }
    if (parameter?.hostContains) {
      const refusal = hostContainsArgumentRefusal(slot.args[argument]);
      const entryParameter = slot.entry.parameters.find((p) => p.hostEntry);
      const mediaParameter = slot.entry.parameters.find((p) => p.hostMediaType);
      const conflict =
        entryParameter && slot.args[entryParameter.name] === "file"
          ? `beside '${entryParameter.name}: file' — a file holds no entries`
          : mediaParameter && slot.args[mediaParameter.name] !== undefined
            ? `beside '${mediaParameter.name}' — a directory holds no media type`
            : undefined;
      if (!refusal && !conflict) continue;
      issues.push({
        code: "X_TELO_TYPE_ARGUMENT_INVALID",
        manifest,
        path,
        message: refusal
          ? `'${slot.entry.name}' parameter '${argument}' takes a non-empty list of distinct relative paths ` +
            `('index.html', 'assets/app.js'): ${refusal}.`
          : `'${slot.entry.name}' parameter '${argument}' names entries of a directory, and cannot stand ${conflict}.`,
      });
      continue;
    }
    if (declared.has(argument)) continue;
    issues.push({
      code: "X_TELO_TYPE_ARGUMENT_UNKNOWN",
      manifest,
      path,
      message:
        `'${slot.entry.name}' declares no type parameter '${argument}'. ` +
        (declared.size > 0
          ? `Its parameters: ${[...declared].join(", ")}.`
          : `It takes no type parameters.`),
    });
  }
}

/** Walk a schema value, reporting every annotation it carries.
 *
 *  Descends through every container rather than through a keyword list: a value
 *  type is legal at any schema position — a property, an item, a union branch, a
 *  `$defs` entry, a type argument — and enumerating positions is how a check
 *  ends up not covering the one an author used. `schemaRoot` says the value is
 *  a schema whatever the region rule reads at its position. */
function walk(
  value: unknown,
  manifest: ResourceManifest,
  path: string,
  segments: (string | number)[],
  seen: Set<object>,
  issues: ValueTypeSlotIssue[],
  schemaRoot = false,
): void {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) =>
      walk(item, manifest, `${path}[${i}]`, [...segments, i], seen, issues, schemaRoot),
    );
    return;
  }
  const node = value as Record<string, unknown>;
  // Report only inside a schema region. The walk itself is unbounded — reporting
  // is safe anywhere, unlike a rewrite — but an `x-telo-type` key sitting in a
  // resource's own configuration is not a schema annotation and is not this
  // check's to judge.
  if (schemaRoot || isInSchemaRegion([...segments, X_TELO_TYPE])) {
    checkNode(node, manifest, path, issues);
  }
  for (const [key, child] of Object.entries(node)) {
    // The annotation's own value is read by `checkNode`; descending into it
    // would report the type ARGUMENTS as if they were annotated nodes of their
    // own. Their turn comes below, as ordinary schema nodes.
    if (key === X_TELO_TYPE) {
      // Walk the NORMALIZED arguments, so a bare-name argument (`of: Telo.Bytes`)
      // is checked exactly as its expanded form is — the sugar must not be a
      // hole in the check that exists to catch a misspelled name.
      const slot = readValueTypeAnnotation(node);
      for (const [argName, argValue] of Object.entries(slot?.args ?? {})) {
        walk(
          argValue,
          manifest,
          `${path}.${X_TELO_TYPE}.${argName}`,
          [...segments, X_TELO_TYPE, argName],
          seen,
          issues,
          schemaRoot,
        );
      }
      continue;
    }
    walk(
      child,
      manifest,
      appendConcreteKey(path, key),
      [...segments, key],
      seen,
      issues,
      schemaRoot,
    );
  }
}

/** A module doc's `variables:` / `secrets:` entries are schemas as well, one
 *  per input, though the keys holding them are no schema region. */
const MODULE_INPUT_BLOCKS = ["variables", "secrets"] as const;

/** Every `x-telo-type` problem in one manifest, wherever a schema is written. */
export function validateValueTypeSlots(manifest: ResourceManifest): ValueTypeSlotIssue[] {
  const issues: ValueTypeSlotIssue[] = [];
  const seen = new Set<object>();
  if (manifest.kind === "Telo.Application" || manifest.kind === "Telo.Library") {
    for (const block of MODULE_INPUT_BLOCKS) {
      const entries = (manifest as Record<string, unknown>)[block];
      if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
      for (const [name, entry] of Object.entries(entries as Record<string, unknown>)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        walk(entry, manifest, `${block}.${name}`, [block, name], seen, issues, true);
      }
    }
  }
  walk(manifest, manifest, "", [], seen, issues);
  return issues;
}
