import { controlsStanding, controlsStored, controlsTaken, heldOrEntered, leftOut, storedInside, unchangedFrom, type Entering, type StoredRecord } from "./edit-record.js";
import { differs, isRecord, patched, withMembers } from "./merge-patch.js";
import type { WriteBasis } from "./mutation-call.js";
import type { ReadAnswer } from "./query-reads.js";
import { conditional, strongEtag } from "./validators.js";

type Record_ = Record<string, unknown>;

/** A write of the form refused with a 412, until a save is stored or nothing would be overwritten. */
interface Refused {
  /** The server's value each input was made against before the refusal; for a field changed since, the one it was changed over. */
  readonly against: Record_;
  /** Whether the record was read since. */
  readonly read: boolean;
}

/**
 * What a form's input is made against, and the validator its write carries:
 * per property, the server's value the input was made against, what its
 * control held when the form took it and what the form holds of it while
 * nothing changes.
 */
export interface FormBasis extends StoredRecord {
  /** The strong `ETag` of the read or write the record came from; none when it had none. */
  readonly validator?: string;
  readonly refused?: Refused;
}

/** A record a form starts from or moves to, as one answer of its query held it. */
export interface FormRead extends StoredRecord {
  /** The answer's strong `ETag`; none when it had none. */
  etag?: string;
  /** The answer it was read from, which tells one read from another; none for a form not starting from a query. */
  answer?: ReadAnswer;
}

const basisOf = ({ record, controls, entered, etag }: FormRead): FormBasis => ({ record, controls, entered, validator: etag });

/** A stored record with one property as another holds it. */
const withProperty = (stored: StoredRecord, name: string, from: StoredRecord): StoredRecord => ({
  record: withMembers(stored.record, [name], from.record),
  controls: withMembers(stored.controls, [name], from.controls),
  entered: withMembers(stored.entered, [name], from.entered),
});

/** The record read, but each changed field the read conflicts with as it was: the server's value is neither the one the input was made against nor the one held. */
function moved(entering: Entering, at: StoredRecord, controls: Record_, read: StoredRecord): { stored: StoredRecord; conflicts: boolean } {
  let stored: StoredRecord = { record: read.record, controls: read.controls, entered: read.entered };
  let conflicts = false;
  for (const [name, nested] of entering.fields) {
    if (nested !== null && isRecord(controls[name])) {
      const inner = moved(nested, storedInside(at, name), controls[name], storedInside(read, name));
      if (!inner.conflicts) continue;
      stored = withProperty(stored, name, { record: { [name]: inner.stored.record }, controls: { [name]: inner.stored.controls }, entered: { [name]: inner.stored.entered } });
    } else {
      const conflict = differs(at.controls[name], controls[name]) && differs(at.record[name], read.record[name]) && differs(controls[name], read.controls[name]);
      if (!conflict) continue;
      stored = withProperty(stored, name, at);
    }
    conflicts = true;
  }
  return { stored, conflicts };
}

/**
 * The basis once the record is read again, `controls` being what the form's
 * controls hold. Every field left alone moves to the value read, and so does
 * a changed one the read does not conflict with. The validator moves unless a
 * field conflicts; then it stays, and the server refuses the write. After a
 * refusal the viewer's changes are accepted over what is read, so nothing
 * conflicts. A read with the same `ETag`, or with none on either side, is
 * taken as it is. Input that makes no value counts as a change. Nothing here
 * knows what caused the read. Held to `conformance/merge-patch.json`.
 */
export function rereadBasis(entering: Entering, basis: FormBasis, controls: Record_, read: FormRead): FormBasis {
  if (basis.refused !== undefined) {
    const against = unchangedFrom(entering, basis.controls, controls, read.record, basis.refused.against, differs);
    return { ...basisOf(read), refused: { against, read: true } };
  }
  if (basis.validator === undefined || read.etag === undefined || read.etag === basis.validator) {
    return basisOf({ ...read, controls: controlsTaken(entering, basis.controls, controls, read.controls) });
  }
  const { stored, conflicts } = moved(entering, basis, controls, read);
  return conflicts ? { ...stored, validator: basis.validator } : basisOf(read);
}

/** `sent` with each member `patch` names as `answered` holds it: the server's own form of what was sent. */
function asAnswered(sent: Record_, patch: Record_, answered: Record_): Record_ {
  const names = Object.keys(patch);
  const taken = names.map((name) => {
    const [change, held, stored] = [patch[name], sent[name], answered[name]];
    return [name, isRecord(change) && isRecord(held) && isRecord(stored) ? asAnswered(held, change, stored) : stored];
  });
  return withMembers(sent, names, Object.fromEntries(taken));
}

/** The fields a save would overwrite a change with since the form was refused: each changed one, until the record is read, then each whose value on the server is no longer the one it was changed over. */
function overwritten(entering: Entering, refused: Refused, at: StoredRecord, controls: Record_): string[] {
  return [...entering.fields].flatMap(([name, nested]) => {
    if (nested !== null && isRecord(controls[name])) {
      const against = refused.against[name];
      return overwritten(nested, { ...refused, against: isRecord(against) ? against : {} }, storedInside(at, name), controls[name]).length > 0 ? [name] : [];
    }
    return differs(at.controls[name], controls[name]) && (!refused.read || differs(refused.against[name], at.record[name])) ? [name] : [];
  });
}

/** The query a form starts from, asked for what it holds now rather than for what was last drawn. */
export interface FormSource {
  /** The app-relative path it reads, its query left out; none for a form not starting from one. */
  path?: string;
  /** What the form's fields enter. */
  entering: Entering;
  /** What the form's controls hold now. */
  controls(): Record_;
  /** Its newest answer. */
  latest(): ReadAnswer | undefined;
  /** The record the form would start from over an answer's data; none where that cannot be read. */
  startOf(data: Record_): StoredRecord | undefined;
  /** Whether a write's answer is a record the query's model holds. */
  models(answer: Record_): boolean;
}

/** One answer of a form's own writes, in order: what it made of the basis. */
interface Mark {
  apply?: (basis: FormBasis) => FormBasis;
  next?: Mark;
}

/** The basis a form held at one moment; what the form's own writes were answered since follows from it. */
export interface TakenBasis {
  readonly basis: FormBasis;
  readonly mark: Mark;
}

/** A write as its record was bound: from which properties, what the controls and the form held, and the basis they were entered against. */
export interface BoundWrite {
  taken: TakenBasis;
  properties: readonly string[];
  controls: Record_;
  held: Record_;
  /** The merge patch sent; none for a write sending each property whole. */
  patch?: Record_;
  /** A record editor's own save, which stores the record wherever the form's query reads it from. */
  saves?: true;
  /** The answer the write's inputs read besides the form's values, and which of its members. */
  reads?: { answer: ReadAnswer; members: ReadonlySet<string> | "all" };
}

/** Whether a write would overwrite a change `read` brings to what it sends: a field left alone that differs, or a changed one the viewer has not accepted a refusal of. */
function overwrites(entering: Entering, basis: FormBasis, write: Pick<BoundWrite, "properties" | "controls" | "held" | "patch">, read: StoredRecord): boolean {
  const names = write.patch === undefined ? write.properties : Object.keys(write.patch);
  return names.some((name) => {
    const nested = entering.fields.get(name) ?? null;
    const held = write.held[name];
    const patch = write.patch?.[name];
    if (nested !== null && isRecord(held) && (write.patch === undefined || isRecord(patch))) {
      const controls = write.controls[name];
      const inside = { properties: [...nested.fields.keys()], controls: isRecord(controls) ? controls : {}, held, ...(isRecord(patch) ? { patch } : {}) };
      return overwrites(nested, { ...basis, ...storedInside(basis, name) }, inside, storedInside(read, name));
    }
    if (!differs(basis.record[name], read.record[name]) || !differs(held, read.record[name])) return false;
    if (!differs(basis.controls[name], write.controls[name])) return true;
    return basis.refused === undefined && differs(write.controls[name], read.controls[name]);
  });
}

/** Whether what a write's inputs read of an answer besides the form's values is another in the newest one. */
function readsMoved({ reads }: BoundWrite, latest: ReadAnswer): boolean {
  if (reads === undefined || reads.answer === latest) return false;
  if (reads.members === "all") return differs(reads.answer.data, latest.data);
  return [...reads.members].some((member) => differs(reads.answer.data[member], latest.data[member]));
}

/**
 * The precondition of one form's writes, shared by its placements. A write is
 * judged as its request starts: from the basis it was bound against, through
 * the answers the form's own writes got since, to the newest answer of the
 * form's query — so what was drawn meanwhile neither refuses it nor lets it
 * overwrite a change.
 */
export class FormPrecondition implements WriteBasis {
  private current: TakenBasis;
  private mark: Mark = {};
  /** The newest read when the form's last own write was answered: it is older than that answer, so no write is judged by it. */
  private outlived?: ReadAnswer;
  private lastRead: { read: FormRead; before: FormBasis };
  private readonly bound = new WeakMap<Record_, BoundWrite>();

  constructor(
    start: FormRead,
    /** Replaced at each draw of a placement. */
    public source: FormSource,
  ) {
    this.current = { basis: basisOf(start), mark: this.mark };
    this.lastRead = { read: start, before: this.current.basis };
  }

  get taken(): TakenBasis {
    return this.current;
  }

  /** Whether a write of the form was refused and neither a save nor a read with nothing left to overwrite has ended it. */
  get refused(): boolean {
    return this.current.basis.refused !== undefined;
  }

  /** Whether the form was refused and its record has not been read since. */
  get awaitsRead(): boolean {
    return this.current.basis.refused?.read === false;
  }

  /** The record was read again while the form's controls held `controls`: move the basis, and answer the one before it. A read another placement already took moves nothing. */
  reread(controls: Record_, read: FormRead): { before: FormBasis; first: boolean } {
    const last = this.lastRead;
    if (last.read.answer === read.answer && JSON.stringify(last.read.record) === JSON.stringify(read.record)) return { before: last.before, first: false };
    const before = this.current.basis;
    this.current = { basis: rereadBasis(this.source.entering, before, controls, read), mark: this.mark };
    this.lastRead = { read, before };
    return { before, first: true };
  }

  /** The changed fields a save of `controls` would overwrite a change with, since the form was refused one; none where it was not. */
  overwritten(controls: Record_): string[] {
    const { basis } = this.current;
    return basis.refused === undefined ? [] : overwritten(this.source.entering, basis.refused, basis, controls);
  }

  /** Whether saving `controls` would overwrite a change the form was refused for, as it does until the record is read. A refusal with nothing left to overwrite is over. */
  pauses(controls: Record_): boolean {
    const { basis, mark } = this.current;
    if (basis.refused === undefined) return false;
    if (!basis.refused.read || this.overwritten(controls).length > 0) return true;
    this.current = { basis: { ...basis, refused: undefined }, mark };
    return false;
  }

  /** The form returned to the values it starts from, as `read` has them. */
  restarted(read: FormRead): void {
    this.answer(() => basisOf(read));
  }

  /** Remember what a record sent to a mutation was bound from, until it is sent. */
  bind(record: Record_, write: BoundWrite): void {
    this.bound.set(record, write);
  }

  ifMatch(method: string, path: string | undefined, record: Record_): string | undefined {
    const write = this.bound.get(record);
    return write === undefined ? undefined : this.validatorOf(method, path, write);
  }

  answered(method: string, path: string | undefined, record: Record_, answer: { status: number | undefined; etag?: string | null; result?: Record_ }): boolean {
    const write = this.bound.get(record);
    if (write === undefined) return false;
    const { result } = answer;
    const stored = result !== undefined && this.own(method, path) && this.source.models(result) ? this.source.startOf(result)?.record : undefined;
    // A mutation's answer may leave properties out: what was sent stands for those.
    return this.settled(method, path, write, answer, (sent) => (stored === undefined ? undefined : { ...sent, ...stored }));
  }

  /** The `If-Match` of a write starting now; none for a write to another path than the form's query reads, or with no validator. */
  validatorOf(method: string, path: string | undefined, write: BoundWrite): string | undefined {
    if (!conditional(method) || !this.reads(path)) return undefined;
    const basis = this.since(write.taken);
    const latest = this.source.latest();
    if (latest === undefined || latest === this.outlived) return basis.validator;
    if (basis.validator === undefined || latest.etag === undefined || latest.etag === basis.validator) return latest.etag;
    const read = this.source.startOf(latest.data);
    if (read === undefined || readsMoved(write, latest)) return basis.validator;
    return overwrites(this.source.entering, basis, write, read) ? basis.validator : latest.etag;
  }

  /** Take what a write of the form was answered, before the answer is announced; `stored` gives the record it stored, over the one the values sent make. Answers whether the form was refused: a 412 at the path its query reads. */
  settled(method: string, path: string | undefined, write: BoundWrite, answer: { status: number | undefined; etag?: string | null }, stored: (sent: Record_) => Record_ | undefined = () => undefined): boolean {
    const { status } = answer;
    if (status === 412 && conditional(method) && this.reads(path)) {
      this.answer((basis) => ({ ...basis, refused: { against: basis.record, read: false } }));
      return true;
    }
    if (status === undefined || status < 200 || status >= 300) return false;
    // A write that stored another record leaves what was typed as it was: changed.
    if (write.saves !== true && !this.own(method, path)) return false;
    const { properties, controls, held, patch } = write;
    const { entering } = this.source;
    const at = this.since(write.taken).controls;
    const now = this.source.controls();
    const all = heldOrEntered(entering, controls, held);
    this.answer((basis) => {
      const sent = patch === undefined ? withMembers(basis.record, properties, held) : patched(basis.record, patch);
      // What the write left alone, or a read has moved since, stands as it was read.
      const standing = controlsStanding(entering, at, basis.controls, now, controls);
      const taken = controlsStored(entering, at, standing, basis.controls);
      const stands = patch === undefined ? leftOut(entering, controls, held, taken) : taken;
      const entered = unchangedFrom(entering, at, standing, basis.entered, all);
      const answered = stored(sent);
      const next = { record: answered ?? sent, controls: withMembers(basis.controls, properties, stands), entered: withMembers(basis.entered, properties, entered), validator: strongEtag(answer.etag) };
      if (patch === undefined || answered === undefined) return next;
      const read = this.source.startOf(answered);
      if (read === undefined) return next;
      // A change the answer brings to a field the patch did not name, typed in since, is not taken: its save is refused.
      const expected = asAnswered(patched(basis.refused?.against ?? basis.record, patch), patch, read.record);
      const { stored: kept, conflicts } = moved(entering, { ...next, record: expected }, now, read);
      return conflicts ? { ...next, record: kept.record, validator: basis.validator } : next;
    });
    return false;
  }

  /** A basis as the answers the form's own writes got since it was taken leave it. */
  private since({ basis, mark }: TakenBasis): FormBasis {
    let at = basis;
    for (let answered = mark; answered.next !== undefined; answered = answered.next) at = answered.apply!(at);
    return at;
  }

  private reads(path: string | undefined): boolean {
    return path !== undefined && path === this.source.path;
  }

  /** Whether a success answers with the record the form's query reads. */
  private own(method: string, path: string | undefined): boolean {
    return conditional(method) && method.toUpperCase() !== "DELETE" && this.reads(path);
  }

  private answer(apply: (basis: FormBasis) => FormBasis): void {
    const next: Mark = {};
    this.mark.apply = apply;
    this.mark.next = next;
    this.mark = next;
    this.outlived = this.source.latest();
    this.current = { basis: apply(this.current.basis), mark: next };
  }
}
