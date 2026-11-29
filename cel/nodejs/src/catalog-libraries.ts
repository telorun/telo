/**
 * The versioned libraries of the function catalog.
 *
 * A catalog function that is host-backed or non-deterministic belongs to exactly one library,
 * recorded on its entry as `library: { name, version }` — the version it JOINED at. A pure
 * function carries none, because every evaluator running this engine has it. A host that
 * evaluates outside the one that registered the catalog names the libraries it supplies as
 * `{ name: version }`, and a function is supplied only when its library is named at a version
 * at or above the one it joined at; so a function added to a library later never silently
 * widens what an older declaration admits.
 *
 * Everything here reads the catalog's data and no host vocabulary. Each function takes the
 * entries to read as its last argument, defaulting to the catalog, so a test can inject one.
 */

import data from "./signatures/function-catalog.json" with { type: "json" };

/** The library an entry belongs to, and the version it joined at. */
export interface CatalogLibrary {
  readonly name: string;
  readonly version: number;
}

/** What the library answers read of an entry. */
export interface CatalogLibraryEntry {
  readonly name: string;
  readonly deterministic: boolean;
  readonly hostBacked: boolean;
  readonly library?: CatalogLibrary;
}

/** The libraries a host supplies: each name at the version it supplies. */
export type SuppliedLibraries = Readonly<Record<string, number>>;

/** A library the catalog knows, with every version that exists (`1` … the newest). */
export interface KnownCatalogLibrary {
  readonly name: string;
  readonly versions: readonly number[];
}

/** Whether a function is supplied, and when not, which library and version it is missing. */
export type CatalogFunctionSupply =
  | { readonly supplied: true }
  | {
      readonly supplied: false;
      readonly library: string;
      /** The version the function joined its library at. */
      readonly joinedAt: number;
      /** The version the host names, absent when it names the library at none. */
      readonly suppliedVersion?: number;
    };

const CATALOG = (data as unknown as { functions: readonly CatalogLibraryEntry[] }).functions;

/** Whether `entries` hold a function of this name carrying a library. */
function libraryOf(name: string, entries: readonly CatalogLibraryEntry[]): CatalogLibrary | undefined {
  return entries.find((entry) => entry.name === name)?.library;
}

/** Whether the function `name` is supplied by `libraries`. A name the catalog does not hold,
 *  and a function carrying no library, is supplied: nothing outside the engine provides it. */
export function catalogFunctionSupply(
  name: string,
  libraries: SuppliedLibraries,
  entries: readonly CatalogLibraryEntry[] = CATALOG,
): CatalogFunctionSupply {
  const library = libraryOf(name, entries);
  if (library === undefined) return { supplied: true };
  const named = Object.prototype.hasOwnProperty.call(libraries, library.name) ? libraries[library.name] : undefined;
  if (named !== undefined && named >= library.version) return { supplied: true };
  return {
    supplied: false,
    library: library.name,
    joinedAt: library.version,
    ...(named === undefined ? {} : { suppliedVersion: named }),
  };
}

/** Every library of the catalog and its versions, sorted by name: the data a schema for a
 *  host's `libraries` declaration is generated from. */
export function catalogKnownLibraries(entries: readonly CatalogLibraryEntry[] = CATALOG): readonly KnownCatalogLibrary[] {
  const newest = new Map<string, number>();
  for (const { library } of entries) {
    if (library) newest.set(library.name, Math.max(newest.get(library.name) ?? 0, library.version));
  }
  return [...newest.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, top]) => ({ name, versions: Array.from({ length: top }, (_, at) => at + 1) }));
}

/** The functions a library holds at `version`: every one that joined at or before it, sorted. */
export function catalogLibraryMembers(
  name: string,
  version: number,
  entries: readonly CatalogLibraryEntry[] = CATALOG,
): readonly string[] {
  return entries
    .filter((entry) => entry.library?.name === name && entry.library.version <= version)
    .map((entry) => entry.name)
    .sort();
}

/**
 * What is wrong with the entries' library declarations, as data: a host-backed or
 * non-deterministic function has one, a pure function has none, and a library is a
 * `{ name, version }` of a camelCase name and a positive integer version, every version
 * from 1 to the newest holding a function that joined at it.
 */
export function catalogLibraryProblems(entries: readonly CatalogLibraryEntry[] = CATALOG): readonly string[] {
  const problems: string[] = [];
  for (const entry of entries) {
    const needs = entry.hostBacked || !entry.deterministic;
    if (needs && entry.library === undefined) {
      problems.push(`${entry.name}: it is ${entry.hostBacked ? "host-backed" : "non-deterministic"}, so it belongs to a library`);
    }
    if (!needs && entry.library !== undefined) {
      problems.push(`${entry.name}: it is pure, and a pure function belongs to no library`);
    }
    const library = entry.library;
    if (library === undefined) continue;
    const extra = Object.keys(library).filter((key) => key !== "name" && key !== "version");
    if (extra.length > 0) problems.push(`${entry.name}: library holds only name and version, not ${extra.join(", ")}`);
    if (typeof library.name !== "string" || !/^[a-z][A-Za-z0-9]*$/.test(library.name)) {
      problems.push(`${entry.name}: a library name is a camelCase word`);
    }
    if (!Number.isInteger(library.version) || library.version < 1) {
      problems.push(`${entry.name}: a library version is a positive integer`);
    }
  }
  for (const { name, versions } of catalogKnownLibraries(entries.filter((entry) => Number.isInteger(entry.library?.version)))) {
    for (const version of versions) {
      if (!entries.some((entry) => entry.library?.name === name && entry.library.version === version)) {
        problems.push(`library ${name}: version ${version} has no function that joined at it`);
      }
    }
  }
  return problems;
}
