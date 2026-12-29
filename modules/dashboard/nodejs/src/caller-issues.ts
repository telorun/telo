import { InvokeError } from "@telorun/sdk";
import type { CatalogKey, CatalogSection } from "./catalog-keys.js";
import { dashboardInvalid, mayNotUse, type Issue } from "./dashboard-refusals.js";
import { outward, panelAt, type PreparedDocument } from "./document-judge.js";

/** The codes of one refusal: as a finding about the document, and as the failure of a panel. */
const FORBIDDEN = { issue: "DASHBOARD_FORBIDDEN", failure: "ERR_DASHBOARD_FORBIDDEN" } as const;

/** A panel that cannot be drawn for a caller, by the pointer of its place. */
export interface FailingPanel {
  readonly pointer: string;
  readonly issues: readonly Issue[];
  /** `ERR_DASHBOARD_FORBIDDEN` where all that may be said is that the caller may not use what it needs, else `ERR_DASHBOARD_INVALID`. */
  readonly code: string;
  readonly message: string;
}

export const failingPanel = (dashboard: string, { issues, code, message }: FailingPanel): InvokeError =>
  code === FORBIDDEN.failure ? new InvokeError(code, message) : dashboardInvalid(dashboard, issues);

/** What one caller may read of the mistakes in a document. */
export interface CallerIssues {
  readonly issues: readonly Issue[];
  readonly failing: readonly FailingPanel[];
}

/** What is asked for one caller. */
interface CallerUses {
  readonly entries: (section: CatalogSection) => Readonly<Record<string, unknown>>;
  mayUse(key: CatalogKey): Promise<boolean>;
}

/**
 * A mistake about an entry its reader may not use would name its fields, so
 * where a part of the document names one, all it says is that. Nor does the
 * list of what a key could have been name any other entry.
 */
export async function callerIssues({ keys, issues, drawable }: PreparedDocument, { entries, mayUse }: CallerUses): Promise<CallerIssues> {
  if (issues.length === 0) return { issues: [], failing: [] };
  const asked = new Map<string, Promise<boolean>>();
  const allowed = (key: CatalogKey): Promise<boolean> => {
    const entry = `${key.section}/${key.key}`;
    const answer = asked.get(entry) ?? mayUse(key);
    asked.set(entry, answer);
    return answer;
  };

  /** The first slot of each part that names an entry the caller may not use. */
  const forbidden = new Map<string, Issue>();
  for (const [pointer, key] of keys) {
    const part = partAt(pointer);
    if (!forbidden.has(part) && !(await allowed(key))) forbidden.set(part, { pointer, code: FORBIDDEN.issue, message: mayNotUse(key.section, pointer).message });
  }

  const offered = new Map<CatalogSection, string>();
  for (const { offers } of issues) {
    if (offers === undefined || offered.has(offers)) continue;
    const listed = Object.keys(entries(offers));
    const usable: string[] = [];
    for (const key of listed) if (await allowed({ section: offers, key })) usable.push(key);
    offered.set(offers, usable.length > 0 ? `It has ${usable.join(", ")}.` : listed.length > 0 ? "You may use none of its entries." : "It has none.");
  }

  /** A panel within a repeat reads its value, so what it may say is what may be said of the repeat too. */
  const seen = ({ offers, ...issue }: PreparedDocument["issues"][number]): Issue => {
    for (const place of outward(partAt(issue.pointer))) if (forbidden.has(place)) return forbidden.get(place)!;
    return offers === undefined ? issue : { ...issue, message: `${issue.message} ${offered.get(offers)}` };
  };
  const seenOf = (found: PreparedDocument["issues"]): Issue[] => [...new Set(found.map(seen))];
  return {
    issues: seenOf(issues),
    failing: (drawable?.failing ?? []).map((panel) => {
      const own = seenOf(panel.issues);
      const code = own.every((issue) => issue.code === FORBIDDEN.issue) ? FORBIDDEN.failure : "ERR_DASHBOARD_INVALID";
      return { pointer: panel.pointer, issues: own, code, message: own.map(({ message }) => message).join(" ") };
    }),
  };
}

/** The panel, filter or control a pointer is in; the pointer itself anywhere else. */
const partAt = (pointer: string): string => panelAt(pointer) ?? /^\/(?:filters|controls)\/\d+/.exec(pointer)?.[0] ?? pointer;
