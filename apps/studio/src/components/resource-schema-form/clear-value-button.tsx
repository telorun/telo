/** The one way to unset an optional field: the key leaves the manifest. Emptying
 *  a text box is an edit and keeps the key; only this removes it. */
export function ClearValueButton({
  label,
  onClear,
  onBlur,
}: {
  label: string;
  onClear: () => void;
  onBlur?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClear}
      onBlur={onBlur}
      aria-label={`Clear ${label}`}
      className="ml-auto shrink-0 whitespace-nowrap text-xs text-red-500 hover:underline"
      data-tooltip="Clear this field"
    >
      Clear
    </button>
  );
}

/** Whether a field takes the Clear button: optional, and holding a value. */
export function isClearable(required: boolean, value: unknown): boolean {
  return !required && value !== undefined;
}
