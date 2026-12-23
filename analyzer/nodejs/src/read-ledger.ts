/**
 * **The read ledger** — what each declaration of one load derived from the
 * others, and the one accessor every derivation records it through.
 *
 * A derivation records its whole PRODUCT, never the annotations it followed:
 * the contract a call is judged by, the schema a configuration is held to, the
 * scope an expression is typed in, the body a templated kind stands for. An
 * annotation added to one of those is therefore in the ledger without anything
 * here knowing it. A pass that only reports findings records nothing: a load
 * with an error is refused, and nothing running holds a warning.
 *
 * One entry per holder, target, place and fact, so the ledger is bounded by the
 * static graph. The value is kept by reference and rendered only when two loads
 * are compared (`load-reads.ts`).
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";

/** What a derivation produced. */
export type ReadFact =
  /** A dispatch target's contract. */
  | "inputType"
  | "outputType"
  /** The schema a declaration's configuration is held to. */
  | "schema"
  /** The shape a declaration computes and registers under its name. */
  | "shape"
  /** The named shapes a declaration names anywhere in it. */
  | "shapes"
  /** The bindings an expression is typed against. */
  | "scope"
  /** What `resources.<name>` reads as. */
  | "reading"
  /** A function's parameters and result. */
  | "signature"
  /** What a templated kind's body stands for, as its consumer instantiates it. */
  | "body";

export interface RecordedRead {
  readonly holder: ResourceManifest;
  /** The declaration read, or its node id; absent where the product is of
   *  whatever the holder references. */
  readonly target?: ResourceManifest | string;
  /** The place in the holder, `""` for the whole of it. */
  readonly place: string;
  readonly fact: ReadFact;
  readonly value: unknown;
  /** Read once, when the holder is created. */
  readonly atCreation?: boolean;
}

/** Where one analysis records. */
export class ReadRecorder {
  private readonly byHolder = new Map<ResourceManifest, Map<ResourceManifest | string | undefined, Map<string, RecordedRead>>>();
  private readonly unreadable = new Set<ResourceManifest>();

  add(read: RecordedRead): void {
    let targets = this.byHolder.get(read.holder);
    if (!targets) this.byHolder.set(read.holder, (targets = new Map()));
    let reads = targets.get(read.target);
    if (!reads) targets.set(read.target, (reads = new Map()));
    const key = `${read.place}\0${read.fact}`;
    const known = reads.get(key);
    if (!known) reads.set(key, read);
    // One derivation has one product, however often it is asked for — but an
    // expression is typed once under each way its referrers type it.
    else if (read.fact === "scope") reads.set(key, { ...read, value: alternatives(known.value, read.value) });
  }

  /** Record that part of `holder` was not derived, so nothing is known of what
   *  it reads there. */
  addUnread(holder: ResourceManifest): void {
    this.unreadable.add(holder);
  }

  *reads(): Iterable<RecordedRead> {
    for (const targets of this.byHolder.values()) for (const reads of targets.values()) yield* reads.values();
  }

  unread(): ReadonlySet<ResourceManifest> {
    return this.unreadable;
  }
}

/** Several values one read took, each once. */
export class ReadAlternatives {
  constructor(readonly values: readonly unknown[]) {}
}

function alternatives(known: unknown, value: unknown): unknown {
  const values = known instanceof ReadAlternatives ? known.values : [known];
  return values.includes(value) ? known : new ReadAlternatives([...values, value]);
}

interface ReadingFrame {
  readonly holder: ResourceManifest;
  readonly place: string;
}

let recorder: ReadRecorder | undefined;
let frame: ReadingFrame | undefined;

/** `body`, recording into `into` — or, given none, recording nothing. */
export function recordingReads<T>(into: ReadRecorder | undefined, body: () => T): T {
  const outer = { recorder, frame };
  recorder = into;
  frame = undefined;
  try {
    return body();
  } finally {
    ({ recorder, frame } = outer);
  }
}

/** `body`, reading for `holder` at `place`: what a derivation inside it reads of
 *  another declaration is read by that holder. */
export function readingFor<T>(holder: ResourceManifest, place: string, body: () => T): T {
  if (!recorder) return body();
  const outer = frame;
  frame = { holder, place };
  try {
    return body();
  } finally {
    frame = outer;
  }
}

/** Whether a derivation is being recorded. */
export function isRecordingReads(): boolean {
  return recorder !== undefined;
}

/** Whether `value` is a declaration, as opposed to a value written in one. */
function isDeclaration(value: unknown): value is ResourceManifest {
  return typeof (value as { metadata?: { name?: unknown } } | undefined)?.metadata?.name === "string";
}

/** Record `value` as what the declaration being read for derived from `target`,
 *  where that is another declaration: a derivation asked of any value calls it. */
export function recordDerived(target: unknown, fact: ReadFact, value: unknown): void {
  if (recorder && frame && isDeclaration(target) && target !== frame.holder) recordRead(target, fact, value);
}

/** THE ACCESSOR: record what the declaration being read for reads of `target`
 *  — or, given none, of whatever it references. */
export function recordRead(target: ResourceManifest | string | undefined, fact: ReadFact, value: unknown, atCreation = false): void {
  if (!recorder || !frame) return;
  recorder.add({
    holder: frame.holder,
    ...(target === undefined ? {} : { target }),
    place: frame.place,
    fact,
    value,
    ...(atCreation ? { atCreation } : {}),
  });
}

/** Record that part of `holder` could not be derived. */
export function recordUnread(holder: ResourceManifest): void {
  recorder?.addUnread(holder);
}
