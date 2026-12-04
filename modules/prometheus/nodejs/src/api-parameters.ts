import { parsePromDuration, parsePromql, readExpression, selectorsOf, type SelectorNode } from "@telorun/metrics";
import { ApiError, badParameter } from "./api-response.js";

/** The form parameters of a request: its query string and, for a POST, its urlencoded body. */
export class RequestParameters {
  constructor(private readonly values: Record<string, string[]>) {}

  static of(query: unknown, body: unknown): RequestParameters {
    const values: Record<string, string[]> = {};
    for (const source of [query, body]) {
      if (source === null || typeof source !== "object") continue;
      for (const [key, raw] of Object.entries(source)) {
        const name = key.endsWith("[]") ? key.slice(0, -2) : key;
        const list = Array.isArray(raw) ? raw : [raw];
        (values[name] ??= []).push(...list.map(String));
      }
    }
    return new RequestParameters(values);
  }

  all(name: string): string[] {
    return this.values[name] ?? [];
  }

  one(name: string): string | undefined {
    return this.values[name]?.[0];
  }

  required(name: string): string {
    const value = this.one(name);
    if (value === undefined || value === "") throw badParameter(name, `parameter "${name}" is required`);
    return value;
  }

  integer(name: string): number | undefined {
    const text = this.one(name);
    if (text === undefined || text === "") return undefined;
    if (!/^-?\d+$/.test(text)) throw badParameter(name, `cannot parse "${text}" to a valid integer`);
    return Number(text);
  }
}

/** A timestamp: unix seconds with an optional fraction, or RFC 3339; milliseconds out. */
export function timeParameter(name: string, text: string): number {
  if (/^-?\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const parsed = /^\d{4}-\d{2}-\d{2}T/.test(text) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(parsed)) throw badParameter(name, `cannot parse "${text}" to a valid timestamp`);
  return parsed;
}

/** A duration: seconds with an optional fraction, or a PromQL duration; milliseconds out. */
export function durationParameter(name: string, text: string): number {
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const parsed = parsePromDuration(text);
  if (parsed === undefined) throw badParameter(name, `cannot parse "${text}" to a valid duration`);
  return parsed;
}

/** `match[]` selectors; each must be a bare series selector. */
export function selectorsParameter(texts: string[]): SelectorNode[] {
  return texts.map((text) => {
    let tree;
    try {
      tree = readExpression(parsePromql(text));
    } catch (error) {
      throw badParameter("match[]", error instanceof Error ? error.message : String(error));
    }
    if (typeof tree !== "object" || !selectorsOf(tree).includes(tree as SelectorNode)) {
      throw new ApiError("bad_data", `invalid parameter "match[]": ${JSON.stringify(text)} must be a series selector`);
    }
    return tree as SelectorNode;
  });
}
