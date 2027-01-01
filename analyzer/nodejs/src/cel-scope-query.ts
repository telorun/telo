import { appendConcreteKey } from "@telorun/sdk";
import type { LibraryDeclarations } from "./library-declarations.js";
/**
 * **Ask what a CEL site sees, from outside the analysis pass.**
 *
 * The pass resolves a scope per expression as it walks. An IDE has no walk: it
 * has a cursor, and needs the same answer for one address — often for an
 * expression the last analysis never saw, because the user is typing it. So the
 * query is driven by (manifest, path) rather than by a visitor event, and the
 * `x-telo-context` match is recomputed here exactly as the visitor computes it
 * (`extractContextsFromSchema` + `pathMatchesScope`, the same two functions).
 *
 * The scope RULE itself is not re-implemented — {@link CelScopeResolver} is the
 * one that answers, here and in the pass. What this module adds is the way in.
 */
import type { DeclarationRequests } from "./declaration-requests.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { AliasResolver, type ModuleScopes } from "./alias-resolver.js";
import { buildCelEnvironment } from "./cel-environment.js";
import { ModuleFunctionIndex, plainCallables } from "./module-function-index.js";
import { CelScopeResolver, type CelScope, type ReferrerVariant, type RootSource, type SiteTyping } from "./cel-scope.js";
import { undeclaredRootsAt } from "./context-undeclared-roots.js";
import { withheldReason } from "./context-withheld.js";
import { DefinitionRegistry } from "./definition-registry.js";
import {
  accessorRootsAt,
  accessorSiteAt,
  celEvalModeAt,
  governedCelEvalSites,
  scopeMatchOf,
} from "./eval-paths.js";
import { buildKernelGlobalsIndex } from "./kernel-globals.js";
import { needReadingsOf } from "./need-readings.js";
import { bodyResourcesFor } from "./template-body-resources.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { navigateConcretePath } from "@telorun/sdk";
import { kindAtPath } from "./validate-cel-context.js";
import { resolveLocalRef, walkStepArray } from "./schema-walk.js";
import { readStepSlot } from "./step-slot.js";
import {
  observedDeclarations,
  celScopeHolderOf,
  scopedResourcesOf,
  buildObservedStateResourcesSchema,
} from "./validate-observed-state.js";
import {
  contextChainAt,
  extractContextsFromSchema,
  getContextHolder,
  getContextHolderPath,
  readContextFrom,
  readRefFromPath,
  type MatchedContext,
} from "./validate-cel-context.js";
import { CONTEXT_REF_FROM, refFromPaths } from "./context-ref-from.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

/** Where a CEL context binding was declared: the manifest that declares it,
 *  by identity, plus the concrete path within it. Identity rather than the
 *  object because a host locates a manifest in its own loaded files, which is
 *  what carries the source ranges. */
export interface ContextDeclarationSite {
  kind: string;
  name: string;
  path: string;
  /** The declaring module, when the manifest carries one. Part of the identity,
   *  not decoration: a resource name is unique inside its module and not across a
   *  flattened set, so `(kind, name)` alone lets a host locating this site land on
   *  another library's same-named document — which for go-to-declaration means
   *  jumping to the wrong file with nothing to indicate it. */
  module?: string;
}

/** Join a concrete path segment, tolerating an empty base (the manifest root). */
function joinPath(base: string, segment: string): string {
  return appendConcreteKey(base, segment);
}

/** The analyzer state a query resolves against — what an `AnalysisRegistry`
 *  already holds, plus the manifest set the caller analyzed. */
export interface CelScopeQueryContext {
  defs: DefinitionRegistry;
  aliases: AliasResolver;
  aliasesByModule: Map<string, AliasResolver>;
  /** The imported libraries' own declarations the analysis indexed. */
  libraries?: LibraryDeclarations;
  /** The catch ladder's answer for a catch entry's caught data
   *  (`CelScopeInputs.caughtDataAt`). */
  caughtDataAt?: (m: ResourceManifest, path: string) => Record<string, any> | undefined;
  /** The declaration the analysis reads `path` of `resource` in — the innermost
   *  one written inline on the way, else the resource itself — as a query over
   *  the analysed set holds it: what a site inheriting the roots of its
   *  placements is answered by. */
  placedAt?: (resource: ResourceManifest, path: string) => PlacedSite | undefined;
}

/** One site as the analysed set holds it. */
export interface PlacedSite {
  readonly query: CelScopeQuery;
  readonly resource: ResourceManifest;
  readonly path: string;
}

/**
 * A reusable scope query over one manifest set.
 *
 * Built once per analysis rather than per keystroke: the observed-state index
 * and the kernel globals are a function of the whole set, and rebuilding them
 * for every cursor move would put a full-set walk on the hover path.
 */
export class CelScopeQuery {
  private readonly resolver: CelScopeResolver;
  /** The resource the resolver is currently entered on — `enterResource` is the
   *  per-resource half of the rule, so re-entering per query is only needed when
   *  the cursor moves to a different resource. */
  private entered: ResourceManifest | undefined;
  /** Resolved scopes, keyed by resource and path. A context-matched site builds
   *  a fresh typed environment by design (a clone plus a re-registration of
   *  every variable), which is affordable once per site in a batch pass and not
   *  once per site per KEYSTROKE — which is what a whole-file colourizer asks
   *  for. The lifetime is this query's, which is the analysis's. */
  private readonly scopeCache = new Map<ResourceManifest, Map<string, CelScope>>();

  constructor(
    /** The set's declarations, by request — the slots referencing one among
     *  them. */
    private readonly declarations: DeclarationRequests,
    ctx: CelScopeQueryContext,
    /** CEL call names per declaring module (`moduleCallNamesByModule`): the
     *  editor resolves a module call exactly as the checker does, since an
     *  offered name is a claim that `telo check` will accept it. */
    moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>,
    celEnv?: CelEnvironment,
  ) {
    const { defs, aliases, aliasesByModule, libraries } = ctx;
    const rootModules = new Set<string>();
    for (const m of declarations.moduleDocuments()) {
      const identity = moduleIdentityOfDocument(m);
      if (identity) rootModules.add(identity);
    }
    const scopes: ModuleScopes = { aliasesByModule, rootModules, libraries };
    const observed = [...observedDeclarations(declarations, defs, aliases, scopes)];
    const observedState = new Map(observed.map((d) => [d.key, d.resource]));
    const reportsObservedState = [...observedState.values()].some((r) => r.status || r.reading);
    const moduleFunctions = new ModuleFunctionIndex(plainCallables(declarations), {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      moduleCallNames,
    }).plain();
    this.resolver = new CelScopeResolver({
      celEnv: celEnv ?? buildCelEnvironment(),
      defs,
      aliases,
      scopes,
      declarations,
      shapes: defs.shapeLookup,
      kernelGlobals: buildKernelGlobalsIndex(
        declarations,
        observedState,
        moduleFunctions,
        undefined,
        scopedResourcesOf(observed, (m) => celScopeHolderOf(m, defs, aliases, aliasesByModule)),
        undefined,
        bodyResourcesFor(defs, aliases, scopes),
        undefined,
        needReadingsOf(defs, aliases, scopes),
      ),
      moduleFunctions,
      moduleManifest:
        declarations.moduleDocuments().find((mm) => mm.kind === "Telo.Application") ??
        declarations.moduleDocuments().find((mm) => mm.kind === "Telo.Library"),
      observedStateContext: reportsObservedState
        ? {
            type: "object",
            additionalProperties: true,
            properties: { resources: buildObservedStateResourcesSchema(observedState, true) },
          }
        : null,
      moduleCallNames,
      callableFlags: moduleFunctions.flags,
      definitionOf: (m) => this.definitionFor(m),
      caughtDataAt: ctx.caughtDataAt,
    });
    this.ctx = ctx;
  }

  private readonly ctx: CelScopeQueryContext;

  /** The manifest a cursor's document addresses — what `findManifest` answers
   *  over a list, asked by name. */
  resourceFor(kind: string | undefined, name: string | undefined): ResourceManifest | undefined {
    if (!kind || !name) return undefined;
    return this.declarations.names.declarationsOf(name).find((m) => m.kind === kind);
  }

  /**
   * What CEL at `path` in `resource` is typed against.
   *
   * `path` is the CONCRETE path, indices and all (`routes[0].handler.url`) —
   * an `x-telo-context` region, an error-bearing branch and a step's identity
   * are each addressed per item, so an index-erased path resolves the wrong
   * scope or none.
   */
  scopeAt(resource: ResourceManifest, path: string): CelScope {
    let byPath = this.scopeCache.get(resource);
    if (!byPath) this.scopeCache.set(resource, (byPath = new Map()));
    const cached = byPath.get(path);
    if (cached) return cached;
    const placed = this.ctx.placedAt?.(resource, path);
    if (placed?.query.placementsDecideAt(placed.resource, placed.path)) {
      const scope = placed.query.scopeAt(placed.resource, placed.path);
      byPath.set(path, scope);
      return scope;
    }
    if (this.entered !== resource) {
      this.resolver.enterResource(resource, this.definitionFor(resource));
      this.entered = resource;
    }
    const { contextSchema, matchedScope, contexts } = this.matchContext(resource, path);
    const sites = this.evalSites(resource);
    const accessor = sites ? accessorSiteAt(sites, path) : undefined;
    const site = {
      source: resource,
      path,
      contextSchema,
      matchedScope,
      contexts,
      mode: (sites ? celEvalModeAt(sites, path) : undefined) ?? undefined,
    };
    // Where several referrers type a binding, a member is offered only when
    // every one of their types declares it.
    const variants = this.resolver.siteVariants(site);
    const typed = this.resolver.scopeFor(
      variants.length > 1 ? { ...site, variant: commonVariant(variants) } : site,
    );
    const scope =
      accessor && sites
        ? { ...typed, accessorBindings: [...accessorRootsAt(sites, path).names, ...(typed.inheritedRoots?.keys() ?? [])] }
        : typed;
    byPath.set(path, scope);
    return scope;
  }

  /** Whether the regions in force at `path` say what a root none of them
   *  declares reads as (`additionalProperties` of an `x-telo-context`). */
  private placementsDecideAt(resource: ResourceManifest, path: string): boolean {
    return undeclaredRootsAt(this.matchContext(resource, path).contexts ?? []) !== undefined;
  }

  /** The eval sites of `resource` — read off the gate the analysis pass applies
   *  to the resource's kind. */
  private evalSites(resource: ResourceManifest) {
    const { defs } = this.ctx;
    return governedCelEvalSites(this.definitionFor(resource), defs, defs.shapeLookup);
  }

  /**
   * Where a CEL context binding was DECLARED — the manifest node the
   * `x-telo-context-*` annotation derived it from.
   *
   * The mirror of {@link scopeAt}: that one resolves the annotation into a
   * schema and the provenance is gone by the time it returns, while
   * go-to-declaration wants the path and not the schema. Re-walking the
   * annotation is what keeps `CelScope` free of an origin field every type
   * consumer would have to ignore.
   *
   * Generic over the annotation, so `request.query` lands on the route's own
   * `request.schema.query`, `self.<field>` on the definition's `schema`, and
   * `result.<field>` on the INVOKED resource's `outputType` — one walk, no
   * transport and no resource kind named here.
   *
   * Every candidate path is checked against the manifest before it is returned,
   * so a binding the author never declared (a context annotation's static
   * fallback properties) resolves to nothing rather than to a guessed node.
   */
  contextDeclarationSite(
    resource: ResourceManifest,
    sitePath: string,
    parts: string[],
  ): ContextDeclarationSite | undefined {
    if (parts.length < 2) return undefined;
    // The innermost region declaring the name is the one it is read from.
    const declaring = [...(this.matchContext(resource, sitePath).contexts ?? [])]
      .reverse()
      .find((ctx) => ctx.schema?.properties?.[parts[0]!] !== undefined);
    const matchedScope = declaring?.scope;
    const annotated = declaring?.schema.properties[parts[0]!] as Record<string, any> | undefined;
    if (!annotated) return undefined;

    const origin = this.originOf(annotated, resource, sitePath, matchedScope);
    if (!origin) return undefined;

    // The ORIGIN decides the shape rather than positional fallthrough. A
    // property-map origin holds the names themselves, so its first hop is direct
    // and ONLY direct — trying `properties` there would let an author's own
    // `properties:` key win over the name they wrote. Every deeper hop, and
    // every hop of a JSON-Schema origin, goes through `properties`, with the
    // inline `{ kind, schema }` wrapper as the one alternative a type field is
    // routinely written as.
    let base = origin.path;
    for (let i = 1; i < parts.length; i++) {
      const candidates =
        i === 1 && origin.propertyMap
          ? [joinPath(base, parts[i])]
          : [
              joinPath(joinPath(base, "properties"), parts[i]),
              joinPath(joinPath(joinPath(base, "schema"), "properties"), parts[i]),
            ];
      const hit = candidates.find(
        (candidate) => navigateConcretePath(origin.manifest, candidate) !== undefined,
      );
      if (!hit) return undefined;
      base = hit;
    }

    const metadata = origin.manifest.metadata as { name?: string; module?: string } | undefined;
    if (!origin.manifest.kind || !metadata?.name) return undefined;
    return {
      kind: origin.manifest.kind,
      name: metadata.name,
      path: base,
      ...(metadata.module === undefined ? {} : { module: metadata.module }),
    };
  }

  /** The manifest and path an annotated context property is derived from, and
   *  whether that node holds a property MAP (names directly) or a JSON Schema. */
  private originOf(
    annotated: Record<string, any>,
    resource: ResourceManifest,
    sitePath: string,
    matchedScope: string | undefined,
  ): { manifest: Record<string, any>; path: string; propertyMap: boolean } | undefined {
    const root = resource as Record<string, any>;

    // Read from the object holding the region, crossing the reference sites on
    // the way exactly as the typing does: the binding is declared where the
    // path lands, a property map there, or the type a reference site names.
    const from = annotated["x-telo-context-from"];
    if (typeof from === "string") {
      const holderPath = (matchedScope ? getContextHolderPath(sitePath, matchedScope) : undefined) ?? "";
      const holder = (holderPath ? navigateConcretePath(root, holderPath) : root) as Record<string, any> | undefined;
      if (!holder || typeof holder !== "object") return undefined;
      const reading = readContextFrom(from, holder, {
        contextHolderAt: { root, path: holderPath },
        referenceHost: this.resolver.referenceHost,
      });
      const [landed, ...more] = reading.values;
      if (reading.unresolved || !landed || more.length > 0 || landed.at === undefined) return undefined;
      return { manifest: landed.holder, path: landed.at, propertyMap: landed.atReference !== true };
    }

    const fromRoot = annotated["x-telo-context-from-root"];
    if (typeof fromRoot === "string") {
      return { manifest: root, path: fromRoot.split("/").join("."), propertyMap: false };
    }

    // Cross-manifest: the binding is declared by whatever this slot REFERENCES,
    // which is the node a reader wants when a result's members do not resolve.
    const refFrom = annotated[CONTEXT_REF_FROM];
    if (refFrom !== undefined) {
      const holder = matchedScope ? getContextHolder(sitePath, matchedScope, root) : root;
      const site = {
        manifestRoot: root,
        sitePath,
        declarations: this.declarations,
        referenceHost: this.resolver.referenceHost,
        shapes: this.ctx.defs.shapeLookup,
      };
      // The alternative the typing reads: the first that names something.
      for (const segments of refFromPaths(refFrom) ?? []) {
        const reading = readRefFromPath(segments, holder, site);
        if (reading.state === "nothing") continue;
        if (reading.state !== "named" || reading.fieldAbsent) return undefined;
        return { manifest: reading.declaration, path: reading.field.join("."), propertyMap: false };
      }
      return undefined;
    }

    // A kind's own declaration: the target is the `Telo.Definition` document,
    // which is an ordinary manifest in the set. The slot holds a `!ref` to a
    // `resources:` entry; the entry's own field wins where it narrows one, else
    // the declaration is the entry's KIND. The first slot that resolves to an
    // entry is the one the type resolver reads, so it is the one navigated.
    const fromRefKind = annotated["x-telo-context-from-ref-kind"];
    const slots = Array.isArray(fromRefKind) ? fromRefKind : [fromRefKind];
    for (const slotSpec of slots) {
      if (typeof slotSpec !== "string") continue;
      const hash = slotSpec.indexOf("#");
      // `continue`, never `return`: a malformed spec is one entry of a list the
      // type resolver walks to the end, and aborting here made the two answer
      // differently for the same annotation.
      if (hash <= 0) continue;
      const field = slotSpec.slice(hash + 1);
      const namedKind = kindAtPath(root, slotSpec.slice(0, hash));
      if (!namedKind) continue;
      if (namedKind.entry?.[field] !== undefined) {
        const index = (root.resources as unknown[]).indexOf(namedKind.entry);
        return { manifest: resource, path: `resources[${index}].${field}`, propertyMap: false };
      }
      const kindValue = namedKind.kind;
      // The kind was read off THIS resource, so it is spelled in the alias scope
      // of the module that declared it — not the entry's.
      const scope = moduleAliasScope(resource.metadata, this.ctx.aliases, this.ctx.aliasesByModule);
      const canonical = scope.resolveKind(kindValue) ?? kindValue;
      const dot = canonical.indexOf(".");
      const owningModule = dot === -1 ? undefined : canonical.slice(0, dot);
      const suffix = canonical.slice(dot + 1);
      // Matched by MODULE AND NAME once the canonical form carries a module: a
      // definition name is unique inside its module and not across a flattened
      // set, so two libraries each declaring an `Api` would otherwise resolve to
      // whichever came first — and the editor would type a context region off the
      // wrong kind's annotations, silently. Falls back to name alone only when the
      // kind did not resolve to a canonical form, where there is nothing to narrow
      // by and a best-effort match is still better than none.
      const named = this.declarations
        .kindDocuments()
        .filter((m) => (m.metadata as { name?: string } | undefined)?.name === suffix) as Record<string, any>[];
      const target =
        (owningModule
          ? named.find((m) => (m.metadata as { module?: string } | undefined)?.module === owningModule)
          : undefined) ?? (owningModule && named.length > 1 ? undefined : named[0]);
      // Fall through to the next spec when this one names no kind, or names one
      // that does not declare the field — the same order the TYPE resolver
      // takes, so go-to-declaration lands where the type came from instead of on
      // a field the target never had.
      if (!target || target[field] === undefined) continue;
      return { manifest: target, path: field, propertyMap: false };
    }
    if (slots.some((s) => typeof s === "string")) return undefined;

    // `x-telo-context-element-from` / `-element-from-item` / `-collection-from`
    // type a binding from an EXPRESSION, so there is no declaration to navigate to.
    return undefined;
  }

  /**
   * Where the step named `stepName` is declared in `resource`, as a concrete
   * path (`steps[2]`), or undefined when the resource declares no step body or
   * holds no such step.
   *
   * For go-to-declaration on `steps.<name>.result`, which is the one CEL scope
   * whose members ARE written somewhere in the manifest but are reached through
   * no reference slot. Driven by the kind's own step-body annotation and the
   * shared nesting walk, so a step inside a `try:` inside a `catch:` is found
   * and no resource kind is named here.
   */
  stepDeclarationPath(resource: ResourceManifest, stepName: string): string | undefined {
    const schema = this.definitionFor(resource)?.schema as Record<string, any> | undefined;
    const props = schema?.properties as Record<string, any> | undefined;
    if (!schema || !props) return undefined;
    for (const [fieldName, fieldSchema] of Object.entries(props)) {
      if (!readStepSlot(fieldSchema)) continue;
      const steps = (resource as Record<string, any>)[fieldName];
      if (!Array.isArray(steps)) continue;
      const itemSchema = resolveLocalRef(
        (fieldSchema as Record<string, any>).items as Record<string, any> | undefined,
        schema,
      );
      let found: string | undefined;
      walkStepArray(steps, itemSchema, schema, fieldName, (step, stepPath) => {
        if (found === undefined && step.name === stepName) found = stepPath;
      });
      if (found) return found;
    }
    return undefined;
  }

  /** The kind's declaration, resolved in the scope of the module that DECLARED
   *  this resource — the same rule the manifest visitor applies, and the reason
   *  it has to be the same one: everything this query offers is read off the
   *  definition, so resolving a forwarded library resource's `kind: Acme.Router`
   *  through the entry's aliases alone found nothing and the editor silently
   *  offered no `request` / `result` at a site `telo check` accepts. A
   *  completion list is a claim that the name it offers will pass the checker,
   *  so the two must resolve a kind identically. */
  private definitionFor(resource: ResourceManifest): ResourceDefinition | undefined {
    const { defs, aliases, aliasesByModule } = this.ctx;
    const scope = moduleAliasScope(resource.metadata, aliases, aliasesByModule);
    const canonical = scope.resolveKind(resource.kind);
    return defs.resolve(resource.kind) ?? (canonical ? defs.resolve(canonical) : undefined);
  }

  /** The `x-telo-context` region this path falls in, matched exactly as the
   *  manifest visitor matches it for an expression it walked onto. */
  private matchContext(
    resource: ResourceManifest,
    path: string,
  ): { contextSchema?: Record<string, any>; matchedScope?: string; contexts?: MatchedContext[] } {
    const schema = this.ctx.defs.effectiveSchemaOf(this.definitionFor(resource)) as Record<string, any> | undefined;
    if (!schema) return {};
    const contexts = contextChainAt(extractContextsFromSchema(schema, this.ctx.defs.shapeLookup), path);
    const innermost = contexts[contexts.length - 1];
    return innermost ? { contextSchema: innermost.schema, matchedScope: innermost.scope, contexts } : {};
  }
}

/** The members every variant's type of each binding declares. */
function commonVariant(variants: readonly ReferrerVariant[]): ReferrerVariant {
  const through = new Map<string, SiteTyping>();
  for (const key of new Set(variants.flatMap((v) => [...(v.through?.keys() ?? [])]))) {
    through.set(key, commonTyping(variants.flatMap((v) => v.through?.get(key) ?? [])));
  }
  return {
    ...commonTyping(variants),
    referrers: variants.flatMap((v) => v.referrers),
    ...(through.size > 0 ? { through } : {}),
  };
}

function commonTyping(typings: readonly SiteTyping[]): SiteTyping {
  const bindings: Record<string, Record<string, any>> = {};
  for (const name of new Set(typings.flatMap((t) => Object.keys(t.bindings)))) {
    bindings[name] = commonShape(typings.flatMap((t) => t.bindings[name] ?? []));
  }
  const inherited: Record<string, readonly RootSource[]> = {};
  for (const typing of typings) {
    for (const [name, sources] of Object.entries(typing.inherited ?? {})) {
      const held = inherited[name] ?? [];
      inherited[name] = [...held, ...sources.filter((each) => !held.some((other) => other.label === each.label && other.kind === each.kind))];
    }
  }
  const unbound = Object.assign({}, ...typings.map((t) => t.unbound ?? {})) as Record<string, Record<string, any>>;
  return {
    bindings,
    ...(Object.keys(inherited).length > 0 ? { inherited } : {}),
    ...(Object.keys(unbound).length > 0 ? { unbound } : {}),
  };
}

function commonShape(all: readonly Record<string, any>[]): Record<string, any> {
  // A node one typing withholds is offered by none.
  const withheld = all.find((shape) => withheldReason(shape) !== undefined);
  if (withheld) return withheld;
  // One saying nothing accepts whatever the others declare.
  const saying = all.filter((shape) => Object.keys(shape).length > 0);
  const [first, ...rest] = saying.length > 0 ? saying : all;
  if (!first || rest.length === 0) return first ?? {};
  const properties = first.properties;
  if (!properties || typeof properties !== "object") return first;
  const common: Record<string, any> = {};
  for (const [key, schema] of Object.entries(properties as Record<string, any>)) {
    const each = [schema, ...rest.map((s) => s.properties?.[key])];
    if (each.some((s) => !s || typeof s !== "object")) continue;
    common[key] = commonShape(each);
  }
  return { ...first, properties: common, additionalProperties: false };
}
