import { appendConcreteKey } from "@telorun/sdk";
import { isRecord } from "../../lib/utils";
import { getCelEvalMode, type CelEvalMode } from "./cel-utils";
import { buildMemberDefaultValue } from "./default-value";
import { FieldControl, fieldKindLabel, ownsLabel } from "./field-control";
import { childControlIdOf, useFieldIdPrefix } from "./field-naming";
import { orderedFields } from "./field-order";
import { resolveField, SchemaScopeContext, useSchemaScope } from "./schema-scope";
import type { RefResolver } from "./ref-candidates";
import { SeverityDot, type FieldDiagnostic } from "./field-diagnostics";
import type {
  CelFieldTarget,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";

interface ArrayObjectFieldProps {
  rootFieldName: string;
  fieldPath: string;
  /** The shape of one entry, its references followed. */
  itemSchema: JsonSchemaProperty;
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
}

function setObjectChild(
  source: Record<string, unknown>,
  key: string,
  next: unknown,
): Record<string, unknown> | undefined {
  const updated: Record<string, unknown> = { ...source };
  if (next === undefined || next === null || next === "") {
    delete updated[key];
  } else {
    updated[key] = next;
  }
  return Object.keys(updated).length > 0 ? updated : undefined;
}

export function ArrayObjectField({
  rootFieldName,
  fieldPath,
  itemSchema,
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
}: ArrayObjectFieldProps) {
  const listScope = useSchemaScope();
  const idPrefix = useFieldIdPrefix();
  const entries = Array.isArray(value) ? value : [];
  const itemProperties = itemSchema.properties ?? {};
  const itemRequired = new Set(itemSchema.required ?? []);

  const buildDefaultItem = (): Record<string, unknown> => {
    const next: Record<string, unknown> = {};
    for (const [itemName, writtenItemProp] of Object.entries(itemProperties)) {
      const itemProp = resolveField(writtenItemProp, { ...listScope, holder: undefined }).prop;
      if (!itemRequired.has(itemName) && itemProp.default === undefined) continue;
      const initial = buildMemberDefaultValue(itemProp, resolvedResources, registry);
      if (initial !== undefined) next[itemName] = initial;
    }
    return next;
  };

  const address = addressPath ?? fieldPath;
  return (
    <div className="flex flex-col gap-2">
      {entries.map((entry, index) => {
        const entryValue = isRecord(entry) ? entry : {};
        const scope = { ...listScope, holder: entryValue };
        return (
          <div
            key={`${fieldPath}[${index}]`}
            className="rounded border border-zinc-200 p-2 dark:border-zinc-700"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Item {index + 1}
                {/* Which ITEM, before the fields inside it — a list of ten rows
                    is otherwise a search for the one that is wrong. */}
                <SeverityDot diagnostics={fieldDiagnostics} fieldPath={`${address}[${index}]`} />
              </span>
              <button
                type="button"
                onClick={() => onValueChange(entries.filter((_, rowIndex) => rowIndex !== index))}
                onBlur={() => onFieldBlur?.(rootFieldName)}
                className="rounded px-2 py-1 text-xs text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                Remove
              </button>
            </div>

            <SchemaScopeContext.Provider value={scope}>
              <div className="flex flex-col gap-2">
                {orderedFields(
                  Object.entries(itemProperties).map(([itemName, writtenItemProp]) => ({
                    name: itemName,
                    written: writtenItemProp,
                    prop: resolveField(writtenItemProp, scope).prop,
                  })),
                  itemRequired,
                  entryValue,
                ).map(({ name: itemName, written: writtenItemProp }) => {
                  const itemField = resolveField(writtenItemProp, scope);
                  const itemProp = itemField.prop;
                  const itemValue = entryValue[itemName];
                  const itemKind = fieldKindLabel(itemField);
                  const itemLabel =
                    typeof itemProp.title === "string" ? itemProp.title : itemName;
                  const itemOwnsLabel = ownsLabel(itemProp, getCelEvalMode(itemProp, rootCelEval));

                  return (
                    <div key={appendConcreteKey(`${fieldPath}[${index}]`, itemName)} className="flex flex-col gap-1">
                      {!itemOwnsLabel && (
                        <label
                          htmlFor={childControlIdOf(idPrefix, `${fieldPath}[${index}]`, itemName)}
                          className="text-xs font-medium text-zinc-600 dark:text-zinc-400"
                        >
                          {itemLabel}
                          {itemRequired.has(itemName) ? (
                            <span className="ml-1 text-red-500">*</span>
                          ) : null}
                          {itemKind ? (
                            <span className="ml-1 text-zinc-400 dark:text-zinc-600">({itemKind})</span>
                          ) : null}
                          <SeverityDot
                            diagnostics={fieldDiagnostics}
                            fieldPath={appendConcreteKey(`${address}[${index}]`, itemName)}
                          />
                        </label>
                      )}
                      <FieldControl
                        rootFieldName={rootFieldName}
                        fieldPath={appendConcreteKey(`${fieldPath}[${index}]`, itemName)}
                        prop={writtenItemProp}
                        value={itemValue}
                        onValueChange={(next) => {
                          const updated = [...entries];
                          const nextItem = setObjectChild(entryValue, itemName, next);
                          updated[index] = nextItem ?? {};
                          onValueChange(updated);
                        }}
                        onFieldBlur={onFieldBlur}
                        onErrorChange={onErrorChange}
                        resolvedResources={resolvedResources}
                        rootCelEval={rootCelEval}
                        onSelectResource={onSelectResource}
                        onOpenInline={onOpenInline}
                        onMoveDeclaration={onMoveDeclaration}
                        celTarget={celTarget}
                        fieldDiagnostics={fieldDiagnostics}
                        addressPath={appendConcreteKey(`${address}[${index}]`, itemName)}
                        typeKinds={typeKinds}
                        registry={registry}
                        label={itemLabel}
                        required={itemRequired.has(itemName)}
                      />
                    </div>
                  );
                })}
              </div>
            </SchemaScopeContext.Provider>
          </div>
        );
      })}

      <button
        type="button"
        onClick={() => onValueChange([...entries, buildDefaultItem()])}
        onBlur={() => onFieldBlur?.(rootFieldName)}
        className="self-start rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        + Add item
      </button>
    </div>
  );
}
