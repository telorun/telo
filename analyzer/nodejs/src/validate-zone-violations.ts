/**
 * `ZONE_ATTRIBUTE_VIOLATED` — a resource inside a region whose guarantee it
 * declares it cannot honour.
 *
 * The third leg of the zone-attribute mechanism, and the one that makes the
 * other two enforceable. `x-telo-provides-zone` says what a region guarantees
 * about its contents and `x-telo-requires-zone` says what a resource needs of
 * the region around it — but neither says *this resource breaks that
 * guarantee*, so until now an attribute could be declared, resolved and read
 * with nothing able to report the one thing it exists to prevent.
 *
 * **Generic over the whole vocabulary, and it names no kind.** The rule is one
 * sentence — *a region declaring attribute A must not contain a resource
 * declaring it violates A* — and it is run once per attribute in
 * `sdk/zone-attributes/` but `repeated`, whose violation a call can discharge
 * and which `repeat-check.ts` judges. So `noSuspend` (a parking kind inside a lease) and any
 * attribute added later are covered by the same traversal, and the durable-execution module
 * stays outside the analyzer's surface exactly as the topology-driven constraint
 * requires.
 *
 * **Both sentences are their authors' own.** The diagnostic prints the region's
 * declared reason and the violating kind's declared reason side by side, because
 * the useful message is the collision between two written claims — "this
 * transaction holds a connection a parked run would lose" against "this waits
 * for a delivery that may be days away" — and neither half is anything the
 * analyzer could generate.
 *
 * **Enforced at runtime, warned early**, like every other containment rule: the
 * walk under-approximates (an edge the call graph cannot see is invisible here),
 * and the runtime check in the violating controller is the real enforcement. It
 * is an ERROR rather than a warning nonetheless: where the walk *can* see the
 * path, the placement is decidably wrong — the region's promise and the
 * resource's rebuttal are both declarations, so nothing about the runtime can
 * reconcile them.
 *
 * Browser-safe: no Node built-ins.
 */
import { messageSubject } from "./declaration-label.js";
import { isGeneratedDeclaration } from "./generated-name.js";
import {
  SUSPENDING_BACKOFF_MS,
  ZONE_ATTRIBUTES,
  durationMs,
  retryBackoffMs,
  type ResourceDefinition,
  type ResourceManifest,
} from "@telorun/sdk";
import type { CallGraph, ResourceGraphNode } from "./call-graph.js";
import { RetryPolicySchema } from "./manifest-schemas.js";
import { decodePlainLiterals } from "./plain-literal-decoding.js";
import { findZoneRegions, type KindSchemaOf } from "./resolve-zone-containment.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { registeredKinds, type DefinitionLookup } from "./zone-kinds.js";
import { kindViolations } from "./zone-slot.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo";

export interface ZoneViolationArgs {
  graph: CallGraph;
  resolveDef: DefinitionLookup;
  schemaOf: KindSchemaOf;
  /** Only report against modules the entry owns — a published dependency's
   *  placement is not the consumer's to fix. */
  reportModules: ReadonlySet<string>;
}

export function validateZoneViolations(args: ZoneViolationArgs): AnalysisDiagnostic[] {
  const { graph, resolveDef, schemaOf, reportModules } = args;
  const diagnostics: AnalysisDiagnostic[] = [];
  const reported = new Set<string>();

  // What each kind in the graph declares it cannot honour, along `extends`,
  // resolved once. A graph holds many instances of few kinds, and this is a schema read.
  const resolver = registeredKinds(resolveDef);
  const violationsOf = new Map<ResourceDefinition, Record<string, string>>();
  const violations = (node: ResourceGraphNode): Record<string, string> => {
    const def = resolveDef(node.kind, (node.manifest.metadata as { module?: string } | undefined)?.module, node);
    if (!def) return {};
    let found = violationsOf.get(def);
    if (!found) violationsOf.set(def, (found = kindViolations(def, resolver) as Record<string, string>));
    return found;
  };

  for (const attribute of ZONE_ATTRIBUTES.keys()) {
    // The repeat check's (`repeat-check.ts`): the one violation a call may
    // discharge, by a stable value at a marked input or a guard around it.
    if (attribute === "repeated") continue;
    for (const region of findZoneRegions(graph, resolveDef, attribute, schemaOf)) {
      for (const contained of region.contents.values()) {
        // The one step-level rule, and it is separate because it is a property
        // of the STEP rather than of its target: a retry whose backoff is long
        // enough to park suspends the run from inside a region that promised
        // nothing in it would. Only `noSuspend` has such a rule, because only
        // `noSuspend` is broken by waiting.
        if (attribute === "noSuspend" && contained.node.type === "step") {
          const ownerNode = graph.nodes.get(contained.node.owner);
          const owner = ownerNode?.type === "resource" ? ownerNode : undefined;
          if (
            owner &&
            owned(owner.manifest, reportModules) &&
            suspendingBackoff(contained.node.step.retry)
          ) {
            const dedupe = `retry\0${contained.node.id}`;
            if (!reported.has(dedupe)) {
              reported.add(dedupe);
              diagnostics.push(
                retryViolationDiagnostic({
                  step: contained.node.name ?? contained.node.path,
                  path: contained.node.path,
                  owner,
                  provider: region.provider,
                  reason: region.reason,
                }),
              );
            }
          }
        }
        // A step node is a dispatch site, not a resource — whatever it reaches
        // is in `contents` in its own right, so judging the step too would
        // report one placement twice.
        if (contained.node.type !== "resource") continue;
        const manifest = contained.node.manifest;
        const rebuttal = violations(contained.node)[attribute];
        if (!rebuttal) continue;
        if (!owned(manifest, reportModules)) continue;

        const dedupe = `${region.provider.id}\0${region.slot}\0${contained.node.id}\0${attribute}`;
        if (reported.has(dedupe)) continue;
        reported.add(dedupe);

        diagnostics.push(
          violationDiagnostic({
            contained: contained.node,
            provider: region.provider,
            attribute,
            reason: region.reason,
            rebuttal,
            path: [`${region.provider.name}.${region.slot}`, ...contained.via].join(" → "),
          }),
        );
      }
    }
  }

  return diagnostics;
}

/**
 * Does this declared retry policy back off far enough to park?
 *
 * EXACT, not an estimate, and it is the runtime's own arithmetic
 * (`retryBackoffMs`) rather than a second copy of it — a static rule that
 * re-derives what it describes drifts from the behaviour the first time either
 * side gains a knob. It is exact for a second reason too: the runtime branches
 * on the UN-JITTERED backoff, so there is no coin flip for this to
 * approximate. The last attempt has the largest backoff, so it decides.
 *
 * Only a STATICALLY KNOWN policy is judged — the `LIVE_VALUE_RETRIED` posture,
 * and for its reason: a CEL budget says nothing, and guessing would report a
 * conflict against a manifest that may never wait that long. An unreadable
 * policy is left to the runtime check, which sees the real number. The policy is
 * read as the kernel reads it, its delays decoded from the manifest's text or
 * integers, and only the fields the backoff is computed from must be known; a
 * `retryAfter` makes each wait the failure's own, so no wait is known.
 */
export function suspendingBackoff(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const policy = decodePlainLiterals({ ...(raw as Record<string, unknown>) }, RetryPolicySchema) as Record<
    string,
    unknown
  >;
  if (policy.retryAfter !== undefined) return false;
  if (!BACKOFF_FIELDS.every((field) => isStaticValue(field, policy[field]))) return false;
  const attempts = policy.attempts;
  if (typeof attempts !== "number" || attempts <= 0) return false;
  return retryBackoffMs(policy as never, attempts - 1) >= SUSPENDING_BACKOFF_MS;
}

/** What the backoff is computed from. */
const BACKOFF_FIELDS = ["attempts", "initialDelay", "delay", "factor", "maxDelay"] as const;

/** A CEL leaf reaches here as a compiled value or a tagged sentinel, and either
 *  way the policy is not statically known. Refusing the whole policy rather than
 *  the one field is the conservative direction: `maxDelay` alone decides the
 *  answer, so reading around an unresolved one would report a bound the manifest
 *  may never reach. A delay that did not decode is the schema's to refuse. */
function isStaticValue(field: (typeof BACKOFF_FIELDS)[number], value: unknown): boolean {
  if (value === undefined) return true;
  if (field === "initialDelay" || field === "maxDelay") {
    const ms = durationMs(value);
    return ms !== undefined && ms >= 0;
  }
  return field === "delay" ? typeof value === "string" : typeof value === "number";
}

export function owned(manifest: ResourceManifest, reportModules: ReadonlySet<string>): boolean {
  const module = (manifest.metadata as { module?: string } | undefined)?.module;
  return !module || reportModules.size === 0 || reportModules.has(module);
}

type Named = { kind: string; name: string; manifest: ResourceManifest };

/** A step whose retry parks the run inside a `noSuspend` region. */
export function retryViolationDiagnostic(args: { step: string; path: string; owner: Named; provider: Named; reason: string }): AnalysisDiagnostic {
  const { step, path, owner, provider, reason } = args;
  return {
    severity: DiagnosticSeverity.Error,
    code: "ZONE_ATTRIBUTE_VIOLATED",
    source: SOURCE,
    message:
      `Step '${step}' declares a retry ` +
      `whose last backoff reaches ${SUSPENDING_BACKOFF_MS}ms, at which point a ` +
      `re-attempt waits by PARKING the run rather than by sleeping — but it is ` +
      `inside a ${printedKindOf(provider.manifest)} ` +
      `${labelled(provider)} region that declares 'noSuspend' ` +
      `(${reason}). Shorten the backoff, or move the retry outside the ` +
      `region so it re-attempts the region as a whole.`,
    data: {
      resource: { kind: owner.kind, name: owner.name },
      filePath: (owner.manifest.metadata as { source?: string } | undefined)?.source,
      path,
    },
  };
}

/** A resource inside a region whose attribute it declares it cannot honour. */
export function violationDiagnostic(args: {
  contained: Named;
  provider: Named;
  attribute: string;
  reason: string;
  rebuttal: string;
  path: string;
}): AnalysisDiagnostic {
  const { contained, provider, attribute, reason, rebuttal, path } = args;
  return {
    severity: DiagnosticSeverity.Error,
    code: "ZONE_ATTRIBUTE_VIOLATED",
    source: SOURCE,
    message:
      `${messageSubject(contained.manifest, labelled(contained))} is inside a ` +
      `${labelled(provider)} region that declares ` +
      `'${attribute}' (${reason}), but ${printedKindOf(contained.manifest)} cannot honour ` +
      `it: ${rebuttal}. Reached by ${path}. Move it outside the region, or use a ` +
      `region that does not make that promise.`,
    data: {
      resource: { kind: contained.kind, name: contained.name },
      filePath: (contained.manifest.metadata as { source?: string } | undefined)?.source,
    },
  };
}

/** A resource as a message names it: the kind and its name, or "the inline <Kind>" when an extraction generated the name. */
function labelled(node: { kind: string; name: string; manifest: ResourceManifest }): string {
  return isGeneratedDeclaration(node.manifest) ? `the inline ${printedKindOf(node.manifest)}` : `${printedKindOf(node.manifest)} '${node.name}'`;
}
