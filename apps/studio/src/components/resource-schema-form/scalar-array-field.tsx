import { Trash2 as TrashIcon } from "lucide-react";
import type { CelEvalMode } from "./cel-utils";
import { buildEditorDefaultValue } from "./default-value";
import { FieldControl } from "./field-control";
import type { RefResolver } from "./ref-candidates";
import { SchemaScopeContext, useSchemaScope } from "./schema-scope";
import type { FieldDiagnostic } from "./field-diagnostics";
import type {
  CelFieldTarget,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";

interface ScalarArrayFieldProps {
  rootFieldName: string;
  fieldPath: string;
  /** The shape of one item, its references followed. */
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
  /** The field's label, naming each item's control. */
  label?: string;
}

/** Renders an array of scalar items (string/number/boolean/enum). Each item is
 *  routed back through `FieldControl`, so per-item widgets — including
 *  `x-telo-widget: code` and CEL evaluation — work the same as a standalone
 *  scalar field. Generic: any scalar-item array opts in by virtue of its
 *  schema; not specific to any resource kind. */
export function ScalarArrayField({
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
  fieldDiagnostics,
  addressPath,
  typeKinds,
  registry,
  label,
}: ScalarArrayFieldProps) {
  const scope = { ...useSchemaScope(), holder: undefined };
  const entries = Array.isArray(value) ? value : [];

  return (
    <SchemaScopeContext.Provider value={scope}>
      <div className="flex flex-col gap-2">
        {entries.map((entry, index) => (
          <div key={`${fieldPath}[${index}]`} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <FieldControl
                rootFieldName={rootFieldName}
                fieldPath={`${fieldPath}[${index}]`}
                prop={itemSchema}
                value={entry}
                onValueChange={(next) => {
                  const updated = [...entries];
                  updated[index] = next;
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
                addressPath={`${addressPath ?? fieldPath}[${index}]`}
                typeKinds={typeKinds}
                registry={registry}
                accessibleName={`${label ?? rootFieldName} item ${index + 1}`}
              />
            </div>
            <button
              type="button"
              onClick={() => onValueChange(entries.filter((_, rowIndex) => rowIndex !== index))}
              onBlur={() => onFieldBlur?.(rootFieldName)}
              className="mt-1 rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
              data-tooltip="Remove item"
              aria-label={`Remove item ${index + 1}`}
            >
              <TrashIcon className="size-3" />
            </button>
          </div>
        ))}

        <button
          type="button"
          onClick={() =>
            onValueChange([
              ...entries,
              buildEditorDefaultValue(itemSchema, resolvedResources, registry),
            ])
          }
          onBlur={() => onFieldBlur?.(rootFieldName)}
          className="self-start rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          + Add item
        </button>
      </div>
    </SchemaScopeContext.Provider>
  );
}
