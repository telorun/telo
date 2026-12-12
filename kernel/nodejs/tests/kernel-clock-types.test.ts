import * as path from "path";
import ts from "typescript";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Type errors in a fixture alone under the package's own options; an unused `@ts-expect-error` is one. */
function typeErrors(fixture: string): string[] {
  const file = path.join(here, "__fixtures__/kernel-clock-types", fixture);
  const config = ts.getParsedCommandLineOfConfigFile(path.join(here, "../tsconfig.json"), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  })!;
  const program = ts.createProgram([file], { ...config.options, noEmit: true, rootDir: undefined });
  const source = program.getSourceFile(file)!;
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, "\n"),
  );
}

describe("the clock a host gives a kernel", () => {
  it("is a VirtualClock: a bare Clock fails to type-check", () => {
    expect(typeErrors("virtual-clock-required.ts")).toEqual([]);
  }, 60_000);
});
