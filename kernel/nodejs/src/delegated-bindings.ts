import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  delegatedBindingOf,
  delegatedFields,
  delegatedProblems,
  isKindDocument,
  misplacedPaths,
  pathCrossesNestedResource,
  withDelegatedBindings,
  type CelEnvironmentShape,
  type CelEvalSites,
  type DelegatedBinding,
  type DelegatedField,
  type DelegatedLocation,
  type DelegatedWriting,
} from "@telorun/analyzer";
import { isCompiledValue, RuntimeError, type ResourceManifest } from "@telorun/sdk";
import { CEL_ENGINE, isTaggedSentinel, makeTaggedSentinel } from "@telorun/templating";
import { writtenLoopBindingsOf } from "./controllers/resource-definition/template-instance-expansion.js";

/**
 * A DELEGATED FIELD IS JUDGED AND PREPARED HERE, NEVER EVALUATED.
 *
 * The runtime half of `x-telo-eval: { mode: delegated, environment }`, over the
 * analyzer's one reader (`delegated-binding.ts`): at creation every expression
 * of the field is judged as `telo check` judges it — a dependency's resources
 * included, which the load analysis does not judge — then the module's
 * `variables` are written into it as literals and the controller receives what
 * the analyzer's one writer produces. The kernel never folds an expression: one
 * reading no root is still delivered as an expression.
 *
 * Nothing but `variables` and the bindings of the loops an emitted item's
 * expression closes over is substituted, so no secret, resource reading or need
 * value can reach a delivered value: a read of any of them is refused, and so is
 * a read of a binding reaching a resource or a reference.
 */

/** Where an expression a wrapper forwarded was written, by the leaf that stands
 *  for it. The entry that finally receives it reports this place, not its own. */
const forwardedLocations = new WeakMap<object, DelegatedLocation>();

/** What the kernel knows of the resource's surroundings. */
export interface DelegatedHost {
  /** The environment a field names, canonical, or undefined where none registers. */
  environment(name: string): CelEnvironmentShape | undefined;
  /** What `variables` holds in the module declaring the resource. */
  variables: Readonly<Record<string, unknown>>;
  /** The names that module declares as `variables:`, held or not. */
  declaredVariables: ReadonlySet<string>;
  /** The names a call's receiver may be in that module. */
  moduleNames: ReadonlySet<string>;
  /** The module's `metadata.name`. */
  module: string;
  /** The main manifest of the module, as the kernel holds it. */
  moduleSource: string | undefined;
  /** The position of a JSON Pointer of the resource in the file the load read it from. */
  position(pointer: string): { file: string; line: number; column: number } | undefined;
}

/** A `!path` written anywhere but an accessor field's whole value. */
export function refuseMisplacedPaths(subject: string, resource: Record<string, unknown>, sites: CelEvalSites): void {
  // A kind document's body and a declaration nested in a resource are judged
  // where each is created, in the scope of its own kind.
  if (isKindDocument(resource as ResourceManifest)) return;
  const [first] = misplacedPaths(resource, sites, (at) => pathCrossesNestedResource(resource, at));
  if (first) throw new RuntimeError("ERR_PATH_OUTSIDE_ACCESSOR", `${subject}: ${first.message}`);
}

/** The pointer a concrete eval path (`columns[0].value`) names in the resource. */
function pointerOf(evalPath: string): string {
  const segments: string[] = [];
  for (const part of evalPath.split(".")) {
    const match = /^([^[]*)((?:\[\d+\])*)$/.exec(part);
    if (!match) {
      segments.push(part);
      continue;
    }
    if (match[1]) segments.push(match[1]);
    for (const index of match[2]!.matchAll(/\[(\d+)\]/g)) segments.push(index[1]!);
  }
  return segments.map((segment) => `/${segment.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

function moduleRelative(host: DelegatedHost, file: string): string {
  const toPath = (location: string): string => (location.startsWith("file:") ? fileURLToPath(location) : location);
  try {
    const target = toPath(file);
    if (host.moduleSource?.startsWith("file:") || (host.moduleSource && path.isAbsolute(host.moduleSource))) {
      const relative = path.relative(path.dirname(toPath(host.moduleSource)), target);
      if (!relative.startsWith("..") && !path.isAbsolute(relative)) return relative.split(path.sep).join("/");
    }
    return path.basename(target);
  } catch {
    // A location this host cannot read as a path never carries its directories to a page.
    return file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
  }
}

/** Every tag a delegated value holds, by its concrete path, as the analyzer's
 *  reader names it. */
function leavesOf(fields: readonly DelegatedField[]): Map<string, object> {
  const leaves = new Map<string, object>();
  const walk = (node: unknown, at: string): void => {
    if (isTaggedSentinel(node) || isCompiledValue(node)) {
      leaves.set(at, node as object);
      return;
    }
    if (Array.isArray(node)) node.forEach((item, index) => walk(item, `${at}[${index}]`));
    else if (node && typeof node === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(node))) {
      for (const [key, child] of Object.entries(node)) walk(child, `${at}.${key}`);
    }
  };
  for (const field of fields) walk(field.value, field.path);
  return leaves;
}

/**
 * Judge every delegated field of `resource` and say how its values are written.
 * The first problem is raised as the `ERR_` twin of the analyzer's code, worded
 * by the analyzer, at the field.
 */
export function judgeDelegatedFields(
  subject: string,
  resource: Record<string, unknown>,
  sites: CelEvalSites,
  host: DelegatedHost,
): { fields: DelegatedField[]; writing: DelegatedWriting } {
  const fields = delegatedFields(resource, sites);
  const leaves = leavesOf(fields);
  const written = (place: string): DelegatedLocation | undefined => {
    const leaf = leaves.get(place);
    const forwarded = leaf ? forwardedLocations.get(leaf) : undefined;
    if (forwarded) return forwarded;
    const position = host.position(pointerOf(place));
    const metadata = (resource.metadata ?? {}) as { source?: string; sourceLine?: number };
    const file = position?.file ?? metadata.source;
    if (file === undefined) return undefined;
    return {
      module: host.module,
      file: moduleRelative(host, file),
      line: position?.line ?? metadata.sourceLine ?? 1,
      column: position?.column ?? 1,
    };
  };
  const writing: DelegatedWriting = {
    variables: host.variables,
    declaredVariables: host.declaredVariables,
    moduleNames: host.moduleNames,
    locate: written,
    loopBindings: writtenLoopBindingsOf,
  };
  for (const field of fields) {
    const environment = host.environment(field.site.environment);
    if (!environment) {
      throw new RuntimeError(
        "ERR_EVAL_ENVIRONMENT_INVALID",
        `${subject}: '${field.path}' names the environment '${field.site.environment}', and no module registers one of that name.`,
      );
    }
    const [problem] = delegatedProblems(field, environment, writing);
    if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${subject}: ${problem.message}`);
  }
  return { fields, writing };
}

/** What the controller receives: the analyzer's one writer. */
export function deliverDelegated<T extends Record<string, unknown>>(
  resource: T,
  fields: readonly DelegatedField[],
  writing: DelegatedWriting,
): T {
  return withDelegatedBindings(resource, fields, writing);
}

/** A delivered binding as a value another creation reads again: an expression a
 *  sentinel of the CEL it is, remembered with where it was written. */
function forwardedValue(binding: DelegatedBinding, original: unknown): unknown {
  if ("value" in binding) return original;
  if ("expression" in binding) {
    const sentinel = makeTaggedSentinel(CEL_ENGINE, binding.expression);
    if (binding.location) forwardedLocations.set(sentinel as object, binding.location);
    return sentinel;
  }
  if ("list" in binding) {
    const items = original as unknown[];
    return binding.list.map((item, index) => forwardedValue(item, items[index]));
  }
  const members = original as Record<string, unknown>;
  return Object.fromEntries(Object.entries(binding.map).map(([key, item]) => [key, forwardedValue(item, members[key])]));
}

/**
 * `resource` with each delegated expression written as the CEL it means, its
 * `variables` read — what a kind that forwards its configuration hands on. The
 * entry that finally receives it creates in another module, whose `variables`
 * are not the writer's, so the writer's are written in here.
 */
export function forwardDelegated<T extends Record<string, unknown>>(
  resource: T,
  fields: readonly DelegatedField[],
  writing: DelegatedWriting,
): T {
  if (fields.length === 0) return resource;
  const copied = new Set<object>();
  const copy = (holder: Record<string | number, unknown>, key: string | number) => {
    const child = holder[key] as object;
    if (copied.has(child)) return child as Record<string | number, unknown>;
    const fresh = (Array.isArray(child) ? [...child] : { ...child }) as Record<string | number, unknown>;
    copied.add(fresh);
    holder[key] = fresh;
    return fresh;
  };
  const root = { ...resource } as Record<string | number, unknown>;
  for (const { keys, value, path: at } of fields) {
    let holder = root;
    for (const key of keys.slice(0, -1)) holder = copy(holder, key);
    holder[keys[keys.length - 1]!] = forwardedValue(delegatedBindingOf(value, at, writing), value);
  }
  return root as T;
}
