import { isTaggedSentinel } from "@telorun/templating";

const PREVIEW_LENGTH = 80;

/** True for a value the field's own widget cannot hold: an object or a list
 *  where the schema describes a scalar. A tagged scalar is not one. */
export function isUndescribedValue(value: unknown): boolean {
  return typeof value === "object" && value !== null && !isTaggedSentinel(value);
}

function summary(value: object): string {
  if (Array.isArray(value)) return `list of ${value.length} item${value.length === 1 ? "" : "s"}`;
  const count = Object.keys(value).length;
  return `object with ${count} key${count === 1 ? "" : "s"}`;
}

/** Draws a value its field does not describe, read-only: what it is in words and
 *  its JSON, so it can be seen and removed but never overwritten by typing. */
export function UndescribedValue({ value }: { value: object }) {
  // A tagged value reads as its YAML spelling, never the parsed representation.
  const json =
    JSON.stringify(value, (_key, entry: unknown) =>
      isTaggedSentinel(entry) ? `!${entry.engine} ${entry.source}` : entry,
    ) ?? "";
  const preview = json.length > PREVIEW_LENGTH ? `${json.slice(0, PREVIEW_LENGTH)}…` : json;
  return (
    <div
      className="flex min-w-0 flex-col gap-0.5 rounded border border-dashed border-zinc-300 px-3 py-1 text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400"
      data-tooltip={json}
    >
      <span>{summary(value)}</span>
      <code className="truncate font-mono text-[11px]">{preview}</code>
    </div>
  );
}
