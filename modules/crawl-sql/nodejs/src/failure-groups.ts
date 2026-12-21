import type { FailureExample, FailureSubject, RunFailure } from "@telorun/crawl";

/** One group of a run's failing entries, as the database counts it. */
export interface CountedGroup {
  code: string;
  subject: FailureSubject;
  pages: number;
  /** The instant, in epoch ms, the group's first entry settled. */
  firstAt: number;
}

/** One of a group's first entries, in the group's order. */
export interface RankedExample {
  code: string;
  subject: FailureSubject;
  /** Epoch ms. */
  settledAt: number;
  urlKey: string;
  example: FailureExample;
}

/** A failure group in the run's order, with the instant it opened. */
export interface PlacedFailure {
  failure: RunFailure;
  firstAt: number;
}

const NO_SUBJECT: FailureSubject = { pageType: null, field: null, handler: null, status: null, reason: null, causeCode: null };

function subjectKey(subject: FailureSubject): string {
  return JSON.stringify([subject.pageType, subject.field, subject.handler, subject.status, subject.reason, subject.causeCode]);
}

function hasSubject(subject: FailureSubject): boolean {
  return Object.values(subject).some((member) => member !== null);
}

function groupKey(code: string, subject: FailureSubject): string {
  return `${code}\n${subjectKey(subject)}`;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The run's order: the instant a group opened, then its code, then its subject. */
export function compareGroups(a: { code: string; subject: FailureSubject; firstAt: number }, b: { code: string; subject: FailureSubject; firstAt: number }): number {
  return a.firstAt - b.firstAt || compareText(a.code, b.code) || compareText(subjectKey(a.subject), subjectKey(b.subject));
}

/**
 * The failure groups of a run: the first `groupLimit` groups with a subject, in
 * the run's order, and every code's group with no subject — which also takes
 * the pages of each subject group past the limit and does not count toward it.
 * Each group keeps its first `exampleLimit` pages, oldest first; its `data` is
 * its first page's. `examples` must hold each counted group's first pages (at
 * least one each, as many as `exampleLimit` to keep that many).
 */
export function placeFailures(
  groups: readonly CountedGroup[],
  examples: readonly RankedExample[],
  groupLimit: number,
  exampleLimit: number,
): PlacedFailure[] {
  const subjects = groups.filter((group) => hasSubject(group.subject)).sort(compareGroups);
  const kept = new Set(subjects.slice(0, groupLimit).map((group) => groupKey(group.code, group.subject)));
  const into = (code: string, subject: FailureSubject) => {
    const key = groupKey(code, subject);
    return kept.has(key) ? key : groupKey(code, NO_SUBJECT);
  };
  const placed = new Map<string, { code: string; subject: FailureSubject; pages: number; firstAt: number; ranked: RankedExample[] }>();
  for (const group of groups) {
    const key = into(group.code, group.subject);
    const subject = kept.has(groupKey(group.code, group.subject)) ? group.subject : NO_SUBJECT;
    const entry = placed.get(key);
    if (entry) {
      entry.pages += group.pages;
      entry.firstAt = Math.min(entry.firstAt, group.firstAt);
    } else {
      placed.set(key, { code: group.code, subject, pages: group.pages, firstAt: group.firstAt, ranked: [] });
    }
  }
  for (const ranked of examples) placed.get(into(ranked.code, ranked.subject))?.ranked.push(ranked);
  const out: PlacedFailure[] = [];
  for (const group of placed.values()) {
    const ordered = group.ranked.sort((a, b) => a.settledAt - b.settledAt || compareText(a.urlKey, b.urlKey));
    const first = ordered[0];
    if (!first) throw new Error(`Failure group '${group.code}' has no first page to take its data from.`);
    out.push({
      firstAt: group.firstAt,
      failure: {
        code: group.code,
        ...group.subject,
        pages: group.pages,
        data: first.example.data,
        examples: ordered.slice(0, exampleLimit).map((ranked) => ranked.example),
      },
    });
  }
  return out.sort((a, b) => compareGroups(placement(a), placement(b)));
}

export function placement(placed: PlacedFailure): { code: string; subject: FailureSubject; firstAt: number } {
  return { code: placed.failure.code, subject: subjectOf(placed.failure), firstAt: placed.firstAt };
}

export function subjectOf(value: FailureSubject): FailureSubject {
  return {
    pageType: value.pageType,
    field: value.field,
    handler: value.handler,
    status: value.status,
    reason: value.reason,
    causeCode: value.causeCode,
  };
}
