import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// `subagentPart` is AgentStreamPart less what only the parts about a subagent carry.
// It is written field by field, so this holds it to the shape it restates.

it("types `subagentPart` as every other part of AgentStreamPart", () => {
  const part = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), {
    logLevel: "silent",
  })
    .map((doc) => doc.toJS())
    .find((doc) => doc?.metadata?.name === "AgentStreamPart").schema;
  const { type, ...fields } = part.properties.subagentPart.properties;

  expect(type.enum).toEqual(part.properties.type.enum.filter((name: string) => !name.startsWith("subagent-")));
  expect(fields).toEqual(
    Object.fromEntries(
      Object.keys(part.properties)
        .filter((name) => !["type", "subagentRun", "subagentPart"].includes(name))
        .map((name) => [name, { $ref: `telo://Self/AgentStreamPart#/properties/${name}` }]),
    ),
  );
});
