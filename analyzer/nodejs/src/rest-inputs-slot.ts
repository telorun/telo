/**
 * `x-telo-ref` `restInputs: data` — a reference slot whose target's inputs that
 * the holder does not pass (`inputType`, a sibling's `outputTo`) and the
 * `inputs:` map does not fill arrive per call as data the holder judges itself
 * (a saved rule's arguments). Such a remaining member is serialized, so it may
 * hold no `live` value type at any depth: the one `liveValueIn` walk over the
 * target's resolved input contract, the passed members left out.
 * `SCHEMA_NOT_SERIALIZABLE` at the slot for `telo check`,
 * `ERR_SCHEMA_NOT_SERIALIZABLE` when the kernel creates the holder.
 *
 * Browser-safe: no Node built-ins.
 */
import { schemaPattern } from "@telorun/sdk";
import { holderInputNames, readRefSlot } from "./ref-slot.js";
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { liveValueIn, type LiveValueNode } from "./serializable-slot.js";

type Node = Record<string, any>;

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);

/** The first live value a target's input contract holds in a member the call
 *  does not pass by name. */
export function restInputsLiveMember(
  contract: Node,
  passed: readonly string[],
  external?: ExternalSchemaResolver,
): LiveValueNode | undefined {
  return liveValueIn(contract, external, passed);
}

/** The refusal's sentence after the holder's label. */
export function restInputsLiveMessage(target: string, slotPath: string, live: LiveValueNode): string {
  return (
    `'${target}' is wired at '${slotPath}', whose target's remaining inputs arrive per call as data ` +
    `(restInputs: data), but its input contract holds a live ${live.type} at ${live.path} — a live value ` +
    `exists once, as it is consumed, so it cannot be written down and read back. Declare that member as ` +
    `the data it carries, or have the holder pass it.`
  );
}

/** One value written at a `restInputs: data` slot, and the members its call
 *  passes by name. */
export interface RestInputsSite {
  /** JSON Pointer from the resource root to the slot. */
  readonly pointer: string;
  readonly value: unknown;
  /** The holder's `inputType` members, those a sibling's `outputTo` fills and
   *  the keys of the `inputs:` map the slot pairs. */
  readonly passed: readonly string[];
}

const pointerOf = (path: readonly string[]): string =>
  path.map((segment) => `/${segment.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** The members siblings of `key` in `enclosing` fill through `outputTo`. */
function fedMembersOf(enclosing: Node, key: string, root: Node, external: ExternalSchemaResolver | undefined): string[] {
  const out: string[] = [];
  for (const [sibling, node] of Object.entries(isNode(enclosing.properties) ? enclosing.properties : {})) {
    if (sibling === key || !isNode(node)) continue;
    const outputTo = (readRefSlot(node) ?? readRefSlot(resolveRefIn(node, root, external).schema))?.outputTo;
    if (outputTo && outputTo.slot === pointerOf([key]) && !out.includes(outputTo.member)) out.push(outputTo.member);
  }
  return out;
}

/** The keys of the argument map `pointer` names in `value`, the object
 *  enclosing the slot. */
function mapKeysAt(value: unknown, pointer: string | undefined): string[] {
  if (!pointer || !pointer.startsWith("/")) return [];
  let at: unknown = value;
  for (const segment of pointer.slice(1).split("/")) {
    if (!isNode(at)) return [];
    at = at[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return isNode(at) ? Object.keys(at) : [];
}

/**
 * Every value a resource writes at a slot its kind's schema declares
 * `restInputs: data` — walking the schema and the value together through
 * properties, items, map values, a document-local `$ref` and every union branch.
 */
export function restInputsSites(kindSchema: Node, resource: unknown, external?: ExternalSchemaResolver): RestInputsSite[] {
  const sites: RestInputsSite[] = [];
  const recorded = new Set<string>();
  const seen = new Map<Node, Set<unknown>>();
  const walk = (
    node: unknown,
    root: Node,
    value: unknown,
    path: string[],
    enclosing: { schema: Node; value: unknown } | undefined,
  ): void => {
    if (!isNode(node) || value === undefined) return;
    const values = seen.get(node) ?? new Set<unknown>();
    if (values.has(value)) return;
    values.add(value);
    seen.set(node, values);
    const slot = readRefSlot(node);
    if (slot) {
      const pointer = pointerOf(path);
      if (slot.restInputs === "data" && !recorded.has(pointer)) {
        recorded.add(pointer);
        const key = path[path.length - 1];
        const passed = new Set<string>(holderInputNames(slot));
        if (enclosing && key !== undefined) {
          for (const member of fedMembersOf(enclosing.schema, key, root, external)) passed.add(member);
          for (const member of mapKeysAt(enclosing.value, slot.inputs)) passed.add(member);
        }
        sites.push({ pointer, value, passed: [...passed] });
      }
      return;
    }
    if (typeof node.$ref === "string") {
      const target = resolveRefIn(node, root, external);
      if (target.schema !== node) walk(target.schema, target.root, value, path, enclosing);
    }
    for (const key of ["anyOf", "oneOf", "allOf"] as const) {
      if (Array.isArray(node[key])) for (const branch of node[key]) walk(branch, root, value, path, enclosing);
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        const items = Array.isArray(node.items) ? node.items[i] : node.items;
        walk(items, root, item, [...path, String(i)], undefined);
      });
      return;
    }
    if (!isNode(value)) return;
    const properties = isNode(node.properties) ? node.properties : {};
    for (const [key, child] of Object.entries(value)) {
      if (key in properties) {
        walk(properties[key], root, child, [...path, key], { schema: node, value });
        continue;
      }
      const pattern = Object.entries(isNode(node.patternProperties) ? node.patternProperties : {}).find(([source]) =>
        schemaPattern(source, "u").test(key),
      );
      if (pattern) walk(pattern[1], root, child, [...path, key], undefined);
      else if (isNode(node.additionalProperties)) walk(node.additionalProperties, root, child, [...path, key], undefined);
    }
  };
  walk(kindSchema, kindSchema, resource, [], undefined);
  return sites;
}
