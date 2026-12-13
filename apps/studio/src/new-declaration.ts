import type { AvailableKind } from "./model";

/** What a new declaration of `kind` is written with beside `kind` and
 *  `metadata`: the module's engine's answer, a fresh copy per write; none when
 *  the engine gives none. Studio composes no members of its own. */
export function newDeclarationMembers(
  kinds: ReadonlyMap<string, AvailableKind> | undefined,
  kind: string,
): Record<string, unknown> {
  const members = kinds?.get(kind)?.newDeclaration;
  return members ? structuredClone(members) : {};
}
