/**
 * How a message names a declaration it mentions: by what its author wrote,
 * never by a name the analysis generated. A declaration of its own is
 * `<Kind>/<name>`; one written inline is "the inline <Kind> at '<place>'", its
 * place in the top-level declaration holding it; a forward view is "the <Kind>
 * entry '<entry>'". A qualifier names the holder or the consumer — " of …" —
 * where it is not the declaration the finding is reported at, and a finding
 * about an inline declaration is reported at its holder, under the holder's
 * label, at the place written in full.
 *
 * Rendered from structure when a message is built: the place of an inline
 * declaration the reported holder writes is a quote of the message's
 * (`quoted-place.ts`), so a relocation renders it again.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { DeclarationRequests } from "./declaration-requests.js";
import { printedKindOf } from "./kind-spelling.js";
import { parseKeys, pathText } from "./template-expansion.js";

type Keys = readonly (string | number)[];

/** A forward view's label: the body entry it stands for. */
export function entryLabel(entryKind: string, entryName: string): string {
  return `the ${entryKind} entry '${entryName}'`;
}

/** Where a declaration is written: the top-level declaration holding it, and
 *  its place there — empty for the top-level one itself. */
export interface WrittenDeclaration {
  readonly holder: ResourceManifest;
  readonly keys: Keys;
}

/** A label, and the place it quotes in the reported holder's own places. */
export interface Label {
  readonly text: string;
  readonly quoted?: string;
}

const identityOf = (m: ResourceManifest): string => {
  const meta = (m.metadata ?? {}) as { name?: unknown; module?: unknown };
  return JSON.stringify([m.kind, meta.name, meta.module]);
};

/** The labels of the declarations a finding mentions, read off what the
 *  requests answer of each: the declaration it was drawn out of, and the body
 *  entry a view stands for. */
export class DeclarationLabels {
  constructor(private readonly requests: Pick<DeclarationRequests, "writtenIn" | "forwardEntryOf">) {}

  /** Where `m` is written: traced through each declaration it was drawn out of. */
  writtenAt(m: ResourceManifest): WrittenDeclaration {
    let holder = m;
    let keys: Keys = [];
    const seen = new Set<ResourceManifest>();
    for (let slot = this.requests.writtenIn?.(holder); slot && !seen.has(slot.manifest); slot = this.requests.writtenIn?.(holder)) {
      seen.add(holder);
      keys = [...parseKeys(slot.path), ...keys];
      holder = slot.manifest;
    }
    return { holder, keys };
  }

  /** How a top-level declaration names itself. */
  holderLabel(holder: ResourceManifest, reportedAt?: ResourceManifest): string {
    const entry = this.requests.forwardEntryOf?.(holder);
    if (!entry) return `${printedKindOf(holder)}/${String(holder.metadata?.name ?? "<unnamed>")}`;
    const consumer = entry.consumer;
    const of = reportedAt && identityOf(consumer) !== identityOf(reportedAt) ? ` of ${this.holderLabel(consumer)}` : "";
    return `${entryLabel(entry.entryKind, entry.entryName)}${of}`;
  }

  /** How a message reported at `reportedAt` — a top-level declaration — names
   *  `m`: an inline one by its place, quoted where `reportedAt` writes it. */
  label(m: ResourceManifest, reportedAt: ResourceManifest): Label {
    const { holder, keys } = this.writtenAt(m);
    if (keys.length === 0) return { text: this.holderLabel(holder, reportedAt) };
    const place = pathText(keys);
    const same = identityOf(holder) === identityOf(reportedAt);
    return {
      text: `the inline ${printedKindOf(m)} at '${place}'${same ? "" : ` of ${this.holderLabel(holder, reportedAt)}`}`,
      ...(same ? { quoted: place } : {}),
    };
  }
}
