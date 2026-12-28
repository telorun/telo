import { CANCEL_TASK } from "./background-tasks.js";
import { RUN_SUBAGENT } from "./subagent-config.js";
import { grantText, type Grant } from "./subagent-tools.js";
import type { CompletionResult, ToolDefinition } from "./types.js";

/**
 * The `run_subagent` tool as text: its definition, how a call to it is read, and
 * what the calling model is told. Nothing here starts anything.
 */

const DESCRIPTION =
  "Hand a self-contained part of your task to a subagent, never the whole of it. " +
  "It sees nothing of this conversation and answers with one text. It cannot ask a person for approval. " +
  "Start several in one reply to run them side by side.";

/** What closes every subagent's system prompt. */
export const SUBAGENT_NOTE =
  "You are a subagent. Your task is the message below; your reply goes to the agent that started you, not to a person. " +
  "Call only the tools you are given, even if the instructions above name others. You cannot ask a person for approval.";

/** Why a gated call nobody can decide is denied, after `Reason: `. */
export const APPROVAL_UNAVAILABLE =
  "it needs a person's approval, which a subagent cannot ask for. " +
  "Go on without it, and say in your answer that this call did not run and what it should have contained.";

const MAY_HAVE_TAKEN_EFFECT =
  "Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.";

/** One subagent a run may start: a named one, or the general one. */
export interface Startable {
  /** What its author says it is for; absent on the general one. */
  description?: string;
  grant: Grant;
}

/** What a run may start. */
export interface Offer {
  /** The names the run holds, `run_subagent` included. */
  caller: string[];
  types: Map<string, Startable>;
  general: Startable;
  /** Whether a subagent of this run could itself start subagents. */
  nests: boolean;
  /** Whether `cancel_task` may stand in `tools`, changing nothing. */
  cancelsTasks: boolean;
}

/** The tool as the run's model is given it. */
export function runSubagentDefinition({ caller, types, general, nests }: Offer): ToolDefinition {
  const tools = (startable: Startable) => `(Tools: ${grantText(startable.grant, caller)})`;
  const listed = [...types].map(
    ([name, type]) => `- ${name}: ${type.description!.trim().replace(/\s*\n\s*/g, " ")} ${tools(type)}`,
  );
  return {
    name: RUN_SUBAGENT,
    description: DESCRIPTION,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["description", "prompt"],
      properties: {
        description: { type: "string", description: "A label of a few words for the task, shown to people." },
        prompt: { type: "string", description: "The whole task, with everything the subagent needs to know." },
        ...(types.size === 0
          ? {}
          : {
              subagent_type: {
                type: "string",
                enum: [...types.keys()],
                description: `The type of subagent to start:\n${listed.join("\n")}\nLeave out for a general subagent. ${tools(general)}`,
              },
            }),
        tools: {
          type: "array",
          items: { type: "string" },
          description:
            "Names of the tools it may use, from your own. Leave out to give it every tool it can have." +
            (nests ? ` Without ${RUN_SUBAGENT} in the list it cannot start subagents of its own.` : ""),
        },
      },
    },
  };
}

/** What a call asks for, or why it starts nothing. */
export type SubagentRequest =
  | { prompt: string; /** Absent for a general subagent. */ type?: string; names: Set<string> }
  | { refusal: string };

/** Read a call's arguments against what the run may start. An argument the tool
 *  does not take is ignored. */
export function readRequest(args: Record<string, unknown>, offer: Offer): SubagentRequest {
  const { prompt, subagent_type: type, tools } = args;
  if (typeof prompt !== "string" || prompt.trim() === "") return { refusal: "'prompt' is missing or blank." };
  if (type !== undefined && offer.types.size === 0) {
    return { refusal: "This run has no named subagents: leave 'subagent_type' out." };
  }
  if (type !== undefined && !(typeof type === "string" && offer.types.has(type))) {
    const asked = typeof type === "string" ? type : JSON.stringify(type);
    return {
      refusal: `no subagent type "${asked}". Types: ${[...offer.types.keys()].join(", ")}. Leave 'subagent_type' out for a general subagent.`,
    };
  }
  const named = type === undefined ? {} : { type: type as string };
  const granted = (type === undefined ? offer.general : offer.types.get(type as string)!).grant.names;
  if (tools === undefined) return { prompt, ...named, names: new Set(granted) };
  const valid = `Tools this subagent may use: ${granted.join(", ") || "none"}.`;
  if (!Array.isArray(tools) || !tools.every((name) => typeof name === "string")) {
    return { refusal: `'tools' must be a list of tool names. ${valid}` };
  }
  const chosen = offer.cancelsTasks ? tools.filter((name) => name !== CANCEL_TASK) : tools;
  const unknown = chosen.find((name) => !granted.includes(name));
  if (unknown !== undefined) return { refusal: `no tool "${unknown}". ${valid}` };
  return { prompt, ...named, names: new Set(chosen) };
}

/** What a start past the run's count is told. */
export function pastMaxPerRun(started: number): string {
  return `this run already started ${started} subagent${started === 1 ? "" : "s"}. Do the rest of the work yourself.`;
}

/** What the calling model reads of a subagent that failed after it started. */
export function subagentFailure(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const message = err instanceof Error ? err.message : String(err);
  return (
    `Error: The subagent failed before it answered. ${MAY_HAVE_TAKEN_EFFECT}\n` +
    (typeof code === "string" ? `${code}: ${message}` : message)
  );
}

/**
 * A subagent's reply as its caller reads it: `opening` says why it is not whole,
 * or that there is none, and is never cut; `text` is what the subagent wrote.
 */
export function subagentAnswer(
  { text, finishReason }: Pick<CompletionResult, "text" | "finishReason">,
  /** The step limit, when the run reached it. */
  reached: number | undefined,
): { opening: string; text: string } {
  if (text.trim() === "") return { opening: `The subagent wrote no answer. ${MAY_HAVE_TAKEN_EFFECT}`, text: "" };
  const reasons = [
    ...(reached === undefined
      ? []
      : [`The subagent reached its limit of ${reached} step${reached === 1 ? "" : "s"} before it was done.`]),
    ...(finishReason === "length" || finishReason === "content-filter"
      ? ["The subagent's answer is incomplete."]
      : []),
  ];
  return { opening: reasons.length === 0 ? "" : `${reasons.join(" ")} What it has:\n\n`, text };
}
