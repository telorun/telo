import {
  RuntimeError,
  getRefIdentity,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
} from "@telorun/sdk";

/** Whose conversation it is. A null `issuer` is a value of its own, equal only to null. */
export interface ConversationOwner {
  readonly issuer: string | null;
  readonly subject: string;
}

export function sameOwner(a: ConversationOwner | null, b: ConversationOwner | null): boolean {
  if (a === null || b === null) return a === b;
  return a.issuer === b.issuer && a.subject === b.subject;
}

/** A conversation's header. `title` is null until one is set; `turn` is the
 *  latest admitted turn id, null before the first. */
export interface ConversationHeader {
  readonly id: string;
  /** Null when the conversation has no owner. */
  readonly owner: ConversationOwner | null;
  readonly title: string | null;
  readonly archived: boolean;
  readonly turn: string | null;
  readonly version: number;
  readonly createdAt: CelTimestamp;
  readonly updatedAt: CelTimestamp;
}

export interface Siblings {
  /** 1-based place among the entries sharing a parent, in append order. */
  readonly position: number;
  readonly count: number;
  readonly previous: string | null;
  readonly next: string | null;
}

export interface ApprovalDecision {
  readonly approved: boolean;
  readonly reason?: string;
  readonly decidedAt: CelTimestamp;
  /** The turn that decided. */
  readonly turn: string;
}

export interface ApprovalRecord {
  readonly id: string;
  readonly toolCallId: string;
  readonly requestedAt: CelTimestamp;
  /** Null while pending. */
  readonly decision: ApprovalDecision | null;
}

/** An entry as appended. */
export interface StoredEntry {
  readonly id: string;
  /** Null for a root. */
  readonly parent: string | null;
  /** Append sequence, unique within the conversation. */
  readonly sequence: number;
  /** A root is 1. */
  readonly depth: number;
  readonly turn: string;
  readonly createdAt: CelTimestamp;
  /** An `Ai.Message`. */
  readonly message: unknown;
  readonly siblings: Siblings;
}

export type TaskEndState = "completed" | "failed" | "cancelled";

/** A background task as a store answers it — `AiConversation.Task`. */
export interface TaskRecord {
  readonly id: string;
  readonly conversation: string;
  /** The entry holding the call that started it. */
  readonly entry: string;
  /** The turn that started it. */
  readonly turn: string;
  readonly toolCallId: string;
  readonly name: string;
  readonly state: "running" | TaskEndState;
  /** What the model is told of the end; null while running. */
  readonly content: unknown;
  readonly startedAt: CelTimestamp;
  /** Null while running. */
  readonly endedAt: CelTimestamp | null;
}

/** A subagent's run as the store records it — `AiConversation.SubagentRun`. */
export interface SubagentRun {
  readonly id: string;
  /** The name the subagent is listed under. */
  readonly name: string;
  /** The call that started the run, in the entry it was appended under. */
  readonly toolCallId: string;
  /** The run that made that call; absent when an entry of the transcript holds it. */
  readonly parentId?: string;
}

/** An entry of a run. `parent` is the run's previous entry, `depth` its place in
 *  the run, and it has no sibling. */
export interface SubagentEntryRow extends StoredEntry {
  /** The runs its tool calls started. */
  readonly subagentRuns: readonly SubagentRun[];
}

/** An entry as a branch page reads it: its approvals, tasks and runs folded in. */
export interface EntryRow extends SubagentEntryRow {
  readonly approvals: readonly ApprovalRecord[];
  /** The tasks its tool calls started. */
  readonly tasks: readonly TaskRecord[];
}

export interface CreateTaskRequest {
  readonly id: string;
  readonly conversation: string;
  /** Must be the header's current turn. */
  readonly turn: string;
  readonly entry: string;
  readonly toolCallId: string;
  readonly name: string;
}

export interface SettleTaskRequest {
  readonly id: string;
  readonly state: TaskEndState;
  readonly content: unknown;
  /** Attachments `content` refers to, bound with the settlement: each pending, or already the task's conversation's. */
  readonly attachments: readonly string[];
}

export interface ReadTaskRequest {
  readonly conversation: string;
  readonly id: string;
}

export interface Page<T> {
  readonly rows: readonly T[];
  readonly total: number;
  /** Opaque; null on the last page. */
  readonly next: string | null;
}

export interface CreateRequest {
  readonly id: string;
  readonly owner: ConversationOwner | null;
  readonly title?: string;
}

export interface ListRequest {
  /** `all` lists every conversation, owned or not; null those without an owner. */
  readonly owner: ConversationOwner | null | "all";
  readonly query?: string;
  /** Absent lists archived and active conversations alike. */
  readonly archived?: boolean;
  /** `desc` lists the most recently updated first. */
  readonly direction: "asc" | "desc";
  readonly limit: number;
  readonly cursor?: string;
}

export interface TransferRequest {
  readonly from: ConversationOwner;
  readonly to: ConversationOwner;
}

export interface EntriesRequest {
  readonly conversation: string;
  readonly through?: string;
  readonly limit: number;
  readonly cursor?: string;
}

export interface AppendRequest {
  readonly conversation: string;
  readonly id: string;
  /** Null appends a root. */
  readonly parent: string | null;
  readonly turn: string;
  readonly message: unknown;
  /** Attachments bound to the conversation with the entry: each pending, or already this conversation's. */
  readonly attachments: readonly string[];
  /** The tasks the message tells the model of. Each that is this conversation's,
   *  ended and not yet told is marked told with the entry; any other id is ignored. */
  readonly notifiedTasks: readonly string[];
}

export interface AppendSubagentEntryRequest {
  readonly conversation: string;
  /** The new entry's id. */
  readonly id: string;
  /** Must be the header's current turn. */
  readonly turn: string;
  /** Recorded with its first entry. */
  readonly run: SubagentRun;
  /** The entry holding `run.toolCallId`: of the transcript, or of the run `run.parentId`. */
  readonly entry: string;
  readonly message: unknown;
  /** Attachments bound to the conversation with the entry, as `AppendRequest.attachments`. */
  readonly attachments: readonly string[];
}

export interface SubagentEntriesRequest {
  readonly conversation: string;
  /** The run's id. */
  readonly id: string;
  readonly limit: number;
  readonly cursor?: string;
}

export interface UpdateRequest {
  readonly conversation: string;
  readonly version: number;
  readonly title?: string;
  readonly archived?: boolean;
}

export interface AdmitRequest {
  readonly conversation: string;
  readonly version: number;
  readonly turn: string;
  /** Bound with the admission: each pending and registered at or after `expiredBefore`, or already this conversation's. */
  readonly attachments: readonly string[];
  readonly expiredBefore: CelTimestamp;
}

/** An attachment's record. `conversation` and `boundAt` are null while it is pending. */
export interface AttachmentRecord {
  readonly id: string;
  readonly conversation: string | null;
  readonly name: string | null;
  readonly createdAt: CelTimestamp;
  readonly boundAt: CelTimestamp | null;
}

/** A turn a file is registered bound for: the file is its conversation's at once,
 *  provided the turn is the header's current one. */
export interface AttachmentBinding {
  readonly conversation: string;
  readonly turn: string;
}

export interface RegisterAttachmentRequest {
  readonly id: string;
  readonly name?: string;
  /** Absent registers the file pending. */
  readonly binding?: AttachmentBinding;
}

export interface ExpireAttachmentsRequest {
  /** Pending attachments registered before this are released. */
  readonly expiredBefore: CelTimestamp;
  readonly limit: number;
}

export interface RecordApprovalRequest {
  readonly conversation: string;
  readonly turn: string;
  readonly id: string;
  readonly entry: string;
  readonly toolCallId: string;
  readonly decision?: { readonly approved: boolean; readonly reason?: string };
}

/**
 * What a backend implements. Every method raises the contract's coded errors
 * (`conflict`, `notFound`, …) itself; an operation passes them through. A
 * store keeps no claim: `turn` is a fencing token. An attachment is pending
 * until the write that first makes a conversation refer to it binds it
 * (`admit`, `append`, `settleTask`) — or bound from its registration, fenced on a
 * turn — and released by `delete` or by `expireAttachments`.
 */
export interface ConversationStore {
  create(request: CreateRequest, ctx?: InvokeContext): Promise<ConversationHeader>;
  read(conversation: string, ctx?: InvokeContext): Promise<ConversationHeader>;
  list(request: ListRequest, ctx?: InvokeContext): Promise<Page<ConversationHeader>>;
  update(request: UpdateRequest, ctx?: InvokeContext): Promise<ConversationHeader>;
  /** Moves every conversation of `from` to `to` in one atomic write, each at a new
   *  `version` and an unchanged `updatedAt`, its turn kept, so a turn being
   *  written goes on. Answers how many moved. */
  transfer(request: TransferRequest, ctx?: InvokeContext): Promise<{ count: number }>;
  delete(conversation: string, ctx?: InvokeContext): Promise<void>;
  entries(request: EntriesRequest, ctx?: InvokeContext): Promise<Page<EntryRow>>;
  append(request: AppendRequest, ctx?: InvokeContext): Promise<StoredEntry>;
  recordApproval(request: RecordApprovalRequest, ctx?: InvokeContext): Promise<ApprovalRecord>;
  appendSubagentEntry(request: AppendSubagentEntryRequest, ctx?: InvokeContext): Promise<SubagentEntryRow>;
  /** A run's entries, newest first. */
  subagentEntries(request: SubagentEntriesRequest, ctx?: InvokeContext): Promise<Page<SubagentEntryRow>>;
  createTask(request: CreateTaskRequest, ctx?: InvokeContext): Promise<TaskRecord>;
  /** Ends a running task; a task that has ended is answered unchanged. */
  settleTask(request: SettleTaskRequest, ctx?: InvokeContext): Promise<TaskRecord>;
  readTask(request: ReadTaskRequest, ctx?: InvokeContext): Promise<TaskRecord>;
  /** The conversation's tasks that are running, or have ended and been told on no branch. */
  pendingTasks(conversation: string, ctx?: InvokeContext): Promise<{ tasks: TaskRecord[] }>;
  admit(request: AdmitRequest, ctx?: InvokeContext): Promise<ConversationHeader>;
  registerAttachment(request: RegisterAttachmentRequest, ctx?: InvokeContext): Promise<AttachmentRecord>;
  readAttachment(attachment: string, ctx?: InvokeContext): Promise<AttachmentRecord>;
  /** Releases up to `limit` expired pending attachments, then answers up to `limit` released ones. */
  expireAttachments(request: ExpireAttachmentsRequest, ctx?: InvokeContext): Promise<{ ids: string[] }>;
  /** Deletes the rows of released attachments; an id not released is left alone. */
  forgetAttachments(request: { readonly ids: readonly string[] }, ctx?: InvokeContext): Promise<void>;
}

const METHODS = [
  "create",
  "read",
  "list",
  "update",
  "transfer",
  "delete",
  "entries",
  "append",
  "recordApproval",
  "appendSubagentEntry",
  "subagentEntries",
  "createTask",
  "settleTask",
  "readTask",
  "pendingTasks",
  "admit",
  "registerAttachment",
  "readAttachment",
  "expireAttachments",
  "forgetAttachments",
] as const;

/** A store is recognised by its methods, never by having imported this module. */
export function isConversationStore(value: unknown): value is ConversationStore {
  return isObject(value) && missingMethods(value).length === 0;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

const missingMethods = (store: object): string[] =>
  METHODS.filter((m) => typeof (store as Record<string, unknown>)[m] !== "function");

/**
 * The store a `store` slot names. A store implementing only part of the contract
 * is refused naming what it lacks, so one written against an earlier contract
 * says what to add.
 */
export function resolveConversationStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
): ConversationStore {
  const store = ctx.resolveRef(
    value,
    (candidate: unknown): candidate is object => isObject(candidate) && missingMethods(candidate).length < METHODS.length,
    describe,
    "AiConversation.Store",
  );
  const missing = missingMethods(store);
  if (missing.length === 0) return store as ConversationStore;
  const identity = getRefIdentity(store);
  const named = identity ? `${identity.kind}/${identity.name}` : "the referenced resource";
  throw new RuntimeError(
    "ERR_REF_UNRESOLVED",
    `${describe()} does not reference an AiConversation.Store: ${named} does not implement ${missing.map((m) => `${m}()`).join(", ")}.`,
  );
}
