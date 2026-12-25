import { localRefName } from "./ref-sentinel-target.js";
import { isExpansionSentinel, isRefSentinel } from "@telorun/templating";
import { isResolvedReference } from "./resolved-reference.js";
import { kindScopeOf, printWrittenKind } from "./kind-spelling.js";
import { acceptsRole, dispatchTargetsOf, quotedKindList } from "./role-roster.js";
import { isGeneratedDeclaration } from "./generated-name.js";

/**
 * A templated `Telo.Definition`'s `targets:` — the entries its instance STARTS,
 * in order, when it runs. The template twin of an Application's boot sequence:
 * `run:` forwards one `run()` to one entry, which cannot start a server beside
 * the poller that feeds it; `targets:` runs each listed entry through the
 * kernel's run path, so every one keeps its own trace span and its own effect
 * frame, and all of them stay up for as long as the instance does.
 *
 * An item is a `!ref <entry>`, an inline declaration of a startable kind, or —
 * inside the template body — an `!if` / `!switch` / `!for-each` choosing or
 * emitting either. The expanded body is what is read: an inline target is
 * hoisted into `resources:` under its generated identity
 * (`hoistInlineTargets`, `template-expansion.ts`) and its item becomes the
 * reference to it. Each item's kind is held to the kinds the defining role's
 * `dispatchTargets.targets` lists, by the one acceptance rule. Read on the
 * written definition, a construct is left to the expansion that decides it.
 *
 * One reader, shared by `telo check` and the kernel, so the two refuse the same
 * manifests with the same words. Browser-safe.
 */

/** A `targets:` item that names an entry. */
export interface TemplateTarget {
  index: number;
  /** The `!ref` source as written (`Self.` kept), or the generated identity of
   *  a hoisted inline target. */
  source: string;
  /** The entry name it resolves to (`Self.` stripped). */
  name: string;
}

export interface TemplateTargetProblem {
  code:
    | "TEMPLATE_TARGETS_INVALID"
    | "TEMPLATE_TARGET_UNKNOWN"
    | "TEMPLATE_TARGETS_WITH_RUN"
    | "REFERENCE_KIND_MISMATCH";
  path: string;
  message: string;
  /** The nearest entry name, for `TEMPLATE_TARGET_UNKNOWN`. */
  suggestion?: string;
}

/** The entries a definition's expanded `targets:` starts, in order: each
 *  `!ref`, and each hoisted inline target. Anything else is skipped here;
 *  {@link templateTargetProblems} reports it. */
export function templateTargetsOf(definition: Record<string, unknown>): TemplateTarget[] {
  const raw = definition.targets;
  if (!Array.isArray(raw)) return [];
  const out: TemplateTarget[] = [];
  raw.forEach((item, index) => {
    if (isRefSentinel(item)) out.push({ index, source: item.source, name: localRefName(item) });
    else if (isResolvedReference(item)) out.push({ index, source: item.name, name: item.name });
  });
  return out;
}

/**
 * Everything wrong with a definition's `targets:` beside the role that may write
 * it (`templateDispatchRoleProblems`). `nearest` picks a suggestion for an
 * unknown entry name; the caller owns the distance rule.
 *
 * A definition whose entries are named by CEL (the deprecated form) skips the
 * name check: nothing can decide what such an entry is called.
 */
export function templateTargetProblems(
  definition: Record<string, unknown>,
  nearest?: (name: string, candidates: string[]) => string | undefined,
  /** The role of a target's kind, read in the defining module's scope; absent,
   *  no target's kind is judged. */
  roleOf?: (kind: string) => string | undefined,
  /** The entries the body declares as written, which a message lists and a
   *  suggestion names; by default the entries it holds. */
  written?: readonly string[],
  /** The definition's own role, whose `dispatchTargets.targets` an item's kind
   *  is held to; a role not yet known, or one whose kinds write no `targets:`,
   *  judges no item's kind. */
  definingRole?: string,
): TemplateTargetProblem[] {
  const raw = definition.targets;
  if (raw === undefined || raw === null) return [];
  const problems: TemplateTargetProblem[] = [];
  if (!Array.isArray(raw)) {
    problems.push({
      code: "TEMPLATE_TARGETS_INVALID",
      path: "targets",
      message:
        "'targets:' must be a list of what to start: '!ref <entry>' naming a 'resources:' entry, or an " +
        "inline declaration of a service, a task or an operation.",
    });
    return problems;
  }

  if (definition.run !== undefined && definition.run !== null) {
    problems.push({
      code: "TEMPLATE_TARGETS_WITH_RUN",
      path: "targets",
      message:
        "'targets:' and 'run:' both say what running this kind does — declare one. " +
        "A single entry is 'targets: [!ref <entry>]'.",
    });
  }

  const entries = Array.isArray(definition.resources) ? definition.resources : [];
  const accepted = dispatchTargetsOf(definingRole, "targets");
  /** The refusal of a target at `path` declaring or naming `kind`, or nothing. */
  const kindProblem = (path: string, kind: string, verb: "declares" | "names"): TemplateTargetProblem | undefined => {
    const found = accepted ? roleOf?.(kind) : undefined;
    if (found === undefined || acceptsRole(accepted!, found)) return undefined;
    return {
      code: "REFERENCE_KIND_MISMATCH",
      path,
      message:
        `'${path}' ${verb} a ${printWrittenKind(kind, kindScopeOf(definition))}, which extends '${found}', not ` +
        `${quotedKindList(accepted!)} — a target is entered when the instance runs.`,
    };
  };
  const names: string[] = [];
  const kindOfEntry = new Map<string, string>();
  let anyDynamic = false;
  for (const entry of entries) {
    const metadata = (entry as { metadata?: { name?: unknown } } | undefined)?.metadata;
    // An entry extraction named itself is not one the author can name.
    if (metadata && isGeneratedDeclaration(entry as { metadata?: unknown })) continue;
    // A choice or a family names its declaration on its tag: read on the
    // written definition, that name is an entry the expansion declares.
    const name = metadata?.name;
    if (typeof name === "string") {
      names.push(name);
      const kind = (entry as { kind?: unknown }).kind;
      if (typeof kind === "string") kindOfEntry.set(name, kind);
    } else if (name !== undefined) anyDynamic = true;
  }

  raw.forEach((item, index) => {
    const path = `targets[${index}]`;
    // A choice or a repeat is judged in the expansion that decides it.
    if (isExpansionSentinel(item)) return;
    if (isResolvedReference(item) || isInlineTarget(item)) {
      const problem = kindProblem(path, (item as { kind: string }).kind, isResolvedReference(item) ? "names" : "declares");
      if (problem) problems.push(problem);
      return;
    }
    if (!isRefSentinel(item)) {
      problems.push({
        code: "TEMPLATE_TARGETS_INVALID",
        path,
        message:
          `'${path}' must be '!ref <entry>', naming a 'resources:' entry to start, or an inline ` +
          `declaration of a service, a task or an operation.`,
      });
      return;
    }
    const name = localRefName(item);
    const entryKind = kindOfEntry.get(name);
    if (entryKind !== undefined) {
      const problem = kindProblem(path, entryKind, "names");
      if (problem) problems.push(problem);
      return;
    }
    if (names.includes(name) || anyDynamic) return;
    const listed = (written ?? names).filter((each) => each !== name);
    const suggestion = nearest?.(name, listed);
    problems.push({
      code: "TEMPLATE_TARGET_UNKNOWN",
      path,
      message:
        `'${path}: !ref ${item.source}' names no entry in 'resources:'. ` +
        `Available: ${listed.join(", ") || "(none)"}.` +
        (suggestion ? ` Did you mean '${suggestion}'?` : ""),
      ...(suggestion ? { suggestion } : {}),
    });
  });
  return problems;
}

/** An inline declaration written as a target: a mapping with a `kind`. */
function isInlineTarget(item: unknown): boolean {
  return (
    !!item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    typeof (item as { kind?: unknown }).kind === "string" &&
    !isRefSentinel(item)
  );
}
