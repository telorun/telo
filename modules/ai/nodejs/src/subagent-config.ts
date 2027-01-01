import type { InvokeContext } from "@telorun/sdk";
import { InvokeError, integerInput } from "@telorun/sdk";
import type { AssembledTools, ListedProvider, ToolProviderEntry, ToolSelection } from "./agent-tools.js";
import type { MessageContent } from "./content.js";
import type { AnswerCheck } from "./structured-answer.js";
import type { TextCall, TextToolEntry } from "./text-calls.js";
import type { AiModelInstance, AiModelStreamInstance, SystemPrompt } from "./types.js";

/** Subagents as the manifest declares them: an agent's `subagents`, the shared
 *  `types` map, and what an `Ai.Subagent` holds. */

/** The tool a run starts a subagent with, and the name that grants it. */
export const RUN_SUBAGENT = "run_subagent";

/** Where an agent lists its named subagents, as messages name the place. */
export const SUBAGENT_TYPES = "subagents.types";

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
  /** Which of its starter's tools it inherits. */
  tools?: ToolSelection;
  types?: SubagentTypes;
  /** Tools it holds whoever starts it; an entry has no `background`. */
  toolProviders?: ToolProviderEntry[];
  textTools?: TextToolEntry[];
  /** The shape its answer must have, and how often an invalid one is sent back. */
  structuredOutput?: { schema: unknown; repairs?: number | bigint };
  /** The arguments the calling model gives; with it the subagent is a tool of its own. */
  parameters?: Record<string, unknown>;
}

/** What `prompt` and `guard` of one start read. */
export interface StartScope {
  arguments: Record<string, unknown>;
  /** The agent's caller data. */
  context: Record<string, unknown>;
}

/** An `Ai.Subagent`, as the kernel binds it: held, and read by the agent running
 *  it. What its author wrote as CEL is evaluated here, in the module declaring it. */
export interface AiSubagentInstance {
  subagentSettings(): SubagentSettings;
  /** A call's arguments as `parameters` declares them, or what is wrong with them. */
  readArguments(given: Record<string, unknown>): { arguments: Record<string, unknown> } | { issues: string };
  /** Ask the guard, which refuses the start by throwing. */
  guard(scope: StartScope, ctx: InvokeContext): Promise<void>;
  /** The names of its own tools, when its providers were listed or declare them. */
  knownToolNames(): ReadonlySet<string> | undefined;
  /** Its own providers' tools; what fails is a provider. */
  listTools(): Promise<ListedProvider[]>;
  /** The tools listed, held to what its author wrote of them. */
  assembleTools(listed: readonly ListedProvider[]): AssembledTools;
  firstMessage(scope: StartScope): string;
  /** The check of one run's answer, absent without `structuredOutput`. */
  answerCheck(): AnswerCheck | undefined;
  /** Its answer, the text or the typed value, as the calling model reads it;
   *  absent where nothing maps it. */
  mappedAnswer(answer: unknown): MessageContent | undefined;
  /** The calls its own `textTools` read from a reply. */
  textCallsOf(reply: string): TextCall[];
}

/** The subagent an entry lists. */
export function subagentOf(entry: SubagentEntry, path: string, label: string): AiSubagentInstance {
  const instance = entry.subagent as Partial<AiSubagentInstance> | null | undefined;
  if (typeof instance?.subagentSettings !== "function") {
    throw new InvokeError(
      "ERR_INVALID_REFERENCE",
      `${label}: '${path}.subagent' is not a live Ai.Subagent instance — check that Phase 5 injection ran.`,
    );
  }
  return instance as AiSubagentInstance;
}

/** The settings of the subagent an entry lists. */
export function settingsOf(entry: SubagentEntry, path: string, label: string): SubagentSettings {
  return subagentOf(entry, path, label).subagentSettings();
}

/** Whether a subagent brings tools of its own. */
export function ownsTools({ toolProviders }: SubagentSettings): boolean {
  return (toolProviders ?? []).length > 0;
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
