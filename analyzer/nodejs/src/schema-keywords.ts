const strings = { type: "string" } as const;

/** The object form of `x-telo-ref` — the keys `readRefSlot` reads. */
const REF_SLOT_OBJECT: Record<string, unknown> = {
  type: "object",
  properties: {
    kind: {
      description: "The kind, or list of kinds, a `!ref` here must name; an abstract accepts every kind that extends it.",
      anyOf: [strings, { type: "array", items: strings }],
    },
    use: {
      description:
        "What the declaring resource does with the target: `schema`, `dependency`, `call`, `detached`, `trigger.inbound` or `trigger.consumer`; a sibling-selected map of these for a slot whose use depends on configuration.",
      anyOf: [strings, { type: "array", items: strings }, { type: "object" }],
    },
    inputs: {
      description: "JSON Pointer to the sibling map of arguments the declaring resource passes the target when it calls it.",
      type: "string",
    },
    inputType: {
      description: "JSON Schema of the arguments the holder passes the target itself, beside the `inputs` map.",
      type: "object",
    },
    restInputs: {
      description: "Where the target inputs neither `inputType` nor `inputs` supplies come from; `data` means they arrive per call.",
      type: "string",
    },
    passes: {
      description:
        "Which input members the call passes the target, and where each comes from: a map from input member to the place it is read.",
      type: "object",
    },
    completedWhen: {
      description: "JSON Pointer to a boolean sibling; when true, the target obtains what the `inputs` map leaves out.",
      type: "string",
    },
    outputType: { description: "JSON Schema the target's output must satisfy.", type: "object" },
    outputTo: {
      description: "Where the target's output goes: `{ slot, member, from?, alsoReadBy? }`, a sibling slot and member, `from` a pointer into the output, `alsoReadBy` a pointer to the sibling field that reads the same output, so a target need not declare the member while that field is written.",
      type: "object",
    },
    throwsThrough: {
      description: "True when failures the target throws propagate through the declaring resource.",
      type: "boolean",
    },
    observes: {
      description: "The need constraints (`version`, `features`) the declaring kind reports on a fulfilment this slot holds.",
      type: "array",
      items: { type: "string", enum: ["version", "features"] },
    },
    callsCoReferrers: {
      description: "`{ kind, slot }`: dispatching the declaring resource also calls the target's other referrers of that kind through that slot.",
      type: "object",
    },
  },
};

/** What `groupBy:` is, in a rule of either family. */
const GROUP_BY = {
  description:
    "Beside `in`: a CEL list of keys, evaluated per element; binds `group`, every element sharing at least one key with `this`, itself included, in written order. The way to compare a list's elements with one another, however long the list.",
  type: "string",
};

/** One entry of `x-telo-resource-rules` — the keys `readResourceRules` reads. */
const RESOURCE_RULE_ENTRY: Record<string, unknown> = {
  type: "object",
  properties: {
    in: {
      description: "JSON Pointer to the collection the rule iterates, with `*` and repeated groups `(…)*`; the rule runs per element, binding `this`, `key` and `ancestors`. Absent, it runs once for the resource.",
      type: "string",
    },
    condition: { description: "The CEL rule, TRUE when it holds, over `self`, `this` and the bindings the other keys add.", type: "string" },
    code: { description: "The rule's own name, carried in the diagnostic's `data.rule`.", type: "string" },
    message: { description: "What a violation tells the author.", type: "string" },
    severity: { description: "`error` (default) or `warning`.", type: "string", enum: ["error", "warning"] },
    groupBy: GROUP_BY,
    resolve: {
      description: "JSON Pointers to this kind's reference slots whose declarations the rule reads in place of the references, one level deep; a repeated group `(…)*` reaches every level of its own fields.",
      type: "array",
      items: strings,
    },
    coReferrers: {
      description: "JSON Pointer to one reference slot of this kind; binds `coReferrers`, the other resources this rule judges whose slot there names the same declaration.",
      type: "string",
    },
    coDeclared: { description: "Takes `true`: binds `coDeclared`, the other resources of the same module this rule judges.", type: "boolean" },
    reachable: {
      description: "`{ kind, use, through }`: iterates, as `this`, every declaration of that kind reached from the resource through slots of those uses. Exclusive with `in`.",
      type: "object",
    },
    kinds: {
      description: "Named lists of kinds a condition asks about with `satisfies(<declaration>, kinds.<name>)`.",
      type: "object",
    },
  },
};

/** One entry of `x-telo-referrer-rules` — the keys `readReferrerRules` reads. */
const REFERRER_RULE_ENTRY: Record<string, unknown> = {
  type: "object",
  properties: {
    referrer: { description: "The kind a referring resource must be for the rule to apply, alias-qualified; absent, any referrer.", type: "string" },
    condition: { description: "The CEL rule, TRUE when it holds, over `self`, `referrer` and the bindings the other keys add.", type: "string" },
    code: { description: "The rule's own name, carried in the diagnostic's `data.rule`.", type: "string" },
    message: { description: "What a violation tells the author.", type: "string" },
    severity: { description: "`error` (default) or `warning`.", type: "string", enum: ["error", "warning"] },
    resolve: {
      description: "JSON Pointers to the referrer's reference slots whose declarations `referrer` reads in place of the references, one level deep; a repeated group `(…)*` reaches every level of its own fields.",
      type: "array",
      items: strings,
    },
    resolveSelf: {
      description: "JSON Pointers to this kind's own reference slots whose declarations `self` reads in place of the references; a repeated group `(…)*` reaches every level of its own fields.",
      type: "array",
      items: strings,
    },
    resolveInputs: {
      description: "JSON Pointers into what the referrer's slot passes this resource (its `x-telo-ref` `passes`), bound as `inputs`.",
      type: "array",
      items: strings,
    },
    in: {
      description: "JSON Pointer to a collection of the declaring resource; the rule runs per element, binding `this`, `key` and `ancestors` (every object around `this`, the resource first and the nearest last, lists left out). Exclusive with `peers`.",
      type: "string",
    },
    groupBy: GROUP_BY,
    peers: {
      description: "JSON Pointer to a collection of the referrer; binds `peers` (the other entries) and `entry`, and the rule runs once per entry.",
      type: "string",
    },
    coReferrers: {
      description: "JSON Pointer to the referrer's reference slot reaching this resource; binds `coReferrers`, the other declarations reaching it through that slot.",
      type: "string",
    },
    kinds: {
      description: "Named lists of kinds a condition asks about with `satisfies(<declaration>, kinds.<name>)`.",
      type: "object",
    },
  },
};

/**
 * The `x-telo-*` annotation vocabulary an author writes inside a manifest's
 * schemas, as data — completion and hover only.
 *
 * The JSON Schema KEYWORDS themselves are the `JsonSchema7` / `KindSchema`
 * fragments (`sdk/builtins/fragments/`), which completion reads off the schema
 * a slot is stamped with, so the validator's rules and the editor's
 * suggestions come from one vocabulary.
 *
 * WHY THE ANNOTATIONS ARE NOT IN THE VALIDATING FRAGMENT. `x-telo-*` keys are
 * offered by completion but deliberately never appear as literal property names
 * in the schema that gets hoisted into a manifest. Several passes walk a
 * definition's schema testing every object for an annotation KEY
 * (the registered copy's kind canonicalization, `validate-ref-slots`,
 * `validate-zone-slots`), and a
 * `properties` map holding a key spelled `x-telo-ref` reads to them as an
 * annotated node — inventing diagnostics about a slot the author never wrote.
 * So the fragment body stays open (`additionalProperties: true`, which admits
 * every annotation) and the annotation vocabulary stays here, on the analyzer
 * side of the boundary, where no manifest walk can reach it.
 *
 * Browser-safe: no Node built-ins.
 */

import { X_TELO_TYPE } from "@telorun/sdk";
import { CEL_EVAL_MODES } from "./eval-mode.js";

/** The annotations read from a DATA schema rather than a kind schema. */
const X_TELO_SENSITIVE = "x-telo-sensitive" as const;
const X_TELO_SPAN_ATTRIBUTE = "x-telo-span-attribute" as const;
const X_TELO_TEXT_CONTEXT = "x-telo-text-context" as const;
const X_TELO_TEXT_VALUES_FOR = "x-telo-text-values-for" as const;
const X_TELO_TEXT_VALUES = "x-telo-text-values" as const;
const X_TELO_PATH_PARAMS_FOR = "x-telo-path-params-for" as const;
const X_TELO_KNOWN_VALUES = "x-telo-known-values" as const;

/** Offered on a kind's own `schema:` and on its input contract alike. */
const KNOWN_VALUES_ENTRY = {
  title: "Known values",
  description:
    "A literal written here must be one of the member names of the map at `keysOf` — a JSON Pointer from the root of the declaration holding the annotation (the resource, or the callee for an input contract), crossing references on the way. `description` points from each member's value to its description. A computed value is never refused; editors offer the names.",
  type: "object",
  required: ["keysOf"],
  properties: { keysOf: { type: "string" }, description: { type: "string" } },
  additionalProperties: false,
};
const X_TELO_IDEMPOTENT_INPUT = "x-telo-idempotent-input" as const;
/** Read on a binding of an `x-telo-context` alone. */
const X_TELO_CONTEXT_EVAL = "x-telo-context-eval" as const;
const X_TELO_CONTEXT_FROM_REFERRER = "x-telo-context-from-referrer" as const;
const X_TELO_CONTEXT_FROM_PATH_TEMPLATE = "x-telo-context-from-path-template" as const;
const X_TELO_CONTEXT_NULLABLE_WHEN = "x-telo-context-nullable-when" as const;
const X_TELO_CONTEXT_ITEM_FILLS = "x-telo-context-item-fills" as const;
const X_TELO_CONTEXT_WITHHELD = "x-telo-context-withheld" as const;
const X_TELO_CONTEXT_PARTIAL = "x-telo-context-partial" as const;
const X_TELO_CAUGHT_MEMBER = "x-telo-caught-member" as const;
import { ANNOTATION_KEYWORDS } from "./value-type-keyword.js";
import { TOPOLOGY_ROLES } from "./topology-role.js";

/**
 * The `x-telo-*` annotation vocabulary — completion and hover only.
 *
 * TOTAL over {@link ANNOTATION_KEYWORDS} plus `x-telo-type`, which is what makes
 * it a description of the existing list rather than a second copy of it: adding
 * an annotation without a completion entry is a compile error here, and the
 * first draft of this map — hand-written — had already silently dropped four
 * annotations that live stdlib manifests use.
 *
 * Values are intentionally loose. What an annotation MEANS is checked by the
 * pass that owns it (`validate-ref-slots`, `validate-zone-slots`,
 * `validate-value-type-slots`), which reports in that annotation's own
 * vocabulary; restating the shape here would give one mistake two diagnostics
 * that disagree about what is wrong.
 *
 * A KNOWN BLIND SPOT, and not an oversight: several annotations
 * (`x-telo-context`, `x-telo-error-context`, `x-telo-step-context`) hold JSON
 * Schema themselves, and cannot be typed by the fragment this file feeds. A
 * literal `x-telo-*` key inside a hoisted `properties` map reads to the
 * annotation walkers as an annotated node, so the vocabulary has to stay out of
 * anything that enters a manifest — which leaves an annotation's VALUE with
 * neither validation nor completion. Closing it needs the walkers to distinguish
 * a schema describing an annotation from an annotation, which nothing does yet.
 */
export const TELO_SCHEMA_ANNOTATIONS: Record<
  // Exhaustive over the kind vocabulary, so adding a keyword without an entry is
  // a compile error. `x-telo-sensitive` and `x-telo-span-attribute` are
  // excluded because they belong to the DATA vocabulary below — they are read
  // from a contract, not from a kind's own `schema:` — and offering them here
  // would put them on the one schema where nothing reads them.
  | Exclude<
      (typeof ANNOTATION_KEYWORDS)[number],
      | typeof X_TELO_SENSITIVE
      | typeof X_TELO_SPAN_ATTRIBUTE
      | typeof X_TELO_TEXT_CONTEXT
      | typeof X_TELO_CONTEXT_EVAL
      | typeof X_TELO_CONTEXT_FROM_REFERRER
      | typeof X_TELO_CONTEXT_WITHHELD
      | typeof X_TELO_CONTEXT_PARTIAL
      | typeof X_TELO_CONTEXT_FROM_PATH_TEMPLATE
      | typeof X_TELO_CONTEXT_NULLABLE_WHEN
      | typeof X_TELO_CONTEXT_ITEM_FILLS
      | typeof X_TELO_CAUGHT_MEMBER
      | typeof X_TELO_IDEMPOTENT_INPUT
    >
  | typeof X_TELO_TYPE,
  Record<string, unknown>
> = {
  "x-telo-eval": {
    title: "Evaluation mode",
    description:
      "When CEL in this field (`!cel`, `!interpolate`) is evaluated: `compile` at load, `runtime` per invocation. `accessor` is never evaluated — the field holds a `!path`, a plain chain rooted at one of its `x-telo-context` bindings, or a literal, and the controller receives it as a binding. `{ mode: delegated, environment: <Alias>.<Name> }` hands the expression to whoever consumes the resource's output: it is type-checked against the field's bindings and what the named `Telo.CelEnvironment` supplies, and the controller receives its source. A CEL-bearing field MUST declare one, or the expression is read as a literal.",
    anyOf: [
      { type: "string", enum: ["compile", "runtime", "accessor"] },
      {
        type: "object",
        required: ["mode", "environment"],
        properties: { mode: { const: "delegated" }, environment: { type: "string" } },
        additionalProperties: false,
      },
    ],
  },
  "x-telo-browser-export": {
    title: "Browser export",
    description:
      "This string names an export of a browser entry. `entry` is a JSON Pointer, relative to the enclosing object, to the sibling string holding the entry's specifier — one the module declaring the resource lists under `exports.browser`. `abi` lists the generations the kind accepts and `external` the specifiers it supplies; the named entry's own `abi` and `external` are held to them.",
    type: "object",
    required: ["entry"],
    properties: {
      entry: { type: "string" },
      abi: { type: "array", minItems: 1, items: { type: "string" } },
      external: { type: "array", items: { type: "string" } },
    },
    additionalProperties: false,
  },
  "x-telo-application-source": {
    title: "Child application source",
    description:
      "This string names the source of a child application the resource runs — a path relative to the declaring module or a published module reference, never computed. Each key names one of the child's declaration blocks and holds a JSON Pointer, from the resource root, to the map that supplies it; `telo check` follows the source and holds every key of each map to what the child declares.",
    type: "object",
    properties: {
      variables: { type: "string" },
      secrets: { type: "string" },
      ports: { type: "string" },
      needs: { type: "string" },
    },
    additionalProperties: false,
  },
  "x-telo-ref": {
    title: "Reference slot",
    description:
      "This field holds a `!ref` to a resource — plus what the declaring resource DOES with it (`use`), which is what every topology analysis reads.",
    anyOf: [{ type: "string" }, REF_SLOT_OBJECT],
  },
  "x-telo-referrer-rules": {
    title: "Referrer rules",
    description:
      "Requirements on whoever REFERENCES a resource of this kind, as CEL over `self` (the referenced resource) and `referrer` (the one that reaches it). `condition` is TRUE when the rule holds; a violation is reported under the rule's `code`.",
    type: "array",
    items: REFERRER_RULE_ENTRY,
  },
  "x-telo-type": {
    title: "Value type",
    description:
      "What the value IS beyond JSON's types: `Telo.Bytes`, `Telo.Stream`, `Telo.TcpPort`, … Optionally parameterized (`{ name: Telo.Stream, of: Telo.Bytes }`).",
    anyOf: [{ type: "string" }, { type: "object" }],
  },
  "x-telo-scope": {
    title: "Execution scope",
    description:
      "JSON Pointer(s) to the regions whose `!ref`s resolve against this field's inline resources, created on entry and torn down on exit; the object form `{ regions, openedBy: dispatch }` also binds the opening invocation's `inputs` in the resources' creation-time fields. Legal only on a named top-level property of the resource.",
    anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }, { type: "object" }],
  },
  "x-telo-context": {
    title: "CEL context",
    description:
      "The CEL variables in scope inside this field, as a JSON Schema. At the schema root, in scope at every CEL site of the resource without marking any field as evaluated, and inherited by an `extends` child without `base:`; one with `base:` inherits its `additionalProperties` alone. `additionalProperties` says what every other root reads as: from where the resource is placed (`x-telo-context-from-referrer: \"*\"`), or refused with a reason (`x-telo-context-withheld` alone).",
    type: "object",
  },
  "x-telo-error-context": {
    title: "Error context",
    description: "Schema of the `error` CEL variable inside this field, at any nesting depth.",
    type: "object",
  },
  "x-telo-step-context": {
    title: "Step context",
    description:
      "On a step array: how to build typed `steps.<name>.result` from each item's invoked resource.",
    type: "object",
  },
  "x-telo-schema-from": {
    title: "Schema from",
    description: "Derive this field's validation schema from a sibling ref's definition schema.",
    type: "string",
  },
  "x-telo-schema-map": {
    title: "Schema map",
    description:
      "On the field a projection keys on: the JSON Schema node each of its values means. A lookup, never a computed expression.",
    type: "object",
  },
  "x-telo-schema-projection": {
    title: "Schema projection",
    description:
      "How a collection of typed entries projects to a JSON Schema object — which collection, which field keys it, and which fields modify it. Belongs on the kind DOCUMENT, beside 'schema:' rather than inside it, because it describes the whole declaration and not one field; written here it still works and is reported so it can be moved.",
    type: "object",
  },
  "x-telo-resource-rules": {
    title: "Resource rules",
    description:
      "Relationships between this kind's own fields that JSON Schema cannot state, as CEL over `self` (the resource) and `this` (the element `in:` iterates, or each declaration a `reachable:` walk finds); with `in:`, `ancestors` is every object around `this`, the resource first and the nearest last. `condition` is TRUE when the rule holds.",
    type: "array",
    items: RESOURCE_RULE_ENTRY,
  },
  "x-telo-schema-projection-from": {
    title: "Schema projection from",
    description:
      "Replace this node with the projection of the declaration at the named field — a JSON Pointer that crosses references, or `{ from, pick?, omit? }` to select one entry or drop some. On a kind document, beside `schema:`: every declaration of the kind projects as that derivation.",
    anyOf: [{ type: "string" }, { type: "object" }],
  },
  [X_TELO_KNOWN_VALUES]: KNOWN_VALUES_ENTRY,
  "x-telo-namespaces-from": {
    title: "Namespaces from",
    description:
      "On a string declaring `format: xpath` or `format: xslt-pattern`: a JSON Pointer from the resource root to the map binding the namespace prefixes the selector writes, each key a prefix. A prefixed name the map does not declare is refused at the selector; `xml` needs no entry.",
    type: "string",
  },
  "x-telo-returns-from": {
    title: "Returns from",
    description:
      "The CEL value here is a function's result: it must satisfy the `returns:` declaration at the named root field.",
    type: "string",
  },
  "x-telo-unbound-calls": {
    title: "Unbound calls",
    description:
      "Expressions here are evaluated where no module function is bound, so a module call in them is refused. On a string field, the field's plain text is itself such an expression. The value is the reason the diagnostic quotes.",
    type: "string",
  },
  "x-telo-value-schema-from": {
    title: "Value schema from",
    description:
      "The value here must satisfy the type declared at the named location — a field of the resource, or a JSON Pointer from its root that may cross a reference and range over every item of a list or value of a map with '*'; `{ from, member }` holds it to one property of that type, and a list of locations holds it to every type each reaches. `{ from, when }` asks for the type only where every condition `{ at, matches, absent }` holds: the value at `at`, a JSON Pointer from the same root, passes the JSON Schema `matches`, or with `absent: true` nothing is there. A `*` that `at` shares with `from` is the same element, and a value not known yet asks for nothing. On a configuration slot every such slot is checked, not only the branch a given input selects; inside inputType / outputType the node is typed by every type the locations reach.",
    anyOf: [{ type: "string" }, { type: "object" }, { type: "array", items: { anyOf: [{ type: "string" }, { type: "object" }] } }],
  },
  "x-telo-bindings-from": {
    title: "Bindings from",
    description: "Merge the names declared in the named field's map into this field's CEL scope.",
    type: "string",
  },
  "x-telo-context-from": {
    title: "Context from",
    description: "Merge the navigated value as a property map into this context node.",
    type: "string",
  },
  "x-telo-context-from-root": {
    title: "Context from root",
    description:
      "Replace this context node's schema with the value navigated from the manifest root. When the path holds nothing, the node keeps the schema keywords it declares itself.",
    type: "string",
  },
  "x-telo-context-from-ref-kind": {
    title: "Context from ref kind",
    description: "Type this node from a referenced kind's declared `inputType` / `outputType`.",
    type: "string",
  },
  "x-telo-context-ref-from": {
    title: "Context ref from",
    description:
      "A path read from the object holding the region — data segments to a reference slot, then on past each slot into the declaration it names — typing this node from the field it ends on, falling back to the kind's; or a list of paths, the first that names something typing it. Where the path holds nothing the node keeps its own keywords, and beside `x-telo-context-withheld` it is withheld where no path names anything.",
    anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
  },
  "x-telo-context-parameters-from": {
    title: "Context parameters from",
    description:
      "Merge the named ordered parameter list (`[{ name, schema, nullable?, optional? }]`) into this context node — one binding per parameter, typed from its schema, and the node closed so a typo below one is reported.",
    type: "string",
  },
  "x-telo-context-element-from": {
    title: "Context element from",
    description: "Type this binding from the ELEMENT of a sibling collection expression.",
    type: "string",
  },
  "x-telo-context-element-from-item": {
    title: "Context element from item",
    description:
      "Type this binding from the ELEMENT of the collection the named field of the enclosing array item points at — a plain chain rooted at another binding of this context, or at inputs. Untyped when the chain does not resolve to a collection.",
    type: "string",
  },
  "x-telo-context-collection-from": {
    title: "Context collection from",
    description:
      "Type this binding from a sibling collection expression itself. Withheld when the collection is live — re-exposing a cursor being drained is what no member-access rule catches.",
    type: "string",
  },
  "x-telo-provides-zone": {
    title: "Provides zone",
    description:
      "This resource opens an execution zone; the annotated value is the CORRELATION KEY, never the zone (a zone is identified by the kind that provides it).",
    anyOf: [{ type: "boolean" }, { type: "string" }],
  },
  "x-telo-requires-zone": {
    title: "Requires zone",
    description:
      "This resource must be reached through the named providing kind's body — or, with `attributes` and no `zone`, through any zone declaring them — optionally correlated through an ordered pointer list.",
    anyOf: [{ type: "string" }, { type: "object" }],
  },
  "x-telo-zone-enlists": {
    title: "Zone enlists",
    description:
      "At a kind's schema root: a zone keyed on an instance of this kind is also keyed on what these self-relative pointers name (`/connection`), so work on that resource joins the zone.",
    anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
  },
  "x-telo-widget": {
    title: "Editor widget",
    description: "Render this field with a richer control — `code` gives a Monaco editor.",
    type: "string",
    enum: ["code"],
  },
  "x-telo-topology-role": {
    title: "Topology role",
    description:
      "Names this field's part in the kind's structure — a step body and how its statements nest, an entry list and what identifies (`matcher`) and dispatches (`handler`) each entry. A top-level `matcher` labels the kind's trigger slots outside its entry lists.",
    type: "string",
    enum: [...TOPOLOGY_ROLES],
  },
  "x-telo-inline": {
    title: "Inline",
    description: "Renders this field's value inline in the editor rather than behind an accordion.",
    type: "boolean",
  },
  "x-telo-outcome-list": {
    title: "Outcome list",
    description: "Marks an array of conditional response-rendering entries (`returns:`).",
    anyOf: [{ type: "boolean" }, { type: "string" }],
  },
  "x-telo-text-keys": {
    title: "Text keys",
    description:
      "On the schema root: the keyed text sets this kind's resources show, each an alias-qualified kind a `Telo.KeyedTranslations` document declares (`[<Alias>.Translations]`). Written anywhere else, or naming any other kind, it is refused.",
    type: "array",
    items: { type: "string" },
  },
  [X_TELO_TEXT_VALUES]: {
    title: "Text values",
    description:
      "On a `Text` or `Message` node: the values whoever shows the text formats it with, by name, each typed as a string or a number (`{}` for none). A placeholder or plural selector the text reads that is not one of them is refused where the text is written.",
    type: "object",
  },
  [X_TELO_TEXT_VALUES_FOR]: {
    title: "Text values for",
    description:
      "This object holds the values of a message: a JSON Pointer, relative to the enclosing value (for a callable parameter, the call's arguments keyed by parameter name), to the `Text` they bind. Every placeholder and plural selector of that text must be one of its keys, holding a string or a number.",
    type: "string",
  },
  [X_TELO_PATH_PARAMS_FOR]: {
    title: "Path params for",
    description:
      "This map binds the variables of a path template, each key a `{name}` segment. `template` is a JSON Pointer, relative to the enclosing object, to the field holding the template; `through` names the field of the declaration a reference there names that holds it. A variable no entry binds, an entry naming no variable, and a brace that is not a whole segment are refused; an expression at the template field is never expanded, so every entry is unused.",
    type: "object",
    required: ["template"],
    properties: { template: { type: "string" }, through: { type: "string" } },
    additionalProperties: false,
  },
  "x-telo-retry-for": {
    title: "Retry for",
    description:
      "What the retry policy at this field re-attempts. `slot` is a JSON Pointer to the reference slot " +
      "of this kind whose dispatch it repeats, and `codes` lists the codes the kind raises into that loop " +
      "itself, each with a `description` and an optional `data` schema: `telo check` then judges " +
      "`nonRetryable` and types `retryAfter`'s `error` as in a step's own retry. Without `slot` the policy " +
      "repeats the resource's own call, or the calls made through it. `honorsRetryable: true` promises that " +
      "the loop stops once an attempt may have taken effect, so a retry over a kind marking its codes " +
      "`retryable: true` is accepted; `{ unless: /<field> }` withdraws it where that field is written.",
    type: "object",
  },
  "x-telo-serializable": {
    title: "Serializable",
    description:
      "On a slot holding a shape (a reference slot with `use: schema`, or a JSON-Schema-valued field): " +
      "`true` — values of that shape are stored or serialized, so it may hold no live value at any depth; " +
      "`multipart/form-data` — they are sent as a multipart body, so only a top-level byte stream, or a " +
      "top-level list of them, may be live. A shape holding any other is refused where the resource names " +
      "it, and when the resource is created.",
    enum: [true, "multipart/form-data"],
  },
  "x-telo-raises": {
    title: "Raises",
    description:
      "On a field: wherever a resource holds a value here, the kind raises these codes itself, " +
      "each declared in its `throws.codes`. They reach the catch lists of the object holding the " +
      "field, every list of what it reaches through a `throwsThrough` slot and every scope list " +
      "above those — each list receiving the codes its own `x-telo-catches-for.raises` names — and " +
      "type a catch-all there. On an input (a property of `inputType`): the kind raises these codes " +
      "only at a call that writes the input, so only such a call owes them — or one whose inputs " +
      "cannot be read — while a `catches:` entry may name them either way.",
    type: "array",
    items: { type: "string" },
  },
  "x-telo-catches-for": {
    title: "Catches for",
    description:
      "Whose failures this catch list renders: a sibling field naming the handler, " +
      "or the EMPTY string for everything this resource drives — a scope-level list, " +
      "which owes coverage of nothing itself and answers for every site it encloses. " +
      "The object form `{ slot, raises }` also names the codes the kind raises into the " +
      "list itself, each declared in its own `throws.codes`: entries here and on every " +
      "list above may name them, and no site owes their coverage.",
    oneOf: [
      { type: "string" },
      {
        type: "object",
        additionalProperties: false,
        required: ["slot"],
        properties: {
          slot: { type: "string" },
          raises: { type: "array", items: { type: "string" } },
        },
      },
    ],
  },
};

const FROM_REFERRER_ENTRY = {
  title: "Context from referrer",
  description:
    "Type this node from what the path (`<binding>[/<member>…]`) names in the scope at each slot referencing the resource — a field's record from the form holding it, a route's `request/principal` from its mounts — read at the site's own eval mode. Each referrer's type replaces the node's own keywords; judged once per distinct referrer type; with no referrer, or one whose scope lacks the path, the node is what it declares itself.",
  type: "string",
};

const FROM_PATH_TEMPLATE_ENTRY = {
  title: "Context from path template",
  description:
    "Type this node as the variables of the path template at the relative pointer (`0/path`, from the object holding the region's field): a closed object with one required string per `{name}` segment. Where the field holds no template, the node is an open map of strings.",
  type: "string",
};

const WITHHELD_ENTRY = {
  title: "Context withheld",
  description:
    "This node is named here and holds no value: every expression reading it — a null test, `has()` and an accessor chain included — is refused with this reason, naming the referrer that withholds it when the mark arrived through `x-telo-context-from-referrer`. Alone on the `additionalProperties` of an `x-telo-context` it refuses every root the region does not declare. Beside `x-telo-context-from-referrer` it is the node's reading wherever no referrer types it. Written beside `x-telo-context-eval`, `x-telo-context-from-referrer`, `x-telo-context-partial`, `title` and `description` only.",
  type: "string",
  minLength: 1,
};

const PARTIAL_ENTRY = {
  title: "Context partial",
  description:
    "This node is some of a record's members: the object type its typing annotation (`x-telo-context-from`, `-from-root`, `-from-referrer`, …) or its own `properties` give it, with every member optional and nullable — an unknown member is still refused, and a read beneath a member must be guarded. Takes only `true`.",
  type: "boolean",
  const: true,
};

const NULLABLE_WHEN_ENTRY = {
  title: "Context nullable when",
  description:
    "This node may be null where the resource's value at `at` — a relative JSON pointer from the context holder, schema defaults filling a member whose object is present — passes the JSON Schema `matches`, or, with `absent: true`, where nothing is there. A value not known before it runs counts as passing. Null is added to whatever type the node resolves to.",
  type: "object",
  required: ["at", "absent"],
  properties: {
    at: { type: "string" },
    matches: { type: "object" },
    absent: { type: "boolean" },
  },
  additionalProperties: false,
};

/**
 * Annotations read on a BINDING — a property of an `x-telo-context` — and
 * nowhere else, offered there alone.
 */
export const TELO_CONTEXT_BINDING_ANNOTATIONS: Record<
  | typeof X_TELO_CONTEXT_EVAL
  | typeof X_TELO_CONTEXT_FROM_REFERRER
  | typeof X_TELO_CONTEXT_FROM_PATH_TEMPLATE
  | typeof X_TELO_CONTEXT_NULLABLE_WHEN
  | typeof X_TELO_CONTEXT_WITHHELD
  | typeof X_TELO_CONTEXT_PARTIAL
  | typeof X_TELO_CONTEXT_ITEM_FILLS,
  Record<string, unknown>
> = {
  [X_TELO_CONTEXT_FROM_REFERRER]: FROM_REFERRER_ENTRY,
  [X_TELO_CONTEXT_FROM_PATH_TEMPLATE]: FROM_PATH_TEMPLATE_ENTRY,
  [X_TELO_CONTEXT_NULLABLE_WHEN]: NULLABLE_WHEN_ENTRY,
  [X_TELO_CONTEXT_WITHHELD]: WITHHELD_ENTRY,
  [X_TELO_CONTEXT_PARTIAL]: PARTIAL_ENTRY,
  [X_TELO_CONTEXT_ITEM_FILLS]: {
    title: "Context item fills",
    description:
      "On a binding of a region declared on a list: which member of the binding each item fills, the first pointer yielding a string (`''` the item itself, `/property` its `property`, read through a reference). Items reading each other's members in a cycle are refused.",
    type: "array",
    minItems: 1,
    items: { type: "string" },
  },
  [X_TELO_CONTEXT_EVAL]: {
    title: "Context eval modes",
    description:
      "The eval modes this binding exists at: `compile`, `runtime`, `accessor`, `delegated`, or a list of them. Absent, every mode. At a site of another mode the binding is out of scope — `accessor` alone keeps it out of every evaluated expression, and a binding without `accessor` cannot root an accessor field's chain.",
    anyOf: [
      { type: "string", enum: CEL_EVAL_MODES },
      { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: CEL_EVAL_MODES } },
    ],
  },
};

/**
 * Annotations read on the `additionalProperties` of an `x-telo-context` — what
 * every root the region does not declare reads as — and offered there alone.
 */
export const TELO_CONTEXT_UNDECLARED_ANNOTATIONS: Record<
  | typeof X_TELO_CONTEXT_FROM_REFERRER
  | typeof X_TELO_CONTEXT_WITHHELD
  | typeof X_TELO_CONTEXT_EVAL
  | typeof X_TELO_CONTEXT_PARTIAL,
  Record<string, unknown>
> = {
  [X_TELO_CONTEXT_FROM_REFERRER]: {
    title: "Every root from the placements",
    description:
      "`\"*\"`: a root nothing at the site binds is read from each slot placing the resource, typed by the region binding it there and passed on by every kind declaring this. Roots of the kernel (`variables`, `resources`, `steps`, …) never travel. Takes `x-telo-context-withheld` beside it, which refuses a root some placement does not bind.",
    const: "*",
  },
  [X_TELO_CONTEXT_WITHHELD]: {
    title: "Undeclared roots withheld",
    description:
      "Why a root the region does not declare is refused. Alone, every one is — those a region enclosing it binds included; beside `x-telo-context-from-referrer: \"*\"`, each one some placement of the resource does not bind.",
    type: "string",
    minLength: 1,
  },
  [X_TELO_CONTEXT_EVAL]: TELO_CONTEXT_BINDING_ANNOTATIONS[X_TELO_CONTEXT_EVAL],
  [X_TELO_CONTEXT_PARTIAL]: PARTIAL_ENTRY,
};

/**
 * Annotations read on a MEMBER of a context binding — a node reached through
 * `properties` from a binding of an `x-telo-context` — and offered there alone.
 */
export const TELO_CONTEXT_MEMBER_ANNOTATIONS: Record<
  | typeof X_TELO_CAUGHT_MEMBER
  | typeof X_TELO_CONTEXT_FROM_REFERRER
  | typeof X_TELO_CONTEXT_FROM_PATH_TEMPLATE
  | typeof X_TELO_CONTEXT_NULLABLE_WHEN
  | typeof X_TELO_CONTEXT_WITHHELD
  | typeof X_TELO_CONTEXT_PARTIAL,
  Record<string, unknown>
> = {
  [X_TELO_CONTEXT_FROM_REFERRER]: FROM_REFERRER_ENTRY,
  [X_TELO_CONTEXT_FROM_PATH_TEMPLATE]: FROM_PATH_TEMPLATE_ENTRY,
  [X_TELO_CONTEXT_NULLABLE_WHEN]: NULLABLE_WHEN_ENTRY,
  [X_TELO_CONTEXT_WITHHELD]: WITHHELD_ENTRY,
  [X_TELO_CONTEXT_PARTIAL]: PARTIAL_ENTRY,
  [X_TELO_CAUGHT_MEMBER]: {
    title: "Caught member",
    description:
      "On a member of a catch list's context binding: this member carries the caught failure's `code` (a string, which a `when:` compares with a code to prove coverage) or its `data` (typed, inside each entry, from the data the codes that entry matches declare). Read only in the `x-telo-context` of a field annotated `x-telo-outcome-list: catches`.",
    type: "string",
    enum: ["code", "data"],
  },
};

/**
 * Annotations that belong on a DATA schema — an `inputType` / `outputType`
 * contract — rather than on a kind's own `schema:`.
 *
 * Split out because {@link TELO_SCHEMA_ANNOTATIONS} is offered only where the
 * fragment is `KindSchema`, which is a kind's CONFIGURATION. `x-telo-sensitive`
 * (and `x-telo-span-attribute` beside it) is read from the opposite place: the kernel resolves it off a bound contract,
 * which stamps `JsonSchema7`. Offering it from the kind vocabulary alone put it
 * on the one schema where nothing reads it and withheld it from the two where it
 * is the whole mechanism.
 */
export const TELO_DATA_SCHEMA_ANNOTATIONS: Record<
  | typeof X_TELO_SENSITIVE
  | typeof X_TELO_SPAN_ATTRIBUTE
  | typeof X_TELO_TEXT_CONTEXT
  | typeof X_TELO_TEXT_VALUES
  | typeof X_TELO_TEXT_VALUES_FOR
  | typeof X_TELO_PATH_PARAMS_FOR
  | typeof X_TELO_KNOWN_VALUES
  | typeof X_TELO_IDEMPOTENT_INPUT,
  Record<string, unknown>
> = {
  [X_TELO_KNOWN_VALUES]: KNOWN_VALUES_ENTRY,
  [X_TELO_IDEMPOTENT_INPUT]: {
    title: "Idempotent input",
    description:
      "Supplying this input makes a repeated call safe, so it discharges the kind's `repeated` violation. `true`: any stable value does — the provider's own key. `{ enum }`: one of these literals does — a safe method; `defaultAt` is a JSON Pointer from the resource's root to the field a call leaving the input out falls back to, or a list of them, highest precedence first. An input with its own `default` takes no `defaultAt`. Read on a top-level member of an input contract, or on a member of the items of a top-level list.",
    anyOf: [
      { type: "boolean", const: true },
      {
        type: "object",
        required: ["enum"],
        properties: {
          enum: { type: "array", minItems: 1, items: { type: ["string", "number", "boolean"] } },
          defaultAt: {
            anyOf: [
              { type: "string", pattern: "^/" },
              { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", pattern: "^/" } },
            ],
          },
        },
        additionalProperties: false,
      },
    ],
  },
  [X_TELO_TEXT_CONTEXT]: {
    title: "Text context",
    description:
      "The context of this node's `title`, `description` and enum labels: what tells the same words used elsewhere apart, so a catalog entry translates them here only. Read on a data schema — a named shape, a contract, a status block, a callable's parameters and result.",
    type: "string",
    minLength: 1,
  },
  [X_TELO_TEXT_VALUES]: {
    title: "Text values",
    description:
      "On a `Text` or `Message` node: the values whoever shows the text formats it with, by name, each typed as a string or a number (`{}` for none). A placeholder or plural selector the text reads that is not one of them is refused where the text is written.",
    type: "object",
  },
  [X_TELO_TEXT_VALUES_FOR]: {
    title: "Text values for",
    description:
      "This object holds the values of a message: a JSON Pointer, relative to the enclosing value (for a callable parameter, the call's arguments keyed by parameter name), to the `Text` they bind. Every placeholder and plural selector of that text must be one of its keys, holding a string or a number.",
    type: "string",
  },
  [X_TELO_PATH_PARAMS_FOR]: {
    title: "Path params for",
    description:
      "This map binds the variables of a path template, each key a `{name}` segment. `template` is a JSON Pointer, relative to the enclosing object, to the field holding the template; `through` names the field of the declaration a reference there names that holds it. A variable no entry binds, an entry naming no variable, and a brace that is not a whole segment are refused; an expression at the template field is never expanded, so every entry is unused.",
    type: "object",
    required: ["template"],
    properties: { template: { type: "string" }, through: { type: "string" } },
    additionalProperties: false,
  },
  [X_TELO_SENSITIVE]: {
    title: "Sensitive",
    description:
      "This value is auth material or equivalent: carry it as `[redacted]` in trace payloads and on the debug wire rather than verbatim. Read only from a resource's declared `inputType` / `outputType`.",
    type: "boolean",
  },
  [X_TELO_SPAN_ATTRIBUTE]: {
    title: "Span attribute",
    description:
      "Put this scalar property's value on the resource's dispatch span under this attribute name (e.g. `telo.check.exit_code`). Read only from a resource's declared `inputType` / `outputType`, on a property reached through `properties`.",
    type: "string",
  },
};
