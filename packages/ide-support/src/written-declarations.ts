/**
 * The declarations a document writes by name — the document itself and every
 * one nested in it, at a reference slot, in a scope list or in a template body —
 * each with the span its name resolves in.
 *
 * Read off the AST, so it answers over the live buffer and over a manifest that
 * does not analyse yet. Rename, go to definition and `!ref` completion share it.
 */
import type { AstDocument, AstMap, AstNode, AstScalar, LoadedFile, LoadedModule } from "@telorun/analyzer";

import { scalarString } from "./completions/resolve-node.js";
import { FOR_EACH_TAG } from "./repeats/for-each.js";

type Span = readonly [number, number];

const EXPANSION_TAGS = new Set(["!if", "!switch", FOR_EACH_TAG]);
const KIND_DOC_KINDS = new Set(["Telo.Definition", "Telo.Abstract"]);

/** The fields a declaration of `kind`, as the file spells it, declares a scope at. */
export type ScopeFields = (kind: string) => readonly string[];

export interface WrittenDeclaration {
  name: string;
  /** The span of the name alone. */
  nameRange: [number, number];
  /** Absent for a declaration an `!if`, `!switch` or `!for-each` names. */
  kind?: string;
  /** The declaration is the document, not one written inside it. */
  document: boolean;
  /** The span its name resolves in: the declaration holding the scope it is a
   *  member of, or the definition whose template body holds it. Absent when the
   *  whole module resolves it. */
  within?: Span;
}

/** A file's text and documents, whose offsets measure each other. */
export interface WrittenFile {
  source: string;
  text: string;
  docs: readonly AstDocument[];
}

/** A module's files, owner first; `live` stands in for the file it is the buffer of. */
export function writtenFiles(mod: LoadedModule, live?: WrittenFile): WrittenFile[] {
  return [mod.owner, ...mod.partials].map((file: LoadedFile) =>
    live && file.source === live.source ? live : { source: file.source, text: file.text, docs: file.astDocuments },
  );
}

/** The declarations of `doc`, in the order written. A name beneath an item a
 *  `!for-each` emits declares nothing, a scope member's excepted: the repeat
 *  names what it holds. */
export function writtenDeclarations(doc: AstDocument, scopeFields: ScopeFields = () => []): WrittenDeclaration[] {
  const found: WrittenDeclaration[] = [];
  if (!doc.root) return found;
  const root = doc.root;
  const visit = (node: AstNode, within: Span | undefined, emitted: boolean, member: boolean): void => {
    if (node.kind === "seq") {
      for (const item of node.items) visit(item, within, emitted, member);
      return;
    }
    if (node.kind !== "map") return;
    const kind = scalarString(entryOf(node, "kind"));
    const name = declaredName(node);
    if (name && (!emitted || member)) {
      const document = node === root;
      found.push({
        name: scalarString(name)!,
        nameRange: name.range,
        ...(kind !== undefined ? { kind } : {}),
        document,
        ...(!document && within ? { within } : {}),
      });
    }
    const scopes = kind === undefined ? [] : scopeFields(kind);
    const chosen = node.tag === "!if" || node.tag === "!switch";
    for (const pair of node.entries) {
      if (!pair.value) continue;
      const key = scalarString(pair.key) ?? "";
      const scoped = scopes.includes(key);
      const emits = node.tag === FOR_EACH_TAG && key === "emit";
      visit(pair.value, scoped ? node.range : within, emitted || emits, scoped || (chosen && member));
    }
  };
  const rootKind = root.kind === "map" ? scalarString(entryOf(root, "kind")) : undefined;
  visit(root, KIND_DOC_KINDS.has(rootKind ?? "") ? root.range : undefined, false, false);
  return found;
}

/** Whether `declaration` answers its name at `offset` of the document holding it. */
export function resolvesAt(declaration: WrittenDeclaration, offset: number): boolean {
  return !declaration.within || (offset >= declaration.within[0] && offset <= declaration.within[1]);
}

/** The declaration `name` means where it is read — at `from`, else anywhere in
 *  the module — the innermost set holding it first. */
export function declarationOf(
  files: readonly WrittenFile[],
  name: string,
  scopeFields: ScopeFields,
  from?: { source: string; offset: number },
): { file: WrittenFile; declaration: WrittenDeclaration } | undefined {
  let answer: { file: WrittenFile; declaration: WrittenDeclaration } | undefined;
  for (const file of files) {
    for (const doc of file.docs) {
      for (const declaration of writtenDeclarations(doc, scopeFields)) {
        if (declaration.name !== name) continue;
        const { within } = declaration;
        if (within && !(from?.source === file.source && resolvesAt(declaration, from.offset))) continue;
        if (!answer || size(within) < size(answer.declaration.within)) answer = { file, declaration };
      }
    }
  }
  return answer;
}

const size = (span: Span | undefined): number => (span ? span[1] - span[0] : Infinity);

function entryOf(map: AstMap, key: string): AstNode | undefined {
  return map.entries.find((pair) => scalarString(pair.key) === key)?.value;
}

/** The name a map declares: its `metadata.name`, beside a `kind:` or on an
 *  expansion tag, which names the resource once for every branch. */
function declaredName(map: AstMap): AstScalar | undefined {
  if (!map.entries.some((pair) => scalarString(pair.key) === "kind") && !EXPANSION_TAGS.has(map.tag ?? "")) return undefined;
  const metadata = entryOf(map, "metadata");
  const name = metadata?.kind === "map" ? entryOf(metadata, "name") : undefined;
  return name?.kind === "scalar" && scalarString(name) !== undefined ? name : undefined;
}
