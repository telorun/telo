/**
 * The kinds a declaration runs through: its own and every one it extends, those
 * its body and its scope members are of, and what theirs run through in turn —
 * what a changed kind reaches.
 */
import { isResolvedReference, type AnalysisRegistry } from "@telorun/analyzer";
import type { ResourceDefinition } from "@telorun/sdk";
import { registeredKindOf } from "./controllers/resource-definition/resource-definition-controller.js";
import { holderOf } from "./holder.js";
import { lastTargetOf } from "./live-instance.js";
import type { ModuleContext } from "./module-context.js";
import { handleOfInstance } from "./resource-handle.js";

/** What of a definition is run for an instance of its kind, as opposed to what
 *  describes the kind. */
const BODY_FIELDS = ["resources", "invoke", "run", "targets", "provide", "mount", "base", "inputs", "result", "observed"] as const;

/** Every kind `value` declares something of. A reference and what was put in
 *  the place of one declare nothing. */
export function kindsWritten(value: unknown): Set<string> {
  const kinds = new Set<string>();
  const seen = new Set<object>();
  const visit = (at: unknown): void => {
    if (at === null || typeof at !== "object" || seen.has(at)) return;
    seen.add(at);
    // A handle answers for its target, which may be gone: it is not read.
    if (lastTargetOf(at)) return;
    if (Array.isArray(at)) return at.forEach(visit);
    const prototype = Object.getPrototypeOf(at);
    if ((prototype !== Object.prototype && prototype !== null) || isResolvedReference(at) || holderOf(at) || handleOfInstance(at)) return;
    const { kind } = at as { kind?: unknown };
    if (typeof kind === "string" && kind.includes(".")) kinds.add(kind);
    Object.values(at).forEach(visit);
  };
  visit(value);
  return kinds;
}

function bodyOf(definition: ResourceDefinition): Record<string, unknown> | undefined {
  const held = BODY_FIELDS.flatMap((field) => {
    const value = (definition as unknown as Record<string, unknown>)[field];
    return value === undefined ? [] : [[field, value] as const];
  });
  return held.length > 0 ? Object.fromEntries(held) : undefined;
}

const moduleOf = (definition: ResourceDefinition): string | undefined => definition.metadata.module;

/** The kinds of one load, by what `registry` holds of it, the built-in ones left
 *  out: no edit changes one. */
export class KindReach {
  private readonly reached = new Map<string, ReadonlySet<string>>();

  constructor(private readonly registry: AnalysisRegistry) {}

  /** Every kind a declaration of `module` runs through that writes `kinds`. */
  of(kinds: Iterable<string>, module: string | undefined): Set<string> {
    const found = new Set<string>();
    for (const written of kinds) {
      const definition = this.declared(written, module);
      if (definition) for (const each of this.from(registeredKindOf(definition)!, definition)) found.add(each);
    }
    return found;
  }

  /** The canonical name of the kind `module` spells `written`. */
  canonical(written: string, module: string | undefined): string | undefined {
    return registeredKindOf(this.registry.resolveDefinitionIn(written, module));
  }

  /** The kind `canonical` extends. */
  parentOf(canonical: string): string | undefined {
    const definition = this.definition(canonical);
    const parent = (definition as { extends?: unknown } | undefined)?.extends;
    return typeof parent === "string" ? registeredKindOf(this.declared(parent, moduleOf(definition!))) : undefined;
  }

  /** The kind `canonical` extends, as its document writes it. */
  extendsWrittenBy(canonical: string): string | undefined {
    const definition = this.definition(canonical);
    const parent = definition && (this.registry.documentOf(definition) as { extends?: unknown }).extends;
    return typeof parent === "string" ? parent : undefined;
  }

  definition(canonical: string): ResourceDefinition | undefined {
    const definition = this.registry.resolveDefinition(canonical);
    return registeredKindOf(definition) === canonical ? definition : undefined;
  }

  private from(canonical: string, definition: ResourceDefinition): ReadonlySet<string> {
    const known = this.reached.get(canonical);
    if (known) return known;
    const found = new Set([canonical]);
    this.reached.set(canonical, found);
    const definitions = [definition];
    for (const each of definitions) {
      for (const next of this.writtenBy(each)) {
        const name = registeredKindOf(next)!;
        if (found.has(name)) continue;
        found.add(name);
        definitions.push(next);
      }
    }
    return found;
  }

  /** The kinds a definition extends or writes in its body. */
  private writtenBy(definition: ResourceDefinition): ResourceDefinition[] {
    const parent = (definition as { extends?: unknown }).extends;
    const written = kindsWritten(bodyOf(definition));
    if (typeof parent === "string") written.add(parent);
    return [...written].flatMap((each) => this.declared(each, moduleOf(definition)) ?? []);
  }

  /** The definition of the kind `module` spells `written`, unless it is built in. */
  private declared(written: string, module: string | undefined): ResourceDefinition | undefined {
    const definition = this.registry.resolveDefinitionIn(written, module);
    return definition && registeredKindOf(definition) !== undefined && moduleOf(definition) !== "Telo" ? definition : undefined;
  }
}

/**
 * The module contexts what `context` declares of `kinds` runs in beside its own:
 * one per kind along the way whose body or `base:` mapping is evaluated in the
 * instance of its library the kind was reached through.
 */
export function modulesRunIn(context: ModuleContext, kinds: Iterable<string>, reach: KindReach): Set<ModuleContext> {
  const found = new Set<ModuleContext>();
  const seen = new Map<ModuleContext, Set<string>>();
  const visit = (at: ModuleContext, written: string): void => {
    const known = seen.get(at) ?? new Set();
    seen.set(at, known);
    if (known.has(written)) return;
    known.add(written);
    let scope: ModuleContext | undefined;
    let canonical: string;
    try {
      scope = at.resolveKindScope(written);
      canonical = at.resolveKind(written);
    } catch {
      // Not a kind this module reaches now: an import the next load adds is itself replaced.
      return;
    }
    const definition = scope && reach.definition(canonical);
    if (!scope || !definition) return;
    const body = bodyOf(definition);
    if (body) {
      if (scope !== context) found.add(scope);
      for (const each of kindsWritten(body)) visit(scope, each);
    }
    const parent = reach.extendsWrittenBy(canonical);
    if (parent !== undefined) visit(scope, parent);
  };
  for (const kind of kinds) visit(context, kind);
  return found;
}
