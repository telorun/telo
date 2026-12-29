import { InvokeError } from "@telorun/sdk";

/** One finding about a document, as `telo check` reports the same mistake. */
export interface Issue {
  /** A JSON Pointer into the document, `""` for the whole of it. */
  pointer: string;
  code: string;
  /** The code of the violated rule, where the finding is about one. */
  rule?: string;
  message: string;
}

/** A document may give its dashboard no name. */
const called = (dashboard: string) => (dashboard === "" ? "The dashboard" : `The dashboard ${dashboard}`);

export const dashboardInvalid = (dashboard: string, issues: readonly Issue[]) =>
  new InvokeError("ERR_DASHBOARD_INVALID", `${called(dashboard)} is not valid.`, { issues });

/** A dashboard opened to be drawn: the first mistake is in the message, for whoever has the log alone. */
export function dashboardNotDrawable(dashboard: string, issues: readonly Issue[]): InvokeError {
  const [first, ...others] = issues;
  const mistake = first === undefined ? "" : `: ${first.pointer === "" ? "" : `'${first.pointer}': `}${first.message}${others.length > 0 ? ` (and ${others.length} more)` : ""}`;
  return new InvokeError("ERR_DASHBOARD_INVALID", `${called(dashboard)} is not valid${mistake || "."}`, { issues });
}

export const versionConflict = (dashboard: string, expected: number | null, current: number | null) =>
  new InvokeError(
    "ERR_DASHBOARD_VERSION_CONFLICT",
    current === null
      ? `There is no dashboard ${dashboard} to change, so it is not at version ${expected}.`
      : expected === null
        ? `There is a dashboard ${dashboard} already.`
        : `The dashboard ${dashboard} is at version ${current}, not ${expected}.`,
    { dashboard, expected, current },
  );

export const mayNot = (deed: string) => new InvokeError("ERR_DASHBOARD_FORBIDDEN", `You may not ${deed}.`);

/** Says where the entry is named and not its name, which its reader may not know. */
export const mayNotUse = (section: string, pointer: string) => mayNot(`use the entry of the catalog's \`${section}\` named at '${pointer}'`);

export const readOnly = (dashboard: string) =>
  new InvokeError("ERR_DASHBOARD_READ_ONLY", `The dashboard ${dashboard} is declared by the application. Copy it to change it.`);

export const nothingSaved = () =>
  new InvokeError("ERR_DASHBOARD_READ_ONLY", "The application saves no dashboards: its catalog has no `store`.");

export const dashboardNotFound = (dashboard: string) => new InvokeError("ERR_DASHBOARD_NOT_FOUND", `There is no dashboard ${dashboard}.`);

export const versionNotFound = (dashboard: string, version: number) =>
  new InvokeError("ERR_DASHBOARD_NOT_FOUND", `The dashboard ${dashboard} has no version ${version}.`);

/** Something of a dashboard a read names, which this one lacks. */
export const notOnDashboard = (dashboard: string, lacks: string) => new InvokeError("ERR_DASHBOARD_NOT_FOUND", `The dashboard ${dashboard} ${lacks}.`);

export const cursorInvalid = () =>
  new InvokeError("ERR_DASHBOARD_CURSOR_INVALID", "The `cursor` is not one this listing gave. Start again without one.");
