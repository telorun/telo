import { RuntimeError, type ResourceContext } from "@telorun/sdk";
import { effectsAt, type EffectSpec, type MutationPressSpec, type ToastSpec } from "./effect.js";
import { mergeAssets, type AssetFile, type SpecNode } from "./composite.js";
import type { RootSchemas } from "./element.js";
import { isMutation, type MutationSpec } from "./mutation-controller.js";
import type { JsonSchema } from "./model-schema.js";
import { resolveElements } from "./prepared-elements.js";
import { isPrompt, type PromptSpec } from "./prompt-controller.js";
import { failureNode, NOTHING, REQUEST_ERROR } from "./request-failure.js";
import { enablementRules, type EnablementConfig } from "./enablement.js";
import { mintedChain, rootsRead, type Binding } from "./row-binding.js";

/** A `Ui.MutationCall` or `Ui.Move` as written. A member holding nothing is one left out. */
export interface MutationCallConfig {
  mutation: unknown;
  inputs: Record<string, Binding>;
  label?: unknown;
  confirm?: unknown;
  prompt?: unknown;
  enabled?: EnablementConfig | null;
  onSuccess?: unknown[] | null;
  onFailure?: unknown[] | null;
  result?: unknown;
  failure?: unknown;
}

/** Which closed shape a holder writes: a call has a label and a result, a move neither. */
export type CallShape = "call" | "move";

/** What a call's answer is made of, provided once at start. */
export interface AnsweredCall {
  mutation: MutationSpec;
  prompt: PromptSpec | null;
  onSuccess: EffectSpec[];
  onFailure: EffectSpec[];
  result?: SpecNode;
  failure: SpecNode;
}

/** Where a call is written. */
export interface CallPlace {
  /** The resource writing it, as what is refused names it. */
  owner: string;
  /** The member holding it (`rowActions[0]`), as what is refused names it. */
  where: string;
  /** That member's JSON Pointer in the owner's own declaration. */
  at: string;
  /** The roots its trees read beside its own. */
  roots: RootSchemas;
}

/** A call as its holder delivers it. */
export interface PreparedCall {
  /** The members beside its answer, a text among them computed as the holder's own fields are. */
  written: Record<string, unknown>;
  /** What was provided once, whatever the request. */
  answer: AnsweredCall;
  assets: AssetFile[];
}

/** A call as a renderer receives it. */
export const deliveredCall = (written: Record<string, unknown>, answer: AnsweredCall): Record<string, unknown> => ({ ...written, ...answer });

/** Why the inputs cannot make a record of the mutation's input model: a key a
 *  closed model does not declare, a required input left unbound, a fixed value
 *  its property refuses, a read of `prompt` where the call asks nothing. A path
 *  into a root is typed by `telo check` alone. */
function callInputProblems(schema: JsonSchema, inputs: Record<string, Binding>, prompted: boolean, ctx: ResourceContext): string[] {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const problems: string[] = [];
  for (const [name, binding] of Object.entries(inputs)) {
    if (!Object.hasOwn(properties, name)) {
      if (schema.additionalProperties === false) problems.push(`'${name}' is not a property of the mutation's input model`);
      continue;
    }
    if (!("value" in binding)) {
      if (!prompted && rootsRead(binding).has("prompt")) problems.push(`'${name}' reads 'prompt', but the call has no prompt`);
      continue;
    }
    // Beside the model's own definitions, which the property may reference.
    const validator = ctx.createSchemaValidator({
      allOf: [properties[name]],
      $defs: schema.$defs,
      definitions: schema.definitions,
    });
    try {
      validator.validate(binding.value);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      problems.push(`'${name}' holds a value its property refuses (${error.message})`);
    }
  }
  for (const required of (Array.isArray(schema.required) ? schema.required : []) as string[]) {
    if (!Object.hasOwn(inputs, required)) problems.push(`required input '${required}' is not bound`);
  }
  return problems;
}

const NO_ANSWER: JsonSchema = { type: "object", properties: {}, additionalProperties: false };

/** The trees drawn of a write's answer: the ones written, a failure's default else, each once. */
async function answerTrees(
  entry: { result?: unknown; failure?: unknown },
  { owner, where, at, roots }: CallPlace,
  spec: MutationSpec,
  ctx: ResourceContext,
): Promise<{ result?: SpecNode; failure: SpecNode; assets: AssetFile[] }> {
  const over = { ...roots, input: spec.schema };
  const drawn = async (value: unknown, member: "result" | "failure", bound: RootSchemas) => {
    const { nodes, assets } = await resolveElements(value, { at: `${at}/${member}`, roots: bound, where: `${owner} ${where}.${member}` }, ctx);
    return { node: nodes[0] ?? NOTHING, assets };
  };
  const result = entry.result == null ? undefined : await drawn(entry.result, "result", { ...over, result: spec.answer ?? NO_ANSWER });
  const failing = { ...over, error: REQUEST_ERROR };
  const failure = entry.failure == null ? { node: failureNode(failing, { ctx, owner }), assets: [] } : await drawn(entry.failure, "failure", failing);
  return { ...(result ? { result: result.node } : {}), failure: failure.node, assets: mergeAssets(result?.assets ?? [], failure.assets) };
}

/**
 * A call held to its mutation: the inputs make a record of its input model, and
 * its prompt, effects and trees are resolved.
 */
export async function preparedCall(entry: MutationCallConfig, place: CallPlace, shape: CallShape, ctx: ResourceContext): Promise<PreparedCall> {
  const { owner, where } = place;
  const mutation = ctx.resolveRef(entry.mutation, isMutation, () => `'${where}.mutation' of ${owner}`, "Ui.Mutation");
  const spec = mutation.spec();
  const prompt = entry.prompt == null ? null : ctx.resolveRef(entry.prompt, isPrompt, () => `'${where}.prompt' of ${owner}`, "Ui.Prompt");
  const problems = callInputProblems(spec.schema, entry.inputs, prompt !== null, ctx);
  if (problems.length > 0) {
    throw new RuntimeError(
      "ERR_UI_MUTATION_CALL_INPUTS_INVALID",
      `${owner}: '${where}.inputs' cannot make a record of the mutation's input model: ${problems.join("; ")}.`,
    );
  }
  // A move draws no success: the record in its new place is it.
  const { assets, ...trees } = await answerTrees(shape === "move" ? { failure: entry.failure } : entry, place, spec, ctx);
  return {
    written: {
      inputs: entry.inputs,
      ...(shape === "call" && entry.label != null ? { label: entry.label } : {}),
      ...(entry.confirm != null ? { confirm: entry.confirm } : {}),
      ...(entry.enabled != null ? { enabled: enablementRules(entry.enabled) } : {}),
    },
    answer: {
      mutation: spec,
      prompt: prompt === null ? null : await prompt.invoke({}),
      onSuccess: await effectsAt(entry.onSuccess, "success", ctx, owner, `${where}.onSuccess`),
      onFailure: await effectsAt(entry.onFailure, "danger", ctx, owner, `${where}.onFailure`),
      ...trees,
    },
    assets,
  };
}

/** Calls written one after another under `place`, as a holder resolved once delivers them, with the files their trees need. */
export async function resolvedCalls(
  entries: readonly MutationCallConfig[],
  place: CallPlace,
  ctx: ResourceContext,
): Promise<{ entries: Record<string, unknown>[]; assets: AssetFile[][] }> {
  const calls: PreparedCall[] = [];
  for (const [index, entry] of entries.entries()) {
    calls.push(await preparedCall(entry, { ...place, where: `${place.where}[${index}]`, at: `${place.at}/${index}` }, "call", ctx));
  }
  return { entries: calls.map(({ written, answer }) => deliveredCall(written, answer)), assets: calls.map(({ assets }) => assets) };
}

/** What a toast's `call` does on failure when none is written: one `danger`
 *  toast reading the error's message, so a failed press is never silent. */
const DEFAULT_PRESS_FAILURE: ToastSpec = {
  type: "toast",
  text: {
    text: { text: "{$message}", context: null, lang: "und", computed: false },
    values: { message: mintedChain("error", ["message"]) },
  },
  tone: "danger",
};

/** A `Ui.MutationPress` as written. */
export interface MutationPressConfig {
  mutation: unknown;
  inputs: Record<string, Binding>;
  label: unknown;
  onSuccess?: unknown[] | null;
  onFailure?: unknown[] | null;
}

/**
 * A press running a mutation, as a renderer receives it, held to the mutation's
 * input model as a call is. It asks nothing and draws no tree; an omitted
 * `onFailure` is the one `danger` toast reading the error's message.
 */
export async function mutationPressSpec(entry: MutationPressConfig, ctx: ResourceContext, owner: string, where: string): Promise<MutationPressSpec> {
  const mutation = ctx.resolveRef(entry.mutation, isMutation, () => `'${where}.mutation' of ${owner}`, "Ui.Mutation");
  const spec = mutation.spec();
  const problems = callInputProblems(spec.schema, entry.inputs, false, ctx);
  if (problems.length > 0) {
    throw new RuntimeError(
      "ERR_UI_MUTATION_CALL_INPUTS_INVALID",
      `${owner}: '${where}.inputs' cannot make a record of the mutation's input model: ${problems.join("; ")}.`,
    );
  }
  return {
    mutation: spec,
    inputs: entry.inputs,
    label: entry.label,
    onSuccess: await effectsAt(entry.onSuccess, "success", ctx, owner, `${where}.onSuccess`),
    onFailure: entry.onFailure == null ? [DEFAULT_PRESS_FAILURE] : await effectsAt(entry.onFailure, "danger", ctx, owner, `${where}.onFailure`),
  };
}

/** What a form's `onSubmit` or `autosave` is as written. */
export interface FormWriteConfig {
  mutation: unknown;
  inputs: Record<string, Binding>;
  label?: unknown;
  confirm?: unknown;
  enabled?: EnablementConfig | null;
  debounce?: unknown;
  result?: unknown;
  failure?: unknown;
}

/** A form's write, its mutation spec and its trees provided; the members that
 *  belong to which write are added by the form. */
export interface ProvidedFormWrite {
  mutation: MutationSpec;
  inputs: Record<string, Binding>;
  result?: SpecNode;
  failure: SpecNode;
  assets: AssetFile[];
}

/**
 * A write a form runs: the inputs held to its mutation's input model, its
 * answer trees resolved with `values` — what the form holds — beside `result`
 * and `input`. `where` is the member of the form writing it.
 */
export async function formWrite(
  entry: FormWriteConfig,
  ctx: ResourceContext,
  owner: string,
  where: "onSubmit" | "autosave",
  values: JsonSchema,
): Promise<ProvidedFormWrite> {
  const mutation = ctx.resolveRef(entry.mutation, isMutation, () => `'${where}.mutation' of ${owner}`, "Ui.Mutation");
  const spec = mutation.spec();
  const problems = callInputProblems(spec.schema, entry.inputs, false, ctx);
  if (problems.length > 0) {
    throw new RuntimeError(
      "ERR_UI_MUTATION_CALL_INPUTS_INVALID",
      `${owner}: '${where}.inputs' cannot make a record of the mutation's input model: ${problems.join("; ")}.`,
    );
  }
  return {
    mutation: spec,
    inputs: entry.inputs,
    // The answers are drawn over their own roots, never the ones around the form.
    ...(await answerTrees(entry, { owner, where, at: `/${where}`, roots: { values } }, spec, ctx)),
  };
}
