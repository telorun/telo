import { INVOKE_STEP_FRAGMENT, manifestFragmentOf, readRefSlot, topologyRoleOf } from "@telorun/analyzer";
import { isRecord } from "../lib/utils";
import { resolveRef } from "../schema-utils";
import { isCanvasDrawn, markCanvasDrawn } from "./resource-schema-form/canvas-drawn";
import { inlineResourceKind, refValueText } from "./resource-schema-form/ref-candidates";

/** One headed group of the detail panel's form. */
export interface DetailSection {
  id: "call" | "entry" | "resource" | "contract";
  title: string;
  fields: string[];
}

/** What the panel draws of an object, and what it leaves to the canvas. */
export interface DetailLayout {
  /** The schema with what the canvas draws — references and lists, at any
   *  depth — marked, so no form draws them. */
  schema: Record<string, unknown>;
  /** In reading order; a field in none is drawn last, unheaded. */
  sections: DetailSection[];
}

const STRUCTURE_ROLES = new Set(["steps", "entries", "branch", "branch-list", "case-map"]);
/** The three parts of a resource's own invocation contract. */
const CONTRACT_FIELDS = ["inputType", "outputType", "throws"];

interface LayoutInput {
  /** The object schema the form draws, and the document its `$ref`s resolve in. */
  schema: Record<string, unknown>;
  document?: Record<string, unknown>;
  values: Record<string, unknown>;
  /** An entry of a list (a step, a mount, a route), else a resource's own body. */
  scope: "entry" | "resource";
  /** What an entry is called ("Step", "Mount"); a generic word without one. */
  entryWord?: string;
  /** The resource's capability, inherited along `extends`. */
  capability?: string;
  /** The capability of what a call value names, where it resolves. */
  calleeCapability?: (value: unknown) => string | undefined;
  /** The canvas draws the slots and lists; without it nothing is left to it. */
  canvasDraws: boolean;
}

/** A reference, or a declaration written at the slot: what the canvas draws. */
function drawnAsSlot(value: unknown): boolean {
  return value === undefined || refValueText(value) !== null || inlineResourceKind(value) !== null;
}

function isReferenceSlot(prop: unknown): boolean {
  const slot = isRecord(prop) ? readRefSlot(prop) : undefined;
  if (!slot || slot.kinds.length === 0) return false;
  // A slot that only names a shape is drawn only where a declaration is written in it.
  return !(slot.uses.length === 1 && slot.uses[0] === "schema");
}

/** Whether the canvas draws this property, so the panel does not. */
function drawnByCanvas(prop: unknown, value: unknown, root: unknown): boolean {
  if (!isRecord(prop)) return false;
  const role = topologyRoleOf(prop);
  if (role && STRUCTURE_ROLES.has(role)) return true;
  if (isReferenceSlot(prop) && drawnAsSlot(value)) return true;
  const items = prop.type === "array" ? resolveRef(prop.items, root) : undefined;
  return (
    isReferenceSlot(items) &&
    (value === undefined || (Array.isArray(value) && value.every(drawnAsSlot)))
  );
}

/** Whether a selection that names a whole list is drawn entirely by the canvas. */
export function drawsWholeList(schema: unknown, document: unknown, value: unknown): boolean {
  const resolved = isRecord(schema) ? resolveRef(schema, document) : undefined;
  return isRecord(resolved) && resolved.type === "array" && drawnByCanvas(resolved, value, document);
}

/** `schema` with the properties the canvas draws marked, at any depth, so no
 *  form draws them; an object holding nothing else is marked with them. */
function markCanvasSlots(
  schema: Record<string, unknown>,
  values: unknown,
  root: unknown,
): Record<string, unknown> {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const held = isRecord(values) ? values : {};
  const marked: Record<string, unknown> = {};
  for (const [name, prop] of Object.entries(properties)) {
    if (!isRecord(prop)) {
      marked[name] = prop;
    } else if (drawnByCanvas(resolveRef(prop, root), held[name], root)) {
      marked[name] = markCanvasDrawn(prop);
    } else if (prop.$ref === undefined && isRecord(prop.properties)) {
      const inner = markCanvasSlots(prop, held[name], root);
      const innerProps = Object.values(inner.properties as object);
      marked[name] = innerProps.length > 0 && innerProps.every(isCanvasDrawn) ? markCanvasDrawn(inner) : inner;
    } else {
      marked[name] = prop;
    }
  }
  return { ...schema, properties: marked };
}

/**
 * Where each property of an object goes, by what the schema says it is — never
 * by a kind's name. A reference slot and a step or entry list are the canvas's;
 * what is left is split into a call's own parts and the row's, or into the
 * resource's configuration and its invocation contract.
 */
export function detailLayout(input: LayoutInput): DetailLayout {
  const { values, scope } = input;
  const root = input.document ?? input.schema;
  const original = isRecord(input.schema.properties) ? input.schema.properties : {};
  const resolved = new Map(Object.keys(original).map((name) => [name, resolveRef(original[name], root)]));
  const schema = input.canvasDraws ? markCanvasSlots(input.schema, values, root) : input.schema;
  const names = Object.entries(isRecord(schema.properties) ? schema.properties : {})
    .filter(([, prop]) => !isCanvasDrawn(prop))
    .map(([name]) => name);
  const take = (wanted: readonly string[]) => wanted.filter((name) => names.includes(name));
  const rest = (taken: readonly string[]) => names.filter((name) => !taken.includes(name));

  if (scope === "resource") {
    const invocable = input.capability === "Telo.Invocable" || input.capability === "Telo.Runnable";
    const contract = invocable ? take(CONTRACT_FIELDS) : [];
    return {
      schema,
      sections: [
        { id: "resource", title: "Resource", fields: rest(contract) },
        { id: "contract", title: "Contract", fields: contract },
      ].filter((section) => section.fields.length > 0) as DetailSection[],
    };
  }

  // A call is a slot used as `call`; its target's capability says what it takes.
  const slotOf = (name: string) => {
    const prop = resolved.get(name);
    return isRecord(prop) ? readRefSlot(prop) : undefined;
  };
  const callName = Object.keys(original).find((name) => slotOf(name)?.uses.includes("call"));
  const callSlot = callName ? slotOf(callName) : undefined;
  const call: string[] = [];
  if (callName && callSlot) {
    const calleeCapability = input.calleeCapability?.(values[callName]);
    const argumentMap = callSlot.inputs?.match(/^\/([^/]+)$/)?.[1];
    const named =
      argumentMap ?? names.find((name) => topologyRoleOf(resolved.get(name)) === "inputs");
    // A runnable is run with no arguments, so it has no map to draw.
    if (named && calleeCapability !== "Telo.Runnable") call.push(named);
    const options =
      manifestFragmentOf(input.schema) === INVOKE_STEP_FRAGMENT
        ? names.filter((name) => name === "retry" || name === "timeout")
        : names.filter((name) => manifestFragmentOf(resolved.get(name)) === "RetryPolicy");
    call.push(...options);
  }
  const callShown = take([...new Set(call)]);
  return {
    schema,
    sections: [
      { id: "call", title: "Call", fields: callShown },
      { id: "entry", title: input.entryWord ?? "Entry", fields: rest(callShown) },
    ].filter((section) => section.fields.length > 0) as DetailSection[],
  };
}
