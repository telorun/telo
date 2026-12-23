import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { OPERATIONS } from "../src/index.js";

// Hosts, bridges and the wire read the table; authors read the manifest.
it("lists every operation kind of the manifest, `journaled` exactly where the kind takes `replay`", () => {
  const manifest = readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8");
  const kinds = manifest
    .split("\n---\n")
    .filter((document) => document.includes("extends: Self.HostOperation"))
    .map((document) => ({
      kind: /^ {2}name: (\w+)$/m.exec(document)![1]!,
      journaled: document.includes('replay: { $ref: "telo://Self/StepReplay" }'),
    }))
    // What opens a session, or ends one, is no operation of an open one.
    .filter(({ kind }) => !["OpenSession", "CloseSession", "RenderPage"].includes(kind));
  expect(OPERATIONS.map(({ kind, journaled }) => ({ kind, journaled })).sort(byKind)).toEqual(kinds.sort(byKind));
  for (const { operation, kind } of OPERATIONS) {
    expect(operation).toBe(kind.replace(/\B[A-Z]/g, (letter) => `-${letter}`).toLowerCase());
  }
});

const byKind = (a: { kind: string }, b: { kind: string }): number => a.kind.localeCompare(b.kind);
