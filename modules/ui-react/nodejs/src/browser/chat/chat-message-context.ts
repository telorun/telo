import { valueOf, type Binding } from "../delegated.js";
import { issuePlace, type Issue } from "../problem-details.js";
import type { Roots } from "../scope.js";
import type { ChatFailure } from "./chat-protocol.js";

/** What a message is sent with beside its text, by property. */
export type MessageContext = Record<string, unknown>;

const POINTER = "/body/messageContext";

/** The context each endpoint last refused, by `basePath`, for as long as the application is loaded. */
const refusals = new WeakMap<object, Map<string, string>>();

/** A value as text with members in name order, so equal contexts read alike. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, member) =>
    member !== null && typeof member === "object" && !Array.isArray(member) ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : 1))) : member,
  );

/**
 * The context a message sent now carries: each binding over the page's roots, one holding nothing left out. None when
 * no property is left, or when it is what `application`'s endpoint at `basePath` last refused.
 */
export function messageContextOf(application: object, basePath: string, bindings: Record<string, Binding> | null, roots: Roots): MessageContext | undefined {
  const members = Object.entries(bindings ?? {}).flatMap(([name, binding]) => {
    const value = valueOf(binding, roots);
    return value === undefined ? [] : [[name, value] as const];
  });
  if (members.length === 0) return undefined;
  const context: MessageContext = Object.fromEntries(members);
  return refusals.get(application)?.get(basePath) === canonical(context) ? undefined : context;
}

/** The pointer names the property itself, a missing or an undeclared one included. */
const refusedProperty = (issue: Issue): string => `${issuePlace(issue).path.slice(1).join(".") || "the whole context"} (${issue.keyword})`;

/**
 * Whether a refusal is of the message context alone, which the person typing cannot fix: the context is then
 * remembered as refused, and the properties at fault are reported.
 */
export function contextRefused(application: object, basePath: string, context: MessageContext, failure: ChatFailure, report: (message: string) => void): boolean {
  const { status, issues } = failure;
  if (status !== 400 || issues.length === 0 || !issues.every((issue) => issue.pointer === POINTER || issue.pointer.startsWith(`${POINTER}/`))) return false;
  const endpoints = refusals.get(application) ?? new Map<string, string>();
  refusals.set(application, endpoints.set(basePath, canonical(context)));
  report(`The endpoint at '${basePath}' refused this page's message context, so the message is sent without it: ${issues.map(refusedProperty).join(", ")}.`);
  return true;
}
