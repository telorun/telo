import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { declarableRoles } from "@telorun/analyzer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/** Each roster entry → the roles a slot naming it accepts, which every
 *  runtime answers identically (`analyzer/role-conformance/`). */
const SLOT_VECTORS = JSON.parse(
  readFileSync(new URL("../../../analyzer/role-conformance/vectors.json", import.meta.url), "utf-8"),
).slots as Array<{ name: string; accepts: string[] }>;

/** Every role that can open a zone: a callable receives no invocation context,
 *  so the kernel refuses one that declares a zone slot. */
const ROLES = declarableRoles().filter((role) => role !== "Telo.Callable");
const short = (entry: string): string => entry.slice("Telo.".length);

/** `Holds<Role>` opens a zone of its own kind around `body`; `Needs<Entry>`
 *  requires a zone naming that roster entry and reports the one that answered. */
const LIBRARY = [
  `kind: Telo.Library
metadata: { name: Acme }
exports:
  kinds: [${[...ROLES.map((r) => `Holds${short(r)}`), ...SLOT_VECTORS.map((v) => `Needs${short(v.name)}`)].join(", ")}]
files: ["nodejs/*.mjs"]
`,
  ...ROLES.map(
    (role) => `kind: Telo.Definition
metadata: { name: Holds${short(role)} }
extends: ${role}
controllers: ["pkg:telo/local/js?path=./nodejs/zones.mjs#holder"]
schema:
  type: object
  additionalProperties: false
  properties:
    body:
      x-telo-ref: { kind: Telo.Operation, use: call }
      x-telo-provides-zone: true
`,
  ),
  ...SLOT_VECTORS.map(
    ({ name }) => `kind: Telo.Definition
metadata: { name: Needs${short(name)} }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./nodejs/zones.mjs#requirer"]
schema:
  type: object
  additionalProperties: false
  x-telo-requires-zone: ${name}
`,
  ),
].join("---\n");

/** Every holder opens its zone once, in `init()` — whatever its role, so no
 *  role needs a dispatch the kernel would not make — and records what the
 *  requirer answered, or the code it was refused with, under its own name. */
const CONTROLLERS = `
const outcomes = (globalThis.__teloZoneOutcomes ??= new Map());
export const holder = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    const entry = async () => undefined;
    return {
      async init() {
        try {
          const answer = await ctx.withZone("body", (zone) => ctx.invokeResolved("", "body", resource.body, {}, zone));
          outcomes.set(resource.metadata.name, answer);
        } catch (err) {
          outcomes.set(resource.metadata.name, { refused: err.code });
        }
      },
      invoke: entry,
      run: entry,
      provide: entry,
      write: entry,
      call: () => undefined,
      snapshot: () => ({}),
    };
  },
};

export const requirer = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      async invoke(inputs, invokeCtx) {
        return { zone: ctx.requireZone(invokeCtx).kind };
      },
      snapshot: () => ({}),
    };
  },
};
`;

const holderName = (role: string, entry: string): string => `Holds${short(role)}For${short(entry)}`;

/** Every role's holder around every entry's requirer, `targets` booting some. */
function application(targets: string): string {
  return [
    `kind: Telo.Application
metadata: { name: Probe }
imports: { Acme: ./library }
${targets}`,
    ...SLOT_VECTORS.map(({ name }) => `kind: Acme.Needs${short(name)}\nmetadata: { name: needs${short(name)} }\n`),
    ...SLOT_VECTORS.flatMap(({ name }) =>
      ROLES.map(
        (role) => `kind: Acme.Holds${short(role)}
metadata: { name: ${holderName(role, name)} }
body: !ref needs${short(name)}
`,
      ),
    ),
  ].join("---\n");
}

/**
 * A zone requirement naming a roster entry is discharged by an open zone whose
 * provider's role falls under it, rather than by an `extends:` chain no role is
 * on — and `telo check`, which the load runs, gives the same answer.
 */
describe("a zone requirement naming a roster entry", () => {
  let dir: string;

  const load = async (file: string): Promise<Kernel> => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await kernel.load(path.join(dir, file));
    return kernel;
  };

  beforeAll(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-zone-roles-")));
    await fs.mkdir(path.join(dir, "library/nodejs"), { recursive: true });
    await fs.writeFile(path.join(dir, "library/telo.yaml"), LIBRARY);
    await fs.writeFile(path.join(dir, "library/nodejs/zones.mjs"), CONTROLLERS);
    await fs.writeFile(path.join(dir, "telo.yaml"), application(""));
  });

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("accepts at run exactly the roles each slot vector lists", async () => {
    const outcomes = ((globalThis as { __teloZoneOutcomes?: Map<string, unknown> }).__teloZoneOutcomes ??= new Map());
    outcomes.clear();
    const kernel = await load("telo.yaml");
    await kernel.boot();
    for (const { name, accepts } of SLOT_VECTORS) {
      for (const role of ROLES) {
        const at = `${role} zone at a requirement naming ${name}`;
        expect(outcomes.get(holderName(role, name)), at).toEqual(
          accepts.includes(role) ? { zone: `Acme.Holds${short(role)}` } : { refused: "ERR_ZONE_REQUIRED" },
        );
      }
    }
    await kernel.teardown();
  });

  // The roles `targets:` can start, against one entry of two roles and one of one.
  it.each(
    ["Telo.Executable", "Telo.Service"].flatMap((entry) =>
      ["Telo.Operation", "Telo.Task", "Telo.Service"].map((role) => ({ entry, role })),
    ),
  )("answers a booted $role zone at $entry the same way at load", async ({ entry, role }) => {
    const holder = holderName(role, entry);
    const target = role === "Telo.Operation" ? `{ name: start, invoke: !ref ${holder} }` : `!ref ${holder}`;
    const file = `${holder}.yaml`;
    await fs.writeFile(path.join(dir, file), application(`targets: [${target}]\n`));

    const accepted = SLOT_VECTORS.find((v) => v.name === entry)!.accepts.includes(role);
    if (accepted) {
      const kernel = await load(file);
      await kernel.teardown();
    } else {
      await expect(load(file)).rejects.toMatchObject({
        code: "ERR_MANIFEST_VALIDATION_FAILED",
        diagnostics: expect.arrayContaining([expect.objectContaining({ code: "ZONE_REQUIREMENT_UNSATISFIED" })]),
      });
    }
  });
});
