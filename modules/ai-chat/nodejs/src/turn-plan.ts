import type { ConversationOwner } from "@telorun/ai-conversation";
import { InvokeError, integerInput, isInvokeError, timestampNanos, type CelTimestamp, type InvokeContext } from "@telorun/sdk";
import { isSettling, unattendedTurns } from "./branch-tasks.js";
import { attachmentKey, ATTACHMENT_SCHEME } from "./chat-ids.js";
import { inputInvalid } from "./chat-refusals.js";
import { messageContextPart, refuseUnwritable } from "./message-context.js";
import { offeredEntry, type ConversationSpec } from "./conversation-spec.js";
import type { OperationCall } from "./operation-call.js";

export const TURN_OPERATIONS = [
  "agent",
  "create",
  "read",
  "admit",
  "update",
  "append",
  "appendSubagentEntry",
  "entries",
  "recordApproval",
  "journalRead",
  "journalClaim",
  "journalSink",
  "journalSource",
  "journalRemoval",
  "registerAttachment",
  "readAttachment",
  "blobGet",
  "blobHead",
  "blobPut",
  "createTask",
  "settleTask",
  "pendingTasks",
  "runTask",
  "journalCancel",
] as const;

export type TurnOperations = Record<(typeof TURN_OPERATIONS)[number], OperationCall>;

/** A `Conversation.TurnRequest` as `AiChat.StartTurn` takes it. */
export interface TurnRequest {
  /** The caller's own, not part of the request a retry key remembers. */
  owner: ConversationOwner | null;
  conversation?: string;
  /** Absent, `null` or an entry id — three different requests. */
  parent?: string | null;
  message: string;
  attachments: string[];
  approvals?: Array<{ id: string; approved: boolean; reason?: string }>;
  /** Held to the conversation's `messageContextType` by the input contract; any
   *  object where it declares none. */
  messageContext?: Record<string, unknown>;
}

/** A human decision on a pending call, recorded before the agent runs. */
export interface Decision {
  id: string;
  toolCallId: string;
  approved: boolean;
  reason?: string;
}

/** What admission decided from the request and the stored branch. */
export interface TurnPlan {
  /** The entry the turn appends under; null for a new root. */
  parent: string | null;
  /** The asking entry whose approvals the decisions are recorded on; null when none waits. */
  asking: string | null;
  /** The branch from its root down to `parent`, as stored. */
  history: Array<Record<string, any>>;
  decisions: Decision[];
  /** The user message's media parts, each by attachment reference. */
  media: Array<Record<string, unknown>>;
  /** The attachment ids the user message carries, in order. */
  attachments: string[];
  /** The part the turn's user message carries its context in, when it has one. */
  context?: Record<string, unknown>;
}

const ENTRY_PAGE = 500;

/** Every row of a branch, leaf to root. */
async function branchRows(
  ops: TurnOperations,
  conversation: string,
  through: string | undefined,
  ctx: InvokeContext,
): Promise<Array<Record<string, any>>> {
  const rows: Array<Record<string, any>> = [];
  let cursor: string | undefined;
  do {
    const page = await ops.entries.invoke(
      {
        conversation,
        limit: ENTRY_PAGE,
        ...(through === undefined ? {} : { through }),
        ...(cursor === undefined ? {} : { cursor }),
      },
      ctx,
    );
    rows.push(...page.rows);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return rows;
}

/** The branch a turn reads, root first, and where on it the request points:
 *  the parent rules of the conversation contract. `at` is -1 for a new root. */
async function readBranch(
  ops: TurnOperations,
  request: TurnRequest,
  conversation: string,
  isNew: boolean,
  ctx: InvokeContext,
): Promise<{ branch: Array<Record<string, any>>; at: number }> {
  if (isNew || request.parent === null) return { branch: [], at: -1 };
  if (request.parent === undefined) {
    const branch = (await branchRows(ops, conversation, undefined, ctx)).reverse();
    return { branch, at: branch.length - 1 };
  }
  let rows: Array<Record<string, any>>;
  try {
    rows = await branchRows(ops, conversation, request.parent, ctx);
  } catch (err) {
    if (isInvokeError(err) && err.code === "ERR_CONVERSATION_ENTRY_NOT_FOUND") {
      throw inputInvalid(`Conversation '${conversation}' has no entry '${request.parent}'.`, [
        { pointer: "/parent" },
      ]);
    }
    throw err;
  }
  const branch = rows.reverse();
  return { branch, at: branch.findIndex((row) => row.id === request.parent) };
}

const undecidedOf = (row: Record<string, any>) =>
  ((row.approvals ?? []) as Array<Record<string, any>>).filter(
    (approval) => approval.decision === null || approval.decision === undefined,
  );

/** The asking entry the followed entry belongs to, with its undecided approvals,
 *  and where its run of settling entries ends; nothing when none waits. */
function waitingRun(branch: Array<Record<string, any>>, at: number) {
  let asking = at;
  while (asking >= 0 && isSettling(branch[asking]!)) asking--;
  const row = branch[asking];
  if (row?.message.role !== "assistant") return undefined;
  const pending = undecidedOf(row);
  if (pending.length === 0) return undefined;
  let end = asking;
  while (end + 1 < branch.length && isSettling(branch[end + 1]!)) end++;
  return { asking: row.id as string, pending, end };
}

/** The decisions a turn records: every undecided approval of the asking entry
 *  decided, and no decision naming anything else. */
function decisionsOf(request: TurnRequest, pending: Array<Record<string, any>>): Decision[] {
  const approvals = request.approvals;
  if (pending.length === 0) {
    if (approvals === undefined) return [];
    throw inputInvalid("The entry this turn follows has no approval waiting for a decision.", [
      { pointer: "/approvals" },
    ]);
  }
  if (approvals === undefined) {
    throw inputInvalid(
      `The reply this turn follows has ${pending.length} undecided approval(s); decide every one in 'approvals'.`,
      [{ pointer: "/approvals" }],
    );
  }
  const byId = new Map(pending.map((approval) => [approval.id as string, approval]));
  const seen = new Set<string>();
  const decisions: Decision[] = [];
  approvals.forEach((approval, index) => {
    const waiting = byId.get(approval.id);
    if (!waiting || seen.has(approval.id)) {
      throw inputInvalid(`'${approval.id}' names no undecided approval of the reply this turn follows.`, [
        { pointer: `/approvals/${index}` },
      ]);
    }
    seen.add(approval.id);
    decisions.push({
      id: approval.id,
      toolCallId: waiting.toolCallId,
      approved: approval.approved,
      ...(approval.reason === undefined ? {} : { reason: approval.reason }),
    });
  });
  if (seen.size !== pending.length) {
    throw inputInvalid("Every undecided approval of the reply this turn follows must be decided.", [
      { pointer: "/approvals" },
    ]);
  }
  return decisions;
}

export const ERR_CONVERSATION_ATTACHMENT_NOT_FOUND = "ERR_CONVERSATION_ATTACHMENT_NOT_FOUND";

/** The one refusal of an attachment a turn may not name, wherever it is decided. */
export function attachmentRefused(id: string, index: number): InvokeError {
  return inputInvalid(
    `Attachment '${id}' is not available to this conversation: it is unknown, expired or deleted, or held by another conversation.`,
    [{ pointer: `/attachments/${index}` }],
  );
}

const millisOf = (instant: CelTimestamp) => Number(timestampNanos(instant) / 1_000_000n);

/** Each attachment held to what the conversation may name and what it offers,
 *  as the media part the user message refers to it by. A file is named by the
 *  conversation holding it, or while it is pending and not expired; admission
 *  binds it, deciding again in the same write. */
async function mediaOf(
  ops: TurnOperations,
  request: TurnRequest,
  conversation: string,
  isNew: boolean,
  expiredBefore: CelTimestamp,
  spec: ConversationSpec,
  ctx: InvokeContext,
): Promise<Array<Record<string, unknown>>> {
  if (request.attachments.length === 0) return [];
  const limit = spec.attachments?.maxPerMessage ?? 0;
  if (request.attachments.length > limit) {
    throw inputInvalid(`A message may carry at most ${limit} attachment(s).`, [
      { pointer: "/attachments", keyword: "maxItems", params: { limit } },
    ]);
  }
  const cutoff = millisOf(expiredBefore);
  const parts: Array<Record<string, unknown>> = [];
  for (const [index, id] of request.attachments.entries()) {
    const refuse = (why: string) =>
      inputInvalid(`Attachment '${id}' ${why}.`, [{ pointer: `/attachments/${index}` }]);
    if (!/^att_[0-9A-Za-z]{22}$/.test(id)) throw refuse("is not an attachment id");
    let record: { conversation: string | null; name: string | null; createdAt: CelTimestamp };
    let head: { size: unknown; contentType: string };
    try {
      record = await ops.readAttachment.invoke({ attachment: id }, ctx);
      const held = record.conversation;
      const nameable =
        held === null ? millisOf(record.createdAt) >= cutoff : !isNew && held === conversation;
      if (!nameable) throw attachmentRefused(id, index);
      head = await ops.blobHead.invoke({ key: attachmentKey(id) }, ctx);
    } catch (err) {
      if (isInvokeError(err) && (err.code === ERR_CONVERSATION_ATTACHMENT_NOT_FOUND || err.code === "ERR_BLOB_NOT_FOUND")) {
        throw attachmentRefused(id, index);
      }
      throw err;
    }
    const entry = offeredEntry(spec, head.contentType);
    if (!entry) throw refuse(`is ${head.contentType}, which the conversation no longer accepts`);
    const size = integerInput(head.size) ?? 0;
    if (size > entry.maxBytes) throw refuse(`is over the ${entry.maxBytes} bytes its type allows`);
    parts.push({
      type: entry.type,
      uri: `${ATTACHMENT_SCHEME}${id}`,
      mediaType: head.contentType,
      ...(record.name === null ? {} : { name: record.name }),
    });
  }
  return parts;
}

/** Everything a turn is admitted on, decided before its key is claimed. */
export async function planTurn(
  ops: TurnOperations,
  request: TurnRequest,
  conversation: string,
  isNew: boolean,
  expiredBefore: CelTimestamp,
  spec: ConversationSpec,
  ctx: InvokeContext,
): Promise<TurnPlan> {
  if (request.messageContext !== undefined) refuseUnwritable(request.messageContext);
  const media = await mediaOf(ops, request, conversation, isNew, expiredBefore, spec, ctx);
  const { branch, at } = await readBranch(ops, request, conversation, isNew, ctx);
  const waiting = waitingRun(branch, at);
  const decisions = decisionsOf(request, waiting?.pending ?? []);
  // A decision follows the whole run, so no stored result is left behind.
  const follows = waiting?.end ?? at;
  return {
    parent: branch[follows]?.id ?? null,
    asking: waiting?.asking ?? null,
    history: branch.slice(0, follows + 1),
    decisions,
    media,
    attachments: [...request.attachments],
    ...(request.messageContext === undefined ? {} : { context: messageContextPart(request.messageContext) }),
  };
}

/** A turn request read from the invocable's inputs. A string parent without a
 *  conversation is refused before anything is read. */
export function turnRequestOf(inputs: Record<string, any>): TurnRequest {
  const request: TurnRequest = {
    owner: inputs.owner,
    ...(inputs.conversation === undefined ? {} : { conversation: inputs.conversation }),
    ...(Object.hasOwn(inputs, "parent") && inputs.parent !== undefined ? { parent: inputs.parent } : {}),
    message: inputs.message,
    attachments: inputs.attachments ?? [],
    ...(inputs.approvals === undefined ? {} : { approvals: inputs.approvals }),
    ...(inputs.messageContext === undefined ? {} : { messageContext: inputs.messageContext }),
  };
  if (typeof request.parent === "string" && request.conversation === undefined) {
    throw inputInvalid("A parent entry belongs to a conversation; name the conversation too.", [
      { pointer: "/parent" },
    ]);
  }
  return request;
}

export function versionOf(header: Record<string, unknown>): number {
  const version = integerInput(header.version);
  if (version === undefined) throw new InvokeError("ERR_CONTRACT_VIOLATION", "A conversation header carries no version.");
  return version;
}

/** The latest branch, root first, as a turn the server starts reads it. */
export async function latestBranch(
  ops: TurnOperations,
  conversation: string,
  ctx: InvokeContext,
): Promise<Array<Record<string, any>>> {
  return (await branchRows(ops, conversation, undefined, ctx)).reverse();
}

/** Whether a turn may be started to tell of `task` on the latest branch: it
 *  holds the task's call, no decision of a person's is waited for, and fewer than
 *  `maxInARow` turns were started since a person last took part. */
export function unattendedTurnDue(
  branch: Array<Record<string, any>>,
  task: string,
  maxInARow: number,
): boolean {
  return (
    branch.some((row) => (row.tasks ?? []).some(({ id }: { id: string }) => id === task)) &&
    waitingRun(branch, branch.length - 1) === undefined &&
    unattendedTurns(branch) < maxInARow
  );
}

/** The plan of a turn that follows `branch` with nothing said and nothing decided. */
export const unattendedPlan = (branch: Array<Record<string, any>>): TurnPlan => ({
  parent: branch.at(-1)?.id ?? null,
  asking: null,
  history: branch,
  decisions: [],
  media: [],
  attachments: [],
});
