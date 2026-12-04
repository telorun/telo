import { durationMs } from "./instants.js";
import { labelsMatch } from "./label-matcher.js";
import type { EscalationPolicyInstance, ReceiverBinding, TimeWindow } from "./receiver.js";
import type { Matcher } from "./store-contract.js";

/** A route with everything it inherits filled in. */
export interface RouteNode {
  /** Index path in the tree: `0` for the root, `0.1` for its second child. */
  id: string;
  matchers: Matcher[];
  continue: boolean;
  /** `all` groups by every label (`groupBy: ["..."]`). */
  groupBy: string[] | "all";
  groupWaitMs: number;
  groupIntervalMs: number;
  repeatIntervalMs: number;
  muteTimeIntervals: TimeWindow[];
  activeTimeIntervals: TimeWindow[];
  receiver: ReceiverBinding;
  /** The route's own escalation; never inherited. */
  escalation: EscalationPolicyInstance | null;
  routes: RouteNode[];
}

const DEFAULTS = { groupWaitMs: 30_000, groupIntervalMs: 300_000, repeatIntervalMs: 14_400_000 };

interface DeclaredRoute {
  matchers?: Matcher[];
  continue?: boolean;
  groupBy?: string[];
  groupWait?: unknown;
  groupInterval?: unknown;
  repeatInterval?: unknown;
  muteTimeIntervals?: unknown[];
  activeTimeIntervals?: unknown[];
  receiver?: unknown;
  escalation?: unknown;
  routes?: DeclaredRoute[];
}

/** Turns a reference slot's value into the instance it names, refusing anything else. */
export interface RouteReferences {
  receiver(value: unknown, describe: string): ReceiverBinding;
  escalation(value: unknown, describe: string): EscalationPolicyInstance;
  window(value: unknown, describe: string): TimeWindow;
}

function windows(values: unknown[] | undefined, describe: string, refs: RouteReferences): TimeWindow[] {
  return (values ?? []).map((value, index) => refs.window(value, `${describe}[${index}]`));
}

/**
 * The declared tree with inheritance applied: a child takes its parent's
 * `receiver`, `groupBy` and the three intervals unless it sets its own; time
 * windows, `escalation` and `continue` are its own.
 */
export function compileRoute(declared: DeclaredRoute, describe: string, refs: RouteReferences, parent?: RouteNode, id = "0"): RouteNode {
  const receiver = declared.receiver !== undefined ? refs.receiver(declared.receiver, `${describe}.receiver`) : parent?.receiver;
  if (!receiver) throw new Error(`${describe}.receiver is required on the root route`);
  const groupBy = declared.groupBy ?? (parent ? parent.groupBy : []);
  const node: RouteNode = {
    id,
    matchers: declared.matchers ?? [],
    continue: declared.continue ?? false,
    groupBy: Array.isArray(groupBy) && groupBy.includes("...") ? "all" : groupBy,
    groupWaitMs: declared.groupWait !== undefined ? durationMs(declared.groupWait, `${describe}.groupWait`) : parent?.groupWaitMs ?? DEFAULTS.groupWaitMs,
    groupIntervalMs: declared.groupInterval !== undefined ? durationMs(declared.groupInterval, `${describe}.groupInterval`) : parent?.groupIntervalMs ?? DEFAULTS.groupIntervalMs,
    repeatIntervalMs: declared.repeatInterval !== undefined ? durationMs(declared.repeatInterval, `${describe}.repeatInterval`) : parent?.repeatIntervalMs ?? DEFAULTS.repeatIntervalMs,
    muteTimeIntervals: windows(declared.muteTimeIntervals, `${describe}.muteTimeIntervals`, refs),
    activeTimeIntervals: windows(declared.activeTimeIntervals, `${describe}.activeTimeIntervals`, refs),
    receiver,
    escalation: declared.escalation !== undefined && declared.escalation !== null ? refs.escalation(declared.escalation, `${describe}.escalation`) : null,
    routes: [],
  };
  node.routes = (declared.routes ?? []).map((child, index) => compileRoute(child, `${describe}.routes[${index}]`, refs, node, `${id}.${index}`));
  return node;
}

/**
 * The routes an alert is delivered through: the deepest matching routes, each child
 * tried in order and the search stopping at the first match unless it sets
 * `continue`; a route no child of which matches is itself the match. An alert the
 * root does not match is routed nowhere.
 */
export function matchRoutes(route: RouteNode, labels: Record<string, string>): RouteNode[] {
  if (!labelsMatch(route.matchers, labels)) return [];
  const matched: RouteNode[] = [];
  for (const child of route.routes) {
    const found = matchRoutes(child, labels);
    if (found.length === 0) continue;
    matched.push(...found);
    if (!child.continue) break;
  }
  return matched.length > 0 ? matched : [route];
}

/** The labels an alert's group is keyed by under a route: the `groupBy` labels it carries. */
export function groupLabelsOf(route: RouteNode, labels: Record<string, string>): Record<string, string> {
  if (route.groupBy === "all") return { ...labels };
  const out: Record<string, string> = {};
  for (const name of route.groupBy) if (labels[name] !== undefined) out[name] = labels[name]!;
  return out;
}

export function findRoute(route: RouteNode, id: string): RouteNode | undefined {
  if (route.id === id) return route;
  for (const child of route.routes) {
    if (id === child.id || id.startsWith(`${child.id}.`)) return findRoute(child, id);
  }
  return undefined;
}

/** Whether the route's windows hold notifications back at `ms`: inside a mute window, or outside every active window. */
export function routeMuted(route: RouteNode, ms: number): boolean {
  if (route.muteTimeIntervals.some((w) => w.contains(ms))) return true;
  return route.activeTimeIntervals.length > 0 && !route.activeTimeIntervals.some((w) => w.contains(ms));
}

/** Every receiver the tree names, escalation steps' receivers included, by name. */
export function receiversOf(route: RouteNode, into = new Map<string, ReceiverBinding>()): Map<string, ReceiverBinding> {
  into.set(route.receiver.name, route.receiver);
  for (const step of route.escalation?.steps ?? []) for (const receiver of step.receivers) into.set(receiver.name, receiver);
  for (const child of route.routes) receiversOf(child, into);
  return into;
}
