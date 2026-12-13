import { parseFieldPath } from "@telorun/sdk";
import { isRecord } from "../../../../lib/utils";
import { resolveRef } from "../../../../schema-utils";

/** Titles for a kind's ref slots, walked from the kind schema. Labels are the
 *  view's, so this is where a slot's declared `title` is read — the projection
 *  emits the path and stays out of presentation. */
export function portTitlesFor(
  schema: Record<string, unknown> | undefined,
  slots: string[],
): Record<string, string> {
  if (!schema) return {};
  const out: Record<string, string> = {};
  for (const slot of slots) {
    let node: unknown = schema;
    let title: string | undefined;
    // A slot in a list's entries is titled by the list, never by a key inside an entry.
    let list: string | undefined;
    let key: string | undefined;
    let property: unknown;
    for (const segment of slotSegments(slot)) {
      if ("key" in segment) {
        key = segment.key;
        property = resolveRef(propertyIn(node, segment.key, schema), schema);
        if (isRecord(property) && typeof property.title === "string") title = property.title;
        node = property;
        continue;
      }
      if (segment.wildcard === "[]" && key !== undefined) {
        list = isRecord(property) && typeof property.title === "string" ? property.title : humanize(key);
      }
      node = isRecord(node) ? resolveRef(segment.wildcard === "{}" ? node.additionalProperties : node.items, schema) : undefined;
    }
    const named = list ?? title;
    if (named) out[slot] = named;
  }
  return out;
}

/** A slot nested in objects, named by each key on its way (`Create › To`), so
 *  two that end alike read apart. */
export function nestedSlotTitle(schema: Record<string, unknown>, slot: string): string {
  let node: unknown = schema;
  const names: string[] = [];
  for (const segment of slotSegments(slot)) {
    if (!("key" in segment)) continue;
    const property = resolveRef(propertyIn(node, segment.key, schema), schema);
    names.push(isRecord(property) && typeof property.title === "string" ? property.title : segment.key);
    node = property;
  }
  return names.join(" › ");
}

/** A property of a container, or of the first branch of its union that has it. */
export function propertyIn(node: unknown, key: string, schema: Record<string, unknown>): unknown {
  const container = resolveRef(node, schema);
  if (!isRecord(container)) return undefined;
  if (isRecord(container.properties) && key in container.properties) return container.properties[key];
  for (const union of ["anyOf", "oneOf"] as const) {
    const branches = container[union];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      const found = propertyIn(branch, key, schema);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const humanize = (field: string): string => field.charAt(0).toUpperCase() + field.slice(1);

/** What a slot is called in a sentence: its schema title, else its field. */
export function slotTitle(schema: Record<string, unknown> | undefined, slot: string): string {
  const title = portTitlesFor(schema, [slot])[slot];
  if (title) return title;
  const last = slotSegments(slot).flatMap((segment) => ("key" in segment ? [segment.key] : [])).at(-1);
  return humanize(last ?? slot);
}

/** The property keys a kind's schema declares, in the order its author wrote
 *  them: its own `properties`, then those of each `allOf` part. `undefined`
 *  where the schema names none. */
export function propertyKeysOf(schema: Record<string, unknown> | undefined): string[] | undefined {
  if (!schema) return undefined;
  const keys: string[] = [];
  const collect = (node: unknown): void => {
    const part = resolveRef(node, schema);
    if (!isRecord(part)) return;
    if (isRecord(part.properties)) for (const key of Object.keys(part.properties)) if (!keys.includes(key)) keys.push(key);
    if (Array.isArray(part.allOf)) for (const each of part.allOf) collect(each);
  };
  collect(schema);
  return keys.length > 0 ? keys : undefined;
}

/** Whether a slot must be written: every field on its path is `required` by the
 *  schema holding it. A slot the schema cannot be walked to is optional. */
export function isRequiredSlot(schema: Record<string, unknown> | undefined, slot: string): boolean {
  if (!schema) return false;
  let node: unknown = schema;
  for (const segment of slotSegments(slot)) {
    const container = resolveRef(node, schema);
    if (!isRecord(container)) return false;
    if (!("key" in segment)) {
      node = segment.wildcard === "{}" ? container.additionalProperties : container.items;
      continue;
    }
    if (!isRecord(container.properties)) return false;
    if (!Array.isArray(container.required) || !container.required.includes(segment.key)) return false;
    node = container.properties[segment.key];
  }
  return true;
}

/**
 * A slot's field path as the steps it walks: a property's key, `[]` for a
 * list's items (a concrete index is one of them: `steps[0].then[].invoke`) and
 * `{}` for a map's values. A path off the grammar is a defect in the engine
 * that produced it, so it throws.
 */
export type SlotStep = { readonly key: string } | { readonly wildcard: "[]" | "{}" };

export function slotSegments(slot: string): SlotStep[] {
  const segments = parseFieldPath(slot);
  if (!segments) throw new Error(`'${slot}' is not a slot path`);
  return segments.map((segment) =>
    typeof segment === "string" ? { key: segment } : typeof segment === "number" ? { wildcard: "[]" as const } : segment,
  );
}
