import { isTextRecord, RuntimeError } from "@telorun/sdk";
import { errorNode } from "./delivered-nodes.js";
import { isLiteralLeaf, isPlainObject } from "./delivered-locations.js";

/** Where an application serves a declaration: its address, or why it has none, worded to follow "the link 'text' ". */
export type LinkTarget = { address: string } | { dead: string };

/** Thrown at the link that has no address, and caught at the nearest node or navigation entry. */
class DeadLink extends Error {}

/** The words an entry or node was written with, when they are one plain string. */
const sourceText = (record: Record<string, unknown>): string | undefined =>
  isTextRecord(record.text) && typeof record.text.text === "string" ? record.text.text : undefined;

const refusal = (label: string | undefined, reason: string) => (label === undefined ? `a link ${reason}` : `the link '${label}' ${reason}`);

/** What a node of a delivered document is: tagged on `type` and carrying `fill`. */
const isNode = (value: Record<string, unknown>) => typeof value.type === "string" && typeof value.fill === "boolean";

/** A navigation entry: keyed, tagged `page`, `link` or `group`, and no node. */
const isEntry = (value: Record<string, unknown>) =>
  typeof value.key === "string" && (value.type === "page" || value.type === "link" || value.type === "group") && !("fill" in value);

const OMIT = Symbol("omit");

/**
 * A delivered document with every link by reference replaced by the address
 * `resolve` gives its declaration: an address's `path` becomes a literal and a
 * page entry of a navigation takes its `path`. A link with no address becomes
 * the error node where it stands in a node, and is left out of a navigation,
 * which also loses a group it empties; `dead` is told why each time. The one
 * reader of a link's declaration, so no served document holds one.
 */
export function addressedLinks<T>(document: T, resolve: (declaration: string, name: string | undefined, of: "page" | "router") => LinkTarget, dead: (message: string) => void): T {
  const target = (declaration: string, name: string | undefined, of: "page" | "router"): string => {
    const found = resolve(declaration, name, of);
    if ("dead" in found) throw new DeadLink(found.dead);
    return found.address;
  };

  const walkEntry = (entry: Record<string, unknown>, outer: string | undefined): unknown => {
    const label = sourceText(entry) ?? outer;
    try {
      if (entry.type === "page" && typeof entry.declaration === "string") {
        const { declaration, name, ...rest } = entry;
        return { ...rest, path: target(declaration, typeof name === "string" ? name : undefined, "page") };
      }
      if (entry.type === "group" && Array.isArray(entry.items)) {
        const items = walk(entry.items, label) as unknown[];
        return items.length === 0 ? OMIT : { ...entry, items };
      }
      return walkMembers(entry, label);
    } catch (error) {
      if (!(error instanceof DeadLink)) throw error;
      dead(refusal(label, error.message));
      return OMIT;
    }
  };

  const walkNode = (node: Record<string, unknown>, outer: string | undefined): unknown => {
    const label = sourceText(node) ?? outer;
    try {
      return walkMembers(node, label);
    } catch (error) {
      if (!(error instanceof DeadLink)) throw error;
      const message = refusal(label, error.message);
      dead(message);
      return errorNode("ERR_UI_PAGE_UNROUTED", message);
    }
  };

  const walkMembers = (record: Record<string, unknown>, label: string | undefined): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(record)) {
      if (key === "path" && isPlainObject(member) && typeof member.declaration === "string") {
        out[key] = { value: target(member.declaration, typeof member.name === "string" ? member.name : undefined, member.of === "router" ? "router" : "page") };
      } else out[key] = walk(member, label);
    }
    return out;
  };

  const walk = (value: unknown, label: string | undefined): unknown => {
    if (Array.isArray(value)) return value.map((member) => walk(member, label)).filter((member) => member !== OMIT);
    if (!isPlainObject(value) || isLiteralLeaf(value)) return value;
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "map" && isPlainObject(value.map)) {
      return { map: Object.fromEntries(Object.entries(value.map).map(([name, entry]) => [name, walk(entry, label)])) };
    }
    if (isEntry(value)) return walkEntry(value, label);
    if (isNode(value)) return walkNode(value, label);
    return walkMembers(value, label);
  };

  const done = walk(document, undefined);
  if (done === OMIT) throw new RuntimeError("ERR_UI_PAGE_UNROUTED", "A link by reference stands outside any node or navigation entry, so it cannot be left out.");
  return done as T;
}
