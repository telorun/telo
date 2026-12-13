import { readRefSlot } from "@telorun/analyzer";
import { parseConcretePath } from "../../../../lib/concrete-path";
import { isRecord } from "../../../../lib/utils";
import { resolveRef } from "../../../../schema-utils";
import type { WriteMember } from "../ref-write";
import { propertyIn } from "./slot-titles";

/**
 * The empty `inputs:` a new call of a kind that takes arguments starts with.
 *
 * Without it the checker reports the call as sent the default `{}` and names
 * the contract; with it, the report sits on the empty map the author is meant
 * to fill. Where the arguments are written is the slot's own statement
 * (`x-telo-ref`'s `inputs`, a pointer to a sibling of the slot), read from the
 * schema at the site, so no kind or key is named here.
 */
export function emptyInputsMember(
  schema: Record<string, unknown> | undefined,
  slotPath: string,
  takesInputs: boolean,
): WriteMember | undefined {
  const written = /^(.*)\.([A-Za-z_]\w*)$/.exec(slotPath);
  const keys = parseConcretePath(slotPath);
  if (!takesInputs || !schema || !written || !keys) return undefined;
  let node: unknown = schema;
  for (const key of keys) {
    const container = resolveRef(node, schema);
    if (typeof key === "number") node = isRecord(container) ? resolveRef(container.items, schema) : undefined;
    else node = resolveRef(propertyIn(container, key, schema), schema);
  }
  const pointer = isRecord(node) ? readRefSlot(node)?.inputs : undefined;
  const key = typeof pointer === "string" ? /^\/([A-Za-z_]\w*)$/.exec(pointer)?.[1] : undefined;
  return key ? { path: `${written[1]}.${key}`, value: {} } : undefined;
}
