/**
 * `RESOURCE_INPUT_NOT_SUBSTITUTABLE`: a resource supplied to a library's input
 * raises a code more widely than the kind the input is constrained to.
 *
 * A kind may tie a code to an input of its calls (`x-telo-raises`), and a
 * library is checked against its inputs' kinds: a call leaving that input out
 * owes the code no `catches:` entry there. So what is supplied may raise the
 * code only where the kind does — never at every call, nor on another input the
 * kind declares, both of which the library's calls reach with nothing to catch
 * them. What the supplied resource raises is read as a direct call of it is
 * (`resolve-throws-union.ts`); an input handed on is judged as its own kind, so
 * a chain of libraries is judged link by link. An input the kind does not
 * declare is one no call checked against the kind writes. The kernel refuses
 * none of this: the code reaches the library uncaught.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { suppliedInputAnchor, suppliedName, suppliesKind, type HeldEntryImport } from "./held-entry-imports.js";
import { printedKindFor, printKindFor } from "./kind-spelling.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import type { ModuleDocuments } from "./module-documents.js";
import { FALSE, type Condition } from "./presence-condition.js";
import type { ReachingImport } from "./reaching-import.js";
import { contractOfItsOwn } from "./repeat-clearing.js";
import { injectedUnion, kindInputs, readingShapes, type ResolveCtx } from "./resolve-throws-union.js";
import { readResourceInputs, readSuppliedResources } from "./resource-input.js";
import { declaringScopeOf } from "./scope-members.js";
import type { ScopeSite } from "./scope-address.js";
import type { ModuleUnion, SettledModule } from "./settled-module.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { PassFinding } from "./union-passes.js";

/** A reference an import supplies, and where it is read. */
export interface SuppliedReference {
  readonly value: unknown;
  readonly importer: ResourceManifest;
  readonly module: string | undefined;
  readonly within: ScopeSite | undefined;
}

/** A declaration a supplied reference names, and the codes a call of it may
 *  raise — each, unless every call may, with the inputs raising it — and where. */
export interface SuppliedThrower {
  readonly manifest: ResourceManifest;
  readonly codes: readonly { readonly code: string; readonly inputs?: readonly string[]; readonly condition: Condition }[];
}

export interface SubstitutionInputs {
  /** The entry's own modules, and the imports they write. */
  readonly importer: ModuleUnion;
  readonly entries: readonly HeldEntryImport[];
  readonly documents: readonly ModuleDocuments[];
  /** The configurations kept. */
  readonly universe: Condition;
  readonly throws: ResolveCtx;
  /** What `reference` names wherever within `held`. */
  readonly throwersOf: (reference: SuppliedReference, held: Condition) => readonly SuppliedThrower[];
}

/** A resource input's kind, and the codes it raises by input. */
interface Constraint {
  readonly kind: string;
  readonly tied: ReadonlyMap<string, readonly string[]>;
  readonly declared: ReadonlySet<string>;
}

/** Every resource the entry's own imports supply that raises a code more widely
 *  than its input's kind, once per code, at `resources.<input>` of the import. */
export function substitutionFindings(inputs: SubstitutionInputs): PassFinding[] {
  const { importer, universe, documents } = inputs;
  const { union, tables } = importer;
  const { space } = union;
  const constraints = new Map<ModuleDocuments, ReadonlyMap<string, Constraint>>();
  /** The constraints of `library` as `entry` imports it: the same at every
   *  import and point where no contract varies. */
  const constraintsOf = (library: ModuleDocuments, entry: HeldEntryImport, settled: SettledModule): ReadonlyMap<string, Constraint> => {
    if (tables.varying) return tiedInputs(library, inputs, entry, settled);
    let known = constraints.get(library);
    if (!known) constraints.set(library, (known = tiedInputs(library, inputs, entry, settled)));
    return known;
  };
  const found = new Map<string, { diagnostic: AnalysisDiagnostic; condition: Condition }>();
  for (const entry of inputs.entries) {
    const { resolvedModule, resolvedSource } = entry.manifest.metadata as unknown as { resolvedModule?: string; resolvedSource?: string };
    const library = documents.find((d) => d.sourceId === resolvedSource) ?? documents.find((d) => d.module === resolvedModule);
    if (!library) continue;
    const held = space.and(entry.holding.condition, universe);
    const read = importer.split(held, (settled) => {
      const tied = constraintsOf(library, entry, settled);
      const manifest = tied.size > 0 ? settled.importAt(entry) : undefined;
      return manifest && { manifest, tied };
    });
    for (const { condition, value: supply } of read) {
      if (!supply) continue;
      const { manifest } = supply;
      for (const [input, value] of Object.entries(readSuppliedResources(manifest))) {
        const constraint = supply.tied.get(input);
        if (!constraint) continue;
        const module = (manifest.metadata as { module?: string } | undefined)?.module;
        const reference = { value, importer: manifest, module, within: declaringScopeOf(manifest) };
        for (const thrower of inputs.throwersOf(reference, condition)) {
          if (!suppliesKind(thrower.manifest, constraint.kind, tables)) continue;
          for (const raised of thrower.codes) {
            const tied = constraint.tied.get(raised.code);
            const wider = tied && widerThan(raised.inputs, tied, constraint.declared);
            if (!wider) continue;
            // A contract nothing tells the instance of ties no input to the
            // code, which is no evidence that every call raises it.
            const where = importer
              .split(raised.condition, (settled) => settled.tellsInputs(thrower.manifest))
              .reduce((told, each) => (each.value ? space.or(told, each.condition) : told), FALSE);
            if (where === FALSE) continue;
            const diagnostic = refusal(
              suppliedInputAnchor(entry, input),
              notSubstitutableMessage({ entry, input, value, importer: manifest, thrower: thrower.manifest, constraint, code: raised.code, tied, wider }),
            );
            const key = JSON.stringify(diagnostic);
            const known = found.get(key);
            found.set(key, { diagnostic, condition: known ? space.or(known.condition, where) : where });
          }
        }
      }
    }
  }
  return [...found.values()];
}

/** How a code is raised where `tied` says it is not: at every call, or on the
 *  inputs named. Undefined for one raised nowhere else. */
function widerThan(
  inputs: readonly string[] | undefined,
  tied: readonly string[],
  declared: ReadonlySet<string>,
): "every call" | readonly string[] | undefined {
  if (!inputs) return "every call";
  const others = inputs.filter((input) => declared.has(input) && !tied.includes(input));
  return others.length > 0 ? others : undefined;
}

/** The inputs of `library`, as `entry` imports it, constrained to a kind tying
 *  a code to an input. */
function tiedInputs(
  library: ModuleDocuments,
  { importer, throws: resolving }: SubstitutionInputs,
  entry: HeldEntryImport,
  settled: SettledModule,
): ReadonlyMap<string, Constraint> {
  const { defs, aliases, aliasesByModule } = importer.tables;
  const { module } = library;
  const out = new Map<string, Constraint>();
  for (const input of readResourceInputs(library.manifests.find((m) => m.kind === "Telo.Library"))) {
    const definition = definitionInScope<ResourceDefinition>(defs, input.kind, { module }, aliases, aliasesByModule);
    if (!definition) continue;
    // What the library's own check reads the input as, in the instance `entry` makes of it.
    const importPath = [...entry.holders, entry.anchor.alias];
    const standIn = { kind: input.kind, metadata: { name: input.name, module, importPath } } as unknown as ResourceManifest;
    const throws = importer.tables.varying ? readingShapes(resolving, settled.shapesIn(standIn)) : resolving;
    const { codes } = injectedUnion(standIn, definition, throws);
    const tied = new Map([...codes].flatMap(([code, { inputs }]) => (inputs ? [[code, inputs] as const] : [])));
    if (tied.size === 0) continue;
    const kind = moduleAliasScope({ module }, aliases, aliasesByModule).resolveKind(input.kind) ?? input.kind;
    out.set(input.name, { kind, tied, declared: kindInputs(definition, throws) });
  }
  return out;
}

const either = (names: readonly string[]): string => names.map((name) => `'${name}'`).join(" or ");

function notSubstitutableMessage(at: {
  readonly entry: HeldEntryImport;
  readonly input: string;
  readonly value: unknown;
  readonly importer: ResourceManifest;
  readonly thrower: ResourceManifest;
  readonly constraint: Constraint;
  readonly code: string;
  readonly tied: readonly string[];
  readonly wider: "every call" | readonly string[];
}): string {
  const expected = printKindFor(at.importer, at.constraint.kind);
  const own = at.wider === "every call" && contractOfItsOwn(at.thrower);
  const raises = `raises '${at.code}' ${at.wider === "every call" ? "at every call" : `where a call writes ${either(at.wider)}`}`;
  return (
    `Import '${at.entry.anchor.alias}': resource input '${at.input}' is '${suppliedName(at.value)}' of kind ` +
    `${printedKindFor(at.importer, at.thrower)}, which ${own ? "writes its own `inputType` and so " : ""}${raises}, while ${expected} raises ` +
    `it only where a call writes ${either(at.tied)}. The library was checked against ${expected}, so nothing in it has to catch that code. ` +
    `${own ? "Remove that `inputType`, or supply" : "Supply"} a resource that raises it only where ${either(at.tied)} is written, or one whose ` +
    "kind handles the failure and does not list the code in its `throws:`."
  );
}

function refusal(via: ReachingImport, message: string): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "RESOURCE_INPUT_NOT_SUBSTITUTABLE",
    source: "telo-analyzer",
    message,
    data: { filePath: via.filePath, path: via.path, ...(via.resource ? { resource: via.resource } : {}) },
  };
}
