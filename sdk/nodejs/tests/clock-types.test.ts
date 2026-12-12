import * as path from "path";
import ts from "typescript";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Type errors a fixture produces under strict checking; an unused `@ts-expect-error` is one. */
function typeErrors(fixture: string): string[] {
  const file = path.join(here, "__fixtures__/clock-types", fixture);
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    skipLibCheck: true,
  });
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file !== undefined && path.normalize(d.file.fileName) === path.normalize(file))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("the clock a cancellation source and a step context run on", () => {
  it("is required: omitting it fails to type-check", () => {
    expect(typeErrors("clock-required.ts")).toEqual([]);
  });
});
