import { getRefIdentity, isCompiledValue, type ResourceContext } from "@telorun/sdk";

type Declaration = NonNullable<ReturnType<NonNullable<ResourceContext["resolveDeclaredManifest"]>>>;

/** A reference as a declaration holds it: still its names, or the resource created from them. */
function referenceOf(value: object): { kind: string; name: string; alias?: string } | undefined {
  const identity = getRefIdentity(value);
  if (identity) return { kind: identity.kind, name: identity.name };
  const held = value as { __ref?: unknown; kind?: unknown; name?: unknown; alias?: unknown };
  if (held.__ref !== true || typeof held.kind !== "string" || typeof held.name !== "string") return undefined;
  return { kind: held.kind, name: held.name, ...(typeof held.alias === "string" ? { alias: held.alias } : {}) };
}

/**
 * What `value` says where it is written, as plain data: an expression as its text, and a reference
 * as what its resource declares in turn, since a change there changes the rows as well. Nothing
 * names a resource by its name but one whose declaration cannot be read.
 */
export function writtenDeclaration(value: unknown, ctx: ResourceContext): unknown {
  const reading = new Set<Declaration>();
  const read = (written: unknown, holder?: Declaration): unknown => {
    if (written === null || typeof written !== "object") return written;
    if (Array.isArray(written)) return written.map((item) => read(item, holder));
    const reference = referenceOf(written);
    if (reference) {
      const declaration = ctx.resolveDeclaredManifest?.(reference.name, reference.alias, holder);
      if (!declaration || reading.has(declaration)) return reference;
      reading.add(declaration);
      const { metadata, ...declared } = declaration as Declaration & { metadata: unknown };
      const said = Object.fromEntries(Object.entries(declared).map(([key, member]) => [key, read(member, declaration)]));
      reading.delete(declaration);
      return said;
    }
    if (isCompiledValue(written)) {
      const { engine, source } = written as { engine?: string; source?: string };
      return { engine, source };
    }
    if (Object.getPrototypeOf(written) !== Object.prototype) return written;
    return Object.fromEntries(
      Object.entries(written).flatMap(([key, member]) => (typeof member === "function" ? [] : [[key, read(member, holder)]])),
    );
  };
  return read(value);
}
