import {
  TeloMethod,
  type CelCompletionParams,
  type CelCompletionResult,
  type KindSchemaParams,
  type KindSchemaResult,
  type KnownValuesParams,
  type KnownValuesResult,
  type ViewModel,
  type ViewModelParams,
  type ViewModelResult,
} from "@telorun/editor-protocol";
import { buildViewModel, celCompletionAt, describeKnownValue, KindSchemas, knownValuesOf } from "@telorun/ide-support";
import { ErrorCodes, LSPErrorCodes, ResponseError } from "vscode-languageserver/browser";
import { parseConcretePath } from "@telorun/sdk";
import { canonicalDocumentUri, uriOfSource } from "../document-uri.js";
import type { OwnerAnalysis } from "../workspace-session.js";
import { toCompletionItem } from "./completion.js";
import type { FeatureContext } from "./context.js";

/**
 * The structured-view requests: an owner's view model, built on request from
 * its stored analysis and kept until that analysis is replaced, each kind's
 * schema by its digest, and completion for a CEL value typed into a form field.
 */
export function registerViewModel({ connection, session }: FeatureContext): void {
  // One model per analysis and picked configuration.
  const built = new WeakMap<OwnerAnalysis, Map<string, Promise<ViewModel>>>();
  const kindSchemas = new WeakMap<OwnerAnalysis, KindSchemas>();
  const kindSchemasOf = (state: OwnerAnalysis): KindSchemas => {
    let schemas = kindSchemas.get(state);
    if (!schemas) kindSchemas.set(state, (schemas = new KindSchemas(state.graph, state.registry)));
    return schemas;
  };

  connection.onRequest(TeloMethod.viewModel, (params: ViewModelParams): Promise<ViewModelResult> | null => {
    const failure = session.ownerFailure(params.owner);
    if (failure !== undefined) {
      throw new ResponseError(LSPErrorCodes.RequestFailed, `the telo engine could not analyse this module: ${failure}`);
    }
    const owned = session.ownerAnalysis(params.owner);
    if (!owned) return null;
    const key = JSON.stringify(
      Object.entries(params.configuration ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    const models = built.get(owned.state) ?? new Map<string, Promise<ViewModel>>();
    built.set(owned.state, models);
    let model = models.get(key);
    if (!model) {
      const drawn = buildViewModel({
        owner: canonicalDocumentUri(params.owner),
        revision: owned.revision,
        graph: owned.state.graph,
        registry: owned.state.registry,
        analysis: owned.state.analysis,
        uriOfSource,
        documents: owned.state.documents,
        ...(params.configuration ? { configuration: params.configuration } : {}),
      });
      model = kindSchemasOf(owned.state).withDigests(drawn);
      models.set(key, model);
    }
    return model;
  });

  connection.onRequest(TeloMethod.kindSchema, (params: KindSchemaParams): Promise<KindSchemaResult> | null => {
    const owned = session.ownerAnalysis(params.owner);
    return owned ? kindSchemasOf(owned.state).answer(params.kind) : null;
  });

  connection.onRequest(TeloMethod.celCompletion, (params: CelCompletionParams): CelCompletionResult => {
    const owned = session.ownerAnalysis(params.owner);
    if (!owned) return [];
    return celCompletionAt(owned.state.analysis, params).map(toCompletionItem) as CelCompletionResult;
  });

  connection.onRequest(TeloMethod.knownValues, (params: KnownValuesParams): KnownValuesResult => {
    const owned = session.ownerAnalysis(params.owner);
    if (!owned) return [];
    const path = parseConcretePath(params.path);
    if (!path) throw new ResponseError(ErrorCodes.InvalidParams, `'${params.path}' is not a concrete path`);
    return knownValuesOf(owned.state.analysis, params.resource.kind, params.resource.name, path).map(
      (known) => {
        const description = describeKnownValue(known.description);
        return description === undefined ? { value: known.value } : { value: known.value, description };
      },
    );
  });
}
