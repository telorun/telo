/**
 * One instance of an imported library: what its context was made with, and the
 * declarations a load's reading of the library makes of that. An import derives
 * them as it creates the instance, and a reconcile again of the edited files
 * while the instance stands.
 */
import type { AnalysisDiagnostic, AnalysisRegistry, ParsedExportEntry } from "@telorun/analyzer";
import { runtimeCodeOf } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";
import { refuseExpansionConstructs } from "../../expansion-refusals.js";
import type { LibraryAnalysisHost } from "../../internal-context.js";
import type { ModuleContext } from "../../module-context.js";
import { importChoices, type ImportChoices } from "../../running-configuration.js";
import { refuseInPlaceCycleModuleInputs } from "../resource-definition/in-place-cycle-guard.js";
import type { LibraryScope } from "./library-scope.js";

/** What decides every choice of a library's documents. */
export type LibraryInputs = Parameters<ImportChoices["expand"]>[0];

export interface LibraryInstance {
  /** The resolved URL of the import, which its scope is held under. */
  readonly url: string;
  readonly moduleName: string;
  readonly moduleIdentity: string;
  readonly context: ModuleContext;
  readonly inputs: LibraryInputs;
  readonly exportEntries: readonly ParsedExportEntry[];
  readonly kindEntries: readonly { readonly name: string; readonly alias?: string }[];
  /** What its `reexport: true` imports brought. */
  readonly reexports: LibraryScope["reexports"];
}

const instances = new WeakMap<ModuleContext, LibraryInstance>();

export function recordLibraryInstance(instance: LibraryInstance): void {
  instances.set(instance.context, instance);
}

/** Build a library's export tables from what its imports export now. */
export function buildLibraryExports({ context, exportEntries, kindEntries, moduleIdentity, moduleName }: LibraryInstance): void {
  context.buildExportTable(exportEntries, kindEntries, moduleIdentity, moduleName);
}

/** The library `context` holds the resources of; undefined for the root's. */
export function libraryInstanceOf(context: ModuleContext): LibraryInstance | undefined {
  return instances.get(context);
}

/** The refusals of a library, judged once per library scope — the scope is held
 *  per resolved URL, and its raw manifests never change. */
function judgedOnce(judge: (scope: LibraryScope, host: LibraryAnalysisHost) => AnalysisDiagnostic[]) {
  const judged = new WeakMap<LibraryScope, AnalysisDiagnostic[]>();
  return (scope: LibraryScope, host: LibraryAnalysisHost): AnalysisDiagnostic[] => {
    let found = judged.get(scope);
    if (!found) judged.set(scope, (found = judge(scope, host)));
    return found;
  };
}
const expansionRefusals = judgedOnce(({ rawManifests, registry }, { analyzer, loadTimeDocuments }) =>
  analyzer.expansionRefusals(rawManifests, registry, loadTimeDocuments),
);
const formRefusals = judgedOnce(({ rawManifests, registry }, { analyzer }) => analyzer.referenceForms(rawManifests, registry));

/** Refuse a library no import can create, as `telo check` refuses it at the
 *  library itself; the entry's own modules are refused by the load's analysis,
 *  a library's are not part of it. */
export function refuseMalformedLibrary(scope: LibraryScope, host: LibraryAnalysisHost, alias: string, libraryName: string): void {
  // An author-written `__ref` key, which only resolution may write, and its
  // expansion constructs — a tag or a `...` splice where none may stand, a tag's
  // mapping of the wrong shape, a `!ref` outside the grammar.
  refuseExpansionConstructs(expansionRefusals(scope, host));
  // A stamp its author wrote — the load refused those of a library it reached —
  // refused before anything of the library is expanded or read.
  if (scope.writtenStamps.length > 0) {
    throw new RuntimeError(
      "ERR_METADATA_RESERVED_FIELD",
      scope.writtenStamps
        .map((message) => `Imported library '${libraryName}', reached through import '${alias}': ${message}`)
        .join("\n"),
    );
  }
  // A slot whose value branch could not finish validating its value holds no
  // verdict, refused under its own code before any reference form.
  const forms = formRefusals(scope, host);
  if (forms.length > 0) {
    const refused = forms.filter((d) => d.code === forms[0]!.code);
    throw new RuntimeError(runtimeCodeOf(String(refused[0]!.code)), refused.map((d) => d.message).join("\n"));
  }
  refuseInPlaceCycleModuleInputs(libraryDocumentOf(scope.rawManifests));
}

export function libraryDocumentOf(manifests: readonly ResourceManifest[]): any {
  return manifests.find((m) => m.kind === "Telo.Library")!;
}

/** What the choices of the library instance at `needPath` are decided over. A
 *  shape of a module the library imports, which its kinds read, is decided here
 *  too: through the library's own import of it, as the analysis reads it. */
export function libraryChoices(scope: LibraryScope, needPath: readonly string[]): ImportChoices {
  return importChoices(scope.choiceDocumentsAt(needPath), scope.registry, scope.targetsAt(needPath));
}

export interface LibraryDeclarations {
  /** The library's own documents, normalized: every one a fresh copy. */
  readonly manifests: ResourceManifest[];
  /** The registry as the configuration `inputs` decide holds it. */
  readonly view: AnalysisRegistry;
}

/** The library's documents as `inputs` decide every choice in them, before any
 *  is registered: an unchosen branch never exists. Kept as what the instance at
 *  `needPath` runs, which a pointer entering it is read against. */
export function libraryDeclarations(
  scope: LibraryScope,
  choices: ImportChoices,
  needPath: readonly string[],
  inputs: LibraryInputs,
  { analyzer, libraryInstances }: Pick<LibraryAnalysisHost, "analyzer" | "libraryInstances">,
): LibraryDeclarations {
  const expanded = choices.expand(inputs);
  const imported = (m: ResourceManifest) => {
    const module = (m.metadata as { module?: unknown } | undefined)?.module;
    return typeof module === "string" && module !== scope.identity;
  };
  const own = expanded.filter((m) => !imported(m));
  if (choices.holdsChoices) {
    const others = (libraryInstances.get(scope.identity) ?? []).filter((each) => each.importPath.join("\0") !== needPath.join("\0"));
    libraryInstances.set(scope.identity, [...others, { importPath: needPath, manifests: own }]);
  }
  // Normalized per site: Phase-5 injection mutates a registered resource's ref
  // fields in place, so two instances must never share manifest object identity.
  const manifests = analyzer.normalize(own, scope.registry, scope.targetsAt(needPath));
  // Every kernel read of a named shape for this library — its entries' first,
  // and those of the modules it imports its kinds read — goes through the
  // configuration these inputs decided.
  return { manifests, view: scope.registry.forConfiguration([...manifests, ...expanded.filter(imported)]) };
}

/** Refuse a reference to a resource input the instance holds none for. */
export function refuseOmittedInputs(
  analyzer: LibraryAnalysisHost["analyzer"],
  manifests: ResourceManifest[],
  registry: AnalysisRegistry,
  omitted: ReadonlySet<string>,
  alias: string,
  libraryName: string,
): void {
  const refusals = analyzer.omittedInputRefusals(manifests, registry, omitted);
  if (refusals.length === 0) return;
  throw new RuntimeError(
    "ERR_RESOURCE_INPUT_OPTIONAL_REFERENCED",
    `Import '${alias}' omits a resource input module '${libraryName}' references where it may be ` +
      `absent: ${refusals.join(" ")}`,
  );
}

/**
 * The order the library's resources are created in, computed in its OWN scope, so
 * an anonymous child resolves against the declaring library, not the consumer. A
 * cycle purely among a library's own resources is invisible to the root graph
 * (which stops at the import boundary), so this is the only place it surfaces.
 * `null` on a reference error too, which the load's analysis reported.
 */
export function libraryInitOrder(
  analyzer: LibraryAnalysisHost["analyzer"],
  manifests: ResourceManifest[],
  registry: AnalysisRegistry,
  libraryName: string,
): string[] | null {
  const { order, cycleError } = analyzer.prepare(manifests, registry);
  if (cycleError) {
    throw new RuntimeError("ERR_CIRCULAR_DEPENDENCY", `Circular dependency in imported library '${libraryName}': ${cycleError}`);
  }
  return order;
}
