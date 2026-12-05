/**
 * Loading the function catalog into an environment.
 *
 * The catalog is the **dialect**: the functions a manifest may call beside CEL's own
 * library. Like the standard library it is **data** (`signatures/function-catalog.json`)
 * read through the same registration surface a host uses — here literally the public one,
 * `CelEnvironment.registerFunction`, with no privileged door of any kind. A host may
 * register the catalog, leave it out, replace one of its signatures or remove a name, and
 * nothing in the engine behaves differently for it.
 *
 * **One surface, read by everything that lists the catalog.** `functionCatalog()` answers
 * each function with its display signature, its category, its summary and its two flags,
 * which is exactly what a `functions` listing prints; a consumer never reconstructs that
 * from registrations.
 *
 * What a function DOES is beside it, per runtime — `catalog-runtime.ts`, keyed by the same
 * dispatch key the registry resolves on. A declared signature with no behaviour there is
 * refused at registration rather than at evaluation, which is the failure class the two
 * artifacts exist to remove.
 */

import data from "./signatures/function-catalog.json" with { type: "json" };
import type { CelCatalogHandlers } from "./catalog-runtime.js";
import { catalogImplementation, catalogLiteralCheck } from "./catalog-runtime.js";
import { parseExpression } from "./cel-expression.js";
import { assignable, exactTypeText, formatType } from "./cel-type.js";
import { catalogFunctionSupply, type CatalogLibrary, type SuppliedLibraries } from "./catalog-libraries.js";
import { CelEnvironment } from "./environment.js";
import type { FunctionCost } from "./evaluation-cost.js";
import { deprecationRefusal, replaceIdents, type FunctionDeprecation } from "./function-deprecation.js";
import { rootReferences } from "./root-references.js";
import { serializeTree } from "./serializer.js";
import type { CelNode } from "./syntax-tree.js";
import { parseSignature, signatureKey } from "./signature.js";

export interface CatalogEntryData {
  readonly name: string;
  readonly signature: string;
  readonly signatures: readonly string[];
  readonly category: string;
  readonly summary: string;
  readonly deterministic: boolean;
  readonly hostBacked: boolean;
  readonly library?: CatalogLibrary;
  readonly checksLiteralArguments?: boolean;
  readonly deprecated?: CatalogDeprecation;
  /** What each of its calls' evaluation cost grows with (`evaluation-cost.ts`). */
  readonly cost?: FunctionCost;
}

/**
 * A deprecated catalog function: why, and per signature the CEL written in its place, in
 * which `_0`, `_1`, … are the call's values and a named placeholder (`_now`) a value the
 * host supplies an expression for at registration.
 */
export interface CatalogDeprecation {
  readonly reason: string;
  readonly replacedBy: Readonly<Record<string, string>>;
}

/** A named placeholder the catalog's replacements may read: its type and what it stands for. */
export interface CatalogPlaceholder {
  readonly type: string;
  readonly summary: string;
}

interface CatalogData {
  readonly generation: number;
  readonly spec: boolean;
  readonly reason: string;
  readonly categories: readonly string[];
  readonly placeholders: Readonly<Record<string, CatalogPlaceholder>>;
  readonly functions: readonly CatalogEntryData[];
}

const DATA = data as unknown as CatalogData;

export const FUNCTION_CATALOG_GENERATION = DATA.generation;

/** The categories the catalog groups its functions under, for a grouped listing. */
export function catalogCategories(): readonly string[] {
  return DATA.categories;
}

/** One function of the catalog, as a listing prints it. */
export interface CatalogFunction {
  readonly name: string;
  /**
   * The signature a human reads, which is not always one registration: an optional
   * parameter is written `fn(string?): string` and registers one signature per arity.
   */
  readonly signature: string;
  /** Every signature the function registers, in registration order. */
  readonly signatures: readonly string[];
  readonly category: string;
  readonly summary: string;
  /** False where two calls with the same arguments may answer differently. */
  readonly deterministic: boolean;
  /** Whether the implementation is the host's rather than the engine's. */
  readonly hostBacked: boolean;
  /** The versioned library a host-backed or non-deterministic function belongs to, and the
   *  version it joined at; absent on a pure function. */
  readonly library?: CatalogLibrary;
  /** Whether the function refuses an argument written as a literal, at check. */
  readonly checksLiteralArguments: boolean;
  /** Present on a function that should no longer be written. */
  readonly deprecated?: CatalogDeprecation;
}

/** The named placeholders the catalog's replacements may read. */
export function catalogPlaceholders(): Readonly<Record<string, CatalogPlaceholder>> {
  return DATA.placeholders;
}

/** The catalog, as the one surface a listing reads: each deprecation with the host's
 *  placeholders substituted, listed only for the signatures whose placeholders it supplies. */
export function functionCatalog(options: CatalogPlaceholderOptions = {}): readonly CatalogFunction[] {
  const supplied = suppliedPlaceholders(options.placeholders);
  return DATA.functions.map((entry) => ({
    name: entry.name,
    signature: entry.signature,
    signatures: entry.signatures,
    category: entry.category,
    summary: entry.summary,
    deterministic: entry.deterministic,
    hostBacked: entry.hostBacked,
    ...(entry.library === undefined ? {} : { library: entry.library }),
    checksLiteralArguments: entry.checksLiteralArguments ?? false,
    ...listedDeprecation(entry, supplied),
  }));
}

/** Every signature the catalog registers, for a validator and for a docs listing. */
export function catalogSignatures(): readonly string[] {
  return DATA.functions.flatMap((entry) => entry.signatures);
}

/** The expressions a host supplies for the catalog's named placeholders. */
export interface CatalogPlaceholderOptions {
  /**
   * CEL source per named placeholder (`{ _now: "<expression>" }`). A deprecated signature is
   * registered deprecated only where every named placeholder its replacement reads is here.
   */
  readonly placeholders?: Readonly<Record<string, string>>;
}

export interface RegisterCatalogOptions extends CatalogPlaceholderOptions {
  /**
   * The implementations of the ten host-backed functions. Each may be left out — the
   * registration is still made, so an expression calling it still type-checks, and
   * evaluating one answers an `unbound_function` error naming the function. That is what
   * a consumer which only ever CHECKS (an analyzer, an editor) needs.
   */
  readonly handlers?: Partial<CelCatalogHandlers>;
  /**
   * The libraries the environment supplies, each at a version. A function of a library not
   * named here, or named at an earlier version than the function joined at, is not
   * registered at all, so a call to it is an unknown function. Absent registers every function.
   */
  readonly libraries?: SuppliedLibraries;
}

/**
 * Registers the catalog onto an environment, through the public registration surface.
 *
 * A signature the runtime table does not answer for is refused here: a declaration with
 * no behaviour type-checks and then fails at evaluation, which is precisely the failure
 * the declaration/behaviour split exists to catch at registration instead.
 */
export function registerFunctionCatalog(
  environment: CelEnvironment,
  options: RegisterCatalogOptions = {},
): void {
  const handlers = options.handlers ?? {};
  const supplied = suppliedPlaceholders(options.placeholders);
  if (supplied.size > 0) {
    const problem = catalogReplacementProblems()[0];
    if (problem !== undefined) throw new Error(problem);
  }
  for (const entry of DATA.functions) {
    if (options.libraries !== undefined && !catalogFunctionSupply(entry.name, options.libraries).supplied) continue;
    const check = entry.checksLiteralArguments ? catalogLiteralCheck(entry.name) : undefined;
    if (entry.checksLiteralArguments && check === undefined) {
      throw new Error(
        `the catalog declares that ${entry.name} checks its literal arguments, and no guard answers for it`,
      );
    }
    for (const signature of entry.signatures) {
      const key = signatureKey(parseSignature(signature));
      const implementation = catalogImplementation(key, handlers);
      if (implementation === undefined) {
        throw new Error(`the catalog declares ${signature} and nothing implements ${key}`);
      }
      environment.registerFunction(signature, {
        implementation,
        deterministic: entry.deterministic,
        hostBacked: entry.hostBacked,
        description: entry.summary,
        origin: "function-catalog",
        ...(check === undefined ? {} : { checkArguments: check }),
        ...(entry.cost === undefined ? {} : { cost: entry.cost }),
        ...deprecationOf(entry, signature, supplied),
      });
    }
  }
}

/** Named placeholders are `_` and a lowercase letter; `_0`, `_1`, … are the call's values. */
const NAMED_PLACEHOLDER = /^_[a-z][A-Za-z0-9_]*$/;

/** The host's expressions, read; one that does not read is refused. */
function suppliedPlaceholders(placeholders: Readonly<Record<string, string>> | undefined): ReadonlyMap<string, CelNode> {
  const out = new Map<string, CelNode>();
  for (const [name, source] of Object.entries(placeholders ?? {})) {
    const parsed = parseExpression(source);
    if (parsed.diagnostics.length > 0) {
      throw new Error(`the catalog placeholder ${name}'s expression ${JSON.stringify(source)} does not read: ${parsed.diagnostics[0]!.message}`);
    }
    out.set(name, parsed.root);
  }
  return out;
}

/** The named placeholders a replacement reads. */
function namedPlaceholdersOf(root: CelNode): readonly string[] {
  return rootReferences(root).filter((name) => NAMED_PLACEHOLDER.test(name));
}

/** A signature's replacement with the host's expressions in place of its named placeholders,
 *  or undefined when the host supplies not every one it reads. */
function substitutedReplacement(template: string, supplied: ReadonlyMap<string, CelNode>): string | undefined {
  const root = parseExpression(template).root;
  if (!namedPlaceholdersOf(root).every((name) => supplied.has(name))) return undefined;
  return serializeTree(replaceIdents(root, (node) => (node.absolute ? undefined : supplied.get(node.name))));
}

function deprecationOf(
  entry: CatalogEntryData,
  signature: string,
  supplied: ReadonlyMap<string, CelNode>,
): { deprecated?: FunctionDeprecation } {
  const template = entry.deprecated?.replacedBy[signature];
  if (entry.deprecated === undefined) return {};
  if (template === undefined) throw new Error(`the catalog deprecates ${entry.name} and names no replacement for ${signature}`);
  const replacedBy = substitutedReplacement(template, supplied);
  return replacedBy === undefined ? {} : { deprecated: { reason: entry.deprecated.reason, replacedBy } };
}

function listedDeprecation(entry: CatalogEntryData, supplied: ReadonlyMap<string, CelNode>): { deprecated?: CatalogDeprecation } {
  if (entry.deprecated === undefined) return {};
  const replacedBy: Record<string, string> = {};
  for (const [signature, template] of Object.entries(entry.deprecated.replacedBy)) {
    const replacement = substitutedReplacement(template, supplied);
    if (replacement !== undefined) replacedBy[signature] = replacement;
  }
  return Object.keys(replacedBy).length === 0 ? {} : { deprecated: { reason: entry.deprecated.reason, replacedBy } };
}

let replacementProblems: readonly string[] | undefined;

/**
 * What is wrong with the catalog's replacements, as data: each one must read, name only
 * declared named placeholders and the call's own values, and type-check — the call's values
 * as the signature's parameter types, a named placeholder as its declared type — to a type
 * the signature's return admits. Judged once, in an environment of CEL's library and the
 * catalog itself.
 */
export function catalogReplacementProblems(): readonly string[] {
  return (replacementProblems ??= replacementProblemsOf(DATA.functions, DATA.placeholders));
}

/** {@link catalogReplacementProblems} over entries and placeholder declarations given. */
export function replacementProblemsOf(
  functions: readonly CatalogEntryData[],
  placeholders: Readonly<Record<string, CatalogPlaceholder>>,
): readonly string[] {
  const problems: string[] = [];
  const scratch = new CelEnvironment();
  registerFunctionCatalog(scratch);
  for (const entry of functions) {
    if (entry.deprecated === undefined) continue;
    for (const [signature, template] of Object.entries(entry.deprecated.replacedBy)) {
      const read = parseSignature(signature);
      const refusal = deprecationRefusal(read, { reason: entry.deprecated.reason, replacedBy: template });
      if (refusal !== undefined) {
        problems.push(`the catalog's ${signature}: ${refusal}`);
        continue;
      }
      const root = parseExpression(template).root;
      const undeclared = namedPlaceholdersOf(root).filter((name) => placeholders[name] === undefined);
      if (undeclared.length > 0) {
        problems.push(`the catalog's ${signature}: its replacement names ${undeclared.join(", ")}, which the catalog does not declare`);
        continue;
      }
      const site = scratch.clone();
      const values = [...(read.receiver ? [read.receiver] : []), ...read.parameters];
      values.forEach((type, at) => site.registerVariable(`_${at}`, exactTypeText(type)));
      for (const name of namedPlaceholdersOf(root)) site.registerVariable(name, placeholders[name]!.type);
      const checked = site.check(template);
      if (!checked.valid) {
        problems.push(`the catalog's ${signature}: its replacement does not check: ${checked.diagnostics.find((d) => d.severity !== "warning")!.message}`);
      } else if (!assignable(checked.type, read.returns)) {
        problems.push(`the catalog's ${signature}: its replacement is ${checked.typeName}, and the call answers ${formatType(read.returns)}`);
      }
    }
  }
  return problems;
}
