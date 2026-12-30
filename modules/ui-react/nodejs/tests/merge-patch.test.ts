import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editPatch, overRead, unchangedFrom, type Entering } from "../src/browser/edit-record.js";
import { FormPrecondition, type BoundWrite, type FormRead } from "../src/browser/form-basis.js";
import { withMembers } from "../src/browser/merge-patch.js";
import type { ReadAnswer } from "../src/browser/query-reads.js";
import type { JsonSchema } from "../src/browser/validation.js";
import { strongEtag, Validators, type Reader } from "../src/browser/validators.js";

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
interface ServedRecord {
  record: Record_;
  etag?: string;
  /** What the controls hold over the record; the record itself when absent. */
  controls?: Record_;
}
/** `record`: what the form holds then, a field left alone as it was read. */
type EditStep = { record?: Record_ } & (
  | { read: ServedRecord; holds?: Record_; overwrites?: string[] }
  | { enter: Record_; overwrites?: string[] }
  | { save: { patch?: Record_; whole?: true; awaits?: ServedRecord }; ifMatch?: string }
  | { stored: { etag?: string; record?: Record_ } }
  | { refused: true; overwrites?: string[] }
);
interface FormRow {
  name: string;
  properties: string[];
  /** The form's model; none refuses nothing. */
  model?: JsonSchema;
}
type Row =
  | (FormRow & { kind: "patch"; start: Record_; entered: Record_; controls?: Record_; record?: Record_; patch: Record_ })
  | (FormRow & { kind: "reread"; start: Record_; entered: Record_; read: Record_; holds: Record_; patch: Record_ })
  | (FormRow & { kind: "edit"; steps: EditStep[] })
  | { name: string; kind: "precondition"; steps: Step[] };

/** What a row's form enters: an object whose members its model declares is entered member by member, any other property as one value. */
const enteringOf = (properties: readonly string[], model?: JsonSchema): Entering => ({
  schemas: model === undefined ? [] : [model],
  fields: new Map(
    properties.map((property) => {
      const declared = model?.properties?.[property] as JsonSchema | undefined;
      return [property, declared?.properties === undefined ? null : enteringOf(Object.keys(declared.properties), declared)];
    }),
  ),
});

/** `ui`'s conformance rows: the merge patch an edit form sends, what it holds once its record is read again, and the `If-Match` its own save and any other write carry. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/merge-patch.json", import.meta.url), "utf8")) as { rows: Row[] };

/** One edit form over a record read at `/api/tasks/7`. */
function runEdit({ properties, model, steps }: Extract<Row, { kind: "edit" }>): void {
  const path = "/api/tasks/7";
  const entering = enteringOf(properties, model);
  const controlsOver = new Map<Record_, Record_>();
  const over = (record: Record_) => overRead(entering, record, controlsOver.get(record) ?? record);
  let newest: ReadAnswer | undefined;
  const answered = ({ record, etag, controls }: ServedRecord): FormRead => {
    if (controls !== undefined) controlsOver.set(record, controls);
    newest = { data: record, etag: strongEtag(etag) };
    return { ...over(record), etag: newest.etag, answer: newest };
  };
  let form: FormPrecondition | undefined;
  let controls: Record_ = {};
  const source = { path, entering, controls: () => controls, latest: () => newest, startOf: over, models: () => true };
  let sent: BoundWrite | undefined;
  const held = () => unchangedFrom(entering, form!.taken.basis.controls, controls, form!.taken.basis.entered);
  for (const [index, step] of steps.entries()) {
    if ("read" in step) {
      const read = answered(step.read);
      if (form === undefined) {
        form = new FormPrecondition(read, source);
        controls = unchangedFrom(entering, {}, {}, read.controls);
      } else controls = unchangedFrom(entering, form.reread(controls, read).before.controls, controls, read.controls);
      if (step.holds !== undefined) expect(controls, `step ${index}`).toEqual(step.holds);
    } else if ("enter" in step) controls = withMembers(controls, Object.keys(step.enter), step.enter);
    else if ("save" in step) {
      const { taken } = form!;
      const patch = editPatch(entering, taken.basis, controls, held());
      if (step.save.patch !== undefined) expect(patch, `step ${index}`).toEqual(step.save.patch);
      sent = { taken, properties, controls, held: held(), ...(step.save.whole ? {} : { patch }) };
      if (step.save.awaits !== undefined) answered(step.save.awaits);
      expect(form!.validatorOf("PATCH", path, sent), `step ${index}`).toBe(step.ifMatch);
    } else if ("stored" in step) form!.settled("PATCH", path, sent!, { status: 200, etag: step.stored.etag }, () => step.stored.record);
    else form!.settled("PATCH", path, sent!, { status: 412 });
    if (step.record !== undefined) expect(held(), `step ${index}`).toEqual(step.record);
    if ("overwrites" in step) expect(form!.overwritten(controls), `step ${index}`).toEqual(step.overwrites);
    form!.pauses(controls);
  }
}

describe("the merge-patch conformance rows", () => {
  for (const row of rows) {
    it(row.name, async () => {
      if (row.kind === "patch") {
        const entering = enteringOf(row.properties, row.model);
        const start = overRead(entering, row.start, row.controls ?? row.start);
        const record = unchangedFrom(entering, start.controls, row.entered, start.entered);
        return expect({ record, patch: editPatch(entering, start, row.entered, record) }).toEqual({ record: row.record ?? record, patch: row.patch });
      }
      if (row.kind === "reread") {
        const entering = enteringOf(row.properties, row.model);
        const holds = unchangedFrom(entering, row.start, row.entered, row.read);
        return expect({ holds, patch: editPatch(entering, overRead(entering, row.read, row.read), holds, holds) }).toEqual({ holds: row.holds, patch: row.patch });
      }
      if (row.kind === "edit") return runEdit(row);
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
