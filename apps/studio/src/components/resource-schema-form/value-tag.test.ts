import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { moduleFilesLegalAt, offeredValueTags, tagOf, tagSourceOf } from "./value-tag";

const ids = (prop: Record<string, unknown>, evalMode: "compile" | "runtime" | null) =>
  offeredValueTags(prop, evalMode).map((o) => o.id);

describe("offeredValueTags", () => {
  it("offers the slot-typed tags only where the field is CEL-eligible", () => {
    // Outside an eval field the value would never be evaluated — which the
    // analyzer reports as CEL_IN_NON_EVAL_FIELD.
    expect(ids({ type: "string" }, "compile")).toContain("cel");
    expect(ids({ type: "string" }, "compile")).toContain("literal");
    expect(ids({ type: "string" }, null)).not.toContain("cel");
    expect(ids({ type: "string" }, null)).not.toContain("literal");
  });

  it("offers !interpolate only at an evaluated slot a string satisfies", () => {
    expect(ids({ type: "string" }, "runtime")).toContain("interpolate");
    expect(ids({ type: "integer" }, "runtime")).not.toContain("interpolate");
    expect(ids({ type: "string" }, null)).not.toContain("interpolate");
  });

  it("offers an embed where its produced type satisfies the slot", () => {
    expect(ids({ type: "string" }, null)).toEqual(["include-text"]);
    expect(ids({ "x-telo-type": "Telo.Bytes" }, null)).toEqual(["include-bytes"]);
    expect(ids({ type: "string", "x-telo-type": "Telo.HostPath" }, null)).toContain("module-path");
  });

  it("keeps a byte embed off a string slot and text off a byte slot", () => {
    // The property the produced-type seam exists to give, checked with the
    // analyzer's own comparator rather than a second rule here.
    expect(ids({ type: "string" }, null)).not.toContain("include-bytes");
    expect(ids({ "x-telo-type": "Telo.Bytes" }, null)).not.toContain("include-text");
  });

  it("offers the file embeds at a slot that declares no type, and a location only on a host path", () => {
    expect(ids({}, null).sort()).toEqual(["include-bytes", "include-text"]);
  });

  it("offers no module-file tag where the document is never instantiated", () => {
    const hostPath = { type: "string", "x-telo-type": "Telo.HostPath" };
    expect(offeredValueTags(hostPath, null, false, false).map((o) => o.id)).toEqual([]);
    expect(offeredValueTags({ type: "string" }, "compile", false, false).map((o) => o.id)).toContain(
      "cel",
    );
  });

  it("never offers `ref` or `sql`", () => {
    // `!ref` names a resource rather than producing a value, and a ref slot is
    // dispatched to the reference picker long before this. `!sql` has no widget
    // until the renderer consumes `engine.language`.
    const everywhere = [...ids({}, "runtime"), ...ids({ type: "string" }, "compile")];
    expect(everywhere).not.toContain("ref");
    expect(everywhere).not.toContain("sql");
  });

  it("describes every tag it offers", () => {
    for (const option of offeredValueTags({ type: "string" }, "compile")) {
      expect(option.label.startsWith("!")).toBe(true);
      expect(option.hint.length).toBeGreaterThan(0);
      expect(["expression", "path"]).toContain(option.editor);
    }
  });
});

describe("moduleFilesLegalAt", () => {
  const app = { kind: "Telo.Application", name: "App" };

  it("refuses a module document's own fields", () => {
    expect(moduleFilesLegalAt(app, {}, "ports.http.env")).toBe(false);
  });

  it("admits the positions the analyzer resolves, and any resource's fields", () => {
    const fields = { needs: { db: { kind: "Telo.DurableDirectory", parameters: {} } } };
    expect(moduleFilesLegalAt(app, fields, "needs.db.parameters.size")).toBe(true);
    expect(moduleFilesLegalAt({ kind: "Http.Api", name: "api" }, {}, "ports.http.env")).toBe(true);
    expect(moduleFilesLegalAt(undefined, undefined, "x")).toBe(true);
  });
});

describe("reading a written value", () => {
  it("reports the tag and its source", () => {
    const value = makeTaggedSentinel("cel", "variables.port");
    expect(tagOf(value)).toBe("cel");
    expect(tagSourceOf(value)).toBe("variables.port");
  });

  it("reads a raw `${{ }}` string as UNTAGGED, because that is what it is", () => {
    // It is the spelling manifests must never carry — the formatter rewrites it
    // and the round trip has mangled it into a broken `!ref`. Showing it as
    // untagged is what lets the picker offer to write the tag.
    expect(tagOf("${{ variables.port }}")).toBeNull();
    expect(tagSourceOf("${{ variables.port }}")).toBe("${{ variables.port }}");
  });

  it("reports no source for a non-string plain value", () => {
    expect(tagOf(8080)).toBeNull();
    expect(tagSourceOf(8080)).toBe("");
  });
});
