import { kindScopeOf, printWrittenKind } from "./kind-spelling.js";

/** Whether an extraction generated the declaration's name, so the author never wrote it. */
export function isGeneratedDeclaration(manifest: { metadata?: unknown }): boolean {
  const origin = (manifest.metadata as { xTeloOrigin?: { named?: true } } | undefined)?.xTeloOrigin;
  return origin !== undefined && origin.named !== true;
}

/** Whether an extraction drew the declaration out of its slot under the name its author wrote. */
export function isNamedInline(manifest: { metadata?: unknown }): boolean {
  return (manifest.metadata as { xTeloOrigin?: { named?: true } } | undefined)?.xTeloOrigin?.named === true;
}

/** A declaration as a message names it: its name, or "the inline <Kind>" when the name is generated. */
export function shownDeclaration(kind: string, name: string, manifest: { metadata?: unknown }): string {
  return isGeneratedDeclaration(manifest) ? `the inline ${printWrittenKind(kind, kindScopeOf(manifest))}` : name;
}

/** The name the author wrote on the inline declaration `inline`, which it keeps. */
export function writtenInlineName(inline: Readonly<Record<string, unknown>>): string | undefined {
  const name = (inline.metadata as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}
