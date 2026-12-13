import { selectUnionBranch } from "@telorun/analyzer";
import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import type { RefResolver } from "./ref-candidates";
import { buildEditorDefaultValue } from "./default-value";
import { inferType } from "./field-control";
import { useControlName } from "./field-naming";
import { resolveField } from "./schema-scope";
import type { JsonSchemaProperty, ResolvedResourceOption } from "./types";

/**
 * A field whose value is one of several SHAPES — `anyOf` / `oneOf` with no
 * `type` or `properties` of its own, so no single control can draw it: a text
 * that is a string or an object, a value that is a constant or a path.
 *
 * Its branches are read through every reference and every nested union of the
 * same kind, so a union holding a union offers the leaves side by side. Which
 * branch a value is written against is the analyzer's rule
 * (`selectUnionBranch`); the author may pick another, which rewrites the value
 * to that branch's default.
 */

function isTypelessUnion(node: JsonSchemaProperty): boolean {
  // `type: object` beside the choice only restates what every branch is.
  if ((node.type !== undefined && node.type !== "object") || node.properties !== undefined) {
    return false;
  }
  return Array.isArray(node.anyOf) || Array.isArray(node.oneOf);
}

/** The shapes a union admits, nested unions flattened; empty when `prop` is not
 *  a union of two or more shapes. */
export function unionBranches(
  prop: JsonSchemaProperty,
  root: Record<string, unknown> | undefined,
): JsonSchemaProperty[] {
  if (!isTypelessUnion(prop)) return [];
  const out: JsonSchemaProperty[] = [];
  const open = new Set<object | string>();
  const visit = (raw: unknown) => {
    if (typeof raw !== "object" || raw === null) return;
    // A resolved `$ref` is a fresh object on every call, so a self-referencing union is tracked by its reference.
    const ref = (raw as { $ref?: unknown }).$ref;
    const key = typeof ref === "string" ? ref : raw;
    const node = resolveField(raw as JsonSchemaProperty, { root }).prop;
    if (isTypelessUnion(node) && !open.has(key)) {
      open.add(key);
      for (const branch of (node.anyOf ?? node.oneOf) as unknown[]) visit(branch);
      return;
    }
    out.push(node);
  };
  for (const branch of (prop.anyOf ?? prop.oneOf) as unknown[]) visit(branch);
  return out.length >= 2 ? out : [];
}

/** The text a required member of an object branch is fixed to, which names the
 *  branch of a union tagged on that member. */
function constantMember(branch: JsonSchemaProperty): string | undefined {
  if (!Array.isArray(branch.required)) return undefined;
  for (const key of branch.required) {
    const member: unknown = branch.properties?.[key];
    if (typeof member === "object" && member !== null && "const" in member) {
      const fixed = (member as { const: unknown }).const;
      if (typeof fixed === "string") return fixed;
    }
  }
  return undefined;
}

/** What a branch is called in the picker: its title, else its constant, else the
 *  members an object of it must hold, else its type. */
export function branchLabel(branch: JsonSchemaProperty): string {
  if (typeof branch.title === "string") return branch.title;
  if ("const" in branch) return JSON.stringify(branch.const);
  const tag = constantMember(branch);
  if (tag !== undefined) return tag;
  if (inferType(branch) === "object" && Array.isArray(branch.required) && branch.required.length) {
    return branch.required.join(", ");
  }
  return typeof branch.type === "string" ? branch.type : "value";
}

/** The picker's label of each branch; branches sharing a title are told apart by
 *  the members they hold or their type. */
export function branchLabels(branches: JsonSchemaProperty[]): string[] {
  const labels = branches.map(branchLabel);
  return labels.map((label, index) => {
    if (labels.indexOf(label) === labels.lastIndexOf(label)) return label;
    const branch = branches[index];
    const held =
      inferType(branch) === "object" && Array.isArray(branch.required) && branch.required.length
        ? branch.required.join(", ")
        : inferType(branch);
    return `${label} (${held})`;
  });
}

/** The kind a value has in JSON Schema's vocabulary. */
function valueKind(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : typeof value;
}

/** The branch the analyzer selects for `value`, or -1 when none fits alone. */
function selectedIndex(
  branches: JsonSchemaProperty[],
  value: unknown,
  root: Record<string, unknown> | undefined,
): number {
  const selected = selectUnionBranch({ anyOf: branches }, value, root ?? {});
  return branches.indexOf(selected as JsonSchemaProperty);
}

/** The branch `value` is written against: the one the analyzer selects, else the
 *  first whose type admits the value, else the first. */
export function branchIndexOf(
  branches: JsonSchemaProperty[],
  value: unknown,
  root: Record<string, unknown> | undefined,
): number {
  const selected = selectedIndex(branches, value, root);
  if (selected !== -1) return selected;
  const kind = valueKind(value);
  const admitting = branches.findIndex(
    (branch) => branch.type === kind || (branch.type === "integer" && kind === "number"),
  );
  return admitting === -1 ? 0 : admitting;
}

/** True when the chosen branch draws fields of its own beneath it. */
export function branchDescends(branch: JsonSchemaProperty): boolean {
  const kind = inferType(branch);
  return kind === "object" || kind === "array";
}

/** What a branch says under its name in the shape menu: a fixed value, or the
 *  type it holds when its name is a title that does not say so. */
function branchHint(branch: JsonSchemaProperty, label: string): string | undefined {
  if ("const" in branch || (Array.isArray(branch.enum) && branch.enum.length === 1)) {
    return "A fixed value";
  }
  const held = inferType(branch);
  return held === label ? undefined : held;
}

/** The branch a bare "value" stands for: the first that is not a fixed value. */
function openBranchIndex(branches: JsonSchemaProperty[]): number {
  const open = branches.findIndex(
    (branch) => !("const" in branch) && !(Array.isArray(branch.enum) && branch.enum.length === 1),
  );
  return open === -1 ? 0 : open;
}

/** Whether `branch` is the fixed value `value`. */
function isFixedValue(branch: JsonSchemaProperty, value: unknown): boolean {
  return "const" in branch && JSON.stringify(branch.const) === JSON.stringify(value);
}

/** A union's shapes as a menu offers them, and the choice among them. */
export interface UnionShapes {
  labels: string[];
  hints: (string | undefined)[];
  /** The branch the value is written against. */
  active: number;
  /** The branch a bare "value" selects. */
  open: number;
  /** Whether `value` is written against branch `index`. */
  fits(value: unknown, index: number): boolean;
  /** Rewrites the value to branch `index`'s default. */
  pick(index: number): void;
}

/** The shapes of a union and the choice among them. A value no branch selects
 *  alone (an object just switched to, with nothing in it yet) keeps the branch
 *  the author picked, which the caller holds as `picked`. */
export function unionShapes({
  branches,
  value,
  root,
  picked,
  setPicked,
  onValueChange,
  resolvedResources,
  registry,
}: {
  branches: JsonSchemaProperty[];
  value: unknown;
  root: Record<string, unknown> | undefined;
  picked: number | undefined;
  setPicked: (index: number) => void;
  onValueChange: (next: unknown) => void;
  resolvedResources: ResolvedResourceOption[];
  registry?: RefResolver | null;
}): UnionShapes {
  const labels = branchLabels(branches);
  const fitting = selectedIndex(branches, value, root);
  // A value several branches admit is the fixed one when it is that value.
  const fixed = branches.findIndex((branch) => isFixedValue(branch, value));
  return {
    labels,
    hints: branches.map((branch, index) => branchHint(branch, labels[index])),
    active:
      fitting !== -1
        ? fitting
        : (picked ?? (fixed !== -1 ? fixed : branchIndexOf(branches, value, root))),
    open: openBranchIndex(branches),
    fits: (other, index) =>
      selectedIndex(branches, other, root) === index || isFixedValue(branches[index], other),
    pick(index) {
      setPicked(index);
      const branch = branches[index];
      onValueChange(
        "const" in branch ? branch.const : buildEditorDefaultValue(branch, resolvedResources, registry),
      );
    },
  };
}

interface UnionFieldProps {
  shapes: UnionShapes;
  branches: JsonSchemaProperty[];
  /** Draws the shape choice as tabs; off where the value's menu holds it. */
  tabs: boolean;
  /** Draws the chosen branch's own control for the same value. */
  renderBranch: (branch: JsonSchemaProperty) => ReactNode;
}

export function UnionField({ shapes, branches, tabs, renderBranch }: UnionFieldProps) {
  const name = useControlName();
  const { labels, active } = shapes;

  return (
    <div className="flex flex-col gap-2">
      {tabs && (
        <Tabs
          value={String(active)}
          onValueChange={(next) => {
            if (Number(next) !== active) shapes.pick(Number(next));
          }}
          className="min-w-0 max-w-full overflow-x-auto"
        >
          <TabsList className="w-max shrink-0" aria-label={`${name ?? "Value"} shape`}>
            {labels.map((label, index) => (
              <TabsTrigger key={index} value={String(index)} className="px-2 text-xs">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {renderBranch(branches[active])}
    </div>
  );
}
