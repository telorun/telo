import { isMap, isScalar, isSeq, visit, type Document, type Node, type Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import { defaultRegistry } from "./builtins.js";
import { EXPANSION_TAGS, expansionTagMisuseOf, isExpansionTag, type ExpansionTagMisuse } from "./expansion-tags.js";

const CORE = "tag:yaml.org,2002:";

/** YAML's core tags on a scalar, each with the value its text must read as. */
const CORE_SCALAR_TAGS: ReadonlyMap<string, (value: unknown) => boolean> = new Map<string, (value: unknown) => boolean>([
  ["bool", (value) => typeof value === "boolean"],
  ["float", (value) => typeof value === "number" || typeof value === "bigint"],
  ["int", (value) => typeof value === "number" || typeof value === "bigint"],
  ["null", (value) => value === null],
  ["str", () => true],
]);

/** The tags of YAML's core schema a manifest may write, as written, sorted. */
export const YAML_TAGS: readonly string[] = [...CORE_SCALAR_TAGS.keys(), "map", "seq"].sort().map((name) => `!!${name}`);

/** Telo's own tags as written — every registered engine's and the expansion tags' — sorted. */
export function teloTags(): string[] {
  return [...defaultRegistry().list().map((engine) => engine.name), ...EXPANSION_TAGS].sort().map((name) => `!${name}`);
}

/** Why a tag is refused: one no loader reads, or one it reads written where it cannot stand. */
export type TagProblem = "unknown" | "on-list" | "on-mapping" | "on-key" | "unfit";

export interface TagFinding {
  /** The tag as written: `!x`, `!!x` or `!<uri>`. */
  readonly tag: string;
  readonly problem: TagProblem;
  /** The tagged value or key. */
  readonly node: Node;
}

/** What one document's tags are refused for, in the document's order. */
export interface DocumentTagFindings {
  readonly refusals: readonly TagFinding[];
  readonly expansion: readonly ExpansionTagMisuse[];
}

/** Every tag of one parsed document that a loader refuses — what no loaded tree
 *  can show, since a refused tag loads as the bare value. Reported at load by
 *  every loader. */
export function documentTagFindings(document: Document): DocumentTagFindings {
  const refusals: TagFinding[] = [];
  const expansion: ExpansionTagMisuse[] = [];
  const registry = defaultRegistry();
  visit(document, (place, node) => {
    if (!isScalar(node) && !isSeq(node) && !isMap(node)) return;
    const misuse = expansionTagMisuseOf(node);
    if (misuse) expansion.push(misuse);
    const { tag } = node;
    if (!tag || tag === "!") return;
    const problem = tagProblem(node, tag, place === "key", (name) => registry.has(name));
    if (problem) refusals.push({ tag: written(tag), problem, node });
  });
  return { refusals, expansion };
}

function tagProblem(
  node: Scalar | YAMLMap | YAMLSeq,
  tag: string,
  isKey: boolean,
  isEngine: (name: string) => boolean,
): TagProblem | undefined {
  if (tag.startsWith(CORE)) {
    const name = tag.slice(CORE.length);
    if (name === "map") return isMap(node) ? undefined : "unfit";
    if (name === "seq") return isSeq(node) ? undefined : "unfit";
    const reads = CORE_SCALAR_TAGS.get(name);
    if (!reads) return "unknown";
    return isScalar(node) && reads(node.value) ? undefined : "unfit";
  }
  if (!tag.startsWith("!")) return "unknown";
  const name = tag.slice(1);
  if (isExpansionTag(name)) return undefined;
  if (!isEngine(name)) return "unknown";
  if (isKey) return "on-key";
  if (isSeq(node)) return "on-list";
  return isMap(node) ? "on-mapping" : undefined;
}

function written(tag: string): string {
  if (tag.startsWith(CORE)) return `!!${tag.slice(CORE.length)}`;
  return tag.startsWith("!") ? tag : `!<${tag}>`;
}
