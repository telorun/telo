/**
 * What a read of a module input or a need finds where a choice is decided — a
 * value, or that it is not known — and the activation an expression making such
 * reads is evaluated over. What is not known is bound as an unknown carrying why
 * (`OpenRead`), never left out: a name left out is absent, which `has()`, `.?`
 * and `== null` answer for. An evaluation depending on one answers with every
 * open read it depends on, so what an import binds openly is refused where a
 * choice needs it and nowhere else.
 *
 * Browser-safe.
 */
import { celUnknown, isCelUnknown, type CelUnknown } from "@telorun/cel";
import type { InputRead, ModuleRead } from "./decision-reads.js";

/** An import's binding of one library input or need, as a diagnostic anchor:
 *  where its value is written, and the words a reason names both by. */
export interface BindingAnchor {
  readonly owner: string;
  readonly ownerPath?: readonly string[];
  readonly filePath?: string;
  readonly path: string;
  readonly alias: string;
  /** `the import`, or the fulfilment it hands over (`'main'`). */
  readonly writer: string;
  /** What it binds: `variables.url`, `needs.db.url`. */
  readonly named: string;
  /** The declaration holding the value: a fulfilment, or a scoped import's holder. */
  readonly resource?: { readonly kind: string; readonly name: string };
}

/** Why a read decides nothing before boot. */
export interface OpenRead {
  readonly reason: string;
  /** The importer's binding the open value is written at, when it is one: what
   *  a choice needing it is refused at. */
  readonly binding?: BindingAnchor;
  /** Open only because of what is refused where it is written: that refusal
   *  is the one report. */
  readonly refused?: true;
}

/** What a read finds: its value — undefined for a member of what is absent,
 *  `absentNeed` where the need itself is; `partial` where a part of it is an
 *  unknown — or why it is not known. */
export type ReadValue =
  | { readonly value: unknown; readonly open?: undefined; readonly absentNeed?: true; readonly partial?: true }
  | { readonly open: readonly OpenRead[]; readonly value?: undefined };

/** What `read` finds in `inputs`, the scope a module instance's own inputs and
 *  needs settled to; undefined where it holds none of what is read. */
export function readSettled(inputs: Readonly<Record<string, unknown>>, read: ModuleRead): ReadValue | undefined {
  const [root, ...rest] = (read.class === "input" ? read.read.chain : read.chain).split(".");
  let held = inputs[root!] as any;
  if (held === undefined) return undefined;
  for (const key of rest) {
    // A member of an absent input or need is absent with it.
    if (held === null || held === undefined) return { value: undefined };
    held = held[key];
  }
  return { value: held ?? null };
}

/** A read and what it found. */
export interface InputFinding {
  readonly read: InputRead;
  readonly found: ReadValue;
}

/** Binds what reads of module inputs and needs found in `activation`, at the
 *  places an expression making them reads: what is not known as an unknown over
 *  its open reads. */
export function bindInputReads(activation: Record<string, unknown>, findings: readonly InputFinding[]): void {
  const named = new Map<string, InputFinding[]>();
  for (const finding of findings) {
    const key = `${finding.read.input}\0${finding.read.name}`;
    named.set(key, [...(named.get(key) ?? []), finding]);
  }
  for (const group of named.values()) {
    const { input, name } = group[0]!.read;
    // A block none of which is known holds no more than that.
    if (isCelUnknown(activation[input])) continue;
    const block = (activation[input] ??= {}) as Record<string, unknown>;
    if (input !== "needs") {
      block[name] = heldValue(group);
      continue;
    }
    const fields = new Map<string, InputFinding[]>();
    for (const finding of group) {
      if (finding.read.field !== undefined) fields.set(finding.read.field, [...(fields.get(finding.read.field) ?? []), finding]);
    }
    const held: Record<string, unknown> = {};
    for (const [field, reads] of fields) held[field] = heldValue(reads);
    const absent = group.some(({ found }) => found.open === undefined && found.absentNeed === true);
    const whole = group.filter(({ read }) => read.field === undefined);
    block[name] = absent ? null : heldValue(whole, held);
  }
}

/** What one input — a need, one of its fields — holds, by what every read of it
 *  found; `members` what is known to be in it beside them. */
function heldValue(findings: readonly InputFinding[], members: Readonly<Record<string, unknown>> = {}): unknown {
  const record: Record<string, unknown> = { ...members };
  const unknown: OpenRead[] = [];
  let present = Object.values(members).some((value) => !isCelUnknown(value));
  let whole: InputFinding | undefined;
  for (const finding of findings) {
    const { read, found } = finding;
    if (read.projection === "whole") whole = finding;
    if (found.open) {
      if (read.projection === "member") record[read.member!] = celUnknown(found.open);
      else unknown.push(...found.open);
      continue;
    }
    // An absent input is null, and holds no member.
    if (found.value === undefined || (found.value === null && read.projection !== "member")) return null;
    present = true;
    if (read.projection === "member") record[read.member!] = found.value;
  }
  if (whole && !whole.found.open) return whole.found.value;
  if (whole || (unknown.length > 0 && !present)) return celUnknown(unknown, { notNull: present });
  return record;
}

/** Binds `unknown` at `path`, over what is already bound there or beneath an
 *  unknown already above it. */
export function bindUnknown(activation: Record<string, unknown>, path: readonly string[], unknown: CelUnknown): void {
  let at = activation;
  for (const segment of path.slice(0, -1)) {
    const next = (at[segment] ??= {});
    if (isCelUnknown(next) || typeof next !== "object" || Object.getPrototypeOf(next) !== Object.prototype) return;
    at = next as Record<string, unknown>;
  }
  at[path[path.length - 1]!] = unknown;
}

/** `value` with each part `replaced` answers for in its place, and whether any
 *  part was: an entry answered `undefined` is left out. */
export function withReplaced(value: unknown, replaced: (part: unknown) => { readonly value: unknown } | undefined): { readonly value: unknown; readonly replaced: boolean } {
  const own = replaced(value);
  if (own) return { value: own.value, replaced: true };
  if (value === null || typeof value !== "object") return { value, replaced: false };
  if (Array.isArray(value)) {
    const items = value.map((item) => withReplaced(item, replaced));
    return items.some((item) => item.replaced)
      ? { value: items.flatMap((item) => (item.replaced && item.value === undefined ? [] : [item.value])), replaced: true }
      : { value, replaced: false };
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return { value, replaced: false };
  const entries = Object.entries(value).map(([key, field]) => [key, withReplaced(field, replaced)] as const);
  return entries.some(([, field]) => field.replaced)
    ? { value: Object.fromEntries(entries.flatMap(([key, field]) => (field.replaced && field.value === undefined ? [] : [[key, field.value]]))), replaced: true }
    : { value, replaced: false };
}
