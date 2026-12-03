import { MEDIA_TYPES, PROBLEMS } from "./generated/codes.js";
import type { Problem } from "./generated/shapes.js";

export type ProblemCode = keyof typeof PROBLEMS;

/** The statuses a request may be sent again after; every other one is terminal. */
export const RETRYABLE_STATUSES: readonly number[] = [429, 502, 503, 504];

export function isRetryable(status: number): boolean {
  return RETRYABLE_STATUSES.includes(status);
}

/** How long to wait, in milliseconds: `Retry-After` as seconds or an HTTP date. `null` without one that reads. */
export function retryAfter(header: string | null | undefined, now: Date): number | null {
  const text = header?.trim() ?? "";
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = /^[A-Za-z]{3,9}, /.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
}

/**
 * The problem of an answer, or `null` when it is none of the protocol's: another content type, text
 * that is not JSON, no `code`. Whatever the body says, the status is the answer's.
 */
export function parseProblem(answer: { readonly status: number; readonly contentType: string | null; readonly body: string }): (Problem & Readonly<Record<string, unknown>>) | null {
  if (answer.contentType?.split(";")[0]!.trim().toLowerCase() !== MEDIA_TYPES.problem) return null;
  let value: unknown;
  try {
    value = JSON.parse(answer.body);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { code, title, type, detail, errors, ...extensions } = value as Record<string, unknown>;
  if (typeof code !== "string") return null;
  return {
    ...extensions,
    type: typeof type === "string" ? type : "about:blank",
    title: typeof title === "string" ? title : code,
    status: answer.status,
    code,
    ...(typeof detail === "string" ? { detail } : {}),
    ...(Array.isArray(errors) ? { errors: errors.filter(isProblemError) } : {}),
  };
}

function isProblemError(value: unknown): value is NonNullable<Problem["errors"]>[number] {
  const entry = value as Record<string, unknown> | null;
  return typeof entry?.pointer === "string" && typeof entry.code === "string" && typeof entry.message === "string";
}

/** The problem a host answers with `code`; `status` only where the code has several. */
export function problem(code: ProblemCode, detail?: string, options: { readonly status?: number; readonly errors?: Problem["errors"]; readonly extensions?: Readonly<Record<string, unknown>> } = {}): Problem & Readonly<Record<string, unknown>> {
  const { status: statuses } = PROBLEMS[code] as { status: readonly number[] };
  const status = options.status ?? statuses[0]!;
  if (!statuses.includes(status)) throw new TypeError(`${code} is not answered with ${status}`);
  return {
    ...options.extensions,
    type: "about:blank",
    title: code.replaceAll("_", " "),
    status,
    code,
    ...(detail === undefined ? {} : { detail }),
    ...(options.errors === undefined ? {} : { errors: options.errors }),
  };
}
