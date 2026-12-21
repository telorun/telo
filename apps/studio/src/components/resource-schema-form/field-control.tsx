import { isSchemaFragment, manifestFragmentOf, readRefSlot } from "@telorun/analyzer";
import { useState } from "react";
import { pointerToConcretePath, pointerToKeys } from "../../lib/concrete-path";
import { fieldPointer } from "../../lib/json-pointer";
import { ArrayObjectField } from "./array-object-field";
import { cn } from "@/lib/utils";
import { severityFieldClass } from "../diagnostics/severity";
import {
  diagnosticsAt,
  diagnosticsUnder,
  FieldDiagnostics,
  worstUnder,
  type FieldDiagnostic,
} from "./field-diagnostics";
import { moduleFilesLegalAt, offeredValueTags, type ValueTagOption } from "./value-tag";
import { ValueTagField, type TagMemory } from "./value-tag-field";
import { getCelEvalMode, isAccessorField, type CelEvalMode } from "./cel-utils";
import {
  ControlNamingProvider,
  controlIdOf,
  useFieldIdPrefix,
} from "./field-naming";
import { JsonSchemaField } from "./json-schema-field";
import { MapField } from "./map-field";
import { ObjectField } from "./object-field";
import { isOneOfVariantSchema, OneOfVariantField } from "./oneof-variant-field";
import { ScalarArrayField } from "./scalar-array-field";
import type { RefResolver } from "./ref-candidates";
import { ReferenceSelectField } from "./reference-select-field";
import { ScalarField } from "./scalar-field";
import { TypeField } from "./type-field";
import { isValueOrReferenceSlot, ValueOrReferenceField } from "./value-or-reference-field";
import { withScopeMembers } from "./scope-members";
import {
  resolveField,
  SchemaScopeContext,
  useSchemaScope,
  type ResolvedField,
  type SchemaScope,
} from "./schema-scope";
import {
  branchDescends,
  branchIndexOf,
  UnionField,
  unionBranches,
  unionShapes,
  type UnionShapes,
} from "./union-field";
import type {
  CelFieldTarget,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";
import { UnresolvedShapeField } from "./unresolved-shape-field";
import { UnsupportedField } from "./unsupported-field";

/** A slot the picker can actually offer candidates for. Gates on the accepted
 *  KINDS being non-empty — the same test the analyzer's field map applies — so
 *  a malformed structured annotation with no `kind` falls through to normal
 *  rendering instead of a picker with nothing behind it (the analyzer reports
 *  it as `X_TELO_REF_MISSING_KIND`). */
export function isPickableRefSlot(prop: JsonSchemaProperty): boolean {
  return (readRefSlot(prop)?.kinds.length ?? 0) > 0;
}

/** A shape that only names a resource: text, or a `{ kind, name }` object. */
function isReferenceForm(branch: JsonSchemaProperty): boolean {
  if (branch.type === "string") return true;
  const members = branch.properties;
  return branch.type === "object" && !!members && "kind" in members && "name" in members;
}

/** A union whose reference annotation sits on the node itself but which also
 *  admits shapes that are not references (a gated entry, an inline step): the
 *  slot is a choice of shapes, not one reference picker. */
function mixesReferenceAndShapes(
  prop: JsonSchemaProperty,
  branches: JsonSchemaProperty[],
): boolean {
  return (
    prop["x-telo-ref"] !== undefined && branches.length > 0 && branches.some((b) => !isReferenceForm(b))
  );
}

/** A description's first sentence, which is what a form row has room for; the
 *  rest is in its tooltip. A full stop inside `code` or a name is not an end. */
function firstSentence(text: string): string {
  const end = /[.!?](?=\s)/.exec(text);
  return end ? text.slice(0, end.index + 1) : text;
}

interface FieldControlProps {
  /** The caller draws the description as an icon beside its label. */
  helpInLabel?: boolean;
  /** An object or map is drawn without its collapsible header — an argument map. */
  bare?: boolean;
  rootFieldName: string;
  /**
   * This field's render identity — the key errors are tracked under and rows
   * are reconciled by. NOT an address: a map's rows keep a stable id so that
   * renaming a key does not remount the row mid-keystroke.
   */
  fieldPath: string;
  /**
   * Where this field sits in the MANIFEST, which is a different question and
   * has a different answer inside a map. Everything pointing back at the
   * manifest uses it — which diagnostic belongs here, what a CEL body's scope
   * is resolved for, what a drill-in selects. Defaults to `fieldPath`, which is
   * correct everywhere the two coincide.
   */
  addressPath?: string;
  prop: JsonSchemaProperty;
  value: unknown;
  onValueChange: (next: unknown) => void;
  onFieldBlur?: (name: string) => void;
  /**
   * Bubbles validation state up to `ResourceSchemaForm`'s aggregator, keyed by
   * `fieldPath`. Cleanup contract: any field that emits `(path, true)` MUST
   * also emit `(path, false)` when:
   *   1. its error state transitions back to clean,
   *   2. its `fieldPath` changes (emit `false` for the previous path),
   *   3. it unmounts (e.g. parent row removed, panel closed).
   * Stale paths in the aggregator latch `hasFormErrors=true` and silently
   * freeze saves, so this is correctness-critical, not optimization.
   */
  onErrorChange?: (fieldPath: string, hasError: boolean) => void;
  resolvedResources: ResolvedResourceOption[];
  rootCelEval?: CelEvalMode | null;
  /** Propagated to `ReferenceSelectField` so ref chips can open the peek panel. */
  onSelectResource?: (kind: string, name: string) => void;
  /** Opens a resource declared inline at a ref slot, addressed by the slot's
   *  field path — it has no name to be reached by. */
  onOpenInline?: (fieldPath: string, kind: string) => void;
  /** Moves the declaration at a ref slot across the named/inline boundary.
   *  Threaded beside `onOpenInline` — both address a slot by its field path. */
  onMoveDeclaration?: (fieldPath: string, direction: "extract" | "inline") => void;
  /** The site the FORM is rendering; this field's own address is composed from
   *  it and `fieldPath`. */
  celTarget?: CelFieldTarget;
  /** Every diagnostic in the form's scope, addressed by path. Passed down whole
   *  rather than narrowed per level: `fieldPath` already identifies the node,
   *  so each one matches on its own address. */
  fieldDiagnostics?: FieldDiagnostic[];
  /** Imported `Telo.Type` kinds offered for inline type fields. */
  typeKinds?: TypeKindOption[];
  /** Narrows `x-telo-ref` candidates by kind satisfaction (abstract refs). */
  registry?: RefResolver | null;
  /** User-facing label for the field — used by `ObjectField`/`MapField` as the
   *  collapsible trigger title. Ignored by non-self-headed field types. */
  label?: string;
  /** Whether the parent schema marks this field as required. Used by
   *  `ObjectField`/`MapField` to decide whether to expose a Clear affordance. */
  required?: boolean;
  /** Editor layout hint forwarded to `ObjectField`/`MapField` to render entries
   *  inline (horizontal) instead of behind an accordion. Set by the consumer. */
  flat?: boolean;
  /** With `flat`: an object's members one per line. */
  stacked?: boolean;
  /** Set when this control draws one branch of a union for the union's own
   *  value: the union's field carries the value tags, the diagnostics and the
   *  description, so the branch draws its control alone. */
  asBranch?: boolean;
  /** Names the control where no visible label points at it — a map entry's
   *  value, a list item. */
  accessibleName?: string;
  /** Drawn as a table cell: the control alone, with no value-tag picker and no
   *  description row. A written tag is the caller's to show. */
  compact?: boolean;
  /** Members of an object value the caller draws itself (an object only). */
  omitMembers?: readonly string[];
  /** The value-tag picker stands apart from the control: draw it alone, or the
   *  control without it. */
  tagPicker?: "only" | "apart";
  /** What the picker and its editor share when they are drawn apart. */
  tagMemory?: TagMemory;
  /** The same for each member of an object value. */
  memberTagMemory?: (member: string) => TagMemory;
  /** `flat` comes from the union heading this branch, not from the consumer. */
  headedByUnion?: boolean;
}

/** The value tags a field written at `address` takes — what its picker offers.
 *  A field whose shape could not be read offers none: they follow its type. */
export function fieldTagOptions(
  written: JsonSchemaProperty,
  scope: SchemaScope,
  rootCelEval: CelEvalMode | null | undefined,
  celTarget: CelFieldTarget | undefined,
  address: string,
): ValueTagOption[] {
  const field = resolveField(written, scope);
  const prop = withScopeMembers(field.prop);
  if (field.problem && !isSchemaFragmentSlot(prop)) return [];
  return offeredValueTags(
    prop,
    getCelEvalMode(prop, rootCelEval),
    isAccessorField(prop, rootCelEval),
    moduleFilesLegalAt(
      celTarget?.resource,
      scope.resource,
      pointerToConcretePath(fieldPointer(celTarget?.pointer ?? "", address)),
    ),
  );
}

export function inferType(prop: JsonSchemaProperty): string {
  if (prop.type) return prop.type;
  if (prop.properties) return "object";
  const oneOfTypes = (prop.oneOf ?? []).map((x) => x.type).filter(Boolean);
  if (oneOfTypes.length === 1) return oneOfTypes[0] as string;
  return "string";
}

/** The type a field's label names: each type a union's branches take, else the
 *  field's own; none where its shape could not be read. */
export function fieldKindLabel({ prop: written, root, problem }: ResolvedField): string | undefined {
  const prop = withScopeMembers(written);
  if (problem && !isSchemaFragmentSlot(prop)) return undefined;
  const branches = unionBranches(prop, root);
  if (branches.length === 0) return typeNames(prop).join(" | ");
  return [...new Set(branches.flatMap(typeNames))].join(" | ");
}

/** The type names a schema declares: a `type` list is each of its entries. */
function typeNames(prop: JsonSchemaProperty): string[] {
  const declared: unknown = prop.type;
  if (Array.isArray(declared)) {
    const names = declared.filter((name): name is string => typeof name === "string");
    if (names.length > 0) return names;
  }
  return [inferType(prop)];
}

const MAP_VALUE_QUALIFIERS = [
  "type",
  "oneOf",
  "anyOf",
  "properties",
  "x-telo-ref",
  "$ref",
  "x-telo-schema-from",
  "const",
  "enum",
] as const;

/** True when `additionalProperties` is a real value schema (not `true`,
 *  `false`, or `{}`). The qualifying-keys list is deliberately schema-shape
 *  complete: anything missing here would silently misroute to `JsonSchemaField`,
 *  which is worse than rendering as the wrong widget. */
function isMapValueSchema(value: unknown): value is JsonSchemaProperty {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return MAP_VALUE_QUALIFIERS.some((key) => key in record);
}

/** True when this slot holds author-written JSON Schema — a kind's `schema:`, a
 *  `status:` block, a `Telo.JsonSchema`'s own `schema`. The set of fragments
 *  that mean this belongs to the analyzer, which owns them; re-spelling it here
 *  is how the editor would keep rendering a text box for the next one. */
export function isSchemaFragmentSlot(prop: JsonSchemaProperty): boolean {
  return isSchemaFragment(manifestFragmentOf(prop));
}

/** True for an object with no declared members that holds VALUES: it is
 *  evaluated (inside a CEL region or at an eval mode) or says outright what its
 *  entries are (`additionalProperties: true` or a schema). A bare `{ type:
 *  object }` stays a schema position, as published modules write them. */
export function isValueMap(prop: JsonSchemaProperty, evalMode: CelEvalMode | null): boolean {
  if (inferType(prop) !== "object" || prop.properties || isSchemaFragmentSlot(prop)) return false;
  const extra = prop.additionalProperties;
  return evalMode !== null || extra === true || (typeof extra === "object" && extra !== null);
}

/** True when the renderer draws its own field title. Callers should omit the
 *  parent label when this is true. `evalMode` is the one in force at the field. */
export function ownsLabel(prop: JsonSchemaProperty, evalMode: CelEvalMode | null = null): boolean {
  if (isPickableRefSlot(prop)) return false;
  if (inferType(prop) !== "object") return false;
  if (prop.properties) return true;
  return isMapValueSchema(prop.additionalProperties) || isValueMap(prop, evalMode);
}

/** True when the renderer draws `prop.description` itself. Callers should skip
 *  the bottom description row when this is true. */
export function ownsDescription(
  prop: JsonSchemaProperty,
  evalMode: CelEvalMode | null = null,
): boolean {
  return ownsLabel(prop, evalMode);
}

export function FieldControl({
  rootFieldName,
  fieldPath,
  addressPath,
  prop: writtenProp,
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
  typeKinds,
  registry,
  label,
  required,
  flat,
  stacked,
  asBranch,
  accessibleName,
  helpInLabel,
  bare,
  compact,
  omitMembers,
  tagPicker,
  tagMemory,
  memberTagMemory,
  headedByUnion,
}: FieldControlProps) {
  const scope = useSchemaScope();
  const controlId = controlIdOf(useFieldIdPrefix(), fieldPath);
  const resolvedField = resolveField(writtenProp, scope);
  const { root: schemaRoot, problem } = resolvedField;
  const prop = withScopeMembers(resolvedField.prop);
  // An item is read where the list is, with no object holding it.
  const itemField = prop.items
    ? resolveField(prop.items, { ...scope, root: schemaRoot, holder: undefined })
    : undefined;
  const items = itemField?.prop;
  const kind = inferType(prop);
  const address = addressPath ?? fieldPath;
  const fieldPointerOf = fieldPointer(celTarget?.pointer ?? "", address);
  const fieldConcretePath = pointerToConcretePath(fieldPointerOf);
  const onBlur = () => onFieldBlur?.(rootFieldName);
  const evalMode = getCelEvalMode(prop, rootCelEval);
  // The branch the author picked in a union, for a value no branch selects alone.
  const [pickedShape, setPickedShape] = useState<number | undefined>(undefined);

  // Set by the branches that render child FieldControls of their own. Assigned
  // during render and read straight after, so it is a fact about this render
  // rather than state — which is what lets the branch decide it instead of a
  // second copy of the branch conditions below.
  let descends = false;
  // Set by a union, whose shapes the value's menu offers.
  let shapes: UnionShapes | undefined;

  function renderInner() {
    // A slot pointing at the shared JSON Schema fragment holds author-written
    // schema, and the schema editor is what draws one. Asked BEFORE anything
    // reads `type`: the slot carries a `$ref` and no type of its own, so
    // `inferType` would fall through to "string" and hand the author a
    // single-line text box for a nested structure. The stamp says which shape
    // the slot pointed at, which is the same question the retry-budget
    // consumers ask of `x-telo-fragment`.
    if (isSchemaFragmentSlot(prop)) {
      return <JsonSchemaField value={value} onValueChange={onValueChange} onBlur={onBlur} />;
    }

    if (problem) return <UnresolvedShapeField problem={problem} />;

    const branches = unionBranches(prop, schemaRoot);
    const mixedUnion = mixesReferenceAndShapes(prop, branches);

    if (isPickableRefSlot(prop) && !mixedUnion) {
      // A slot unioning a CLOSED value branch with a reference branch is one
      // control, and it is asked first: the reference/inline toggle below fires
      // on "some branch is `type: object`", which a reference branch satisfies,
      // so the two shapes are separated by the discriminator rather than by
      // ordering luck — a branch carrying `enum` beside one carrying
      // `x-telo-ref`.
      if (isValueOrReferenceSlot(prop)) {
        return (
          <ValueOrReferenceField
            prop={prop}
            value={value}
            onValueChange={onValueChange}
            onBlur={onBlur}
            resolvedResources={resolvedResources}
            registry={registry}
            onSelectResource={onSelectResource}
          />
        );
      }
      // A ref field that also permits an inline object (e.g. an invocable's
      // `inputType`/`outputType`) gets a Reference/Inline toggle so an empty
      // candidate list isn't a dead end.
      const allowsInlineObject = (prop.oneOf ?? prop.anyOf ?? []).some(
        (item) => typeof item === "object" && item !== null && item.type === "object",
      );
      if (allowsInlineObject) {
        return (
          <TypeField
            prop={prop}
            value={value}
            onValueChange={onValueChange}
            onBlur={onBlur}
            resolvedResources={resolvedResources}
            onSelectResource={onSelectResource}
            rootCelEval={evalMode}
            typeKinds={typeKinds}
            registry={registry}
          />
        );
      }
      return (
        <ReferenceSelectField
          prop={prop}
          value={value}
          onValueChange={onValueChange}
          onBlur={onBlur}
          resolvedResources={resolvedResources}
          registry={registry}
          onSelectResource={onSelectResource}
          // The slot's own path is what addresses a resource declared in it —
          // an inline declaration has no name to be reached by.
          onOpenInline={onOpenInline ? (kind) => onOpenInline(address, kind) : undefined}
          onMoveDeclaration={
            onMoveDeclaration ? (direction) => onMoveDeclaration(address, direction) : undefined
          }
        />
      );
    }

    if (branches.length > 0) {
      descends = branchDescends(branches[branchIndexOf(branches, value, schemaRoot)]);
      shapes = unionShapes({
        branches,
        value,
        root: schemaRoot,
        picked: pickedShape,
        setPicked: setPickedShape,
        onValueChange,
        resolvedResources,
        registry,
      });
      return (
        <UnionField
          shapes={shapes}
          branches={branches}
          // Where no picker stands beside the union, its shapes are the tabs.
          tabs={tagOptions.length === 0 || !!compact || tagPicker !== undefined}
          renderBranch={(branch) => (
            <FieldControl
              rootFieldName={rootFieldName}
              fieldPath={fieldPath}
              addressPath={address}
              prop={
                mixedUnion && isReferenceForm(branch)
                  ? { ...branch, "x-telo-ref": prop["x-telo-ref"] }
                  : branch
              }
              value={value}
              onValueChange={onValueChange}
              onFieldBlur={onFieldBlur}
              onErrorChange={onErrorChange}
              resolvedResources={resolvedResources}
              rootCelEval={evalMode}
              onSelectResource={onSelectResource}
              onOpenInline={onOpenInline}
              onMoveDeclaration={onMoveDeclaration}
              celTarget={celTarget}
              fieldDiagnostics={fieldDiagnostics}
              typeKinds={typeKinds}
              registry={registry}
              label={label}
              required={required}
              // The union's own field heads the branch, so an object branch's
              // members are drawn in place rather than behind a second header.
              flat
              headedByUnion={!flat || headedByUnion}
              stacked={stacked}
              asBranch
              accessibleName={accessibleName}
            />
          )}
        />
      );
    }

    if (kind === "object" && isOneOfVariantSchema(prop)) {
      descends = true;
      return (
        <OneOfVariantField
          rootFieldName={rootFieldName}
          fieldPath={fieldPath}
          prop={prop}
          value={value}
          onValueChange={onValueChange}
          onFieldBlur={onFieldBlur}
          onErrorChange={onErrorChange}
          resolvedResources={resolvedResources}
          rootCelEval={evalMode}
          onSelectResource={onSelectResource}
          onOpenInline={onOpenInline}
          onMoveDeclaration={onMoveDeclaration}
          celTarget={celTarget}
          fieldDiagnostics={fieldDiagnostics}
          addressPath={address}
          typeKinds={typeKinds}
          registry={registry}
        />
      );
    }

    if (kind === "object" && prop.properties) {
      descends = true;
      return (
        <ObjectField
          rootFieldName={rootFieldName}
          fieldPath={fieldPath}
          prop={prop}
          value={value}
          onValueChange={onValueChange}
          onFieldBlur={onFieldBlur}
          onErrorChange={onErrorChange}
          resolvedResources={resolvedResources}
          rootCelEval={evalMode}
          onSelectResource={onSelectResource}
          onOpenInline={onOpenInline}
          onMoveDeclaration={onMoveDeclaration}
          celTarget={celTarget}
          fieldDiagnostics={fieldDiagnostics}
          addressPath={address}
          typeKinds={typeKinds}
          registry={registry}
          label={label}
          required={required}
          flat={flat}
          stacked={stacked}
          bare={bare}
          omitMembers={omitMembers}
          memberTagMemory={memberTagMemory}
        />
      );
    }

    if (kind === "array" && itemField?.problem && !isSchemaFragmentSlot(itemField.prop)) {
      return <UnresolvedShapeField problem={itemField.problem} />;
    }

    if (kind === "array" && items?.type === "object" && items.properties) {
      descends = true;
      return (
        <ArrayObjectField
          rootFieldName={rootFieldName}
          fieldPath={fieldPath}
          itemSchema={items}
          value={value}
          onValueChange={onValueChange}
          onFieldBlur={onFieldBlur}
          onErrorChange={onErrorChange}
          resolvedResources={resolvedResources}
          rootCelEval={evalMode}
          onSelectResource={onSelectResource}
          onOpenInline={onOpenInline}
          onMoveDeclaration={onMoveDeclaration}
          celTarget={celTarget}
          fieldDiagnostics={fieldDiagnostics}
          addressPath={address}
          typeKinds={typeKinds}
          registry={registry}
        />
      );
    }

    if (kind === "object" && (isMapValueSchema(prop.additionalProperties) || isValueMap(prop, evalMode))) {
      descends = true;
      return (
        <MapField
          rootFieldName={rootFieldName}
          fieldPath={fieldPath}
          prop={prop}
          value={value}
          onValueChange={onValueChange}
          onFieldBlur={onFieldBlur}
          onErrorChange={onErrorChange}
          resolvedResources={resolvedResources}
          rootCelEval={evalMode}
          onSelectResource={onSelectResource}
          onOpenInline={onOpenInline}
          onMoveDeclaration={onMoveDeclaration}
          celTarget={celTarget}
          fieldDiagnostics={fieldDiagnostics}
          addressPath={address}
          typeKinds={typeKinds}
          registry={registry}
          label={label}
          required={required}
          flat={flat}
          headedByUnion={headedByUnion}
          bare={bare}
        />
      );
    }

    if (kind === "object") {
      return <JsonSchemaField value={value} onValueChange={onValueChange} onBlur={onBlur} />;
    }

    if (kind === "array" && items) {
      descends = true;
      return (
        <ScalarArrayField
          rootFieldName={rootFieldName}
          fieldPath={fieldPath}
          itemSchema={items}
          value={value}
          onValueChange={onValueChange}
          onFieldBlur={onFieldBlur}
          onErrorChange={onErrorChange}
          resolvedResources={resolvedResources}
          rootCelEval={evalMode}
          onSelectResource={onSelectResource}
          onOpenInline={onOpenInline}
          onMoveDeclaration={onMoveDeclaration}
          celTarget={celTarget}
          fieldDiagnostics={fieldDiagnostics}
          addressPath={address}
          typeKinds={typeKinds}
          registry={registry}
          label={label}
        />
      );
    }

    if (kind === "array") {
      return <UnsupportedField label={typeof prop.title === "string" ? prop.title : fieldPath} />;
    }

    return (
      <ScalarField
        prop={prop}
        value={value}
        kind={kind}
        onValueChange={onValueChange}
        onBlur={onBlur}
        target={celTarget ? { ...celTarget, path: pointerToKeys(fieldPointerOf) } : undefined}
      />
    );
  }

  // Offered tags, not the eval mode, decide whether the field gets a picker: an
  // `!include-bytes` slot need not be CEL-eligible at all, and gating on eval
  // would leave a byte slot with no way to author it.
  const tagOptions = fieldTagOptions(writtenProp, scope, rootCelEval, celTarget, address);
  const rendered = (
    <ControlNamingProvider value={{ id: controlId, name: accessibleName, label }}>
      {renderInner()}
    </ControlNamingProvider>
  );
  // A shape taken from another document is read there, all the way down.
  const inner =
    schemaRoot === scope.root ? (
      rendered
    ) : (
      <SchemaScopeContext.Provider value={{ ...scope, root: schemaRoot }}>
        {rendered}
      </SchemaScopeContext.Provider>
    );
  if (asBranch) return inner;

  // A container's children carry their own messages, so it says only what names
  // it exactly; a leaf is where the path ends as far as this form renders, so it
  // claims everything below it — which is what keeps a diagnostic pointing into
  // a JSON blob or an un-rendered key visible instead of vanishing.
  const own = descends
    ? diagnosticsAt(fieldDiagnostics, address)
    : diagnosticsUnder(fieldDiagnostics, address);
  const withTags = tagOptions.length > 0 && (!compact || tagPicker !== undefined);
  const wrapped = withTags ? (
    <ValueTagField
      part={tagPicker === "only" ? "picker" : tagPicker && "editor"}
      memory={tagMemory}
      corner={bare}
      options={tagOptions}
      evalMode={evalMode}
      value={value}
      onValueChange={onValueChange}
      onBlur={onBlur}
      // A shape is picked by the union's own field, which the lone picker is not.
      shapes={tagPicker === "only" ? undefined : shapes}
      // This field's own address: the form's scope plus where the field sits in
      // it. Composed here because `fieldPath` is this component's to know.
      celTarget={
        celTarget
          ? { ...celTarget, path: fieldConcretePath }
          : undefined
      }
    >
      {inner}
    </ValueTagField>
  ) : (
    inner
  );

  if (tagPicker === "only") {
    return withTags ? (
      <ControlNamingProvider value={{ id: controlId, name: accessibleName, label }}>
        {wrapped}
      </ControlNamingProvider>
    ) : null;
  }

  // Self-headed fields render their own description inside the collapsible
  // trigger; everything else gets a description row below.
  const showDescription =
    !compact && !helpInLabel && !ownsDescription(prop, evalMode) && typeof prop.description === "string";

  // Colour the control itself, and only for a LEAF: a container's `own` holds
  // just what names it exactly, and a descendant selector there would paint
  // every input inside it.
  const worst = own.length ? worstUnder(own, address) : null;
  const tint = !descends && worst != null ? severityFieldClass(worst) : null;

  // One wrapper whatever is around the control: a diagnostic arriving or leaving
  // while the user types must not change the control's place in the tree, or
  // React would mount it afresh and take the focus and the text with it.
  return (
    <div className={cn("flex flex-col gap-1", tint)}>
      {/* The value tag's own controls (the CEL editor, the tag text box) are
          named by THIS field, not by the field enclosing it. */}
      <ControlNamingProvider value={{ id: controlId, name: accessibleName, label }}>
        {wrapped}
      </ControlNamingProvider>
      {/* Before the description: what is WRONG with the value outranks what the
          field is for, and the help text is long enough to push a message out
          of sight. */}
      {own.length > 0 && <FieldDiagnostics diagnostics={own} />}
      {showDescription && (
        <span
          className="text-xs text-zinc-400 dark:text-zinc-500"
          data-tooltip={firstSentence(String(prop.description)) === prop.description ? undefined : String(prop.description)}
        >
          {firstSentence(String(prop.description))}
        </span>
      )}
    </div>
  );
}
