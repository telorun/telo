/**
 * A DECLARATION AS A RULE READS IT — each accessor and each delegated field
 * replaced by what a controller receives for it.
 *
 * An accessor field names a value for the resource's consumer and is never
 * evaluated, so what it holds is known when the manifest is written: `{ root,
 * path }` for a chain, `{ value }` for a literal — what the kernel delivers to
 * the controller. A delegated field is evaluated by that consumer, and reads as
 * `{ expression, chain? }`, `{ value }`, `{ map }` or `{ list }`: a rule compares
 * the place its `chain` names. A rule reading the tag instead met a "value not known until
 * creation" and skipped, on every resource that fills such a field.
 *
 * Both rule families read every declaration they bind through this view, and
 * only then scan for dynamic values. A malformed accessor stays tagged inside
 * `{ value }`, so a rule reading it still skips — and so does an expression a
 * template body's entry holds that reads only `self`, which is a literal of a
 * value not yet known by the time the entry is created. Each declaration is
 * read through its OWN kind's sites, an inline declaration beneath it through
 * the inline's kind, resolved in the holder's module scope. The bindings are
 * written by the accessor reader's one writer, which the kernel delivers with.
 *
 * A declaration another module wrote — exported, or one it keeps to itself that
 * a rule reached through it — is read with its references in the form a local
 * declaration's have. The pass that rewrites a `!ref` into `{ kind,
 * name, alias? }` does not walk a dependency's declaration — its names belong to
 * its own module — so a rule reading a member of such a reference met the tag
 * and failed to evaluate, where the identical rule over a local declaration ran.
 * Each reference a forwarded declaration writes is resolved here in the scope of
 * the module that declared it; one that resolves to nothing is left as written.
 * Its kind is read there too, so a library's `kind: Self.<Kind>` names the
 * library's kind, whatever the reading module calls its own. A `!ref` an
 * analysed module's declaration still holds — a template body's entry, which no
 * pass resolves — is resolved the same way, in the scope the rule reads names
 * in.
 *
 * One instance per analysis: a view is built once per declaration, and a
 * declaration with nothing to replace is returned by identity.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { accessorFields, readsOnlySelf, withAccessorBindings } from "./accessor-binding.js";
import { delegatedFields, withDelegatedBindings } from "./delegated-binding.js";
import { expandedAtTemplateInit } from "./template-body-lookup.js";
import type { CelEvalSites } from "./eval-paths.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { refSentinelTarget, type RefSentinelTarget } from "./ref-sentinel-target.js";
import { isInlineDeclaration, type ResolvedReference } from "./resolved-reference.js";

/** How one declaration is read: the eval sites of its kind, resolved in the
 *  scope of the module that declared it — absent where no CEL field rule governs
 *  the kind — and whether it is a template body's entry. */
export interface DeclarationReading {
  sites?: CelEvalSites;
  bodyEntry?: boolean;
}

/** `declaration` is the object a rule bound; `module` the scope an inline
 *  declaration inherits from its holder. */
export type DeclarationEvalSites = (
  declaration: Record<string, unknown> & { kind: string },
  module: unknown,
) => DeclarationReading | undefined;

/** `kind` as `module` writes it, in canonical form; undefined when that scope
 *  resolves no such kind. */
export type ForwardedKind = (kind: string, module: string) => string | undefined;

/** What a reference written in `module` — in `writer`, the dependency's
 *  declaration holding it, whose module instance it is read in — names, in the
 *  form a resolved local reference takes; or nothing, when that scope holds no
 *  such name. */
export type ForwardedReference = (
  target: RefSentinelTarget,
  module: string,
  writer: Record<string, unknown>,
) => ResolvedReference | undefined;

/** What a reference an analysed module's declaration still writes as `!ref` —
 *  `holder` the declaration holding it, written in `module` — names, in the
 *  form a resolved local reference takes; or nothing, when no name answers it. */
export type LocalReference = (
  target: RefSentinelTarget,
  module: string,
  holder: Record<string, unknown>,
) => ResolvedReference | undefined;

/** Each view's accessor and delegated fields, by concrete path from the view's
 *  own root. */
const deliveredPaths = new WeakMap<object, ReadonlySet<string>>();

/**
 * The concrete paths of `view` (a view {@link RuleDeclarationViews.of} built,
 * an inline declaration's included) holding what a controller receives for an
 * accessor or a delegated field — a site, never a shape: a `{ value }` the author
 * wrote at another field is data.
 */
export function deliveredSitePaths(view: object): ReadonlySet<string> {
  return deliveredPaths.get(view) ?? EMPTY;
}

const EMPTY: ReadonlySet<string> = new Set();

function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (!value || typeof value !== "object" || isTaggedSentinel(value)) return false;
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export class RuleDeclarationViews {
  private readonly views = new WeakMap<object, unknown>();

  constructor(
    private readonly sitesOf: DeclarationEvalSites,
    /** Resolves a reference a dependency's declaration writes. Without it such a
     *  reference is read as written. */
    private readonly forwardedReference?: ForwardedReference,
    /** Canonicalizes a kind a dependency's declaration writes. Without it the
     *  kind is read as written. */
    private readonly forwardedKind?: ForwardedKind,
    /** Whether `module` is a dependency's: its declarations the analysis holds
     *  without the forwarding stamps — what a library keeps to itself — are
     *  read in its scope too. Without it only stamped ones are. */
    private readonly isDependency?: (module: string) => boolean,
    /** Resolves a `!ref` an analysed module's declaration still holds. Without
     *  it such a reference is read as written. */
    private readonly localReference?: LocalReference,
  ) {}

  of<T extends ResourceManifest>(declaration: T): T {
    const module = (declaration.metadata as { module?: unknown } | undefined)?.module;
    const record = declaration as unknown as Record<string, unknown>;
    const dependency =
      isForwardedDeclaration(declaration) ||
      (typeof module === "string" && this.isDependency?.(module) === true);
    return this.view(record, module, dependency ? record : undefined) as unknown as T;
  }

  /** `writer`: the dependency's top-level declaration this one is, or is an
   *  inline declaration beneath; undefined for the analysed modules' own. */
  private view(
    declaration: Record<string, unknown>,
    module: unknown,
    writer: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    const cached = this.views.get(declaration);
    if (cached) return cached as Record<string, unknown>;
    const reading =
      typeof declaration.kind === "string"
        ? this.sitesOf(declaration as Record<string, unknown> & { kind: string }, module)
        : undefined;
    const fields = reading?.sites ? accessorFields(declaration, reading.sites) : [];
    const delegated = reading?.sites ? delegatedFields(declaration, reading.sites) : [];
    const bound = withDelegatedBindings(
      withAccessorBindings(declaration, fields, reading?.bodyEntry ? readsOnlySelf : undefined),
      delegated,
      reading?.bodyEntry
        ? { resolvedEarlier: (tag) => readsOnlySelf(tag) && expandedAtTemplateInit({ tag: tag.engine, source: tag.source }) }
        : {},
    );
    const written = new Set([...fields, ...delegated].map((field) => field.path));
    // Inline declarations beneath it, each through its own kind.
    const resolve: ((target: RefSentinelTarget) => ResolvedReference | undefined) | undefined =
      typeof module !== "string"
        ? undefined
        : writer
          ? this.forwardedReference && ((target) => this.forwardedReference!(target, module, writer))
          : this.localReference && ((target) => this.localReference!(target, module, declaration));
    const walk = (node: unknown, path: string): unknown => {
      if (written.has(path)) return node;
      if (resolve) {
        const target = refSentinelTarget(node);
        if (target) return resolve(target) ?? node;
      }
      if (!isPlainContainer(node)) return node;
      if (Array.isArray(node)) {
        const items = node.map((item, index) => walk(item, `${path}[${index}]`));
        return items.some((item, index) => item !== node[index]) ? items : node;
      }
      if (path !== "" && isInlineDeclaration(node)) return this.view(node, module, writer);
      let copy: Record<string, unknown> | undefined;
      for (const [key, child] of Object.entries(node)) {
        const read = walk(child, appendConcreteKey(path, key));
        if (read !== child) (copy ??= { ...node })[key] = read;
      }
      return copy ?? node;
    };
    let view = walk(bound, "") as Record<string, unknown>;
    if (writer && typeof module === "string" && typeof view.kind === "string" && this.forwardedKind) {
      const kind = this.forwardedKind(view.kind, module);
      if (kind && kind !== view.kind) view = { ...view, kind };
    }
    this.views.set(declaration, view);
    if (written.size > 0) deliveredPaths.set(view, written);
    return view;
  }
}
