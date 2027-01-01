import { InvokeError } from "@telorun/sdk";
import { selects, type AssembledTools, type ToolSelection } from "./agent-tools.js";
import { CANCEL_TASK, CANCEL_TASK_DEFINITION } from "./background-tasks.js";
import {
  ownsTools,
  RUN_SUBAGENT,
  settingsOf,
  SUBAGENT_TYPES,
  type SubagentEntry,
  type SubagentSettings,
  type SubagentsConfig,
  type SubagentTypes,
} from "./subagent-config.js";

/**
 * Which tools a subagent is given: those it inherits, by the selections on it read
 * by the names the model sees, and those of its own providers, which only the entry
 * listing it selects among. An `include` on that entry is the whole answer.
 */

/** What the application and the authors say of one subagent's tools. */
export interface Selections {
  /** `subagents.tools`, for a subagent the agent itself starts. */
  defaults?: ToolSelection;
  /** The subagent's own `tools`, over what it inherits. */
  own?: ToolSelection;
  /** The `tools` of the entry listing it. */
  entry?: ToolSelection;
}

/** What a subagent is given. */
export interface Grant {
  /** Of its starter's tools, in the starter's order. */
  names: string[];
  /** Those a call's `tools` may name: also a name that may turn out to be one of
   *  the subagent's own, which then is not taken from the starter. */
  choosable: string[];
  /** Whether a selection in force says which of those exactly. */
  exact: boolean;
  /** Whether it holds tools of its own beside them. */
  owns: boolean;
}

const admits = (selection: ToolSelection | undefined, name: string): boolean =>
  selection === undefined || selects(selection, name);

/**
 * What a subagent is given of `caller`, the names its starter holds, and of
 * `owned`, its own tools' names — undefined while nothing tells them, when a name
 * its entry includes is taken as one of its own unless the other selections leave
 * it inherited.
 */
export function grantOf(
  caller: readonly string[],
  { defaults, own, entry }: Selections,
  owned: ReadonlySet<string> | undefined,
): Grant {
  // `subagents.tools` never speaks of delegation: `maxDepth` does.
  const inheritable = (name: string) => (name === RUN_SUBAGENT || admits(defaults, name)) && admits(own, name);
  const included = entry?.include;
  // A withheld tool comes back by the entry's `include`, unless the name is that of
  // a tool of the subagent's own.
  const choosable = caller.filter(
    (name) =>
      admits(entry, name) &&
      (inheritable(name) || (included !== undefined && (name === RUN_SUBAGENT || !owned?.has(name)))),
  );
  const names = owned
    ? choosable
    : choosable.filter((name) => name === RUN_SUBAGENT || inheritable(name));
  return {
    names,
    choosable,
    exact: included !== undefined || defaults?.include !== undefined || own?.include !== undefined,
    owns:
      owned === undefined
        ? included === undefined ||
          included.some((name) => name !== RUN_SUBAGENT && admits(entry, name) && !names.includes(name))
        : [...owned].some((name) => admits(entry, name)),
  };
}

/** The tools a caller's model is told a subagent gets: the names where a
 *  selection lists them, else how they differ from the caller's own. Tools of the
 *  subagent's own are never named: the caller can neither call nor grant them. */
export function grantText({ names, exact, owns }: Grant, caller: readonly string[]): string {
  const withheld = caller.filter((name) => !names.includes(name));
  const inherited = exact
    ? names.join(", ")
    : withheld.length === 0
      ? "all of yours"
      : `all of yours except ${withheld.join(", ")}`;
  if (names.length === 0) return owns ? "its own" : "none";
  return owns ? `its own, and ${inherited}` : inherited;
}

/** A subagent's own tools as its entry leaves them. A name it also inherits is
 *  refused: neither tool may silently stand in for the other. */
export function ownGrant(
  own: AssembledTools,
  grant: Grant,
  entry: ToolSelection | undefined,
  refuse: (names: string[]) => Error,
): Set<string> {
  const names = [...own.dispatch.keys()].filter((name) => admits(entry, name));
  const twice = names.filter((name) => grant.names.includes(name));
  if (twice.length > 0) throw refuse(twice);
  return new Set(names);
}

/** What a run holds: the tools it inherits, then its own. */
export function joinTools(inherited: AssembledTools, own: AssembledTools): AssembledTools {
  const dispatch = new Map([...inherited.dispatch, ...own.dispatch]);
  return {
    toolDefs: [
      ...[...dispatch.values()].map(({ definition }) => definition),
      ...(inherited.cancelsTasks ? [CANCEL_TASK_DEFINITION] : []),
    ],
    dispatch,
    cancelsTasks: inherited.cancelsTasks,
  };
}

/** `tools` narrowed to `names`. The run holds `cancel_task` when a tool left may
 *  run in the background. */
export function narrowTools(tools: AssembledTools, names: ReadonlySet<string>): AssembledTools {
  const dispatch = new Map([...tools.dispatch].filter(([name]) => names.has(name)));
  const cancelsTasks = [...dispatch.values()].some(({ background }) => background);
  return {
    toolDefs: [
      ...[...dispatch.values()].map(({ definition }) => definition),
      ...(cancelsTasks ? [CANCEL_TASK_DEFINITION] : []),
    ],
    dispatch,
    cancelsTasks,
  };
}

/** The controller twin of `AI_SUBAGENT_CHILD_UNREACHABLE`: children beside a
 *  `tools` that leaves out the tool starting them. */
export function checkChildrenReachable({ tools, types }: SubagentSettings, label: string): void {
  if (Object.keys(types ?? {}).length === 0 || tools === undefined || selects(tools, RUN_SUBAGENT)) return;
  throw new InvokeError(
    "ERR_AI_SUBAGENT_CHILD_UNREACHABLE",
    `${label} lists subagents under 'types', but its 'tools' leaves out "${RUN_SUBAGENT}", so none of them could ever be started. ` +
      (tools.include !== undefined && !tools.include.includes(RUN_SUBAGENT)
        ? `Add "${RUN_SUBAGENT}" to 'include'.`
        : `Remove "${RUN_SUBAGENT}" from 'exclude'.`),
  );
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

/** The names a run's selections may use beneath it: the agent's tools, and the own
 *  tools of the subagents on the way to it. */
export type KnownNames = readonly string[];

/** Hold the names of one selection to `known`, in `include` and `exclude` alike. */
function checkNames(
  selection: ToolSelection | undefined,
  path: string,
  known: KnownNames,
  /** The subagent's own tools, where the selection may name them too. */
  own: KnownNames,
  label: string,
): void {
  for (const key of ["include", "exclude"] as const) {
    const unknown = selection?.[key]?.find(
      (name) => name !== RUN_SUBAGENT && !known.includes(name) && !own.includes(name),
    );
    if (unknown === undefined) continue;
    throw new InvokeError(
      "ERR_AI_SUBAGENT_TOOL_UNKNOWN",
      own.length > 0
        ? `${label}: '${path}.${key}' names "${unknown}", which is neither a tool of this agent nor of the subagent. The subagent's own: ${own.join(", ")}.`
        : `${label}: '${path}.${key}' names "${unknown}", which is not a tool of this agent. Its tools: ${known.join(", ") || "none"}.`,
    );
  }
}

/** Hold the selections on one listed subagent to the tools they may name. */
export function checkSelections(
  entry: SubagentEntry,
  settings: SubagentSettings,
  path: string,
  known: KnownNames,
  /** Its own tools' names; undefined while they are not listed, which leaves what
   *  may be one of them unjudged. */
  own: KnownNames | undefined,
  /** `subagents.tools`, where the agent itself lists the subagent. */
  defaults: ToolSelection | undefined,
  label: string,
): void {
  if (own) checkNames(entry.tools, `${path}.tools`, known, own, label);
  if (entry.tools?.include !== undefined) return;
  checkNames(settings.tools, `${path}.subagent.tools`, known, [], label);
  const withheld = settings.tools?.include?.find(
    (name) =>
      own !== undefined &&
      name !== RUN_SUBAGENT &&
      !own.includes(name) &&
      !admits(defaults, name) &&
      !entry.tools?.exclude?.includes(name),
  );
  if (withheld === undefined) return;
  throw new InvokeError(
    "ERR_AI_SUBAGENT_TOOL_UNKNOWN",
    `${label}: '${path}.subagent.tools.include' names "${withheld}", which 'subagents.tools' withholds from subagents. ` +
      `Settle it on the entry '${path}': 'tools: { include: [...] }' to grant it, or 'tools: { exclude: [${withheld}] }'.`,
  );
}

/** The entry of the agent a deeper run stands beneath, which the application can
 *  edit whoever wrote the subagents. */
export interface AgentEntry {
  path: string;
  /** The run's tools that an `exclude` on the entry takes away: all but those a
   *  subagent beneath the listed one brought. */
  takes: ReadonlySet<string>;
}

/** What the application can do at its own entry against `names` held twice by a
 *  subagent of a run beneath it. */
function entryFix({ path, takes }: AgentEntry, names: readonly string[]): string {
  return names.every((name) => takes.has(name))
    ? `with 'tools: { exclude: [${names.join(", ")}] }' on the entry '${path}'`
    : `with 'tools: { exclude: [${RUN_SUBAGENT}] }' on the entry '${path}', which keeps its subagent from starting others`;
}

/** A subagent with `parameters` is a tool of the run listing it, so its name is no
 *  other tool's. `beneath` is absent for the agent's own run. */
export function checkTypedNames(
  types: SubagentTypes | undefined,
  path: string,
  tools: AssembledTools,
  beneath: AgentEntry | undefined,
  label: string,
): void {
  for (const [name, entry] of Object.entries(types ?? {})) {
    if (!settingsOf(entry, `${path}.${name}`, label).parameters) continue;
    if (!tools.dispatch.has(name) && name !== RUN_SUBAGENT && !(tools.cancelsTasks && name === CANCEL_TASK)) continue;
    throw new InvokeError(
      "ERR_AGENT_TOOL_COLLISION",
      `${label}: '${path}.${name}' has 'parameters', so the model is offered it as a tool named "${name}", which another tool has — list it under another name` +
        (beneath ? `, or settle it ${entryFix(beneath, [name])}.` : "."),
    );
  }
}

/** Why a subagent whose own tool has the name of one it inherits does not start:
 *  what `telo check` says by the rules `AGENT_TOOL_COLLISION` and
 *  `AI_SUBAGENT_CHILD_TOOL_COLLISION`. */
export function inheritedCollision(
  name: string,
  twice: string[],
  /** The agent's entry its starter stands beneath; absent for one the agent itself
   *  lists, which `subagents.tools` reaches. */
  beneath: AgentEntry | undefined,
  label: string,
): InvokeError {
  const [tool, one, inherited, it] =
    twice.length === 1 ? ["tool", "one of that name", "one", "it"] : ["tools", "ones of those names", "ones", "them"];
  const exclude = `{ exclude: [${twice.join(", ")}] }`;
  return new InvokeError(
    "ERR_AGENT_TOOL_COLLISION",
    `${label}: the subagent "${name}" has its own ${tool} ${quoted(twice)} and inherits ${one}. ` +
      `Withhold the inherited ${inherited} with 'tools: ${exclude}' on the subagent` +
      ", or, if you cannot edit it, " +
      (beneath
        ? `${entryFix(beneath, twice)}. `
        : `with 'subagents.tools: ${exclude}' on the agent, which takes ${it} from every subagent. `) +
      "To keep both, set a 'prefix' on one of the two provider entries.",
  );
}

/**
 * The controller twin of `AI_SUBAGENT_DEFAULT_TOOL_UNKNOWN`,
 * `AI_SUBAGENT_TOOL_UNKNOWN`, `AI_SUBAGENT_CHILD_TOOL_UNKNOWN` and, for a typed
 * subagent's name, `AGENT_TOOL_COLLISION`, over the agent's whole tree of subagents
 * and over every provider's advertised tools. Nothing here is listed of a subagent's
 * own tools, so what may name one is held to them when the subagent first starts:
 * the twin of `AI_SUBAGENT_CHILD_OWN_TOOL_UNKNOWN`.
 */
export function checkSubagentTools(
  config: SubagentsConfig | undefined,
  tools: AssembledTools,
  label: string,
): void {
  if (!config) return;
  const known = [...tools.dispatch.keys()];
  const checkTypes = (types: SubagentTypes | undefined, path: string, listed: boolean) => {
    for (const [name, entry] of Object.entries(types ?? {})) {
      const at = `${path}.${name}`;
      const settings = settingsOf(entry, at, label);
      const owns = ownsTools(settings);
      // As the static rules do, judged by the key being written, empty or not.
      const bringsTools = settings.toolProviders !== undefined;
      if (bringsTools && !listed) continue;
      checkSelections(entry, settings, at, known, owns ? undefined : [], listed ? config.tools : undefined, label);
      if (!bringsTools) checkTypes(settings.types, `${at}.subagent.types`, false);
    }
  };
  checkNames(config.tools, "subagents.tools", known, [], label);
  checkTypes(config.types, SUBAGENT_TYPES, true);
  checkTypedNames(config.types, SUBAGENT_TYPES, tools, undefined, label);
}
