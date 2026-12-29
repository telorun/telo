/** A value a document writes with a tag, `!cel "row.region"`: `source` is what stands behind it. */
export class Expression {
  constructor(
    readonly tag: string,
    readonly source: string,
  ) {}
}

export const cel = (source: string): Expression => new Expression("cel", source);

export type Mapping = Readonly<Record<string, unknown>>;

export const isMapping = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Expression);

/** Widest line a list or a map is written on. */
const WIDTH = 100;

/** What YAML reads as something other than the text it is. */
const RESERVED = /^(?:~|null|true|false|yes|no|on|off)$/i;
const PLAIN = /^[\p{L}_][\p{L}\p{N}_./-]*(?: [\p{L}\p{N}_./-]+)*$/u;

function scalar(value: unknown): string {
  if (value instanceof Expression) return `!${value.tag} ${JSON.stringify(value.source)}`;
  if (typeof value === "string") return PLAIN.test(value) && !RESERVED.test(value) ? value : JSON.stringify(value);
  return value === null || value === undefined ? "null" : String(value);
}

const entriesOf = (value: Mapping): [string, unknown][] => Object.entries(value).filter(([, member]) => member !== undefined);

/** Panels, and a place for them, stand on lines of their own: comments can be written beside them. */
const HOLDS_PANELS = /\b(?:panel: \{|cells: \[)/;

/** A value on one line. */
export function writtenFlow(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(writtenFlow).join(", ")}]`;
  if (!isMapping(value)) return scalar(value);
  const entries = entriesOf(value);
  return entries.length === 0 ? "{}" : `{ ${entries.map(([key, member]) => `${scalar(key)}: ${writtenFlow(member)}`).join(", ")} }`;
}

/** A text of several lines as a block, where YAML gives it back unchanged. */
function literal(value: unknown, pad: string): string | undefined {
  if (typeof value !== "string" || !value.includes("\n") || /^[\s]|[^\n\P{C}]|\n\n$/u.test(value)) return undefined;
  const ended = value.endsWith("\n");
  const lines = (ended ? value.slice(0, -1) : value).split("\n");
  return `${ended ? "|" : "|-"}\n${lines.map((line) => (line === "" ? "" : pad + line)).join("\n")}`;
}

/**
 * A value as it stands after `key:` or `-` in a block, beginning with the space
 * or line break that sets it apart. `indent` is how deep its own lines stand; a
 * map of a list begins on the line of its dash (`dashed`).
 */
export function writtenBlock(value: unknown, indent: number, dashed = false): string {
  const pad = " ".repeat(indent);
  const block = literal(value, pad);
  if (block !== undefined) return ` ${block}`;
  const flow = writtenFlow(value);
  const collection = Array.isArray(value) ? value.length > 0 : isMapping(value) && entriesOf(value).length > 0;
  if (!collection || (flow.length + indent <= WIDTH && !HOLDS_PANELS.test(flow) && !holdsLines(value))) return ` ${flow}`;
  const lines = Array.isArray(value)
    ? value.map((item) => `-${writtenBlock(item, indent + 2, true)}`)
    : entriesOf(value as Mapping).map(([key, member]) => `${scalar(key)}:${writtenBlock(member, indent + 2)}`);
  return `${dashed ? " " : `\n${pad}`}${lines.join(`\n${pad}`)}`;
}

const holdsLines = (value: unknown): boolean =>
  typeof value === "string" ? value.includes("\n") : Array.isArray(value) ? value.some(holdsLines) : isMapping(value) && Object.values(value).some(holdsLines);

/** A whole document. */
export const writtenDocument = (value: Mapping): string =>
  entriesOf(value)
    .map(([key, member]) => `${scalar(key)}:${writtenBlock(member, 2)}\n`)
    .join("");

/** Whether two values of documents are the same, whatever they were written as. */
export function sameValue(one: unknown, other: unknown): boolean {
  if (one === other) return true;
  if (one instanceof Expression || other instanceof Expression) return one instanceof Expression && other instanceof Expression && one.tag === other.tag && one.source === other.source;
  if (Array.isArray(one)) return Array.isArray(other) && one.length === other.length && one.every((item, index) => sameValue(item, other[index]));
  if (!isMapping(one) || !isMapping(other)) return false;
  const [mine, theirs] = [entriesOf(one), entriesOf(other)];
  return mine.length === theirs.length && mine.every(([key, member]) => Object.hasOwn(other, key) && sameValue(member, other[key]));
}
