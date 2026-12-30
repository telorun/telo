import {
  celTimestamp,
  formatDisplayMessage,
  InvokeError,
  isCelTimestamp,
  isInvokeError,
  toPlainJson,
  type CelTimestamp,
  type InvokeContext,
} from "@telorun/sdk";
import { canonicalDigest } from "./canonical-json.js";
import { newPublicId } from "./crawl-identity.js";
import { causeCodeOf, cut, FOREIGN_TEXT_MAX, formattedRecord } from "./failure-records.js";
import { decodeCursor, encodeCursor } from "./listing-cursor.js";
import { cursorInvalid } from "./run-view.js";
import { inputIssues, inputRefusal } from "./save-site-controller.js";
import { proposalInputIssues, type ProposalInput } from "./site-proposal.js";
import { requestIssues, type PreviewInput } from "./site-preview.js";
import type { SiteRegistry } from "./site-registry.js";
import { CRAWL_ACTOR } from "./site-runs.js";
import { inTransaction } from "./site-store-guard.js";
import type { JsonValue, RequestKind, StoredRequest } from "./site-store-contract.js";
import { deriveReview, readReview, reviewCatalogs } from "./site-views.js";

/**
 * Previews and proposals as requests a worker runs: written by `StartPreview` /
 * `StartProposal` after their input is judged, claimed by a `Crawl.Worker` under
 * a fenced lease, read by `GetPreview` / `GetProposal` and listed.
 */

/** A request's claim lapses this long after its last renewal… */
export const REQUEST_LEASE_MS = 30_000;
/** …and is renewed this often while it runs. */
export const REQUEST_RENEW_MS = 10_000;

export const ERR_CRAWL_PREVIEW_NOT_FOUND = "ERR_CRAWL_PREVIEW_NOT_FOUND";
export const ERR_CRAWL_PROPOSAL_NOT_FOUND = "ERR_CRAWL_PROPOSAL_NOT_FOUND";
export const ERR_CRAWL_PROPOSAL_IN_PROGRESS = "ERR_CRAWL_PROPOSAL_IN_PROGRESS";

/** A failed request's failure as the store keeps it: the code, its data and the failure's own message, formatted. */
interface StoredFailure {
  code: string;
  data: JsonValue;
  message: { text: string; lang: string } | null;
}

/** What the store keeps of a failure that ended a request. */
export function requestFailure(err: unknown): JsonValue {
  const invoke = isInvokeError(err) ? err : undefined;
  const failure: StoredFailure = {
    code: causeCodeOf(err),
    data: invoke?.data === undefined ? null : (toPlainJson(invoke.data) as JsonValue),
    message:
      invoke?.displayMessage === undefined
        ? null
        : { text: cut(formatDisplayMessage(invoke.displayMessage, invoke.data), FOREIGN_TEXT_MAX), lang: invoke.displayMessage.lang },
  };
  return failure as unknown as JsonValue;
}

function failureView(stored: JsonValue | null): Record<string, unknown> | null {
  if (stored === null) return null;
  const failure = stored as unknown as StoredFailure;
  return {
    code: failure.code,
    displayMessage: failure.message === null ? null : formattedRecord(failure.message.text, failure.message.lang),
    data: failure.data,
  };
}

/** The sampled pages a stored result holds; one stored before a sample named its request, media type and excerpt is read as one that does. */
function storedSamples(samples: JsonValue | undefined): JsonValue | undefined {
  if (!Array.isArray(samples)) return samples;
  return samples.map((sample) => {
    const { markup, ...rest } = sample as { [member: string]: JsonValue };
    return markup === undefined ? sample : { request: null, mediaType: null, ...rest, excerpt: markup };
  });
}

/** A preview's stored result as `Crawl.PreviewResult`. */
function previewResult(stored: JsonValue | null): JsonValue | null {
  const result = stored as { [member: string]: JsonValue } | null;
  return result && { ...result, samples: storedSamples(result.samples)! };
}

/** A preview request as `Crawl.PreviewRequest` lists it, with its result when `withResult`. */
export function previewView(request: StoredRequest, withResult: boolean): Record<string, unknown> {
  return {
    preview: request.id,
    state: request.state,
    createdAt: request.createdAt,
    startedAt: request.startedAt,
    finishedAt: request.finishedAt,
    ...(withResult ? { result: previewResult(request.result) } : {}),
    failure: failureView(request.failure),
  };
}

/** A proposal request as `Crawl.ProposalRequest` lists it: what it saved, never its verification. */
export function proposalView(request: StoredRequest): Record<string, unknown> {
  const result = request.result as { revision?: number } | null;
  return {
    proposal: request.id,
    name: request.name,
    state: request.state,
    actor: request.actor,
    createdAt: request.createdAt,
    startedAt: request.startedAt,
    finishedAt: request.finishedAt,
    revision: result?.revision ?? null,
    failure: failureView(request.failure),
  };
}

/** A completed proposal with the site's review now and the pages it was verified on. */
export async function proposalDetail(registry: SiteRegistry, request: StoredRequest, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
  const result = request.result as { verification?: JsonValue } | null;
  let review: unknown = null;
  if (request.state === "completed" && request.name !== null) {
    const name = request.name;
    const reading = await inTransaction(
      registry.sites,
      async (tx) => {
        const row = await tx.site({ crawler: registry.registryName, name });
        return row ? readReview(tx, registry, row) : undefined;
      },
      invokeCtx,
    );
    if (reading) review = (await deriveReview(registry, reading, await reviewCatalogs(registry, invokeCtx))).review;
  }
  return { ...proposalView(request), review, verification: storedSamples(result?.verification) ?? null };
}

/** The request of `id`, or its not-found refusal. */
export async function readRequest(registry: SiteRegistry, kind: RequestKind, id: string, invokeCtx?: InvokeContext): Promise<StoredRequest> {
  const found = await inTransaction(registry.sites, (tx) => tx.request({ crawler: registry.registryName, kind, id }), invokeCtx);
  if (found) return found;
  throw kind === "preview"
    ? new InvokeError(ERR_CRAWL_PREVIEW_NOT_FOUND, `${registry.describe}: there is no preview ${id}; it may have been purged.`, { preview: id })
    : new InvokeError(ERR_CRAWL_PROPOSAL_NOT_FOUND, `${registry.describe}: there is no proposal ${id}; it may have been purged.`, { proposal: id });
}

/** Stores a preview request once its definition is judged as a save would judge it. */
export async function startPreview(registry: SiteRegistry, input: PreviewInput, invokeCtx?: InvokeContext): Promise<string> {
  const catalogs = await registry.judge.catalogs(invokeCtx);
  if (!catalogs) throw registry.judge.unavailable();
  const issues = [
    ...inputIssues(await registry.judge.verdict(input.site, catalogs)),
    ...requestIssues(input.requests ?? [], catalogs),
  ];
  if (issues.length > 0) throw inputRefusal(registry, input.site.name, issues, "previewed");
  const plain = input as unknown as JsonValue;
  const stored = await inTransaction(
    registry.sites,
    (tx) =>
      tx.insertRequest({
        kind: "preview",
        id: newPublicId("prv_"),
        crawler: registry.registryName,
        name: input.site.name,
        digest: canonicalDigest(plain),
        input: plain,
        actor: CRAWL_ACTOR,
      }),
    invokeCtx,
  );
  return stored.request.id;
}

/**
 * Stores a proposal request once its input is judged; a proposal of the same
 * site pending or running answers its own id when its input is equal, and
 * `ERR_CRAWL_PROPOSAL_IN_PROGRESS` otherwise.
 */
export async function startProposal(registry: SiteRegistry, input: ProposalInput, invokeCtx?: InvokeContext): Promise<string> {
  const name = input.site.name;
  const catalogs = await registry.judge.catalogs(invokeCtx);
  if (!catalogs) throw registry.judge.unavailable();
  const issues = await proposalInputIssues(registry, input, catalogs);
  if (issues.length > 0) throw inputRefusal(registry, name, issues, "proposed");
  const plain = input as unknown as JsonValue;
  const digest = canonicalDigest(plain);
  const stored = await inTransaction(
    registry.sites,
    (tx) =>
      tx.insertRequest({ kind: "proposal", id: newPublicId("prp_"), crawler: registry.registryName, name, digest, input: plain, actor: input.actor }),
    invokeCtx,
  );
  if (stored.status === "inProgress" && stored.request.digest !== digest) {
    throw new InvokeError(
      ERR_CRAWL_PROPOSAL_IN_PROGRESS,
      `${registry.describe}: a proposal for site '${name}' is already running (${stored.request.id}); wait for it to finish.`,
      { name, proposal: stored.request.id },
    );
  }
  return stored.request.id;
}

/** A page of one crawler's requests of `kind`, newest first, `name` narrowing it to one site. */
export async function listRequests(
  registry: SiteRegistry,
  kind: RequestKind,
  name: string | undefined,
  cursor: string | undefined,
  limit: number,
  view: (request: StoredRequest) => Record<string, unknown>,
  invokeCtx?: InvokeContext,
): Promise<{ rows: Record<string, unknown>[]; total: number; next?: string }> {
  const subject = [kind === "preview" ? "Crawl.ListPreviews" : "Crawl.ListProposals", registry.registryName, name ?? null];
  let before: { createdAt: CelTimestamp; id: string } | undefined;
  if (cursor !== undefined) {
    const tail = decodeCursor(subject, cursor);
    const createdAt = typeof tail?.s === "string" && /^-?\d+$/.test(tail.s) && typeof tail.n === "number" ? celTimestamp(BigInt(tail.s), tail.n) : undefined;
    if (!isCelTimestamp(createdAt) || typeof tail?.i !== "string") {
      throw cursorInvalid(registry, `a listing of ${kind === "preview" ? "previews" : "proposals"}`);
    }
    before = { createdAt, id: tail.i };
  }
  const { requests, total } = await inTransaction(
    registry.sites,
    async (tx) => {
      const filter = { crawler: registry.registryName, kind, ...(name !== undefined ? { name } : {}) };
      return { requests: await tx.requests({ ...filter, ...(before ? { before } : {}), limit: limit + 1 }), total: await tx.countRequests(filter) };
    },
    invokeCtx,
  );
  const shown = requests.slice(0, limit);
  const last = shown[shown.length - 1];
  return {
    rows: shown.map(view),
    total,
    ...(requests.length > limit && last
      ? { next: encodeCursor(subject, { s: last.createdAt.seconds.toString(), n: last.createdAt.nanos, i: last.id }) }
      : {}),
  };
}
