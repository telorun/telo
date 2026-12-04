/**
 * The one CEL form that carries a REFERENCE across a template boundary, and
 * the one reader of it every site shares.
 *
 * A bare forward — `self.<path>`, or `<binding>.value.<path>` for a loop's
 * element — is resolved by direct navigation, so a live resource instance held
 * by a ref slot reaches the body untouched. Any other expression is evaluated
 * by CEL, whose values are data: a ref inside one either fails to evaluate (CEL
 * rejects the instance) or arrives as the resource's published reading — never
 * as a reference. A path segment is a member (`.name`) or an index by an
 * enclosing loop's binding — `[<binding>.key]` into a map, `[<binding>.index]`
 * into a list — the spelling of a family member reference. The kernel
 * navigates on this reading and the analyzer refuses everything else at a
 * reference slot, so both halves read it from here.
 */

/** One step of a forward's path. */
export type ForwardSegment =
  | { readonly member: string }
  | { readonly binding: string; readonly by: "key" | "index" };

/** A bare forward: its root — `self`, or the loop binding whose `value` it
 *  reads — and the path below it. */
export interface ForwardPath {
  readonly root: string;
  readonly segments: readonly ForwardSegment[];
}

/** What a loop binding holds for an index: its element's key (a map source
 *  only) and index. */
export interface ForwardIndex {
  readonly key?: string;
  readonly index: number | bigint;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

/** The forward `source` is, or undefined when it is anything else. */
export function readForwardPath(source: string): ForwardPath | undefined {
  let rest = source.trim();
  const head = NAME.exec(rest);
  if (!head) return undefined;
  const root = head[0];
  rest = rest.slice(root.length);
  if (root !== "self") {
    if (!rest.startsWith(".value")) return undefined;
    rest = rest.slice(".value".length);
    if (IDENTIFIER.exec(rest)?.[0].length) return undefined;
  }
  const segments: ForwardSegment[] = [];
  while (rest.length > 0) {
    if (rest.startsWith(".")) {
      const member = IDENTIFIER.exec(rest.slice(1));
      if (!member) return undefined;
      segments.push({ member: member[0] });
      rest = rest.slice(1 + member[0].length);
      continue;
    }
    const index = /^\[([A-Za-z_][A-Za-z0-9_]*)\.(key|index)\]/.exec(rest);
    if (!index) return undefined;
    segments.push({ binding: index[1]!, by: index[2] as "key" | "index" });
    rest = rest.slice(index[0].length);
  }
  if (root === "self" && segments.length === 0) return undefined;
  return { root, segments };
}

/** Whether a CEL source forwards `self.<path>` verbatim, indexed or not. */
export function isSelfForward(source: string): boolean {
  return readForwardPath(source)?.root === "self";
}

/** The members of a `self.<path>` forward that indexes nothing, or undefined
 *  for any other source. */
export function plainSelfPath(source: string): string[] | undefined {
  const path = readForwardPath(source);
  if (path?.root !== "self") return undefined;
  const members: string[] = [];
  for (const segment of path.segments) {
    if (!("member" in segment)) return undefined;
    members.push(segment.member);
  }
  return members;
}

/** Whether a forward indexes by a loop's binding anywhere on its path. */
export function isIndexedForward(path: ForwardPath): boolean {
  return path.segments.some((segment) => "binding" in segment);
}

/**
 * The keys a forward's path reads, each index read off the binding it names;
 * undefined when a binding is not in scope or holds no such member (a list
 * element has no key).
 */
export function forwardKeys(
  path: ForwardPath,
  bindingOf: (name: string) => ForwardIndex | undefined,
): (string | number)[] | undefined {
  const keys: (string | number)[] = [];
  for (const segment of path.segments) {
    if ("member" in segment) {
      keys.push(segment.member);
      continue;
    }
    const bound = bindingOf(segment.binding);
    if (!bound) return undefined;
    if (segment.by === "key") {
      if (typeof bound.key !== "string") return undefined;
      keys.push(bound.key);
    } else keys.push(Number(bound.index));
  }
  return keys;
}
