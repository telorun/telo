import { appendConcreteKey } from "@telorun/sdk";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { isRecord } from "../../lib/utils";
import { getCelEvalMode, type CelEvalMode } from "./cel-utils";
import { FieldControl, fieldKindLabel, ownsLabel } from "./field-control";
import { childControlIdOf, useFieldIdPrefix } from "./field-naming";
import { orderedFields } from "./field-order";
import { resolveField, SchemaScopeContext, useSchemaScope } from "./schema-scope";
import { callInputsShape } from "./call-inputs";
import { isCanvasDrawn } from "./canvas-drawn";
import { ClearValueButton, isClearable } from "./clear-value-button";
import { FieldHelp } from "./field-help";
import { isRetryPolicy } from "./retry-policy";
import { resolveSiblingTypedProp } from "./sibling-typed-field";
import type { TagMemory } from "./value-tag-field";
import type { RefResolver } from "./ref-candidates";
import { UndeclaredEntries, undeclaredEntries } from "./undeclared-entries";
import { SeverityDot, worstUnder, type FieldDiagnostic } from "./field-diagnostics";
import type {
  CelFieldTarget,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";

interface ObjectFieldProps {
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
  /** Manifest address of this object; children compose theirs from it. */
  addressPath?: string;
  typeKinds?: TypeKindOption[];
  registry?: RefResolver | null;
  /** Fallback for the collapsible trigger title when the schema has no
   *  `title`. Passed in by the parent (the property name it would otherwise
   *  have rendered as a label). */
  label?: string;
  /** Whether this field is required by the parent schema. When false, the
   *  header exposes a Clear button that unsets the whole object. */
  required?: boolean;
  /** Render the fields inline in a horizontal wrapping row instead of behind a
   *  collapsible accordion. An editor layout choice, not a schema concern — set
   *  by the consumer (e.g. the module-root variables/secrets form). */
  flat?: boolean;
  /** With `flat`: one field per line instead of a wrapping row. */
  stacked?: boolean;
  /** Drawn without the collapsible header: its title, then its fields — an
   *  argument map, which is the thing a call is about. */
  bare?: boolean;
  /** Members the caller draws itself; not drawn here, and still declared. */
  omitMembers?: readonly string[];
  /** Each member's value-tag memory, where a caller draws its picker too. */
  memberTagMemory?: (member: string) => TagMemory;
}

function setObjectChild(
  source: Record<string, unknown>,
  key: string,
  next: unknown,
): Record<string, unknown> | undefined {
  const updated: Record<string, unknown> = { ...source };
  // Only Clear removes a key; an emptied text box keeps `""`, as at the top level.
  if (next === undefined || next === null) {
    delete updated[key];
  } else {
    updated[key] = next;
  }
  return Object.keys(updated).length > 0 ? updated : undefined;
}

export function ObjectField({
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
  flat = false,
  stacked = false,
  bare = false,
  omitMembers,
  memberTagMemory,
}: ObjectFieldProps) {
  const objectValue = isRecord(value) ? value : {};
  const scope = { ...useSchemaScope(), holder: objectValue };
  const objectRequired = new Set(prop.required ?? []);
  const properties = prop.properties ?? {};
  const propertyCount = Object.keys(properties).length;
  const triggerTitle =
    (typeof prop.title === "string" ? prop.title : undefined) ?? label ?? "object";
  const canClear = !required && value !== undefined && value !== null;
  const description = typeof prop.description === "string" ? prop.description : undefined;

  const address = addressPath ?? fieldPath;
  const idPrefix = useFieldIdPrefix();
  const build = (childName: string, rawChildProp: JsonSchemaProperty, labelled: boolean) => {
    if (isCanvasDrawn(rawChildProp) || omitMembers?.includes(childName)) return [];
    // Same resolution the form root performs, so a sibling-typed field behaves
    // identically at any depth.
    const field = resolveField(rawChildProp, scope);
    const siblingProp = resolveSiblingTypedProp(field.prop, objectValue);
    if (!siblingProp) return [];
    const call = callInputsShape(childName, siblingProp, properties, objectValue, resolvedResources, registry);
    const childProp = call?.prop ?? siblingProp;
    const childValue = objectValue[childName];
    const childKind = fieldKindLabel({ ...field, prop: childProp });
    const childLabel = typeof childProp.title === "string" ? childProp.title : childName;
    const childOwnsLabel = ownsLabel(childProp, getCelEvalMode(childProp, rootCelEval));

    const element = (
      <div
        key={appendConcreteKey(fieldPath, childName)}
        className={flat ? "flex min-w-28 max-w-full flex-1 flex-col gap-0.5 [&_input]:min-w-0" : "flex flex-col gap-1"}
      >
        {!childOwnsLabel && labelled && (
          <div className="flex items-center gap-1">
            <label
              htmlFor={childControlIdOf(idPrefix, fieldPath, childName)}
              className="text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              {childLabel}
              {objectRequired.has(childName) ? <span className="ml-1 text-red-500">*</span> : null}
              {childKind ? (
                <span className="ml-1 text-zinc-400 dark:text-zinc-600">({childKind})</span>
              ) : null}
              <SeverityDot diagnostics={fieldDiagnostics} fieldPath={appendConcreteKey(address, childName)} />
            </label>
            {typeof childProp.description === "string" && (
              <FieldHelp text={childProp.description} label={childLabel} />
            )}
            {isClearable(objectRequired.has(childName), childValue) && (
              <ClearValueButton
                label={childLabel}
                onClear={() => onValueChange(setObjectChild(objectValue, childName, undefined))}
                onBlur={() => onFieldBlur?.(rootFieldName)}
              />
            )}
          </div>
        )}
        <SchemaScopeContext.Provider value={call ? { ...scope, root: call.root } : scope}>
        <FieldControl
          rootFieldName={rootFieldName}
          fieldPath={appendConcreteKey(fieldPath, childName)}
          prop={childProp === field.prop ? rawChildProp : childProp}
          value={childValue}
          onValueChange={(next) => onValueChange(setObjectChild(objectValue, childName, next))}
          onFieldBlur={onFieldBlur}
          onErrorChange={onErrorChange}
          resolvedResources={resolvedResources}
          rootCelEval={rootCelEval}
          onSelectResource={onSelectResource}
          onOpenInline={onOpenInline}
          onMoveDeclaration={onMoveDeclaration}
          celTarget={celTarget}
          fieldDiagnostics={fieldDiagnostics}
          addressPath={appendConcreteKey(address, childName)}
          typeKinds={typeKinds}
          registry={registry}
          label={childLabel}
          required={objectRequired.has(childName)}
          helpInLabel={!childOwnsLabel}
          tagMemory={memberTagMemory?.(childName)}
        />
        </SchemaScopeContext.Provider>
      </div>
    );
    return [{ name: childName, prop: childProp, element }];
  };
  const drawn = Object.entries(properties).flatMap(([name, child]) => build(name, child, true));
  // A retry policy is mostly its attempt count, so that stays in view and the rest folds away.
  const retry = isRetryPolicy(prop);
  const attempts = retry ? drawn.find(({ name }) => name === "attempts")?.element : undefined;
  const fields = orderedFields(drawn, objectRequired, objectValue)
    .filter(({ name }) => !(attempts && name === "attempts"))
    .map(({ element }) => element);

  const undeclared = undeclaredEntries(prop, objectValue);
  const scoped = (
    <SchemaScopeContext.Provider value={scope}>
      {fields}
      {undeclared && (
        <UndeclaredEntries
          prop={prop}
          value={objectValue}
          entries={undeclared}
          onValueChange={onValueChange}
          rootFieldName={rootFieldName}
          fieldPath={fieldPath}
          addressPath={address}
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
        />
      )}
    </SchemaScopeContext.Provider>
  );

  if (flat) {
    const layout = stacked ? "flex-col items-stretch" : "flex-wrap items-start";
    return <div className={`flex min-w-0 max-w-full flex-1 gap-2 ${layout}`}>{scoped}</div>;
  }

  if (bare) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">
          <span>
            {triggerTitle}
            {required === true && <span className="ml-1 text-red-500">*</span>}
          </span>
          {description && <FieldHelp text={description} label={triggerTitle} />}
        </div>
        {scoped}
      </div>
    );
  }

  if (attempts) {
    const tuned = Object.keys(objectValue).some((key) => key !== "attempts");
    return (
      <div className="min-w-0 rounded border border-zinc-200 dark:border-zinc-800">
        <div className="flex items-stretch">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-300">
            <span>
              {triggerTitle}
              {required === true && <span className="ml-1 text-red-500">*</span>}
            </span>
            {description && <FieldHelp text={description} label={triggerTitle} />}
          </div>
          {canClear && (
            <button
              type="button"
              onClick={() => onValueChange(undefined)}
              onBlur={() => onFieldBlur?.(rootFieldName)}
              className="shrink-0 whitespace-nowrap border-l border-zinc-200 px-2 text-xs text-red-500 hover:bg-red-50 dark:border-zinc-800 dark:hover:bg-red-950/40"
              data-tooltip="Clear this field"
            >
              Clear
            </button>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t border-zinc-200 p-2 dark:border-zinc-800">
          {attempts}
          <CollapsiblePrimitive.Root defaultOpen={tuned} className="group min-w-0">
            <CollapsiblePrimitive.Trigger className="flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200">
              <span aria-hidden="true" className="w-3 group-data-[state=open]:hidden">▸</span>
              <span aria-hidden="true" className="hidden w-3 group-data-[state=open]:inline">▾</span>
              Tuning
            </CollapsiblePrimitive.Trigger>
            <CollapsiblePrimitive.Content className="flex flex-col gap-2 pt-2">{scoped}</CollapsiblePrimitive.Content>
          </CollapsiblePrimitive.Root>
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root
      // As in the map: a message inside a closed section is one the user has to
      // go looking for. Seeds the initial state only.
      defaultOpen={required === true || worstUnder(fieldDiagnostics, address) != null}
      className="group min-w-0 rounded border border-zinc-200 dark:border-zinc-800"
    >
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
        </CollapsiblePrimitive.Trigger>
        {description && (
          <span className="flex shrink-0 items-center px-1.5">
            <FieldHelp text={description} label={triggerTitle} />
          </span>
        )}
        {canClear && (
          <button
            type="button"
            onClick={() => onValueChange(undefined)}
            onBlur={() => onFieldBlur?.(rootFieldName)}
            className="shrink-0 whitespace-nowrap border-l border-zinc-200 px-2 text-xs text-red-500 hover:bg-red-50 dark:border-zinc-800 dark:hover:bg-red-950/40"
            data-tooltip="Clear this field"
          >
            Clear
          </button>
        )}
      </div>
      <CollapsiblePrimitive.Content className="flex flex-col gap-2 border-t border-zinc-200 p-2 dark:border-zinc-800">
        {scoped}
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  );
}
