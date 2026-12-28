import { CST, isAlias, isCollection, type Document } from "yaml";
import { Places, samePath, shifted, type Path } from "./document-places.js";
import { checkSize, commentsIn, DocumentError, onlyDocument, valueOf } from "./document-reading.js";
import { Expression, isMapping, sameValue, writtenBlock, writtenDocument, writtenFlow, type Mapping } from "./document-writer.js";

export { DocumentError, samePath, shifted, type Path };

type Collection = CST.BlockMap | CST.BlockSequence | CST.FlowCollection;
type Item = CST.CollectionItem;

/** A stretch of the text and what comes in its place. */
interface Splice {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** A value where it stands in the text. */
interface Written {
  readonly from: number;
  readonly to: number;
  /** Where the dash or colon before it ends; `from` is past a comment on that line. */
  readonly afterMark: number;
  /** How deep the list or map around it stands; undefined where that is written on one line. */
  readonly column: number | undefined;
  /** Whether it is an item of a list. */
  readonly dashed: boolean;
  readonly text: string;
}

/**
 * The document of one dashboard as its author wrote it. An edit answers a new
 * one whose text differs only where it was made: every other byte, comments and
 * expressions among them, is the author's. One that had to be written anew says
 * whether comments were lost, `losesComments`, until that is agreed to.
 */
export class DashboardDocument {
  private constructor(
    readonly text: string,
    readonly value: Mapping,
    private readonly parsed: Document.Parsed,
    /** What each place of it is known by, whatever it is edited to. */
    readonly places: Places,
    readonly losesComments = false,
    /** Whether it is held to what a dashboard may hold; not halfway through a move, where a thing stands at both its places. */
    private readonly bounded = true,
  ) {}

  /** Throws a {@link DocumentError} for a text that is not one YAML map, or is more than is followed. */
  static parse(text: string): DashboardDocument {
    checkSize(text);
    return DashboardDocument.read(text, Places.begin());
  }

  static of(value: Mapping): DashboardDocument {
    return DashboardDocument.read(writtenDocument(value), Places.begin());
  }

  private static read(text: string, places: Places, bounded = true): DashboardDocument {
    const document = onlyDocument(text, "one document");
    if (!document) throw new DocumentError("one document");
    const value = valueOf(document, text, bounded);
    if (!isMapping(value)) throw new DocumentError("one map");
    return new DashboardDocument(text, value, document, places, false, bounded);
  }

  at(path: Path): unknown {
    return path.reduce<unknown>((value, step) => (Array.isArray(value) ? value[step as number] : isMapping(value) ? value[step] : undefined), this.value);
  }

  /** The same document once the loss of its comments is agreed to. */
  agreed(): DashboardDocument {
    return this.losing(false);
  }

  private losing(losesComments: boolean): DashboardDocument {
    return losesComments === this.losesComments ? this : new DashboardDocument(this.text, this.value, this.parsed, this.places, losesComments, this.bounded);
  }

  private placed(places: Places): DashboardDocument {
    return new DashboardDocument(this.text, this.value, this.parsed, places, this.losesComments, this.bounded);
  }

  /** The same document, whose edits are held to the bounds or not. */
  private holding(bounded: boolean): DashboardDocument {
    return new DashboardDocument(this.text, this.value, this.parsed, this.places, this.losesComments, bounded);
  }

  /** A value as its author wrote it, comments and all, for whoever edits what no form shows; what an alias stands for is written out. */
  source(path: Path): string {
    const value = this.at(path);
    return value === undefined ? "" : (this.written(path)?.text ?? writtenBlock(value, 0).replace(/^[ \n]/, ""));
  }

  /** The value at a path replaced or added; the maps around it are made where they are missing. */
  set(path: Path, value: unknown): DashboardDocument {
    if (sameValue(this.at(path), value) && this.at(path) !== undefined) return this;
    const holder = path.slice(0, -1);
    if (this.at(holder) === undefined) return this.set(holder, typeof path.at(-1) === "number" ? [value] : { [path.at(-1)!]: value });
    return this.edited(withValue(this.value, path, value) as Mapping, this.replacing(path, value));
  }

  /** The value at a path written as YAML of one's own, comments and all. Throws a {@link DocumentError} for what is none. */
  setSource(path: Path, text: string): DashboardDocument {
    checkSize(text);
    const document = onlyDocument(text, "one value");
    if (!document) return this.set(path, null);
    const spliced = this.spliced(path, text, document);
    if (spliced) return spliced;
    const set = this.set(path, valueOf(document, text));
    // A place the text did not have before is one the author's own words can stand in now.
    return set.spliced(path, text, document) ?? set.losing(set.losesComments || commentsIn(text) > 0);
  }

  remove(path: Path): DashboardDocument {
    if (this.at(path) === undefined) return this;
    return this.edited(withoutValue(this.value, path) as Mapping, this.removing(path), true).placed(this.places.removed(path));
  }

  /** A value put into a list, before the item now at `index`. */
  insert(list: Path, index: number, value: unknown): DashboardDocument {
    const items = this.at(list);
    if (!Array.isArray(items) || items.length === 0) return this.set(list, [value]).placed(this.places.inserted([...list, 0]));
    return this.edited(withInserted(this.value, list, index, value) as Mapping, this.inserting(list, index, { value })).placed(this.places.inserted([...list, index]));
  }

  /** An item of a list moved into a list, before the item now at `index`, as it is written. */
  move(item: Path, list: Path, index: number): DashboardDocument {
    if (item.every((step, at) => list[at] === step)) return this;
    const [from, at] = [item.slice(0, -1), Number(item.at(-1))];
    const sameList = samePath(from, list);
    if (sameList && (index === at || index === at + 1)) return this;
    const value = this.at(item);
    if (/(?:^|\s)#/.test(this.linesOf(item) ?? "")) {
      // A comment needs a line of its own, which a list written on one line has none for.
      const opened = this.opened(list);
      if (opened !== this) return opened.move(item, list, index);
    }
    const target = this.at(list);
    const half = this.holding(false);
    let inserted: DashboardDocument;
    if (target === undefined) inserted = half.set(list, [value]);
    else if (!Array.isArray(target) || target.length === 0) inserted = half.edited(withValue(this.value, list, [value]) as Mapping, this.replacing(list, [value], this.linesOf(item)));
    else inserted = half.edited(withInserted(this.value, list, index, value) as Mapping, this.inserting(list, index, { value, lines: this.linesOf(item) }));
    const left = shifted(item, list, index);
    const moved = inserted.holding(true).remove(left).placed(this.places.moved(item, [...list, Array.isArray(target) ? Math.min(index, target.length) : 0]).removed(left));
    return moved.losing(moved.losesComments || commentsIn(moved.text) < commentsIn(this.text));
  }

  /** What stands at `from` put as it is written where a map holds one thing, in place of that; the item `holder` it was in goes. */
  moveInto(from: Path, holder: Path, into: Path): DashboardDocument {
    return this.holding(false).setSource(into, this.source(from)).holding(true).remove(holder).placed(this.places.moved(from, into).removed(holder));
  }

  /** The text with its splices, held to what the edit means: where the text could not be edited in place, the document is written anew. What is removed takes its comments with it. */
  private edited(value: Mapping, splice: Splice | undefined, removes = false): DashboardDocument {
    const edited = splice && this.with(splice);
    if (edited && sameValue(edited.value, value)) return edited.losing(this.losesComments || (!removes && commentsIn(edited.text) < commentsIn(this.text)));
    return DashboardDocument.read(writtenDocument(value), this.places, this.bounded).losing(this.losesComments || commentsIn(this.text) > 0);
  }

  /** The document a splice makes; undefined where it makes none. */
  private with({ from, to, text }: Splice): DashboardDocument | undefined {
    try {
      return DashboardDocument.read(this.text.slice(0, from) + text + this.text.slice(to), this.places, this.bounded);
    } catch (error) {
      if (error instanceof DocumentError && !error.tooMuch) return undefined;
      throw error;
    }
  }

  /** The stretch a value is written in, and its lines as they stand on their own; undefined where an alias stands on the way. */
  private written(path: Path): Written | undefined {
    const place = this.itemAt(path);
    const item = place?.holder.items[place.index];
    if (!place || !item?.value) return undefined;
    const { token } = place.holder;
    const mark = markOf(token, item);
    const to = contentEnd(this.text, item.value);
    if (token.type === "flow-collection") {
      const from = mark ? mark.offset + mark.source.length : contentStart(item);
      return { from, to, afterMark: from, column: undefined, dashed: !mark, text: this.text.slice(from, to).trim() };
    }
    if (!mark) return undefined;
    const afterMark = mark.offset + mark.source.length;
    const [first, ...rest] = this.text.slice(afterMark, to).split("\n") as [string, ...string[]];
    const column = this.columnOf(token);
    const within = { to, afterMark, column, dashed: token.type === "block-seq" };
    const comment = first.trimStart().startsWith("#");
    if (rest.length > 0 && (comment || first.trim() === "")) {
      const by = Math.min(...rest.filter((line) => line.trim() !== "").map((line) => line.search(/\S/)));
      return { ...within, from: comment ? afterMark + first.length : afterMark, text: rest.map((line) => line.slice(by)).join("\n") };
    }
    const by = item.value.type.startsWith("block-") && item.value.type !== "block-scalar" && item.value.offset < afterMark + first.length ? this.columnOf(item.value as Collection) : column;
    return { ...within, from: afterMark, text: [first.trimStart(), ...rest.map((line) => line.slice(Math.min(by, Math.max(0, line.search(/\S/)))))].join("\n") };
  }

  /** The author's own words put where a value stands; undefined where they cannot stand there, or would change more than that value. */
  private spliced(path: Path, source: string, document: Document.Parsed): DashboardDocument | undefined {
    const held = this.written(path);
    if (!held) return undefined;
    const { from, to, afterMark, column, dashed } = held;
    const words = source.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
    const commented = words.trimStart().startsWith("#");
    const block = isCollection(document.contents) && document.contents.flow !== true;
    let text: string;
    if (column === undefined) {
      if (block || words.includes("\n") || commentsIn(words) > 0) return undefined;
      text = `${dashed ? "" : " "}${words.trim()}`;
    } else if (block || commented || from !== afterMark) {
      const lines = `\n${indented(words, column + 2)}`;
      text = dashed && !commented && from === afterMark ? afterDash(lines) : lines;
    } else text = ` ${indented(words.trimStart(), column).slice(column)}`;
    const edited = this.with({ from, to, text });
    if (!edited || !sameValue(edited.value, withValue(this.value, path, edited.at(path)))) return undefined;
    try {
      if (!sameValue(edited.at(path), valueOf(document, source))) return undefined;
    } catch (error) {
      // What an alias stands for is written elsewhere in the document.
      if (!(error instanceof DocumentError)) throw error;
    }
    return edited.losing(this.losesComments);
  }

  /** The list or map at a path, as its text is made up; undefined where an alias stands on the way. */
  private collection(path: Path): { token: Collection; items: Item[] } | undefined {
    let node: unknown = this.parsed.contents;
    for (const step of path) {
      if (!isCollection(node)) return undefined;
      node = node.get(step, true);
    }
    if (!isCollection(node) || isAlias(node)) return undefined;
    const token = (node as { srcToken?: CST.Token }).srcToken;
    if (!token || !("items" in token)) return undefined;
    return { token: token as Collection, items: (token.items as Item[]).filter((item) => item.key !== undefined || item.value !== undefined || item.sep !== undefined) };
  }

  /** The same document with the list at a path, and what holds it, in lines of their own where they were written on one. */
  private opened(list: Path): DashboardDocument {
    const depth = list.findIndex((_, at) => this.collection(list.slice(0, at + 1))?.token.type === "flow-collection") + 1;
    const path = list.slice(0, depth);
    const place = depth === 0 ? undefined : this.itemAt(path);
    const mark = place && markOf(place.holder.token, place.holder.items[place.index]!);
    const { value } = place?.holder.items[place.index] ?? {};
    if (!place || !mark || !value || (depth === list.length && this.collection(list)!.items.length === 0)) return this;
    const { token } = place.holder;
    const lines = this.inLines(path, list.slice(depth), this.columnOf(token) + 2);
    const opened = this.with({ from: mark.offset + mark.source.length, to: contentEnd(this.text, value), text: token.type === "block-seq" ? afterDash(lines) : lines });
    return opened && sameValue(opened.value, this.value) ? opened.losing(this.losesComments || commentsIn(opened.text) < commentsIn(this.text)) : this;
  }

  /** A list or map written on one line with each of its items on its own, and so on along `way`; every other value as it is written. */
  private inLines(path: Path, way: Path, indent: number): string {
    const { token, items } = this.collection(path)!;
    if (items.length === 0) return ` ${this.text.slice(token.offset, contentEnd(this.text, token))}`;
    const pad = " ".repeat(indent);
    const lines = items.map((item, index) => {
      const key = item.key ? this.text.slice(item.key.offset, contentEnd(this.text, item.key)) : undefined;
      const step = key === undefined ? index : plainKey(key);
      const from = key === undefined ? contentStart(item) : markOf(token, item)?.offset;
      const plain = from === undefined || !item.value ? "" : this.text.slice(key === undefined ? from : from + 1, contentEnd(this.text, item.value)).trim();
      const child = step === way[0] && this.collection([...path, step])?.token.type === "flow-collection";
      const written = child ? this.inLines([...path, step], way.slice(1), indent + 2) : ` ${plain}`;
      return key === undefined ? `${pad}-${afterDash(written)}` : `${pad}${key}:${written}`;
    });
    return `\n${lines.join("\n")}`;
  }

  private itemAt(path: Path): { holder: { token: Collection; items: Item[] }; index: number } | undefined {
    const holder = this.collection(path.slice(0, -1));
    if (!holder) return undefined;
    const step = path.at(-1)!;
    const index = typeof step === "number" ? step : holder.items.findIndex(({ key }) => key && "source" in key && plainKey(key.source) === step);
    return index in holder.items ? { holder, index } : undefined;
  }

  /** `lines` is how the value is written already, as the lines of a block that begin at the first column. */
  private replacing(path: Path, value: unknown, lines?: string): Splice | undefined {
    const place = this.itemAt(path);
    if (!place) return this.adding(path, value);
    const { token, items } = place.holder;
    const item = items[place.index]!;
    const mark = markOf(token, item);
    if (!mark) {
      // An item of a flow list has no mark of its own.
      if (token.type !== "flow-collection" || !item.value) return undefined;
      return { from: contentStart(item), to: contentEnd(this.text, item.value), text: writtenFlow(value) };
    }
    const from = mark.offset + mark.source.length;
    const to = item.value ? contentEnd(this.text, item.value) : from;
    if (token.type === "flow-collection") return { from, to, text: ` ${writtenFlow(value)}` };
    const indent = this.columnOf(token) + 2;
    const text = lines === undefined ? writtenBlock(value, indent, token.type === "block-seq") : `\n${indented(lines, indent).trimEnd()}`;
    return { from, to, text };
  }

  /** A key a map does not have yet, after those it has. */
  private adding(path: Path, value: unknown): Splice | undefined {
    const key = path.at(-1)!;
    const map = this.collection(path.slice(0, -1));
    if (!map || typeof key === "number") return undefined;
    const { token, items } = map;
    if (token.type === "flow-collection") {
      const at = items.length === 0 ? token.start.offset + 1 : itemEnd(this.text, items.at(-1)!);
      return { from: at, to: at, text: `${items.length === 0 ? " " : ", "}${writtenFlow(key)}: ${writtenFlow(value)}${items.length === 0 ? " " : ""}` };
    }
    const column = this.columnOf(token);
    return this.lineAfter(items.at(-1)!, `${" ".repeat(column)}${writtenFlow(key)}:${writtenBlock(value, column + 2)}\n`);
  }

  private lineAfter(item: Item, line: string): Splice {
    const at = itemOffset(item) + CST.stringify(item as CST.CollectionItem).length;
    return { from: at, to: at, text: `${at > 0 && this.text[at - 1] !== "\n" ? "\n" : ""}${line}` };
  }

  private inserting(list: Path, index: number, { value, lines }: { value: unknown; lines?: string }): Splice | undefined {
    const held = this.collection(list);
    if (!held) return undefined;
    const { token, items } = held;
    if (token.type === "flow-collection") {
      if (index >= items.length) return { ...at(itemEnd(this.text, items.at(-1)!)), text: `, ${writtenFlow(value)}` };
      return { ...at(contentStart(items[index]!)), text: `${writtenFlow(value)}, ` };
    }
    const pad = " ".repeat(this.columnOf(token));
    const line = lines === undefined ? `${pad}-${writtenBlock(value, pad.length + 2, true)}\n` : indented(lines, pad.length);
    if (index >= items.length) return this.lineAfter(items.at(-1)!, line);
    const start = this.beginning(token, items, index);
    return start === undefined ? undefined : { ...at(start), text: line };
  }

  private removing(path: Path): Splice | undefined {
    const place = this.itemAt(path);
    if (!place) return undefined;
    const { holder, index } = place;
    const { token, items } = holder;
    const item = items[index]!;
    const next = items[index + 1];
    if (items.length === 1) {
      const emptied = path.length > 1 && token.type !== "flow-collection" ? this.replacing(path.slice(0, -1), token.type === "block-seq" ? [] : {}) : undefined;
      if (emptied) return emptied;
      const from = token.type === "flow-collection" ? token.start.offset : token.offset;
      return { from, to: contentEnd(this.text, token), text: token.type === "block-seq" || (token.type === "flow-collection" && token.start.source === "[") ? "[]" : "{}" };
    }
    if (index === 0 && token.type === "block-seq") {
      const from = this.beginning(token, items, 0);
      return from === undefined ? undefined : { from, to: itemOffset(next!), text: "" };
    }
    if (index === 0) return { from: contentStart(item), to: contentStart(next!), text: "" };
    if (token.type === "flow-collection") return { from: itemEnd(this.text, items[index - 1]!), to: itemEnd(this.text, item), text: "" };
    return { from: itemOffset(item), to: itemOffset(item) + CST.stringify(item as CST.CollectionItem).length, text: "" };
  }

  /** An item of a block list as its own lines, its dash at the first column; undefined where it is written otherwise. */
  private linesOf(path: Path): string | undefined {
    const place = this.itemAt(path);
    if (!place || place.holder.token.type !== "block-seq") return undefined;
    const { token } = place.holder;
    const item = place.holder.items[place.index]!;
    const column = this.columnOf(token);
    const start = this.beginning(token, place.holder.items, place.index);
    if (start === undefined) return undefined;
    const text = this.text.slice(start, itemOffset(item) + CST.stringify(item as CST.CollectionItem).length);
    const lines = (text.endsWith("\n") ? text : `${text}\n`).split("\n");
    if (lines.some((line) => line.trim() !== "" && line.slice(0, column).trim() !== "")) return undefined;
    return lines.map((line) => line.slice(column)).join("\n");
  }

  private columnOf(token: Collection): number {
    return token.offset - (this.text.lastIndexOf("\n", token.offset - 1) + 1);
  }

  /** Where the lines of an item of a block list begin, the comment above its first item among them. */
  private beginning(token: Collection, items: readonly Item[], index: number): number | undefined {
    if (index > 0) return itemOffset(items[index]!);
    let start = this.lineStart(token.offset);
    const column = this.columnOf(token);
    while (start !== undefined && start > 0) {
      const above = this.text.lastIndexOf("\n", start - 2) + 1;
      const line = this.text.slice(above, start);
      if (!line.trimStart().startsWith("#") || line.search(/\S/) < column) break;
      start = above;
    }
    return start;
  }

  /** Where the line of an offset begins, if nothing but its indentation stands before the offset. */
  private lineStart(offset: number): number | undefined {
    const start = this.text.lastIndexOf("\n", offset - 1) + 1;
    return this.text.slice(start, offset).trim() === "" ? start : undefined;
  }
}

/** What stands before the value of an item: its dash, or the colon after its key. An item of a flow list has none. */
const markOf = (token: Collection, item: Item): CST.SourceToken | undefined =>
  (token.type === "block-seq" ? item.start : (item.sep ?? [])).find(({ type }) => type === (token.type === "block-seq" ? "seq-item-ind" : "map-value-ind"));

/** Lines that begin on the line of the dash before them. */
const afterDash = (lines: string): string => lines.replace(/^\n */, " ");

const indented = (lines: string, by: number): string => lines.replace(/^(?=[^\n])/gm, " ".repeat(by));

const at = (offset: number) => ({ from: offset, to: offset });

const plainKey = (source: string): string => (/^["']/.test(source) ? source.slice(1, -1) : source);

const itemOffset = ({ start, key, sep, value }: Item): number => (start[0] ?? key ?? sep?.[0] ?? value)!.offset;

/** Where an item's own words begin, past the line breaks, indentation, comments and comma before them. */
function contentStart({ start, key, sep, value }: Item): number {
  const own = start.find(({ type }) => !["space", "newline", "comment", "comma"].includes(type));
  return (own ?? key ?? sep?.[0] ?? value)!.offset;
}

const itemEnd = (text: string, item: Item): number => trimmedEnd(text, itemOffset(item) + CST.stringify(item as CST.CollectionItem).length);

/** Where a value's own words end, before the space, comment and line break after them. */
function contentEnd(text: string, token: CST.Token): number {
  if ("source" in token && token.type !== "block-scalar") return token.offset + token.source.length;
  if (token.type === "flow-collection") {
    const close = token.end.find(({ type }) => type === "flow-map-end" || type === "flow-seq-end")!;
    return close.offset + close.source.length;
  }
  return trimmedEnd(text, token.offset + CST.stringify(token).length);
}

function trimmedEnd(text: string, end: number): number {
  let to = end;
  while (to > 0 && /\s/.test(text[to - 1]!)) to -= 1;
  return to;
}

type Held = Record<string | number, unknown>;

function withValue(root: unknown, [step, ...rest]: Path, value: unknown): unknown {
  if (step === undefined) return value;
  const next = withValue((root as Held)[step], rest, value);
  return Array.isArray(root) ? root.map((item, index) => (index === step ? next : item)) : { ...(root as Held), [step]: next };
}

function withoutValue(root: unknown, path: Path): unknown {
  const holder = path.slice(0, -1).reduce<unknown>((value, step) => (value as Held)[step], root);
  const last = path.at(-1)!;
  const left = Array.isArray(holder) ? holder.filter((_, index) => index !== last) : Object.fromEntries(Object.entries(holder as Held).filter(([key]) => key !== last));
  return withValue(root, path.slice(0, -1), left);
}

function withInserted(root: unknown, list: Path, index: number, value: unknown): unknown {
  const items = list.reduce<unknown>((held, step) => (held as Held)[step], root) as unknown[];
  return withValue(root, list, [...items.slice(0, index), value, ...items.slice(index)]);
}
