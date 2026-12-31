import { InvokeError, isCelRecord, jsonPointerSegment, toPlainJson, type ResourceContext } from "@telorun/sdk";
import { canonicalJson } from "./canonical-json.js";
import { inputInvalid } from "./chat-refusals.js";

/** The mark of the part a user message carries its context in. */
export const MESSAGE_CONTEXT = "message-context";

/** Whether a part holds what a client reported beside a message: the model reads
 *  it, a viewer does not, and the message stays a person's. */
export const isMessageContext = (part: Record<string, any>): boolean =>
  part.type === "text" && part.kind === MESSAGE_CONTEXT;

/** The part a context is stored as, written once so every replay is the same
 *  bytes. `<` is escaped, so no value can close the tag. */
export function messageContextPart(context: unknown): Record<string, unknown> {
  const json = canonicalJson(context).replaceAll("<", "\\u003c");
  return { type: "text", kind: MESSAGE_CONTEXT, text: `<message-context>${json}</message-context>` };
}

/** The JSON Schema the `messageContextType` slot names: a live shape, a reference
 *  the registry holds, or a schema written in place. */
export function messageContextSchema(value: unknown, ctx: ResourceContext, owner: string): Record<string, unknown> {
  if (value && typeof value === "object") {
    const slot = value as Record<string, any>;
    if (slot.schema && typeof slot.schema === "object") return slot.schema;
    const key = typeof slot.$ref === "string" ? slot.$ref : slot.name;
    if (typeof key === "string") {
      const found = ctx.lookupSchema(key);
      if (found) return found as Record<string, unknown>;
    } else if (slot.type || slot.properties || slot.anyOf || slot.oneOf || slot.allOf) {
      return slot;
    }
  }
  throw new InvokeError("ERR_REF_UNRESOLVED", `${owner}: 'messageContextType' does not name a data shape.`);
}

/** Where the first value with no JSON form stands (a stream, any live object),
 *  which would otherwise be written as something else; undefined when the whole
 *  context can be written. */
function unwritableMember(context: unknown): string | undefined {
  const walk = (value: unknown, pointer: string): string | undefined => {
    if (value === null || ["string", "number", "boolean", "bigint"].includes(typeof value)) return undefined;
    if (!Array.isArray(value) && !isCelRecord(value)) return pointer;
    for (const [key, item] of Object.entries(value as object)) {
      if (item === undefined) continue;
      const found = walk(item, `${pointer}/${jsonPointerSegment(key)}`);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return walk(toPlainJson(context), "");
}

/** Refuses a context holding a value with no JSON form, at that value. */
export function refuseUnwritable(context: unknown): void {
  const member = unwritableMember(context);
  if (member === undefined) return;
  throw inputInvalid("A message context holds values with a JSON form; a stream or another live value has none.", [
    { pointer: `/messageContext${member}` },
  ]);
}
