import { createResourceViaAst } from "../loader";
import type { AvailableKind, Workspace } from "../model";
import { newDeclarationMembers } from "../new-declaration";
import type { RefWrite } from "./views/topology/ref-write";

/**
 * A batch's create-and-link writes made concrete in `workspace`: a named one
 * creates its resource — `kind`, `metadata.name`, then what a new declaration
 * of the kind is written with — and links the slot to it by name; an inline
 * one becomes the declaration `{ kind, ...members }` at the slot. Every other
 * write is kept as it is.
 */
export function withCreatedReferences(
  workspace: Workspace,
  modulePath: string,
  writes: readonly RefWrite[],
  nameFor: (workspace: Workspace, kind: string) => string,
  kinds: ReadonlyMap<string, AvailableKind> | undefined,
): { workspace: Workspace; writes: RefWrite[] } {
  let ws = workspace;
  const resolved = writes.map((w): RefWrite => {
    if (!w.createKind) return w;
    const members = newDeclarationMembers(kinds, w.createKind);
    if (w.createInline) {
      return {
        source: w.source,
        concretePath: w.concretePath,
        target: w.createKind,
        declaration: { kind: w.createKind, ...members },
        ...(w.members ? { members: w.members } : {}),
        ...(w.after ? { after: w.after } : {}),
      };
    }
    const name = w.createName ?? nameFor(ws, w.createKind);
    ws = createResourceViaAst(ws, modulePath, w.createKind, name, members);
    return {
      source: w.source,
      concretePath: w.concretePath,
      target: name,
      ...(w.asName ? { asName: true as const } : {}),
      ...(w.members ? { members: w.members } : {}),
      ...(w.after ? { after: w.after } : {}),
    };
  });
  return { workspace: ws, writes: resolved };
}
