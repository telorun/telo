import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * The scope of `ctx.controllerMeter` is the module DECLARING the kind, read off
 * its registered definition: a kind reached through a library re-exporting it
 * (`Api.Probe` for `MeterDomain.Probe`) records under the owner, never under the
 * alias it is spelled through, and a kind no definition declares is a fault.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/meter-scope/app/telo.yaml");

describe("the module a kind's meter is scoped to", () => {
  it("is the module declaring a re-exported kind, not the alias spelling it", async () => {
    const chunks: string[] = [];
    const stdout = { write: (chunk: string) => void chunks.push(String(chunk)) } as never;
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, stdout });
    await kernel.load(APP);
    await kernel.boot();
    try {
      await kernel.invoke("MeterDomain.Probe.probe", {});
      expect(() => kernel.moduleIdentityDeclaringKind("Nowhere.Probe")).toThrow(
        expect.objectContaining({ code: "ERR_FATAL" }),
      );
    } finally {
      await kernel.teardown();
    }
    const scopes = chunks
      .join("")
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, any>)
      .filter((record) => record.event_name === "telo.metric" && record.msg === "acme.scope.own")
      .map((record) => record.attributes["telo.metric.scope"]);
    expect(scopes.length).toBeGreaterThan(0);
    expect(new Set(scopes)).toEqual(new Set(["MeterDomain"]));
  }, 120_000);
});
