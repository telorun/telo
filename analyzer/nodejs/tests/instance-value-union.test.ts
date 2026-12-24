import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

describe("a union refused beside an instance value", () => {
  it("is decided without reading the instance's own members", () => {
    const duration = { "x-telo-type": "Telo.Duration", type: "object", additionalProperties: false };
    const findings = new StaticAnalyzer()
      .analyze(
        withSyntheticPositions([
          {
            kind: "Telo.Definition",
            metadata: { name: "Timer", module: "test" },
            extends: "Telo.Operation",
            schema: {
              type: "object",
              properties: {
                schedule: {
                  anyOf: [
                    {
                      type: "object",
                      additionalProperties: false,
                      required: ["mode", "every", "label"],
                      properties: { mode: { const: "repeat" }, every: duration, label: { type: "string" } },
                    },
                    {
                      type: "object",
                      additionalProperties: false,
                      required: ["mode", "at"],
                      properties: { mode: { const: "once" }, at: { type: "string" } },
                    },
                  ],
                },
              },
            },
          },
          { kind: "test.Timer", metadata: { name: "poll", module: "test" }, schedule: { mode: "repeat", every: "5s" } },
        ] as unknown as ResourceManifest[]),
      )
      .filter((diagnostic) => diagnostic.code === "SCHEMA_VIOLATION");
    expect(findings.map((finding) => [finding.message, (finding.data as { path?: string }).path])).toEqual([
      ["test.Timer/poll: /schedule is missing required property 'label'", "schedule.label"],
    ]);
  });
});
