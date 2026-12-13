import { KnownValueInput } from "./known-value-input";
import { useKnownValues } from "./use-known-values";
import { CodeField } from "./code-field";
import { useControlAttributes } from "./field-naming";
import { isUndescribedValue, UndescribedValue } from "./undescribed-value";
import type { CelFieldTarget, JsonSchemaProperty } from "./types";

interface ScalarFieldProps {
  prop: JsonSchemaProperty;
  value: unknown;
  kind: string;
  onValueChange: (next: unknown) => void;
  onBlur: () => void;
  /** Where the field sits in its resource, so the engine can list its known values. */
  target?: CelFieldTarget & { path: (string | number)[] };
}

/** Shared input chrome; `disabled:` variants render a server-enforced
 *  (`readOnly`) field as a muted, non-editable control. */
const INPUT_CLASS =
  "w-full rounded border border-zinc-300 bg-white px-3 py-1 text-sm outline-none focus:border-zinc-500 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500";

export function ScalarField({ prop, value, kind, onValueChange, onBlur, target }: ScalarFieldProps) {
  const readOnly = prop.readOnly === true;
  const naming = useControlAttributes();
  const known = useKnownValues(kind === "string" ? target : undefined);

  if (isUndescribedValue(value)) return <UndescribedValue value={value as object} />;

  if (kind === "string" && prop["x-telo-widget"] === "code") {
    return (
      <CodeField prop={prop} value={value} onValueChange={onValueChange} onBlur={onBlur} />
    );
  }

  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    const options = prop.enum.map((option) => String(option));
    const selected = value == null ? "" : String(value);
    return (
      <select
        {...naming}
        value={selected}
        onChange={(e) => onValueChange(e.target.value)}
        onBlur={onBlur}
        disabled={readOnly}
        className={INPUT_CLASS}
      >
        <option value="" disabled>
          Select…
        </option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }

  if (kind === "boolean") {
    // An unset boolean is not `false`: it shows the schema's default, else nothing.
    const unset = typeof value !== "boolean";
    const effective = unset ? prop.default === true : value;
    return (
      <label className="inline-flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
        <input
          {...naming}
          type="checkbox"
          ref={(el) => {
            if (el) el.indeterminate = unset && prop.default === undefined;
          }}
          checked={effective}
          onChange={(e) => onValueChange(e.target.checked)}
          onBlur={onBlur}
          disabled={readOnly}
          className="accent-zinc-700 disabled:cursor-not-allowed dark:accent-zinc-300"
        />
        {/* The VALUE, not a guess at what the field means. "Enabled" read as a
            second label beside the field's own, and was wrong wherever the
            field is not a feature flag — a `when:` predicate above all. */}
        <span
          className={`font-mono text-xs ${unset ? "italic text-zinc-400 dark:text-zinc-500" : "text-zinc-500 dark:text-zinc-400"}`}
        >
          {unset ? (prop.default === undefined ? "unset" : `default: ${String(prop.default)}`) : String(value)}
        </span>
      </label>
    );
  }

  if (kind === "integer" || kind === "number") {
    return (
      <input
        {...naming}
        type="number"
        value={typeof value === "number" || typeof value === "string" ? String(value) : ""}
        onChange={(e) => {
          const raw = e.target.value;
          // An emptied number is unset, never `null`, which no number schema takes.
          if (raw === "") {
            onValueChange(undefined);
            return;
          }
          const parsed = Number(raw);
          onValueChange(Number.isFinite(parsed) ? parsed : undefined);
        }}
        onBlur={onBlur}
        disabled={readOnly}
        className={INPUT_CLASS}
      />
    );
  }

  if (known.values.length > 0) {
    return (
      <KnownValueInput
        values={known.values}
        value={typeof value === "string" ? value : value == null ? "" : String(value)}
        onValueChange={onValueChange}
        onBlur={onBlur}
        disabled={readOnly}
        className={INPUT_CLASS}
      />
    );
  }

  const text = (
    <input
      {...naming}
      type="text"
      value={typeof value === "string" ? value : value == null ? "" : String(value)}
      // Emptied text stays "" — a real value; only Clear removes the key.
      onChange={(e) => onValueChange(e.target.value)}
      onBlur={onBlur}
      disabled={readOnly}
      className={INPUT_CLASS}
    />
  );
  if (!known.error) return text;
  return (
    <>
      {text}
      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
        Known values could not be loaded: {known.error}
      </p>
    </>
  );
}
