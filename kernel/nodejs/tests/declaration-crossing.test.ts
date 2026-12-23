import type { DeclarationCrossing } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { declarationScopeOf } from "../src/declaration-scope.js";
import { outermostDeclarationOf } from "../src/instance-declaration.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { crossedInstance, crossReferences, type WrittenScope } from "../src/reference-crossing.js";

// The analysis's crossing reaches the declaration the kernel's runtime
// crossing reaches, hop kind by hop kind, from the same declaration of record.

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "../../../tests/__fixtures__/declaration-crossing/app/telo.yaml");

/** What a crossing reached: a body entry by its entry and whether it shares the
 *  starting probe's template instance, a scope member by its holder, anything
 *  else by its module. */
type Reached =
  | { kind: string; name: string; module: string }
  | { kind: string; name: string; sameBody: boolean }
  | { kind: string; name: string; scope: string }
  | null;

/** Each probe by label, with the pointers crossed from it and what each reaches. */
const CASES: Record<string, Record<string, Reached | "generated">> = {
  // An exported instance, crossed into its library.
  viaExport: {
    "/target": { kind: "Acme.Store", name: "sharedStore", module: "Acme" },
    "/target/connection": { kind: "Base.Connection", name: "sharedDb", module: "Acme" },
  },
  // An exported instance, then the resource input it holds: a chain of two.
  viaChain: {
    "/target/connection": { kind: "Base.Connection", name: "appDb", module: "CrossingApp" },
  },
  // A library's own declaration whose resource input the application supplied.
  inputProbe: {
    "/target": { kind: "Acme.Store", name: "inputStore", module: "Acme" },
    "/target/connection": { kind: "Base.Connection", name: "appDb", module: "CrossingApp" },
  },
  // An extracted inline declaration.
  viaInline: {
    "/target": "generated",
    "/target/connection": { kind: "Base.Connection", name: "appDb", module: "CrossingApp" },
  },
  // A template sibling, then what the consumer handed the template.
  pair: {
    "/target": { kind: "Acme.Store", name: "store", sameBody: true },
    "/target/connection": { kind: "Base.Connection", name: "appDb", module: "CrossingApp" },
  },
  // The same through a template nested in another.
  outer: {
    "/target": { kind: "Acme.Store", name: "store", sameBody: true },
    "/target/connection": { kind: "Base.Connection", name: "appDb", module: "CrossingApp" },
  },
  // A scope member.
  scoped: {
    "/target": { kind: "Acme.Store", name: "localStore", scope: "scoped" },
    "/target/connection": { kind: "Base.Connection", name: "appDb", module: "CrossingApp" },
  },
};

const canonicalKind = (declaration: ResourceManifest): string => {
  const module = (declaration.metadata as { module?: string }).module;
  return declaration.kind.startsWith("Self.") ? `${module}.${declaration.kind.slice(5)}` : declaration.kind;
};

let kernel: Kernel;
const runtime = new Map<string, Record<string, Reached>>();

beforeAll(async () => {
  kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  (globalThis as any).__declarationCrossingProbe = (label: string, instance: object, ctx: any) => {
    const declaration = outermostDeclarationOf(instance)!;
    const scope = ctx.owningContext as WrittenScope;
    const answers: Record<string, Reached> = {};
    for (const pointer of Object.keys(CASES[label] ?? {})) {
      const keys = pointer.slice(1).split("/");
      const crossed = crossReferences(declaration, keys, scope, (d) => kernel.readAcrossReference(d), declaration);
      const reached = crossed && outermostDeclarationOf(crossedInstance(crossed, scope));
      if (!reached) {
        answers[pointer] = null;
        continue;
      }
      const module = (reached.metadata as { module?: string }).module;
      const name = reached.metadata.name as string;
      const sameScope = declarationScopeOf(reached) === declarationScopeOf(declaration);
      // A scope member's per-run declaration carries no module: it is its holder's.
      if (module === undefined) {
        answers[pointer] = { kind: reached.kind, name, scope: sameScope ? label : "another" };
      } else {
        answers[pointer] =
          module === "Acme" && ["pair", "outer"].includes(label)
            ? { kind: canonicalKind(reached), name, sameBody: sameScope }
            : { kind: canonicalKind(reached), name, module };
      }
    }
    runtime.set(label, answers);
  };
  await kernel.load(APP);
  await kernel.boot();
  await kernel.runTargets();
});

afterAll(async () => {
  delete (globalThis as any).__declarationCrossingProbe;
  await kernel?.teardown();
});

/** The declaration of record each probe starts from, in the analysis, and the
 *  pointer to the probe inside it (a scope member is reached through its holder). */
function startOf(
  crossing: DeclarationCrossing,
  manifests: ResourceManifest[],
  label: string,
): { start: ResourceManifest; prefix: string } {
  const start = declarationOf(crossing, manifests, label);
  return { start, prefix: label === "scoped" ? "/with/1" : "" };
}

function declarationOf(crossing: DeclarationCrossing, manifests: ResourceManifest[], label: string): ResourceManifest {
  const named = (name: string, module: string) =>
    manifests.find((m) => m.metadata?.name === name && (m.metadata as { module?: string }).module === module)!;
  switch (label) {
    case "inputProbe":
      return crossing.declarationBound({ name: "inputProbe", bound: { module: "Acme" } })!;
    case "pair":
      return crossing.bodyEntry(named("pair", "CrossingApp"), ["reader"])!;
    case "outer":
      return crossing.bodyEntry(named("outer", "CrossingApp"), ["inner", "reader"])!;
    case "scoped":
      return named("scoped", "CrossingApp");
    default:
      return named(label, "CrossingApp");
  }
}

function analysed(crossing: DeclarationCrossing, start: ResourceManifest, pointer: string): Reached {
  const answer = crossing.cross(start, pointer);
  if (answer.kind === "malformed") throw new Error(answer.reason);
  if (answer.kind !== "reached") return null;
  const placement = crossing.placementOf(answer.declaration);
  if (placement.entry) {
    return {
      ...placement.entry,
      sameBody: placement.consumer === crossing.placementOf(start).consumer,
    };
  }
  const { kind, name, bound } = answer.reference;
  if (bound?.scope) return { kind, name, scope: bound.scope.holder.member };
  return { kind, name, module: bound!.module! };
}

describe("the analysis's crossing agrees with the kernel's", () => {
  for (const [label, pointers] of Object.entries(CASES)) {
    for (const [pointer, expected] of Object.entries(pointers)) {
      it(`${label} ${pointer}`, () => {
        const manifests = (kernel as any).loaded.loadTimeManifests as ResourceManifest[];
        const crossing = kernel.getAnalysisRegistry().analysisOf(manifests).crossing;
        const { start, prefix } = startOf(crossing, manifests, label);
        expect(start, `no declaration of record for ${label}`).toBeDefined();
        const atRuntime = runtime.get(label)?.[pointer];
        const statically = analysed(crossing, start, prefix + pointer);
        expect(statically).toEqual(atRuntime);
        if (expected === "generated") {
          expect(statically).toMatchObject({ kind: "Acme.Store", module: "CrossingApp" });
        } else {
          expect(statically).toEqual(expected);
        }
      });
    }
  }
});
