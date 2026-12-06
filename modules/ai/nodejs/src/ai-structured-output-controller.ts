import type {
  ControllerContext,
  InvokeContext,
  ResourceContext,
  ResourceInstance,
} from "@telorun/sdk";
import { InvokeError, RuntimeError, plainSchemaWithShapes } from "@telorun/sdk";
import { completionRequest, type CompletionInputs } from "./completion-request.js";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import { logCompletion } from "./completion-log.js";
import { addUsage, tokenCounts, withTokenQuantity } from "./usage.js";
import type {
  AiModelInstance,
  CompletionResult,
  FinishReason,
  Message,
  ResponseFormat,
  SystemPrompt,
  Usage,
} from "./types.js";

const DEFAULT_REPAIRS = 1;

interface AiStructuredOutputResource {
  metadata: { name: string; module?: string };
  model: AiModelInstance;
  /** A `Telo.Type` slot: a live shape, a reference, or a schema written in place. */
  schema?: unknown;
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  resolver?: ContentResolverConfig;
  repairs?: number;
}

interface StructuredOutputResult {
  object: unknown;
  usage: Usage;
  finishReason: FinishReason;
  attempts: number;
}

interface Issue {
  path: string;
  message: string;
}

/**
 * Ai.StructuredOutput — a model answer returned as a validated, typed object.
 *
 * The model is asked natively (`responseFormat`, the schema as plain JSON
 * Schema); the answer is parsed and validated here against the full schema, so
 * validation lives once, in the consumer. An invalid answer is sent back with the
 * issues up to `repairs` times. What the model throws escapes unchanged.
 */
class AiStructuredOutput implements ResourceInstance<CompletionInputs, StructuredOutputResult> {
  private readonly label: string;
  private readonly responseFormat: ResponseFormat;
  private readonly repairs: number;

  constructor(
    private readonly resource: AiStructuredOutputResource,
    private readonly ctx: ResourceContext,
    private readonly schema: Record<string, unknown>,
  ) {
    this.label = `Ai.StructuredOutput "${resource.metadata.name}"`;
    this.repairs = resource.repairs ?? DEFAULT_REPAIRS;
    this.responseFormat = { schema: plainSchemaOf(schema, ctx) };
  }

  async invoke(inputs: CompletionInputs = {}, ctx?: InvokeContext): Promise<StructuredOutputResult> {
    const { messages, options } = completionRequest(this.label, inputs, this.resource);
    const model = this.resource.model;
    if (!model || typeof model.invoke !== "function") {
      throw new InvokeError(
        "ERR_INVALID_REFERENCE",
        `${this.label}: 'model' is not a live Ai.Model instance — check that Phase 5 injection ran and the referenced resource exists.`,
      );
    }
    const conversation: Message[] = await new ContentResolution(
      this.resource.resolver,
      this.ctx,
      this.label,
      inputs.context ?? {},
      ctx,
    ).messages(messages);

    const total: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    for (let attempt = 1; ; attempt++) {
      const result: CompletionResult = await model.invoke(
        { messages: conversation, options, responseFormat: this.responseFormat },
        ctx,
      );
      const call = tokenCounts(result.usage);
      addUsage(total, call);

      if (result.finishReason === "content-filter" || result.content?.some((part) => part.type === "refusal")) {
        throw new InvokeError(
          "ERR_AI_STRUCTURED_OUTPUT_REFUSED",
          `${this.label}: the model declined to answer.`,
          { text: result.text },
        );
      }

      const read = this.read(result.text);
      if (read.ok) {
        const usage = withTokenQuantity(total);
        logCompletion(this.ctx.log, "Structured output finished", usage, result.finishReason);
        return { object: read.object, usage, finishReason: result.finishReason, attempts: attempt };
      }
      if (attempt > this.repairs) {
        throw new InvokeError(
          "ERR_AI_STRUCTURED_OUTPUT_INVALID",
          `${this.label}: no valid answer after ${attempt} attempt${attempt === 1 ? "" : "s"}: ${read.issues
            .map((issue) => `${issue.path || "/"}: ${issue.message}`)
            .join("; ")}`,
          { attempts: attempt, issues: read.issues, text: result.text },
        );
      }
      conversation.push(
        { role: "assistant", content: result.text },
        { role: "user", content: correction(read.issues) },
      );
    }
  }

  /** Parse and hold the answer to the whole schema, decoding value types. */
  private read(text: string): { ok: true; object: unknown } | { ok: false; issues: Issue[] } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return { ok: false, issues: [{ path: "", message: `not valid JSON: ${(error as Error).message}` }] };
    }
    try {
      return { ok: true, object: this.ctx.readPlainEncoded(parsed, this.schema, { validated: false }) };
    } catch (error) {
      if (!(error instanceof InvokeError)) throw error;
      return { ok: false, issues: issuesOf(error) };
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

function issuesOf(error: InvokeError): Issue[] {
  const raw = (error.data as { issues?: Array<Record<string, any>> } | undefined)?.issues ?? [];
  if (raw.length === 0) return [{ path: "", message: error.message }];
  return raw.map((issue) => {
    const path = String(issue.path ?? issue.pointer ?? "");
    if (typeof issue.message === "string") return { path, message: issue.message };
    if (issue.keyword === "required") {
      return { path, message: `missing required property '${issue.params?.missingProperty}'` };
    }
    if (issue.keyword === "format") return { path, message: `is not a valid ${issue.params?.format}` };
    return { path, message: raw.length === 1 ? error.message : "does not satisfy the schema" };
  });
}

function correction(issues: Issue[]): string {
  return (
    "That answer is not valid:\n" +
    issues.map((issue) => `- ${issue.path || "(whole answer)"}: ${issue.message}`).join("\n") +
    "\nAnswer again with one corrected JSON object."
  );
}

/** The schema as plain JSON Schema: value types as the text they are written as,
 *  `x-telo-*` annotations left out, named shapes it references carried in `$defs`. */
function plainSchemaOf(schema: Record<string, unknown>, ctx: ResourceContext): Record<string, unknown> {
  const plain = plainSchemaWithShapes(schema, (ref) => ctx.lookupSchema(ref) as Record<string, unknown> | undefined);
  const shapes = Object.entries(plain.shapes);
  if (shapes.length === 0) return plain.schema;
  return {
    ...plain.schema,
    $defs: Object.fromEntries(shapes.map(([id, shape]) => [id, { $id: id, ...shape }])),
  };
}

/** The JSON Schema a `Telo.Type` slot names — a live shape, a reference the
 *  registry holds, or a schema written in place (the reading Queue's `messageType` uses). */
function schemaOf(value: unknown, ctx: ResourceContext, label: string): Record<string, unknown> {
  if (value && typeof value === "object") {
    const slot = value as Record<string, any>;
    if (slot.schema && typeof slot.schema === "object") return slot.schema;
    const key = typeof slot.$ref === "string" ? slot.$ref : slot.name;
    if (typeof key === "string") {
      const found = ctx.lookupSchema(key);
      if (found) return found as Record<string, unknown>;
    } else if (slot.type || slot.properties || slot.anyOf || slot.oneOf || slot.allOf) {
      return slot;
    }
  }
  throw new RuntimeError("ERR_REF_UNRESOLVED", `${label}: 'schema' does not name a data shape.`);
}

export function register(): void {}

export async function create(
  resource: AiStructuredOutputResource,
  ctx: ResourceContext,
): Promise<AiStructuredOutput> {
  const label = `Ai.StructuredOutput "${resource.metadata.name}"`;
  const schema = schemaOf(resource.schema, ctx, label);
  if (schema.type !== "object") {
    throw new RuntimeError(
      "ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT",
      `${label}: 'schema' must describe an object at its root; a model is asked for one JSON object.`,
    );
  }
  return new AiStructuredOutput(resource, ctx, schema);
}

