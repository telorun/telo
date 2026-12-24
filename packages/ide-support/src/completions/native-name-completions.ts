import { declaredNativeNames, isModuleKind, type AstDocument, type AstNode, type ManifestAnalysis } from "@telorun/analyzer";
import { docIdentity } from "../doc-identity.js";
import type { CompletionResult, ReplaceRange } from "../types.js";

/**
 * Completions for the value of `!native-path`: the names the module's `native:`
 * block declares.
 *
 * Read off the module document in the buffer when it is there, so a name just
 * written is offered, else off the analysed module — a partial holds no `native:`
 * of its own. At a host path declaring `entry: directory` a name that is a file is
 * not offered, and at `entry: file` a directory is only a way down. Nothing is
 * offered past the name: what an entry holds is known once it is staged.
 */
export function nativeNameCompletions(
  prefix: string,
  entry: "file" | "directory" | undefined,
  replaceRange: ReplaceRange,
  docs: readonly AstDocument[],
  analysis: ManifestAnalysis | undefined,
): CompletionResult[] {
  if (/[/\\"']/.test(prefix)) return [];
  const inBuffer = docs.find((doc) => isModuleKind(docIdentity(doc).kind ?? ""));
  const names = declaredNativeNames(
    inBuffer ? nativeBlockOf(inBuffer) : analysis?.manifests.find((m) => isModuleKind(m.kind)),
  );
  return [...names]
    .filter(([name, declared]) => name.startsWith(prefix) && (entry !== "directory" || declared.directories))
    .map(([name, declared]) => {
      const wayDown = entry === "file" && !declared.files;
      const insertText = wayDown ? `${name}/` : name;
      return {
        label: name,
        kind: declared.files ? "file" : "folder",
        detail: declared.files ? "native file" : "native directory",
        insertText,
        filterText: insertText,
        replaceRange,
      } satisfies CompletionResult;
    });
}

/** What {@link declaredNativeNames} reads of a module document in the buffer. */
function nativeBlockOf(doc: AstDocument): { native: unknown[] } {
  const block = memberOf(doc.root, "native");
  if (block?.kind !== "seq") return { native: [] };
  return {
    native: block.items.map((item) => ({ name: scalarOf(memberOf(item, "name")), entry: scalarOf(memberOf(item, "entry")) })),
  };
}

function memberOf(node: AstNode | undefined, key: string): AstNode | undefined {
  return node?.kind === "map" ? node.entries.find((pair) => scalarOf(pair.key) === key)?.value : undefined;
}

function scalarOf(node: AstNode | undefined): unknown {
  return node?.kind === "scalar" ? node.value : undefined;
}
