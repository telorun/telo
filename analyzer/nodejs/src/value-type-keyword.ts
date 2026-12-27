/** The AJV half of `x-telo-type`, and the single place any Telo keyword is
 *  registered on an AJV instance. (JSON Schema's own `contains` and list-form `items`,
 *  whose code Telo replaces, are `array-applicator-keywords.ts`'s.)
 *
 *  WHY CODEGEN RATHER THAN A `validate` FUNCTION. The kernel compiles standalone
 *  validators and caches them on disk; a function-valued keyword does not survive
 *  that serialization, so the check would silently be absent from exactly the
 *  validators the runtime uses. Codegen inlines instead.
 *
 *  WHY THE CODEGEN LIVES HERE AND THE VOCABULARY DOES NOT. The SDK cannot depend
 *  on ajv, and an entry declares a REPRESENTATION rather than a code fragment —
 *  which is what lets one JSON file be read by a Rust kernel that has no AJV at
 *  all. The split is the whole point: `sdk/value-types/*.json` says *what a value
 *  is*, `sdk/nodejs/src/value-type.ts` says *what that means in this runtime*,
 *  and this file turns the pair into a check.
 *
 *  ONE REGISTRATION SITE. {@link registerTeloKeywords} replaced five drifted
 *  ones — the analyzer's `createAjv` and the kernel's `schema-validator`,
 *  `resource-context`, `observed-state` and `manifest-schemas` — which registered
 *  overlapping lists of twelve, four, one and one. Drift there is not cosmetic: a
 *  no-op registration is what keeps `strict` mode quiet about an annotation, and
 *  a keyword that emits code is missing entirely from any instance that forgot
 *  it, so the same schema validated two ways depending on which AJV saw it. */

import * as AjvNS from "ajv";
import type { KeywordDefinition } from "ajv";
import {
  CEL_SCALAR_FORMS,
  celScalarTypeOf,
  integerFormText,
  isAbsoluteHostPath,
  PLAIN_ENCODINGS,
  VALUE_TYPE_BINDINGS,
  X_TELO_TYPE,
  readValueTypeSlot,
  SCHEMA_REGEX_FORMAT,
  schemaHeldValue,
  valueTypeBoundHolds,
  valueTypeBoundsOf,
  valueTypeBoundsText,
  valueTypeOf,
  type ValueTypeEntry,
} from "@telorun/sdk";
import { builtinEngines } from "@telorun/templating";
import { TELO_AJV_FORMATS, TELO_FORMATS } from "./telo-format.js";

// AJV's codegen template tag. The package is consumed in both ESM and CJS interop
// shapes, so the named export may sit on the namespace or behind `.default` —
// the same fallback `schema-compat` uses to reach the constructor. Skipping it
// would leave `codegen` undefined under a loader that does not detect AJV's named
// CJS re-exports, and the keyword would throw on its first compile.
type CodegenTag = (s: TemplateStringsArray, ...a: unknown[]) => unknown;
const ajvExports = (AjvNS as any).default ?? AjvNS;
const codegen: CodegenTag = ajvExports._ ?? (AjvNS as any)._;

/**
 * Annotations that carry no validation at all: analyzer, editor and topology
 * metadata. Registered as no-ops so AJV does not treat them as unknown keywords,
 * and listed in one place so an instance cannot know about half of them.
 *
 * `x-telo-type` is deliberately absent — it is the one that emits code.
 */
export const ANNOTATION_KEYWORDS = [
  "x-telo-application-source",
  "x-telo-bindings-from",
  "x-telo-browser-export",
  "x-telo-catches-for",
  "x-telo-caught-member",
  "x-telo-context",
  "x-telo-context-collection-from",
  "x-telo-context-element-from",
  "x-telo-context-element-from-item",
  "x-telo-context-eval",
  "x-telo-context-item-fills",
  "x-telo-context-from",
  "x-telo-context-from-ref-kind",
  "x-telo-context-from-path-template",
  "x-telo-context-from-referrer",
  "x-telo-context-from-root",
  "x-telo-context-nullable-when",
  "x-telo-context-parameters-from",
  "x-telo-context-partial",
  "x-telo-context-ref-from",
  "x-telo-context-withheld",
  "x-telo-error-context",
  "x-telo-eval",
  "x-telo-idempotent-input",
  "x-telo-inline",
  "x-telo-known-values",
  "x-telo-namespaces-from",
  "x-telo-outcome-list",
  "x-telo-path-params-for",
  "x-telo-provides-zone",
  "x-telo-raises",
  "x-telo-ref",
  "x-telo-referrer-rules",
  "x-telo-requires-zone",
  "x-telo-resource-rules",
  "x-telo-retry-for",
  "x-telo-returns-from",
  "x-telo-schema-from",
  "x-telo-schema-map",
  "x-telo-schema-projection",
  "x-telo-schema-projection-from",
  "x-telo-scope",
  "x-telo-sensitive",
  "x-telo-serializable",
  "x-telo-span-attribute",
  "x-telo-step-context",
  "x-telo-text-context",
  "x-telo-text-keys",
  "x-telo-text-values",
  "x-telo-text-values-for",
  "x-telo-topology-role",
  "x-telo-unbound-calls",
  "x-telo-value-schema-from",
  "x-telo-widget",
  "x-telo-zone-enlists",
] as const;

/** Folded into the kernel's validator cache key. Bump it with any change to the
 *  code or messages {@link valueTypeKeyword} emits: a validator compiled before
 *  the change is otherwise served from disk unchanged. */
export const VALUE_TYPE_KEYWORD_VERSION = 9;

/** How an AJV instance treats a `live` value type. */
export interface TeloKeywordOptions {
  /**
   * Assert a `live` type as an instance too, so a literal at such a slot is
   * refused — a value written in a manifest can never be a live instance.
   *
   * STATIC analysis only, where a CEL leaf's stand-in is an instance
   * (`celPlaceholderForSchema`). The kernel's instances leave it off: at
   * dispatch a live value is exempt from validation, and the stage that pulls
   * from it refuses a non-stream itself — so the static half refuses a strict
   * subset of what the runtime refuses, and the two cannot disagree.
   */
  readonly assertLive?: boolean;
}

/**
 * The `x-telo-type` keyword.
 *
 * Three postures, decided by the entry and never by this code:
 *
 *  - a `json` representation validates through its own declared schema, so the
 *    keyword emits nothing — the name carries nominal identity for static wiring
 *    — unless the CEL type it carries has a range JSON Schema cannot state
 *    (`CEL_SCALAR_FORMS`), which is checked;
 *  - a `live` instance is EXEMPT at dispatch: its value is never traversed,
 *    because iterating a stream to check it is precisely what the exemption is
 *    for. Statically ({@link TeloKeywordOptions.assertLive}) it is asserted like
 *    any other instance, which checks what the value IS and never iterates it;
 *  - every other instance is ASSERTED against the constructor its binding names —
 *    and, for a type whose parameter binds a member (a URL's `scheme`), the
 *    member a value holds is held to the slot's argument, a schema, through a
 *    subschema of this keyword, so the argument is any JSON Schema and is checked
 *    by the same validator wherever the value is validated;
 *  - a slot's BOUND arguments (a duration's `minimum: 0s`) are held against the
 *    value through the binding's ordering, each argument written in the type's own
 *    encoding and read again by the SDK when the check runs, so a cached validator
 *    carries only what the author wrote. A bound that does not read emits nothing —
 *    `X_TELO_TYPE_ARGUMENT_INVALID` reports it where it is written.
 *
 * An unknown name emits nothing here. It is a hard diagnostic in the analyzer
 * (`X_TELO_TYPE_UNKNOWN`), which is where a name can be reported against the
 * manifest that wrote it; failing compilation instead would take out every
 * validator in a module for one typo in one slot.
 */
export function valueTypeKeyword(options: TeloKeywordOptions = {}): KeywordDefinition {
  return {
    keyword: X_TELO_TYPE,
    // Both spellings: a bare name, or the object form carrying type arguments.
    schemaType: ["string", "object"],
    // A member held to an argument is judged by a subschema whose findings this
    // keyword drops in favour of its own single refusal.
    trackErrors: true,
    code(cxt: any) {
      const entry: ValueTypeEntry | undefined = readValueTypeSlot({
        [X_TELO_TYPE]: cxt.schema,
      })?.entry;
      if (!entry) return;
      if (entry.representation === "json") {
        // A host path is absolute wherever it is held: the one place a relative
        // one is read — a host-supplied variable — resolves it before this runs.
        if (entry.fromHost !== undefined) {
          const absolute = cxt.gen.scopeValue("func", {
            ref: isAbsoluteHostPath,
            code: codegen`require("@telorun/sdk").isAbsoluteHostPath`,
          });
          cxt.pass(codegen`typeof ${cxt.data} != "string" || ${absolute}(${cxt.data})`);
          return;
        }
        // A CEL type whose range JSON Schema cannot state (a uint) carries its
        // own check, reached through the value scope like a constructor.
        const celType = celScalarTypeOf(entry);
        const range = celType === undefined ? undefined : CEL_SCALAR_FORMS[celType]?.range;
        if (!range) return;
        const accepts = cxt.gen.scopeValue("func", {
          ref: range.accepts,
          code: codegen`require("@telorun/sdk").CEL_SCALAR_FORMS[${celType!}].range.accepts`,
        });
        // The container and key let the check tell a host view's exact rendering
        // of a wide integer from a number that was written that wide.
        cxt.pass(codegen`${accepts}(${cxt.data}, ${cxt.it.parentData}, ${cxt.it.parentDataProperty})`);
        return;
      }
      const type = boundValueType(cxt.schema, options);
      if (!type) return;
      const { binding, members } = type;
      // The binding's own assertion reaches generated code through AJV's value
      // scope, which is what keeps this general: it is a PREDICATE rather than a
      // constructor, so a representation identified by a string type key under
      // `Symbol.for("telo.cel.value")` is asserted by the same path as a host
      // class, and inlining a bare identifier would compile to a reference that
      // does not resolve.
      const holds = cxt.gen.scopeValue("func", {
        ref: binding.holds,
        code: codegen`require("@telorun/sdk").VALUE_TYPE_BINDINGS[${entry.binding!}].holds`,
      });
      // A validator's view presents an instance value opaque; this keyword alone
      // reads the value it holds.
      const heldOf = cxt.gen.scopeValue("func", {
        ref: schemaHeldValue,
        code: codegen`require("@telorun/sdk").schemaHeldValue`,
      });
      const held = cxt.gen.const("held", codegen`${heldOf}(${cxt.data})`);
      const { bounds } = valueTypeBoundsOf(readValueTypeSlot({ [X_TELO_TYPE]: cxt.schema }));
      if (members.length === 0 && bounds.length === 0) {
        cxt.pass(codegen`${holds}(${held})`);
        return;
      }
      const valid = cxt.gen.let("valid", codegen`${holds}(${held})`);
      if (bounds.length > 0) {
        const holdsBound = cxt.gen.scopeValue("func", {
          ref: valueTypeBoundHolds,
          code: codegen`require("@telorun/sdk").valueTypeBoundHolds`,
        });
        for (const { bound: kind, written } of bounds) {
          cxt.gen.if(valid, () =>
            cxt.gen.assign(valid, codegen`${holdsBound}(${entry.name}, ${kind}, ${written as string | number}, ${held})`),
          );
        }
      }
      if (members.length === 0) {
        cxt.pass(valid);
        return;
      }
      // A member a slot argument binds is held to that argument — a schema — where
      // the value holds the member at all. One error, this keyword's, whatever
      // inside the argument refused it: the refusal is about the value type.
      for (const { parameter, member } of members) {
        cxt.gen.if(codegen`${valid} && ${held}[${member}] !== undefined`, () => {
          const accepted = cxt.gen.name("valid");
          cxt.subschema(
            {
              keyword: X_TELO_TYPE,
              schemaProp: parameter,
              data: codegen`${held}[${member}]`,
              compositeRule: true,
              createErrors: false,
              allErrors: false,
            },
            accepted,
          );
          cxt.gen.if(codegen`!${accepted}`, () => cxt.gen.assign(valid, false));
        });
      }
      // What the argument raised is this keyword's refusal, reported once below.
      cxt.reset();
      cxt.pass(valid);
    },
    error: {
      message: (cxt: any) => {
        const entry = readValueTypeSlot({ [X_TELO_TYPE]: cxt.schema })?.entry;
        if (entry?.live) {
          return (
            `must be a live ${entry.name} — a value written in the manifest can never be one; ` +
            "pass the result of a step that produces it, with a !cel expression"
          );
        }
        if (!entry) return "must be a declared value type";
        if (entry.fromHost !== undefined) return hostPathRelativeMessage(entry);
        if (entry.members !== undefined) return membersMessage(entry, cxt.schema);
        const celType = celScalarTypeOf(entry);
        const range = celType === undefined ? undefined : CEL_SCALAR_FORMS[celType]?.range;
        if (range) return `must be a ${entry.name}, ${range.describe}`;
        const encoding = entry.encoding === undefined ? undefined : PLAIN_ENCODINGS[entry.encoding];
        const bounds = valueTypeBoundsText(readValueTypeSlot({ [X_TELO_TYPE]: cxt.schema }));
        const named = bounds ? `${entry.name} ${bounds}` : entry.name;
        if (!encoding) return `must be a ${named}`;
        const integer = integerFormText(entry);
        return (
          `must be a ${named} — text written in the manifest or an environment variable ` +
          `is read only as ${encoding.form}` +
          (integer ? `, a number written in the manifest only as ${integer}` : "") +
          `, and a computed value must already be one` +
          producingTags(entry)
        );
      },
      // The failed type's name travels with the error, so a consumer keys on
      // WHAT failed (a relative host path) rather than on the sentence.
      // A slot's type arguments travel too, where it has any, so the one explaining a
      // refusal of a members type can say which argument refused the value.
      params: (cxt: any) =>
        typeof cxt.schema === "object" && cxt.schema !== null
          ? codegen`{valueType: ${readValueTypeSlot({ [X_TELO_TYPE]: cxt.schema })?.name ?? ""}, typeArguments: ${cxt.schemaValue}}`
          : codegen`{valueType: ${readValueTypeSlot({ [X_TELO_TYPE]: cxt.schema })?.name ?? ""}}`,
    },
  } as KeywordDefinition;
}

/** The type `written` names, where the keyword holds a value to its binding, with the
 *  members it holds to an argument; undefined where it checks no binding. Whatever reads
 *  which arguments the keyword compiles reads it here, as the keyword does. */
export function boundValueType(written: unknown, options: TeloKeywordOptions) {
  const entry = readValueTypeSlot({ [X_TELO_TYPE]: written })?.entry;
  if (!entry || entry.representation === "json" || (entry.live && !options.assertLive)) return undefined;
  const binding = VALUE_TYPE_BINDINGS[entry.binding!];
  return binding ? { binding, members: boundMemberArguments(entry, written) } : undefined;
}

/** The parameters of `entry` that bind a member and that the annotation `written`
 *  supplies an argument for, written as a schema. */
function boundMemberArguments(
  entry: ValueTypeEntry,
  written: unknown,
): { parameter: string; member: string; argument: Record<string, unknown> }[] {
  if (typeof written !== "object" || written === null) return [];
  return entry.parameters.flatMap((parameter) => {
    const argument = (written as Record<string, unknown>)[parameter.name];
    return parameter.member !== undefined && typeof argument === "object" && argument !== null
      ? [{ parameter: parameter.name, member: parameter.member, argument: argument as Record<string, unknown> }]
      : [];
  });
}

/** What a value at a slot of a type with members must be — the keyword's own words,
 *  which the analyzer and the kernel replace with the reason once they hold the value. */
function membersMessage(entry: ValueTypeEntry, written: unknown): string {
  const encoding = entry.encoding === undefined ? undefined : PLAIN_ENCODINGS[entry.encoding];
  const constrained = boundMemberArguments(entry, written).map(({ parameter, member, argument }) => {
    return Array.isArray(argument.enum)
      ? `its ${member} one of ${argument.enum.map((item) => String(item)).join(", ")}`
      : `its ${member} as the slot's '${parameter}' argument says`;
  });
  return (
    `must be a ${entry.name}${constrained.length > 0 ? `, ${constrained.join(" and ")}` : ""} — written as ` +
    `its text (${encoding?.form ?? "its plain encoding"}) or as an object of its members ` +
    `(${Object.keys(entry.members!).join(", ")})`
  );
}

/** Why a relative path is refused at a host-path slot, and the two ways to
 *  write one that is not. Shared by the static diagnostic and the runtime
 *  refusal of a relative CEL result. */
export function hostPathRelativeMessage(entry: ValueTypeEntry): string {
  return (
    `must be an absolute ${entry.name} — a relative path names nothing fixed here. Write a ` +
    `file that ships with the module as !module-path <path>, or read a location on the host ` +
    `from a variable declared x-telo-type: ${entry.name}, which resolves a relative value ` +
    `against the working directory`
  );
}

/** The tags whose produced type is this value type, as a closing hint — an
 *  embed's contents are never decoded, so a file is written with its own tag. */
function producingTags(entry: ValueTypeEntry): string {
  const tags = builtinEngines
    .filter((engine) => valueTypeOf(engine.producedType?.())?.name === entry.name)
    .map((engine) => `!${engine.name}`);
  return tags.length === 0 ? "" : `; embed a file with ${tags.join(" or ")}`;
}

/**
 * Register every Telo keyword on an AJV instance: the annotations as no-ops,
 * `x-telo-type` as the one that checks, and the Telo formats.
 *
 * Every AJV instance in the runtime and the analyzer goes through this, so a
 * schema means the same thing wherever it is validated — apart from the one
 * posture {@link TeloKeywordOptions} names, which only static analysis takes.
 */
export function registerTeloKeywords(
  ajv: {
    addKeyword: (keyword: any, definition?: any) => unknown;
    addFormat: (name: string, format: any) => unknown;
    opts: { code: { formats?: unknown } };
  },
  options: TeloKeywordOptions = {},
): void {
  for (const keyword of ANNOTATION_KEYWORDS) ajv.addKeyword(keyword);
  ajv.addKeyword(valueTypeKeyword(options));
  for (const name of TELO_FORMATS.keys()) ajv.addFormat(name, TELO_AJV_FORMATS[name]);
  // `format: regex` is the schema pattern seam's verdict, so the meta-schema's own
  // check of a `pattern` reads RE2 too.
  ajv.addFormat("regex", SCHEMA_REGEX_FORMAT);
  // A standalone validator names every format through this one expression, so it
  // points at the table holding JSON Schema's formats AND Telo's. Set whether or
  // not `ajv-formats` ran first: its own `??=` would otherwise leave a table
  // without the Telo formats, and a cached validator would fail to load them.
  ajv.opts.code.formats = codegen`require("@telorun/analyzer").TELO_AJV_FORMATS`;
}
