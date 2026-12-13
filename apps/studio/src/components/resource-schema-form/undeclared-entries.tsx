import { isRecord } from "../../lib/utils";
import type { CelEvalMode } from "./cel-utils";
import type { FieldDiagnostic } from "./field-diagnostics";
import { MapField } from "./map-field";
import type { RefResolver } from "./ref-candidates";
import type {
  CelFieldTarget,
  JsonSchemaProperty,
  ResolvedResourceOption,
  TypeKindOption,
} from "./types";

/** The written keys an object's schema does not declare, when it accepts them
 *  (`additionalProperties` is `true` or a schema); undefined when there are none. */
export function undeclaredEntries(
  prop: JsonSchemaProperty,
  value: unknown,
): Record<string, unknown> | undefined {
  const extra = prop.additionalProperties;
  if (!isRecord(value) || !(extra === true || isRecord(extra))) return undefined;
  const declared = new Set(Object.keys(prop.properties ?? {}));
  const entries = Object.entries(value).filter(([key, entry]) => !declared.has(key) && entry !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** The object with its undeclared entries replaced by `next`. */
export function withUndeclaredEntries(
  prop: JsonSchemaProperty,
  value: Record<string, unknown>,
  next: unknown,
): Record<string, unknown> | undefined {
  const declared = new Set(Object.keys(prop.properties ?? {}));
  const kept = Object.entries(value).filter(([key]) => declared.has(key));
  const merged = Object.fromEntries([...kept, ...Object.entries(isRecord(next) ? next : {})]);
  return Object.keys(merged).length > 0 ? merged : undefined;
}

interface UndeclaredEntriesProps {
  prop: JsonSchemaProperty;
  value: Record<string, unknown>;
  entries: Record<string, unknown>;
  onValueChange: (next: Record<string, unknown> | undefined) => void;
  rootFieldName: string;
  fieldPath: string;
  addressPath: string;
  onFieldBlur?: (name: string) => void;
  onErrorChange?: (fieldPath: string, hasError: boolean) => void;
  resolvedResources: ResolvedResourceOption[];
  rootCelEval?: CelEvalMode | null;
  onSelectResource?: (kind: string, name: string) => void;
  onOpenInline?: (fieldPath: string, kind: string) => void;
  onMoveDeclaration?: (fieldPath: string, direction: "extract" | "inline") => void;
  celTarget?: CelFieldTarget;
  fieldDiagnostics?: FieldDiagnostic[];
  typeKinds?: TypeKindOption[];
  registry?: RefResolver | null;
}

/** What is written beside an object's declared members, as a map of values, so
 *  no written key is invisible in the form. */
export function UndeclaredEntries({
  prop,
  value,
  entries,
  onValueChange,
  ...rest
}: UndeclaredEntriesProps) {
  return (
    <MapField
      {...rest}
      prop={{ type: "object", title: "Other entries", additionalProperties: prop.additionalProperties }}
      value={entries}
      onValueChange={(next) => onValueChange(withUndeclaredEntries(prop, value, next))}
      defaultOpen
    />
  );
}
