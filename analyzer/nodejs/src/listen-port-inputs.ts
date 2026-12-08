/**
 * The library inputs that feed a bind endpoint's port.
 *
 * A library's endpoint (`bind-endpoints.ts` — its own field, a scope member's, or one
 * a templated kind forwards) whose port is a plain chain to one of its own inputs is
 * stamped on each import of the library (`metadata.listenPortInputs`), with nested
 * imports followed — `imports:` entries and scoped `Telo.Import` members alike — so
 * the entry's pass judges it at the import that feeds the port.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { variableChainOf, type BindReader, type WrittenAddress } from "./bind-endpoints.js";
import { isKindDocument } from "./kind-declaration.js";
import { isModuleKind } from "./module-kinds.js";
import { printedKindOf } from "./kind-spelling.js";

/** One library input reaching a bind endpoint's port, as stamped on an import. */
export interface ListenPortInput {
  /** The library's `variables.<input>` the port reads. */
  readonly input: string;
  /** The endpoint (`<Kind>/<name>`), the library declaring it, and where its address is written. */
  readonly endpoint: { readonly resource: string; readonly module: string; readonly address: string };
  readonly address: WrittenAddress;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The string `default:` a module document declares for `variables.<name>`, or undefined. */
export function variableDefaultOf(moduleDoc: unknown, name: string): string | undefined {
  const variables = isRecord(moduleDoc) ? moduleDoc.variables : undefined;
  const entry = isRecord(variables) ? variables[name] : undefined;
  return isRecord(entry) && typeof entry.default === "string" ? entry.default : undefined;
}

/**
 * An address a library reads through its input `input`, as the import feeding the
 * library supplies it: a literal is that literal, a plain chain to one of the
 * importer's variables is read through that variable, an input left unsupplied is
 * the library input's own `default:`, anything else is not judged.
 */
export function suppliedAddress(supplied: unknown, libraryDefault: string | undefined): WrittenAddress {
  if (supplied === undefined) return libraryDefault === undefined ? { unjudged: true } : { literal: libraryDefault };
  if (typeof supplied === "string") return { literal: supplied };
  const input = variableChainOf(supplied);
  return input === undefined ? { unjudged: true } : { input };
}

/** What a stamp-building pass reads of the graph. */
export interface ListenPortGraph {
  /** Every module's documents, by module name: its module document, resources and
   *  the `Telo.Import` documents its `imports:` desugar to. */
  readonly documentsOf: (module: string) => readonly ResourceManifest[] | undefined;
  /** The library an import resolves to, by module name — an `imports:` entry's or
   *  a scoped member's. */
  readonly targetOf: (importDoc: ResourceManifest) => string | undefined;
  /** The bind endpoints and scope members of each declaration, read through the registry. */
  readonly reader: BindReader;
}

/**
 * The library inputs of `module` that reach a bind endpoint's port — its own
 * endpoints, its scope members', and those of every library it imports, at the top
 * level or in a scope, whose input it feeds with a plain chain to one of its own.
 * Memoized per module; a cycle contributes nothing.
 */
export function listenPortInputsOf(
  module: string,
  graph: ListenPortGraph,
  memo: Map<string, ListenPortInput[]> = new Map(),
): ListenPortInput[] {
  const known = memo.get(module);
  if (known) return known;
  const out: ListenPortInput[] = [];
  memo.set(module, out);
  const documents = graph.documentsOf(module) ?? [];
  const moduleDoc = documents.find((m) => isModuleKind(m.kind));
  const declarations: { declaration: ResourceManifest; writtenIn: unknown }[] = [];
  for (const manifest of documents) {
    if (isModuleKind(manifest.kind) || isKindDocument(manifest)) continue;
    declarations.push({ declaration: manifest, writtenIn: manifest.metadata });
    if (manifest.kind !== "Telo.Import") declarations.push(...graph.reader.membersOf(manifest));
  }
  for (const { declaration, writtenIn } of declarations) {
    if (declaration.kind === "Telo.Import") {
      out.push(...importedInputs(declaration, graph, memo, moduleDoc));
      continue;
    }
    if (isKindDocument(declaration)) continue;
    const resource = `${printedKindOf(declaration)}/${String(declaration.metadata?.name ?? "")}`;
    for (const endpoint of graph.reader.endpointsOf(declaration, writtenIn)) {
      const input = variableChainOf(endpoint.port);
      if (input === undefined) continue;
      out.push({ input, endpoint: { resource, module, address: endpoint.anchor }, address: libraryAddress(endpoint.address, moduleDoc) });
    }
  }
  return out;
}

/** The inputs of `importDoc`'s library reaching an endpoint, as `importDoc` feeds
 *  them from its own module's inputs. */
function importedInputs(
  importDoc: ResourceManifest,
  graph: ListenPortGraph,
  memo: Map<string, ListenPortInput[]>,
  moduleDoc: ResourceManifest | undefined,
): ListenPortInput[] {
  const target = graph.targetOf(importDoc);
  if (target === undefined) return [];
  const supplied = isRecord((importDoc as Record<string, unknown>).variables)
    ? ((importDoc as Record<string, unknown>).variables as Record<string, unknown>)
    : {};
  const out: ListenPortInput[] = [];
  for (const reached of listenPortInputsOf(target, graph, memo)) {
    const input = variableChainOf(supplied[reached.input]);
    if (input === undefined) continue;
    const address =
      "input" in reached.address
        ? libraryAddress(suppliedAddress(supplied[reached.address.input], reached.address.default), moduleDoc)
        : reached.address;
    out.push({ input, endpoint: reached.endpoint, address });
  }
  return out;
}

/** An address read through a library input, carrying that input's default for an
 *  importer that leaves it unsupplied. */
function libraryAddress(address: WrittenAddress, moduleDoc: unknown): WrittenAddress {
  if (!("input" in address)) return address;
  const fallback = variableDefaultOf(moduleDoc, address.input);
  return fallback === undefined ? address : { ...address, default: fallback };
}
