import { chartReads, type ChartNodeSpec } from "./chart/chart-spec.js";
import { createContext } from "react";
import type { Size } from "../contract/ui-react-controls.js";
import { addressReads, changeKey, resolveRefresh, resolveRequest, type AddressWire, type Refresh } from "./address-wire.js";
import { readsRoot, type Binding } from "./delegated.js";
import { multipartBody } from "./multipart-body.js";
import { documentRoots, extendRoots, type Roots } from "./scope.js";
import { destinationReads, openDestination, resolveDestination, type DestinationContext, type DestinationWire } from "./destination.js";
import type { Host } from "./host.js";
import type { Field, Group } from "./record-fields.js";
import { underMount } from "./renderer-context.js";
import { errorSpec, notSentError, requestErrorOf, unansweredError, REQUEST_ERROR_SCHEMA, type RequestError } from "./ui-error.js";
import { validate, type JsonSchema } from "./validation.js";
import { findingText, type Say, type WireText } from "./texts.js";
import type { ToastWire } from "./toasts.js";
import { WriteOrder } from "./write-order.js";

type Node = { type: string } & Record<string, any>;

export type RequestMethod = "POST" | "PUT" | "PATCH" | "DELETE";

/** A declared write as a renderer receives it: the same for every call of it on the page. */
export interface MutationSpec {
  /** The declaration's identity, which tells one toast's call from another's. */
  id: string;
  /** The record the inputs make, which every request is judged against. */
  schema: JsonSchema;
  /** What a success's body is held to; absent when no answer is declared. */
  answer?: JsonSchema;
  method: RequestMethod;
  url: AddressWire;
  /** The input properties the url reads whole, which the body leaves out. */
  consumed: string[];
  /** The request targets announced after a success. */
  invalidates: AddressWire[];
  /** How the body is encoded: JSON, `multipart/form-data` where the input holds a file, none for a `DELETE`. Absent from a document served before it was computed, which is JSON. */
  contentType?: "application/json" | "multipart/form-data" | null;
}

/** What a call asks before it runs: the shape of the entries and the fields entering them. */
export interface PromptSpec {
  /** The prompt's own step; null where the press's holder decides. */
  size: Size | null;
  schema: JsonSchema;
  fields: Field[];
  groups: Group[];
}

/** What follows an answer: a destination, a toast, or closing the surface the call ran in. */
export type EffectSpec = DestinationWire | ToastWire | { type: "close" };

/** Whether an effect reads the named root: a destination's address, or a toast's text, link and call inputs. */
export function effectReads(effect: EffectSpec, root: string): boolean {
  if (effect.type === "close") return false;
  if (effect.type !== "toast") return destinationReads(effect, root);
  const reads = (binding: unknown) => readsRoot(binding as Binding | null, root);
  const textReadsRoot = (text: unknown) => Object.values((text as { values?: Record<string, unknown> }).values ?? {}).some(reads);
  return (
    textReadsRoot(effect.text) ||
    (effect.link !== undefined && (destinationReads(effect.link.to, root) || textReadsRoot(effect.link.label))) ||
    (effect.call !== undefined && (Object.values(effect.call.inputs).some(reads) || textReadsRoot(effect.call.label)))
  );
}

/** One rule of an enablement: a delegated boolean and the reason shown while it does not hold. */
export interface EnablementRule {
  condition: Binding;
  message: WireText;
}

/** What a call is, wherever it is held: a row's, an annotation's, a `button` node's or a layout's move. */
export interface MutationCallSpec {
  mutation: MutationSpec;
  inputs: Record<string, Binding>;
  /** The press's accessible name; a layout's move has none. */
  label?: WireText;
  /** The question asked before it runs. */
  confirm?: WireText;
  /** What its dialog enters before it runs; null when it asks nothing. */
  prompt: PromptSpec | null;
  /** The rules deciding whether it can be pressed, in order; the first that does not hold gives the reason. */
  enabled?: EnablementRule[];
  /** Run in order once the answer arrives. */
  onSuccess: EffectSpec[];
  /** Run in order when the write does not succeed, over `error` and `input`. */
  onFailure: EffectSpec[];
  /** What is drawn of a success; a layout's move draws none. */
  result?: Node;
  failure: Node;
}

/** What a press came to: the answer it drew from, or why it did not succeed.
 *  `input` is the record that was sent. */
export type Outcome =
  | { ok: true; result: Record<string, unknown> | undefined; input: Record<string, unknown>; target: string }
  | { ok: false; error: RequestError; input: Record<string, unknown>; body?: unknown };

/** Whether a property of the input holds a value the body carries: not nothing, null or an empty list. */
const valued = (value: unknown): boolean => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);

/**
 * The mutation contract's request: the method to the target, a `DELETE` with no
 * body, any other with the input's valued properties minus the consumed ones
 * as JSON, or as `multipart/form-data` where the mutation's `contentType` says
 * so. An `ifMatch` given is the request's own; without one the host adds the
 * validator kept for the path. Whatever the mutation answered is returned; no
 * answer at all is thrown.
 */
export async function requestMutation(host: Host, url: string, mutation: MutationSpec, input: Record<string, unknown>, ifMatch?: string): Promise<Response> {
  const condition: Record<string, string> = ifMatch === undefined ? {} : { "if-match": ifMatch };
  if (mutation.method === "DELETE") return host.fetch(url, { method: "DELETE", headers: condition });
  const body = Object.fromEntries(Object.entries(input).filter(([property, value]) => !mutation.consumed.includes(property) && valued(value)));
  if (mutation.contentType === "multipart/form-data") {
    const multipart = multipartBody(body);
    return host.fetch(url, { method: mutation.method, headers: { "content-type": multipart.contentType, ...condition }, body: multipart.body });
  }
  return host.fetch(url, { method: mutation.method, headers: { "content-type": "application/json", ...condition }, body: JSON.stringify(body) });
}

/** Whether a binding reads `result`. */
const readsAnswer = (binding: unknown): boolean => readsRoot((binding as Binding | null | undefined) ?? undefined, "result");

/**
 * Whether a tree drawn over an answer reads `result`. A node a composite
 * provided reads only its own roots, so only the tree's own nodes are read:
 * containers, folded ones included, and their presses, grids, links, menus, values, lists, charts and
 * the conditions on them. The nodes a fragment is answered are not here yet and
 * may read it.
 */
export function readsResult(node: Node | undefined): boolean {
  if (!node) return false;
  if (readsAnswer(node.visible)) return true;
  // A text formatted with values reads what they name.
  if (["text", "heading", "alt"].some((member) => textReads(node[member]))) return true;
  switch (node.type) {
    case "box":
    case "stack":
    case "card":
    case "columns":
    case "collapsible":
      return (
        (node.press != null && (destinationReads(node.press.to, "result") || textReads(node.press.label))) || (node.children as Node[]).some(readsResult)
      );
    case "tabs":
      return (node.tabs as { text: unknown; children: Node[] }[]).some((tab) => textReads(tab.text) || tab.children.some(readsResult));
    case "grid":
      return (node.cells as { content: Node }[]).some((cell) => readsResult(cell.content));
    case "link":
      return destinationReads(node.to, "result");
    case "fragment":
      return true;
    case "chart":
      return textReads(node.title) || textReads(node.description) || chartReads(node as unknown as ChartNodeSpec, "result") || (node.to !== undefined && destinationReads(node.to as DestinationWire, "result"));
    case "menu":
      return (node.items as { to: DestinationWire; text: unknown; visible?: unknown }[]).some(
        (item) => destinationReads(item.to, "result") || textReads(item.text) || readsAnswer(item.visible),
      );
    case "value":
      return readsAnswer(node.value) || destinationReads(node.to, "result");
    case "time":
      return readsAnswer(node.value) || readsAnswer(node.timeZone) || destinationReads(node.to, "result");
    case "markdown":
      return readsAnswer(node.value) || (node.annotations !== undefined && (readsAnswer(node.annotations.rows) || boundReads(node.annotations.action)));
    case "button":
      return boundReads(node.action as MutationCallSpec);
    case "list":
      return (
        readsAnswer(node.rows) ||
        readsAnswer(node.rowStyle?.by) ||
        (node.columns as { header?: unknown; content: Node; visible?: unknown; style?: { by: unknown } }[]).some(
          (column) => readsResult(column.content) || readsAnswer(column.visible) || readsAnswer(column.style?.by) || textReads(column.header),
        ) ||
        ((node.rowActions ?? []) as MutationCallSpec[]).some(boundReads)
      );
    default:
      return false;
  }
}

/** Whether a nested call's inputs or its condition read the enclosing answer. */
const boundReads = (call: MutationCallSpec): boolean =>
  Object.values(call.inputs).some(readsAnswer) || (call.enabled ?? []).some((rule) => readsAnswer(rule.condition) || textReads(rule.message));

/** Whether a text's values read the answer. */
function textReads(text: unknown): boolean {
  const values = (text as { values?: Record<string, unknown> } | undefined)?.values;
  return values !== undefined && Object.values(values).some(readsAnswer);
}

/** What a call reads of the answer, for deciding whether its body is read at all. */
type Reads = Pick<MutationCallSpec, "mutation" | "onSuccess" | "result">;

/** A call, as the runner executes it. */
type Answered = Reads & Pick<MutationCallSpec, "onFailure">;

const readsBody = (call: Reads): boolean =>
  readsResult(call.result) || call.onSuccess.some((effect) => effectReads(effect, "result")) || call.mutation.invalidates.some((each) => addressReads(each, "result"));

/**
 * What a writer keeps of the record its write is made against, as a form does:
 * asked for the write's own `If-Match` as the request starts, and told of the
 * answer before it is announced. `path` is the app-relative path written, its
 * query left out.
 */
export interface WriteBasis {
  /** The `If-Match` of a write of `record`; none leaves it to the validator kept for the path. */
  ifMatch(method: string, path: string | undefined, record: Record<string, unknown>): string | undefined;
  /** `result` is the body where something read it. */
  answered(method: string, path: string | undefined, record: Record<string, unknown>, answer: { status: number | undefined; etag?: string | null; result?: Record<string, unknown> }): void;
}

/** What one request of a mutation came to, and the status it was answered with: none when nothing answered. */
interface RequestAnswer {
  outcome: Outcome;
  /** The status the request was answered with; none when it got no answer, or was never made. */
  status: number | undefined;
  /** The request was never made: the record failed its schema, or the url did not resolve. */
  unsent?: true;
}

/**
 * Send a record to a mutation, its path read under the mount `prefix`, and
 * read what it answered. The record is judged against the mutation's schema
 * first: one it refuses is not sent. A success's body is read only when what
 * follows reads it — the `result` tree, an effect or an invalidation through
 * it — and is then held to the declared answer.
 */
async function requestOutcome(host: Host, prefix: string, call: Reads, input: Record<string, unknown>, say: Say, placed?: Roots, basis?: WriteBasis): Promise<RequestAnswer> {
  const { mutation } = call;
  const findings = validate(mutation.schema, input);
  if (findings.length > 0) {
    return { outcome: { ok: false, error: { code: "ERR_UI_MUTATION_INPUT_INVALID", message: findingText(findings[0], say) }, input }, status: undefined, unsent: true };
  }
  const resolved = resolveRequest(mutation.url, extendRoots(placed ?? documentRoots(undefined, {}), { input }, { input: mutation.schema }), "mutation url");
  if (!resolved.ok) return { outcome: { ok: false, error: { code: resolved.error.code, message: resolved.error.message }, input }, status: undefined, unsent: true };
  const target = resolved.address;
  const path = changeKey(target);
  let response: Response;
  try {
    response = await requestMutation(host, underMount(prefix, target), mutation, input, basis?.ifMatch(mutation.method, path, input));
  } catch (error) {
    return { outcome: { ok: false, error: unansweredError(error, say), input }, status: undefined };
  }
  const told = { status: response.status, etag: response.headers.get("etag") };
  // A refusal is told before its body is read: a 412 has already started the read the next write is made against.
  if (!response.ok) basis?.answered(mutation.method, path, input, told);
  const answer = await readAnswer(response, call, input, target, say);
  if (response.ok) basis?.answered(mutation.method, path, input, { ...told, result: answer.outcome.ok ? answer.outcome.result : undefined });
  return answer;
}

/** What a mutation's answer comes to: its body read only when what follows a success reads it, or for why it did not succeed. */
async function readAnswer(response: Response, call: Reads, input: Record<string, unknown>, target: string, say: Say): Promise<RequestAnswer> {
  const { mutation } = call;
  const { status } = response;
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      // A body that is not JSON: the status alone is the report.
    }
    return { outcome: { ok: false, error: requestErrorOf(status, body, say), input, body }, status };
  }
  // A success with no body (a 204) is a success unless something reads it.
  if (!readsBody(call)) return { outcome: { ok: true, result: undefined, input, target }, status };
  const invalid = (message: string): RequestAnswer => ({ outcome: { ok: false, error: { status, code: "ERR_UI_RESPONSE_INVALID", message }, input }, status });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return invalid(say("answerNotJson"));
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return invalid(say("answerNotObject"));
  const answerFindings = mutation.answer ? validate(mutation.answer, body, [], { formats: false }) : [];
  if (answerFindings.length > 0) return invalid(say("answerNotModel", { detail: findingText(answerFindings[0], say) }));
  return { outcome: { ok: true, result: body as Record<string, unknown>, input, target }, status };
}

/** What a call runs in: the application it is pressed in, and what names it. */
export interface CallEnvironment {
  host: Host;
  /** Mount path with no trailing slash; empty at the root. */
  prefix: string;
  say: Say;
  destinations: Omit<DestinationContext, "address">;
  /** The text of what ran the call: the title of a page it opens that has none. */
  naming: string;
  /** The address of the listing's record the call was made on: the write names it, and an answer announces it. */
  record?: string;
  /** A listing's own path, announced after an answer and not named by the write. */
  also?: readonly string[];
  /** The element a page the success opens is placed against, read when it opens. */
  opener?: () => HTMLElement | null;
  /** Where nothing is pressed (a toast's button), a page it opens is placed against no element. */
  unplaced?: boolean;
  /** Closes the opened surface the call ran in, if it is still open; absent where it ran in none. */
  close?: () => void;
  /** The roots the call is placed under; its effects read them beside `result` / `error` and `input`, which shadow them. */
  placed?: Roots;
  /** Told whether the write succeeded, before its lists run. */
  answered?: (ok: boolean) => void;
}

/**
 * The page shell's side of calls, one per page drawn. It sends every write
 * through the application's write order — a row's, a button's, an
 * annotation's, a move's or a form's alike — and owns what must not follow
 * the component that made a call: what a success does runs here, from the
 * request's answer, so it still happens once the surface the call was
 * pressed in has closed.
 */
export class MutationRunner {
  /** `order` is the application's write order; `close` closes the opened surface the runner's calls are pressed in, if it is still open. */
  constructor(
    readonly order: WriteOrder = new WriteOrder(),
    private readonly close?: () => void,
  ) {}

  /**
   * Send one write of a mutation in its turn and read what it answered: the
   * one entry for anything that writes a mutation, a form's `onSubmit` and
   * `autosave` included. The record is judged and the url resolved first, and
   * neither failure is sent; what the write names is read from `input`, and
   * `take`, where given, supplies the record sent when its turn comes. A write
   * dropped behind one that did not succeed is a failure,
   * `ERR_UI_REQUEST_NOT_SENT`, and its answer is announced by the order. A
   * writer keeping its own validator gives `basis`, keyed by the record sent.
   */
  async send(call: Reads, input: Record<string, unknown>, env: CallEnvironment, take?: () => Record<string, unknown>, basis?: WriteBasis): Promise<Outcome> {
    const { mutation } = call;
    const findings = validate(mutation.schema, input);
    if (findings.length > 0) return { ok: false, error: { code: "ERR_UI_MUTATION_INPUT_INVALID", message: findingText(findings[0], env.say) }, input };
    const placed = env.placed ?? documentRoots(undefined, {});
    const resolved = resolveRequest(mutation.url, extendRoots(placed, { input }, { input: mutation.schema }), "mutation url");
    if (!resolved.ok) return { ok: false, error: { code: resolved.error.code, message: resolved.error.message }, input };
    const invalidates = mutation.invalidates
      .filter((each) => !addressReads(each, "result"))
      .flatMap((each) => resolveRefresh(each, extendRoots(placed, { input }, { input: mutation.schema }), "mutation invalidates") ?? []);
    const written = await this.order.submit({ method: mutation.method, target: resolved.address, invalidates, record: env.record, also: env.also }, async () => {
      const { outcome, status, unsent } = await requestOutcome(env.host, env.prefix, call, take ? take() : input, env.say, env.placed, basis);
      if (unsent) return { unsent: true, value: outcome };
      return { status, value: outcome, announces: outcome.ok ? answerInvalidations(mutation, outcome, placed) : [] };
    });
    return written.sent ? written.value : (written.value ?? { ok: false, error: notSentError(env.say), input });
  }

  /**
   * Run effects in the order written over `roots`, each once the one before
   * has happened; a move the user chose to stay for ends the sequence. An
   * effect whose address does not resolve goes nowhere and the next runs. A
   * toast is posted into the application's toaster over the same roots, and
   * `close` closes the surface the call ran in.
   */
  async follow(effects: readonly EffectSpec[], roots: Roots, env: Pick<CallEnvironment, "destinations" | "naming" | "opener" | "unplaced" | "close">): Promise<void> {
    const close = env.close ?? this.close;
    for (const effect of effects) {
      if (effect.type === "toast") {
        env.destinations.store.toasts.post(effect, roots, close);
        continue;
      }
      if (effect.type === "close") {
        close?.();
        continue;
      }
      const destination = resolveDestination(effect, roots, "effect");
      if (destination === undefined) continue;
      const gone = await openDestination(
        destination.to,
        { ...env.destinations, address: destination.address },
        { naming: env.naming, opener: env.opener?.(), unplaced: env.unplaced },
      );
      if (!gone) return;
    }
  }

  /** What a call's success does beyond being drawn and announced: its effects over `result` and `input`. */
  async succeed(call: Pick<MutationCallSpec, "mutation" | "onSuccess">, outcome: Extract<Outcome, { ok: true }>, env: CallEnvironment): Promise<void> {
    await this.follow(call.onSuccess, extendRoots(env.placed ?? documentRoots(undefined, {}), { result: outcome.result, input: outcome.input }, { input: call.mutation.schema, result: call.mutation.answer }), env);
  }

  /** What a write that did not succeed does: its `onFailure` effects over `error` and `input`. */
  fail(call: Pick<MutationCallSpec, "onFailure" | "mutation">, outcome: Extract<Outcome, { ok: false }>, env: CallEnvironment): Promise<void> {
    return this.follow(call.onFailure, extendRoots(env.placed ?? documentRoots(undefined, {}), { error: outcome.error, input: outcome.input }, { error: REQUEST_ERROR_SCHEMA, input: call.mutation.schema }), env);
  }

  /** Run a call with its record: sent in its turn, then followed by its `onSuccess` or its `onFailure`. */
  async execute(call: Answered, input: Record<string, unknown>, env: CallEnvironment): Promise<Outcome> {
    return this.settle(call, await this.send(call, input, env), env);
  }

  /** A call whose inputs could not be read sends nothing: it fails as an input the mutation refuses, and its `onFailure` runs. */
  refuse(call: Answered, error: RequestError, env: CallEnvironment): Outcome {
    return this.settle(call, { ok: false, error, input: {} }, env);
  }

  private settle(call: Answered, outcome: Outcome, env: CallEnvironment): Outcome {
    env.answered?.(outcome.ok);
    const followed = outcome.ok ? this.succeed(call, outcome, env) : this.fail(call, outcome, env);
    followed.catch((error) => this.report(error, env));
    return outcome;
  }

  /** Follow `effects` where nothing awaits them, a list that could not run reported rather than lost. */
  run(effects: readonly EffectSpec[], roots: Roots, env: Parameters<MutationRunner["follow"]>[2]): void {
    this.follow(effects, roots, env).catch((error) => this.report(error, env));
  }

  /** A list that could not run is shown as a danger toast, which outlasts the place that pressed the call. */
  private report(error: unknown, env: Pick<CallEnvironment, "destinations">): void {
    const failure = errorSpec(error, "ERR_UI_EFFECT_FAILED");
    env.destinations.store.toast({ text: `${failure.code}: ${failure.message}`, tone: "danger" });
  }
}

/** The app-relative path a mutation writes for a record, its query left out; none where its url does not resolve. */
export function writtenPath(mutation: MutationSpec, input: Record<string, unknown>, placed: Roots): string | undefined {
  const resolved = resolveRequest(mutation.url, extendRoots(placed, { input }, { input: mutation.schema }), "mutation url");
  return resolved.ok ? changeKey(resolved.address) : undefined;
}

/** The `invalidates` entries that read `result`, resolved over a success's answer; one that does not resolve is skipped. */
function answerInvalidations(mutation: MutationSpec, outcome: Extract<Outcome, { ok: true }>, placed: Roots): Refresh[] {
  const roots = extendRoots(placed, { result: outcome.result, input: outcome.input }, { input: mutation.schema, result: mutation.answer });
  return mutation.invalidates.filter((each) => addressReads(each, "result")).flatMap((each) => resolveRefresh(each, roots, "mutation invalidates") ?? []);
}

/** The runner of the page being drawn. */
export const MutationRunnerContext = createContext(new MutationRunner());
