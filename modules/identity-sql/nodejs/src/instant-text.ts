/** An instant as either engine writes a timestamp column as text. */
const INSTANT_TEXT = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-](0\d|1[0-5])(:[0-5]\d)?)$/;

/** Whether a cursor's text is an instant a statement can bind. */
export function isInstantText(text: string): boolean {
  const day = INSTANT_TEXT.exec(text)?.[1];
  if (day === undefined) return false;
  // A date that does not exist would roll over to another one.
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}
