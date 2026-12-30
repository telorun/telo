import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Semantics } from "../contract/ui-react-controls.js";
import type { CloseReason } from "../contract/ui-react-controls.js";
import { clockBindings, useClockPlace, useClockSite } from "./clock-site.js";
import { useStep } from "./control-size.js";
import { useControls } from "./effective-controls.js";
import { holds } from "./delegated.js";
import { useHost } from "./host.js";
import { editPatch, type StoredRecord } from "./edit-record.js";
import { differs, patched } from "./merge-patch.js";
import { MutationRunnerContext } from "./mutation-call.js";
import { ErrorNode } from "./nodes.js";
import { NOTHING_OFFERED, useChosenOptions } from "./option-source.js";
import { problemOf } from "./problem-details.js";
import { usePresentValue } from "./presented-text.js";
import { enteredRecord, enteredValues, fieldFindings, Fields, heldControls, placeKey, refusalOf, shownEntering, storedOver, ValueControl, viewOf, type ControlProps, type Field } from "./record-fields.js";
import { RendererContext, underMount } from "./renderer-context.js";
import { extendRoots, type Roots } from "./scope.js";
import { useSay, useText } from "./texts.js";
import { errorSpec, networkError, notSentSpec, responseError, type ErrorSpec } from "./ui-error.js";
import { useHeldInside } from "./surface.js";
import type { Sent } from "./write-order.js";
import type { JsonSchema } from "./validation.js";

/** What an inline field needs of the listing drawing its record. */
export interface InlineSite {
  /** The listing's collection path, announced after an answer. */
  collectionPath: string;
  /** The record's address: what the write names and is sent to. */
  recordPath: string;
  /** The listing's model, which the record's `values` root is typed by. */
  schema: JsonSchema;
  /** The collection's `schemas.update`, which types the field's property and holds what it writes. */
  update: JsonSchema;
  /** The scope the record is drawn in. */
  scope: Roots;
  row: Record<string, unknown>;
  /** A record a 2xx answered with, drawn wherever the record is shown. */
  written(record: Record<string, unknown>): void;
}

const rootsOf = (site: InlineSite): Roots => extendRoots(site.scope, { values: site.row }, { values: site.schema });

/** Whether a field's condition, read over the record as `values`, holds. */
export const inlineShown = (field: Field, site: InlineSite): boolean => holds(field.visible, rootsOf(site));

/** The labels of the options a choice or picker field's value stands for, as plain text. */
export function OptionText({ field, site }: { field: Field; site: InlineSite }): ReactNode {
  const value = site.row[field.property];
  const chosen = value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
  const options = useChosenOptions(field.options!, rootsOf(site), chosen, NOTHING_OFFERED, () => {});
  return options.map((option) => option.label).join(", ");
}

/** What a write answered: the problem it refused with, a failure, or the record it answered with. */
type Answer = { refusal: unknown } | { failure: ErrorSpec } | { answered: unknown };

/** What a field shows of a write that did not succeed: the issue naming it, or the row's failure. */
interface Failure {
  /** The order the field made its writes in, so the first to fail is the one shown. */
  seq: number;
  issue?: string;
  error?: ErrorSpec;
}

/** One inline field's control, sending a one-member merge patch of its record when it is committed or changed; an object, repeater, union or key-value field's is a button whose popover holds the field, sending when it closes. */
function InlineControl({ field, site }: { field: Field; site: InlineSite }) {
  const host = useHost();
  const runner = useContext(MutationRunnerContext);
  const { prefix } = useContext(RendererContext);
  const say = useSay();
  const text = useText();
  const id = useId();
  useClockPlace([field.label]);
  const { update: schema, row } = site;
  const presentValue = usePresentValue();
  const declared = schema.properties?.[field.property] ?? {};
  const roots = rootsOf(site);
  const [held, setHeld] = useState<{ value: unknown }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const onTrigger = useHeldInside();
  const control = useControls();
  const nested = field.type === "object" || field.type === "repeater" || field.type === "union" || field.type === "keyValue";
  const writing = useRef({ outstanding: 0, seq: 0, failed: false, answered: false, uncommitted: false, typed: undefined as unknown, sent: undefined as StoredRecord | undefined, failure: undefined as Failure | undefined });
  const latest = useRef({ site, say });
  latest.current = { site, say };

  // The record read again: what the control shows is the server's, once nothing of it is entered or in flight.
  useEffect(() => {
    const state = writing.current;
    if (state.outstanding > 0 || state.uncommitted) return;
    state.sent = undefined;
    setHeld(undefined);
  }, [row]);

  const entered = held !== undefined ? held.value : enteredValues(schema, [field], row)[field.property];

  // The record a value is entered over: what the writes before it left, while any is in flight.
  const over = (): StoredRecord => writing.current.sent ?? storedOver(schema, [field], row, roots);
  const holding = (value: unknown) => enteredRecord(schema, [field], { [field.property]: value }, {}, roots, over());
  /** What a value changes of the record: nothing while its control holds what it holds over it. */
  const changeOf = (value: unknown): { patch: Record<string, unknown>; sent: StoredRecord } | undefined => {
    const values = { [field.property]: value };
    const at = over();
    const controls = heldControls(schema, [field], values, roots);
    if (!differs(at.controls[field.property], controls[field.property])) return undefined;
    const record = holding(value);
    const patch = editPatch(shownEntering(schema, [field], values, roots, at), at, controls, record);
    return Object.hasOwn(patch, field.property) ? { patch, sent: { record: patched(at.record, patch), controls, entered: record } } : undefined;
  };

  const submit = (value: unknown) => {
    const state = writing.current;
    const change = changeOf(value);
    if (change === undefined) return;
    const { patch, sent } = change;
    const seq = ++state.seq;
    if (state.outstanding === 0) {
      state.failed = false;
      state.answered = false;
      state.failure = undefined;
      setFailure(undefined);
    }
    state.outstanding += 1;
    state.sent = sent;
    setBusy(true);
    const { recordPath, collectionPath } = site;
    const url = underMount(prefix, recordPath);
    const body = JSON.stringify(patch);
    const done = (answer: Answer) => {
      const { site: current, say: speak } = latest.current;
      state.outstanding -= 1;
      let failed: Failure | undefined;
      if ("refusal" in answer) {
        const { byField, other } = refusalOf(answer.refusal, [field], speak);
        const own = byField[placeKey([field.property])];
        failed = own !== undefined ? { seq, issue: own } : { seq, error: { type: "error", code: problemOf(answer.refusal).code ?? "ERR_UI_REQUEST_FAILED", message: other.join(" ") } };
      } else if ("failure" in answer) {
        failed = { seq, error: answer.failure };
      } else if (answer.answered !== null && typeof answer.answered === "object" && !Array.isArray(answer.answered)) {
        state.answered = true;
        current.written(answer.answered as Record<string, unknown>);
      }
      if (failed !== undefined) {
        state.failed = true;
        // The first of its writes that did not succeed is the one shown.
        if (state.failure === undefined || state.failure.seq > failed.seq) {
          state.failure = failed;
          setFailure(failed);
        }
      }
      if (state.outstanding > 0) return;
      setBusy(false);
      // A refusal reverts the control; an answer it was sent the record in has already moved the row.
      if (state.failed || state.answered) {
        state.sent = undefined;
        state.typed = undefined;
        setHeld(undefined);
      }
    };
    runner.order
      .submit<Answer>({ method: "PATCH", target: recordPath, invalidates: [], record: recordPath, also: [collectionPath] }, async (): Promise<Sent<Answer>> => {
        let status: number | undefined;
        try {
          const response = await host.fetch(url, { method: "PATCH", headers: { "content-type": "application/merge-patch+json" }, body }).catch((error) => {
            throw networkError(error);
          });
          status = response.status;
          if (status === 400) return { status, value: { refusal: await response.json().catch(() => undefined) } };
          if (!response.ok) {
            const refusal = await responseError(response);
            // The record changed since it was read: the listing reads it again.
            if (status === 412) host.notifyChanged(collectionPath);
            throw refusal;
          }
          const json = response.headers.get("content-type")?.includes("json") === true;
          return { status, value: { answered: json ? await response.json() : undefined } };
        } catch (error) {
          return { status, value: { failure: errorSpec(error, "ERR_UI_REQUEST_FAILED") } };
        }
      })
      .then(
        (written) => done(written.sent ? written.value : { failure: notSentSpec(latest.current.say) }),
        (error) => done({ failure: errorSpec(error, "ERR_UI_REQUEST_FAILED") }),
      );
  };

  const change = (value: unknown) => {
    writing.current.uncommitted = false;
    setHeld({ value });
    submit(value);
  };
  const type = (value: unknown) => {
    writing.current.uncommitted = true;
    writing.current.typed = value;
    setHeld({ value });
  };
  const commit = () => {
    const state = writing.current;
    if (!state.uncommitted) return;
    state.uncommitted = false;
    submit(state.typed);
  };
  // Escape gives up what was typed and not yet sent; a popover's is the layer's, which closes it.
  const keys = (event: KeyboardEvent) => {
    const state = writing.current;
    if (nested || event.key !== "Escape" || !state.uncommitted) return;
    event.stopPropagation();
    state.uncommitted = false;
    state.typed = undefined;
    setHeld(undefined);
  };

  // The popover closing: Escape gives up the draft; any other close sends it, once the model accepts it.
  const closePopover = (reason?: CloseReason) => {
    if (reason === "outside" && onTrigger.inside()) return;
    const state = writing.current;
    const finish = () => {
      setRefused(false);
      setOpen(false);
    };
    if (reason === "escape" || !state.uncommitted) {
      if (reason === "escape" && state.uncommitted) {
        state.uncommitted = false;
        state.typed = undefined;
        setHeld(undefined);
      }
      return finish();
    }
    if (changeOf(state.typed) === undefined) {
      state.uncommitted = false;
      if (state.outstanding === 0) setHeld(undefined);
      return finish();
    }
    if (Object.keys(fieldFindings(schema, [field], holding(state.typed), { [field.property]: state.typed }, say, roots, over())).length > 0) return setRefused(true);
    commit();
    finish();
  };

  const invalid = failure?.issue;
  const semantics: Semantics = {
    size: useStep(),
    id,
    label: text(field.label),
    describedBy: invalid !== undefined ? `${id}-error` : undefined,
    invalid: invalid !== undefined,
    required: false,
    disabled: false,
  };
  const props: ControlProps = { semantics, field, schema: viewOf(declared), roots, value: entered, onChange: change, onType: type, onCommit: commit };
  const Popover = open ? control("Popover") : undefined;
  const label = semantics.label ?? field.property;
  const shownText = nested ? presentValue(holding(entered)[field.property], field.present, field.labels) : "";
  const errors = refused ? fieldFindings(schema, [field], holding(entered), { [field.property]: entered }, say, roots, over()) : {};
  return (
    <div data-telo-part="row-field" data-pending={busy ? "true" : undefined} data-invalid={invalid !== undefined ? "true" : undefined} aria-busy={busy ? true : undefined} onKeyDown={keys}>
      {nested ? (
        <>
          {shownText !== "" && (
            <span id={`${id}-label`} hidden>
              {label}
            </span>
          )}
          <button
            data-telo-part="row-field-trigger"
            data-size={semantics.size}
            data-state={open ? "open" : "closed"}
            type="button"
            ref={trigger}
            id={id}
            aria-labelledby={shownText === "" ? undefined : `${id}-label ${id}`}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-describedby={semantics.describedBy}
            onPointerDownCapture={onTrigger.mark}
            onFocusCapture={onTrigger.mark}
            onClick={() => (open ? closePopover("close") : setOpen(true))}
          >
            {shownText === "" ? label : shownText}
          </button>
          {Popover && (
            <Popover open anchor={trigger.current} side="bottom" align="start" labelledBy={id} attributes={{ "data-surface": "popover", "data-side": "bottom", "data-align": "start" }} onOpenChange={(next, reason) => !next && closePopover(reason)}>
              <Fields id={`${id}-field`} schema={schema} fields={[field]} values={{ [field.property]: entered }} roots={roots} over={over()} errors={errors} onChange={(_property, value) => type(value)} />
            </Popover>
          )}
        </>
      ) : (
        <ValueControl field={field} declared={declared} props={props} controlId={id} label={label} invalid={invalid !== undefined} />
      )}
      {busy && <span data-telo-part="saving">{say("saving")}</span>}
      {invalid !== undefined && (
        <span data-telo-part="field-error" id={`${id}-error`}>
          {invalid}
        </span>
      )}
      {failure?.error !== undefined && (
        <div data-telo-part="mutation-failure">
          <ErrorNode error={failure.error} />
        </div>
      )}
    </div>
  );
}

/**
 * A record's inline field: its control while the field's `visible` holds
 * over the record, else `fallback` — nothing where it has none.
 */
export function InlineField({ field, site, fallback }: { field: Field; site: InlineSite; fallback?: ReactNode }) {
  const reads = clockBindings(field.visible).length > 0;
  const shown = inlineShown(field, site);
  useClockSite(reads, () => String(shown));
  if (!shown) return fallback ?? null;
  return <InlineControl field={field} site={site} />;
}
