import { FieldHelp } from "./field-help";
import { appendConcreteKey } from "@telorun/sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { TrashIcon } from "lucide-react";
import { sameManifestValue } from "../../lib/manifest-value-equality";
import { isRecord } from "../../lib/utils";
import type { CelEvalMode } from "./cel-utils";
import { buildEditorDefaultValue } from "./default-value";
import { FieldControl } from "./field-control";
import type { RefResolver } from "./ref-candidates";
import { resolveField, SchemaScopeContext, useSchemaScope } from "./schema-scope";
import { SeverityDot, worstUnder, type FieldDiagnostic } from "./field-diagnostics";
import type {
  CelFieldTarget,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";

interface MapFieldProps {
  rootFieldName: string;
  fieldPath: string;
  prop: JsonSchemaProperty;
  value: unknown;
  onValueChange: (next: unknown) => void;
  onFieldBlur?: (name: string) => void;
  onErrorChange?: (fieldPath: string, hasError: boolean) => void;
  resolvedResources: ResolvedResourceOption[];
  rootCelEval?: CelEvalMode | null;
  onSelectResource?: (kind: string, name: string) => void;
  onOpenInline?: (fieldPath: string, kind: string) => void;
  /** Moves the declaration at a ref slot across the named/inline boundary.
   *  Threaded beside `onOpenInline` — both address a slot by its field path. */
  onMoveDeclaration?: (fieldPath: string, direction: "extract" | "inline") => void;
  celTarget?: CelFieldTarget;
  fieldDiagnostics?: FieldDiagnostic[];
  addressPath?: string;
  typeKinds?: TypeKindOption[];
  registry?: RefResolver | null;
  label?: string;
  required?: boolean;
  /** Render each entry inline: an aligned key column plus the value object's
   *  fields on one horizontal row. An editor layout choice set by the consumer,
   *  not a schema concern. */
  flat?: boolean;
  /** Open on first render even when entries are written. */
  defaultOpen?: boolean;
  /** Drawn without the collapsible header — an argument map with no typed contract. */
  bare?: boolean;
}

interface Row {
  id: string;
  key: string;
  value: unknown;
}

type RowError = "empty" | "duplicate" | "pattern" | null;

/** Same keys in the same order, holding the same values — an order the outside
 *  changed is one the rows follow. */
function sameEntries(a: unknown, b: unknown): boolean {
  if (!sameManifestValue(a, b)) return false;
  if (!isRecord(a) || !isRecord(b)) return true;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const other = Object.keys(b).filter((key) => b[key] !== undefined);
  return keys.every((key, index) => key === other[index]);
}

function isPlainSchema(value: unknown): value is JsonSchemaProperty {
  return isRecord(value);
}

export function MapField({
  rootFieldName,
  fieldPath,
  prop,
  value,
  onValueChange,
  onFieldBlur,
  onErrorChange,
  resolvedResources,
  rootCelEval,
  onSelectResource,
  onOpenInline,
  onMoveDeclaration,
  celTarget,
  fieldDiagnostics = [],
  addressPath,
  typeKinds,
  registry,
  label,
  required,
  bare = false,
  flat = false,
  defaultOpen = false,
}: MapFieldProps) {
  const valueSchema: JsonSchemaProperty = isPlainSchema(prop.additionalProperties)
    ? prop.additionalProperties
    : {};
  const scope = { ...useSchemaScope(), holder: isRecord(value) ? value : {} };
  const keyPattern = prop.propertyNames?.pattern;
  const keyRegex = useMemo(() => {
    if (typeof keyPattern !== "string" || keyPattern.length === 0) return null;
    try {
      return new RegExp(keyPattern);
    } catch {
      return null;
    }
  }, [keyPattern]);

  const counterRef = useRef(0);
  const newId = (): string => `r${++counterRef.current}`;

  const deriveRows = (source: unknown): Row[] => {
    if (!isRecord(source)) return [];
    return Object.entries(source).map(([key, value]) => ({ id: newId(), key, value }));
  };

  /** A row stays the same row through an outside change: rows are matched to the
   *  new value by key, and a row nothing could commit (empty, duplicate or
   *  refused key) is the user's work in progress and is kept. */
  const reconcileRows = (previous: Row[], source: unknown): Row[] => {
    const free = [...previous];
    const matched: Row[] = isRecord(source)
      ? Object.entries(source).map(([key, entryValue]) => {
          const at = free.findIndex((row) => row.key === key);
          if (at < 0) return { id: newId(), key, value: entryValue };
          const [row] = free.splice(at, 1);
          return { ...row, value: entryValue };
        })
      : [];
    const keys = new Set(matched.map((row) => row.key));
    const draft = free.filter(
      (row) => row.key === "" || keys.has(row.key) || (keyRegex !== null && !keyRegex.test(row.key)),
    );
    return [...matched, ...draft];
  };

  const address = addressPath ?? fieldPath;
  const addressOf = (key: string) => appendConcreteKey(address, key);
  const [rows, setRows] = useState<Row[]>(() => deriveRows(value));

  const lastEmittedRef = useRef<unknown>(value);
  useEffect(() => {
    if (sameEntries(value, lastEmittedRef.current)) return;
    lastEmittedRef.current = value;
    setRows((previous) => reconcileRows(previous, value));
    // Only `value` decides a resync; the closures read counterRef and the key
    // pattern, which do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const rowErrors = useMemo<Record<string, RowError>>(() => {
    const errors: Record<string, RowError> = {};
    const seenKey = new Map<string, string>();
    for (const row of rows) {
      if (row.key === "") {
        errors[row.id] = "empty";
        continue;
      }
      const firstId = seenKey.get(row.key);
      if (firstId !== undefined) {
        errors[row.id] = "duplicate";
        continue;
      }
      seenKey.set(row.key, row.id);
      if (keyRegex && !keyRegex.test(row.key)) {
        errors[row.id] = "pattern";
        continue;
      }
      errors[row.id] = null;
    }
    return errors;
  }, [rows, keyRegex]);

  const hasErrors = useMemo(
    () => Object.values(rowErrors).some((err) => err !== null),
    [rowErrors],
  );

  // Cleanup contract: every `true` reported via `onErrorChange` MUST be paired
  // with a `false` on transition, fieldPath change, and unmount. The aggregator
  // in `ResourceSchemaForm` is keyed by `fieldPath`; a leaked `true` latches
  // `hasFormErrors` and silently freezes saves.
  const lastReportedRef = useRef(false);
  const lastPathRef = useRef(fieldPath);
  useEffect(() => {
    if (lastPathRef.current !== fieldPath) {
      onErrorChange?.(lastPathRef.current, false);
      lastPathRef.current = fieldPath;
      lastReportedRef.current = false;
    }
    if (lastReportedRef.current !== hasErrors) {
      onErrorChange?.(fieldPath, hasErrors);
      lastReportedRef.current = hasErrors;
    }
  }, [fieldPath, hasErrors, onErrorChange]);

  useEffect(() => {
    return () => {
      if (lastReportedRef.current) {
        onErrorChange?.(lastPathRef.current, false);
      }
    };
    // Intentional: emit `false` on unmount only, with the latest path/state
    // captured via refs above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function emitFromRows(nextRows: Row[]) {
    const next: Record<string, unknown> = {};
    const seen = new Set<string>();
    for (const row of nextRows) {
      if (row.key === "") continue;
      if (seen.has(row.key)) continue;
      if (keyRegex && !keyRegex.test(row.key)) continue;
      next[row.key] = row.value;
      seen.add(row.key);
    }
    lastEmittedRef.current = next;
    onValueChange(next);
  }

  function handleAdd() {
    const nextRows: Row[] = [
      ...rows,
      {
        id: newId(),
        key: "",
        value: buildEditorDefaultValue(
          resolveField(valueSchema, scope).prop,
          resolvedResources,
          registry,
        ),
      },
    ];
    setRows(nextRows);
    // No emit — empty key is invalid, so the row exists in UI only until the
    // user types a committable key.
  }

  function handleRemove(id: string) {
    const nextRows = rows.filter((row) => row.id !== id);
    setRows(nextRows);
    emitFromRows(nextRows);
  }

  function handleRename(id: string, nextKey: string) {
    const nextRows = rows.map((row) => (row.id === id ? { ...row, key: nextKey } : row));
    setRows(nextRows);
    emitFromRows(nextRows);
  }

  function handleValueChange(id: string, nextValue: unknown) {
    const nextRows = rows.map((row) => (row.id === id ? { ...row, value: nextValue } : row));
    setRows(nextRows);
    emitFromRows(nextRows);
  }

  function handleClear() {
    setRows([]);
    lastEmittedRef.current = undefined;
    onValueChange(undefined);
  }

  const triggerTitle =
    (typeof prop.title === "string" ? prop.title : undefined) ?? label ?? "map";
  const description = typeof prop.description === "string" ? prop.description : undefined;
  const canClear = !required && rows.length > 0;
  const entryCount = rows.length;
  // When `flat`, pair the key column into the entry's horizontal row (see
  // ObjectField) with an aligned label, so the whole entry reads as one labeled
  // line instead of key-above, fields-beside.
  const flatEntry = flat;

  return (
    <CollapsiblePrimitive.Root
      // Open when there is something wrong inside: a message the user has to go
      // looking for is barely better than no message. `defaultOpen`, so it only
      // seeds the initial state and a deliberate collapse still holds.
      {...(bare
        ? { open: true }
        : {
            defaultOpen:
              defaultOpen || entryCount === 0 || required === true || worstUnder(fieldDiagnostics, address) != null,
          })}
      className={bare ? "min-w-0" : "group min-w-0 rounded border border-zinc-200 dark:border-zinc-800"}
    >
      {bare ? (
        <div className="mb-2 flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">
          <span>
            {triggerTitle}
            {required === true && <span className="ml-1 text-red-500">*</span>}
          </span>
          {description && <FieldHelp text={description} label={triggerTitle} />}
        </div>
      ) : (
      <div className="flex items-stretch">
        <CollapsiblePrimitive.Trigger className="flex min-w-0 flex-1 items-center overflow-hidden gap-2 px-2 py-1 text-left text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60">
          <span
            aria-hidden="true"
            className="w-3 text-zinc-500 group-data-[state=open]:hidden dark:text-zinc-500"
          >
            ▸
          </span>
          <span
            aria-hidden="true"
            className="hidden w-3 text-zinc-500 group-data-[state=open]:inline dark:text-zinc-500"
          >
            ▾
          </span>
          <span className="max-w-full shrink-0 truncate" data-tooltip={triggerTitle}>
            {triggerTitle}
            {required === true && <span className="ml-1 text-red-500">*</span>}
          </span>
          <span className="ml-auto shrink-0 whitespace-nowrap pl-2 text-xs font-normal text-zinc-400 dark:text-zinc-500">
            {entryCount} entr{entryCount === 1 ? "y" : "ies"}
          </span>
        </CollapsiblePrimitive.Trigger>
        {description && (
          <span className="flex shrink-0 items-center px-1.5">
            <FieldHelp text={description} label={triggerTitle} />
          </span>
        )}
        {canClear && (
          <button
            type="button"
            onClick={handleClear}
            onBlur={() => onFieldBlur?.(rootFieldName)}
            className="shrink-0 whitespace-nowrap border-l border-zinc-200 px-2 text-xs text-red-500 hover:bg-red-50 dark:border-zinc-800 dark:hover:bg-red-950/40"
            data-tooltip="Clear all entries"
          >
            Clear
          </button>
        )}
      </div>
      )}
      <CollapsiblePrimitive.Content
        className={bare ? "flex flex-col gap-2" : "flex flex-col gap-2 border-t border-zinc-200 p-2 dark:border-zinc-800"}
      >
        {rows.map((row) => {
          const err = rowErrors[row.id] ?? null;
          const errorMessage =
            err === "empty"
              ? "Key cannot be empty"
              : err === "duplicate"
                ? "Duplicate key"
                : err === "pattern"
                  ? `Key must match pattern ${keyPattern}`
                  : undefined;
          const keySizing = flatEntry ? "px-3 py-1 text-sm" : "px-2 py-0.5 text-xs";
          const keyInputClass = `w-full rounded border bg-white outline-none focus:border-zinc-500 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400 ${keySizing} ${
            err
              ? "border-red-500 dark:border-red-500"
              : "border-zinc-300 dark:border-zinc-700"
          }`;
          const errorId = errorMessage ? `${fieldPath}-${row.id}-error` : undefined;
          return (
            <div
              key={row.id}
              className={
                flatEntry
                  ? "flex flex-wrap items-start gap-2 rounded border border-zinc-100 p-2 dark:border-zinc-800/60"
                  : "flex items-start gap-2 rounded border border-zinc-100 p-2 dark:border-zinc-800/60"
              }
            >
              <div
                className={
                  flatEntry
                    ? "flex min-w-28 max-w-full flex-1 flex-col gap-0.5 [&_input]:min-w-0"
                    : "flex min-w-0 flex-1 flex-col gap-0.5"
                }
              >
                {flatEntry && (
                  <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    name
                    <span className="ml-1 text-zinc-400 dark:text-zinc-600">(string)</span>
                    {/* On the KEY, since that is what names the entry — an
                        analyzer path addresses a map by it. */}
                    <SeverityDot
                      diagnostics={fieldDiagnostics}
                      fieldPath={addressOf(row.key)}
                    />
                  </label>
                )}
                <input
                  type="text"
                  value={row.key}
                  onChange={(e) => handleRename(row.id, e.target.value)}
                  onBlur={() => onFieldBlur?.(rootFieldName)}
                  className={keyInputClass}
                  placeholder="key"
                  aria-label={`${triggerTitle} entry key`}
                  data-tooltip={errorMessage}
                  aria-invalid={err !== null}
                  aria-describedby={errorId}
                />
                {errorMessage && (
                  <p
                    id={errorId}
                    role="alert"
                    className="text-xs text-red-500 dark:text-red-400"
                  >
                    {errorMessage}
                  </p>
                )}
              </div>
              <div className={flatEntry ? "min-w-0 flex-[3]" : "min-w-0 flex-[2]"}>
                <SchemaScopeContext.Provider value={scope}>
                  <FieldControl
                    rootFieldName={rootFieldName}
                    fieldPath={appendConcreteKey(fieldPath, row.id)}
                    // The KEY, not the row id: a manifest addresses a map entry by
                    // its key, while the id exists so renaming one does not
                    // remount the row. Two questions, two answers.
                    addressPath={addressOf(row.key)}
                    prop={valueSchema}
                    value={row.value}
                    onValueChange={(next) => handleValueChange(row.id, next)}
                    onFieldBlur={onFieldBlur}
                    onErrorChange={onErrorChange}
                    resolvedResources={resolvedResources}
                    rootCelEval={rootCelEval}
                    onSelectResource={onSelectResource}
                    onOpenInline={onOpenInline}
                    onMoveDeclaration={onMoveDeclaration}
                    celTarget={celTarget}
                    fieldDiagnostics={fieldDiagnostics}
                    typeKinds={typeKinds}
                    registry={registry}
                    flat={flatEntry}
                    accessibleName={`${triggerTitle} ${row.key || "new entry"}`}
                  />
                </SchemaScopeContext.Provider>
              </div>
              <button
                type="button"
                onClick={() => handleRemove(row.id)}
                onBlur={() => onFieldBlur?.(rootFieldName)}
                className="shrink-0 rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                data-tooltip="Remove entry"
                aria-label="Remove entry"
              >
                <TrashIcon className="size-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={handleAdd}
          onBlur={() => onFieldBlur?.(rootFieldName)}
          className="self-start rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          + Add entry
        </button>
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  );
}
