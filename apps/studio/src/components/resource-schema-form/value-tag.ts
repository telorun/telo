import {
  holdsHostPath,
  isAtOrBeneathPath,
  isNeverInstantiated,
  resolvedPositions,
} from "@telorun/analyzer";
import { offeredValueTags as tagsOfferedAt, type ValueTag } from "@telorun/ide-support";
import {
  defaultRegistry,
  isTaggedSentinel,
  MODULE_FILE_ENGINE_NAMES,
  MODULE_PATH_ENGINE,
  PATH_ENGINE,
} from "@telorun/templating";
import type { CelEvalMode } from "./cel-utils";
import type { JsonSchemaProperty } from "./types";

/**
 * A YAML tag the form may author, and the widget that writes it.
 *
 * A tag is not a mode of one editor: `!cel` takes an EXPRESSION, `!include-bytes`
 * takes a module-relative PATH to a file that ships with the module, and an
 * untagged field takes the value itself. So a tag selects the writer and the
 * widget together. WHICH tags a field takes is the shared rule every editor
 * host applies; only the widget is the form's.
 */
export interface ValueTagOption extends ValueTag {
  /** What the author types under this tag. */
  editor: "expression" | "path";
}

/** The tags offerable at one field, each with its widget. A ref slot never
 *  reaches here — it is dispatched to the reference picker first.
 *  `accessorField` tells an accessor field from a place beneath one;
 *  `moduleFilesLegal` is whether a module-file tag is read at this place (see
 *  {@link moduleFilesLegalAt}). A location tag is offered only on a host path. */
export function offeredValueTags(
  prop: JsonSchemaProperty,
  evalMode: CelEvalMode | null,
  accessorField = false,
  moduleFilesLegal = true,
): ValueTagOption[] {
  return tagsOfferedAt(prop as Record<string, unknown>, evalMode, accessorField)
    .filter((tag) => {
      if (!MODULE_FILE_ENGINE_NAMES.has(tag.id)) return true;
      if (!moduleFilesLegal) return false;
      return tag.id !== MODULE_PATH_ENGINE || holdsHostPath(prop);
    })
    .map((tag) => ({
      ...tag,
      editor: tag.names ? "path" : "expression",
    }));
}

/** Whether a module-file tag at `path` of a resource is read at all: a module
 *  document is never instantiated, so the analyzer reads one only at the
 *  positions it resolves (a need's parameters, an import's input values). With
 *  no resource to judge, nothing contradicts the tag. */
export function moduleFilesLegalAt(
  resource: { kind: string; name: string } | undefined,
  fields: Record<string, unknown> | undefined,
  path: string,
): boolean {
  if (!resource || !isNeverInstantiated(resource.kind)) return true;
  const manifest = { ...fields, kind: resource.kind, metadata: { name: resource.name } };
  return isAtOrBeneathPath(path, resolvedPositions(manifest as never));
}

/** The tag a value currently carries, or null for an untagged one. A plain
 *  string holding `${{ }}` reads as untagged: it IS untagged in the manifest,
 *  a legacy spelling the analyzer reports and `telo migrate` rewrites — so the
 *  picker shows it for what it is. */
export function tagOf(value: unknown): string | null {
  return isTaggedSentinel(value) ? value.engine : null;
}

/** Whether a tag's scalar holds CEL, so it is edited with CEL's completions —
 *  asked of the engine, and of a `!path`, whose chain is CEL's member syntax. */
export function holdsCel(tag: string): boolean {
  return tag === PATH_ENGINE || defaultRegistry().get(tag)?.expressionRegions !== undefined;
}

/** The source text under a tag, or "" for a value carrying none. */
export function tagSourceOf(value: unknown): string {
  if (isTaggedSentinel(value)) return value.source;
  return typeof value === "string" ? value : "";
}

/** What an eval mode is called to someone who has not read the manifest spec:
 *  the words shown beside an expression, and the technical term kept in the
 *  tooltip. */
export function evalModeWords(mode: CelEvalMode): { label: string; hint: string } {
  switch (mode) {
    case "compile":
      return {
        label: "at start",
        hint: "Evaluated once when the application starts (compile). It can read variables and secrets, not request data.",
      };
    case "runtime":
      return {
        label: "per call",
        hint: "Evaluated each time it runs (runtime), with the call's own inputs in scope.",
      };
    case "delegated":
      return {
        label: "in the browser",
        hint: "Type-checked here and evaluated by whoever shows the result, such as the page (delegated).",
      };
    case "accessor":
      return {
        label: "names a place",
        hint: "Names a place for the consumer to read; it is never evaluated (accessor).",
      };
  }
}
