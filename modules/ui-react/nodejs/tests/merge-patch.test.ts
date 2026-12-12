import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergePatchOf, rereadRecord } from "../src/browser/merge-patch.js";
import { Validators, type Reader } from "../src/browser/validators.js";

type Step =
  | { answered: { method: string; path: string; status: number; etag?: string } }
  | { request: { method: string; path: string }; ifMatch?: string; waits?: boolean }
  | { shown: string }
  | { hidden: string }
  | { revealed: string }
  | { closed: string }
  | { stale: string }
  | { reading: string };
type Record_ = Record<string, unknown>;
type Row =
  | { name: string; kind: "patch"; properties: string[]; start: Record_; entered: Record_; patch: Record_ }
  | { name: string; kind: "reread"; properties: string[]; start: Record_; entered: Record_; read: Record_; holds: Record_; patch: Record_ }
  | { name: string; kind: "precondition"; steps: Step[] };

/** `ui`'s conformance rows: the merge patch an edit form sends, what it holds once its record is read again, and the `If-Match` a write carries. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/merge-patch.json", import.meta.url), "utf8")) as { rows: Row[] };

describe("the merge-patch conformance rows", () => {
  for (const row of rows) {
    it(row.name, async () => {
      if (row.kind === "patch") return expect(mergePatchOf(row.properties, row.start, row.entered)).toEqual(row.patch);
      if (row.kind === "reread") {
        const holds = rereadRecord(row.properties, row.start, row.entered, row.read);
        return expect({ holds, patch: mergePatchOf(row.properties, row.read, holds) }).toEqual({ holds: row.holds, patch: row.patch });
      }
      const validators = new Validators();
      // The nodes mounted and the reads in flight, by path: a close lets go of one node, an answered read ends one read.
      const shown = new Map<string, Reader[]>();
      const reading = new Map<string, (() => void)[]>();
      for (const [index, step] of row.steps.entries()) {
        if ("shown" in step) shown.set(step.shown, [...(shown.get(step.shown) ?? []), validators.hold(step.shown, true)]);
        else if ("hidden" in step) shown.get(step.hidden)?.[0].show(false);
        else if ("revealed" in step) shown.get(step.revealed)?.[0].show(true);
        else if ("closed" in step) shown.get(step.closed)?.shift()?.release();
        else if ("stale" in step) validators.forget(step.stale);
        else if ("reading" in step) reading.set(step.reading, [...(reading.get(step.reading) ?? []), validators.started(step.reading)]);
        else if ("answered" in step) {
          validators.answered(step.answered.method, step.answered.path, step.answered.status, step.answered.etag);
          reading.get(step.answered.path)?.shift()?.();
        } else {
          let settled = false;
          void validators.settled(step.request.path).then(() => void (settled = true));
          await Promise.resolve();
          expect({ ifMatch: validators.ifMatch(step.request.method, step.request.path), waits: !settled }, `step ${index}`).toEqual({ ifMatch: step.ifMatch, waits: step.waits === true });
        }
      }
    });
  }
});
