import { withSchemaFragments } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { expect, it } from "vitest";
import { observeSettledCopies, settleResourceTexts, TextProvenance, WrittenFields } from "../src/text-records.js";

// Counted, never timed: the members copied while the texts of one mapping are settled.
it("twice the texts of a mapping copy at most 2.2 times the members", () => {
  const schema = withSchemaFragments({
    type: "object",
    properties: { notes: { type: "object", additionalProperties: { $ref: "telo://manifest#/$defs/Text" } } },
  });
  const copiedFor = (count: number) => {
    const notes = Object.fromEntries(Array.from({ length: count }, (_, i) => [`note${i}`, i % 2 ? "" : "Open"]));
    let copied = 0;
    const stop = observeSettledCopies((members) => (copied += members));
    try {
      const settled = settleResourceTexts(
        { kind: "Acme.Board", metadata: { name: "board" }, notes } as unknown as ResourceManifest,
        { label: "Acme.Board/board", resolveRef: () => undefined, schema },
        TextProvenance.of({ lang: "en", computed: false }),
        true,
        new WrittenFields([]),
      );
      expect((settled!.copy!.resource as unknown as { notes: unknown }).notes).toEqual(
        Object.fromEntries(Object.entries(notes).map(([name, text]) => [name, { text, context: null, lang: "en", computed: false }])),
      );
      return copied;
    } finally {
      stop();
    }
  };
  const once = copiedFor(50);
  expect(once).toBeGreaterThan(0);
  expect(copiedFor(100) / once).toBeLessThanOrEqual(2.2);
});
