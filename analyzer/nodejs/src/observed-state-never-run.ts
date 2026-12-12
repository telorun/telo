/**
 * `OBSERVED_STATE_NEVER_RUN` at a status read: the declaration the read
 * resolves to reports its observed state only while it runs, and nothing starts
 * it. A read is matched against what starts by the declaration it resolves to,
 * never by name — a start of another resource of the same name (a scope
 * member, another module's, another import's instance) covers nothing, and the
 * finding says so; where a service or runnable nothing starts holds an edge
 * to the declaration, the finding names it instead.
 *
 * A CEL key judges the read alone and emits a CANDIDATE naming the
 * declaration; what starts it is the call graph's, so the cover is decided
 * beside the graph (`observed-state-never-run-findings.ts`) — or, judging one
 * configuration, at the read.
 *
 * Browser-safe.
 */
import type { AnalysisDiagnostic } from "./types.js";
import { DiagnosticSeverity } from "./types.js";

export const OBSERVED_STATE_NEVER_RUN = "OBSERVED_STATE_NEVER_RUN";

/** A status read whose producer must be started, before the cover decides it. */
export interface NeverRunCandidate {
  /** The declaration the read resolves to (`graphDeclarationOf`). */
  readonly declaration: string;
  /** Its name, which a start of another resource may share. */
  readonly name: string;
  /** The reader as a message names it (`Telo.Sequence/reader`). */
  readonly label: string;
  /** The read as written (`job`, `Lib.job`). */
  readonly startName: string;
  /** The observed-state field read. */
  readonly field: string;
}

const CANDIDATE = "neverRunCandidate";

/** How a read nothing starts is worded: by a `Telo.Target` naming it that
 *  nothing starts, as the entry writes a reference to it, else by whether
 *  another resource of its name is started. */
export interface NeverRunWording {
  readonly target?: string;
  readonly another?: true;
}

/** The finding's text. */
function neverRunMessage(candidate: NeverRunCandidate, wording: NeverRunWording): string {
  const { label, startName, field, name } = candidate;
  const head = `${label}: '${startName}' reports '${field}' only while it is running, and nothing starts it`;
  if (wording.target !== undefined) {
    return `${head}: '${wording.target}' starts it, but nothing starts '${wording.target}'. Add '!ref ${wording.target}' to a targets: list.`;
  }
  const clause = wording.another ? `; another resource named '${name}' is started, but not the one this expression reads` : "";
  return `${head}${clause}. Add '!ref ${startName}' to a targets: list, or invoke it from a step.`;
}

/** The candidate a read makes, at `at`: its finding, carrying the candidate
 *  until the cover decides it. */
export function neverRunCandidate(candidate: NeverRunCandidate, at: Record<string, unknown>): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: OBSERVED_STATE_NEVER_RUN,
    source: "telo-analyzer",
    message: neverRunMessage(candidate, {}),
    data: { ...at, [CANDIDATE]: candidate },
  };
}

/** The candidate `diagnostic` carries, when it is one. */
export function candidateOf(diagnostic: AnalysisDiagnostic): NeverRunCandidate | undefined {
  return (diagnostic.data as Record<string, unknown> | undefined)?.[CANDIDATE] as NeverRunCandidate | undefined;
}

/** The finding a candidate is where nothing starts its declaration, worded
 *  by `wording`. */
export function neverRunFinding(diagnostic: AnalysisDiagnostic, wording: NeverRunWording): AnalysisDiagnostic {
  const candidate = candidateOf(diagnostic);
  if (!candidate) throw new Error("internal: a never-run finding is made from a diagnostic carrying no candidate.");
  const data = { ...(diagnostic.data as Record<string, unknown>) };
  delete data[CANDIDATE];
  return { ...diagnostic, message: neverRunMessage(candidate, wording), data: data as AnalysisDiagnostic["data"] };
}
