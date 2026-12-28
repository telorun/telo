import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Kernel, LocalFileSource } from "@telorun/kernel";
import { check } from "../src/commands/check.js";
import { createLogger, formatDiagnostics } from "../src/logger.js";
import { Output, installOutput } from "../src/output.js";

const LIBRARY = `kind: Telo.Library
metadata: { name: Acme, version: 1.0.0 }
exports: { kinds: [Table, Page] }
---
kind: Telo.Definition
metadata: { name: Table }
extends: Telo.Provider
controllers: ["pkg:npm/acme@1.0.0#Table"]
schema:
  type: object
  additionalProperties: false
  properties: { columns: { type: array, items: { type: string } }, key: { type: string } }
  x-telo-resource-rules:
    - { condition: !cel "self.key in self.columns", code: ACME_KEY_UNKNOWN, message: names no column. }
  x-telo-referrer-rules:
    - { referrer: Self.Page, condition: !cel "referrer.sort in self.columns", code: ACME_SORT_UNKNOWN, message: is sorted by no column. }
---
kind: Telo.Definition
metadata: { name: Page }
extends: Telo.Provider
controllers: ["pkg:npm/acme@1.0.0#Page"]
schema:
  type: object
  additionalProperties: false
  properties: { sort: { type: string }, table: { x-telo-ref: { kind: Self.Table, use: schema } } }
`;
const APPLICATION = `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { Acme: ./acme }
---
kind: Acme.Table
metadata: { name: orders }
columns: [id]
key: ide
---
kind: Acme.Page
metadata: { name: page }
table: !ref orders
sort: ix
`;

let scratch: string;
let exitCode: typeof process.exitCode;
beforeEach(() => {
  exitCode = process.exitCode;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-check-rules-"));
  fs.mkdirSync(path.join(scratch, "acme"));
  fs.writeFileSync(path.join(scratch, "telo.yaml"), APPLICATION);
  fs.writeFileSync(path.join(scratch, "acme", "telo.yaml"), LIBRARY);
});
afterEach(() => {
  process.exitCode = exitCode;
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function captured(format: "json" | "text", act: () => Promise<unknown>): Promise<{ stdout: string; stderr: string }> {
  const written = { stdout: "", stderr: "" };
  const stream = (name: "stdout" | "stderr") => ({ isTTY: false, write: (text: string) => ((written[name] += text), true) });
  const restore = installOutput(new Output({ format, stdout: stream("stdout"), stderr: stream("stderr"), env: {} }));
  try {
    await act();
  } finally {
    restore();
  }
  return written;
}

const violations = (text: string) => text.split("\n").filter((line) => line.includes("_VIOLATED")).sort();

it("names each violated rule in the payload, and in one line a check and a run print alike", async () => {
  const paths = [path.join(scratch, "telo.yaml")];
  const { diagnostics } = JSON.parse((await captured("json", () => check({ paths, cacheWrite: false }))).stdout) as { diagnostics: { code: string; rule?: string }[] };
  expect(diagnostics.filter(({ code }) => code.endsWith("_VIOLATED")).map(({ code, rule }) => [code, rule]).sort()).toEqual([
    ["REFERRER_RULE_VIOLATED", "ACME_SORT_UNKNOWN"],
    ["RESOURCE_RULE_VIOLATED", "ACME_KEY_UNKNOWN"],
  ]);

  const checked = violations((await captured("text", () => check({ paths, cacheWrite: false }))).stdout);
  const ran = await captured("text", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    const refusal = await kernel.load(paths[0]!).then(() => undefined, (error: { diagnostics: never }) => error);
    formatDiagnostics(refusal!.diagnostics, createLogger(false), paths[0]!, kernel.getLoadedGraph());
  });
  expect(checked).toHaveLength(2);
  expect(violations(ran.stderr)).toEqual(checked);
});
