import { setImmediate as nextTurn } from "node:timers/promises";
import { RuntimeError, type InvokeError, type PreparedDeclaration, type ResourceContext } from "@telorun/sdk";
import { readCatalogKeys, type CatalogKey, type CatalogSection, type FoundIssue } from "./catalog-keys.js";
import { isLimitExceeded } from "./dashboard-limits.js";
import type { Issue } from "./dashboard-refusals.js";
import { isMapping, isTagged, writeCompactText, writeDocumentText, type DocumentValue } from "./document-text.js";
import { pointerOf } from "./json-pointer.js";
import { errorsOf, measuredDocument, type MeasuredDocument, type UnreadableText } from "./measured-document.js";
import { parametersOf } from "./parameter-values.js";
import { DocumentAssembly } from "./prepared-parts.js";

/** What a document says of itself that permission is judged by, readable before the document is judged. */
export interface DocumentHead {
  readonly name: string | null;
  readonly tags: readonly string[];
  /** The catalog entries it names, each once, by the first slot naming it. */
  readonly slots: ReadonlyMap<string, CatalogKey>;
}

/** A panel that fits its catalog no longer, by the pointer of its place in the document. */
export interface MistakenPanel {
  readonly pointer: string;
  readonly issues: readonly FoundIssue[];
}

/** A document prepared: what is wrong with it, and the declaration where it can be drawn. It is the same for every caller; `caller-issues.ts` says what one may read of it. */
export interface PreparedDocument {
  /** Every error found, its failing panels' too. */
  readonly issues: readonly FoundIssue[];
  /** The entry each slot of the document names, by the slot's pointer. */
  readonly keys: ReadonlyMap<string, CatalogKey>;
  /** Why the document was not judged at all: it is past a bound. */
  readonly tooLarge?: InvokeError;
  /** Absent where an error lies outside every panel. */
  readonly drawable?: Drawable;
  release(): Promise<void>;
}

/** A document's declaration, held until it is released. */
interface Drawable {
  readonly declaration: PreparedDeclaration;
  /** The declaration in the form a declared dashboard's is read in. */
  readonly assembled: Readonly<Record<string, unknown>>;
  /** What each filled slot names, by its pointer. */
  readonly keys: ReadonlyMap<string, CatalogKey>;
  /** The panels an empty `TextPanel` of their name stands in for. */
  readonly failing: readonly MistakenPanel[];
}

/** The innermost panel a pointer into a dashboard is at or beneath. */
const PANEL_PLACE = /^\/cells\/\d+\/panel(?:(?:\/tabs\/\d+)?\/cells\/\d+\/panel(?=\/|$)|\/panel(?=\/|$))*(?=\/|$)/;

export const panelAt = (pointer: string): string | undefined => PANEL_PLACE.exec(pointer)?.[0];

/**
 * How often a document is judged while its mistakes are found. The runtime
 * reports every mistake of a sort at once; of the values computed as the
 * document is prepared, the first that fails of each declaration.
 */
const MOST_ROUNDS = 8;

/** Judges documents as declarations of one catalog, whose entries fill what they name. */
export class DocumentJudge {
  constructor(
    private readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly entries: (section: CatalogSection) => Readonly<Record<string, unknown>>,
  ) {}

  head({ value }: MeasuredDocument): DocumentHead {
    const slots = new Map<string, CatalogKey>();
    const named = new Set<string>();
    for (const [pointer, key] of readCatalogKeys(value, this.entries).keys) {
      const entry = `${key.section}/${key.key}`;
      if (!named.has(entry)) slots.set(pointer, key);
      named.add(entry);
    }
    return {
      name: typeof value.name === "string" ? value.name : null,
      tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === "string") : [],
      slots,
    };
  }

  /** The document whole: its declaration, or what is wrong with it. */
  async prepare({ text, value }: MeasuredDocument): Promise<PreparedDocument> {
    const { keys, issues, sound } = await this.judge(text, value);
    return preparedDocument(keys, issues, sound && { ...sound, failing: [] });
  }

  /** A stored text as it is drawn: one saved before a bound was, or past one some other way, is not judged. */
  async prepareStored(text: string): Promise<PreparedDocument> {
    let document: MeasuredDocument | UnreadableText;
    try {
      document = measuredDocument(text, this.ctx);
    } catch (error) {
      if (!isLimitExceeded(error)) throw error;
      return { ...preparedDocument(new Map(), [{ pointer: "", code: "DASHBOARD_LIMIT_EXCEEDED", message: error.message }]), tooLarge: error };
    }
    return "refused" in document ? preparedDocument(new Map(), document.refused) : this.prepareDrawable(document);
  }

  /**
   * The document with each panel that has an error replaced by an empty
   * `TextPanel` of its name, so the rest is drawn. An error outside every panel
   * leaves nothing to draw: without a filter, a total would be a wrong one.
   */
  async prepareDrawable({ text, value }: MeasuredDocument): Promise<PreparedDocument> {
    const found: FoundIssue[] = [];
    const told = new Set<string>();
    let named: ReadonlyMap<string, CatalogKey> | undefined;
    let failing = new Set<string>();
    // A judgement may stop at the first sort of mistake, so what is left is judged until it is sound.
    for (let round = 0; round < MOST_ROUNDS; round++) {
      // A judgement is one piece of work, and other requests wait for one at most.
      if (round > 0) await nextTurn();
      const written = failing.size === 0 ? value : withoutPanels(value, failing);
      const judged = written === value ? text : this.writtenOut(written);
      // Its mistakes are told, and none of it is drawn.
      if (judged === undefined) break;
      const { keys, issues, sound } = await this.judge(judged, written);
      named ??= keys;
      // A mistake of a panel's name stays with what stands in for it, and is told once.
      for (const issue of issues) {
        const mistake = JSON.stringify(issue);
        if (!told.has(mistake)) found.push(issue);
        told.add(mistake);
      }
      if (sound) return preparedDocument(named, found, { ...sound, failing: mistakesOf(failing, found) });
      const places = issues.map(({ pointer }) => panelAt(pointer));
      if (places.length === 0 || places.some((place) => place === undefined || failing.has(place))) break;
      failing = outermost(new Set([...failing, ...(places as string[])]));
    }
    return preparedDocument(named!, found);
  }

  /** A changed document as a text again; undefined where neither way of writing it fits a text's bound, its aliases written out. */
  private writtenOut(document: DocumentValue): string | undefined {
    for (const write of [writeCompactText, writeDocumentText]) {
      const text = write(document);
      if (this.ctx.readDeclaration!(text).document) return text;
    }
    return undefined;
  }

  private async judge(text: string, document: DocumentValue): Promise<{ keys: ReadonlyMap<string, CatalogKey>; issues: readonly FoundIssue[]; sound?: Omit<Drawable, "failing"> }> {
    if (typeof this.ctx.prepareDeclaration !== "function") {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${this.describe}: this runtime cannot check a dashboard saved while it runs; use a telo that offers ctx.prepareDeclaration.`,
      );
    }
    const { keys, issues } = readCatalogKeys(document, this.entries);
    const refused = [...issues, ...headIssues(document)];
    if (refused.length > 0) return { keys, issues: refused };
    const references = Object.fromEntries([...keys].map(([pointer, { section, key }]) => [pointer, pointerOf([section, key])]));
    const { diagnostics, declaration } = await this.ctx.prepareDeclaration(text, { references });
    const errors = errorsOf(diagnostics);
    if (!declaration) return { keys, issues: errors };
    let sound = false;
    try {
      const assembled = await this.assembled(declaration, keys);
      const unmet = parametersOf(assembled, this.ctx).unmet();
      sound = unmet.length === 0;
      if (sound) return { keys, issues: errors, sound: { declaration, keys, assembled } };
      return { keys, issues: unmet.map(({ pointer, rule, message }) => ({ pointer, code: "RESOURCE_RULE_VIOLATED", rule, message })) };
    } finally {
      if (!sound) await declaration.release();
    }
  }

  private assembled({ manifest }: PreparedDeclaration, keys: ReadonlyMap<string, CatalogKey>): Promise<Record<string, unknown>> {
    const named = (pointer: string) => {
      const { section, key } = keys.get(pointer)!;
      return this.entries(section)[key];
    };
    return new DocumentAssembly(this.ctx, `The dashboard ${String(manifest.name)}`, named).assembled(manifest);
  }
}

const preparedDocument = (keys: ReadonlyMap<string, CatalogKey>, issues: readonly FoundIssue[], drawable?: Drawable): PreparedDocument => ({
  keys,
  issues,
  ...(drawable && { drawable }),
  release: async () => drawable?.declaration.release(),
});

/** Permission is judged by the name and the tags as they are read, so neither may be computed; nor is another kind a dashboard. */
function headIssues(document: DocumentValue): Issue[] {
  const plain = (pointer: string, what: string): Issue => ({ pointer, code: "SCHEMA_VIOLATION", message: `A saved dashboard's ${what} is written out, not computed.` });
  const issues: Issue[] = [];
  if (document.kind !== "Dashboards.Dashboard" && document.kind !== "Self.Dashboard") {
    issues.push({ pointer: "/kind", code: "UNDEFINED_KIND", message: "A saved dashboard is a `Dashboards.Dashboard`." });
  }
  if (isTagged(document.name)) issues.push(plain("/name", "name"));
  if (isTagged(document.tags)) issues.push(plain("/tags", "tags"));
  if (Array.isArray(document.tags)) {
    document.tags.forEach((tag, index) => {
      if (isTagged(tag)) issues.push(plain(pointerOf(["tags", index]), "tag"));
    });
  }
  return issues;
}

/** The pointer and each one around it, innermost first. */
export function* outward(pointer: string): Generator<string> {
  for (let place = pointer; place !== ""; place = place.slice(0, place.lastIndexOf("/"))) yield place;
}

const around = function* (pointer: string): Generator<string> {
  for (const place of outward(pointer)) if (place !== pointer) yield place;
};

/** The panels no other of them holds: one within a panel that fails as a whole goes with it. */
const outermost = (places: ReadonlySet<string>): Set<string> => new Set([...places].filter((place) => ![...around(place)].some((holder) => places.has(holder))));

/** What was found within each panel, in the order it was found. */
function mistakesOf(panels: ReadonlySet<string>, found: readonly FoundIssue[]): MistakenPanel[] {
  const mistaken = new Map([...panels].map((pointer) => [pointer, [] as FoundIssue[]]));
  for (const issue of found) for (const place of outward(issue.pointer)) mistaken.get(place)?.push(issue);
  return [...mistaken].map(([pointer, issues]) => ({ pointer, issues }));
}

/** A copy of the document with an empty `TextPanel` in each place, named as the panel there. */
function withoutPanels(document: DocumentValue, places: ReadonlySet<string>): DocumentValue {
  const holders = new Set([...places].flatMap((place) => [...around(place)]));
  const at = (value: unknown, pointer: string): unknown => {
    if (places.has(pointer)) return { kind: "Dashboards.TextPanel", name: isMapping(value) ? value.name : undefined, text: "" };
    if (pointer !== "" && !holders.has(pointer)) return value;
    if (Array.isArray(value)) return value.map((item, index) => at(item, `${pointer}/${index}`));
    return isMapping(value) ? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, at(member, pointer + pointerOf([key]))])) : value;
  };
  return at(document, "") as DocumentValue;
}
