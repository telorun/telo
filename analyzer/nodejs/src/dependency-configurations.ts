import type { ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { expansionTagOf, isExpansionSentinel, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { ABSENT, memberOfValue, PRESENT, type Assignment } from "./configuration-dimensions.js";
import { edgesFrom } from "./flatten-for-analyzer.js";
import { kindDeclarationOf } from "./kind-declaration.js";
import { filesOf, kindDocumentIn } from "./loaded-kind-scope.js";
import type { LoadedGraph, LoadedModule } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import { writtenFulfilmentOf, writtenSupplyOf, type WrittenSupply } from "./need-supply-options.js";
import { needTypeOf, readNeeds } from "./need-type.js";
import { readResourceInputs, readSuppliedResources } from "./resource-input.js";
import type { AnalysisDiagnostic } from "./types.js";

/**
 * Which of a library's own findings an application can reach, by the
 * configurations each holds in (`data.configurations`, in the library's own
 * dimensions) against what each import of the library fixes. Conservative: a
 * dimension an import does not fix with a literal — an expression, a need left
 * to the environment or supplied by one of the importer's own, a member no
 * literal reads — agrees with every value, so a finding is dropped only when no import can reach it.
 * Browser-safe.
 */

/** One import of a library, as the declaring file holds it, and the module it
 *  is written in. */
interface LibraryImport {
  readonly document: Record<string, unknown>;
  readonly importer: LoadedModule;
}

/** A library whose findings are asked about, in the graph loading it. */
export interface ImportedLibrary {
  readonly graph: LoadedGraph;
  readonly module: LoadedModule;
  readonly document: ResourceManifest;
}

/** Every import reaching the library at `librarySource`, from every module
 *  `graph` loads: its `imports:` entries and its scope members. */
export function importsOfLibrary(graph: LoadedGraph, librarySource: string): LibraryImport[] {
  const out: LibraryImport[] = [];
  for (const [source, importer] of graph.modules) {
    for (const edge of edgesFrom(graph, source)) {
      if (edge.targetSource !== librarySource) continue;
      if ("member" in edge) {
        out.push({ document: edge.member, importer });
        continue;
      }
      const doc = importer.owner.manifests.find((m) => m?.kind === "Telo.Import" && m.metadata?.name === edge.alias);
      if (doc) out.push({ document: doc as unknown as Record<string, unknown>, importer });
    }
  }
  return out;
}

/** Whether a dependency's finding holds in a configuration some import of the
 *  library reaches. A finding with no `configurations` holds in all of them; an
 *  empty list — a branch no configuration takes — in none. */
export function reachableByImports(
  diagnostic: AnalysisDiagnostic,
  library: ImportedLibrary | undefined,
  imports: readonly LibraryImport[],
): boolean {
  const entries = (diagnostic.data as { configurations?: unknown } | undefined)?.configurations;
  if (!Array.isArray(entries)) return true;
  if (entries.length === 0) return false;
  if (imports.length === 0 || !library) return true;
  return imports.some((imported) =>
    (entries as Assignment[]).some((entry) =>
      Object.entries(entry).every(([key, value]) => {
        const test = importFixes(library, imported, key);
        return !test || test(value);
      }),
    ),
  );
}

/** What `imported` fixes the library's dimension `key` to, as a test of a
 *  dimension value; undefined when it leaves the dimension open. */
function importFixes(
  library: ImportedLibrary,
  imported: LibraryImport,
  key: string,
): ((value: unknown) => boolean) | undefined {
  const libraryDoc = library.document;
  const [block, name, ...below] = key.split(".");
  if (!name) return undefined;
  if (block === "needs") return needFixes(library, imported, name, below);
  const [member, ...rest] = below;
  if (rest.length > 0) return undefined;
  if (block === "variables" || block === "secrets") {
    const declaration = recordAt(libraryDoc, block, name);
    if (!declaration) return undefined;
    const supplied = recordOf(imported.document[block]);
    // A value written behind a choice fixes the dimension to one of its
    // options' values.
    const values = optionValues(supplied && Object.hasOwn(supplied, name) ? supplied[name] : undefined, declaration.default);
    if (!values) return undefined;
    const tests: ((v: unknown) => boolean)[] = [];
    for (const value of values) {
      if (member !== undefined) {
        const held = memberOfValue(declaration, value, member);
        if (held === undefined) return undefined;
        tests.push((v) => sameValue(v, held));
        continue;
      }
      // A whole-value dimension holds the value (`null` its absence); a presence
      // dimension `present` / `absent`.
      tests.push((v) => sameValue(v, value) || (v === PRESENT && value !== null) || (v === ABSENT && value === null));
    }
    return (v) => tests.some((test) => test(v));
  }
  if (member !== undefined) return undefined;
  if (block === "resources" && readResourceInputs(libraryDoc).some((input) => input.name === name && input.optional)) {
    const present = Object.hasOwn(readSuppliedResources(imported.document), name);
    return (v) => v === (present ? PRESENT : ABSENT);
  }
  return undefined;
}

/** What `imported` fixes the library's need `name` to — `below` the field and the
 *  member a dimension reads, or nothing for its presence — from what it writes
 *  for it, each option of a choice one value. An option leaving the need to the
 *  environment, or handing over a need of its own, leaves the dimension open. */
function needFixes(
  library: ImportedLibrary,
  imported: LibraryImport,
  name: string,
  below: readonly string[],
): ((value: unknown) => boolean) | undefined {
  const need = readNeeds(library.document).find((each) => each.name === name);
  if (!need || (below.length !== 0 && below.length !== 2)) return undefined;
  const fields = fieldsSupplied(writtenSupplyOf(imported.document, name), imported.importer);
  if (!fields) return undefined;
  const [field, member] = below;
  if (field === undefined) return (v) => v === PRESENT;
  const type = kindDocumentIn(library.graph, library.module, need.kind)?.doc;
  const declaration = needTypeOf(type && kindDeclarationOf(type))?.fields[field];
  if (!declaration) return undefined;
  const held: unknown[] = [];
  for (const supplied of fields) {
    for (const value of optionValues(supplied[field], undefined) ?? [undefined]) {
      const read = value === undefined ? undefined : memberOfValue(declaration, value, member!);
      if (read === undefined) return undefined;
      held.push(read);
    }
  }
  return (v) => held.some((each) => sameValue(v, each));
}

/** The field maps `supply` may hand over, each a fulfilment of `importer`'s
 *  included; undefined when an option hands over anything else. */
function fieldsSupplied(supply: WrittenSupply, importer: LoadedModule): Record<string, unknown>[] | undefined {
  switch (supply.form) {
    case "fields":
      return [supply.fields];
    case "choice": {
      const options = supply.options.map((option) => fieldsSupplied(option.supply, importer));
      return options.every((each) => each !== undefined) ? options.flat() : undefined;
    }
    case "whole": {
      const { alias, name } = supply.target;
      const declared = alias === undefined ? filesOf(importer).flatMap((file) => file.manifests).find((m) => m?.metadata?.name === name) : undefined;
      if (!declared || isModuleKind(declared.kind)) return undefined;
      return fieldsSupplied(writtenFulfilmentOf(declared), importer);
    }
    default:
      return undefined;
  }
}

/** The library at `librarySource`, by its module document. */
export function importedLibraryOf(graph: LoadedGraph, librarySource: string): ImportedLibrary | undefined {
  const module = graph.modules.get(librarySource);
  const document = module?.owner.manifests.find((m) => m && isModuleKind(m.kind));
  return module && document ? { graph, module, document } : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function recordAt(doc: unknown, block: string, name: string): Record<string, unknown> | undefined {
  return recordOf(recordOf(recordOf(doc)?.[block])?.[name]);
}

/** The literal values an import's binding may hold — each option of a
 *  binding written behind a choice, the declaration's `fallback` where an
 *  option writes none — or undefined when one is no literal. */
function optionValues(written: unknown, fallback: unknown): unknown[] | undefined {
  if (written === undefined) return fallback === undefined || !isLiteral(fallback) ? undefined : [fallback];
  const tag = expansionTagOf(written);
  if (tag !== "if" && tag !== "switch") return isLiteral(written) ? [written] : undefined;
  const body = written as Record<string, unknown>;
  const options =
    tag === "if"
      ? [body.then, body.else]
      : [...Object.values(recordOf(body.cases) ?? {}), Object.hasOwn(body, "default") ? body.default : undefined];
  const out: unknown[] = [];
  for (const option of options) {
    const values = optionValues(option, fallback);
    if (!values) return undefined;
    out.push(...values);
  }
  return out;
}

/** A value with no expression, reference or expansion anywhere in it. */
function isLiteral(value: unknown): boolean {
  if (isTaggedSentinel(value) || isRefSentinel(value) || isExpansionSentinel(value) || isCompiledValue(value)) return false;
  if (Array.isArray(value)) return value.every(isLiteral);
  if (value && typeof value === "object") return Object.values(value).every(isLiteral);
  return true;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "bigint" || typeof b === "bigint") return String(a) === String(b);
  return JSON.stringify(a) === JSON.stringify(b);
}
