import type { KindSchemaResult, ViewModel } from "@telorun/editor-protocol";
import { describe, expect, it } from "vitest";
import { KindSchemaStore, type KindSchemaSource } from "../kind-schema-store";

const modelOf = (...digests: string[]): ViewModel =>
  ({
    moduleGraph: { kinds: digests.map((schemaDigest, i) => ({ id: `Acme.K${i}`, name: `K${i}`, schemaDigest })) },
  }) as unknown as ViewModel;

function sourceOf(): KindSchemaSource {
  return {
    supportsKindSchema: () => true,
    kindSchema: async (_module, kind): Promise<KindSchemaResult> => ({ kind, digest: `d-${kind}`, schema: { type: "object" } }),
  };
}

describe("the kind schema store", () => {
  it("drops a schema once no module's latest model names its digest", async () => {
    const store = new KindSchemaStore(sourceOf(), () => {});
    const heldBy = (model: ViewModel) => [...store.kindsOf(model).values()].map((k) => !!k.schema);

    const before = modelOf("d-Acme.K0");
    store.request("/a", before);
    store.request("/b", modelOf("d-Acme.K0"));
    await Promise.resolve();
    expect(heldBy(before)).toEqual([true]);

    // The module is edited: its kind's digest moves on, and /b still names the old one.
    store.request("/a", modelOf("d-new"));
    expect(heldBy(before)).toEqual([true]);
    store.request("/b", modelOf("d-new"));
    expect(heldBy(before)).toEqual([false]);
  });
});
