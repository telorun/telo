import { InvokeError } from "@telorun/sdk";
import { selects, type AssembledTools, type ToolSelection } from "./agent-tools.js";
import { CANCEL_TASK_DEFINITION } from "./background-tasks.js";
import {
  RUN_SUBAGENT,
  settingsOf,
  type SubagentEntry,
  type SubagentSettings,
  type SubagentsConfig,
  type SubagentTypes,
} from "./subagent-config.js";

/**
 * Which tools a subagent is given: the selections on it, read by the names the
 * model sees, and the names each may hold. Every selection narrows what the run
 * starting the subagent holds; only an `include` on the entry listing it sets the
 * others aside.
 */

/** What the application and the authors say of one subagent's tools. */
export interface Selections {
  /** `subagents.tools`, for a subagent the agent itself starts. */
  defaults?: ToolSelection;
  /** The subagent's own `tools`. */
  own?: ToolSelection;
  /** The `tools` of the entry listing it. */
  entry?: ToolSelection;
}

/** What a subagent may be given of its caller's tools. */
export interface Grant {
  /** In the caller's order. */
  names: string[];
  /** Whether a selection in force says which tools exactly. */
  exact: boolean;
}

/** What a subagent may be given of `caller`, the names its caller holds. */
export function grantOf(caller: readonly string[], { defaults, own, entry }: Selections): Grant {
  if (entry?.include !== undefined) {
    return { names: caller.filter((name) => selects(entry, name)), exact: true };
  }
  const admits = (selection: ToolSelection | undefined, name: string) =>
    selection === undefined || selects(selection, name);
  return {
    names: caller.filter(
      (name) =>
        // `subagents.tools` never speaks of delegation: `maxDepth` does.
        (name === RUN_SUBAGENT || admits(defaults, name)) && admits(own, name) && admits(entry, name),
    ),
    exact: defaults?.include !== undefined || own?.include !== undefined,
  };
}

/** The tools a caller's model is told a subagent gets: the names where a
 *  selection lists them, else how they differ from the caller's own. */
export function grantText({ names, exact }: Grant, caller: readonly string[]): string {
  if (names.length === 0) return "none";
  if (exact) return names.join(", ");
  const withheld = caller.filter((name) => !names.includes(name));
  return withheld.length === 0 ? "all of yours" : `all of yours except ${withheld.join(", ")}`;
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

/**
 * The controller twin of `AI_SUBAGENT_DEFAULT_TOOL_UNKNOWN`,
 * `AI_SUBAGENT_TOOL_UNKNOWN` and `AI_SUBAGENT_CHILD_TOOL_UNKNOWN`, over the
 * agent's whole tree of subagents and over every provider's advertised tools: a
 * name in a selection that is consulted is a tool of the agent, and a listed
 * subagent's own `include` names none that `subagents.tools` withholds unless its
 * entry settles it.
 */
export function checkSubagentTools(
  config: SubagentsConfig | undefined,
  tools: AssembledTools,
  label: string,
): void {
  if (!config) return;
  const known = [...tools.dispatch.keys()];
  const refuse = (message: string) => new InvokeError("ERR_AI_SUBAGENT_TOOL_UNKNOWN", `${label}: ${message}`);
  const check = (selection: ToolSelection | undefined, path: string) => {
    for (const key of ["include", "exclude"] as const) {
      const unknown = selection?.[key]?.find((name) => name !== RUN_SUBAGENT && !known.includes(name));
      if (unknown === undefined) continue;
      throw refuse(
        `'${path}.${key}' names "${unknown}", which is not a tool of this agent. Its tools: ${known.join(", ") || "none"}.`,
      );
    }
  };
  /** @param listed whether the agent itself lists the entry */
  const checkEntry = (entry: SubagentEntry, path: string, listed: boolean) => {
    const settings = settingsOf(entry, path, label);
    check(entry.tools, `${path}.tools`);
    if (entry.tools?.include === undefined) {
      check(settings.tools, `${path}.subagent.tools`);
      const withheld = settings.tools?.include?.find(
        (name) =>
          listed &&
          name !== RUN_SUBAGENT &&
          config.tools !== undefined &&
          !selects(config.tools, name) &&
          !entry.tools?.exclude?.includes(name),
      );
      if (withheld !== undefined) {
        throw refuse(
          `'${path}.subagent.tools.include' names "${withheld}", which 'subagents.tools' withholds from subagents. ` +
            `Settle it on the entry '${path}': 'tools: { include: [...] }' to grant it, or 'tools: { exclude: [${withheld}] }'.`,
        );
      }
    }
    checkTypes(settings.types, `${path}.subagent.types`, false);
  };
  const checkTypes = (types: SubagentTypes | undefined, path: string, listed: boolean) => {
    for (const [name, entry] of Object.entries(types ?? {})) checkEntry(entry, `${path}.${name}`, listed);
  };
  check(config.tools, "subagents.tools");
  checkTypes(config.types, "subagents.types", true);
}
