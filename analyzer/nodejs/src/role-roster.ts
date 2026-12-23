/**
 * THE ROLE ROSTER — the closed set of lifecycle roles a kind's `extends:` chain
 * reaches, and the one reader of what each role means.
 *
 * A role names a lifecycle a kernel implements, so no module can add one: the
 * roster is the built-in `Telo.Abstract` entries of `sdk/builtins/` carrying
 * `declarable`, read from those entries alone and never from a registry, where
 * an author's abstract could appear. An entry is a ROLE when it states its
 * `entryPoint` — the method the kernel enters a kind of the role through. A
 * kind's role is the nearest role along its `extends:` chain; roles are kinds,
 * so a slot naming one accepts what extends it, by the one acceptance rule.
 * `Telo.Executable` states no entry point: it is the parent of the two roles a
 * flow runs. `Telo.Template` is the role of the built-in document kinds. Both
 * carry `declarable: false`, so no module kind extends them.
 *
 * Everything that would name a role to decide behaviour reads `entryPoint`
 * instead (`takesCallInputs`, `isDispatched`, `startsArgumentFree`). What a
 * role's template body may dispatch to is its `dispatchTargets`: the body keys
 * its kinds write, each accepting its target by kind, as a reference slot does.
 *
 * Shared by `telo check`, the Node kernel and the editor support. The Rust
 * analyzer reads the same entries (`analyzer/rust/src/builtins.rs`).
 *
 * Browser-safe — no I/O, no Node built-ins.
 */

import { BUILTIN_DOCUMENT_FILES } from "./builtin-entries/index.js";

/** The built-in module's prefix: `Telo.<Name>`. */
const BUILTIN_PREFIX = "Telo.";

/** The method the kernel enters a kind of a role through: `mount` for a part a
 *  holder registers while it starts; `none` for a role that is never entered (a
 *  shape, a built-in document). */
export type EntryPoint = "invoke" | "run" | "start" | "provide" | "call" | "write" | "mount" | "none";

const ENTRY_POINTS: readonly EntryPoint[] = ["invoke", "run", "start", "provide", "call", "write", "mount", "none"];

/** The keys of a template body that name what dispatching the kind enters. */
export type TemplateDispatchKey = "invoke" | "run" | "targets" | "provide" | "mount";

export const TEMPLATE_DISPATCH_KEYS: readonly TemplateDispatchKey[] = ["invoke", "run", "targets", "provide", "mount"];

export interface RoleRosterEntry {
  /** `Telo.<Name>` — the entry's kind name. */
  readonly name: string;
  /** True when the entry states an entry point. */
  readonly role: boolean;
  /** The method the kernel enters it through; undefined for an entry that is
   *  no role (`Telo.Executable`). */
  readonly entryPoint: EntryPoint | undefined;
  /** A module kind may extend it. */
  readonly declarable: boolean;
  /** A kind of this role may declare a derived `throws:` union. */
  readonly throwsAllowed: boolean;
  /** When a resource of this role reports observed state; undefined for an
   *  entry that is no role. */
  readonly observedState: ObservedStateTiming | undefined;
  /** A resource of this role may acquire in `init()` what only one instance can
   *  hold, so a second is never built beside a running one; undefined for an
   *  entry that is no role. */
  readonly acquiresAtInit: boolean | undefined;
  readonly description: string;
  /** The roster entry this one extends (`Telo.Executable` for Operation and
   *  Task); undefined for every other entry. */
  readonly parent: string | undefined;
  /** Each template body key a kind of this role may write → the roster kinds
   *  its target may be, accepted as a reference slot naming them accepts. Empty
   *  for a role whose kinds write no body key. */
  readonly dispatchTargets: Readonly<Partial<Record<TemplateDispatchKey, readonly string[]>>>;
}

/**
 * When a resource of a role reports observed state: `dispatch` — once the kernel
 * has dispatched it; `init` — from `init()` onward; `none` — never, since the
 * kernel never dispatches it.
 */
export type ObservedStateTiming = "dispatch" | "init" | "none";

const OBSERVED_STATE_TIMINGS: readonly ObservedStateTiming[] = ["dispatch", "init", "none"];

export interface RoleProblem {
  readonly code: "EXTENDS_NOT_DECLARABLE";
  readonly message: string;
}

interface BuiltinDocument {
  kind?: unknown;
  metadata?: { name?: unknown; description?: unknown };
  entryPoint?: unknown;
  declarable?: unknown;
  throwsAllowed?: unknown;
  observedState?: unknown;
  acquiresAtInit?: unknown;
  extends?: unknown;
  dispatchTargets?: unknown;
}

function builtinDocuments(): BuiltinDocument[] {
  return BUILTIN_DOCUMENT_FILES.map(([, data]) => data as BuiltinDocument);
}

const ROSTER_DOCUMENTS = builtinDocuments().filter(
  (doc) => doc.kind === "Telo.Abstract" && Object.hasOwn(doc, "declarable"),
);

const ROSTER_NAMES: ReadonlySet<string> = new Set(
  ROSTER_DOCUMENTS.map((doc) => `${BUILTIN_PREFIX}${String(doc.metadata?.name)}`),
);

/** A role's `dispatchTargets` as the roster reads it: an object whose keys are
 *  template body keys, each a non-empty list of roster entries. Anything else is
 *  a defect in the vocabulary itself. */
function readDispatchTargets(
  where: string,
  role: boolean,
  value: unknown,
): Partial<Record<TemplateDispatchKey, readonly string[]>> {
  if (value === undefined) return {};
  if (!role) throw new Error(`${where}: 'dispatchTargets' is stated only by a role, one stating 'entryPoint'.`);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${where}: 'dispatchTargets' maps template body keys to roster kinds; found ${JSON.stringify(value)}.`);
  }
  const out: Partial<Record<TemplateDispatchKey, readonly string[]>> = {};
  for (const [key, kinds] of Object.entries(value)) {
    if (!TEMPLATE_DISPATCH_KEYS.includes(key as TemplateDispatchKey)) {
      throw new Error(`${where}: a 'dispatchTargets' key is one of ${TEMPLATE_DISPATCH_KEYS.join(", ")}; found '${key}'.`);
    }
    if (
      !Array.isArray(kinds) ||
      kinds.length === 0 ||
      !kinds.every((kind) => typeof kind === "string" && ROSTER_NAMES.has(kind)) ||
      new Set(kinds).size !== kinds.length
    ) {
      throw new Error(
        `${where}: 'dispatchTargets.${key}' is a non-empty list of distinct roster entries; found ${JSON.stringify(kinds)}.`,
      );
    }
    out[key as TemplateDispatchKey] = kinds as string[];
  }
  return out;
}

const ROSTER: readonly RoleRosterEntry[] = ROSTER_DOCUMENTS
  .map((doc) => {
    const where = `sdk/builtins/${String(doc.metadata?.name)}.json`;
    const role = Object.hasOwn(doc, "entryPoint");
    // A role states each; a missing or unknown one is a defect in the vocabulary itself.
    if (role && !ENTRY_POINTS.includes(doc.entryPoint as EntryPoint)) {
      throw new Error(`${where}: 'entryPoint' is one of ${ENTRY_POINTS.join(", ")}; found ${JSON.stringify(doc.entryPoint)}.`);
    }
    if (role && !OBSERVED_STATE_TIMINGS.includes(doc.observedState as ObservedStateTiming)) {
      throw new Error(
        `${where}: a role states 'observedState', one of ${OBSERVED_STATE_TIMINGS.join(", ")}; found ` +
          `${JSON.stringify(doc.observedState)}.`,
      );
    }
    if (role && typeof doc.acquiresAtInit !== "boolean") {
      throw new Error(`${where}: a role states 'acquiresAtInit', true or false; found ${JSON.stringify(doc.acquiresAtInit)}.`);
    }
    return {
      name: `${BUILTIN_PREFIX}${String(doc.metadata?.name)}`,
      role,
      entryPoint: role ? (doc.entryPoint as EntryPoint) : undefined,
      declarable: doc.declarable === true,
      throwsAllowed: doc.throwsAllowed === true,
      observedState: role ? (doc.observedState as ObservedStateTiming) : undefined,
      acquiresAtInit: role ? (doc.acquiresAtInit as boolean) : undefined,
      description: typeof doc.metadata?.description === "string" ? doc.metadata.description : "",
      parent: typeof doc.extends === "string" ? doc.extends : undefined,
      dispatchTargets: readDispatchTargets(where, role, doc.dispatchTargets),
    };
  });

const BY_NAME: ReadonlyMap<string, RoleRosterEntry> = new Map(ROSTER.map((entry) => [entry.name, entry]));

/** Each roster entry → the roles beneath it: itself when it is a role, and
 *  every role whose roster chain reaches it. Read from the roster alone. */
const ROLES_UNDER: ReadonlyMap<string, readonly string[]> = new Map(
  ROSTER.map((entry) => [
    entry.name,
    ROSTER.filter((candidate) => {
      if (!candidate.role) return false;
      const seen = new Set<string>();
      for (let at: string | undefined = candidate.name; at && !seen.has(at); ) {
        if (at === entry.name) return true;
        seen.add(at);
        at = BY_NAME.get(at)?.parent;
      }
      return false;
    })
      .map((candidate) => candidate.name)
      .sort(),
  ]),
);

/** Every kind name the built-in vocabulary declares, `Telo.`-qualified. */
const BUILTIN_KIND_NAMES: ReadonlySet<string> = new Set(
  builtinDocuments().map((doc) => `${BUILTIN_PREFIX}${String(doc.metadata?.name)}`),
);

const sortedNames = (keep: (entry: RoleRosterEntry) => boolean): readonly string[] =>
  ROSTER.filter(keep)
    .map((e) => e.name)
    .sort();

const DECLARABLE = sortedNames((e) => e.role && e.declarable);
const THROWS_ALLOWED = sortedNames((e) => e.role && e.throwsAllowed);
const REPORTING = sortedNames((e) => e.role && e.declarable && e.observedState !== "none");
const NOT_DECLARABLE = sortedNames((e) => !e.declarable);

/** The roster: every built-in abstract carrying `declarable`, roles and
 *  `Telo.Executable` alike. */
export function roleRoster(): readonly RoleRosterEntry[] {
  return ROSTER;
}

/** The roles a module kind may extend, lexically sorted — what the editor
 *  offers for `extends:`. */
export function declarableRoles(): readonly string[] {
  return DECLARABLE;
}

/** The roles whose kinds may declare a derived `throws:` union, lexically
 *  sorted. */
export function throwsAllowedRoles(): readonly string[] {
  return THROWS_ALLOWED;
}

/** The declarable roles a kind reporting observed state may have — those whose
 *  `observedState` is not `none` — lexically sorted. */
export function reportingRoles(): readonly string[] {
  return REPORTING;
}

/** True when `name` is a role of the roster, declarable or not. */
export function isRole(name: string): boolean {
  return BY_NAME.get(name)?.role === true;
}

/** True when `name` is an entry of the roster — a role or `Telo.Executable`. */
export function isRosterEntry(name: string): boolean {
  return BY_NAME.has(name);
}

/** The entry point of role `name`, or undefined for a name that is no role. */
export function entryPointOf(name: string | undefined): EntryPoint | undefined {
  return name === undefined ? undefined : BY_NAME.get(name)?.entryPoint;
}

/** When a resource of role `name` reports observed state, or undefined for a
 *  name that is no role. */
export function observedStateOf(name: string | undefined): ObservedStateTiming | undefined {
  return name === undefined ? undefined : BY_NAME.get(name)?.observedState;
}

/** Whether a resource of role `name` may acquire in `init()` what only one
 *  instance can hold, or undefined for a name that is no role. */
export function acquiresAtInitOf(name: string | undefined): boolean | undefined {
  return name === undefined ? undefined : BY_NAME.get(name)?.acquiresAtInit;
}

/** The roles beneath roster entry `name`, lexically sorted: `name` itself when
 *  it is a role, and every role whose roster chain reaches it. Empty for a name
 *  outside the roster. */
export function rolesUnder(name: string): readonly string[] {
  return ROLES_UNDER.get(name) ?? [];
}

/** A roster entry's description, or undefined for a name outside the roster. */
export function roleDescription(name: string): string | undefined {
  return BY_NAME.get(name)?.description;
}

/** Every `Telo.<Name>` kind the built-in vocabulary declares. */
export function builtinKindNames(): ReadonlySet<string> {
  return BUILTIN_KIND_NAMES;
}

/** Whether a kind entered through `entryPoint` is called with arguments, so
 *  `inputs` is in scope where its call is evaluated. */
export function takesCallInputs(entryPoint: EntryPoint | undefined): boolean {
  return entryPoint === "invoke" || entryPoint === "run";
}

/** Whether entering a kind through `entryPoint` answers its caller a value. */
export function answersCaller(entryPoint: EntryPoint | undefined): boolean {
  return entryPoint === "invoke" || entryPoint === "provide" || entryPoint === "call";
}

/** Whether a kind entered through `entryPoint` is dispatched by the kernel —
 *  invoked, run or started — so a scope can open, and an observation fall due,
 *  at that dispatch. */
export function isDispatched(entryPoint: EntryPoint | undefined): boolean {
  return entryPoint === "invoke" || entryPoint === "run" || entryPoint === "start";
}

/**
 * Whether a `call` slot accepting `roles` (the roles its kinds reach) enters
 * what it holds with no call arguments — a boot list. Every role is entered by
 * `invoke`, `run` or `start`, and the slot either takes a service (an operation
 * there is invoked once with `{}`) or invokes nothing. A slot holding only
 * operations and tasks is a handler slot whose holder builds the arguments.
 */
export function startsArgumentFree(roles: readonly string[]): boolean {
  if (roles.length === 0) return false;
  const points = roles.map(entryPointOf);
  if (!points.every(isDispatched)) return false;
  return points.includes("start") || !points.includes("invoke");
}

/**
 * The roles a slot naming `kinds` may hold: a roster entry's roles beneath it
 * (`Telo.Executable` → its operation and task), any other kind's own role, as
 * `roleOf` reads it. Undefined when some kind reaches no role the reader knows.
 */
export function slotRoles(
  kinds: readonly string[],
  roleOf: (kind: string) => string | undefined,
): string[] | undefined {
  const out: string[] = [];
  for (const kind of kinds) {
    if (BY_NAME.has(kind)) {
      out.push(...(ROLES_UNDER.get(kind) ?? []));
      continue;
    }
    const role = roleOf(kind);
    if (role === undefined) return undefined;
    out.push(role);
  }
  return [...new Set(out)];
}

/** Whether a `call` slot naming `kinds` is a boot list — every holder entered
 *  with no call arguments ({@link startsArgumentFree}). */
export function isStartSlot(kinds: readonly string[], roleOf: (kind: string) => string | undefined): boolean {
  const roles = slotRoles(kinds, roleOf);
  return roles !== undefined && startsArgumentFree(roles);
}

/** The template body keys role `role`'s kinds may write, in
 *  {@link TEMPLATE_DISPATCH_KEYS} order: the keys of its `dispatchTargets`.
 *  Empty for a name that is no role. */
export function dispatchKeysOf(role: string | undefined): readonly TemplateDispatchKey[] {
  const targets = role === undefined ? undefined : BY_NAME.get(role)?.dispatchTargets;
  return targets ? TEMPLATE_DISPATCH_KEYS.filter((key) => targets[key] !== undefined) : [];
}

/** The roster kinds a template body's `key` accepts as its target under role
 *  `role`, as written; undefined where the role's kinds write no such key. */
export function dispatchTargetsOf(role: string | undefined, key: TemplateDispatchKey): readonly string[] | undefined {
  return role === undefined ? undefined : BY_NAME.get(role)?.dispatchTargets[key];
}

/** Whether a target whose kind reaches role `targetRole` stands where `accepted`
 *  roster kinds are named — by the one acceptance rule: `targetRole` is one of
 *  the roles beneath one of them. */
export function acceptsRole(accepted: readonly string[], targetRole: string): boolean {
  return accepted.some((kind) => rolesUnder(kind).includes(targetRole));
}

/** `'Telo.Operation'`, `'Telo.Service' or 'Telo.Task'` — kinds a message names,
 *  each quoted, the last joined by `or`. */
export function quotedKindList(kinds: readonly string[]): string {
  const quoted = kinds.map((kind) => `'${kind}'`);
  return quoted.length <= 1 ? (quoted[0] ?? "") : `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

/** The declarable roles, comma-separated, as `extends:` diagnostics list them. */
export const roleList = (): string => DECLARABLE.join(", ");

/** `KIND_ROLE_MISSING`'s sentence: `end` is the kind the `extends:` chain ends
 *  at, quoted as the reporting file spells it, or undefined for a kind that
 *  itself declares no `extends:`. */
export function kindRoleMissingMessage(end: string | undefined): string {
  return end === undefined
    ? "reaches no role — extend one, or make it a named shape"
    : `reaches no role: its \`extends:\` chain ends at ${end}, which extends none — extend a role there, ` +
        "or make it a named shape (`kind: Telo.JsonSchema`) referenced from `schema:` and extend a role here";
}

/** What is wrong with an `extends:` naming a roster entry no module kind may
 *  extend, or undefined. */
export function extendsNotDeclarableProblem(extendsValue: unknown): RoleProblem | undefined {
  if (typeof extendsValue !== "string" || !NOT_DECLARABLE.includes(extendsValue)) return undefined;
  return {
    code: "EXTENDS_NOT_DECLARABLE",
    message:
      `'extends: ${extendsValue}' names no role a kind declared in a module can be: ` +
      `${roleDescription(extendsValue) ?? ""} Extend one of: ${roleList()}.`,
  };
}
