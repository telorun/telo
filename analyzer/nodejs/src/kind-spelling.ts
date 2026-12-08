/**
 * How a message names a kind: as the reader's file spells it, followed once by
 * the owner's canonical name where the two differ (`Eng.Query (AcmeStore.Query)`).
 * A kind written at the site keeps its spelling; a kind the file only reaches
 * takes the first import, in `imports:` order, that exports it; a kind the file
 * cannot spell is named canonically.
 *
 * A message built from a declaration alone is spelled in its declaring module's
 * table of the running analysis ({@link withKindScopes}). Browser-safe.
 */
import type { AliasResolver } from "./alias-resolver.js";
import { declaringModuleScope } from "./module-alias-scope.js";

/** What spells a kind the file did not write: its first import reaching it. */
export interface KindSpelling {
  /** `canonical` through the scope's first import reaching it. */
  spellKind(canonical: string): string | undefined;
}

/** A scope a kind is spelled in: an alias table. */
export interface KindSpeller extends KindSpelling {
  resolveKind(kind: string): string | undefined;
}

/** `canonical` named for a reader of `scope`, `writtenAs` where the site wrote it. */
export function printKind(canonical: string, scope?: KindSpelling, writtenAs?: string): string {
  const spelled = writtenAs ?? scope?.spellKind(canonical) ?? canonical;
  return spelled === canonical ? spelled : `${spelled} (${canonical})`;
}

/** {@link printKind}, the spelling quoted. */
export function quoteKind(canonical: string, scope?: KindSpelling, writtenAs?: string): string {
  const spelled = writtenAs ?? scope?.spellKind(canonical) ?? canonical;
  return spelled === canonical ? `'${spelled}'` : `'${spelled}' (${canonical})`;
}

/** A kind written in `scope`, named with its canonical name where they differ. */
export function printWrittenKind(written: string, scope?: KindSpeller): string {
  return printKind(scope?.resolveKind(written) ?? written, scope, written);
}

/** {@link printWrittenKind}, the spelling quoted. */
export function quoteWrittenKind(written: string, scope?: KindSpeller): string {
  return quoteKind(scope?.resolveKind(written) ?? written, scope, written);
}

type Declaration = { readonly kind?: unknown; readonly metadata?: unknown };

/** The alias tables of one analysis: the entry's, and each library's. */
export interface KindScopes {
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
}

let current: KindScopes | undefined;

/** Run `body` with `scopes` as the tables a declaration's messages are spelled
 *  in. An analysis is synchronous, so the tables hold for exactly its run. */
export function withKindScopes<T>(scopes: KindScopes, body: () => T): T {
  const outer = current;
  current = scopes;
  try {
    return body();
  } finally {
    current = outer;
  }
}

/** The scope `declaration`'s names are written in: its declaring module's table
 *  in the running analysis. */
export function kindScopeOf(declaration: Declaration | undefined): KindSpeller | undefined {
  const metadata = declaration?.metadata;
  if (!current || !metadata || typeof metadata !== "object") return undefined;
  const module = (metadata as { module?: unknown }).module;
  return declaringModuleScope(typeof module === "string" ? module : undefined, current.aliases, current);
}

/** The entry's own scope in the running analysis. */
export function entryKindScope(): KindSpeller | undefined {
  return current?.aliases;
}

/** `declaration`'s own `kind:`, named in the file that wrote it. */
export function printedKindOf(declaration: Declaration): string {
  return typeof declaration.kind === "string" ? printWrittenKind(declaration.kind, kindScopeOf(declaration)) : String(declaration.kind);
}

/** `declaration`'s kind named for a reader of the file that wrote `reader`: as
 *  written where both are declared in one module, else as that file reaches it. */
export function printedKindFor(reader: Declaration | undefined, declaration: Declaration): string {
  if (typeof declaration.kind !== "string") return String(declaration.kind);
  const own = kindScopeOf(declaration);
  if (moduleOf(reader) === moduleOf(declaration)) return printWrittenKind(declaration.kind, own);
  return printKind(own?.resolveKind(declaration.kind) ?? declaration.kind, kindScopeOf(reader));
}

/** {@link printedKindFor}, the spelling quoted. */
export function quotedKindFor(reader: Declaration | undefined, declaration: Declaration): string {
  if (typeof declaration.kind !== "string") return `'${String(declaration.kind)}'`;
  const own = kindScopeOf(declaration);
  if (moduleOf(reader) === moduleOf(declaration)) return quoteWrittenKind(declaration.kind, own);
  return quoteKind(own?.resolveKind(declaration.kind) ?? declaration.kind, kindScopeOf(reader));
}

function moduleOf(declaration: Declaration | undefined): unknown {
  return (declaration?.metadata as { module?: unknown } | undefined)?.module;
}

/** {@link printedKindOf}, the spelling quoted. */
export function quotedKindOf(declaration: Declaration): string {
  return typeof declaration.kind === "string" ? quoteWrittenKind(declaration.kind, kindScopeOf(declaration)) : `'${String(declaration.kind)}'`;
}

/** The canonical kind `canonical`, named for a reader of the file that wrote `declaration`. */
export function printKindFor(declaration: Declaration | undefined, canonical: string): string {
  return printKind(canonical, kindScopeOf(declaration));
}

/** {@link printKindFor}, the spelling quoted. */
export function quoteKindFor(declaration: Declaration | undefined, canonical: string): string {
  return quoteKind(canonical, kindScopeOf(declaration));
}
