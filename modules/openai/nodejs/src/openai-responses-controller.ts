import { randomUUID } from "node:crypto";
import {
  answeredCallId,
  contentToText,
  isMediaPart,
  isTextPart,
  type ContentPart,
  type MessageContent,
} from "@telorun/ai";
import {
  acceptedOf,
  modelResponseInvalid,
  modelUnavailable,
  requireAccepted,
  type AcceptedContent,
} from "@telorun/ai";
import type {
  AiModelInstance,
  AiModelStreamInstance,
  CompletionResult,
  FinishReason,
  Message,
  ModelInvokeInput,
  ModelStreamResult,
  StreamPart,
  ToolCall,
  ToolDefinition,
  Usage,
} from "@telorun/ai";
import type {
  ControllerContext,
  InvokeContext,
  ResourceContext,
  ResourceInstance,
} from "@telorun/sdk";
import { Stream } from "@telorun/sdk";
import { mergeOptions, toOpenAiParams, toResponsesTextFormat } from "./openai-params.js";
import {
  isRecord,
  numberLeaf,
  objectList,
  objectMember,
  textLeaf,
  type Members,
} from "./openai-answer-shape.js";
import {
  readingParts,
  building,
  callLabel,
  callOpenAi,
  openOpenAiStream,
  reading,
  type HttpRequestInstance,
} from "./openai-endpoint.js";
import { reportedFailure, type VendorError } from "./openai-failure.js";
import { parseFrame, parseSseData } from "./openai-sse.js";
import {
  carriedTurns,
  providerStateAfter,
  textOfItems,
  type CarriedResponsesTurn,
  type ResponsesProviderState,
} from "./responses-provider-state.js";
import {
  contentUnsupported,
  dataUrl,
  namedFileData,
  OUTPUT_ONLY,
  remoteUrl,
  toolArguments,
} from "./openai-message-parts.js";

/**
 * OpenAI's `/v1/responses` surface, for the Ai.Model and Ai.ModelStream
 * abstracts.
 *
 * A SEPARATE KIND from the chat-completions provider rather than a dialect flag
 * on it. The two share a vendor and almost nothing else: `input` items against
 * `messages`, `instructions` against a system role, flat tools against nested
 * ones, an `output` array against `choices`, named `response.*` events against
 * `[DONE]`-terminated chunks, and a `providerState` that means an opaque
 * run's carried turns here and nothing at all there. Under one kind every one of
 * those fields would read differently depending on a sibling scalar — and
 * reasoning, which `/chat/completions` refuses outright alongside function
 * tools, would be a field that is sometimes a hard 400.
 *
 * That refusal is why this exists: a reasoning model called with tools has to
 * come through here.
 */

interface ResponsesResource {
  metadata: { name: string; module?: string };
  model: string;
  /** Injected by Phase 5 — the account's base URL and credential live on its
   *  client, so this module holds no key. */
  request: HttpRequestInstance;
  reasoning?: { effort?: string; summary?: string };
  accepts?: AcceptedContent;
  options?: Record<string, unknown>;
}

// --- Responses wire shapes ---

/**
 * One item of an answer's output, read member by member, as untrusted.
 *
 * Kept WHOLE rather than narrowed to what is read: a reasoning item is replayed
 * VERBATIM, so `encrypted_content` and anything else the endpoint puts on it
 * has to survive a round trip.
 */
type ResponsesItem = Members;

/** The two breakdowns are carried only when the endpoint reports them: absent
 *  means "not said", which is not zero. */
function mapUsage(reported: unknown): Usage {
  const usage = isRecord(reported) ? reported : {};
  const details = (member: string): Members =>
    isRecord(usage[member]) ? (usage[member] as Members) : {};
  const cached = numberLeaf(details("input_tokens_details").cached_tokens);
  const reasoning = numberLeaf(details("output_tokens_details").reasoning_tokens);
  return {
    promptTokens: numberLeaf(usage.input_tokens) ?? 0,
    completionTokens: numberLeaf(usage.output_tokens) ?? 0,
    totalTokens: numberLeaf(usage.total_tokens) ?? 0,
    ...(cached === undefined ? {} : { cachedPromptTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
  };
}

/**
 * Why the turn ended.
 *
 * `/v1/responses` reports no `finish_reason`: it reports a run STATUS plus, when
 * that status is `incomplete`, a reason for the truncation. A cut-off reply says
 * so whatever it holds; otherwise a turn that asked for tools ended because it
 * asked for tools, which is derived from the output itself.
 */
function mapFinishReason(body: Members | undefined, askedForTools: boolean): FinishReason {
  const reason = isRecord(body?.incomplete_details) ? body.incomplete_details.reason : undefined;
  if (reason === "max_output_tokens") return "length";
  if (reason === "content_filter") return "content-filter";
  if (askedForTools) return "tool-calls";
  if (body?.status === "completed") return "stop";
  // `failed` is deliberately absent: `Ai.FinishReason` has no `error` member,
  // because a failure REJECTS rather than being reported as a reason for the
  // answer. A failed run is raised by the caller of this function.
  return body?.status === undefined ? "stop" : "other";
}

// --- Request translation ---

type InputItem = Record<string, unknown>;

const TAKES_REFERENCE = "This endpoint takes an image or a file as bytes or by an http(s) URL.";
const TAKES_MEDIA = "This endpoint takes text, images and files.";

/**
 * One content part as a responses `input_*` part, or the refusal of one this
 * dialect cannot carry: an image or a file goes by bytes or by URL, and audio,
 * video and every part a model produces not at all. Refused rather than
 * dropped — dropping it would send a request quietly missing part of the
 * message.
 */
function translatePart(part: ContentPart, label: string, accepts: AcceptedContent): InputItem {
  requireAccepted(accepts, part, label);
  switch (part.type) {
    case "text":
      return { type: "input_text", text: part.text };
    case "image":
      return {
        type: "input_image",
        image_url: part.uri === undefined ? dataUrl(part) : remoteUrl(part, label, TAKES_REFERENCE),
      };
    case "file":
      return part.uri === undefined
        ? { type: "input_file", ...namedFileData(part, label) }
        : { type: "input_file", file_url: remoteUrl(part, label, TAKES_REFERENCE) };
    case "audio":
    case "video":
      throw contentUnsupported(label, part, TAKES_MEDIA);
    default:
      throw contentUnsupported(label, part, OUTPUT_ONLY);
  }
}

/** Translate a caller's message content into responses `input_*` parts. */
function translateContent(
  content: MessageContent,
  label: string,
  accepts: AcceptedContent,
): InputItem[] {
  if (typeof content === "string") return [{ type: "input_text", text: content }];
  return content.map((part) => translatePart(part, label, accepts));
}

/**
 * What a tool returned, as its `function_call_output`'s `output`. Text alone is
 * a string. Media rides the output itself: the tool's text and media parts in
 * the order it returned them, each translated as a user message's would be —
 * so a media part a user message is refused, a tool result is refused the same
 * way. A part a model produces is left out, not refused.
 */
function toolOutput(
  content: MessageContent,
  label: string,
  accepts: AcceptedContent,
): string | InputItem[] {
  if (typeof content === "string" || !content.some(isMediaPart)) return contentToText(content);
  return content
    .filter((part) => isTextPart(part) || isMediaPart(part))
    .map((part) => translatePart(part, label, accepts));
}

interface TranslatedInput {
  input: InputItem[];
  instructions?: string;
}

/**
 * Messages → `input` items, with the system turns hoisted to `instructions`.
 *
 * A carried turn's items stand in place of the message they are, in their own
 * order, each call's arguments read from the message; every other assistant
 * message is rebuilt from the contract.
 */
function translateMessages(
  messages: Message[],
  carried: ReadonlyMap<number, CarriedResponsesTurn>,
  label: string,
  accepts: AcceptedContent,
): TranslatedInput {
  const input: InputItem[] = [];
  const instructions: string[] = [];

  for (const [index, m] of messages.entries()) {
    if (m.role === "system") {
      instructions.push(contentToText(m.content));
      continue;
    }
    if (m.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: answeredCallId(m, index, label),
        output: toolOutput(m.content, label, accepts),
      });
      continue;
    }
    if (m.role === "assistant") {
      const turn = carried.get(index);
      if (turn) {
        const written = new Map(
          (m.toolCalls ?? []).map((call) => [call.id, JSON.stringify(call.arguments ?? {})]),
        );
        input.push(
          ...turn.items.map((item) =>
            item.type === "function_call"
              ? { ...item, arguments: written.get(item.call_id as string) }
              : item,
          ),
        );
        continue;
      }
      const text = contentToText(m.content);
      if (text) input.push({ role: "assistant", content: [{ type: "output_text", text }] });
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const call of m.toolCalls) {
          input.push({
            type: "function_call",
            // The contract's ToolCall.id IS the endpoint's `call_id` — the value a
            // `function_call_output` keys on. The item's own `id` is a different
            // value and correlates nothing a caller can see.
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(call.arguments ?? {}),
          });
        }
      }
      continue;
    }
    input.push({ role: m.role, content: translateContent(m.content, label, accepts) });
  }

  return {
    input,
    ...(instructions.length > 0 ? { instructions: instructions.join("\n\n") } : {}),
  };
}

/** Tools are FLAT here — `{type, name, description, parameters}` — where the chat
 *  dialect nests them under `function`. */
function buildTools(defs: ToolDefinition[] | undefined): unknown[] | undefined {
  if (!defs || defs.length === 0) return undefined;
  return defs.map((d) => ({
    type: "function",
    name: d.name,
    ...(d.description ? { description: d.description } : {}),
    parameters: d.parameters,
  }));
}

function toolCallOf(item: ResponsesItem): ToolCall {
  return {
    // One the endpoint never gave is minted, so the result that answers it has an id.
    id: textLeaf(item.call_id) || textLeaf(item.id) || `call_${randomUUID()}`,
    name: textLeaf(item.name) ?? "",
    ...toolArguments(item.arguments),
  };
}

/** One call's request, and the state its answer leaves for the next one. */
interface ResponsesRequest {
  body: Record<string, unknown>;
  stateAfter(answer: ResponsesItem[]): ResponsesProviderState | undefined;
}

/** The text a reasoning item exposes. Empty unless a `summary` was asked for —
 *  the reasoning itself is encrypted and only ever replayed. */
function reasoningText(item: ResponsesItem, label: string): string {
  return (objectList(item.summary, "output[].summary", label) ?? [])
    .map((s) => textLeaf(s.text) ?? "")
    .filter((t) => t !== "")
    .join("\n");
}

/** What the two kinds share: the endpoint, the request translation, the reading
 *  of a completed item, and the snapshot. */
abstract class ResponsesBase {
  constructor(protected readonly resource: ResponsesResource) {}

  /** No redaction needed: the key is the client's, and a credential's own
   *  output is marked `x-telo-sensitive`. */
  snapshot(): Record<string, unknown> {
    return {
      model: this.resource.model,
      accepts: acceptedOf(this.resource),
      ...(this.resource.reasoning ? { reasoning: this.resource.reasoning } : {}),
      ...(this.resource.options ? { options: this.resource.options } : {}),
    };
  }

  /** `text` is a real responses-API object carrying `verbosity` beside `format`,
   *  and the options bag can set it. Merged rather than replaced: overwriting it
   *  would drop a sibling the author declared, with no error. */
  private textBlock(
    params: Record<string, unknown>,
    responseFormat: ModelInvokeInput["responseFormat"],
  ): Record<string, unknown> | undefined {
    const existing = (params.text ?? undefined) as Record<string, unknown> | undefined;
    if (!responseFormat) return existing;
    return { ...(existing ?? {}), format: toResponsesTextFormat(responseFormat) };
  }

  protected buildRequest(input: ModelInvokeInput, stream: boolean): ResponsesRequest {
    const carried = carriedTurns(input.providerState, this.resource, input.messages);
    const translated = translateMessages(
      input.messages,
      carried,
      `OpenAI responses "${this.resource.metadata.name}"`,
      acceptedOf(this.resource),
    );
    const tools = buildTools(input.tools);
    const params = toOpenAiParams(mergeOptions(this.resource.options, input.options));
    const text = this.textBlock(params, input.responseFormat);
    const body = {
      model: this.resource.model,
      ...translated,
      ...(tools ? { tools } : {}),
      ...(this.resource.reasoning ? { reasoning: this.resource.reasoning } : {}),
      ...params,
      // After the options, so the call's own choice is what is sent.
      ...(tools && input.toolChoice ? { tool_choice: input.toolChoice } : {}),
      ...(text ? { text } : {}),
      ...(stream ? { stream: true } : {}),
    };
    return {
      body,
      stateAfter: (answer) => providerStateAfter(answer, carried, input.messages, this.resource),
    };
  }
}

class ResponsesModelInstance extends ResponsesBase implements ResourceInstance, AiModelInstance {
  async invoke(input: ModelInvokeInput, ctx?: InvokeContext): Promise<CompletionResult> {
    const operation = callLabel("OpenAI responses", this.resource.metadata.name);
    const { body, stateAfter } = building(operation, ctx, () => this.buildRequest(input, false));
    // A run the endpoint answered 200 for and then reported as FAILED raises at
    // the boundary when it carries an error object, classified by what the
    // error names. One that says only `failed` gives nothing to classify.
    const data = await callOpenAi(
      this.resource.request,
      this.resource.metadata.name,
      "OpenAI responses",
      { path: "/responses", body },
      ctx,
    );
    return reading(operation, ctx, () => this.read(data, operation, stateAfter));
  }

  private read(
    data: Members,
    operation: string,
    stateAfter: ResponsesRequest["stateAfter"],
  ): CompletionResult {
    if (data.status === "failed") {
      throw modelUnavailable(`${operation}: the run failed. The endpoint gave no reason.`);
    }
    // An answer with no output list is not an empty answer.
    const output = objectList(data.output, "output", operation);
    if (!output) {
      throw modelResponseInvalid(`${operation}: the endpoint's answer carries no 'output' list.`);
    }

    const content: ContentPart[] = [];
    const toolCalls: ToolCall[] = [];
    const items: ResponsesItem[] = [];
    let text = "";

    for (const item of output) {
      if (item.type === "message") {
        for (const part of objectList(item.content, "output[].content", operation) ?? []) {
          const said = textLeaf(part.text);
          const refused = textLeaf(part.refusal);
          if (part.type === "output_text" && said) {
            content.push({ type: "text", text: said });
            text += said;
          } else if (part.type === "refusal" && refused) {
            content.push({ type: "refusal", text: refused });
          }
        }
      } else if (item.type === "function_call") {
        const toolCall = toolCallOf(item);
        toolCalls.push(toolCall);
        items.push({ ...item, call_id: toolCall.id });
        continue;
      } else if (item.type === "reasoning") {
        const summary = reasoningText(item, operation);
        if (summary) content.push({ type: "reasoning", text: summary });
      }
      items.push(item);
    }

    const state = stateAfter(items);
    return {
      content,
      text,
      usage: mapUsage(data.usage),
      finishReason: mapFinishReason(data, toolCalls.length > 0),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(state ? { providerState: state } : {}),
    };
  }
}

class ResponsesModelStreamInstance
  extends ResponsesBase
  implements ResourceInstance, AiModelStreamInstance
{
  async invoke(input: ModelInvokeInput, ctx?: InvokeContext): Promise<ModelStreamResult> {
    // Built here rather than when the stream is first read: a part this dialect
    // cannot carry fails the CALL, and only the endpoint's own failures reject
    // the iteration.
    const operation = callLabel("OpenAI responses stream", this.resource.metadata.name);
    const request = building(operation, ctx, () => this.buildRequest(input, true));
    return { output: new Stream(this.parts(request, operation, ctx)) };
  }

  private async *parts(
    { body: requestBody, stateAfter }: ResponsesRequest,
    operation: string,
    ctx?: InvokeContext,
  ): AsyncIterable<StreamPart> {
    // A refused request FAILS — the status is judged at the endpoint boundary,
    // which reads the vendor's own error out of the body. Parts already emitted
    // still reach the consumer when a failure comes later.
    const body = await openOpenAiStream(
      this.resource.request,
      this.resource.metadata.name,
      "OpenAI responses stream",
      { path: "/responses", body: requestBody },
      ctx,
    );
    yield* readingParts(operation, ctx, this.read(body, operation, stateAfter, ctx));
  }

  private async *read(
    body: AsyncIterable<Uint8Array>,
    operation: string,
    stateAfter: ResponsesRequest["stateAfter"],
    ctx?: InvokeContext,
  ): AsyncGenerator<StreamPart> {
    let usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let completed: Members | undefined;
    let sawTerminal = false;
    let sawToolCall = false;
    // The finished output items, in the order the answer holds them.
    const items: ResponsesItem[] = [];
    // The text reported so far, which a carried turn must hold whole.
    let text = "";
    // Function calls being written, by ITEM. An argument delta names only its
    // item, so the call id and the tool name it is reported under are learned
    // from the item's `added` event; until both are known its text is held.
    const streaming = new Map<string, StreamedCall>();

    for await (const data of parseSseData(body, operation, ctx)) {
      // The responses stream ends after `response.completed` rather than with a
      // sentinel; the chat dialect's `[DONE]` is tolerated so a gateway that
      // appends one is not read as a frame.
      if (data === "[DONE]") break;
      // The vocabulary is named events rather than positional deltas. An
      // argument delta names the function-call ITEM it belongs to — the item's
      // own id, not the call id a tool result answers.
      const event = parseFrame(data, operation);
      const delta = textLeaf(event.delta);
      switch (event.type) {
        case "response.output_text.delta":
          if (delta) {
            text += delta;
            yield { type: "text-delta", delta };
          }
          break;
        case "response.reasoning_summary_text.delta":
          if (delta) yield { type: "reasoning-delta", delta };
          break;
        case "response.output_item.added": {
          const item = objectMember(event.item, "item", operation);
          const key = itemKey(event);
          if (item?.type === "function_call" && key !== undefined) {
            streaming.set(key, {
              id: textLeaf(item.call_id) ?? "",
              name: textLeaf(item.name) ?? "",
              args: "",
              held: "",
              item,
            });
          }
          break;
        }
        case "response.function_call_arguments.delta": {
          const key = itemKey(event);
          if (!delta || key === undefined) break;
          const call = streaming.get(key) ?? { id: "", name: "", args: "", held: "" };
          streaming.set(key, call);
          call.args += delta;
          call.held += delta;
          if (call.id && call.name) yield* releaseHeld(call);
          break;
        }
        case "response.output_item.done": {
          const item = objectMember(event.item, "item", operation);
          if (!item) break;
          if (item.type === "function_call") {
            sawToolCall = true;
            const toolCall = toolCallOf(item);
            const key = itemKey(event);
            const call = (key === undefined ? undefined : streaming.get(key)) ?? {
              id: "",
              name: "",
              args: "",
              held: "",
            };
            // The id its deltas already went out under is the call's id. One the
            // endpoint never gave is minted here — unique across the model calls
            // of a run — and whatever is still held goes out under it first.
            toolCall.id = call.id || toolCall.id || `call_${randomUUID()}`;
            call.id = toolCall.id;
            call.name ||= toolCall.name;
            yield* releaseHeld(call);
            if (key !== undefined) streaming.delete(key);
            yield { type: "tool-call", toolCall };
            items.push({ ...item, call_id: toolCall.id });
          } else {
            items.push(item);
          }
          break;
        }
        case "response.completed":
        case "response.incomplete":
          completed = objectMember(event.response, "response", operation);
          sawTerminal = true;
          usage = mapUsage(completed?.usage);
          break;
        case "error":
        case "response.failed":
          // A stream FAILS BY REJECTING. An error part would have to be
          // remembered by every drainer, and one that forgets truncates
          // silently; a thrown error also reaches `catches:` and a throws union.
          throw reportedFailure(operation, "the endpoint failed mid-stream", streamFailure(event));
        default:
          // The vocabulary is open and grows: lifecycle frames
          // (`response.created`, `.in_progress`, `.content_part.*`, the `.done`
          // twin of every delta) carry nothing
          // this contract reports, and an unknown frame is not an error.
          break;
      }
    }

    // The bytes ran out with no terminal event — a cut connection, a proxy that
    // closed, a truncated body. Reporting `finish` here would render an
    // interrupted answer as a clean stop with zero usage, which is the one thing
    // a consumer cannot detect for itself.
    if (!sawTerminal) {
      throw modelResponseInvalid(
        `${operation}: the stream ended without a terminal event, so the answer is incomplete.`,
      );
    }

    // A call the answer was cut off inside has no finished item. It was asked
    // for all the same, so it is reported with what was written of it.
    for (const call of streaming.values()) {
      if (!call.item) continue;
      const toolCall = toolCallOf({ ...call.item, arguments: call.args });
      toolCall.id = call.id || toolCall.id;
      call.id = toolCall.id;
      yield* releaseHeld(call);
      sawToolCall = true;
      yield { type: "tool-call", toolCall };
      items.push({ ...call.item, call_id: toolCall.id });
    }

    // A message that never finished is missing from the items, and replaying the
    // turn without it would lose text the conversation holds.
    const state = textOfItems(items) === text ? stateAfter(items) : undefined;
    if (state) yield { type: "provider-state", providerState: state };
    yield { type: "finish", usage, finishReason: mapFinishReason(completed, sawToolCall) };
  }
}

/** One streamed function call being written. */
interface StreamedCall {
  /** The call id its deltas are reported under; empty until the endpoint names it. */
  id: string;
  name: string;
  /** Every argument fragment so far, joined. */
  args: string;
  /** The part of `args` not yet reported as a delta. */
  held: string;
  /** The item as it was announced, when it was. */
  item?: ResponsesItem;
}

/** Which output item an event concerns: its id, or — from an endpoint that
 *  gives items none — its position in the output. */
function itemKey(event: Members): string | undefined {
  const id = textLeaf(event.item_id) ?? (isRecord(event.item) ? textLeaf(event.item.id) : undefined);
  if (id) return id;
  const position = numberLeaf(event.output_index);
  return position === undefined ? undefined : `#${position}`;
}

/** Report the argument text a call is holding, under the id it now has. */
function* releaseHeld(call: StreamedCall): Generator<StreamPart> {
  if (call.held === "") return;
  const delta = call.held;
  call.held = "";
  yield { type: "tool-call-delta", toolCallId: call.id, toolName: call.name, delta };
}

/** The error a mid-stream failure reports. A bare `error` frame carries it at the
 *  top level or under `error`; `response.failed` nests it under the run it is
 *  reporting on. */
function streamFailure(event: Members): VendorError {
  const reported = event.error ?? (isRecord(event.response) ? event.response.error : undefined);
  const error = isRecord(reported) ? reported : {};
  const code = textLeaf(error.code) ?? textLeaf(event.code);
  const type = textLeaf(error.type);
  const message = textLeaf(error.message) ?? textLeaf(event.message);
  return {
    ...(code === undefined ? {} : { code }),
    ...(type === undefined ? {} : { type }),
    ...(message === undefined ? {} : { message }),
  };
}

export function register(_ctx: ControllerContext): void {}

export async function create(
  resource: ResponsesResource,
  _ctx: ResourceContext,
): Promise<ResponsesModelInstance> {
  return new ResponsesModelInstance(resource);
}

export async function createStream(
  resource: ResponsesResource,
  _ctx: ResourceContext,
): Promise<ResponsesModelStreamInstance> {
  return new ResponsesModelStreamInstance(resource);
}
