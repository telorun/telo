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
 * instead (`takesCallInputs`, `dispatchedAtStart`, `startsArgumentFree`).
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
  readonly description: string;
  /** The roster entry this one extends (`Telo.Executable` for Operation and
   *  Task); undefined for every other entry. */
  readonly parent: string | undefined;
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
  extends?: unknown;
}

function builtinDocuments(): BuiltinDocument[] {
  return BUILTIN_DOCUMENT_FILES.map(([, data]) => data as BuiltinDocument);
}

const ROSTER: readonly RoleRosterEntry[] = builtinDocuments()
  .filter((doc) => doc.kind === "Telo.Abstract" && Object.hasOwn(doc, "declarable"))
  .map((doc) => {
    const where = `sdk/builtins/${String(doc.metadata?.name)}.json`;
    const role = Object.hasOwn(doc, "entryPoint");
    // A role states both; a missing or unknown one is a defect in the vocabulary itself.
    if (role && !ENTRY_POINTS.includes(doc.entryPoint as EntryPoint)) {
      throw new Error(`${where}: 'entryPoint' is one of ${ENTRY_POINTS.join(", ")}; found ${JSON.stringify(doc.entryPoint)}.`);
    }
    if (role && !OBSERVED_STATE_TIMINGS.includes(doc.observedState as ObservedStateTiming)) {
      throw new Error(
        `${where}: a role states 'observedState', one of ${OBSERVED_STATE_TIMINGS.join(", ")}; found ` +
          `${JSON.stringify(doc.observedState)}.`,
      );
    }
    return {
      name: `${BUILTIN_PREFIX}${String(doc.metadata?.name)}`,
      role,
      entryPoint: role ? (doc.entryPoint as EntryPoint) : undefined,
      declarable: doc.declarable === true,
      throwsAllowed: doc.throwsAllowed === true,
      observedState: role ? (doc.observedState as ObservedStateTiming) : undefined,
      description: typeof doc.metadata?.description === "string" ? doc.metadata.description : "",
      parent: typeof doc.extends === "string" ? doc.extends : undefined,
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

/** The template body keys a kind entered through `entryPoint` may write: the
 *  one naming the entry it dispatches to. */
export function templateBodyKeysOf(entryPoint: EntryPoint | undefined): readonly TemplateDispatchKey[] {
  switch (entryPoint) {
    case "invoke":
      return ["invoke"];
    case "run":
    case "start":
      return ["run", "targets"];
    case "provide":
      return ["provide"];
    case "mount":
      return ["mount"];
    case "call":
    case "write":
    case "none":
    case undefined:
      return [];
  }
}

/** The keys of a template body that name what dispatching the kind enters. */
export type TemplateDispatchKey = "invoke" | "run" | "targets" | "provide" | "mount";

export const TEMPLATE_DISPATCH_KEYS: readonly TemplateDispatchKey[] = ["invoke", "run", "targets", "provide", "mount"];

/** The entry points a template body key's target may be entered through: an
 *  `invoke:` target is invoked, a `run:` target run or started, a `provide:`
 *  target provides or is invoked, a `mount:` target mounted. (`targets:` items
 *  are each judged as a boot entry.) */
export function bodyTargetEntryPoints(key: "invoke" | "run" | "provide" | "mount"): readonly EntryPoint[] {
  switch (key) {
    case "invoke":
      return ["invoke"];
    case "run":
      return ["run", "start"];
    case "provide":
      return ["provide", "invoke"];
    case "mount":
      return ["mount"];
  }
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
