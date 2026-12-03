import type { DateRangeInputProps } from "../../contract/ui-react-controls.js";
import { invalidMark } from "./shared.js";

/** The two days of a range, typed. */
export function DateRangeInput({ size, id, label, describedBy, invalid, required, disabled, fromLabel, toLabel, value, onChange }: DateRangeInputProps) {
  const date = (end: "from" | "to") => (
    <input
      data-telo-part={`date-range-${end}`}
      id={`${id}-${end}`}
      type="date"
      autoComplete="off"
      aria-invalid={invalid ? true : undefined}
      aria-required={required ? true : undefined}
      disabled={disabled}
      value={value[end]}
      onChange={(event) => onChange({ ...value, [end]: event.target.value })}
    />
  );
  return (
    <div data-telo-part="date-range" id={id} role="group" aria-label={label} aria-describedby={describedBy || undefined} data-invalid={invalidMark(invalid)} data-size={size}>
      <label data-telo-part="label" htmlFor={`${id}-from`}>
        {fromLabel}
      </label>
      {date("from")}
      <label data-telo-part="label" htmlFor={`${id}-to`}>
        {toLabel}
      </label>
      {date("to")}
    </div>
  );
}
