import { appendConcreteKey } from "@telorun/sdk";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ModuleSchemas, ParsedResource } from "../../../model";
import { summarizeResource } from "../../../diagnostics-aggregate";
import { isRecord } from "../../../lib/utils";
import { DiagnosticBadge } from "../../diagnostics/DiagnosticBadge";
import {
  useActiveFilePaths,
  useDiagnosticsState,
} from "../../diagnostics/DiagnosticsContext";
import {
  FieldControl,
  fieldKindLabel,
  ownsLabel,
} from "../../resource-schema-form/field-control";
import {
  CREATE_REF_OPTION_PREFIX,
  findPendingRefCreate,
  refValueText,
  resolvePendingRefCreate,
  resolveRefCandidates,
  toRefString,
  toRefValue,
} from "../../resource-schema-form/ref-candidates";
import { getCelEvalMode } from "../../resource-schema-form/cel-utils";
import { fieldDiagnosticsUnder, SeverityDot } from "../../resource-schema-form/field-diagnostics";
import { childControlIdOf, FieldIdPrefixProvider } from "../../resource-schema-form/field-naming";
import { orderedFields } from "../../resource-schema-form/field-order";
import type { RefResolver } from "../../resource-schema-form/ref-candidates";
import {
  resolveField,
  SchemaScopeContext,
  type SchemaScope,
} from "../../resource-schema-form/schema-scope";
import type {
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "../../resource-schema-form/types";
import { Button } from "../../ui/button";
import { useSeededFields } from "../../use-seeded-fields";
import type { DetailSection } from "../../detail-fields";
import { ClearValueButton, isClearable } from "../../resource-schema-form/clear-value-button";
import { FieldHelp } from "../../resource-schema-form/field-help";
import { isCanvasDrawn } from "../../resource-schema-form/canvas-drawn";
import type { BindingDescriptor } from "./bindings";
import { discoverBindings } from "./bindings";

interface ResourceCanvasProps {
  resource: ParsedResource;
  schema: Record<string, unknown>;
  /** Answers a field typed by what a sibling reference names. */
  schemas?: ModuleSchemas;
  resolvedResources: ResolvedResourceOption[];
  typeKinds?: TypeKindOption[];
  registry?: RefResolver | null;
  onUpdateResource: (kind: string, name: string, fields: Record<string, unknown>) => void;
  /** Creates a resource of `createKind` and writes `buildFields(newName)` back
   *  in ONE workspace mutation — what a ref slot offers when its kind has no
   *  instance yet.
   *
   *  REQUIRED, not optional: the picker offers its create entries from the
   *  registry alone and reports the choice as a marker value. With no handler to
   *  intercept it, this canvas's blur-persist would write the marker itself into
   *  the manifest. Every call site passes one, so making it mandatory is what
   *  turns "guarded by luck" into "unrepresentable". */
  onCreateAndLink: (
    target: { kind: string; name: string },
    createKind: string,
    buildFields: (newName: string) => Record<string, unknown>,
  ) => void;
  onSelectResource: (kind: string, name: string) => void;
  onBackgroundClick: () => void;
  /** When true, skip the resource header row — the embedding container already
   *  shows the resource's identity (e.g. `DetailPanel` in peek mode). */
  hideHeader?: boolean;
  /** Fields another editor on the same resource draws. They are neither shown
   *  nor written by this form, which merges its edits into the resource's
   *  latest fields so it never overwrites what that editor wrote. */
  excludeFields?: readonly string[];
  /** Headed groups for the fields; with fewer than two, no heading is drawn. */
  sections?: readonly DetailSection[];
}

function setByPath(
  root: Record<string, unknown>,
  path: string[],
  value: unknown,
): Record<string, unknown> {
  if (path.length === 0) return root;
  const [head, ...rest] = path;
  if (rest.length === 0) {
    const next = { ...root };
    // Contract (Phase 3): only `undefined` triggers a key deletion. `null`
    // and `""` pass through so the AST layer can distinguish "explicit
    // null" / "empty string" from "unset". Key-deletion from the canvas is
    // reserved for a future explicit "remove field" affordance.
    if (value === undefined) delete next[head];
    else next[head] = value;
    return next;
  }
  const child = isRecord(root[head]) ? (root[head] as Record<string, unknown>) : {};
  return { ...root, [head]: setByPath(child, rest, value) };
}

function getByPath(root: Record<string, unknown>, path: string[]): unknown {
  let current: unknown = root;
  for (const seg of path) {
    if (!isRecord(current)) return undefined;
    current = current[seg];
  }
  return current;
}

/** The form over a whole resource. Everything it holds — its copy of the fields,
 *  a field's unfinished text, the fields it leaves to another editor — is one
 *  resource's. */
export function ResourceCanvas(props: ResourceCanvasProps) {
  return <ResourceForm key={`${props.resource.kind}/${props.resource.name}`} {...props} />;
}

function ResourceForm({
  resource,
  schema,
  schemas,
  resolvedResources,
  typeKinds,
  registry,
  onUpdateResource,
  onCreateAndLink,
  onSelectResource,
  onBackgroundClick,
  hideHeader = false,
  excludeFields,
  sections,
}: ResourceCanvasProps) {
  const diagState = useDiagnosticsState();
  const filePaths = useActiveFilePaths();
  const diagnosticsSummary = summarizeResource(diagState, filePaths, resource.name);
  // The whole resource is the form's scope, so every path is already relative.
  const fieldDiagnostics = fieldDiagnosticsUnder(diagnosticsSummary?.diagnostics ?? [], "");
  const idPrefix = useId();
  const celTarget = useMemo(
    () => ({ resource: { kind: resource.kind, name: resource.name }, pointer: "" }),
    [resource.kind, resource.name],
  );
  const errorPaths = useRef(new Set<string>());
  const [hasFormErrors, setHasFormErrors] = useState(false);
  const hasFormErrorsRef = useRef(hasFormErrors);
  hasFormErrorsRef.current = hasFormErrors;
  const onUpdateRef = useRef(onUpdateResource);
  onUpdateRef.current = onUpdateResource;
  const properties = useMemo(() => {
    const raw = isRecord(schema.properties) ? schema.properties : {};
    return Object.entries(raw)
      .filter(([name, prop]) => !excludeFields?.includes(name) && !isCanvasDrawn(prop))
      .map(([name, prop]) => ({
        name,
        prop: prop as JsonSchemaProperty,
      }));
  }, [schema, excludeFields]);

  const own = useCallback(
    (all: Record<string, unknown>) =>
      Object.fromEntries(properties.flatMap(({ name }) => (name in all ? [[name, all[name]]] : []))),
    [properties],
  );
  // Edits made through the field controls wait in it for the debounced commit.
  const form = useSeededFields({ scope: "", host: resource.fields, comparable: own, startSeeded: true });
  const fields = form.fields;

  const scope: SchemaScope = useMemo(
    () => ({ root: schema, schemas, resource: fields, holder: fields }),
    [schema, schemas, fields],
  );

  const required = useMemo(() => {
    const req = (schema as { required?: unknown }).required;
    return new Set(
      Array.isArray(req) ? req.filter((x): x is string => typeof x === "string") : [],
    );
  }, [schema]);

  const ordered = orderedFields(
    properties.map(({ name, prop }) => ({ name, prop: resolveField(prop, scope).prop, written: prop })),
    required,
    fields,
  );
  // Headed groups put each section's fields together; a field in none follows.
  const headed = sections && sections.length > 1 ? sections : [];
  const sectionIndex = (name: string) => {
    const at = headed.findIndex((section) => section.fields.includes(name));
    return at === -1 ? headed.length : at;
  };
  const drawn = headed.length > 0 ? [...ordered].sort((a, b) => sectionIndex(a.name) - sectionIndex(b.name)) : ordered;
  const headingBefore = (name: string, index: number) => {
    if (headed.length === 0) return null;
    const at = sectionIndex(name);
    if (index > 0 && sectionIndex(drawn[index - 1].name) === at) return null;
    const title = headed[at]?.title;
    if (!title) return null;
    return (
      <h3 className="col-span-full border-b border-zinc-100 pb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        {title}
      </h3>
    );
  };

  const bindings = useMemo(() => discoverBindings(schema), [schema]);
  const bindingByTop = useMemo(() => {
    const map = new Map<string, BindingDescriptor>();
    for (const b of bindings) map.set(b.topFieldName, b);
    return map;
  }, [bindings]);

  // The resource's latest fields, read when a write happens rather than when the
  // handler was made: the local copy above only follows this form's own edits.
  const latestFields = useRef(resource.fields);
  latestFields.current = resource.fields;

  /** `next` laid over the resource's latest fields, for this form's own
   *  properties only — a field it does not draw keeps its latest value. */
  function mergeOwn(next: Record<string, unknown>): Record<string, unknown> {
    const merged = { ...latestFields.current };
    for (const { name } of properties) {
      if (name in next) merged[name] = next[name];
      else delete merged[name];
    }
    return merged;
  }

  function persist(next: Record<string, unknown>) {
    form.wrote(next);
    onUpdateResource(resource.kind, resource.name, mergeOwn(next));
  }

  const onErrorChange = useCallback((path: string, hasError: boolean) => {
    if (hasError) errorPaths.current.add(path);
    else errorPaths.current.delete(path);
    setHasFormErrors(errorPaths.current.size > 0);
  }, []);

  /** Kinds that could fill a ref slot which nothing in the module satisfies yet.
   *  Without them such a slot is a dead end — no candidates, and no way to
   *  produce one. */
  function createKindsFor(refs: string[]): string[] {
    return [...new Set(refs.flatMap((ref) => registry?.userFacingKindsForRef?.(ref) ?? []))].sort();
  }

  function createAndLink(createKind: string, build: (newName: string) => Record<string, unknown>) {
    form.discard();
    onCreateAndLink({ kind: resource.kind, name: resource.name }, createKind, (newName) =>
      mergeOwn(build(newName)),
    );
  }

  function setTopField(name: string, value: unknown) {
    // A ref picker with no candidates reports a marker rather than a value (see
    // `pendingRefCreate`): creating the resource and linking it has to be one
    // workspace mutation, and this canvas otherwise persists on blur, which
    // would write the marker itself into the manifest.
    const pending = findPendingRefCreate(value);
    if (pending) {
      createAndLink(pending.kind, (newName) => ({
        ...fields,
        [name]: resolvePendingRefCreate(value, pending.path, pending.kind, newName),
      }));
      return;
    }
    form.edit((current) => ({ ...current, [name]: value }));
  }

  // Typing is written once it has paused, as the entry form does; a parse error
  // in a field holds the write until it is fixed.
  useEffect(() => {
    if (!form.dirty() || hasFormErrors) return;
    const handle = setTimeout(() => persist(fields), 250);
    return () => clearTimeout(handle);
    // persist reads its inputs explicitly; these deps decide when to schedule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields, hasFormErrors]);

  // A pending edit is written when the form goes away (another resource, another
  // view, another selection), never dropped.
  const flushRef = useRef<() => void>(() => undefined);
  flushRef.current = () => {
    if (!form.dirty() || hasFormErrorsRef.current) return;
    const pending = form.latest("") ?? fields;
    form.wrote(pending);
    onUpdateRef.current(resource.kind, resource.name, mergeOwn(pending));
  };
  useEffect(() => () => flushRef.current(), []);

  function commitAt(path: string[], value: unknown) {
    const next = setByPath(form.latest("") ?? fields, path, value);
    form.edit(next);
    persist(next);
  }

  function renderArrayOfRefsBinding(descriptor: BindingDescriptor) {
    const candidates = resolveRefCandidates(
      descriptor.refCapabilities,
      resolvedResources,
      registry,
      descriptor.refSlot,
    );
    const createKinds = createKindsFor(descriptor.refCapabilities);
    const current = getByPath(fields, descriptor.fieldPath);
    const entries = Array.isArray(current) ? current : [];

    return (
      <div className="flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap gap-2">
          {entries.map((entry, index) => {
            const name = refValueText(entry);
            const candidate = name
              ? candidates.find((c) => c.name === name)
              : undefined;
            return (
              <div
                key={index}
                className="flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
              >
                {name ? (
                  <button
                    type="button"
                    className="text-zinc-800 hover:text-amber-700 dark:text-zinc-100 dark:hover:text-amber-300"
                    data-tooltip={candidate ? `${name} (${candidate.kind})` : name}
                    onClick={() => onSelectResource(candidate?.kind ?? "", name)}
                  >
                    {name}
                  </button>
                ) : (
                  <span className="text-zinc-500">(invalid)</span>
                )}
                <button
                  type="button"
                  className="ml-1 text-red-500 hover:text-red-700"
                  aria-label="Remove entry"
                  onClick={() => commitAt(descriptor.fieldPath, entries.filter((_, i) => i !== index))}
                >
                  ×
                </button>
              </div>
            );
          })}
          {entries.length === 0 && (
            <span className="text-xs text-zinc-400 dark:text-zinc-600">No entries.</span>
          )}
        </div>
        <select
          aria-label="Add entry"
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            if (v.startsWith(CREATE_REF_OPTION_PREFIX)) {
              const createKind = v.slice(CREATE_REF_OPTION_PREFIX.length);
              createAndLink(createKind, (newName) =>
                setByPath(fields, descriptor.fieldPath, [
                  ...entries,
                  toRefValue({ kind: createKind, name: newName }),
                ]),
              );
              return;
            }
            const option = candidates.find((c) => toRefString(c) === v);
            if (!option) return;
            commitAt(descriptor.fieldPath, [...entries, toRefValue(option)]);
          }}
          disabled={candidates.length === 0 && createKinds.length === 0}
          className="self-start rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 disabled:cursor-not-allowed disabled:bg-zinc-100 dark:disabled:bg-zinc-800"
        >
          <option value="">
            {candidates.length === 0 && createKinds.length === 0 ? "(no candidates)" : "+ Add…"}
          </option>
          {candidates.map((c) => (
            <option key={toRefString(c)} value={toRefString(c)}>
              {c.name} ({c.kind})
            </option>
          ))}
          {createKinds.length > 0 && (
            <optgroup label="Create">
              {createKinds.map((k) => (
                <option key={k} value={`${CREATE_REF_OPTION_PREFIX}${k}`}>
                  New {k}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
    );
  }

  function renderArrayOfObjectsBinding(descriptor: BindingDescriptor) {
    const refFieldName = descriptor.refFieldName;
    if (!refFieldName) return null;
    const candidates = resolveRefCandidates(
      descriptor.refCapabilities,
      resolvedResources,
      registry,
      descriptor.refSlot,
    );
    const current = getByPath(fields, descriptor.fieldPath);
    const entries = Array.isArray(current) ? current : [];
    const keyFieldName = descriptor.keyFieldName;

    function updateEntry(index: number, patch: Record<string, unknown>) {
      const next = entries.map((entry, i) => {
        if (i !== index) return entry;
        const obj = isRecord(entry) ? entry : {};
        const merged = { ...obj, ...patch };
        return merged;
      });
      commitAt(descriptor.fieldPath, next);
    }

    function removeEntry(index: number) {
      commitAt(
        descriptor.fieldPath,
        entries.filter((_, i) => i !== index),
      );
    }

    function addEntry() {
      if (!refFieldName) return;
      const first = candidates[0];
      const entry: Record<string, unknown> = {};
      if (first) entry[refFieldName] = toRefValue(first);
      commitAt(descriptor.fieldPath, [...entries, entry]);
    }

    return (
      <div className="flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        {entries.map((entry, index) => {
          const record = isRecord(entry) ? entry : {};
          const keyValue = keyFieldName ? record[keyFieldName] : undefined;
          const refValue = record[refFieldName];
          const name = refValueText(refValue);
          const candidate = name ? candidates.find((c) => c.name === name) : undefined;

          return (
            <div
              key={index}
              className="flex items-center gap-2 rounded border border-zinc-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
            >
              {keyFieldName && (
                <input
                  type="text"
                  value={typeof keyValue === "string" ? keyValue : ""}
                  onChange={(e) => updateEntry(index, { [keyFieldName]: e.target.value })}
                  placeholder={keyFieldName}
                  aria-label={keyFieldName}
                  className="w-28 rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              )}
              <select
                aria-label={`${refFieldName} reference`}
                value={candidate ? toRefString(candidate) : ""}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) {
                    updateEntry(index, { [refFieldName]: undefined });
                    return;
                  }
                  const option = candidates.find((c) => toRefString(c) === v);
                  if (!option) return;
                  updateEntry(index, { [refFieldName]: toRefValue(option) });
                }}
                disabled={candidates.length === 0}
                className="flex-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 disabled:cursor-not-allowed disabled:bg-zinc-100 dark:disabled:bg-zinc-800"
              >
                <option value="">
                  {candidates.length === 0 ? "(no candidates)" : "(select)"}
                </option>
                {candidates.map((c) => (
                  <option key={toRefString(c)} value={toRefString(c)}>
                    {c.name} ({c.kind})
                  </option>
                ))}
              </select>
              {name && (
                <button
                  type="button"
                  onClick={() => onSelectResource(candidate?.kind ?? "", name)}
                  className="rounded px-1 text-zinc-500 hover:text-amber-700 dark:hover:text-amber-300"
                  data-tooltip="Peek in side panel"
                >
                  ↗
                </button>
              )}
              <button
                type="button"
                onClick={() => removeEntry(index)}
                aria-label="Remove entry"
                className="rounded px-1 text-red-500 hover:text-red-700"
              >
                ×
              </button>
            </div>
          );
        })}
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={addEntry}
          disabled={candidates.length === 0}
        >
          {candidates.length === 0 ? "(no candidates)" : "+ Add"}
        </Button>
      </div>
    );
  }

  function renderBinding(descriptor: BindingDescriptor) {
    if (descriptor.shape === "array-of-refs") return renderArrayOfRefsBinding(descriptor);
    if (descriptor.shape === "array-of-objects") return renderArrayOfObjectsBinding(descriptor);
    return null;
  }

  return (
    <FieldIdPrefixProvider value={idPrefix}>
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-zinc-50 dark:bg-zinc-900">
      {!hideHeader && (
        <div className="border-b border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-zinc-500 dark:text-zinc-400">
              Resource
            </p>
            <div className="flex items-center gap-2">
              <h2 className="truncate text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                {resource.name}
              </h2>
              <DiagnosticBadge summary={diagnosticsSummary} size="md" stopPropagation={false} />
            </div>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{resource.kind}</p>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-auto p-5" onClick={onBackgroundClick}>
        <div
          className={`grid items-start gap-x-6 gap-y-5 rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 ${
            hideHeader
              ? "grid-cols-1"
              : "grid-cols-[minmax(18rem,1fr)_minmax(18rem,1fr)]"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {drawn.length === 0 && (
            <div className="col-span-full text-xs text-zinc-400 dark:text-zinc-600">
              No schema fields.
            </div>
          )}
          {drawn.map(({ name, written: prop }, index) => {
            const rendered = (() => {
            const field = resolveField(prop, scope);
            const kind = fieldKindLabel(field);
            const binding = bindingByTop.get(name);
            const hideFormControl = !!binding?.complete;
            const nextBinding =
              index + 1 < drawn.length
                ? bindingByTop.get(drawn[index + 1].name)
                : undefined;
            const showTopDivider = !!binding;
            const showBottomDivider = !!binding && !nextBinding;
            const divider = (
              <div
                className="col-span-full border-t border-zinc-200 dark:border-zinc-800"
                aria-hidden="true"
              />
            );
            const labelText = typeof field.prop.title === "string" ? field.prop.title : name;
            const fieldOwnsLabel = ownsLabel(field.prop, getCelEvalMode(field.prop));
            const label =
              fieldOwnsLabel ? null : (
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
                  <SeverityDot diagnostics={fieldDiagnostics} fieldPath={appendConcreteKey("", name)} />
                </label>
                {typeof field.prop.description === "string" && <FieldHelp text={field.prop.description} label={labelText} />}
                {isClearable(required.has(name), fields[name]) && (
                  <ClearValueButton label={labelText} onClear={() => setTopField(name, undefined)} />
                )}
                </div>
              );
            const formControl = (
              <SchemaScopeContext.Provider value={scope}>
                <FieldControl
                  rootFieldName={name}
                  fieldPath={appendConcreteKey("", name)}
                  prop={prop}
                  value={fields[name]}
                  onValueChange={(next) => setTopField(name, next)}
                  onErrorChange={onErrorChange}
                  celTarget={celTarget}
                  resolvedResources={resolvedResources}
                  onSelectResource={onSelectResource}
                  fieldDiagnostics={fieldDiagnostics}
                  typeKinds={typeKinds}
                  registry={registry}
                  label={labelText}
                  required={required.has(name)}
                  helpInLabel={!fieldOwnsLabel}
                />
              </SchemaScopeContext.Provider>
            );

            if (fieldOwnsLabel) {
              // Object fields own their collapsible header — render full-width
              // in both full and peek layouts so the collapsible card spans
              // the whole grid row.
              return (
                <Fragment key={name}>
                  {showTopDivider && divider}
                  <div className="col-span-full flex flex-col gap-1">
                    {formControl}
                  </div>
                  {showBottomDivider && divider}
                </Fragment>
              );
            }

            if (hideHeader) {
              return (
                <Fragment key={name}>
                  {showTopDivider && divider}
                  <div className="flex flex-col gap-1">
                    {label}
                    {binding && renderBinding(binding)}
                    {!hideFormControl && formControl}
                  </div>
                  {showBottomDivider && divider}
                </Fragment>
              );
            }

            return (
              <Fragment key={name}>
                {showTopDivider && divider}
                <div className="flex flex-col gap-1">
                  {label}
                  {!hideFormControl && formControl}
                </div>
                <div className="flex min-h-8 flex-col gap-1">
                  {binding ? renderBinding(binding) : null}
                </div>
                {showBottomDivider && divider}
              </Fragment>
            );
            })();
            return (
              <Fragment key={name}>
                {headingBefore(name, index)}
                {rendered}
              </Fragment>
            );
          })}
        </div>
      </div>
    </div>
    </FieldIdPrefixProvider>
  );
}
