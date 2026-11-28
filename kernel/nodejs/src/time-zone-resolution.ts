/**
 * The zone vocabulary at runtime: the root Application's `timeZone:`, resolved at
 * load (`ERR_TIME_ZONE_UNKNOWN`), and `ctx.resolveTimeZone`, the one resolution step
 * every transport with a viewer runs — the first candidate naming a zone, else the
 * Application's zone. "Is this a zone" is `@telorun/cel`'s predicate, worded by the
 * analyzer's format checker, so the format, the load and the step answer alike.
 */

import { timeZoneRefusalReason } from "@telorun/analyzer";
import { timeZoneNameRefusal } from "@telorun/cel";
import { isCompiledValue, RuntimeError, type Logger, type TimeZoneCandidate } from "@telorun/sdk";
import { plainChainOf } from "@telorun/templating";

/** The zone an application without `timeZone:` resolves to. */
export const DEFAULT_TIME_ZONE = "UTC";

export const CANDIDATE_REJECTED_EVENT = "telo.time_zone.candidate_rejected";

/** The longest candidate text a rejection record carries, in code points. */
const LOGGED_CANDIDATE_LENGTH = 64;

/** What a refused `timeZone:` is, naming where its value came from. */
function refusedValue(
  written: unknown,
  value: string,
  variables: Record<string, { env?: unknown }> | undefined,
): string {
  if (!isCompiledValue(written)) return `timeZone ${value}`;
  const source = written.source ?? "";
  const chain = written.refs?.includes("variables")
    ? plainChainOf({ __tagged: true, engine: "cel", source })
    : undefined;
  const name = chain?.startsWith("variables.") ? chain.slice("variables.".length) : undefined;
  if (name !== undefined && !name.includes(".")) {
    const env = variables?.[name]?.env;
    return `timeZone reads variable '${name}'${typeof env === "string" ? ` (env ${env})` : ""}, whose value ${value}`;
  }
  return `timeZone: !cel ${JSON.stringify(source)} evaluates to ${value}, which`;
}

/**
 * The root Application's zone: `expanded` is `timeZone:` evaluated, `written` what
 * the manifest holds there. A value naming no zone is refused naming the key, the
 * value and where it came from — the literal, or the variable it reads.
 */
export function applicationTimeZone(
  application: string,
  written: unknown,
  expanded: unknown,
  variables: Record<string, { env?: unknown }> | undefined,
): string {
  if (written === undefined) return DEFAULT_TIME_ZONE;
  const refusal = typeof expanded === "string" ? timeZoneNameRefusal(expanded) : undefined;
  if (typeof expanded === "string" && refusal === undefined) return expanded;
  const reason =
    refusal !== undefined ? timeZoneRefusalReason(refusal) : "a time zone is an IANA zone name, a string";
  throw new RuntimeError(
    "ERR_TIME_ZONE_UNKNOWN",
    `Telo.Application/${application}: ${refusedValue(written, renderedValue(expanded), variables)} ` +
      `names no time zone — ${reason}.`,
  );
}

function renderedValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  return value === null ? "null" : `a value of type ${typeof value}`;
}

function truncated(text: string): string {
  const points = Array.from(text);
  return points.length <= LOGGED_CANDIDATE_LENGTH ? text : points.slice(0, LOGGED_CANDIDATE_LENGTH).join("");
}

/**
 * The first candidate naming a zone, spelled as given, else `fallback` (the
 * Application's zone). Each candidate skipped is logged on `log` — `warn` when the
 * application supplied it, `debug` when the client did — and never refused.
 */
export function resolveTimeZone(
  candidates: readonly TimeZoneCandidate[],
  fallback: string,
  log: Logger,
): string {
  if (!Array.isArray(candidates)) {
    throw new RuntimeError("ERR_INVALID_VALUE", "ctx.resolveTimeZone takes a list of candidates.");
  }
  for (const [index, candidate] of candidates.entries()) {
    const { timeZone, source, suppliedBy } = (candidate ?? {}) as Partial<TimeZoneCandidate>;
    if (
      typeof timeZone !== "string" ||
      typeof source !== "string" ||
      (suppliedBy !== "application" && suppliedBy !== "client")
    ) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `ctx.resolveTimeZone: candidate ${index} must be { timeZone: string, source: string, ` +
          `suppliedBy: "application" | "client" }.`,
      );
    }
    const refusal = timeZoneNameRefusal(timeZone);
    if (refusal === undefined) return timeZone;
    const record = suppliedBy === "application" ? log.warn : log.debug;
    record.call(
      log,
      `Skipped the time zone candidate from ${source}: ${timeZoneRefusalReason(refusal)}`,
      { "time_zone.source": source, "time_zone.candidate": truncated(timeZone) },
      { eventName: CANDIDATE_REJECTED_EVENT },
    );
  }
  return fallback;
}
