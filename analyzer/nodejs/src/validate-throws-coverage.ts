import { appendConcreteKey, opaqueSchemaView, type ResourceDefinition } from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { listRequests } from "./declaration-requests.js";
import { isKindDocument } from "./kind-declaration.js";
import { celExpressionsOf, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import {
  AMBIENT_CONTRACT_ERROR_CODES,
  isAmbientContractErrorCode,
  type ResourceManifest,
} from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import {
  forEachRetriedDispatch,
  handsFailureBack,
  throwsUses,
  type ThrowsCodeMeta,
  type ThrowsUnion,
} from "./resolve-throws-union.js";
import { forEachDeclaredSlot } from "./schema-walk.js";
import {
  CatchLadder,
  type CatchEntryReading,
  type CatchList,
  type OutcomeEntry,
  type ScopeRung,
} from "./catch-scope.js";
import type { ValidateFunction } from "ajv";
import { createAjv, finishedValidation, judgedSchemaIssues, SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage, withinValueDepth } from "./schema-validation.js";
import { builtinDocumentSchema } from "./builtins.js";
import { throwsAllowedRoles } from "./role-roster.js";
import { kindRole } from "./extends-resolution.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { messageLead } from "./declaration-label.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { intersectDataSchemas } from "./caught-member.js";
import { extractAccessChains, validateChainAgainstSchema } from "./validate-cel-context.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/** Rule 7: within an outcome list, a no-`when:` entry must be the last entry. */
function checkCatchAllPlacement(
  entries: OutcomeEntry[],
  resource: { kind: string; name: string },
  channel: "returns" | "catches",
  filePath: string | undefined,
  arrayPath: string,
  routing: { kind: string; name: string } = resource,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (let i = 0; i < entries.length - 1; i++) {
    const e = entries[i];
    if (!e?.when) diagnostics.push(catchAllNotLastDiagnostic(channel, i, { resource: routing, filePath, path: `${arrayPath}[${i}]` }));
  }
  return diagnostics;
}

/** Where a throws finding is reported. */
export interface ThrowsPlacement {
  resource: { kind: string; name: string };
  filePath: string | undefined;
  path: string;
}

/** Rule 7's finding: the catch-all at `index` of a list is not its last entry. */
export function catchAllNotLastDiagnostic(channel: "returns" | "catches", index: number, at: ThrowsPlacement): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "CATCHALL_NOT_LAST",
    source: SOURCE,
    message: `${channel}: catch-all entry (no \`when:\`) at index ${index} must be last — entries after it are unreachable.`,
    data: { ...at },
  };
}

/** Rule 4's finding: entry `index` names a code its denominator cannot produce. */
export function undeclaredCodeDiagnostic(
  index: number,
  code: string,
  declared: readonly string[],
  unbounded: boolean,
  denominator: string,
  at: ThrowsPlacement,
): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "UNDECLARED_THROW_CODE",
    source: SOURCE,
    message: `catches[${index}] references code '${code}' which is not in ${denominator} {${[...declared].sort().join(", ") || "∅"}} (ambient kernel codes ${AMBIENT_CONTRACT_ERROR_CODES.join(", ")} may also be named)${unbounded ? "; the union is unbounded, so a catch-all is required" : ""}.`,
    data: { ...at },
  };
}

/** What a list's codes are checked against, as its finding names it. */
export function denominatorText(isScope: boolean): string {
  return isScope ? "the throw union of everything this resource drives" : "the handler's declared throw union";
}

/** The unbounded-union rule's finding. */
export function unboundedUnionDiagnostic(at: ThrowsPlacement): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "UNBOUNDED_UNION_NEEDS_CATCHALL",
    source: SOURCE,
    message: `The handler's throw union is unbounded (inherit/passthrough resolution couldn't enumerate all codes). A catch-all entry (no \`when:\`) is required — on this catches: list or on an enclosing one.`,
    data: { ...at },
  };
}

/** Rule 1's finding: the codes of `handler` no rung of its ladder renders. */
export function uncoveredCodesDiagnostic(
  handler: string,
  uncovered: readonly string[],
  codeChain: readonly string[] | undefined,
  at: ThrowsPlacement,
): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "UNCOVERED_THROW_CODE",
    source: SOURCE,
    message:
      `handler ${handler} can throw ${uncovered.length} code${uncovered.length === 1 ? "" : "s"} that no catches: entry handles — at this list or any enclosing scope: ${uncovered.map((c) => `'${c}'`).join(", ")}. ` +
      `Give each a matching \`when:\`${codeChain ? ` (e.g. \`when: !cel "${codeChain.join(".")} == '${uncovered[0]}'"\`)` : ""}, or add a catch-all entry — one with no \`when:\`, placed last.`,
    data: { ...at, uncovered: [...uncovered] },
  };
}

/** A retry policy's `nonRetryable` code its dispatch cannot throw. */
export function nonRetryableNotThrownDiagnostic(code: string, codes: readonly string[], at: ThrowsPlacement): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Warning,
    code: "NON_RETRYABLE_CODE_NOT_THROWN",
    source: SOURCE,
    message:
      `retry.nonRetryable names '${code}', which the retried dispatch cannot throw — its ` +
      `throw union is {${[...codes].sort().join(", ") || "∅"}}. A code nothing ` +
      `raises ends nothing, so the re-attempts it was meant to stop still happen.`,
    data: { ...at },
  };
}

/** Rule 4: a coverage-proving `when:` may only name a code the list's own
 *  denominator can produce. Runs for EVERY list, scope lists included — the
 *  denominator differs (a handler's union, or the enclosing resource's own), the
 *  typo check does not. */
function checkUndeclaredCodes(
  readings: readonly CatchEntryReading[],
  union: ThrowsUnion,
  filePath: string | undefined,
  arrayPath: string,
  denominator: string,
  routing: { kind: string; name: string },
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const declaredCodes = new Set(union.codes.keys());

  for (let i = 0; i < readings.length; i++) {
    const { catchAll, proven, codes } = readings[i]!;
    if (catchAll || !proven) continue;
    for (const c of codes) {
      // An ambient kernel code (contract violations) is raised by the kernel,
      // not declared by the kind, so naming it is legal and still typo-checked
      // — but it is NOT part of the declared union, so it never counts toward
      // coverage. Folding these into every union would make every bounded
      // catches: block in the standard library incomplete overnight.
      if (isAmbientContractErrorCode(c)) continue;
      if (declaredCodes.has(c)) continue;
      diagnostics.push(
        undeclaredCodeDiagnostic(i, c, [...declaredCodes], union.unbounded, denominator, {
          resource: routing,
          filePath,
          path: `${arrayPath}[${i}].when`,
        }),
      );
    }
  }

  return diagnostics;
}

/** Rule 1 + the unbounded-union rule, asked ONCE per dispatch site over its
 *  catch ladder — the site's own list, its resource's scope list, and every
 *  scope enclosing that resource.
 *
 *  Asking it per list is what would make this a false check rather than a
 *  missing one: a route that declares no `catches:` under a router that renders
 *  everything is completely covered, and reporting it fires on precisely the
 *  manifests scope lists exist to enable. */
function checkCoverage(site: CatchList, union: ThrowsUnion, ladder: CatchLadder, generated: ReadonlyMap<string, string>): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const { routing, filePath, arrayPath } = site;

  // Unbounded union (passthrough or transitive): authors can't enumerate the
  // codes, so a catch-all is mandatory — at this list or any enclosing scope.
  if (union.unbounded && !ladder.ladderFor(site.manifest, site, null).covered) {
    diagnostics.push(unboundedUnionDiagnostic({ resource: routing, filePath, path: arrayPath }));
  }

  // One diagnostic per site, not per code: every uncovered code sits at the
  // same dispatch site, and one catch-all answers all of them at once. A
  // diagnostic each repeated the same location and the same fix N times.
  const uncovered = [...union.codes.keys()]
    .filter((c) => !ladder.ladderFor(site.manifest, site, c).covered)
    .sort();
  if (uncovered.length > 0) {
    diagnostics.push(
      uncoveredCodesDiagnostic(handlerLabel(site.handler, generated), uncovered, site.codeChains[0], {
        resource: routing,
        filePath,
        path: arrayPath,
      }),
    );
  }

  return diagnostics;
}

/** Every scope list on a ladder, each once. */
function scopeListsOf(rung: ScopeRung, out = new Set<CatchList>(), seen = new Set<ScopeRung>()): Set<CatchList> {
  if (seen.has(rung)) return out;
  seen.add(rung);
  if (rung.list) out.add(rung.list);
  for (const encloser of rung.enclosers) scopeListsOf(encloser, out, seen);
  return out;
}

/** A handler as a message names it: `!ref <name>` for a reference, its kind
 *  for a kind string, and "the inline <Kind>" for a declaration an extraction
 *  generated, whose name the author never wrote. */
function handlerLabel(handler: unknown, generated: ReadonlyMap<string, string>): string {
  const inline = (name: string) => (generated.has(name) ? handlerText({ inline: generated.get(name)! }) : undefined);
  if (isRefSentinel(handler)) return inline(handler.source) ?? handlerText({ ref: handler.source });
  if (handler && typeof handler === "object") {
    const { kind, name } = handler as { kind?: unknown; name?: unknown };
    if (typeof name === "string") return inline(name) ?? handlerText({ ref: name });
    if (typeof kind === "string") return handlerText({ kind });
  }
  return typeof handler === "string" ? handlerText({ kind: handler }) : handlerText({});
}

/** A handler as a message names it: a reference by the name it is written
 *  with, an extracted declaration by its kind, a kind string as written. */
export function handlerText(handler: { ref?: string; inline?: string; kind?: string }): string {
  if (handler.inline !== undefined) return `the inline ${handler.inline}`;
  if (handler.ref !== undefined) return `\`!ref ${handler.ref}\``;
  if (handler.kind !== undefined) return `\`${handler.kind}\``;
  return "`?`";
}

/** The roles whose lifecycle includes a dispatch a caller can catch. On
 *  every other one a thrown error is a boot-time failure, not a structured
 *  runtime error for a downstream caller — a provider resolves configuration, a
 *  type has no instance, a sink is written to directly, and a service or mount
 *  is STARTED rather than called (what a router renders is not what a router
 *  throws).
 *
 *  The strict half of rule 8 in the built-in `Telo.Definition` / `Telo.Abstract` schemas, and it has
 *  to exist here for the reason every `x-telo-*` accessor has a strict half: the
 *  kernel refuses at `create()`, which is a boot failure on a manifest that
 *  passed `telo check` — the static/runtime disagreement this repository treats
 *  as a defect. The two must agree; a change to either belongs in both.
 *
 *  **Reported for a DEPENDENCY's definition too**, unlike `X_TELO_REF_UNRESOLVED`
 *  and `DEPRECATED_KIND`, which are entry-module-scoped. Those report something a
 *  consumer can live with — a slot that cannot be checked, a kind that still
 *  works — so silence costs them nothing and the noise is not theirs to fix.
 *  This one reports a definition the kernel REFUSES, so the manifest importing it
 *  cannot start at all: withholding that would replace a `telo check` error with
 *  an identical boot failure and no earlier warning. The action is a consumer's
 *  to take (pin another version, report upstream) even though the edit is not.
 *  Matches the neighbouring `INHERIT_WITHOUT_STEP_CONTEXT`, which is fatal the
 *  same way. The allowlist is the role roster's `throwsAllowed` roles
 *  (`role-roster.ts`), read off the kind's role along `extends`; the block's
 *  shape is the built-in `Telo.Definition` / `Telo.Abstract` schemas'. */
const THROWS_CAPABLE = new Set(throwsAllowedRoles());

/** The `throws:` property of the built-in `Telo.Abstract` schema — the one
 *  definition of an abstract's block, which the kernel validates it against. */
function abstractThrowsSchema(): Record<string, unknown> {
  const root = builtinDocumentSchema("Abstract") as {
    properties?: Record<string, unknown>;
    $defs?: Record<string, unknown>;
  };
  const throws = root.properties?.throws;
  if (!throws || typeof throws !== "object") {
    throw new Error("The built-in Telo.Abstract schema declares no `throws` property.");
  }
  // A code's `message` reaches the fragments hoisted into the document's root.
  return root.$defs ? { ...(throws as Record<string, unknown>), $defs: root.$defs } : (throws as Record<string, unknown>);
}

let abstractThrowsHost: ReturnType<typeof createAjv> | undefined;
let abstractThrowsValidator: ValidateFunction | undefined;
/** The renderer anchors at the validated value; re-anchor its path at `/throws`. */
const atThrows = (message: string): string =>
  message.startsWith("/ ") ? `/throws ${message.slice(2)}` : message.startsWith("/") ? `/throws${message}` : `/throws ${message}`;
const validateAbstractThrows = (value: unknown) => {
  abstractThrowsHost ??= createAjv();
  const validate = (abstractThrowsValidator ??= abstractThrowsHost.compile(abstractThrowsSchema()));
  return withinValueDepth(value, () =>
    validate(opaqueSchemaView(value)) ? finishedValidation([]) : judgedSchemaIssues(abstractThrowsHost!, validate.errors, value, validate.schema as object),
  );
};

/**
 * A derived `throws:` union (`inherit` / `passthrough`) on a kind whose role no
 * caller catches from — `THROWS_ON_NON_DISPATCH_ROLE` — or undefined. A role
 * not yet known is not judged. One reader for `telo check` and the kernel's
 * registration (`ERR_THROWS_ON_NON_DISPATCH_ROLE`).
 */
export function nonDispatchThrowsProblem(
  printedKind: string,
  name: string,
  throws: Record<string, unknown> | undefined,
  role: string | undefined,
): { path: string; message: string } | undefined {
  if (!throws || role === undefined || THROWS_CAPABLE.has(role)) return undefined;
  const dynamicKey = throws.inherit !== undefined ? "inherit" : throws.passthrough !== undefined ? "passthrough" : undefined;
  if (!dynamicKey) return undefined;
  return {
    path: `throws.${dynamicKey}`,
    message:
      `${printedKind} '${name}' declares throws.${dynamicKey} but its role is '${role}'. ` +
      `A union derived from what a kind dispatches describes what a CALLER can catch, so it is ` +
      `only meaningful on a kind extending ${throwsAllowedRoles().join(" or ")}; a '${role}' kind may ` +
      `declare throws.codes — the failures it answers with — and nothing more. The kernel ` +
      `refuses this definition at registration, so a manifest carrying it cannot start.`,
  };
}

export function validateThrowsDeclarations(
  manifests: ResourceManifest[],
  /** The role of a kind document's own kind, along `extends`. */
  roleOf: (m: ResourceManifest) => string | undefined,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const m of manifests) {
    if (m.kind !== "Telo.Definition" && m.kind !== "Telo.Abstract") continue;
    const throws = (m as Record<string, any>).throws;
    if (!throws) continue;
    const name = (m.metadata?.name as string | undefined) ?? "<unnamed>";
    const filePath = (m.metadata as { source?: string } | undefined)?.source;

    if (m.kind === "Telo.Abstract") {
      const outcome = validateAbstractThrows(throws);
      if (!outcome.finished) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: SCHEMA_NESTING_EXCEEDED,
          source: SOURCE,
          message: schemaNestingExceededMessage(`Telo.Abstract/${name}`, "'throws'", outcome),
          data: { resource: { kind: m.kind, name }, filePath, path: "throws" },
        });
        continue;
      }
      const issues = outcome.issues;
      for (const issue of issues) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "SCHEMA_VIOLATION",
          source: SOURCE,
          message: `Telo.Abstract/${name}: ${atThrows(issue.message)}`,
          data: { resource: { kind: m.kind, name }, filePath, path: issue.path ? `throws.${issue.path}` : "throws" },
        });
      }
      if (issues.length > 0) continue;
    }

    // A role not yet known (an unresolved ancestor) is the ancestry's finding.
    const nonDispatch = nonDispatchThrowsProblem(printedKindOf(m), name, throws, roleOf(m));
    if (nonDispatch) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "THROWS_ON_NON_DISPATCH_ROLE",
        source: SOURCE,
        message: nonDispatch.message,
        data: { resource: { kind: m.kind, name }, filePath, path: nonDispatch.path },
      });
      continue;
    }
    if (throws.inherit === true) {
      const schema = (m as Record<string, any>).schema as Record<string, any> | undefined;
      if (!schemaDrivesInvocables(schema)) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "INHERIT_WITHOUT_STEP_CONTEXT",
          source: SOURCE,
          message:
            `Telo.Definition '${name}' declares throws.inherit: true but its schema dispatches nothing ` +
            `a failure can come back through. inherit makes the kind's union the union of what it ` +
            `dispatches, so the schema needs a step body (an array field with ` +
            `'items: { $ref: "telo://manifest#/$defs/Step" }', or the legacy x-telo-step-context ` +
            `annotation) or a reference slot whose use includes 'call' or 'trigger.consumer' ` +
            `(for a use case map, in any case; a slot declaring no use counts as 'call'). ` +
            `'detached' and 'trigger.inbound' run where no caller awaits them, and ` +
            `'dependency' / 'schema' dispatch nothing.`,
          data: { resource: { kind: m.kind, name }, filePath, path: "throws.inherit" },
        });
      }
    }
  }
  return diagnostics;
}

/** Rule 8 extension: `inherit: true` needs something to inherit from — a step
 *  body, or a reference slot whose use (any case of a case map) hands a failure
 *  back. The schema-only mode of the walk the resolver runs per instance, so the
 *  check and the union reach the same slots. */
function schemaDrivesInvocables(schema: Record<string, any> | undefined): boolean {
  let drives = false;
  forEachDeclaredSlot(schema, (declared) => {
    if (
      declared.kind === "step" ||
      declared.slots.some((slot) => throwsUses(slot).some(handsFailureBack))
    ) {
      drives = true;
    }
  });
  return drives;
}

interface CelString {
  expr: string;
  path: string;
}

/** Every CEL expression `value` holds, with its path — the whole `!cel`
 *  scalar, each hole of a tag with holes. */
export function collectCelStrings(value: unknown, path: string): CelString[] {
  const out: CelString[] = [];
  if (isTaggedSentinel(value)) {
    for (const expr of celExpressionsOf(value.engine, value.source)) {
      out.push({ expr: expr.trim(), path });
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      out.push(...collectCelStrings(v, `${path}[${i}]`));
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out.push(...collectCelStrings(v, appendConcreteKey(path, k)));
    }
  }
  return out;
}

/** Each `error.data.<field>` chain of `entry` against the data the retried
 *  dispatch's codes declare. */
export function checkCelChainAgainstDataSchema(
  entry: CelString,
  dataSchema: Record<string, any>,
  resource: { kind: string; name: string },
  filePath: string | undefined,
  env: CelEnvironment,
  routing: { kind: string; name: string } = resource,
  /** What a message about `resource` opens with. */
  lead: string = `${resource.kind}/${resource.name}: `,
): AnalysisDiagnostic[] {
  const parsed = env.parse(entry.expr);
  if (parsed.diagnostics.length > 0) return [];
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const chain of extractAccessChains(parsed.root)) {
    if (chain[0] !== "error" || chain[1] !== "data" || chain.length <= 2) continue;
    const err = validateChainAgainstSchema(chain.slice(2), dataSchema);
    if (err) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: "CEL_UNKNOWN_FIELD",
        source: SOURCE,
        message: `${lead}CEL at '${entry.path}': error.data.${err}`,
        data: { resource: routing, filePath, path: entry.path },
      });
    }
  }
  return diagnostics;
}

/**
 * A retry policy against what its dispatch can throw — a step's own, and one a
 * kind holds beside the slot it re-attempts (`x-telo-retry-for`): each literal
 * `nonRetryable` code the target's union cannot produce (a warning — the code
 * ends nothing, so the re-attempts it was meant to stop still happen), and every
 * `error.data` chain `retryAfter` reads, typed against the data the union's codes
 * declare. Only a BOUNDED union is judged; an unbounded one could throw anything.
 */
function checkRetriedDispatches(
  ladder: CatchLadder,
  env: CelEnvironment,
  rootModules: Set<string>,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const manifest of ladder.allManifests) {
    if (!manifest.kind || !manifest.metadata?.name) continue;
    // A dependency's policy is its own author's to fix.
    const module = (manifest.metadata as { module?: string }).module;
    if (module && rootModules.size > 0 && !rootModules.has(module)) continue;
    if (isKindDocument(manifest)) continue;
    const definition = ladder.definitionOf(manifest);
    if (!definition || !ladder.resolveCtx.defs.effectiveSchemaOf(definition)) continue;
    const enclosing = ladder.scopedBy.get(manifest);
    const anchor = enclosing?.owner ?? manifest;
    const pathPrefix = enclosing ? `${enclosing.path}.` : "";
    const resource = { kind: manifest.kind, name: manifest.metadata.name as string };
    const routing = enclosing ? { kind: anchor.kind, name: anchor.metadata!.name as string } : resource;
    const filePath = (anchor.metadata as { source?: string } | undefined)?.source;
    forEachRetriedDispatch(manifest, definition, ladder.resolveCtx, ({ policy, path, union }) => {
      if (union.unbounded) return;
      const codes = union.codes;
      const at = `${pathPrefix}${path}`;
      const nonRetryable = policy.nonRetryable;
      if (Array.isArray(nonRetryable)) {
        nonRetryable.forEach((code: unknown, i: number) => {
          if (typeof code !== "string" || codes.has(code) || union.unraised?.has(code) || isAmbientContractErrorCode(code)) return;
          diagnostics.push(
            nonRetryableNotThrownDiagnostic(code, [...codes.keys()], { resource: routing, filePath, path: `${at}.nonRetryable[${i}]` }),
          );
        });
      }
      const schemas = [...codes.values()]
        .map((meta) => (meta as ThrowsCodeMeta).data)
        .filter(Boolean) as Record<string, any>[];
      if (policy.retryAfter === undefined || schemas.length === 0) return;
      const dataSchema = intersectDataSchemas(schemas);
      for (const entry of collectCelStrings(policy.retryAfter, `${at}.retryAfter`)) {
        diagnostics.push(...checkCelChainAgainstDataSchema(entry, dataSchema, resource, filePath, env, routing, messageLead(manifest, resource.name)));
      }
    });
  }
  return diagnostics;
}

/** Entry point — invoked once per analyze() run. */
export function validateThrowsCoverage(
  manifests: ResourceManifest[],
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  env: CelEnvironment,
  aliasesByModule: Map<string, AliasResolver> = new Map(),
  rootModules: Set<string> = new Set(),
  /** Each imported library's full document set, so the walk can follow an
   *  exported entry point into the siblings it invokes — which a consumer's
   *  flat set does not carry. */
  moduleManifests: Map<string, ResourceManifest[]> = new Map(),
  /** The ladder the analysis already built over `manifests`, so the CEL scope
   *  rule and this pass read one. */
  built?: CatchLadder,
  /** Whether a template body wrote the value a forward view holds at a path
   *  whole — no consumer's forward at, above or beneath it. */
  bodyWroteWhole?: (manifest: ResourceManifest, path: string) => boolean,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  diagnostics.push(...validateThrowsDeclarations(manifests, kindDocumentRoleReader(defs, aliases, aliasesByModule)));

  // Every catch list — a `with:`-scoped declaration's included, since standing
  // a server up around a test is exactly that shape — with the ladder each
  // dispatch site climbs. A scope list has to be known before any site it
  // covers is judged, so the ladder is built whole first.
  const ladder =
    built ??
    new CatchLadder(listRequests(manifests), defs, aliases, env, aliasesByModule, rootModules, moduleManifests);

  const generatedKinds = new Map<string, string>();
  for (const manifest of ladder.allManifests) {
    const origin = (manifest.metadata as { xTeloOrigin?: { named?: true } } | undefined)?.xTeloOrigin;
    if (origin !== undefined && origin.named !== true && manifest.kind && manifest.metadata?.name) {
      generatedKinds.set(manifest.metadata.name as string, manifest.kind);
    }
  }

  // A list a template body wrote whole is its definition's, whichever consumer
  // instantiates it: no consumer can change it, and what a forwarded value adds
  // to a handler's union is bounded by the throws its slot's kind declares, so
  // a list covering what the body's own slots allow covers every consumer.
  const bodyList = (list: CatchList): boolean => bodyWroteWhole?.(list.manifest, list.ownPath) === true;

  for (const manifest of ladder.allManifests) {
    if (!manifest.kind || !manifest.metadata?.name) continue;
    if (isKindDocument(manifest)) continue;
    const definition = ladder.definitionOf(manifest);
    if (!definition) continue;
    const lists = ladder.resolveCtx.sites.of(manifest, definition).returns;
    if (lists.length === 0) continue;
    // A scoped declaration is reported against the document it is WRITTEN in —
    // its owner's — at its own position inside that owner's scope array.
    const enclosing = ladder.scopedBy.get(manifest);
    const anchor = enclosing?.owner ?? manifest;
    const pathPrefix = enclosing ? `${enclosing.path}.` : "";
    const resource = { kind: manifest.kind, name: manifest.metadata.name as string };
    const routing = enclosing ? { kind: anchor.kind, name: anchor.metadata!.name as string } : resource;
    const filePath = (anchor.metadata as { source?: string } | undefined)?.source;
    for (const { entries, path: arrayPath } of lists) {
      if (bodyWroteWhole?.(manifest, arrayPath)) continue;
      diagnostics.push(
        ...checkCatchAllPlacement(entries, resource, "returns", filePath, `${pathPrefix}${arrayPath}`, routing),
      );
    }
  }

  // Each list against its own denominator, and each dispatch site against
  // everything that can render its throws.
  for (const site of ladder.lists) {
    if (bodyList(site)) {
      // Covered or not, a site is a consumer's to answer only when a list on its
      // ladder is one the consumer can change.
      if (site.isScope || [...scopeListsOf(ladder.scopeRung(site.manifest, null))].every(bodyList)) continue;
      diagnostics.push(...checkCoverage(site, ladder.unionOf(site), ladder, generatedKinds));
      continue;
    }
    diagnostics.push(
      ...checkCatchAllPlacement(
        site.entries,
        site.resource,
        "catches",
        site.filePath,
        site.arrayPath,
        site.routing,
      ),
    );
    const union = ladder.unionOf(site);
    diagnostics.push(
      ...checkUndeclaredCodes(
        site.readings,
        ladder.denominatorOf(site),
        site.filePath,
        site.arrayPath,
        denominatorText(site.isScope),
        site.routing,
      ),
    );
    if (site.isScope) continue;
    diagnostics.push(...checkCoverage(site, union, ladder, generatedKinds));
  }

  diagnostics.push(...checkRetriedDispatches(ladder, env, rootModules));
  return diagnostics;
}

/** The role of a kind document's own kind, its `extends:` read in the scope of
 *  the module declaring it. */
export function kindDocumentRoleReader(
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): (m: ResourceManifest) => string | undefined {
  return (m) => {
    const scope = moduleAliasScope(m.metadata, aliases, aliasesByModule);
    return kindRole(m as unknown as ResourceDefinition, (kind) => defs.resolve(kind) ?? defs.resolve(scope.resolveKind(kind) ?? kind));
  };
}
