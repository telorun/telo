import { scopeMemberOf } from "./scope-members.js";
import type { JudgementRuleCost } from "./judgement-rules.js";
import type { AnalysisDiagnostic } from "./types.js";

/** The stamp marking the declaration a declaration judgement was asked about —
 *  set on its copy alone, and carried to what is drawn out of it. */
export const JUDGED_DECLARATION_STAMP = "xTeloJudged";

/** The source a judged declaration is filed under: it was read from no file. */
export const JUDGED_DECLARATION_SOURCE = "telo-judged-declaration:";

/** Whether `m` is the judged declaration, or a declaration drawn out of it: an
 *  inline one extracted from it, a forward view of it or a member of a scope it
 *  (or such a declaration) holds. */
export function isJudgedDeclaration(m: unknown): boolean {
  for (let current: unknown = m; current; current = scopeMemberOf(current)?.holder) {
    const metadata = (current as { metadata?: Record<string, unknown> }).metadata;
    if (metadata?.[JUDGED_DECLARATION_STAMP] === true) return true;
  }
  return false;
}

/** How a judgement in progress reads its judged declaration and peers. */
export interface JudgementReading {
  /** The declaration is a stored document an untrusted author wrote: its CEL
   *  reads its kind's own region bindings and `clock` alone, and calls no
   *  module function. */
  readonly untrusted: boolean;
  /** The `lang:` its texts are written in, when it is untrusted: the root
   *  Application's, null when that declares none. */
  readonly lang: string | null;
  /** Whether a declaration — or a probe carrying its `metadata` — is one drawn
   *  in as another member of a group the judged one joins, a library's own
   *  among them: read as a declaration of that library, never skipped as
   *  forwarded. Read by module instance and name, as the analysis judges copies. */
  readonly peer: (m: { readonly metadata?: unknown }) => boolean;
  /** What the rules of the judged declaration spend. */
  readonly ruleCost: JudgementRuleCost;
  /** Set for the judgement of evaluated values: the codes of the rules it
   *  judges, and nothing else. */
  readonly onlyRules?: ReadonlySet<string>;
}

let reading: JudgementReading | undefined;

/** `body`, run as a judgement reading its declaration as `judgement` says. */
export function withJudgementReading<T>(judgement: JudgementReading, body: () => T): T {
  const outer = reading;
  reading = judgement;
  try {
    return body();
  } finally {
    reading = outer;
  }
}

/** Whether `m` is the judged declaration of an untrusted judgement, or drawn out of it. */
export function isUntrustedJudgement(m: unknown): boolean {
  return reading?.untrusted === true && isJudgedDeclaration(m);
}

/** The `lang:` an untrusted judged declaration's texts are written in. */
export function untrustedJudgementLang(): string | null {
  return reading?.lang ?? null;
}

/** What the rules judging `m` spend, where it is the judged declaration or drawn
 *  out of it: a rule not checked to its end is then an error at the document. */
export function judgementRuleCost(m: unknown): JudgementRuleCost | undefined {
  return reading !== undefined && isJudgedDeclaration(m) ? reading.ruleCost : undefined;
}

/** The codes of the rules a judgement of evaluated values judges — undefined
 *  for any other run, which judges every one. */
export function onlyRulesJudged(): ReadonlySet<string> | undefined {
  return reading?.onlyRules;
}

/** Whether `m` is a declaration a judgement drew in as a group peer. */
export function isJudgementPeer(m: unknown): boolean {
  return reading !== undefined && typeof m === "object" && m !== null && reading.peer(m);
}

/** Why a root the kernel binds is out of an untrusted judged declaration's scope. */
export const UNTRUSTED_ROOT_REASON =
  "the declaration is a stored document, whose expressions read only the bindings its kind declares and `clock`";

let withheld = false;

/** Whether `m` is the judged declaration while it is withheld from every
 *  co-referrer and co-declared set — the run telling which of another
 *  declaration's findings the judged one takes part in. */
export function judgedWithheld(m: unknown): boolean {
  return withheld && isJudgedDeclaration(m);
}

/** `body`, run with the judged declaration withheld from every co-referrer and
 *  co-declared set. */
export function withJudgedWithheld<T>(body: () => T): T {
  const outer = withheld;
  withheld = true;
  try {
    return body();
  } finally {
    withheld = outer;
  }
}

/** The mark on a finding at another declaration that a relation the judged
 *  declaration joins makes. */
export const JUDGED_RELATION = "judgedRelation";

/** `diagnostic`, marked as a finding a relation the judged declaration joins makes. */
export function judgedRelationFinding(diagnostic: AnalysisDiagnostic): AnalysisDiagnostic {
  return { ...diagnostic, data: { ...((diagnostic.data ?? {}) as Record<string, unknown>), [JUDGED_RELATION]: true } } as AnalysisDiagnostic;
}

/** What tells two findings of one relation group apart. */
export function relationFindingIdentity(diagnostic: AnalysisDiagnostic): string {
  return JSON.stringify([diagnostic.code, diagnostic.severity, diagnostic.message, diagnostic.data ?? null]);
}
