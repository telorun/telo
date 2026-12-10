/** The position a page of assignments resumes after: the last row's key, in listing order. */
export interface AssignmentTail {
  /** Null for this application's own callers. */
  readonly issuer: string | null;
  readonly subject: string;
  readonly role: string;
}

export function encodeAssignmentTail(tail: AssignmentTail): string {
  return JSON.stringify([tail.issuer, tail.subject, tail.role]);
}

/** The tail a page's `next` carried, or undefined for text that is not one this store wrote. */
export function decodeAssignmentTail(text: string): AssignmentTail | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) return undefined;
  const [issuer, subject, role] = parsed as unknown[];
  if (issuer !== null && (typeof issuer !== "string" || issuer.length === 0)) return undefined;
  if (typeof subject !== "string" || typeof role !== "string") return undefined;
  return { issuer, subject, role };
}
