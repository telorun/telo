import { useStep } from "./control-size.js";
import { anchorOf, anchorRef } from "./node-anchors.js";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { changeKey, segment } from "./address-wire.js";
import { AutosaveWrites, type AutosaveHost } from "./autosave-writes.js";
import { resolveBasePath, unresolvedFailure, type BasePath } from "./base-path.js";
import { fillAttribute, styleAttribute } from "./bindings.js";
import { clockBindings, useClockOutcomes } from "./clock-site.js";
import { useFormAddress } from "./form-address.js";
import { holdsParameters, type FormParameters } from "./form-parameters.js";
import { evaluate, readsRoot, type Binding } from "./delegated.js";
import { failingRule } from "./enablement.js";
import { Reasoned, unavailable } from "./reasoned.js";
import { extendRoots, ownRoots, type Roots } from "./scope.js";
import { useDestinationContext } from "./destination.js";
import { FormRecordsContext, type FormWriteName } from "./form-records.js";
import { editPatch, holdsUnread, type StoredRecord } from "./edit-record.js";
import { useEnterSubmit } from "./enter-submit.js";
import { FormPrecondition, type BoundWrite, type FormRead, type FormSource } from "./form-basis.js";
import { answerReads, boundProperties, placedFindings, placedIssues, type PlacedFindings } from "./form-write-findings.js";
import { useHost, useHostStore, type UnsavedGuard } from "./host.js";
import { MutationRunnerContext, effectReads, type CallEnvironment, type EffectSpec, type EnablementRule, type MutationSpec, type Outcome, type WriteBasis, writtenPath } from "./mutation-call.js";
import { boundRecord } from "./mutation-calls.js";
import { ErrorNode, Node, type SpecNode } from "./nodes.js";
import type { ParsedEntry } from "./parsed-text.js";
import { useParsedSubmit, useRecordEntry, type EntrySpec } from "./record-entry.js";
import { enteredRecord, enteringOf, Fields, heldControls, holdsAutofill, placeKey, placeKeys, refusalOf, rereadValues, sameValues, savedValues, shownFields, storedOver, type EnteredValues, type Field } from "./record-fields.js";
import { DrawnQueryContext, OpenedPageContext, RendererContext, RootsContext, underMount } from "./renderer-context.js";
import { Confirmation } from "./surface.js";
import { findingText, useSay, useText, type WireText } from "./texts.js";
import type { ReadAnswer } from "./query-reads.js";
import { Settling, type ChangeKind } from "./typing-pause.js";
import { networkError, notSentSpec, requestErrorOf, responseError, type ErrorSpec, errorSpec, type RequestError, REQUEST_ERROR_SCHEMA } from "./ui-error.js";
import type { Sent } from "./write-order.js";
import { equal, validate, type JsonSchema } from "./validation.js";

/** A write a form runs: its mutation, the record its inputs bind, and the trees drawn from its answer. */
interface FormWriteSpec {
  mutation: MutationSpec;
  inputs: Record<string, Binding>;
  result?: SpecNode;
  failure: SpecNode;
}

/** `onSubmit`: run when the form is submitted. */
interface SubmitSpec extends FormWriteSpec {
  label: WireText;
  confirm?: WireText;
  enabled?: EnablementRule[];
}

/** `autosave`: run as the values settle. */
interface AutosaveSpec extends FormWriteSpec {
  /** Milliseconds typed text rests before it is sent. */
  debounce: number;
}

/** A form as the page document carries it: the record it writes, what it starts from, and what it does with unsaved input and a saved record. */
interface FormSpec extends EntrySpec {
  /** The declaration's identity: the session every placement of it on a page shares. */
  id: string;
  /** The collection written, the binding of the stored record's key when it edits one, and the collection's model the stored record it answers with is held to; null for a form with no collection. */
  record: { basePath: BasePath; key: Binding | null; answer: JsonSchema } | null;
  initialValues: Binding | null;
  /** Where it writes its values on the page's address; null where it keeps them to itself. */
  parameters: FormParameters | null;
  unsaved: "confirm" | "discard";
  afterSubmit: "close" | "keep" | "again";
  onSubmit: SubmitSpec | null;
  autosave: AutosaveSpec | null;
  onSuccess: EffectSpec[];
  /** Run when a submit write was sent and did not succeed, over `values` and `error`. */
  onFailure: EffectSpec[];
  clearAnswerOn: string[];
}

/** Where the record is sent: a `POST` to the collection, or a `PATCH` to the record the key names. */
interface FormTarget {
  method: "POST" | "PATCH";
  /** The URL, under the mount. */
  url: string;
  /** The address of the record's own path, announced when it is written; nothing for a create. */
  recordPath?: string;
}

/** What a form starts from, read when it is drawn and again only when it starts again. */
interface Basis {
  /** The record it starts from; none where `initialValues` is absent. */
  initial: Record<string, unknown> | undefined;
  /** The answer of its query it was read from; none where it reads none. */
  answer: ReadAnswer | undefined;
  /** The key of the record it edits, read from the roots. */
  key: { present: true; value: unknown } | { present: false };
  /** Why `initialValues` failed to evaluate: the form is then replaced by an error. */
  failure?: string;
  /** The address of the query its `initialValues` reads, as it was read. */
  address: string | undefined;
  /** Which start it is: each draws the form afresh. */
  generation: number;
}

/** A record as an answer of the form's query held it. */
type AnswerRead = Pick<FormRead, "record" | "etag" | "answer">;

/** What a form's query answers, as the place it is drawn at reads it. */
interface AnswerSource extends Omit<FormSource, "startOf" | "entering" | "controls"> {
  /** The answer drawn. */
  drawn: ReadAnswer | undefined;
  /** The record the form would start from over an answer's data; none where that cannot be read. */
  startOf(data: Record<string, unknown>): Record<string, unknown> | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** What the Tab key reaches of what a field draws. */
const FOCUSABLE = ':is(button, [href], input, select, textarea, [tabindex="0"]):not(:disabled, [tabindex="-1"])';

/**
 * A form over a model. With `record` it writes a record of a collection; with
 * `onSubmit` and `autosave` it runs mutations; with neither it holds values
 * that its conditions, forms sharing its state and every query or listing
 * naming it read. It starts from `initialValues` when it has them, else from
 * the address and its store, and starts again — the unsaved input asked about
 * first — when the address of the query those values come from changes; a
 * read again at the same address keeps it and what was typed since, and moves
 * its basis to the record read (`form-basis.ts`).
 */
export function Form({ node }: { node: SpecNode }) {
  const spec = useMemo(() => {
    const written = node as unknown as FormSpec;
    const { parameters } = written;
    return parameters ? { ...written, fields: written.fields.map((field) => (Object.hasOwn(parameters, field.property) ? { ...field, shared: true } : field)) } : written;
  }, [node]);
  const store = useHostStore();
  const forms = useContext(FormRecordsContext);
  const roots = useContext(RootsContext);
  const query = useContext(DrawnQueryContext);
  const answeredAt = query?.address;
  const startsOnQuery = spec.initialValues !== null && readsRoot(spec.initialValues, "data");
  const read = (): Omit<Basis, "generation"> => {
    const initial = spec.initialValues === null ? undefined : evaluate(spec.initialValues, roots);
    const key = spec.record?.key == null ? undefined : evaluate(spec.record.key, roots);
    return {
      initial: initial?.kind === "value" && isRecord(initial.value) ? initial.value : undefined,
      key: key?.kind === "value" ? { present: true, value: key.value } : { present: false },
      answer: startsOnQuery ? query?.answer : undefined,
      address: startsOnQuery ? answeredAt : undefined,
      ...(initial?.kind === "failure" ? { failure: initial.message } : {}),
    };
  };
  const latest = useRef(read);
  latest.current = read;
  const [basis, setBasis] = useState<Basis>(() => ({ ...read(), generation: 0 }));
  // The session every placement of the form on this page shares belongs to this start.
  forms.started(spec.id, basis.address ?? "");
  const unsaved = useRef<UnsavedGuard>(undefined);
  const onGuard = useCallback((guard: UnsavedGuard | undefined) => void (unsaved.current = guard), []);

  useEffect(() => {
    if (!startsOnQuery || answeredAt === basis.address) return;
    const restart = () => {
      const next = latest.current();
      forms.started(spec.id, next.address ?? "");
      setBasis((held) => ({ ...next, generation: held.generation + 1 }));
    };
    const guard = unsaved.current;
    if (guard === undefined) restart();
    else store.ask([guard], restart);
  }, [answeredAt]);

  if (basis.failure !== undefined) {
    return <ErrorNode error={{ type: "error", code: "ERR_UI_NODE_INVALID", message: `The form's initial values could not be read: ${basis.failure}.` }} />;
  }
  // The record its query read again at the same address, which the form moves its basis to.
  const now = startsOnQuery ? read() : undefined;
  const reread = now !== undefined && now.address === basis.address && now.initial !== undefined ? readOf(now.initial, now.answer) : undefined;
  // The query as a write asks for it when it starts, which may be before its newest answer is drawn.
  const source: AnswerSource = {
    drawn: startsOnQuery ? query?.answer : undefined,
    path: startsOnQuery ? query?.path : undefined,
    latest: () => (startsOnQuery && query?.address === basis.address ? query?.latest() : undefined),
    startOf: (data) => {
      const started = evaluate(spec.initialValues!, extendRoots(roots, { data }, { data: query?.schema }));
      return started.kind === "value" && isRecord(started.value) ? started.value : undefined;
    },
    models: (answer) => query !== undefined && validate(query.schema, answer, [], { formats: false }).length === 0,
  };
  return <FormBody key={basis.generation} node={node} spec={spec} basis={basis} reread={reread} source={source} onGuard={onGuard} />;
}

/** A record as one answer of the form's query held it. */
const readOf = (record: Record<string, unknown>, answer: ReadAnswer | undefined): AnswerRead => ({ record, etag: answer?.etag, answer });

/** The writes a form runs, by name, where it has them: `onSubmit`, then `autosave`. */
const writesOf = (spec: FormSpec): [FormWriteName, FormWriteSpec][] => [
  ...(spec.onSubmit ? [["submit", spec.onSubmit] as [FormWriteName, FormWriteSpec]] : []),
  ...(spec.autosave ? [["autosave", spec.autosave] as [FormWriteName, FormWriteSpec]] : []),
];

function FormBody({
  node,
  spec,
  basis,
  reread,
  source,
  onGuard,
}: {
  node: SpecNode;
  spec: FormSpec;
  basis: Basis;
  reread: AnswerRead | undefined;
  source: AnswerSource;
  onGuard: (guard: UnsavedGuard | undefined) => void;
}) {
  const step = useStep();
  const host = useHost();
  const store = useHostStore();
  const say = useSay();
  const text = useText();
  const { prefix } = useContext(RendererContext);
  const roots = useContext(RootsContext);
  const placed = roots;
  const opened = useContext(OpenedPageContext);
  const forms = useContext(FormRecordsContext);
  const runner = useContext(MutationRunnerContext);
  const destinations = useDestinationContext();
  const { record: written } = spec;
  const { search } = host.location;
  const base = written === null ? undefined : resolveBasePath(written.basePath, roots, "'form' record basePath");
  let target: FormTarget | undefined;
  let unresolved: ErrorSpec | undefined = base === undefined ? undefined : unresolvedFailure(base);
  if (written !== null && base?.ok) {
    if (written.key === null) target = { method: "POST", url: underMount(prefix, base.address) };
    else if (basis.key.present) {
      const recordPath = `${base.address}/${segment(String(basis.key.value))}`;
      target = { method: "PATCH", url: underMount(prefix, recordPath), recordPath };
    } else {
      unresolved = { type: "error", code: "ERR_UI_ADDRESS_UNRESOLVED", message: "The form's record key is not there to read, so nothing is sent." };
    }
  }
  const id = useId();
  const { schema, fields } = spec;

  // The session every placement of the form on this page shares.
  const session = forms.session(spec.id);
  const subscribe = useCallback((listener: () => void) => forms.subscribe(spec.id, listener), [forms, spec.id]);
  useSyncExternalStore(subscribe, () => forms.session(spec.id).version);
  const self = useRef({}).current;

  const properties = fields.map((field) => field.property);
  /** A record read, as the form's fields hold it: over `held`, else over what their controls show starting from it. */
  const over = (read: AnswerRead, held: EnteredValues = entry.asStored(read.record)): FormRead => ({ ...read, ...storedOver(schema, fields, read.record, roots, held) });
  const formSource: FormSource = {
    ...source,
    entering: enteringOf([schema], fields),
    controls: () => latest.current.entry.controls,
    startOf: (data) => {
      const record = source.startOf(data);
      return record && over({ record });
    },
  };

  // The record the form returns to: the one it started from, then the one last read or saved.
  const [startedFrom, setStart] = useState<AnswerRead | undefined>(() => basis.initial && readOf(basis.initial, basis.answer));
  const start = startedFrom?.record;
  const editing = target?.method === "PATCH";
  // A form that creates, or runs mutations, fills what its start leaves out with the model's defaults; one that edits holds the record as it is.
  const entry = useRecordEntry(spec, start, written === null || written.key === null, session.values?.held as EnteredValues | undefined, (started) => {
    session.precondition ??= new FormPrecondition(over(readOf(basis.initial ?? {}, basis.answer), started), formSource);
    return session.precondition.taken.basis;
  });
  const { values, shown, controls } = entry;
  // What the form's input is made against, as it was when this draw's values were: a write bound here is judged from it.
  const precondition = session.precondition!;
  precondition.source = formSource;
  const { taken } = precondition;
  // What the form held when it was last saved, or opened, in any placement.
  const saved = (session.saved ??= values) as EnteredValues;
  const setSaved = (next: EnteredValues) => {
    const current = forms.find(spec.id);
    // An answer arriving after the form left the page, or started again, saves nothing.
    if (current?.precondition !== precondition) return;
    current.saved = next;
    forms.notify(spec.id);
  };
  const [failure, setFailure] = useState<ErrorSpec>();
  const [refused, setRefused] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Issues of each write's last 400 that name no field, drawn in its answer region until the next change.
  const [issues, setIssues] = useState<Partial<Record<FormWriteName, string[]>>>({});
  const [pressed, setPressed] = useState(false);

  // Where the bindings of a write read `values`: the record the form holds now, a hidden or empty field left out.
  const writeRoots = entry.roots;
  /** The same, as it is sent now. */
  const rootsNow = () => extendRoots(roots, { values: entry.recordNow() }, { values: schema });
  /** The record last sent, which what follows the write reads as `values`. */
  const sentValues = useRef(entry.record);
  const writes = writesOf(spec);
  const environment = (): CallEnvironment => ({ host, prefix, say, destinations, naming: spec.onSubmit ? text(spec.onSubmit.label) : say("save") });
  const env = useRef(environment);
  env.current = environment;
  const refusing = useRef<(name: FormWriteName, write: FormWriteSpec, body: unknown) => void>(() => undefined);

  /** Note what a record bound now for a write was bound from: this draw's values, or those `from` gives. */
  const bindWrite = (write: FormWriteSpec, record: Record<string, unknown>, from: Pick<BoundWrite, "taken" | "controls" | "held"> = { taken, controls, held: entry.record }) => {
    const members = answerReads(write.inputs);
    const reads = members === undefined || source.drawn === undefined ? undefined : { answer: source.drawn, members };
    precondition.bind(record, { ...from, properties: boundProperties(write.inputs, properties), reads });
  };
  /** The precondition of one write, and whether it was refused at the path the form reads, `onRefused` told at once. */
  const guarded = (onRefused?: () => void): WriteBasis & { refused: boolean } => {
    const basis = {
      refused: false,
      ifMatch: precondition.ifMatch.bind(precondition),
      answered: (...answer: Parameters<WriteBasis["answered"]>) => {
        basis.refused = precondition.answered(...answer);
        if (basis.refused) onRefused?.();
      },
    };
    return basis;
  };

  /** What the form holds with these values in its controls, over the record they are made against. */
  const heldOf = (entered: EnteredValues, against: StoredRecord) =>
    enteredRecord(schema, shownFields(schema, fields, entered, roots, spec.groups, against), entered, {}, roots, against);
  /** What a write sends of a form holding `held`. */
  const boundOver = (write: FormWriteSpec, held: Record<string, unknown>) => boundRecord(write, extendRoots(roots, { values: held }, { values: schema }), say);

  // The writes of `autosave`, made once per session from the record the form starts from.
  if (spec.autosave && !session.autosave) {
    const autosave = spec.autosave;
    const starting = boundRecord(autosave, writeRoots, say);
    if (starting.ok) bindWrite(autosave, starting.record);
    const writing: AutosaveHost = {
      changed: () => forms.notify(spec.id),
      readSince: () => (precondition.awaitsRead ? undefined : session.readAgain),
      settled: () => {
        if (session.answers.autosave?.ok === false) session.answers = { ...session.answers, autosave: undefined };
      },
      send: async (first, take) => {
        const at = env.current();
        // Held behind writes it conflicts with, the write takes the newest record when it starts.
        const basis = guarded();
        const outcome = await runner.send({ mutation: autosave.mutation, onSuccess: [], result: autosave.result }, first, at, take, basis);
        // A form taken off the page meanwhile draws nothing of it; what the write invalidates still reads again.
        const current = forms.find(spec.id);
        if (current) current.answers = { ...current.answers, autosave: outcome };
        if (!outcome.ok && outcome.error.status === 400) refusing.current("autosave", autosave, outcome.body);
        return outcome.ok ? "acknowledged" : basis.refused ? "refused" : "failed";
      },
    };
    // The stored record is what was saved: a value the page's address gives over it is not.
    const stored = spec.parameters && start !== undefined ? boundOver(autosave, heldOf(entry.asStored(start), taken.basis)) : starting;
    const baseline = stored.ok ? stored.record : null;
    session.autosave = new AutosaveWrites(autosave.mutation.schema, baseline, autosave.debounce, writing, starting.ok ? starting.record : (baseline ?? {}));
  }
  const autosave = session.autosave;

  // What `form` reads: the record, once it settles — typed text after the typing pause.
  const settle = () => forms.settle(spec.id, schema, address.settled());
  const following = useRef(false);
  const address = useFormAddress(
    spec,
    entry,
    roots,
    (followed) => {
      following.current = true;
      setSaved({ ...(forms.session(spec.id).saved as EnteredValues), ...followed });
    },
    settle,
  );
  const settles = useRef(settle);
  settles.current = () => {
    address.write();
    settle();
  };
  const settling = useMemo(() => new Settling(() => settles.current()), []);
  useEffect(() => {
    const unplace = forms.place(spec.id);
    settle();
    return () => {
      settling.cancel();
      unplace();
    };
  }, []);
  useEffect(() => {
    if (spec.parameters) forms.startsAt(spec.id, address.starting);
  }, [address.starting]);

  // A change here is every placement's, settled and offered to `autosave`; one another placement made is followed, and is that placement's.
  const valuesKey = JSON.stringify(values);
  const changedBy = useRef<ChangeKind | undefined>(undefined);
  const movedByRead = useRef(false);
  const drawn = useRef(false);
  // Before a read this draw also brings moves what the values are made against.
  useLayoutEffect(() => {
    const followed = changedBy.current === undefined && movedByRead.current;
    const how = changedBy.current ?? "choice";
    changedBy.current = undefined;
    movedByRead.current = false;
    if (!drawn.current) {
      drawn.current = true;
      return;
    }
    const edited = forms.session(spec.id).values;
    if (edited !== undefined && edited.from !== self && JSON.stringify(edited.held) === valuesKey) return;
    forms.edit(spec.id, values, self);
    // A value taken from the address is settled as it is; what is typed beside it still waits.
    if (following.current) settle();
    else settling.change(how);
    following.current = false;
    // What a read moved, `autosave` was told of as it was read.
    if (followed) return;
    const current = precondition.taken === taken;
    const overwrites = current ? precondition.pauses(controls) : precondition.refused;
    if (spec.autosave) {
      const at = rootsNow();
      const bound = boundRecord(spec.autosave, at, say);
      const { autosave } = forms.session(spec.id);
      // A record whose input cannot be read is not sent.
      if (!bound.ok) return autosave?.unreadable();
      bindWrite(spec.autosave, bound.record, { taken: current ? precondition.taken : taken, controls, held: at.values as Record<string, unknown> });
      if (session.readAgain) session.readAgain.overwrites = overwrites;
      autosave?.change(bound.record, how, overwrites);
    }
  }, [valuesKey]);
  useEffect(
    () =>
      forms.subscribe(spec.id, () => {
        const edited = forms.session(spec.id).values;
        if (edited !== undefined && edited.from !== self && JSON.stringify(edited.held) !== JSON.stringify(latest.current.entry.values)) entry.adopt(edited.held as EnteredValues);
      }),
    [],
  );
  // The form as last drawn, for what is answered after the draw that asked.
  const latest = useRef({ entry, startedFrom });
  latest.current = { entry, startedFrom };

  // A read again of the record moves the basis to it: every field the viewer has not changed since takes what was read, and typed values are kept.
  // Drawn at once, before another event: the values and what they are made against never part.
  const rereadKey = JSON.stringify(reread?.record);
  const rebased = useRef({ answer: basis.answer, key: JSON.stringify(basis.initial) });
  useLayoutEffect(() => {
    const last = rebased.current;
    if (reread === undefined || (reread.answer === last.answer && rereadKey === last.key)) return;
    rebased.current = { answer: reread.answer, key: rereadKey };
    const shownOver = entry.asStored(reread.record);
    const read = over(reread, shownOver);
    const { before, first } = precondition.reread(controls, read);
    // A field left alone goes on holding what the address says of it, which is a change of the record read as it was of the one before.
    const { values: next, saved: settled } = rereadValues(fields, { before: before.controls, now: controls, start: before.record, read }, values, saved, shownOver, entry.restarted(reread.record));
    // Instants under a preset's name differ where the values look the same.
    const moved = JSON.stringify(next) !== valuesKey;
    const { refused } = precondition;
    const nextControls = heldControls(schema, fields, next, roots);
    const overwrites = precondition.pauses(nextControls);
    const { taken: now } = precondition;
    const held = heldOf(next, now.basis);
    if (spec.autosave && session.autosave && first) {
      const { autosave } = session;
      const baseline = boundOver(spec.autosave, heldOf(shownOver, read));
      const holds = boundOver(spec.autosave, held);
      // Whether what differs from what was read is what the page's address says, and nothing else: a read sends none of it.
      const spoken = properties.filter((property) => address.speaksOf(property));
      const unspoken = spoken.length > 0 ? boundOver(spec.autosave, heldOf({ ...next, ...Object.fromEntries(spoken.map((property) => [property, shownOver[property]])) }, now.basis)) : undefined;
      const addressed = unspoken?.ok === true && baseline.ok && equal(unspoken.record, baseline.record);
      if (holds.ok) bindWrite(spec.autosave, holds.record, { taken: now, controls: nextControls, held });
      session.readAgain = { read: baseline.ok ? baseline.record : null, overwrites };
      // What a write stored elsewhere is not read here: only what the read moved is told.
      const own = source.path !== undefined && holds.ok && writtenPath(spec.autosave.mutation, holds.record, roots) === source.path;
      if (!holds.ok) autosave.unreadable(true);
      else if (refused || moved || (own && rereadKey !== last.key)) autosave.reread(session.readAgain, holds.record, addressed);
    }
    setStart(reread);
    setSaved(settled);
    if (!moved) {
      // A value its control shows no change of is read by `form` all the same.
      if (!settling.waiting) forms.settle(spec.id, schema, address.settled(now.basis));
      return;
    }
    movedByRead.current = true;
    forms.edit(spec.id, next, self);
    entry.adopt(next);
  }, [reread?.answer, rereadKey]);

  // A hidden page sends what waits to be saved.
  useEffect(() => {
    if (!autosave) return;
    const onHide = () => document.visibilityState === "hidden" && autosave.hidden();
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [autosave]);

  const change = (property: string, value: unknown, how: ChangeKind, within?: string[]) => {
    changedBy.current = how;
    address.changed(property);
    entry.change(property, value, how, within);
    // Choosing what is held already changes no value, but may be what the address does not say yet.
    if (spec.parameters && JSON.stringify(value) === JSON.stringify(values[property])) settling.change(how);
    setRefused(false);
    setIssues({});
    if (spec.clearAnswerOn.includes(property) && Object.keys(session.answers).length > 0) {
      // A refusal stays drawn for as long as it holds the writes.
      const stays = ([, answer]: [string, Outcome | undefined]) => precondition.refused && answer !== undefined && !answer.ok && answer.error.status === 412;
      session.answers = Object.fromEntries(Object.entries(session.answers).filter(stays));
      forms.notify(spec.id);
    }
  };
  const commit = (from?: "elsewhere") => {
    settling.now();
    forms.session(spec.id).autosave?.commit();
    enter.committed(from);
  };

  /** Whether what the controls hold is unsaved: a record editor's or a submit form's values other than the saved ones; an autosave form's writes not acknowledged, or input that makes no value. A form with no write never is. */
  const unsavedOver = (saved: EnteredValues, held: Pick<typeof entry, "values" | "controls">): boolean => {
    if (autosave) return autosave.unsaved || holdsUnread(formSource.entering, precondition.taken.basis.controls, held.controls);
    return (written !== null || spec.onSubmit !== null) && !sameValues(fields, held.values, saved);
  };
  const dirty = unsavedOver(saved, entry);
  const held = useRef<() => void>(undefined);
  /** Stop holding the input as unsaved: it was saved, or dropped. */
  const release = () => {
    if (!held.current) return;
    held.current();
    held.current = undefined;
    onGuard(undefined);
  };
  const asks = spec.unsaved === "confirm";
  useEffect(() => {
    if (!asks || !dirty) return release();
    if (held.current) return;
    // Shown while the application stays on the path the form is drawn on; leaving drops what waits to be saved.
    const guard: UnsavedGuard = {
      shows: (to) => to.path === store.snapshot().location.path,
      discard: () => {
        forms.find(spec.id)?.autosave?.discard();
        release();
      },
    };
    held.current = store.guard(guard);
    onGuard(guard);
  }, [asks, dirty]);
  useEffect(
    () => () => {
      release();
      opened?.busy(false);
    },
    [],
  );

  /** What each write's input model refuses of the record its inputs bind now. */
  const judged: Partial<Record<FormWriteName, PlacedFindings>> = {};
  for (const [name, write] of writes) {
    const bound = boundRecord(write, writeRoots, say);
    judged[name] = bound.ok ? placedFindings(validate(write.mutation.schema, bound.record), write.inputs, shown, say) : { byField: {}, other: [bound.error.message ?? ""] };
  }

  /** Put a 400's issues on the fields their inputs name, and the rest in the write's answer region. */
  function refuseFor(name: FormWriteName, write: FormWriteSpec, body: unknown) {
    const placed = placedIssues(body, write.inputs, shown, say);
    entry.refuse(placed.byField, []);
    setIssues((current) => ({ ...current, [name]: placed.other }));
  }
  refusing.current = refuseFor;

  const busy = (submitting: boolean) => {
    const current = forms.find(spec.id);
    if (current) current.submitting = submitting;
    forms.notify(spec.id);
    opened?.busy(submitting);
  };

  /** What follows a submit write that succeeded: its result is drawn, `afterSubmit` applies, then the effects run over `values` and `result`. */
  const submitted = (result: Record<string, unknown> | undefined, answer: JsonSchema | undefined, savedRecord?: Record<string, unknown>) => {
    // The roots where the form is placed stay in scope beside its own.
    const roots = extendRoots(placed, { values: sentValues.current, result }, { values: schema, result: answer });
    // Closing is the surface's: a page of its own stays, saved.
    if (spec.afterSubmit === "close" && opened) {
      release();
      opened.close();
    } else if (spec.afterSubmit === "again") {
      release();
      const { entry, startedFrom } = latest.current;
      const next = entry.restarted(savedRecord);
      precondition.restarted(savedRecord === undefined ? over(startedFrom ?? { record: {} }) : over({ record: savedRecord, etag: precondition.taken.basis.validator }));
      setSaved(next);
      entry.reset(next);
    } else {
      // What was typed or read since the press stays, and is unsaved where it was typed.
      const held = latest.current.entry;
      const next = savedValues(fields, { base: precondition.taken.basis.controls, now: held.controls }, held.values, values);
      if (!unsavedOver(next, held)) release();
      setSaved(next);
      held.clearFindings();
    }
    runner.run(spec.onSuccess, roots, env.current());
  };

  /** What follows a submit write that was sent and did not succeed: the effects run over `values` and `error`. */
  const failedWrite = (error: RequestError | ErrorSpec) => runner.run(spec.onFailure, extendRoots(placed, { values: sentValues.current, error }, { values: schema, error: REQUEST_ERROR_SCHEMA }), env.current());

  const sendSubmit = async (write: SubmitSpec, input: Record<string, unknown>) => {
    busy(true);
    // A submit waits for what `autosave` has to save, and is not sent when that fails.
    if (autosave && !(await autosave.flush())) return busy(false);
    const outcome = await runner.send({ mutation: write.mutation, onSuccess: spec.onSuccess, result: write.result }, input, env.current(), undefined, guarded(() => forms.find(spec.id)?.autosave?.refused()));
    busy(false);
    const current = forms.find(spec.id);
    if (current) current.answers = { ...current.answers, submit: outcome };
    forms.notify(spec.id);
    if (!outcome.ok) {
      if (outcome.error.status === 400) refuseFor("submit", write, outcome.body);
      failedWrite(outcome.error);
      return;
    }
    submitted(outcome.result, write.mutation.answer);
  };

  const submitWrite = (write: SubmitSpec) => {
    setPressed(true);
    const checked = entry.check();
    const at = rootsNow();
    const bound = boundRecord(write, at, say);
    // Refused in the page: the findings go on the fields, and nothing is sent.
    if (!checked.ok || !bound.ok || validate(write.mutation.schema, bound.record).length > 0) return setRefused(true);
    const input = bound.record;
    sentValues.current = at.values as Record<string, unknown>;
    bindWrite(write, input, { taken, controls, held: sentValues.current });
    setRefused(false);
    const current = forms.session(spec.id);
    if (current.answers.submit !== undefined) {
      current.answers = { ...current.answers, submit: undefined };
      forms.notify(spec.id);
    }
    if (write.confirm !== undefined) return setConfirming(true);
    void sendSubmit(write, input);
  };

  const submitRecord = async () => {
    if (written === null) return;
    setFailure(undefined);
    // The record is held to the whole model, so a property the form does not
    // show counts with the value the record holds.
    const kept: Record<string, unknown> = {};
    if (start) {
      for (const name of Object.keys(schema.properties ?? {})) {
        if (start[name] !== null && start[name] !== undefined) kept[name] = start[name];
      }
    }
    // A hidden field's value is neither sent nor checked; the record is still
    // held to the model, so a property it requires blocks the submission.
    for (const field of fields) if (!shown.includes(field)) delete kept[field.property];
    const checked = entry.check(kept);
    if (!checked.ok || !target || !base?.ok) return setRefused(true);
    sentValues.current = entry.recordNow();
    setRefused(false);
    // An edit sends what changed, over the properties the form shows.
    const sending = shown.map((field) => field.property);
    const body = editing ? editPatch(entry.entering(), taken.basis, checked.controls, checked.record) : checked.record;
    const write: BoundWrite = { taken, properties: sending, controls, held: checked.record, ...(editing ? { patch: body, saves: true } : {}) };
    const address = editing && target.recordPath !== undefined ? target.recordPath : base.address;
    const path = changeKey(address);
    busy(true);
    /** What the write came to: a 400's refusal, a failure, or the answer and whether it was JSON. */
    type Answer = { refusal: unknown } | { failure: ErrorSpec } | { answered: unknown; json: boolean };
    // Sent in the application's write order: an edit names its record; a create names nothing, so creates go at once.
    const made = await runner.order
      .submit({ method: target.method, target: address, invalidates: [], also: [base.address] }, async (): Promise<Sent<Answer>> => {
        let status: number | undefined;
        const ifMatch = precondition.validatorOf(target.method, path, write);
        try {
          const response = await host
            .fetch(target.url, { method: target.method, headers: { "content-type": editing ? "application/merge-patch+json" : "application/json", ...(ifMatch === undefined ? {} : { "if-match": ifMatch }) }, body: JSON.stringify(body) })
            .catch((error) => {
              throw networkError(error);
            });
          status = response.status;
          if (response.status === 400) return { status, value: { refusal: await response.json() } };
          if (response.status === 412) {
            precondition.settled(target.method, path, write, { status });
            // The record changed since it was read: read it again for its validator, and keep what was typed.
            const refusal = await responseError(response);
            await host.fetch(target.url, { headers: { accept: "application/json" } }).catch((error) => {
              throw networkError(error);
            });
            throw refusal;
          }
          if (!response.ok) throw await responseError(response);
          // A record the write answered with is drawn from that answer wherever it is shown.
          const json = response.headers.get("content-type")?.includes("json") === true;
          const answered = json ? await response.json() : undefined;
          precondition.settled(target.method, path, write, { status, etag: response.headers.get("etag") }, () => (editing && isRecord(answered) ? answered : undefined));
          return { status, value: { answered, json } };
        } catch (error) {
          return { status, value: { failure: errorSpec(error, "ERR_UI_REQUEST_FAILED") } };
        }
      })
      .finally(() => busy(false));
    const answer: Answer = made.sent ? made.value : { failure: notSentSpec(say) };
    if ("refusal" in answer) {
      const { byField, other } = refusalOf(answer.refusal, shown, say);
      entry.refuse(byField, other);
      setRefused(true);
      failedWrite(requestErrorOf(400, answer.refusal, say));
      return;
    }
    if ("failure" in answer) {
      setFailure(answer.failure);
      failedWrite(answer.failure);
      return;
    }
    const { answered, json: answeredJson } = answer;
    // The stored record a write answers with is held to the collection's model; one it refuses is a failure, and nothing follows.
    if (answeredJson) {
      const findings = isRecord(answered) ? validate(written.answer, answered, [], { formats: false }) : [];
      const refusal = !isRecord(answered) ? say("answerNotObject") : findings.length > 0 ? say("answerNotModel", { detail: findingText(findings[0], say) }) : undefined;
      if (refusal !== undefined) {
        const invalid = { type: "error" as const, code: "ERR_UI_RESPONSE_INVALID", message: refusal };
        setFailure(invalid);
        failedWrite(invalid);
        return;
      }
    } else if (spec.onSuccess.some((effect) => effectReads(effect, "result"))) {
      const invalid = { type: "error" as const, code: "ERR_UI_RESPONSE_INVALID", message: say("answerNotJson") };
      setFailure(invalid);
      failedWrite(invalid);
      return;
    }
    const stored = isRecord(answered) ? answered : undefined;
    if (stored) store.written(base.address, stored);
    let savedRecord: Record<string, unknown> | undefined;
    if (editing && target.recordPath !== undefined) {
      savedRecord = stored ?? precondition.taken.basis.record;
      setStart({ record: savedRecord });
    }
    submitted(stored ?? savedRecord, spec.record?.answer, savedRecord);
  };

  const onSubmit = spec.onSubmit;
  // A parsed-text field's typed text is read before the record is checked and sent.
  const send = useParsedSubmit(shown, values, () => (onSubmit ? submitWrite(onSubmit) : void submitRecord()));

  const submit = () => {
    // A submission the enablement refuses is not taken, whatever sent it: the button, Enter in a field.
    if (onSubmit !== null && failingRule(onSubmit.enabled, writeRoots) !== undefined) return;
    // One submission at a time: a press while one is pending is not taken.
    if (forms.find(spec.id)?.submitting) return;
    send();
  };
  // Enter in a box submits the form's one submit action; a form with none, or one that saves by itself, only commits.
  const enter = useEnterSubmit(() => {
    if (submits && !spec.autosave) submit();
  });

  const submitting = session.submitting || autosave?.state === "submitting";
  const failed = refused || failure !== undefined || unresolved !== undefined || (session.answers.submit !== undefined && !session.answers.submit.ok) || autosave?.state === "error";
  const state = submitting ? "submitting" : failed ? "error" : "idle";

  // A field shows what the model refuses first, then what each write refuses, each wording once;
  // a refused parsed text is its field's one finding, the value it stands for not read yet.
  const errors: Record<string, string> = {};
  const unreadParsed = (field: Field) => field.type === "parsedText" && (values[field.property] as ParsedEntry).phase === "refused";
  for (const place of placeKeys(shown, [], values)) {
    const field = shown.find((each) => placeKey([each.property]) === place);
    // What the address holds was entered by nobody here, so what is wrong with it is said at once.
    const messages = [entry.errors[place] ?? (address.speaksOf(place.split("/")[0]!) ? entry.findings[place] : undefined)];
    // A union's `anyOf` says nothing the findings nested in its chosen variant have not.
    const explained = Object.keys(entry.findings).some((each) => each.startsWith(`${place}/`)) ? say("anyOf") : undefined;
    if (entry.touched(place) && !(field && unreadParsed(field))) for (const [name] of writes) messages.push(...(judged[name]?.byField[place] ?? []).filter((message) => message !== explained));
    const distinct = [...new Set(messages.filter((message): message is string => message !== undefined))];
    if (distinct.length > 0) errors[place] = distinct.join(" ");
  }
  // What a write refuses that no field shows is drawn in its answer region, once the form has been edited or pressed.
  const edited = pressed || shown.some((field) => entry.touched(placeKey([field.property])));

  const region = (name: FormWriteName, write: FormWriteSpec): ReactNode => {
    const answer = session.answers[name];
    const other = [...(edited ? (judged[name]?.other ?? []) : []), ...(issues[name] ?? [])];
    const awaited = name === "autosave" && autosave?.state === "submitting";
    return (
      <div key={name} aria-busy={awaited ? true : undefined}>
        {other.length > 0 && (
          <div data-telo-part="form-error" role="alert">
            {other.join(" ")}
          </div>
        )}
        {answer?.ok && write.result !== undefined && (
          <div data-telo-part="mutation-result">
            <RootsContext.Provider value={ownRoots(roots, { result: answer.result, input: answer.input, values: entry.record }, { values: schema, result: write.mutation.answer, input: write.mutation.schema })}>
              <Node node={write.result} />
            </RootsContext.Provider>
          </div>
        )}
        {answer !== undefined && !answer.ok && (
          <div data-telo-part="mutation-failure">
            <RootsContext.Provider value={ownRoots(roots, { error: answer.error, input: answer.input, values: entry.record }, { values: schema, error: REQUEST_ERROR_SCHEMA, input: write.mutation.schema })}>
              <Node node={write.failure} />
            </RootsContext.Provider>
          </div>
        )}
        {name === "autosave" && autosave?.state === "error" && (
          <button data-telo-part="retry" data-size={step} type="button" onClick={() => autosave.retry()}>
            {say("retry")}
          </button>
        )}
        {awaited && <span data-telo-part="saving">{say("saving")}</span>}
      </div>
    );
  };

  const submits = written !== null || onSubmit !== null;
  const { parameters } = spec;
  const resets = parameters != null && !submits && spec.autosave === null && holdsParameters(parameters, search);
  // The button goes with what it took out, so the first field takes the focus it held.
  const focuses = useRef(false);
  useEffect(() => {
    if (resets || !focuses.current) return;
    focuses.current = false;
    anchorOf(node)?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }, [resets]);
  const reset = () => {
    focuses.current = true;
    address.reset();
  };
  return (
    <form
      ref={anchorRef(node)}
      data-telo-part="form"
      data-size={step}
      autoComplete={holdsAutofill(spec.fields) ? undefined : "off"}
      data-state={state}
      data-dirty={dirty ? "true" : undefined}
      data-parameters={parameters ? "true" : undefined}
      data-fill={fillAttribute(node)}
      data-style={styleAttribute(node.style)}
      noValidate
      onKeyDownCapture={enter.onKeyDownCapture}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        submit();
      }}
    >
      {unresolved && <ErrorNode error={unresolved} />}
      <Fields id={id} schema={schema} fields={shown} groups={spec.groups} values={values} roots={entry.roots} over={entry.over} errors={errors} ignored={address.ignored} onChange={change} onCommit={commit} />
      {resets && (
        <button data-telo-part="form-reset" data-size={step} type="button" onClick={reset}>
          {say("reset")}
        </button>
      )}
      {entry.formError && (
        <div data-telo-part="form-error" role="alert">
          {entry.formError}
        </div>
      )}
      {spec.autosave && region("autosave", spec.autosave)}
      {(submits || opened) && (
        <div data-telo-part="form-actions">
          {opened && (
            <button data-telo-part="cancel" data-size={step} type="button" disabled={submitting} onClick={opened.close}>
              {say("cancel")}
            </button>
          )}
          {submits && <SubmitButton submit={onSubmit} roots={writeRoots} disabled={session.submitting} />}
        </div>
      )}
      {onSubmit && region("submit", onSubmit)}
      {/* A record save's failure, where a mutation form draws its own. */}
      {!unresolved && failure && <ErrorNode error={failure} />}
      {confirming && onSubmit && (
        <Confirmation
          title={text(onSubmit.confirm!, undefined, writeRoots)}
          confirm={text(onSubmit.label, undefined, writeRoots)}
          danger={false}
          busy={session.submitting}
          onConfirm={() => {
            setConfirming(false);
            const at = rootsNow();
            const bound = boundRecord(onSubmit, at, say);
            sentValues.current = at.values as Record<string, unknown>;
            if (!bound.ok) return;
            bindWrite(onSubmit, bound.record, { taken, controls, held: sentValues.current });
            void sendSubmit(onSubmit, bound.record);
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </form>
  );
}

/**
 * A form's submit button, a place of its own: it evaluates the write's
 * `enabled` rules over the form's roots, so a tick that changes one redraws
 * this button alone, never the form or its fields.
 */
function SubmitButton({ submit, roots, disabled }: { submit: SubmitSpec | null; roots: Roots; disabled: boolean }) {
  const step = useStep();
  const say = useSay();
  const text = useText();
  // The rules, the label and the reason are this button's: it draws them.
  useClockOutcomes(submit === null ? [] : clockBindings([submit.enabled, submit.label]), roots);
  const disabledBy = submit === null ? undefined : failingRule(submit.enabled, roots);
  const reason = disabledBy === undefined ? null : text(disabledBy.message, undefined, roots);
  return (
    <Reasoned reason={reason}>
      <button data-telo-part="submit" data-size={step} type="submit" disabled={disabled} {...unavailable(reason)}>
        {submit ? text(submit.label, undefined, roots) : say("save")}
      </button>
    </Reasoned>
  );
}
