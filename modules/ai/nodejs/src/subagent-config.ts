import { InvokeError, integerInput } from "@telorun/sdk";
import type { ToolSelection } from "./agent-tools.js";
import type { AiModelInstance, AiModelStreamInstance, SystemPrompt } from "./types.js";

/** Subagents as the manifest declares them: an agent's `subagents`, the shared
 *  `types` map, and what an `Ai.Subagent` holds. */

/** The tool a run starts a subagent with, and the name that grants it. */
export const RUN_SUBAGENT = "run_subagent";

/** Either model kind: a subagent run drains the one that streams. */
export type AnyModel = AiModelInstance | AiModelStreamInstance;

/** An agent's `subagents`. */
export interface SubagentsConfig {
  model?: AnyModel;
  system?: SystemPrompt;
  maxSteps?: number | bigint;
  tools?: ToolSelection;
  maxPerRun?: number | bigint;
  maxDepth?: number | bigint;
  types?: SubagentTypes;
}

/** The named subagents a run may start, by the name its model picks them by. */
export type SubagentTypes = Record<string, SubagentEntry>;

export interface SubagentEntry {
  /** Live Ai.Subagent instance after injection. */
  subagent: unknown;
  tools?: ToolSelection;
}

/** What an `Ai.Subagent` says of itself; what it leaves out comes from the agent. */
export interface SubagentSettings {
  description: string;
  system?: SystemPrompt;
  model?: AnyModel;
  maxSteps?: number | bigint;
  tools?: ToolSelection;
  types?: SubagentTypes;
}

/** An `Ai.Subagent`, as the kernel binds it: held, and read by the agent running it. */
export interface AiSubagentInstance {
  subagentSettings(): SubagentSettings;
}

/** The settings of the subagent an entry lists. */
export function settingsOf(entry: SubagentEntry, path: string, label: string): SubagentSettings {
  const instance = entry.subagent as Partial<AiSubagentInstance> | null | undefined;
  if (typeof instance?.subagentSettings !== "function") {
    throw new InvokeError(
      "ERR_INVALID_REFERENCE",
      `${label}: '${path}.subagent' is not a live Ai.Subagent instance — check that Phase 5 injection ran.`,
    );
  }
  return instance.subagentSettings();
}

export const DEFAULT_MAX_PER_RUN = 10;
export const DEFAULT_MAX_DEPTH = 3;

export interface SubagentLimits {
  maxPerRun: number;
  maxDepth: number;
  /** The step limit under `subagents`, when it sets one. */
  maxSteps?: number;
}

/** The configured limits as numbers (a CEL-computed one arrives as an int64). */
export function subagentLimits(config: SubagentsConfig, label: string): SubagentLimits {
  const limit = (value: unknown, key: string): number => {
    const read = integerInput(value);
    if (read !== undefined && read >= 1) return read;
    throw new Error(`${label}: 'subagents.${key}' must be an integer of at least 1, got ${String(value)}.`);
  };
  return {
    maxPerRun: limit(config.maxPerRun ?? DEFAULT_MAX_PER_RUN, "maxPerRun"),
    maxDepth: limit(config.maxDepth ?? DEFAULT_MAX_DEPTH, "maxDepth"),
    ...(config.maxSteps === undefined ? {} : { maxSteps: limit(config.maxSteps, "maxSteps") }),
  };
}
