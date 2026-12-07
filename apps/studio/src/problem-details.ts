import type { Problem } from "@telorun/runner-protocol";

/** The refusal's Problem (RFC 9457), or the `{ error, message }` body a
 *  runner of an earlier contract answers, as one shape; null for neither. */
export function problemOf(status: number, body: unknown): Problem | null {
  if (typeof body !== "object" || body === null) return null;
  const doc = body as Record<string, unknown>;
  if (typeof doc.code === "string") return doc as Problem;
  if (typeof doc.error === "string") {
    const { error, message, ...rest } = doc;
    return {
      ...rest,
      type: "about:blank",
      title: "",
      status,
      code: error,
      ...(typeof message === "string" ? { detail: message } : {}),
    };
  }
  return null;
}

/** A refusal's words: its detail, and for `validation_failed` every member it
 *  names. */
export function problemWords(problem: Problem): string | null {
  const lines = (problem.errors ?? []).map((e) => `${e.pointer}: ${e.message}`);
  if (problem.detail && lines.length > 0) return `${problem.detail} ${lines.join("; ")}`;
  return problem.detail ?? (lines.length > 0 ? lines.join("; ") : null);
}
