import type { ModuleGraph } from "@telorun/analyzer";
import { makeTaggedSentinel } from "@telorun/templating";
import { isRecord } from "../../../../lib/utils";
import {
  concretePathToPointer,
  joinConcretePath,
  leafConcreteIndex,
  readConcretePath,
  writeConcretePath,
} from "../../../../lib/concrete-path";
import { planInlineExtraction } from "../../../../inline-extraction";
import type { ParsedResource } from "../../../../model";
import { writeRefWrite, type RefWrite } from "../ref-write";
import { BOOT_FIELD } from "../boot-targets";

/**
 * A templated definition's body, as the canvas edits it.
 *
 * The canvas draws the body's entries as resources and the definition as the
 * boot root (see `templateModule` in the analyzer), so every edit it makes is
 * addressed to a resource that has no document of its own. This is where each
 * is re-addressed into the one document that holds them all: an entry's field
 * is a field of `resources[i]`, and the boot sequence is the definition's
 * `targets:` — or its lone `run:`, which the canvas reads as a one-entry
 * sequence. A dispatch slot (`invoke:` / `provide:`) is the definition's own
 * field.
 *
 * An entry the analyzer extracted from a sibling's inline declaration is not an
 * entry the author wrote: its writes land where the declaration IS written,
 * inside the sibling.
 */
export interface TemplateBody {
  definition: ParsedResource;
  /** Each literally named `resources:` entry, and each extracted one, as a
   *  resource of its own: its config without `kind` and `metadata`, which is
   *  what a resource's `fields` are. */
  entries: ParsedResource[];
  /** Where each name's writes land — more than one address is a name the body
   *  declares twice, which no write may be sent to. */
  addresses: ReadonlyMap<string, readonly EntryAddress[]>;
  /** Where the boot sequence is written today. */
  bootFrom: "targets" | "run";
  /** The boot root the canvas edits: the definition's identity, carrying its
   *  boot sequence as `targets`. */
  bootRoot: ParsedResource;
}

/** Entry `index` of `resources:`, at `site` inside it — empty for the entry
 *  itself, the declaration's concrete path for an extracted one. */
export interface EntryAddress {
  index: number;
  site: string;
}

/** An entry the analyzer extracted from `parent`'s declaration at `site`. */
export interface ExtractedEntry {
  name: string;
  parent: string;
  site: string;
}

/** A canvas write the body cannot take — the name addresses no entry, or more
 *  than one. Reported to the reader, never sent. */
export class TemplateWriteRefused extends Error {
  override name = "TemplateWriteRefused";
}

const RESOURCES_FIELD = "resources";
const RUN_FIELD = "run";

/** The extracted entries a body's graph draws, read off its inline ownership:
 *  the parent is the owning box, the site where it was written. Only an entry
 *  the loader extracted (`xTeloOrigin`) is one: its parent names it by the
 *  reference left in its place, while a declaration the graph reads where it
 *  is written has no document to address. */
export function extractedEntries(graph: ModuleGraph): ExtractedEntry[] {
  const out: ExtractedEntry[] = [];
  for (const node of graph.nodes) {
    if (node.ownership !== "inline" || !node.owner || node.ownerSite === undefined) continue;
    const owner = graph.nodeById(node.owner);
    if (!owner || owner.root) continue;
    if (!graph.edgesFrom(owner.id).some((edge) => edge.to === node.id)) continue;
    out.push({ name: node.name, parent: owner.name, site: node.ownerSite });
  }
  return out;
}

export function templateBody(
  definition: ParsedResource,
  extracted: readonly ExtractedEntry[] = [],
): TemplateBody {
  const entries: ParsedResource[] = [];
  const addresses = new Map<string, EntryAddress[]>();
  const written = definition.fields[RESOURCES_FIELD];
  const resources = Array.isArray(written) ? written : [];
  resources.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry.kind !== "string") return;
    const name = isRecord(entry.metadata) ? entry.metadata.name : undefined;
    if (typeof name !== "string") return;
    const { kind, metadata, ...fields } = entry;
    entries.push({ kind, name, fields });
    addresses.set(name, [...(addresses.get(name) ?? []), { index, site: "" }]);
  });

  // An extraction may itself hold one, so a parent is resolved before its child
  // whatever order the graph listed them in.
  const byName = new Map(extracted.map((e) => [e.name, e] as const));
  const resolving = new Set<string>();
  const resolve = (name: string): readonly EntryAddress[] => {
    const known = addresses.get(name);
    if (known) return known;
    const origin = byName.get(name);
    if (!origin || resolving.has(name)) return [];
    resolving.add(name);
    const found: EntryAddress[] = [];
    for (const parent of resolve(origin.parent)) {
      const site = joinConcretePath(parent.site, origin.site);
      const declared = readConcretePath(resources[parent.index], site);
      // The graph is the last analysis; the text may have moved on since. A
      // site that no longer holds a declaration is no address at all.
      if (!isRecord(declared) || typeof declared.kind !== "string") continue;
      if (found.length === 0) {
        const { kind, metadata, ...fields } = declared;
        entries.push({ kind: kind as string, name, fields });
      }
      found.push({ index: parent.index, site });
    }
    if (found.length > 0) addresses.set(name, found);
    return found;
  };
  for (const entry of extracted) resolve(entry.name);

  const targets = definition.fields[BOOT_FIELD];
  const run = definition.fields[RUN_FIELD];
  const bootFrom = targets === undefined && run !== undefined && run !== null ? "run" : "targets";
  return {
    definition,
    entries,
    addresses,
    bootFrom,
    bootRoot: {
      kind: definition.kind,
      name: definition.name,
      fields: { [BOOT_FIELD]: bootFrom === "run" ? [run] : (targets ?? []) },
    },
  };
}

/** Is this the boot root, rather than an entry? */
export function isBootRoot(body: TemplateBody, kind: string, name: string): boolean {
  return kind === body.bootRoot.kind && name === body.bootRoot.name;
}

/** Where a write to `name` lands — refused when the body has no such entry, or
 *  declares the name more than once, since a write sent to either would edit
 *  something the reader did not point at. */
export function entryAddress(body: TemplateBody, name: string): EntryAddress {
  const found = body.addresses.get(name) ?? [];
  if (found.length === 0) {
    throw new TemplateWriteRefused(
      `'${name}' is not an entry of '${body.definition.name}': ` +
        `a template body's canvas writes only to its own entries.`,
    );
  }
  if (found.length > 1) {
    const at = found.map((address) => concretePathOf(address)).join(", ");
    throw new TemplateWriteRefused(
      `'${name}' names ${found.length} entries of '${body.definition.name}' (${at}). ` +
        `Rename all but one so each entry has a name of its own, then edit it here.`,
    );
  }
  return found[0]!;
}

/** `resources[i]` — or the declaration's place inside it. */
function concretePathOf(address: EntryAddress): string {
  return joinConcretePath(`${RESOURCES_FIELD}[${address.index}]`, address.site);
}

/** The definition's pointer for a pointer into an entry or the root — where a
 *  reorder, relocation or removal made on the canvas lands. */
export function bodyPointer(
  body: TemplateBody,
  target: { kind: string; name: string },
  pointer: string,
  isRoot: RootTest,
): string {
  return isRoot(target) ? pointer : entryPointer(entryAddress(body, target.name), pointer);
}

/** JSON Pointer into the definition for a pointer into the entry at `address`. */
export function entryPointer(address: EntryAddress, pointer: string): string {
  return `${concretePathToPointer(concretePathOf(address))}${pointer}`;
}

/** The entry a definition pointer lands in — the one written deepest, so a
 *  pointer inside an extracted declaration names it rather than its host. */
export function entryAt(
  body: TemplateBody,
  pointer: string,
): { kind: string; name: string } | undefined {
  let best: { kind: string; name: string; depth: number } | undefined;
  for (const [name, found] of body.addresses) {
    for (const address of found) {
      const prefix = entryPointer(address, "");
      if (pointer !== prefix && !pointer.startsWith(`${prefix}/`)) continue;
      if (best && best.depth >= prefix.length) continue;
      const declared = readConcretePath(body.definition.fields, concretePathOf(address));
      if (isRecord(declared) && typeof declared.kind === "string") {
        best = { kind: declared.kind, name, depth: prefix.length };
      }
    }
  }
  return best ? { kind: best.kind, name: best.name } : undefined;
}

/** The definition's next fields, with the entry at `address` holding `fields`
 *  — its `kind` and `metadata` kept, since a resource's fields carry neither. */
export function withEntryFields(
  body: TemplateBody,
  address: EntryAddress,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const resources = [...(body.definition.fields[RESOURCES_FIELD] as unknown[])];
  if (!address.site) {
    const current = resources[address.index] as Record<string, unknown>;
    resources[address.index] = { kind: current.kind, metadata: current.metadata, ...fields };
  } else {
    const host = structuredClone(resources[address.index]) as Record<string, unknown>;
    const current = readConcretePath(host, address.site) as Record<string, unknown>;
    writeConcretePath(host, address.site, {
      kind: current.kind,
      ...(current.metadata !== undefined ? { metadata: current.metadata } : {}),
      ...fields,
    });
    resources[address.index] = host;
  }
  return { ...body.definition.fields, [RESOURCES_FIELD]: resources };
}

/**
 * The definition's next fields, with `targets` as its boot sequence.
 *
 * A lone `run:` is the one-entry spelling of the same thing, and a definition
 * declaring both is refused — so a `run:` the canvas edits becomes `targets:`,
 * and one emptied is removed rather than left naming what was taken out.
 */
export function withBootSequence(
  body: TemplateBody,
  targets: readonly unknown[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...body.definition.fields };
  if (body.bootFrom === "run") {
    delete next[RUN_FIELD];
    if (targets.length > 0) next[BOOT_FIELD] = [...targets];
    return next;
  }
  next[BOOT_FIELD] = [...targets];
  return next;
}

/** Whether a write's source is the body's root — the definition itself, which
 *  the canvas draws as its list's node. */
export type RootTest = (source: { kind: string; name: string }) => boolean;

const noRoot: RootTest = () => false;

/** Reference writes against entries and the root, re-addressed into the
 *  definition: an entry's inside its `resources:` item, the root's at the
 *  definition's own field (`targets`, `invoke`, `provide`). */
export function entryRefWrites(
  body: TemplateBody,
  writes: readonly RefWrite[],
  isRoot: RootTest = noRoot,
): RefWrite[] {
  return writes.map((write) => {
    const at = (path: string) =>
      isRoot(write.source) ? path : joinConcretePath(concretePathOf(entryAddress(body, write.source.name)), path);
    return {
      ...write,
      source: { kind: body.definition.kind, name: body.definition.name },
      concretePath: at(write.concretePath),
      ...(write.members ? { members: write.members.map((member) => ({ ...member, path: at(member.path) })) } : {}),
    };
  });
}

const BOOT_PATH = new RegExp(`^${BOOT_FIELD}(\\[|\\.|$)`);

/** A root write into the boot sequence while it is a lone `run:` — which has no
 *  sequence to address, so the write is made by rewriting the fields. */
function writesLoneRun(body: TemplateBody, writes: readonly RefWrite[], isRoot: RootTest): boolean {
  return (
    body.bootFrom === "run" &&
    writes.some((write) => isRoot(write.source) && BOOT_PATH.test(write.concretePath))
  );
}

/** Whether a batch must be written as the definition's next fields rather than
 *  as reference writes. */
export function writesFields(body: TemplateBody, writes: readonly RefWrite[], isRoot: RootTest): boolean {
  return writes.some((write) => write.createKind) || writesLoneRun(body, writes, isRoot);
}

/** The definition's pointer for a pointer into the root: a lone `run:` is the
 *  boot sequence's one entry. */
export function rootPointer(body: TemplateBody, pointer: string): string {
  if (body.bootFrom !== "run") return pointer;
  if (pointer === `/${BOOT_FIELD}`) return `/${RUN_FIELD}`;
  const entry = new RegExp(`^/${BOOT_FIELD}/0(/.*)?$`).exec(pointer);
  return entry ? `/${RUN_FIELD}${entry[1] ?? ""}` : pointer;
}

/**
 * The definition's next fields for a batch that CREATES what it points at.
 *
 * A resource created for a slot inside the body is an entry of the body — a
 * top-level document would be one the body's siblings do not own — written
 * `{ kind, metadata: { name }, ...membersFor(kind) }`, so the entry and every
 * reference to it land in one write of the one document, ordered as the host
 * orders any batch: removals first, highest index first, so a splice cannot
 * shift a later target.
 */
export function withCreatedEntries(
  body: TemplateBody,
  writes: readonly RefWrite[],
  nameFor: (kind: string, taken: readonly string[]) => string,
  membersFor: (kind: string) => Record<string, unknown>,
  isRoot: RootTest = noRoot,
): Record<string, unknown> {
  const next = structuredClone(body.definition.fields);
  // A lone `run:` written to becomes the sequence it is the one entry of.
  const loneRun = writesLoneRun(body, writes, isRoot);
  if (loneRun) {
    next[BOOT_FIELD] = [next[RUN_FIELD]];
    delete next[RUN_FIELD];
  }
  const roots = new Set(writes.filter((write) => isRoot(write.source)));
  const resources = (Array.isArray(next[RESOURCES_FIELD]) ? next[RESOURCES_FIELD] : []) as unknown[];
  next[RESOURCES_FIELD] = resources;
  const taken = [...body.addresses.keys()];

  const resolved = writes.map((write) => {
    if (!write.createKind) return write;
    const name = write.createName ?? nameFor(write.createKind, taken);
    taken.push(name);
    resources.push({ kind: write.createKind, metadata: { name }, ...membersFor(write.createKind) });
    const created = { ...write, target: name };
    if (roots.has(write)) roots.add(created);
    return created;
  });

  const ordered = resolved
    .map((write) => ({
      write: entryRefWrites(body, [write], () => roots.has(write))[0]!,
      root: roots.has(write),
    }))
    .sort((a, b) => {
      const ra = a.write.target === null ? 0 : 1;
      const rb = b.write.target === null ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return leafConcreteIndex(b.write.concretePath) - leafConcreteIndex(a.write.concretePath);
    });
  for (const { write, root } of ordered) {
    // An emptied boot entry is taken out of the sequence, as the host splices one.
    const item = root && write.target === null ? /^(.*)\[(\d+)\]$/.exec(write.concretePath) : null;
    const list = item ? readConcretePath(next, item[1]!) : undefined;
    if (item && Array.isArray(list)) {
      list.splice(Number(item[2]), 1);
      continue;
    }
    if (write.target === null) writeConcretePath(next, write.concretePath, null);
    else writeRefWrite(next, write, makeTaggedSentinel("ref", write.target));
  }
  // Emptied, it is removed, as `withBootSequence` removes it.
  if (loneRun && Array.isArray(next[BOOT_FIELD]) && (next[BOOT_FIELD] as unknown[]).length === 0) {
    delete next[BOOT_FIELD];
  }
  return next;
}

/** A body extraction, as one write of the definition. */
export interface BodyExtraction {
  /** The definition's next fields, the new entry appended to `resources:`. */
  fields: Record<string, unknown>;
  /** Where the appended entry moves to, right after its host's; absent when it
   *  is there already. */
  place?: { pointer: string; toIndex: number };
}

/**
 * The definition's next fields for a declaration written in the body, extracted
 * to a named entry of its own.
 *
 * The entry is the body's: its siblings' `!ref`s resolve to it. It lands right
 * after the entry holding the declaration (at the end for the root's), the slot
 * becomes `!ref <name>` and `fill` — the site a dragged card was dropped on —
 * names it too, all in one write. A name the body declares, or one that would
 * shadow a module resource it reads (`shadowed`), is refused.
 */
export function withExtractedEntry(
  body: TemplateBody,
  host: { kind: string; name: string },
  pointer: string,
  name: string,
  isRoot: RootTest,
  shadowed: readonly string[],
  fill?: RefWrite,
): BodyExtraction {
  if (body.addresses.has(name) || shadowed.includes(name)) {
    throw new TemplateWriteRefused(`'${name}' is already declared in this module.`);
  }
  const address = isRoot(host) ? undefined : entryAddress(body, host.name);
  const fills = fill ? [fill] : [];
  const loneRun = writesLoneRun(body, fills, isRoot);
  const fields = structuredClone(body.definition.fields);
  // A lone `run:` appended to becomes the sequence it is the one entry of.
  if (loneRun) {
    fields[BOOT_FIELD] = [fields[RUN_FIELD]];
    delete fields[RUN_FIELD];
  }
  const at = address ? entryPointer(address, pointer) : loneRun ? pointer : rootPointer(body, pointer);
  const plan = planInlineExtraction(fields, at, name);
  if (!plan) throw new TemplateWriteRefused(`'${host.name}' declares nothing inline at ${pointer}.`);
  const next = structuredClone(plan.hostFields);
  for (const write of entryRefWrites(body, fills, isRoot)) {
    writeRefWrite(next, write, write.asName ? name : makeTaggedSentinel("ref", name));
  }
  const resources = Array.isArray(next[RESOURCES_FIELD]) ? (next[RESOURCES_FIELD] as unknown[]) : [];
  const appended = resources.length;
  next[RESOURCES_FIELD] = [...resources, { kind: plan.kind, metadata: { name }, ...plan.config }];
  const toIndex = address ? address.index + 1 : appended;
  return {
    fields: next,
    ...(toIndex !== appended ? { place: { pointer: `/${RESOURCES_FIELD}/${appended}`, toIndex } } : {}),
  };
}

const BODY_FIELDS = new Set([RESOURCES_FIELD, BOOT_FIELD, RUN_FIELD, "invoke", "provide"]);

/** Is `pointer`, a pointer into the definition, inside the template's body? */
export function isBodyPointer(pointer: string): boolean {
  const field = pointer.split("/")[1];
  return field !== undefined && BODY_FIELDS.has(field);
}

/**
 * `withExtractedEntry` for a declaration the detail panel has open: `pointer`
 * is the definition's, so it is split into the entry holding the declaration
 * (or the root) and the pointer inside it.
 */
export function withExtractedAt(
  body: TemplateBody,
  pointer: string,
  name: string,
  isRoot: RootTest,
  shadowed: readonly string[],
): BodyExtraction {
  const entry = entryAt(body, pointer);
  if (entry) {
    const prefix = entryPointer(entryAddress(body, entry.name), "");
    return withExtractedEntry(body, entry, pointer.slice(prefix.length), name, isRoot, shadowed);
  }
  const boot =
    body.bootFrom === "run" && (pointer === `/${RUN_FIELD}` || pointer.startsWith(`/${RUN_FIELD}/`))
      ? `/${BOOT_FIELD}/0${pointer.slice(`/${RUN_FIELD}`.length)}`
      : pointer;
  return withExtractedEntry(body, body.bootRoot, boot, name, isRoot, shadowed);
}
