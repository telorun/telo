import { ERR_INPUT_INVALID, isInvokeError, RuntimeError, type ResourceContext, type ValueIssue } from "@telorun/sdk";
import type { Issue, SiteDefinition } from "./site-definition.js";

/** A stored definition as a reading answers it: typed, or what of it could be, with what does not fit. */
export interface DefinitionReading {
  definition: Record<string, unknown> | null;
  unreadableDefinition: Record<string, unknown> | null;
  mismatches: Issue[];
}

type Schema = Record<string, unknown> & { properties: Record<string, unknown> };

/**
 * Reads stored definitions against `Crawl.SiteDefinition`. One that does not fit —
 * stored by another version or application — is answered member by member: each
 * fitting top-level member typed, every other one and unknown key as stored.
 */
export class DefinitionReader {
  private readonly members = new Map<string, Record<string, unknown>>();

  constructor(private readonly ctx: ResourceContext) {}

  read(stored: SiteDefinition): DefinitionReading {
    const schema = this.ctx.lookupSchema("SiteDefinition") as Schema | undefined;
    if (!schema) throw new RuntimeError("ERR_FATAL", "Crawl: the Crawl.SiteDefinition schema is not registered.");
    const whole = this.typed(stored, schema);
    if ("value" in whole) return { definition: whole.value, unreadableDefinition: null, mismatches: [] };
    const unreadableDefinition = Object.fromEntries(
      Object.entries(stored).map(([name, member]) => {
        if (!Object.hasOwn(schema.properties, name)) return [name, member];
        const read = this.typed({ [name]: member }, this.memberSchema(schema, name));
        return [name, "value" in read ? read.value[name] : member];
      }),
    );
    return { definition: null, unreadableDefinition, mismatches: whole.refused.map(mismatch) };
  }

  /** Kept per member: the schema's object is what its reading is remembered by. */
  private memberSchema(schema: Schema, name: string): Record<string, unknown> {
    let member = this.members.get(name);
    if (!member) {
      const { $defs } = schema;
      member = { type: "object", properties: { [name]: schema.properties[name] }, ...($defs ? { $defs } : {}) };
      this.members.set(name, member);
    }
    return member;
  }

  private typed(
    value: Record<string, unknown>,
    schema: Record<string, unknown>,
  ): { value: Record<string, unknown> } | { refused: ValueIssue[] } {
    try {
      return { value: this.ctx.readPlainEncoded(structuredClone(value), schema) as Record<string, unknown> };
    } catch (err) {
      if (!isInvokeError(err) || err.code !== ERR_INPUT_INVALID) throw err;
      return { refused: (err.data as { issues: ValueIssue[] }).issues };
    }
  }
}

function mismatch({ pointer, keyword, params }: ValueIssue): Issue {
  return {
    pointer,
    code: "SCHEMA_VIOLATION",
    message: `Crawl.SiteDefinition does not take what is stored here (${keyword} ${JSON.stringify(params)})`,
  };
}
