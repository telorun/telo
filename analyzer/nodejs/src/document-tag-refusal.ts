import { teloTags, YAML_TAGS, type TagFinding } from "@telorun/templating";
import type { ParseError } from "./loaded-types.js";
import { nearestName } from "./nearest-name.js";
import { lazyLineOffsets, offsetToPosition } from "./position-metadata.js";

/**
 * `TAG_UNKNOWN` at each tag no loader reads and `TAG_SHAPE_INVALID` at each one
 * written where it cannot stand (`documentTagFindings`, templating). The
 * document still loads, each such value as written.
 */
export function documentTagRefusals(text: string, found: ReadonlyArray<readonly TagFinding[]>): ParseError[] {
  const linesOf = lazyLineOffsets(text);
  return found.flatMap((findings, documentIndex) =>
    findings.map(({ tag, problem, node }): ParseError => {
      return {
        documentIndex,
        code: problem === "unknown" ? "TAG_UNKNOWN" : "TAG_SHAPE_INVALID",
        message: problem === "unknown" ? unknownTagMessage(tag) : misplacedTagMessage(tag, problem),
        ...(node.range
          ? {
              range: {
                start: offsetToPosition(node.range[0], linesOf()),
                end: offsetToPosition(node.range[1], linesOf()),
              },
            }
          : {}),
      };
    }),
  );
}

/** What `tag`, as written, is told when no loader reads it. */
export function unknownTagMessage(tag: string): string {
  const own = teloTags();
  const near = nearestName(
    tag.replace(/^!+/, ""),
    own.map((name) => name.slice(1)),
  );
  const lead = `'${tag}' is not a tag Telo reads.`;
  return near
    ? `${lead} Did you mean '!${near}'?`
    : `${lead} Telo's tags are ${listed(own)}, and YAML's are ${listed(YAML_TAGS)}; a plain value takes none.`;
}

function misplacedTagMessage(tag: string, problem: Exclude<TagFinding["problem"], "unknown">): string {
  switch (problem) {
    case "on-list":
    case "on-mapping":
      return (
        `'${tag}' is written on ${problem === "on-list" ? "a list" : "a mapping"}; ` +
        `it takes one text value, so quote the whole of what it holds.`
      );
    case "on-key":
      return `'${tag}' is written on a mapping's key, which is plain text; move the tag to the value, or remove it.`;
    case "unfit":
      return `'${tag}' does not fit the value it is written on; write a value of that type, or remove the tag.`;
  }
}

const listed = (names: readonly string[]): string => `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
