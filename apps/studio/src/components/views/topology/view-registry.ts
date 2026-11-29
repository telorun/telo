import { isRecord } from "../../../lib/utils";
import { stepsFieldName } from "../../../schema-utils";
import { entryListOf } from "./entry-list-model";
import type { TopologyViewContext, TopologyViewDescriptor } from "./topology-view";
import { ResourceFormView, RouterView } from "./views/adapters";
import { EntriesView } from "./views/EntriesView";
import { StepsView } from "./views/StepsView";

/** The ordinary resource form — the fallback every non-root kind has. */
export const FORM_VIEW_ID = "form";

/**
 * The body editors, in preference order — the first applicable one is what the
 * detail panel draws for the selected resource's body field.
 *
 * A body view draws ONE field of the resource (`consumes`), as a section of
 * its own; every other field stays in the ordinary resource form beside it, so
 * no field is editable in neither place. The `form` entry is that ordinary form
 * and the fallback for a kind with no body.
 *
 * A static array rather than runtime `register()` calls: these are all in-tree,
 * so a literal keeps the set tree-shakeable and exhaustively typed.
 */
export const TOPOLOGY_VIEWS: readonly TopologyViewDescriptor[] = [
  // A kind that declares its own topology outranks the generic containment
  // views AT DEPTH, and only there: descending onto a `Run.Sequence` is asking
  // for its steps, which is what the kind declared a canvas to show. At the root
  // the module's own views come first, and these do not apply at all.
  {
    id: "router",
    label: "Routes",
    description: "Route table of an HTTP-style router.",
    Component: RouterView,
    supports: (ctx) => ctx.kind?.topology === "Router",
    consumes: (schema) => named(entryListOf(schema)?.name),
  },
  // Keyed on the step-body ANNOTATION, not on `topology: Sequence`. A step body
  // is a shared manifest fragment, so any kind can carry one; the per-kind opt-in
  // covered only the kinds written before that was true, and a composer adopting
  // the fragment would have got no view at all.
  {
    id: "sequence",
    label: "Steps",
    description: "The body this kind runs, in order.",
    Component: StepsView,
    supports: (ctx) => ctx.hasSteps,
    consumes: (schema) => named(stepsFieldName(schema)),
  },
  // Keyed on the entry-list ANNOTATION, like the step list beside it. An entry
  // is a configured attachment — a mount with its path, an MCP tool with its
  // name and description — and the containment views draw only the resource it
  // names, losing both the configuration and the sequence. For a mount the
  // sequence is match order, which makes the loss silent rather than cosmetic.
  {
    id: "entries",
    label: "Entries",
    description: "The list of configured entries, each naming what it dispatches to.",
    Component: EntriesView,
    supports: (ctx) => ctx.hasEntries,
    consumes: (schema) => named(entryListOf(schema)?.name),
  },
  {
    id: FORM_VIEW_ID,
    label: "Fields",
    description: "The resource's own configuration.",
    Component: ResourceFormView,
    supports: (ctx) => !ctx.isModuleRoot,
  },
];

/** One field name, or none. */
function named(name: string | undefined | null): string[] {
  return name ? [name] : [];
}

/** The focused kind's properties the view renders, which the ordinary form
 *  beside it leaves out. Empty for a view that declares nothing. */
export function consumedFields(
  view: TopologyViewDescriptor | null,
  schema: Record<string, unknown> | undefined,
): readonly string[] {
  if (!view?.consumes || !schema) return [];
  return view.consumes(schema);
}

/** Views applicable to what is focused, in preference order. Never empty for a
 *  resolvable resource — `form` accepts anything that is not the module root. */
export function candidateViews(ctx: TopologyViewContext): TopologyViewDescriptor[] {
  return TOPOLOGY_VIEWS.filter((v) => v.supports(ctx));
}

/**
 * The body view a kind gets beside its ordinary form, with the fields it draws —
 * or null for a kind whose only candidate is the form itself.
 */
export function bodyViewFor(
  ctx: TopologyViewContext,
  schema: Record<string, unknown>,
): { view: TopologyViewDescriptor; fields: readonly string[] } | null {
  const view = candidateViews(ctx).find((v) => v.id !== FORM_VIEW_ID);
  if (!view) return null;
  const fields = consumedFields(view, schema);
  return fields.length > 0 ? { view, fields } : null;
}

/**
 * Whether navigating into this focus shows anything the detail panel does not.
 *
 * Read off the same candidate set the host would resolve, rather than restated
 * as "has children or declares a topology": that phrasing is the registry's own
 * `supports` predicates spelled a second time, and the two would disagree the
 * first time a view widened what it accepts. The form is excluded because it is
 * the field editor the panel already renders beside the canvas.
 */
export function worthFocusing(ctx: TopologyViewContext): boolean {
  return candidateViews(ctx).some((v) => v.id !== FORM_VIEW_ID);
}

/**
 * The view to render given a remembered preference. A stale id — a view that
 * has been removed, or one the user picked for a different kind — falls back to
 * the first candidate rather than rendering nothing.
 */
export function resolveView(
  ctx: TopologyViewContext,
  preferredId: string | undefined,
): TopologyViewDescriptor | null {
  const candidates = candidateViews(ctx);
  return candidates.find((v) => v.id === preferredId) ?? candidates[0] ?? null;
}

/**
 * Key the remembered choice is stored under. The candidate SET, not the
 * resource: a preference is an answer to "which of these do I want", so every
 * focus offering the same set shares one — a Router resource remembers one view
 * and module roots another, without a per-resource pile of preferences that
 * would each have to be set once.
 */
export function viewChoiceKey(ctx: TopologyViewContext): string {
  return candidateViews(ctx)
    .map((v) => v.id)
    .join("+");
}
