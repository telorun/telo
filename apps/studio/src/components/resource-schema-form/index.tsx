import { appendConcreteKey } from "@telorun/sdk";
import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import type { ModuleSchemas } from "../../model";
import { getCelEvalMode, type CelEvalMode } from "./cel-utils";
import { FieldControl, fieldKindLabel, ownsLabel } from "./field-control";
import { callInputsShape, isCallArguments } from "./call-inputs";
import { isCanvasDrawn } from "./canvas-drawn";
import { ClearValueButton, isClearable } from "./clear-value-button";
import { FieldHelp } from "./field-help";
import type { DetailLayout } from "../detail-fields";
import { childControlIdOf, FieldIdPrefixProvider } from "./field-naming";
import { orderedFields } from "./field-order";
import { SeverityDot, type FieldDiagnostic } from "./field-diagnostics";
import { resolveField, SchemaScopeContext, useSchemaScope, type SchemaScope } from "./schema-scope";
import type { RefResolver } from "./ref-candidates";
import { resolveSiblingTypedProp } from "./sibling-typed-field";
import { UndeclaredEntries, undeclaredEntries } from "./undeclared-entries";
import { UnresolvedShapeField } from "./unresolved-shape-field";
import type {
  CelFieldTarget,
  JsonSchema,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";

export interface ResourceSchemaFormProps {
  schema: Record<string, unknown>;
  /** The schema `schema` was cut out of, when it is not a document of its own. */
  document?: Record<string, unknown>;
  /** Answers a field typed by what a sibling reference names. A form inside
   *  another reads the enclosing form's. */
  schemas?: ModuleSchemas;
  /** The fields of the resource the form is scoped within; the form's own values
   *  when it edits the whole resource. */
  resourceFields?: Record<string, unknown>;
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  onFieldBlur?: (name: string) => void;
  onParseStateChange?: (hasErrors: boolean) => void;
  resolvedResources?: ResolvedResourceOption[];
  rootCelEval?: CelEvalMode | null;
  onSelectResource?: (kind: string, name: string) => void;
  /** Opens a resource declared INLINE at a ref slot. Addressed by the slot's
   *  field path (dot-separated, numeric segments for array items) rather than
   *  by name, because an inline declaration has none. */
  onOpenInline?: (fieldPath: string, kind: string) => void;
  /** Moves the declaration at a ref slot across the named/inline boundary.
   *  Threaded beside `onOpenInline` — both address a slot by its field path. */
  onMoveDeclaration?: (fieldPath: string, direction: "extract" | "inline") => void;
  /** The site this form is rendering — the resource and the pointer it is
   *  scoped to. Supplies `!cel` fields the scope the analyzer resolved for
   *  their exact address; omit it and an expression is edited as plain text. */
  celTarget?: CelFieldTarget;
  /** Imported `Telo.Type` kinds offered for inline type fields. */
  typeKinds?: TypeKindOption[];
  /** Narrows `x-telo-ref` candidates by kind satisfaction (abstract refs). */
  registry?: RefResolver | null;
  /** Render object/map entries inline (horizontal) instead of behind an
   *  accordion. An editor layout choice set by the consuming view. */
  flat?: boolean;
  /** Analyzer diagnostics scoped to this form (paths relative to the form's
   *  pointer). Each top-level field surfaces the ones whose path falls under
   *  it; the consumer (DetailPanel) strips the pointer prefix before passing. */
  fieldDiagnostics?: FieldDiagnostic[];
  /** What the detail panel leaves to the canvas, and how the rest is grouped. */
  layout?: DetailLayout;
}

export type { ResolvedResourceOption, TypeKindOption } from "./types";

export function ResourceSchemaForm({
  schema,
  document,
  schemas,
  resourceFields,
  values,
  onChange,
  onFieldBlur,
  onParseStateChange,
  resolvedResources = [],
  rootCelEval,
  onSelectResource,
  onOpenInline,
  onMoveDeclaration,
  celTarget,
  typeKinds,
  registry,
  flat,
  fieldDiagnostics = [],
  layout,
}: ResourceSchemaFormProps) {
  const enclosing = useSchemaScope();
  const idPrefix = useId();
  const scope: SchemaScope = useMemo(
    () => ({
      root: document ?? schema,
      schemas: schemas ?? enclosing.schemas,
      resource: resourceFields ?? values,
      holder: values,
    }),
    [document, schema, schemas, enclosing.schemas, resourceFields, values],
  );
  const typedSchema = schema as JsonSchema;
  const properties = useMemo(() => typedSchema.properties ?? {}, [typedSchema.properties]);
  const required = useMemo(() => new Set(typedSchema.required ?? []), [typedSchema.required]);

  // A field whose type is declared by a sibling is resolved against the CURRENT
  // values, so changing that sibling changes the widget immediately; one the
  // form cannot honestly render for the declared type drops out entirely.
  const fields = useMemo(
    () =>
      orderedFields(
      Object.entries(properties).flatMap(([name, rawProp]) => {
        if (isCanvasDrawn(rawProp)) return [];
        const field = resolveField(rawProp, scope);
        const sibling = resolveSiblingTypedProp(field.prop, values);
        if (!sibling) return [];
        const call = callInputsShape(name, sibling, properties, values, resolvedResources, registry);
        const typed = call?.prop ?? sibling;
        return [
          {
            name,
            prop: typed,
            // Followed again where it renders, with the scope it is read in.
            written: typed === field.prop ? rawProp : typed,
            kind: fieldKindLabel({ ...field, prop: typed }),
            root: call?.root,
            // What the call's contract demands, the arguments are never without.
            callRequired: (call?.prop.required?.length ?? 0) > 0,
            untypedCall: !call && isCallArguments(name, properties),
            typedCall: !!call,
          },
        ];
      }),
      required,
      values,
      ),
    [properties, values, scope, required, resolvedResources, registry],
  );

  const errorPathsRef = useRef<Set<string>>(new Set());

  // Schema-keyed reset: clear the aggregator and re-emit `false` whenever the
  // form rebinds to a different schema. Prevents latched error state from
  // surviving resource navigation. Within a single schema, transitions are
  // driven entirely by `onErrorChange` calls below.
  useEffect(() => {
    errorPathsRef.current.clear();
    onParseStateChange?.(false);
  }, [schema, onParseStateChange]);

  const onErrorChange = useCallback(
    (path: string, hasError: boolean) => {
      const prev = errorPathsRef.current.size > 0;
      if (hasError) errorPathsRef.current.add(path);
      else errorPathsRef.current.delete(path);
      const next = errorPathsRef.current.size > 0;
      if (prev !== next) onParseStateChange?.(next);
    },
    [onParseStateChange],
  );

  function setField(name: string, value: unknown) {
    onChange({ ...values, [name]: value });
  }

  const shape = resolveField(schema as JsonSchemaProperty, scope);
  if (shape.problem) return <UnresolvedShapeField problem={shape.problem} />;

  const undeclared = undeclaredEntries(shape.prop, values);

  if (fields.length === 0 && !undeclared) {
    return (
      <p className="text-xs text-zinc-400 dark:text-zinc-600">
        {layout ? "Nothing to set here: the canvas draws it." : "No schema fields."}
      </p>
    );
  }

  // Headed groups, in the layout's order; a field in none follows, unheaded.
  const groups: { title?: string; items: typeof fields }[] = [];
  if (layout && layout.sections.length > 1) {
    const placed = new Set<string>();
    for (const section of layout.sections) {
      const items = section.fields.flatMap((name) => fields.filter((f) => f.name === name));
      items.forEach((f) => placed.add(f.name));
      if (items.length > 0) groups.push({ title: section.title, items });
    }
    const loose = fields.filter((f) => !placed.has(f.name));
    if (loose.length > 0) groups.push({ items: loose });
  } else {
    groups.push({ items: fields });
  }

  return (
    <FieldIdPrefixProvider value={idPrefix}>
    <SchemaScopeContext.Provider value={scope}>
      <div className="flex flex-col gap-3">
        {groups.map((group, groupIndex) => (
          <div key={group.title ?? groupIndex} className="flex flex-col gap-3">
            {group.title && (
              <h3 className="border-b border-zinc-100 pb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                {group.title}
              </h3>
            )}
        {group.items.map(({ name, prop, written, kind, root, callRequired, untypedCall, typedCall }) => {
          const labelText = typeof prop.title === "string" ? prop.title : name;
          const fieldOwnsLabel = ownsLabel(prop, getCelEvalMode(prop, rootCelEval));
          return (
            <div key={name} className="flex flex-col gap-1">
              {!fieldOwnsLabel && (
                <div className="flex items-center gap-1">
                <label
                  htmlFor={childControlIdOf(idPrefix, "", name)}
                  className="text-xs font-medium text-zinc-600 dark:text-zinc-400"
                >
                  {labelText}
                  {required.has(name) ? <span className="ml-1 text-red-500">*</span> : null}
                  {kind ? (
                    <span className="ml-1 text-zinc-400 dark:text-zinc-600">({kind})</span>
                  ) : null}
                  {/* The label marks that something below is wrong; the MESSAGE
                      now sits at the field it is about, which for a nested one is
                      somewhere inside this field rather than under it. */}
                  <SeverityDot diagnostics={fieldDiagnostics} fieldPath={appendConcreteKey("", name)} />
                </label>
                {typeof prop.description === "string" && <FieldHelp text={prop.description} label={labelText} />}
                {isClearable(required.has(name) || callRequired, values[name]) && (
                  <ClearValueButton
                    label={labelText}
                    onClear={() => setField(name, undefined)}
                    onBlur={() => onFieldBlur?.(name)}
                  />
                )}
                </div>
              )}
              {untypedCall && (
                <p className="text-xs text-zinc-400 dark:text-zinc-500">
                  Untyped until the call target is chosen on the canvas.
                </p>
              )}
              <SchemaScopeContext.Provider value={root ? { ...scope, root } : scope}>
              <FieldControl
                rootFieldName={name}
                fieldPath={appendConcreteKey("", name)}
                prop={written}
                value={values[name]}
                onValueChange={(next) => setField(name, next)}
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
                label={labelText}
                required={required.has(name) || callRequired}
                flat={flat}
                helpInLabel={!fieldOwnsLabel}
                bare={typedCall || untypedCall}
              />
              </SchemaScopeContext.Provider>
            </div>
          );
        })}
          </div>
        ))}
        {undeclared && (
          <UndeclaredEntries
            prop={shape.prop}
            value={values}
            entries={undeclared}
            onValueChange={(next) => onChange(next ?? {})}
            rootFieldName=""
            fieldPath=""
            addressPath=""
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
      </div>
    </SchemaScopeContext.Provider>
    </FieldIdPrefixProvider>
  );
}
