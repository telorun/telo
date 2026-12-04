/**
 * The template body checks over every configuration at once that the
 * definition's text alone decides (`validate-template-body.ts`): its entry
 * names, two entries under one name, its dispatch slots and its `targets:`.
 *
 * Whatever a check reads beyond the definition's text — a reference inside an
 * entry, a rule among entries, a kind's schema through a named shape — is a
 * relation reader's, the entry a subject inside the definition's own keys.
 * This table runs outside every key. A definition whose body holds a choice is
 * read unit by unit over its reading (`lifted-body-findings.ts`), each finding
 * held over the definition's own dimensions; every other one is read once.
 * What a message lists of the body is the body as written: every way of
 * deciding it.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { reportKeyCost } from "./cel-site-judgements.js";
import type { ConditionedDeclaration, ConditionedExpansion, World } from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { DeclarationPart, KeyParts } from "./key-parts.js";
import { isKindDocument } from "./kind-declaration.js";
import { liftedBodyFindings, type RawBodyFinding } from "./lifted-body-findings.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import type { TemplateBodyUnit } from "./template-body-sites.js";
import type { AnalysisDiagnostic } from "./types.js";
import { passTableOf, type PassEntry, type PassTable } from "./union-passes.js";
import { validateTemplateBody } from "./validate-template-body.js";

export interface TemplateBodyFindingsInputs {
  readonly union: ConditionedExpansion;
  readonly parts: KeyParts;
  /** A configuration the definitions are read at. */
  readonly base: World;
  /** The configurations kept. */
  readonly universe: Condition;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  /** The definitions the analysis reads: the entry's own and each dependency's
   *  it reaches. */
  readonly reads: (definition: ResourceManifest) => boolean;
  /** Whether a definition read is the entry's own: a dependency's findings are
   *  held apart, as a lifted body's are, and never listed by a run. */
  readonly isOwn: (definition: ResourceManifest) => boolean;
  /** Each lifted definition's body units. */
  readonly bodyUnits: ReadonlyMap<ResourceManifest, readonly TemplateBodyUnit[]>;
  /** The entries each lifted definition's body declares as written. */
  readonly writtenEntries: (definition: ResourceManifest) => readonly string[] | undefined;
  readonly keep: (diagnostic: AnalysisDiagnostic) => boolean;
}

/** The imports of the union present at the base witness, and each kind
 *  document in order, as a run lists them. */
function documentsOf(inputs: Pick<TemplateBodyFindingsInputs, "union" | "parts" | "base" | "reads">) {
  const imports: ResourceManifest[] = [];
  const kinds: ConditionedDeclaration[] = [];
  for (const declaration of inputs.union.declarations) {
    if (declaration.condition === FALSE || declaration.unreachable) continue;
    if (declaration.manifest.kind === "Telo.Import") {
      imports.push(inputs.parts.partAt(declaration, inputs.base).manifests[0]!);
      continue;
    }
    if (!isKindDocument(declaration.manifest)) continue;
    if (declaration.manifest.kind === "Telo.Definition" && !inputs.reads(declaration.manifest)) continue;
    kinds.push(declaration);
  }
  return { imports, kinds };
}

/** A pass over each kind document — one reading of a document no body choice
 *  varies, read unit by unit over its reading where one does. */
function definitionTable(
  inputs: Pick<TemplateBodyFindingsInputs, "union" | "parts" | "base" | "universe" | "bodyUnits" | "reads" | "isOwn">,
  find: (manifests: ResourceManifest[], part: DeclarationPart) => readonly RawBodyFinding[],
): PassTable {
  const { union, parts } = inputs;
  const { space } = union;
  const { imports, kinds } = documentsOf(inputs);
  const pass = "templateBody";
  const reading = (declaration: ConditionedDeclaration) => reportKeyCost({ kind: "pass-reading", pass, declaration });
  const entries: PassEntry[] = [];
  for (const declaration of kinds) {
    const units = inputs.bodyUnits.get(declaration.manifest);
    if (!units || !parts.lifted(declaration.manifest)) {
      reading(declaration);
      const part = parts.partAt(declaration, inputs.base);
      const own = inputs.isOwn(declaration.manifest);
      for (const { diagnostic, held } of find([...imports, ...part.manifests.slice(0, 1)], part)) {
        entries.push(own ? { diagnostic, condition: held } : { body: { diagnostic, definition: declaration.manifest, live: held, configuration: held } });
      }
      continue;
    }
    const body = liftedBodyFindings({
      space,
      universe: inputs.universe,
      declaration,
      units,
      partAt: (witness) => {
        reading(declaration);
        return parts.partAt(declaration, witness.over(inputs.base.assignment));
      },
      find: (part) => find([...imports, ...part.manifests.slice(0, 1)], part),
    });
    for (const finding of body) entries.push({ body: finding });
  }
  reportKeyCost({ kind: "pass-table", pass, entries: entries.length });
  return passTableOf(entries);
}

/** What the definition's text alone decides of each body, each where its
 *  reading holds. */
export function templateBodyFindings(inputs: TemplateBodyFindingsInputs): PassTable {
  return definitionTable(inputs, (manifests, part) => {
    const template = part.template;
    return validateTemplateBody(
      manifests,
      inputs.defs,
      inputs.aliases,
      inputs.aliasesByModule,
      inputs.rootModules,
      (m) => (template && m === part.manifests[0] ? inputs.writtenEntries(template.written) : undefined),
      (m) => m === part.manifests[0],
    )
      .filter(inputs.keep)
      .map((diagnostic) => ({ diagnostic, held: TRUE }));
  });
}
