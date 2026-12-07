import {
  EventStreamDecoder,
  isFinished,
  type Deployment,
  type DeploymentEvent,
  type LogEvent,
} from "@telorun/deploy-protocol";

import type { DeployClient } from "./deploy-client";

/** The JSON events of a `text/event-stream` answer, with the cursor each carries. */
export async function* readEvents<T>(response: Response, signal?: AbortSignal): AsyncGenerator<{ id: string | null; event: T }> {
  if (!response.body) return;
  const decoder = new EventStreamDecoder();
  const reader = response.body.getReader();
  try {
    for (;;) {
      if (signal?.aborted) return;
      const next = await reader.read();
      if (next.done) return;
      for (const raw of decoder.push(next.value)) {
        let event: T;
        try {
          event = JSON.parse(raw.data) as T;
        } catch {
          continue;
        }
        yield { id: raw.id, event };
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const POLL_MS = 2_000;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/**
 * Follows a deployment to its end: its events as they come, reopened after the last one seen, else its
 * state read every two seconds. Resolves with the finished deployment, or the last one read when
 * `signal` aborts.
 */
export async function followDeployment(
  client: DeployClient,
  deployment: Deployment,
  onEvent: (event: DeploymentEvent) => void,
  signal?: AbortSignal,
): Promise<Deployment> {
  let current = deployment;
  let lastEventId: string | undefined;
  let shown = "";
  while (!isFinished(current) && !signal?.aborted) {
    let streamed = false;
    if (client.supports("events")) {
      const response = await client.open("streamDeploymentEvents", { path: { deployment: deployment.id }, signal }, lastEventId);
      if (response.status !== 204) {
        streamed = true;
        for await (const { id, event } of readEvents<DeploymentEvent>(response, signal)) {
          if (id !== null) lastEventId = id;
          onEvent(event);
        }
      } else {
        await response.body?.cancel();
      }
    }
    current = (await client.call("getDeployment", { path: { deployment: deployment.id }, signal })).body;
    if (!streamed && current.status !== shown) {
      shown = current.status;
      onEvent({ seq: -1, at: new Date().toISOString(), status: current.status, message: "", code: null, detail: null });
    }
    if (!isFinished(current) && !streamed) await pause(POLL_MS, signal);
  }
  return current;
}

/** The end codes after which a log stream is opened again. */
const REOPENED = new Set(["target_unreachable", "source_unavailable"]);

/**
 * Follows an environment's logs: every event to `onEvent`, a stream that closes before its end opened
 * again after the last line it delivered, until `signal` aborts or the host ends it.
 */
export async function followLogs(
  client: DeployClient,
  environment: string,
  query: { tail?: number; follow: boolean },
  onEvent: (event: LogEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let lastEventId: string | undefined;
  while (!signal?.aborted) {
    const response = await client.open("streamLogs", { path: { environment }, query, signal }, lastEventId);
    if (response.status === 204) {
      await response.body?.cancel();
      return;
    }
    let ended: string | undefined;
    for await (const { id, event } of readEvents<LogEvent>(response, signal)) {
      if (id !== null) lastEventId = id;
      onEvent(event);
      if (event.type === "end") ended = event.code;
    }
    if (!query.follow || (ended !== undefined && !REOPENED.has(ended))) return;
    await pause(1_000, signal);
  }
}
