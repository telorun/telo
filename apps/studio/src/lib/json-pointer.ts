import { isRecord } from "./utils";

/**
 * RFC 6901 pointer reads and writes over a resource's plain-data fields.
 *
 * The editor addresses everything below a resource by pointer — a form's scope,
 * a step, a resource declared inline at a ref slot — so reading and writing one
 * is shared rather than restated per surface: the detail panel's scoped commit
 * and inline extraction must agree about what `/mounts/0/mount` names, or an
 * extraction writes its reference somewhere the form was not looking.
 *
 * Distinct from the concrete-path grammar (`routes[2].handler`), which is the
 * field map's spelling of the same idea; that one has its own reader.
 */
export function parsePointer(pointer: string): (string | number)[] {
  if (!pointer) return [];
  return pointer
    .replace(/^\//, "")
    .split("/")
    .map((segment) => {
      const unescaped = segment.replace(/~1/g, "/").replace(/~0/g, "~");
      const index = Number(unescaped);
      return Number.isInteger(index) && index >= 0 && /^\d+$/.test(unescaped)
        ? index
        : unescaped;
    });
}

/** The pointer of a field inside a pointer-scoped form: the form's own scope
 *  plus the field's path, whose segments the form joins with dots (numeric ones
 *  for array items). One reader, because a drill-in and a CEL scope lookup both
 *  ask where a rendered field sits in its resource and must get the same
 *  answer. */
export function fieldPointer(scopePointer: string, fieldPath: string): string {
  const segments = fieldPath
    .split(".")
    .filter((s) => s !== "")
    .map((s) => s.replace(/~/g, "~0").replace(/\//g, "~1"));
  return segments.length === 0 ? scopePointer : `${scopePointer}/${segments.join("/")}`;
}

export function readPointer(root: unknown, pointer: string): unknown {
  let current = root;
  for (const segment of parsePointer(pointer)) {
    if (current == null) return undefined;
    if (Array.isArray(current)) current = current[segment as number];
    else if (isRecord(current)) current = current[segment as string];
    else return undefined;
  }
  return current;
}

/** A copy of `root` with `value` at `pointer`. Structural sharing everywhere
 *  the path does not go, so an edit to one slot leaves every sibling's identity
 *  intact — which is what keeps the form from remounting controls mid-edit. */
export function writePointer(root: unknown, pointer: string, value: unknown): unknown {
  const segments = parsePointer(pointer);
  if (segments.length === 0) return value;

  function update(node: unknown, index: number): unknown {
    if (index === segments.length) return value;
    const segment = segments[index];
    if (Array.isArray(node)) {
      const next = [...node];
      next[segment as number] = update(next[segment as number], index + 1);
      return next;
    }
    if (isRecord(node)) {
      return { ...node, [segment as string]: update(node[segment as string], index + 1) };
    }
    return node;
  }

  return update(root, 0);
}

/** A copy of `root` without the item or key at `pointer`: a list item is
 *  spliced out, a key deleted. Sharing as in {@link writePointer}. */
export function removePointer(root: unknown, pointer: string): unknown {
  const segments = parsePointer(pointer);
  if (segments.length === 0) return root;

  function update(node: unknown, index: number): unknown {
    const segment = segments[index];
    const last = index === segments.length - 1;
    if (Array.isArray(node)) {
      if (last) return node.filter((_, at) => at !== segment);
      const next = [...node];
      next[segment as number] = update(next[segment as number], index + 1);
      return next;
    }
    if (isRecord(node)) {
      if (last) {
        const { [segment as string]: _removed, ...rest } = node;
        return rest;
      }
      return { ...node, [segment as string]: update(node[segment as string], index + 1) };
    }
    return node;
  }

  return update(root, 0);
}

/** A copy of `root` with the list item at `pointer` moved within its list to
 *  `toIndex`, past the end meaning last — the AST's own move, over plain data. */
export function movePointer(root: unknown, pointer: string, toIndex: number): unknown {
  const { parent, index } = itemAt(root, pointer);
  if (!parent) return root;
  const items = [...parent.items];
  const [item] = items.splice(index, 1);
  items.splice(Math.max(0, Math.min(toIndex, items.length)), 0, item);
  return writePointer(root, parent.pointer, items);
}

/** A copy of `root` with the list item at `pointer` moved into the list at
 *  `toPointer`, which is written against `root` as it is — the AST's own
 *  relocate, over plain data. */
export function relocatePointer(root: unknown, pointer: string, toPointer: string, toIndex: number): unknown {
  const { parent, index } = itemAt(root, pointer);
  const destination = readPointer(root, toPointer);
  if (!parent || !Array.isArray(destination)) return root;
  if (toPointer === parent.pointer || toPointer === pointer || toPointer.startsWith(`${pointer}/`)) return root;
  const at = Math.max(0, Math.min(toIndex, destination.length));
  const inserted = writePointer(root, toPointer, [
    ...destination.slice(0, at),
    parent.items[index],
    ...destination.slice(at),
  ]);
  // The item's own path may run through the list it was just put into.
  const from = parsePointer(pointer);
  const depth = parsePointer(toPointer).length;
  const step = from[depth];
  const through = pointer.startsWith(`${toPointer}/`) && typeof step === "number" && step >= at;
  const segments = through ? [...from.slice(0, depth), (step as number) + 1, ...from.slice(depth + 1)] : from;
  return removePointer(inserted, segments.map((s) => `/${String(s).replace(/~/g, "~0").replace(/\//g, "~1")}`).join(""));
}

function itemAt(
  root: unknown,
  pointer: string,
): { parent: { pointer: string; items: unknown[] } | null; index: number } {
  const parentPointer = pointer.slice(0, Math.max(0, pointer.lastIndexOf("/")));
  const items = readPointer(root, parentPointer);
  const index = parsePointer(pointer).at(-1);
  if (!Array.isArray(items) || typeof index !== "number" || index >= items.length) return { parent: null, index: -1 };
  return { parent: { pointer: parentPointer, items }, index };
}
