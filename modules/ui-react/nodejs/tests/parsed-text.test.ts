import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParsedText, parsedEntryOf, parsedReadiness, type FormatAnswer, type ParseAnswer, type ParsedEntry } from "../src/browser/parsed-text.js";

type Sent = { parse: string } | { format: unknown };
type Step = (
  | { start: unknown }
  | { type: string }
  | { elapse: number }
  | { commit: true }
  | { follow: ParsedEntry }
  | { answer: number; with: ParseAnswer | FormatAnswer }
) & { sent?: Sent[]; entry?: ParsedEntry; readiness?: string };

/** `ui`'s conformance rows: what a parsed-text field shows, holds and asks for. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/parsed-text.json", import.meta.url), "utf8")) as {
  rows: { name: string; pause: number; steps: Step[] }[];
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the parsed-text conformance rows", () => {
  for (const row of rows) {
    it(row.name, async () => {
      const answers: ((answer: ParseAnswer | FormatAnswer) => void)[] = [];
      let sent: Sent[] = [];
      let field: ParsedText | undefined;
      const ask = <T>(request: Sent) => {
        sent.push(request);
        return new Promise<T>((resolve) => answers.push(resolve as (answer: ParseAnswer | FormatAnswer) => void));
      };
      const host = {
        parse: (text: string) => ask<ParseAnswer>({ parse: text }),
        format: (value: unknown) => ask<FormatAnswer>({ format: value }),
        changed: () => undefined,
      };
      for (const [index, step] of row.steps.entries()) {
        sent = [];
        if ("start" in step) {
          field = new ParsedText(parsedEntryOf(step.start), host, row.pause);
          field.follow(field.current);
        }
        else if (!field) throw new Error(`step ${index} comes before the row's start`);
        else if ("type" in step) field.type(step.type);
        else if ("elapse" in step) await vi.advanceTimersByTimeAsync(step.elapse);
        else if ("commit" in step) field.commit();
        else if ("follow" in step) field.follow(step.follow);
        else {
          const answer = answers[step.answer];
          if (!answer) throw new Error(`step ${index} answers a request nothing sent`);
          answer(step.with);
          await vi.advanceTimersByTimeAsync(0);
        }
        const seen: Record<string, unknown> = { sent };
        const expected: Record<string, unknown> = { sent: step.sent ?? [] };
        if (step.entry !== undefined) [seen.entry, expected.entry] = [field!.current, step.entry];
        if (step.readiness !== undefined) [seen.readiness, expected.readiness] = [parsedReadiness([field!.current]), step.readiness];
        expect(seen, `step ${index}`).toEqual(expected);
      }
    });
  }
});
