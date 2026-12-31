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
import { extendingFold, writtenParents } from "./type-field-schema.js";

/** One named shape: the module that declares it, its name, its own schema and
 *  its `extends` field as written. */
export interface NamedShapeDeclaration {
  readonly module: string;
  readonly name: string;
  readonly schema: Record<string, any>;
  readonly extends?: unknown;
}

/**
 * The folded schema of each shape in `declarations`, by module and name
 * ({@link extendingFold}) — the shape's own schema object itself when it extends
 * nothing that resolves. A parent that resolves to nothing is left out.
 */
export function foldedNamedShapes(
  declarations: Iterable<NamedShapeDeclaration>,
): (module: string, name: string) => Record<string, any> | undefined {
  const { byId, parentIds } = shapeIndex(declarations);
  const fold = extendingFold<NamedShapeDeclaration>({
    identityOf: (shape) => shape,
    parentsOf: (shape) => parentIds(shape).flatMap((id) => byId.get(id) ?? []),
    schemaOf: (shape) => shape.schema,
  });
  return (module, name) => {
    const shape = byId.get(canonicalTypeSchemaId(module, name));
    return shape && fold(shape);
  };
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
  const parentIds = ({ module, extends: written }: NamedShapeDeclaration): string[] =>
    writtenParents(written).map((parent) => parentId(parent, module)).filter((id) => id !== undefined);
  return { byId, parentIds };
}
