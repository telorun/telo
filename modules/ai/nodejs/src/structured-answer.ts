import type { ResourceContext } from "@telorun/sdk";
import { InvokeError, RuntimeError, plainSchemaWithShapes } from "@telorun/sdk";
import type { CompletionResult, ResponseFormat } from "./types.js";

/**
 * An answer held to a shape: how a model is asked for it, how a reply is read and
 * what goes back for an invalid one. Shared by `Ai.StructuredOutput` and the
 * subagents declaring `structuredOutput`.
 */

const DEFAULT_REPAIRS = 1;

interface Issue {
  path: string;
  message: string;
}

/** A reply as it is judged. */
type Reply = Pick<CompletionResult, "text" | "finishReason"> & Partial<Pick<CompletionResult, "content">>;

/** What a judged reply is: the typed answer, or what the model is told to fix. */
export type Verdict =
  | { valid: true; value: unknown; attempts: number }
  | { valid: false; correction: string };

/** The declared shape of an answer. */
export class AnswerShape {
  readonly responseFormat: ResponseFormat;

  constructor(
    private readonly schema: Record<string, unknown>,
    private readonly ctx: ResourceContext,
  ) {
    this.responseFormat = { schema: plainSchemaOf(schema, ctx) };
  }

  /** Parse and hold an answer to the whole schema, decoding value types. */
  read(text: string): { ok: true; value: unknown } | { ok: false; issues: Issue[] } {
    let parsed: unknown;
    try {
      parsed = parseAnswer(text);
    } catch (error) {
      return { ok: false, issues: [{ path: "", message: `not valid JSON: ${(error as Error).message}` }] };
    }
    try {
      return { ok: true, value: this.ctx.readPlainEncoded(parsed, this.schema, { validated: false }) };
    } catch (error) {
      if (!(error instanceof InvokeError)) throw error;
      return { ok: false, issues: issuesOf(error) };
    }
  }
}

/** The check of one answer, over however many replies it takes. */
export class AnswerCheck {
  private attempts = 0;

  private readonly repairs: number;

  constructor(
    private readonly shape: AnswerShape,
    repairs: number | bigint | undefined,
    /** What opens a failure's message. */
    private readonly prefix: string,
  ) {
    this.repairs = Number(repairs ?? DEFAULT_REPAIRS);
  }

  get responseFormat(): ResponseFormat {
    return this.shape.responseFormat;
  }

  /** Judge a reply that answers. A model that declines, and an answer still
   *  invalid once `repairs` are used up, are raised. */
  judge(reply: Reply): Verdict {
    if (reply.finishReason === "content-filter" || reply.content?.some((part) => part.type === "refusal")) {
      throw new InvokeError(
        "ERR_AI_STRUCTURED_OUTPUT_REFUSED",
        `${this.prefix}the model declined to answer.`,
        { text: reply.text },
      );
    }
    this.attempts += 1;
    const read = this.shape.read(reply.text);
    if (read.ok) return { valid: true, value: read.value, attempts: this.attempts };
    if (this.attempts > this.repairs) {
      throw new InvokeError(
        "ERR_AI_STRUCTURED_OUTPUT_INVALID",
        `${this.prefix}no valid answer after ${this.attempts} attempt${this.attempts === 1 ? "" : "s"}: ${read.issues
          .map((issue) => `${issue.path || "/"}: ${issue.message}`)
          .join("; ")}`,
        { attempts: this.attempts, issues: read.issues, text: reply.text },
      );
    }
    return { valid: false, correction: correction(read.issues) };
  }
}

/** The shape a `Telo.Type` slot names, whose root a model can be asked for. */
export function answerShape(value: unknown, ctx: ResourceContext, label: string, key: string): AnswerShape {
  const schema = schemaOf(value, ctx, label, key);
  if (schema.type !== "object") {
    throw new RuntimeError(
      "ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT",
      `${label}: '${key}' must describe an object at its root; a model is asked for one JSON object.`,
    );
  }
  return new AnswerShape(schema, ctx);
}

const FENCED = /^(`{3,}|~{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n[ \t]*\1$/;

/** The answer's JSON, standing alone or in one code fence. */
function parseAnswer(text: string): unknown {
  const fenced = FENCED.exec(text.trim());
  return JSON.parse(fenced ? fenced[2]! : text);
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
function schemaOf(value: unknown, ctx: ResourceContext, label: string, key: string): Record<string, unknown> {
  if (value && typeof value === "object") {
    const slot = value as Record<string, any>;
    if (slot.schema && typeof slot.schema === "object") return slot.schema;
    const name = typeof slot.$ref === "string" ? slot.$ref : slot.name;
    if (typeof name === "string") {
      const found = ctx.lookupSchema(name);
      if (found) return found as Record<string, unknown>;
    } else if (slot.type || slot.properties || slot.anyOf || slot.oneOf || slot.allOf) {
      return slot;
    }
  }
  throw new RuntimeError("ERR_REF_UNRESOLVED", `${label}: '${key}' does not name a data shape.`);
}
