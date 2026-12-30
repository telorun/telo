import type { AddressSpec } from "./address-expansion.js";
import type { JsonSchema } from "./model-schema.js";
import { propertiesOf } from "./model-schema.js";
import type { Binding } from "./row-binding.js";

/** What a renderer is given of a component's properties: a value, or an address where the export declares one. */
export type ComponentProps = Record<string, Binding | AddressSpec>;

/** The shape a property is declared with to be an address of the application, by its canonical name. */
const REQUEST_TARGET = "telo:Ui/RequestTarget";

/** The properties an export declares as an address: those whose own schema is a `$ref` to `Ui.RequestTarget`. */
export function addressProperties(schema: JsonSchema): ReadonlySet<string> {
  return new Set(propertiesOf(schema).flatMap(([name, property]) => (property.$ref === REQUEST_TARGET ? [name] : [])));
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** The members of a map as written, each a binding; nothing for a value that is no map, or a computed one. */
function membersOf(binding: Binding | undefined): Record<string, Binding> | undefined {
  if (binding === undefined) return undefined;
  if ("map" in binding) return binding.map;
  if (!("value" in binding) || !isRecord(binding.value)) return undefined;
  return Object.fromEntries(Object.entries(binding.value).map(([name, value]) => [name, { value }]));
}

/** A value as the CEL text that yields it. */
function sourceOf(binding: Binding): string {
  if ("expression" in binding) return `(${binding.expression})`;
  if ("map" in binding) return `{${Object.entries(binding.map).map(([name, member]) => `${JSON.stringify(name)}: ${sourceOf(member)}`).join(", ")}}`;
  if ("list" in binding) return `[${binding.list.map(sourceOf).join(", ")}]`;
  return JSON.stringify(binding.value);
}

/**
 * One address as the kernel delivers it at a property: a text, a path with its
 * parameters, or an expression yielding either. An address whose parameters are
 * one expression is delivered as the expression yielding the whole of it.
 */
function addressOf(written: Binding): AddressSpec {
  const members = membersOf(written);
  if (members === undefined) return { path: written, pathParams: {}, queryParams: {} };
  const { path, pathParams, queryParams } = members;
  if ([pathParams, queryParams].some((each) => each !== undefined && "expression" in each)) {
    return { path: { expression: sourceOf(written) }, pathParams: {}, queryParams: {} };
  }
  return { path: path!, pathParams: membersOf(pathParams) ?? {}, queryParams: membersOf(queryParams) ?? {} };
}

/** The properties written at a placement of a component, each declared address as its spec. */
export function componentProps(written: Record<string, Binding> | null | undefined, addresses: ReadonlySet<string>): ComponentProps {
  return Object.fromEntries(Object.entries(written ?? {}).map(([name, binding]) => [name, addresses.has(name) && isRecord(binding) ? addressOf(binding) : binding]));
}
