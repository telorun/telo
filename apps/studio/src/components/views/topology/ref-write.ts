import { writeConcretePath } from "../../../lib/concrete-path";

/** A single reference write the canvas asks the host to apply: set (or, when
 *  `target` is null, clear / splice) the ref slot at `concretePath` on the
 *  source resource. Drag-to-wire, edge deletion, and picker changes all emit
 *  these — the one generic mutation the module canvas performs. */
export interface RefWrite {
  source: { kind: string; name: string };
  concretePath: string;
  target: string | null;
  /** When set, create a new resource of this kind, then link the slot to it
   *  (instead of `target`). */
  createKind?: string;
  /** The name to give it. Absent, the host generates a unique one — right for
   *  a one-click create; a picker that ASKED for a name must be able to honour
   *  the answer, or the field it showed was decoration. */
  createName?: string;
  /** With `createKind`: write the declaration at the slot itself, as
   *  `{ kind }`, instead of a document of its own and a reference to it. */
  createInline?: true;
  /** What the host resolved `createInline` to: written at the slot as it is,
   *  where a reference would be. */
  declaration?: Record<string, unknown>;
  /** Write the name as a plain string rather than a `!ref` — the slot is a list
   *  of names, as a library's `exports.resources` is. */
  asName?: true;
  /** What the engine says a new value at `concretePath` is written with, in
   *  order, before the reference (a tagged union's tag); concrete paths on the
   *  same source. Absent when nothing is. */
  members?: readonly WriteMember[];
  /** Values written after the reference, beside it (a new call's empty
   *  `inputs`), so the item reads in the order an author writes it. */
  after?: readonly WriteMember[];
}

/** One value written beside a reference, at its concrete path. */
export interface WriteMember {
  path: string;
  value: unknown;
}

/** Writes a set's members, in order, then `value` at its path — one edit of
 *  `fields`, so the item a reference lands in is never left without its tag. */
export function writeRefWrite(
  fields: Record<string, unknown>,
  write: Pick<RefWrite, "concretePath" | "members" | "after">,
  value: unknown,
): void {
  for (const member of write.members ?? []) writeConcretePath(fields, member.path, member.value, { keepNull: true });
  writeConcretePath(fields, write.concretePath, value);
  for (const member of write.after ?? []) writeConcretePath(fields, member.path, member.value, { keepNull: true });
}
