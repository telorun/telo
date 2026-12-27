import type { AnalysisRegistry } from "./analysis-registry.js";
import type { DefinitionRegistration } from "./definition-registration.js";
import { deepSchemaError, deepSchemasOf, withEmptySchemas, writtenDocuments } from "./document-schema-depth-refusal.js";
import { kindRole } from "./extends-resolution.js";
import { printWrittenKind, withKindScopes } from "./kind-spelling.js";
import { copyLoadedFile } from "./loaded-file-copy.js";
import type { LoadedFile, LoadedGraph, LoadedModule } from "./loaded-types.js";
import { parseErrorDiagnostic } from "./manifest-loader.js";
import { declaringModuleScope } from "./module-alias-scope.js";
import { moduleIdentitiesOf } from "./module-identity.js";

/** Where a shape declaration writes its schema. */
const SHAPE_SCHEMA = [["schema"]] as const;

/**
 * `documentSchemaDepthRefusals` for the named shapes the loader cannot tell from
 * any other document: every top-level declaration of a kind whose role is
 * `Telo.Type`, in every module `graph` loads, read once the kinds are registered
 * and before anything walks a shape's schema. Each over-deep `schema` joins the
 * graph's parse diagnostics and is read as the empty schema in the graph's own
 * copy of its module. Answers whether it found one; a second reading of one
 * graph finds none. A shape declared inside another declaration is the
 * named-shape reader's (`configured-named-shapes.ts`).
 *
 * Twin: `analyzer/rust/src/shape_schema_depth_refusal.rs`.
 */
export function refuseDeepShapeSchemas(graph: LoadedGraph, registry: AnalysisRegistry, registration: DefinitionRegistration): boolean {
  const { aliases, aliasesByModule, definitions } = registry._context();
  if (!definitions || !aliases || !aliasesByModule) return false;
  const rootModules = new Set(registration.rootModules);
  const identities = moduleIdentitiesOf(graph);
  let found = false;
  for (const [source, mod] of [...graph.modules]) {
    const scope = declaringModuleScope(identities.identityOf(source), aliases, { aliasesByModule, rootModules });
    const refused = (file: LoadedFile): LoadedFile => {
      let manifests: LoadedFile["manifests"] | undefined;
      file.manifests.forEach((manifest, index) => {
        const written = writtenDocuments(manifest);
        if (written.pastDepth) return;
        const places = written.documents
          .filter(({ kind }) => kindRole(definitions.resolve(scope.resolveKind(kind) ?? kind), (k) => definitions.resolve(k)) === "Telo.Type")
          .flatMap((document) => deepSchemasOf(document, SHAPE_SCHEMA).map((keys) => ({ document, keys })));
        if (places.length === 0) return;
        for (const { document, keys } of places) {
          const label = `${printWrittenKind(document.kind, scope)}${document.name === undefined ? "" : `/${document.name}`}`;
          graph.parseDiagnostics.push(parseErrorDiagnostic(file, deepSchemaError(index, label, keys, file.positions[index])));
        }
        manifests ??= [...file.manifests];
        manifests[index] = withEmptySchemas(manifest, places.map(({ keys }) => keys));
      });
      return manifests ? copyLoadedFile(file, { manifests }) : file;
    };
    const copy: LoadedModule = withKindScopes(
      { aliases, aliasesByModule, rootModules, moduleNameOf: (identity) => registry.moduleNameOf(identity) },
      () => ({ owner: refused(mod.owner), partials: mod.partials.map(refused) }),
    );
    if (copy.owner === mod.owner && copy.partials.every((partial, index) => partial === mod.partials[index])) continue;
    found = true;
    graph.modules.set(source, copy);
    if (graph.entry === mod) graph.entry = copy;
  }
  return found;
}
