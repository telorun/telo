/**
 * Which calls bind a name, and where that name is in scope.
 *
 * The comprehension macros and `cel.bind` introduce identifiers that are written as
 * ordinary arguments: in `xs.map(i, i + 1)` the first `i` declares a name and the
 * second reads it, and `m.all(k, v, v > 0)` declares two. Nothing expands these calls in
 * the front end, so the free variables of an expression cannot be found without knowing
 * this — otherwise `i` would be reported as a name the expression reads from its
 * environment.
 *
 * It is DATA — the macro catalog, `signatures/macros.json`, which the Rust engine reads
 * too — so the checker and a backend lower exactly the forms the free-variable query
 * already accounts for. An arity the catalog does not list binds nothing: inventing a
 * binding for one would hide a name from a reader of the query.
 */

import catalog from "./signatures/macros.json" with { type: "json" };

/** Where a macro's call form is written: on a value, as a global, or on a reserved namespace. */
export type MacroForm = "receiver" | "global" | "namespace";

/** What a receiver macro is written on. */
export type MacroReceiver = "list" | "map" | "optional";

/** The library a macro comes from; every one of them is always on but `optional`. */
export type MacroLibrary = "cel-spec" | "optional" | "bindings" | "two-variable-comprehensions";

/** One macro form of the catalog, by name and arity. */
export interface MacroDefinition {
  readonly name: string;
  readonly form: MacroForm;
  /** The reserved namespace a `namespace` form is written on. */
  readonly namespace?: string;
  readonly arity: number;
  /** The argument positions that declare a name. */
  readonly variables: readonly number[];
  /** The argument positions evaluated with those names in scope. */
  readonly scoped: readonly number[];
  readonly receivers: readonly MacroReceiver[];
  /** How each receiver's form reads, for display. */
  readonly signatures: readonly string[];
  readonly library: MacroLibrary;
  readonly summary: string;
}

/** Every macro the engines expand, in the catalog's order. */
export const MACRO_DEFINITIONS: readonly MacroDefinition[] = catalog.macros as readonly MacroDefinition[];

export interface ComprehensionBinding {
  /** The arguments that are the bound names, in order. */
  readonly variables: readonly number[];
  /** The arguments evaluated with those names in scope. */
  readonly scopedArguments: readonly number[];
}

const RECEIVER_MACROS = new Map<string, ComprehensionBinding>();
const NAMESPACE_MACROS = new Map<string, ComprehensionBinding>();
for (const macro of MACRO_DEFINITIONS) {
  if (macro.variables.length === 0) continue;
  const binding: ComprehensionBinding = { variables: macro.variables, scopedArguments: macro.scoped };
  if (macro.form === "receiver") RECEIVER_MACROS.set(`${macro.name}/${macro.arity}`, binding);
  else if (macro.form === "namespace") NAMESPACE_MACROS.set(`${macro.namespace}.${macro.name}/${macro.arity}`, binding);
}

/**
 * Every form that binds a value into a body, as the table keys them — the receiver macros and
 * `cel.bind`.
 *
 * It is here because the table is the only enumeration of them there is, and two places that
 * list the binding forms is how one of them comes to be missing a form: a value entering a
 * body is a door a host value comes through, and `tests/evaluate.test.ts` holds this list to a
 * probe per form, so a new form cannot be added without being guarded.
 */
export const BINDING_FORMS: readonly string[] = [
  ...RECEIVER_MACROS.keys(),
  ...NAMESPACE_MACROS.keys(),
];

export function receiverMacroBinding(name: string, arity: number): ComprehensionBinding | undefined {
  return RECEIVER_MACROS.get(`${name}/${arity}`);
}

export function namespaceMacroBinding(
  namespace: string,
  name: string,
  arity: number,
): ComprehensionBinding | undefined {
  return NAMESPACE_MACROS.get(`${namespace}.${name}/${arity}`);
}

/**
 * The names a binding call declares, in order — or nothing when an argument at a binding
 * position is not a name, which the macro-shape pass reports.
 */
export function boundNames(
  args: readonly { readonly kind: string }[],
  binding: ComprehensionBinding,
): readonly string[] | undefined {
  const names: string[] = [];
  for (const at of binding.variables) {
    const argument = args[at] as { kind: string; name?: string } | undefined;
    if (argument?.kind !== "ident") return undefined;
    names.push(argument.name!);
  }
  return names;
}
