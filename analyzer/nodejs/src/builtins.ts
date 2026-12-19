import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { recordBuiltInSchema } from "./schema-provenance.js";
import { frozenSchemaCopy } from "./frozen-kind-schema.js";
import { BUILTIN_DOCUMENT_FILES } from "./builtin-entries/index.js";
import { kindRole } from "./extends-resolution.js";
import { declarableRoles } from "./role-roster.js";
import { expandManifestFragments } from "./manifest-schemas.js";
import { needTypeDefinition } from "./need-type.js";

/**
 * THE BUILT-IN VOCABULARY, registered — every kind that needs no import, read
 * from the entries of `sdk/builtins/` (derived into `builtin-entries/` by
 * `scripts/render-builtin-vocabulary.mjs`) the way any module's documents are
 * read.
 *
 * An entry is the built-in in its AUTHORED form: it names no module (it is the
 * module `Telo`), carries its fragment references unexpanded, declares only its
 * own fields where it `extends` another built-in, and carries no `controllers:`.
 * Registration supplies what a loader would: the module name, the expanded
 * fragments, a need type's synthesized kind and the marker saying the kernel
 * implements the kind. An `extends` child keeps its own fields alone: what it
 * means along the chain is the registry's answer, as for any module's kind.
 */

/** The marker a kernel-implemented built-in carries: the kind reads as
 *  controller-bearing, so another definition can inherit it by delegation. The
 *  entry is never loaded from — the kernel registers each such controller
 *  directly at boot — it states truthfully who provides the kind. */
function kernelImplemented(name: string): Array<Record<string, string>> {
  return [{ runtime: "kernel", entry: `Telo.${name}` }];
}

const DECLARABLE: ReadonlySet<unknown> = new Set(declarableRoles());

/** Register built-in documents in their authored, derived form, each named by
 *  where it was read from. What the analyzer runs on is this over the entries;
 *  the archive's round-trip test is this over the archive's documents. */
export function builtinDefinitions(
  entries: ReadonlyArray<readonly [where: string, data: unknown]>,
): ResourceDefinition[] {
  const documents = entries.map(([where, data]) => {
    const doc = structuredClone(data) as Record<string, any>;
    if (doc.controllers !== undefined) {
      throw new Error(
        `${where}: a built-in carries no 'controllers:' — the kernel implements every one.`,
      );
    }
    doc.metadata = { ...doc.metadata, module: "Telo" };
    return doc;
  });

  const byKind = new Map(documents.map((doc) => [`Telo.${doc.metadata.name}`, doc as ResourceDefinition]));
  const resolve = (kind: string) => byKind.get(kind);
  const definitions = documents.map((doc): ResourceDefinition => {
    if (doc.kind === "Telo.NeedType") return needTypeDefinition(doc as ResourceManifest);
    expandManifestFragments(doc);
    // Every built-in definition whose role is declarable is implemented by the
    // kernel; a `Telo.Template` document is read by the loader, never
    // instantiated, so it is not marked.
    if (doc.kind === "Telo.Definition" && DECLARABLE.has(kindRole(doc as ResourceDefinition, resolve))) {
      doc.controllers = kernelImplemented(doc.metadata.name);
    }
    return doc as ResourceDefinition;
  });
  // Every node of a built-in is Telo's own vocabulary, wherever it is handed;
  // its schema is frozen as a registered kind's is.
  for (const definition of definitions) {
    if (definition.schema && typeof definition.schema === "object") definition.schema = frozenSchemaCopy(definition.schema);
    recordBuiltInSchema(definition);
  }
  for (const doc of documents) recordBuiltInSchema(doc);

  return definitions;
}

export const KERNEL_BUILTINS: ResourceDefinition[] = builtinDefinitions(
  BUILTIN_DOCUMENT_FILES.map(([file, data]) => [`sdk/builtins/${file}`, data] as const),
);

/** The schema a built-in document kind validates its documents against — the
 *  one `telo check` applies and the kernel validates a `Telo.Definition` /
 *  `Telo.Abstract` with at registration. */
export function builtinDocumentSchema(name: string): Record<string, unknown> {
  const definition = KERNEL_BUILTINS.find(
    (def) => def.kind === "Telo.Definition" && def.metadata.name === name,
  );
  if (!definition?.schema) throw new Error(`No built-in document kind 'Telo.${name}'.`);
  return definition.schema as Record<string, unknown>;
}

/** The built-in kinds a manifest may declare as a resource: the definitions of
 *  `KERNEL_BUILTINS` whose role is declarable, which the kernel implements.
 *  Document kinds (`Telo.Template`) and abstracts are not among them. */
export function declarableBuiltinKinds(): ResourceDefinition[] {
  const resolve = (kind: string) => KERNEL_BUILTINS.find((def) => `Telo.${def.metadata.name}` === kind);
  return KERNEL_BUILTINS.filter((def) => def.kind === "Telo.Definition" && DECLARABLE.has(kindRole(def, resolve)));
}
