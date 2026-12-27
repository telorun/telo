/**
 * A named shape's schema as the kernel registers it: its `extends` parents
 * folded in, each parent resolved the way the kernel's type controller looks it
 * up — `<Module>.<Name>` names that module's shape, and a bare name the
 * declaring module's own shape, else the one shape of that name any module
 * declares. A nested `$ref` to a shape resolves to this schema at run time, so
 * the analyzer registers the same one.
 *
 * Browser-safe: no Node built-ins.
 */
import { canonicalTypeSchemaId } from "@telorun/sdk";
import { stronglyConnected } from "./strongly-connected.js";
import { foldTypeExtends } from "./validate-cel-context.js";

/** One named shape: the module that declares it, its name, its own schema and
 *  its `extends` field as written. */
export interface NamedShapeDeclaration {
  readonly module: string;
  readonly name: string;
  readonly schema: Record<string, any>;
  readonly extends?: unknown;
}

/**
 * The folded schema of each shape in `declarations`, by canonical id — the
 * shape's own schema object itself when it extends nothing that resolves. A
 * parent that resolves to nothing is left out, as `foldTypeExtends` leaves out
 * any parent it cannot resolve. A shape is merged over what each of its parents
 * folds to, in written order.
 *
 * The shapes of an `extends` cycle each hold what every one of them declares or
 * inherits, so one of them is a single merge over a walk from it, its last
 * written parent first: each shape of the cycle enters it once, as its own schema,
 * and a parent outside the cycle as what it folds to. Where two declare one member
 * or keyword the shape met first wins, the shape itself before any. So an answer is
 * the same whichever is read first, and costs the shapes and the `extends` entries
 * it reads; reading each shape of a cycle walks the cycle once per shape.
 */
export function foldedNamedShapes(
  declarations: Iterable<NamedShapeDeclaration>,
): (module: string, name: string) => Record<string, any> | undefined {
  const { byId, parentIds } = shapeIndex(declarations);
  const known = new Map<string, Record<string, any>>();
  let groups: Map<string, number> | undefined;

  const parentsOf = (id: string): string[] => parentIds(byId.get(id)!).filter((parent) => byId.has(parent));
  /** The shapes the fold of `id` is merged over, the last winning. */
  const mergedOver = (id: string, groupOf: Map<string, number>): string[] => {
    const parents = parentsOf(id);
    const group = groupOf.get(id);
    if (!parents.some((parent) => groupOf.get(parent) === group)) return parents;
    const met = new Set([id]);
    const queue = parents;
    while (queue.length > 0) {
      const at = queue.pop()!;
      if (met.has(at)) continue;
      met.add(at);
      if (groupOf.get(at) === group) queue.push(...parentsOf(at));
    }
    met.delete(id);
    return [...met].reverse();
  };

  return (module, name) => {
    const start = canonicalTypeSchemaId(module, name);
    if (!byId.has(start)) return undefined;
    const groupOf = (groups ??= extendingGroups([...byId.keys()], parentsOf));
    const open: { id: string; over?: string[] }[] = [{ id: start }];
    for (let at = open.at(-1); at; at = open.at(-1)) {
      const { id } = at;
      if (known.has(id)) {
        open.pop();
        continue;
      }
      const over = (at.over ??= mergedOver(id, groupOf));
      const inCycle = (other: string) => groupOf.get(other) === groupOf.get(id);
      const unread = over.filter((other) => !inCycle(other) && !known.has(other));
      if (unread.length > 0) {
        open.push(...unread.map((other) => ({ id: other })));
        continue;
      }
      open.pop();
      const schemaOf = (other: unknown) => (inCycle(other as string) ? byId.get(other as string)!.schema : known.get(other as string));
      known.set(id, foldTypeExtends(byId.get(id)!.schema, over, schemaOf));
    }
    return known.get(start);
  };
}

/** The group of each shape of `ids`: two are of one exactly when each extends the
 *  other, at any distance. */
function extendingGroups(ids: readonly string[], parentsOf: (id: string) => string[]): Map<string, number> {
  const indexOf = new Map(ids.map((id, at) => [id, at]));
  const component = stronglyConnected(ids.map((id) => parentsOf(id).map((parent) => indexOf.get(parent)!)));
  return new Map(ids.map((id, at) => [id, component[at]!]));
}

/**
 * The ids of the shapes the fold of each shape in `declarations` reads — its
 * own and every parent it folds, transitively — resolved as
 * {@link foldedNamedShapes} resolves them.
 */
export function foldedNamedShapeReads(
  declarations: Iterable<NamedShapeDeclaration>,
): (module: string, name: string) => ReadonlySet<string> {
  const { byId, parentIds } = shapeIndex(declarations);
  return (module, name) => {
    const out = new Set<string>();
    const queue = [canonicalTypeSchemaId(module, name)];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (out.has(id)) continue;
      out.add(id);
      const declaration = byId.get(id);
      if (declaration) queue.push(...parentIds(declaration));
    }
    return out;
  };
}

/** Each shape of `declarations` by canonical id, the first of an id winning, and
 *  the parents of a shape that resolve, in written order. */
function shapeIndex(declarations: Iterable<NamedShapeDeclaration>): {
  byId: Map<string, NamedShapeDeclaration>;
  parentIds: (declaration: NamedShapeDeclaration) => string[];
} {
  const byId = new Map<string, NamedShapeDeclaration>();
  const modulesByName = new Map<string, Set<string>>();
  for (const declaration of declarations) {
    const id = canonicalTypeSchemaId(declaration.module, declaration.name);
    if (byId.has(id)) continue;
    byId.set(id, declaration);
    let modules = modulesByName.get(declaration.name);
    if (!modules) modulesByName.set(declaration.name, (modules = new Set()));
    modules.add(declaration.module);
  }

  const parentId = (parent: unknown, ownModule: string): string | undefined => {
    if (typeof parent !== "string") return undefined;
    const dot = parent.indexOf(".");
    if (dot !== -1) return canonicalTypeSchemaId(parent.slice(0, dot), parent.slice(dot + 1));
    const own = canonicalTypeSchemaId(ownModule, parent);
    if (byId.has(own)) return own;
    const modules = modulesByName.get(parent);
    return modules?.size === 1 ? canonicalTypeSchemaId([...modules][0]!, parent) : undefined;
  };
  const parentIds = ({ module, extends: written }: NamedShapeDeclaration): string[] => {
    if (!written) return [];
    const parents = Array.isArray(written) ? written : [written];
    return parents.map((parent) => parentId(parent, module)).filter((id) => id !== undefined);
  };
  return { byId, parentIds };
}
