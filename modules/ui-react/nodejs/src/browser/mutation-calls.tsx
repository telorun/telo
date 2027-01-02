import { StepContext, useStep } from "./control-size.js";
import { Fragment, useContext, useId, useRef, useState, type ReactNode } from "react";
import { clockBindings, useClockOutcomes, useClockPlace } from "./clock-site.js";
import { evaluate, type Binding } from "./delegated.js";
import { failingRule } from "./enablement.js";
import { extendRoots, metaOf, type Roots } from "./scope.js";
import type { KeptState } from "./form-state.js";
import { useDestinationContext } from "./destination.js";
import { useEnterSubmit } from "./enter-submit.js";
import { useHost } from "./host.js";
import { MutationRunnerContext, type MutationCallSpec, type Outcome } from "./mutation-call.js";
import { Node } from "./nodes.js";
import { RowMenu, type RowMenuEntry } from "./row-menu.js";
import { useParsedSubmit, useRecordEntry } from "./record-entry.js";
import { Fields, holdsAutofill, refusalOf } from "./record-fields.js";
import { RendererContext, RootsContext } from "./renderer-context.js";
import { Reasoned, unavailable } from "./reasoned.js";
import { Confirmation } from "./surface.js";
import { REQUEST_ERROR_SCHEMA, type RequestError } from "./ui-error.js";
import { useSay, useText, type Say } from "./texts.js";

type Row = Record<string, unknown>;

/** A call whose confirmation is open: being asked about, sent, or refused. */
interface Asking {
  index: number;
  row: Row;
  key: string;
  /** The roots the press binds beside the row: a move's `to`. */
  extra: Roots;
  busy: boolean;
  /** It was sent: the dialog tells what came of it. */
  sent?: boolean;
  failure?: RequestError;
}

/** What the inputs a call binds come to: the record sent, or the input whose expression failed, which sends nothing. */
export type BoundRecord = { ok: true; record: Record<string, unknown> } | { ok: false; error: RequestError };

/** The record a call sends: each input it binds, evaluated over the row and the
 *  roots in scope when it is pressed — what its prompt entered as `prompt`. An
 *  input holding nothing is left out, a literal is sent as written, and one
 *  that fails sends nothing at all. */
export function boundRecord(entry: Pick<MutationCallSpec, "inputs">, roots: Roots, say: Say): BoundRecord {
  const record: Record<string, unknown> = {};
  for (const [property, binding] of Object.entries(entry.inputs)) {
    const outcome = evaluate(binding, roots);
    if (outcome.kind === "failure") return { ok: false, error: { code: "ERR_UI_MUTATION_INPUT_INVALID", message: `${property}: ${say("valueUnavailable")}` } };
    if (outcome.kind === "value") record[property] = outcome.value;
  }
  return { ok: true, record };
}

const answerKey = (index: number, key: string) => `${index}\u0000${key}`;

/** What a prompt keeps: nothing, since the dialog is its only place. */
const UNKEPT: KeptState = { address: false, store: { type: "memory" }, fields: [] };

/** A button of an entry, as a place drawing it in its own way is told of it. */
export interface EntryButton {
  label: string;
  /** The button cannot be pressed at all: busy, or its place says so. */
  disabled: boolean;
  /** Why the call is not available now: the first failing rule's message, `null` while every rule holds. The button stays focusable, and pressing it does nothing. */
  reason: string | null;
  /** Whether this entry's press of the row is the one pending. */
  submitting: boolean;
  press(): void;
}

export interface ControlOptions {
  disabled?: boolean;
  /** Draws the button, in place of a `row-action` one. */
  button?: (button: EntryButton) => ReactNode;
  /** Drawn right after the button, and not in place of an answer. */
  beside?: ReactNode;
}

export interface MutationCalls {
  /** The buttons — or the answers drawn in their place — of one row. */
  cell(row: Row, key: string, disabled?: boolean): ReactNode;
  /** One entry's control for a row: its answer once it succeeded; else its
   *  button, what `beside` holds, why it is disabled and what its last press failed with. */
  control(index: number, row: Row, key: string, options?: ControlOptions): ReactNode;
  /** The same, folded into a menu: the answers of pressed actions, then one button opening each action followed by `after`. */
  menuCell(row: Row, key: string, disabled?: boolean, after?: RowMenuAfter): ReactNode;
  /** The confirmation of the press being asked about, when one is open. */
  dialog: ReactNode;
  /** Press an entry for a row, its inputs read over `extra` beside the row: a move's `to`. */
  press(index: number, row: Row, key: string, extra?: Roots): void;
  /** What an entry's last press of a row failed with, drawn as its failure tree; nothing otherwise. */
  failure(index: number, key: string): ReactNode;
  /** Whether a press of a row is pending or queued. */
  busy(key: string): boolean;
  /** Keep only the answers of these rows. */
  retain(keys: Set<string>): void;
  /** Close the question asked about a row `gone` names, unless its call is already sent. */
  dismiss(gone: (key: string) => boolean): void;
  /** Drop every answer. */
  clear(): void;
}

/**
 * The calls of one table, list, annotated text or button: each runs its
 * mutation through the page's runner, so it is sent in the application's write
 * order. A row is one entry: it takes no press while its last is pending or
 * queued. A pressed call's `result` tree is drawn in place
 * of its button, in a `mutation-result`, over `result` and `input` (the record
 * sent); a failure is drawn beside the button in a `mutation-failure`, or in
 * the confirmation when one is open. `roots` are the roots the rows are drawn
 * under; `succeeded` is told about each success, with what it answered and the
 * row's key. A listing's calls are made on its records: each names the
 * record's address, and its answer announces the listing's own path too.
 */
export function useMutationCalls(
  entries: MutationCallSpec[],
  roots: Roots,
  succeeded: (result: Record<string, unknown> | undefined, key: string) => void,
  /** The element a page the success opens is placed against, where the entries are drawn as one element. */
  opener?: () => HTMLElement | null,
  /** The schema of one row, where the model the rows come from is known. */
  rowSchema?: unknown,
  /** The listing the rows are records of: its own path, and the address of a record by its key. */
  listing?: { basePath: string; record(key: string): string },
): MutationCalls {
  const host = useHost();
  const destinations = useDestinationContext();
  const say = useSay();
  const text = useText();
  const { prefix } = useContext(RendererContext);
  /** What names a call: its label; a layout's move has none and is the "Move to" gesture. */
  const labelOf = (entry: MutationCallSpec, over?: Roots): string => (entry.label === undefined ? say("moveTo") : text(entry.label, undefined, over));
  const runner = useContext(MutationRunnerContext);
  const [answers, setAnswers] = useState<ReadonlyMap<string, Outcome>>(new Map());
  // The row action pending or queued per row, by row key. Read on the press
  // itself, which can arrive before the disabled button is drawn.
  const [busyKeys, setBusyKeys] = useState<ReadonlyMap<string, number>>(new Map());
  const pending = useRef(new Map<string, number>());
  const [asking, setAsking] = useState<Asking>();

  const answer = (key: string, outcome: Outcome | undefined) =>
    setAnswers((current) => {
      const next = new Map(current);
      if (outcome === undefined) next.delete(key);
      else next.set(key, outcome);
      return next;
    });
  const hold = (key: string, index: number | undefined) => {
    if (index !== undefined) pending.current.set(key, index);
    else pending.current.delete(key);
    setBusyKeys(new Map(pending.current));
  };

  /** Send a press's record; what it came to, or nothing when the row's last press is still pending. */
  const send = async (index: number, row: Row, key: string, extra: Roots, bound: BoundRecord, inDialog: boolean): Promise<Outcome | undefined> => {
    if (pending.current.has(key)) return undefined;
    const entry = entries[index];
    hold(key, index);
    answer(answerKey(index, key), undefined);
    if (inDialog) setAsking({ index, row, key, extra, busy: true, sent: bound.ok });
    const placed = extendRoots(roots, { ...extra, row }, { row: rowSchema ?? metaOf(roots).schemas.row });
    const made = listing === undefined ? {} : { record: listing.record(key), also: [listing.basePath] };
    const env = { host, prefix, say, destinations, naming: labelOf(entry, placed), opener, placed, ...made };
    // What follows a success is the runner's, so it happens whether or not this place is still drawn.
    const outcome = bound.ok ? await runner.execute(entry, bound.record, env) : runner.refuse(entry, bound.error, env);
    hold(key, undefined);
    if (outcome.ok) {
      setAsking(undefined);
      if (entry.result !== undefined) answer(answerKey(index, key), outcome);
      succeeded(outcome.result, key);
      return outcome;
    }
    // A record changed since it was read: the listing reads it again.
    if (outcome.error.status === 412 && listing !== undefined) host.notifyChanged(listing.basePath);
    if (!inDialog) {
      answer(answerKey(index, key), outcome);
      return outcome;
    }
    // A prompt shows a refusal as a form does, on its fields: the dialog draws it.
    const onFields = outcome.error.status === 400 && entry.prompt !== null;
    setAsking({ index, row, key, extra, busy: false, sent: bound.ok, ...(onFields ? {} : { failure: outcome.error }) });
    return outcome;
  };

  const press = (index: number, row: Row, key: string, extra: Roots = {}) => {
    if (pending.current.has(key)) return;
    const entry = entries[index];
    if (entry.confirm === undefined && entry.prompt === null) return void send(index, row, key, extra, boundRecord(entry, extendRoots(roots, { ...extra, row }, { row: rowSchema ?? metaOf(roots).schemas.row }), say), false);
    setAsking({ index, row, key, extra, busy: false });
  };

  const failureOf = (index: number, key: string): ReactNode => {
    const outcome = answers.get(answerKey(index, key));
    if (!outcome || outcome.ok) return null;
    return (
      <div data-telo-part="mutation-failure">
        <RootsContext.Provider value={extendRoots(roots, { error: outcome.error, input: outcome.input }, { error: REQUEST_ERROR_SCHEMA, input: entries[index].mutation.schema })}>
          <Node node={entries[index].failure} />
        </RootsContext.Provider>
      </div>
    );
  };

  /** An entry's `result` tree for a row, once its press succeeded; nothing otherwise. */
  const answerOf = (index: number, key: string): ReactNode => {
    const outcome = answers.get(answerKey(index, key));
    const { result } = entries[index];
    if (!outcome?.ok || result === undefined) return null;
    return (
      <div data-telo-part="mutation-result">
        <RootsContext.Provider value={extendRoots(roots, { result: outcome.result, input: outcome.input }, { result: entries[index].mutation.answer, input: entries[index].mutation.schema })}>
          <Node node={result} />
        </RootsContext.Provider>
      </div>
    );
  };

  const scopeOf = (row: Row): Roots => extendRoots(roots, { row }, { row: rowSchema ?? metaOf(roots).schemas.row });
  const state: CallState = {
    entries,
    labelOf,
    scopeOf,
    answerOf,
    failureOf,
    busyKeys,
    press: (index, row, key) => press(index, row, key),
  };

  const control = (index: number, row: Row, key: string, options: ControlOptions = {}): ReactNode => (
    <EntryControl calls={state} index={index} row={row} rowKey={key} options={options} />
  );

  const cell = (row: Row, key: string, disabled = false): ReactNode =>
    entries.map((_, index) => <Fragment key={index}>{control(index, row, key, { disabled })}</Fragment>);

  const menuCell = (row: Row, key: string, disabled = false, after: RowMenuAfter = NO_ENTRIES_AFTER): ReactNode => (
    <RowMenuCell calls={state} row={row} rowKey={key} disabled={disabled} after={after} />
  );

  let dialog: ReactNode = null;
  if (asking) {
    const rowRoots = extendRoots(roots, { ...asking.extra, row: asking.row }, { row: rowSchema ?? metaOf(roots).schemas.row });
    dialog = (
      <RootsContext.Provider value={rowRoots}>
        <PressDialog
          key={answerKey(asking.index, asking.key)}
          entry={entries[asking.index]}
          busy={asking.busy}
          failure={asking.failure}
          onSend={(bound) => send(asking.index, asking.row, asking.key, asking.extra, bound, true)}
          onClose={() => asking.busy || setAsking(undefined)}
        />
      </RootsContext.Provider>
    );
  }

  return {
    cell,
    control,
    menuCell,
    dialog,
    press,
    failure: failureOf,
    busy: (key) => busyKeys.has(key),
    retain: (keys) =>
      setAnswers((current) => {
        const kept = [...current].filter(([held]) => keys.has(held.slice(held.indexOf("\u0000") + 1)));
        return kept.length === current.size ? current : new Map(kept);
      }),
    dismiss: (gone) => setAsking((current) => (current && !current.busy && !current.sent && gone(current.key) ? undefined : current)),
    clear: () => setAnswers((current) => (current.size === 0 ? current : new Map())),
  };
}

/** What the places drawing a call's control read: the call's entries, answers and pending presses, as of the last draw of whoever holds them. */
interface CallState {
  entries: MutationCallSpec[];
  labelOf(entry: MutationCallSpec, over: Roots): string;
  /** The roots a row's rules and inputs are read over. */
  scopeOf(row: Row): Roots;
  answerOf(index: number, key: string): ReactNode;
  failureOf(index: number, key: string): ReactNode;
  busyKeys: ReadonlyMap<string, number>;
  press(index: number, row: Row, key: string): void;
}

/**
 * One entry's control for one row, a place of its own: it evaluates the
 * entry's `enabled` rules over the row, so a tick that changes one redraws
 * this control alone, whoever holds the answers around it.
 */
function EntryControl({ calls, index, row, rowKey, options }: { calls: CallState; index: number; row: Row; rowKey: string; options: ControlOptions }): ReactNode {
  const text = useText();
  const step = useStep();
  const entry = calls.entries[index];
  const scope = calls.scopeOf(row);
  const answered = calls.answerOf(index, rowKey);
  // The rules and the label are this control's: it draws them.
  useClockOutcomes(answered ? [] : clockBindings([entry.enabled, entry.label]), scope);
  if (answered) return answered;
  const disabledBy = failingRule(entry.enabled, scope);
  const button: EntryButton = {
    label: calls.labelOf(entry, scope),
    disabled: calls.busyKeys.has(rowKey) || options.disabled === true,
    reason: disabledBy === undefined ? null : text(disabledBy.message, undefined, scope),
    submitting: calls.busyKeys.get(rowKey) === index,
    press: () => {
      if (disabledBy === undefined) calls.press(index, row, rowKey);
    },
  };
  return (
    <>
      {options.button ? (
        options.button(button)
      ) : (
        <Reasoned reason={button.reason}>
          <button
            data-telo-part="row-action"
            data-size={step}
            type="button"
            data-state={button.submitting ? "submitting" : undefined}
            disabled={button.disabled}
            {...unavailable(button.reason)}
            onClick={button.press}
          >
            {button.label}
          </button>
        </Reasoned>
      )}
      {options.beside}
      {calls.failureOf(index, rowKey)}
    </>
  );
}

/**
 * One row's calls folded into a menu, a place of its own: every entry's rules
 * are evaluated here, so an entry that becomes unavailable is redrawn in the
 * open menu, in place.
 */
/** The entries a row's menu holds after its calls: made where the menu is drawn, over the row's roots, with the values they read. */
export interface RowMenuAfter {
  reads: readonly unknown[];
  entries(scope: Roots): RowMenuEntry[];
}

const NO_ENTRIES_AFTER: RowMenuAfter = { reads: [], entries: () => [] };

function RowMenuCell({ calls, row, rowKey, disabled, after }: { calls: CallState; row: Row; rowKey: string; disabled: boolean; after: RowMenuAfter }): ReactNode {
  const text = useText();
  const scope = calls.scopeOf(row);
  const busy = calls.busyKeys.has(rowKey);
  const answered: ReactNode[] = [];
  const offered: RowMenuEntry[] = [];
  const reads: Binding[] = [];
  calls.entries.forEach((entry, index) => {
    const drawn = calls.answerOf(index, rowKey);
    if (drawn) {
      answered.push(<Fragment key={index}>{drawn}</Fragment>);
      return;
    }
    reads.push(...clockBindings([entry.enabled, entry.label]));
    const disabledBy = failingRule(entry.enabled, scope);
    offered.push({
      key: `action:${index}`,
      label: calls.labelOf(entry, scope),
      disabled: busy || disabled || disabledBy !== undefined,
      ...(disabledBy ? { hint: text(disabledBy.message, undefined, scope) } : {}),
      run: () => calls.press(index, row, rowKey),
    });
  });
  reads.push(...clockBindings(after.reads));
  useClockOutcomes(reads, scope);
  return (
    <>
      {answered}
      <RowMenu entries={[...offered, ...after.entries(scope)]} />
      {[...calls.entries.keys()].map((index) => (
        <Fragment key={index}>{calls.failureOf(index, rowKey)}</Fragment>
      ))}
    </>
  );
}

interface PressDialogProps {
  entry: MutationCallSpec;
  busy: boolean;
  failure?: RequestError;
  /** Send the record; what it came to, or nothing when it was not sent. */
  onSend(bound: BoundRecord): Promise<Outcome | undefined>;
  onClose(): void;
}

/**
 * The question or prompt of one press, drawn over the row and the roots in
 * scope. A prompt's fields enter its own schema as a form's do, and only an
 * entry that fits it goes on: what was entered is then read as `prompt` where
 * the inputs bind, the record they make is sent, and a refusal that names an
 * entered property lands on its field. The bound values are always sent, and
 * never drawn.
 */
function PressDialog({ entry, busy, failure, onSend, onClose }: PressDialogProps) {
  const roots = useContext(RootsContext);
  const say = useSay();
  const text = useText();
  const id = useId();
  const held = useStep();
  const { prompt } = entry;
  const shown = prompt?.size ?? held;
  const entered = useRecordEntry({ schema: prompt?.schema ?? {}, fields: prompt?.fields ?? [], groups: prompt?.groups ?? [], state: UNKEPT });
  // The label and the confirmation are this dialog's: it draws them.
  useClockPlace([entry.label, entry.confirm]);
  const label = entry.label === undefined ? say("moveTo") : text(entry.label);

  const submit = async () => {
    if (busy) return;
    let scope = roots;
    if (prompt) {
      const checked = entered.check();
      if (!checked.ok) return;
      scope = extendRoots(roots, { prompt: checked.record }, { prompt: prompt.schema });
    }
    const outcome = await onSend(boundRecord(entry, scope, say));
    if (prompt && outcome && !outcome.ok && outcome.error.status === 400) {
      const { byField, other } = refusalOf(outcome.body, entered.shown, say);
      entered.refuse(byField, other);
    }
  };

  // A parsed-text field's typed text is read before the prompt is checked and sent.
  const send = useParsedSubmit(entered.shown, entered.values, () => void submit());
  // Enter in a box does what the dialog's button, which stands outside the form, does.
  const enter = useEnterSubmit(send);

  return (
    <StepContext.Provider value={shown}>
    <Confirmation
      title={entry.confirm === undefined ? label : text(entry.confirm)}
      confirm={entry.label === undefined ? say("save") : label}
      danger={false}
      busy={busy}
      failure={failure && { type: "error", code: failure.code ?? "", message: failure.message ?? "" }}
      onConfirm={send}
      onClose={onClose}
    >
      {prompt && (
        <form
          data-telo-part="form"
          data-size={shown ?? undefined}
          autoComplete={holdsAutofill(entered.shown) ? undefined : "off"}
          noValidate
          onKeyDownCapture={enter.onKeyDownCapture}
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <Fields id={id} schema={entered.schema} fields={entered.shown} groups={entered.groups} values={entered.values} roots={entered.roots} errors={entered.errors} onChange={entered.change} onCommit={enter.committed} />
          {entered.formError && (
            <div data-telo-part="form-error" role="alert">
              {entered.formError}
            </div>
          )}
        </form>
      )}
    </Confirmation>
    </StepContext.Provider>
  );
}
