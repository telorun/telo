import {
  ERR_PLAYWRIGHT_HOST_OVERLOADED,
  ERR_PLAYWRIGHT_HOST_REFUSED,
  ERR_PLAYWRIGHT_HOST_UNREACHABLE,
  ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
  outcomeUnknown,
  sessionDigest,
} from "@telorun/playwright";
import type { HttpClient, HttpResponse, RetryFailure, RetryPolicy, SendOptions } from "@telorun/http-client";
import { type InvokeContext, type InvokeError, type ResourceInstance, isInvokeError } from "@telorun/sdk";
import type { WireBody } from "./wire-encoding.js";
import { responseFailure, transportFailure } from "./wire-failure.js";

export interface WireRequest {
  session: string;
  method: "PUT" | "POST" | "DELETE";
  operation?: string;
  body?: WireBody;
  /** How long the answer may take, queue and replay included. */
  timeoutMs: number;
  /** Whether it changes the page, and so leaves here exactly once. */
  once: boolean;
}

/** What says that a try did nothing, which holds for the request only if no other try did. */
const NOTHING_RAN = new Set([ERR_PLAYWRIGHT_HOST_UNREACHABLE, ERR_PLAYWRIGHT_HOST_REFUSED, ERR_PLAYWRIGHT_HOST_OVERLOADED]);

/** Send one request of the wire through `client` and answer its 2xx response; whatever
 *  else becomes of it is raised as the failure the host contract knows. */
export async function sendOverWire(client: HttpClient, request: WireRequest, invocation: InvokeContext): Promise<HttpResponse> {
  const { session, method, operation, body, timeoutMs, once } = request;
  const tries = once ? undefined : await RetriedTries.of(client, session);
  const options: SendOptions = {
    // Whole milliseconds are all a client takes.
    timeout: Math.ceil(timeoutMs),
    // Followed, a redirected step would be sent again, elsewhere or as another method.
    maxRedirects: 0,
    throwOnHttpError: false,
    ...(tries ? tries.options : { retry: { attempts: 0 } }),
  };
  // An address is logged on the way, so it holds the digest alone.
  const address = `sessions/${sessionDigest(session)}`;
  let failure: InvokeError | undefined;
  let response: HttpResponse | undefined;
  try {
    response = await client.send(
      {
        url: operation === undefined ? address : `${address}/${operation}`,
        method,
        // A call that leaves the page as it is is safe to send again; one that changes it is sent once.
        idempotent: !once,
        headers: { "Playwright-Session-Id": session, ...(body && { "content-type": body.contentType }) },
        ...(body && { body: body.content }),
        responseType: "bytes",
      },
      options,
      invocation,
    );
    failure = responseFailure(session, response);
  } catch (err) {
    failure = isInvokeError(err) ? transportFailure(session, err) : undefined;
    if (!failure) throw err;
  }
  if (!failure) return response!;
  if (tries?.mayHaveRun && NOTHING_RAN.has(failure.code)) {
    throw outcomeUnknown(session, `an earlier try got no answer, and the last one ended with ${failure.code}`);
  }
  throw failure;
}

/** The tries a client's own retry policy makes of one request before its last. */
class RetriedTries {
  private constructor(
    /** Whether one of them may have reached the browser. */
    public mayHaveRun: boolean,
    readonly options: SendOptions,
  ) {}

  /** Each failed try is seen as its `retryAfter` is asked for. A policy that has one of
   *  its own keeps it, and its tries are then taken to have run. */
  static async of(client: HttpClient, session: string): Promise<RetriedTries> {
    const { retry } = ((await (client as Partial<ResourceInstance>).snapshot?.()) ?? {}) as { retry?: RetryPolicy };
    if (retry?.retryAfter !== undefined) return new RetriedTries(Number(retry.attempts ?? 0) > 0, {});
    const tries: RetriedTries = new RetriedTries(false, {
      retryAfter: (failure) => {
        tries.mayHaveRun ||= failureOfTry(session, failure)?.code === ERR_PLAYWRIGHT_OUTCOME_UNKNOWN;
        return null;
      },
    });
    return tries;
  }
}

function failureOfTry(session: string, failure: RetryFailure): InvokeError | undefined {
  return failure.code === "ERR_HTTP_STATUS"
    ? responseFailure(session, failure.data as unknown as HttpResponse)
    : transportFailure(session, failure);
}
