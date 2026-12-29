/** The key of the address holding the dashboard a page made. No parameter begins so. */
const MADE = "-dashboard";

/** The address of the page once the dashboard it made is saved. */
export const madeAddress = (dashboard: string): string => `?${new URLSearchParams([[MADE, dashboard]])}`;

/** Which dashboard a page of the editor changes, and which it begins from. What it made already goes before both. */
export function editedAt(search: string, dashboard: string | undefined, copy: boolean): { readonly name?: string; readonly copyOf?: string } {
  const made = new URLSearchParams(search).get(MADE);
  if (made !== null) return { name: made };
  return copy ? { copyOf: dashboard } : { name: dashboard };
}

/** The values the address gives the parameters a dashboard declares. */
export const parametersIn = (search: string, declared: Readonly<Record<string, unknown>>): Record<string, string> => Object.fromEntries([...new URLSearchParams(search)].filter(([key]) => Object.hasOwn(declared, key)));
