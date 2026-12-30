import { chainOf, membersRead, type Binding } from "./delegated.js";
import { issuePlace, issueText, problemOf } from "./problem-details.js";
import { landing, placeKey, type Field } from "./record-fields.js";
import { findingText, type Say } from "./texts.js";
import type { Finding } from "./validation.js";

/** What a write refuses of a form's record: by the field it lands on, and the rest. */
export interface PlacedFindings {
  /** Each wording, by the place (`placeKey`) of the field it lands on, a nested field of an object field included. */
  byField: Record<string, string[]>;
  /** Every other finding, worded with its path, for the write's answer region. */
  other: string[];
}

/** The field an input of a write lands on: one bound to exactly `values.<property>` of a shown field. */
function fieldOf(inputs: Record<string, Binding>, input: string | undefined, shown: ReadonlySet<string>): string | undefined {
  if (input === undefined) return undefined;
  const chain = chainOf(inputs[input]);
  if (chain === undefined || chain.root !== "values" || chain.path.length !== 1) return undefined;
  return shown.has(chain.path[0]) ? chain.path[0] : undefined;
}

/** The form's properties the inputs of a write read of `values`: every one where an input reads the record as a whole. */
export function boundProperties(inputs: Record<string, Binding>, properties: readonly string[]): string[] {
  const read = membersRead({ map: inputs }, "values");
  return read === "all" ? [...properties] : properties.filter((property) => read.has(property));
}

/** The members the inputs of a write read of the query's answer, `data`: `all` where an input reads it as a whole, none where no input does. */
export function answerReads(inputs: Record<string, Binding>): ReadonlySet<string> | "all" | undefined {
  const read = membersRead({ map: inputs }, "data");
  return read === "all" || read.size > 0 ? read : undefined;
}

function place(found: { input: string | undefined; rest: string[]; field: string; whole: string }[], inputs: Record<string, Binding>, fields: Field[]): PlacedFindings {
  const shown = new Set(fields.map((field) => field.property));
  const placed: PlacedFindings = { byField: {}, other: [] };
  for (const { input, rest, field, whole } of found) {
    const property = fieldOf(inputs, input, shown);
    if (property === undefined) placed.other.push(whole);
    // An input bound to an object field's whole record lands on the nested field its path goes on to name.
    else (placed.byField[placeKey(landing(fields, [property, ...rest])!)] ??= []).push(field);
  }
  return placed;
}

/**
 * Where what a write's input model refuses of the record its inputs bind
 * lands: on the field an input is bound to as exactly `values.<property>`,
 * else in the write's answer region.
 */
export function placedFindings(findings: Finding[], inputs: Record<string, Binding>, shown: Field[], say: Say): PlacedFindings {
  return place(
    findings.map((finding) => ({ input: finding.path[0], rest: finding.path.slice(1), field: say(finding.text.key, finding.text.values), whole: findingText(finding, say) })),
    inputs,
    shown,
  );
}

/** A 400's issues for a write, by the same rule: an issue within the body lands on the field its input names, the rest in the answer region beside the failure tree. */
export function placedIssues(body: unknown, inputs: Record<string, Binding>, shown: Field[], say: Say): { byField: Record<string, string>; other: string[] } {
  const problem = problemOf(body);
  const found = problem.issues.map((issue) => {
    const { inBody, path } = issuePlace(issue);
    const text = issueText(issue);
    return { input: inBody ? path[0] : undefined, rest: path.slice(1), field: say(text.key, text.values), whole: findingText({ path, text }, say) };
  });
  const placed = place(found, inputs, shown);
  return { byField: Object.fromEntries(Object.entries(placed.byField).map(([place, messages]) => [place, messages[0]])), other: placed.other };
}
