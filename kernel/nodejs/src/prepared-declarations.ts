import {
  pointerSegments,
  PREPARED_LIMIT_EXCEEDED,
  readDeclaration,
  renderPointer,
  type DeclarationCrossing,
  type DeclarationFinding,
  type MappedReference,
  type PreparedDocumentFinding,
  type PreparedLimit,
} from "@telorun/analyzer";
import {
  isCompiledValue,
  RuntimeError,
  type CompiledValue,
  type DeclarationReading,
  type EvaluationContext as IEvaluationContext,
  type PreparedDeclaration,
  type PreparedDeclarationDiagnostic,
  type ResourceDefinition,
  type ResourceManifest,
} from "@telorun/sdk";
import { declarationScopeOf } from "./declaration-scope.js";
import { crossedDeclarationOf, crossReferences, type WrittenScope } from "./reference-crossing.js";
import { EvaluationContext } from "./evaluation-context.js";
import { outermostDeclarationOf } from "./instance-declaration.js";
import { mappedConsumerOf, templateInstanceOf } from "./template-body-contexts.js";

/**
 * `ctx.prepareDeclaration`'s runtime half: where the caller's declaration of
 * record is, how its reference mapping is read, and the handles a kernel holds
 * until each is released. The judgement and the evaluation are the kernel's
 * (`Kernel.prepareDeclaration`).
 */

/** `ctx.readDeclaration`: what a stored text holds, unjudged. */
export function readStoredDeclaration(label: string, text: unknown): DeclarationReading {
  const { findings, document } = readDeclaration(storedText(label, text));
  const diagnostics = findings.map(documentDiagnostic);
  return document ? { diagnostics, document } : { diagnostics };
}

/** The text of a stored declaration; anything else refuses the call. */
export function storedText(label: string, text: unknown): string {
  if (typeof text !== "string") {
    throw new RuntimeError("ERR_INVALID_VALUE", `${label}: the text of a stored declaration must be a string.`);
  }
  return text;
}

/** A refusal of the document as its reader found it. */
export function documentDiagnostic({ pointer, code, message, data }: PreparedDocumentFinding): PreparedDeclarationDiagnostic {
  return { pointer, code, message, severity: "error", ...(data ? { data } : {}) };
}

/** A judgement's finding about the document, as its caller is told it. */
export function judgedDiagnostic({ pointer, code, message, severity, diagnostic }: DeclarationFinding): PreparedDeclarationDiagnostic {
  const { rule, limit, maximum } = (diagnostic.data ?? {}) as { rule?: unknown } & Partial<PreparedLimit>;
  return {
    ...(pointer !== undefined ? { pointer } : {}),
    code,
    ...(typeof rule === "string" && rule ? { rule } : {}),
    message,
    severity,
    ...(code === PREPARED_LIMIT_EXCEEDED && limit !== undefined && maximum !== undefined ? { data: { limit, maximum } } : {}),
  };
}

/** The handles a kernel holds, each until it is released. */
export class PreparedDeclarations {
  private readonly live = new Set<PreparedDeclaration>();

  get size(): number {
    return this.live.size;
  }

  add(handle: PreparedDeclaration): void {
    this.live.add(handle);
  }

  delete(handle: PreparedDeclaration): void {
    this.live.delete(handle);
  }
}

/** One entry of the caller's mapping: where in the document, and the caller's
 *  pointer it is filled from. */
export interface ReferenceMapping {
  readonly at: readonly string[];
  readonly pointer: string;
}

/** The mapping, read; a malformed one refuses the call. */
export function readReferenceMapping(label: string, references: unknown): ReferenceMapping[] {
  if (references === undefined) return [];
  if (references === null || typeof references !== "object" || Array.isArray(references)) {
    throw new RuntimeError("ERR_INVALID_VALUE", `${label}: 'references' must be a map of JSON Pointers.`);
  }
  return Object.entries(references as Record<string, unknown>).map(([key, value]) => {
    const at = pointerSegments(key);
    if (at === undefined || at.length === 0) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: reference key '${key}' is not a JSON Pointer to a place inside the document.`,
      );
    }
    if (typeof value !== "string" || !value.startsWith("/")) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: reference '${key}' maps to ${JSON.stringify(value)}, which is not a JSON Pointer into this resource's declaration.`,
      );
    }
    return { at, pointer: value };
  });
}

/** One stand-in the caller gives: where in the document, and the target as
 *  given, its kind as written. */
export interface StandInMapping {
  readonly at: readonly string[];
  readonly pointer: string;
  readonly kind: string;
  readonly inputType?: Record<string, unknown>;
  readonly outputType?: Record<string, unknown>;
}

const STAND_IN_KEYS: ReadonlySet<string> = new Set(["kind", "inputType", "outputType"]);

/** The stand-ins, read; a malformed one refuses the call, as does a pointer the
 *  references map too. */
export function readStandIns(label: string, standIns: unknown, references: readonly ReferenceMapping[]): StandInMapping[] {
  if (standIns === undefined) return [];
  if (!isPlainMap(standIns)) {
    throw new RuntimeError("ERR_INVALID_VALUE", `${label}: 'standIns' must be a map of JSON Pointers.`);
  }
  const mapped = new Set(references.map(({ at }) => JSON.stringify(at)));
  return Object.entries(standIns).map(([key, value]) => {
    const at = pointerSegments(key);
    if (at === undefined || at.length === 0) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: stand-in key '${key}' is not a JSON Pointer to a place inside the document.`,
      );
    }
    if (mapped.has(JSON.stringify(at))) {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: '${key}' is both a reference and a stand-in; a slot is filled once.`);
    }
    const refuse = (why: string): never => {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: stand-in '${key}' ${why}.`);
    };
    if (!isPlainMap(value)) return refuse("is not a map of 'kind', 'inputType' and 'outputType'");
    const extra = Object.keys(value).find((member) => !STAND_IN_KEYS.has(member));
    if (extra !== undefined) refuse(`holds '${extra}', which a stand-in has not: it is 'kind', 'inputType' and 'outputType'`);
    if (typeof value.kind !== "string" || value.kind.length === 0) refuse("names no kind");
    const contract: { inputType?: Record<string, unknown>; outputType?: Record<string, unknown> } = {};
    for (const direction of ["inputType", "outputType"] as const) {
      const schema = value[direction];
      if (schema === undefined) continue;
      if (!isPlainMap(schema)) refuse(`has a '${direction}' that is not a JSON Schema object`);
      const problem = plainJsonProblem(schema, `/${direction}`);
      if (problem !== undefined) refuse(`has ${problem}`);
      contract[direction] = schema as Record<string, unknown>;
    }
    return { at, pointer: key, kind: value.kind as string, ...contract };
  });
}

/** Why `value` is no plain JSON — a value at `at` that is not a string, a
 *  finite number, a boolean, null, a list or a plain map — or undefined. */
export function plainJsonProblem(value: unknown, at = ""): string | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : `a number that is not finite at '${at || "/"}'`;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const problem = plainJsonProblem(value[i], `${at}/${i}`);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  if (!isPlainMap(value)) return `a value that is not plain JSON at '${at || "/"}'`;
  for (const [key, member] of Object.entries(value)) {
    const problem = plainJsonProblem(member, `${at}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function isPlainMap(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

type BoundDeclaration = Parameters<DeclarationCrossing["declarationBound"]>[0];

/** The caller's declaration of record, as the load's crossing holds it, and
 *  the pointer to the caller inside it (a scope member is held by its holder). */
export interface CallerRecord {
  readonly start: ResourceManifest;
  readonly prefix: readonly string[];
  /** The same caller's record in another load's crossing, where it has one. */
  readonly in: (crossing: DeclarationCrossing) => CallerRecord | undefined;
}

/** The scope member `name` of the scope `field` of `outer`'s caller. */
function memberRecord(outer: CallerRecord | undefined, field: string, name: string): CallerRecord | undefined {
  if (!outer) return undefined;
  const members = valueAt(outer.start, [...outer.prefix, field]);
  const index = Array.isArray(members)
    ? members.findIndex((m) => (m as { metadata?: { name?: unknown } } | null)?.metadata?.name === name)
    : -1;
  if (index < 0) return undefined;
  return {
    start: outer.start,
    prefix: [...outer.prefix, field, String(index)],
    in: (crossing) => memberRecord(outer.in(crossing), field, name),
  };
}

/** The entry `name` of the body `outer`'s caller, a templated consumer, runs —
 *  or of what the `base:` of `mapper` writes inline for it. */
function bodyEntryRecord(
  outer: CallerRecord | undefined,
  crossing: DeclarationCrossing,
  name: string,
  mapper: ResourceDefinition | undefined,
): CallerRecord | undefined {
  if (!outer) return undefined;
  // A consumer held inside its record (a scope member) is a declaration of record itself.
  const held = outer.prefix.length > 0 ? valueAt(outer.start, outer.prefix) : outer.start;
  if (held === null || typeof held !== "object" || Array.isArray(held)) return undefined;
  const start = crossing.bodyEntry(held as ResourceManifest, [name], mapper);
  return start && { start, prefix: [], in: (other) => bodyEntryRecord(outer.in(other), other, name, mapper) };
}

/** The inline declaration `outer`'s caller holds at `keys`. */
function drawnRecord(outer: CallerRecord | undefined, crossing: DeclarationCrossing, keys: readonly string[]): CallerRecord | undefined {
  if (!outer) return undefined;
  const answer = crossing.cross(outer.start, renderPointer([...outer.prefix, ...keys]));
  if (answer.kind !== "reached") return undefined;
  return { start: answer.declaration, prefix: [], in: (other) => drawnRecord(outer.in(other), other, keys) };
}

/** The declaration `reference` binds, a caller's own. */
function boundRecord(crossing: DeclarationCrossing, reference: BoundDeclaration): CallerRecord | undefined {
  const start = crossing.declarationBound(reference);
  return start && { start, prefix: [], in: (other) => boundRecord(other, reference) };
}

/** Where a caller's declaration of record is, by the contexts its resource was
 *  created in: a scope run under its holder, a template body under the
 *  consumer, anything else in its module instance. */
export function callerRecord(
  crossing: DeclarationCrossing,
  context: IEvaluationContext,
  declaration: ResourceManifest,
  importPathOf: (context: IEvaluationContext) => readonly string[],
): CallerRecord | undefined {
  const name = declaration.metadata?.name;
  if (typeof name !== "string" || !(context instanceof EvaluationContext)) return undefined;
  if (context.scopeHolders.length > 0) {
    const holderName = context.scopeHolders[context.scopeHolders.length - 1]!;
    const field = context.scopeField;
    const holderContext = context.parent;
    const holder = holderContext instanceof EvaluationContext
      ? outermostDeclarationOf(holderContext.resourceInstances.get(holderName)?.instance)
      : undefined;
    if (!field || !holderContext || !holder) return undefined;
    return memberRecord(callerRecord(crossing, holderContext, holder, importPathOf), field, name);
  }
  const mapped = mappedConsumerOf(context);
  const instance = templateInstanceOf(context);
  if (mapped || instance) {
    const consumer = mapped?.declaration ?? outermostDeclarationOf(instance);
    const consumerContext = mapped?.context ?? (consumer ? declarationScopeOf(consumer) : undefined);
    if (!consumer || !(consumerContext instanceof EvaluationContext)) return undefined;
    const entry = bodyEntryRecord(callerRecord(crossing, consumerContext, consumer, importPathOf), crossing, name, mapped?.mapper);
    if (entry) return entry;
    // One the expansion drew out of a construct is held by the entry it was written in.
    const { parentName, keysFromParent } = (declaration.metadata?.xTeloOrigin ?? {}) as { parentName?: unknown; keysFromParent?: unknown };
    const holder = typeof parentName === "string" ? context.resolveDeclaredManifest(parentName) : undefined;
    if (!holder || !Array.isArray(keysFromParent)) return undefined;
    return drawnRecord(callerRecord(crossing, context, holder, importPathOf), crossing, keysFromParent.map(String));
  }
  const module = (declaration.metadata as { module?: unknown }).module;
  if (typeof module !== "string") return undefined;
  const importPath = importPathOf(context);
  return boundRecord(crossing, { name, bound: { module, ...(importPath.length > 0 ? { importPath } : {}) } });
}

/** Each mapped reference answered by the crossing from the caller's record. */
export function mappedReferences(
  label: string,
  kind: string,
  crossing: DeclarationCrossing,
  record: CallerRecord,
  mapping: readonly ReferenceMapping[],
): { at: readonly string[]; fill: MappedReference }[] {
  return mapping.map(({ at, pointer }) => {
    const answer = crossing.crossReceived(record.start, record.prefix, pointer);
    if (answer.kind === "malformed") {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: reference '${pointer}': ${answer.reason}.`);
    }
    if (answer.kind === "nothing") {
      return {
        at,
        fill: {
          unresolved: `'${pointer}' of ${kind} '${String(record.start.metadata?.name)}' reaches no declaration to fill this slot with.`,
        },
      };
    }
    return { at, fill: { reference: answer.reference } };
  });
}

/**
 * The declaration each mapping reaches: crossed from the caller's own
 * declaration along its pointer and resolved where the reference reached was
 * written, as Phase-5 injection and the creation-time decoding resolve it.
 * Undefined for a pointer that reaches none.
 */
export function mappedDeclarations(
  mapping: readonly ReferenceMapping[],
  caller: { readonly declaration: ResourceManifest | undefined; readonly context: IEvaluationContext },
  readDeclaration: (declaration: ResourceManifest) => ResourceManifest,
): Map<ReferenceMapping, ResourceManifest | undefined> {
  const scope = caller.context as unknown as WrittenScope;
  return new Map(
    mapping.map((each) => {
      const keys = pointerSegments(each.pointer);
      const crossed = keys ? crossReferences(caller.declaration, keys, scope, readDeclaration, caller.declaration) : undefined;
      return [each, crossed ? crossedDeclarationOf(crossed, scope) : undefined];
    }),
  );
}

/** What each mapping reaches, keyed by the reference object it placed in the
 *  stored document. */
export function mappedTargets(
  reached: ReadonlyMap<ReferenceMapping, ResourceManifest | undefined>,
  document: unknown,
): Map<object, ResourceManifest | undefined> {
  const targets = new Map<object, ResourceManifest | undefined>();
  for (const [{ at }, declaration] of reached) {
    const placed = valueAt(document, at);
    if (placed && typeof placed === "object") targets.set(placed, declaration);
  }
  return targets;
}

/** Where `expression` stands beneath `root`, a compiled document, or undefined. */
export function keysOfExpression(root: unknown, expression: CompiledValue): string[] | undefined {
  if (root === expression) return [];
  if (!root || typeof root !== "object" || isCompiledValue(root)) return undefined;
  for (const [key, value] of Object.entries(root)) {
    const beneath = keysOfExpression(value, expression);
    if (beneath) return [key, ...beneath];
  }
  return undefined;
}

/** The value at `keys` beneath `root`, undefined where nothing is. */
export function valueAt(root: unknown, keys: readonly string[]): unknown {
  let at = root;
  for (const key of keys) {
    if (Array.isArray(at)) at = at[Number(key)];
    else if (at && typeof at === "object") at = (at as Record<string, unknown>)[key];
    else return undefined;
  }
  return at;
}
