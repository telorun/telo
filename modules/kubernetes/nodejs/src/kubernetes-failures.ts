import { InvokeError } from "@telorun/sdk";
import type { ApiAnswer } from "./api-transport.js";

export const ERR_KUBERNETES_KIND_NOT_SERVED = "ERR_KUBERNETES_KIND_NOT_SERVED";
export const ERR_KUBERNETES_FORBIDDEN = "ERR_KUBERNETES_FORBIDDEN";
export const ERR_KUBERNETES_REJECTED = "ERR_KUBERNETES_REJECTED";
export const ERR_KUBERNETES_UNAVAILABLE = "ERR_KUBERNETES_UNAVAILABLE";

export function kindNotServed(apiVersion: string, kind: string): InvokeError {
  return new InvokeError(
    ERR_KUBERNETES_KIND_NOT_SERVED,
    `The cluster serves no ${apiVersion} ${kind}. Install the operator that defines it.`,
    { apiVersion, kind },
  );
}

/** A refusal of ours, before the server was asked. */
export function rejected(message: string): InvokeError {
  return new InvokeError(ERR_KUBERNETES_REJECTED, message, {});
}

export function unavailable(message: string): InvokeError {
  return new InvokeError(ERR_KUBERNETES_UNAVAILABLE, message, {});
}

/** The server's own words: a `Status` object's message, else the body, else the code. */
function serverMessage(answer: ApiAnswer): string {
  try {
    const parsed = JSON.parse(answer.text) as { message?: unknown };
    if (typeof parsed?.message === "string" && parsed.message !== "") return parsed.message;
  } catch {
    // Not a Status: a proxy's page or nothing.
  }
  const text = answer.text.trim();
  return text !== "" && text.length <= 500 ? text : `the API server answered ${answer.status}`;
}

/** The failure an answer outside the one the caller expected stands for. */
export function answerFailure(answer: ApiAnswer): InvokeError {
  const data = { status: answer.status };
  const message = serverMessage(answer);
  if (answer.status === 401 || answer.status === 403) return new InvokeError(ERR_KUBERNETES_FORBIDDEN, message, data);
  if (answer.status >= 400 && answer.status < 500 && answer.status !== 429) {
    return new InvokeError(ERR_KUBERNETES_REJECTED, message, data);
  }
  return new InvokeError(ERR_KUBERNETES_UNAVAILABLE, message, data);
}
