import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { NOOP_LOGGER, Stream } from "@telorun/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { replaceStreams } from "../src/held-streams.js";
import { refuseMismatchedHostPaths } from "../src/host-paths.js";
import { importInputShapes, registerModuleInputShapes } from "../src/module-input-shapes.js";
import { SchemaValidator } from "../src/schema-validator.js";
import { readTextEncoded } from "../src/text-encoded-values.js";

/** Every walk of the kernel's own that crosses a `$ref`: exact at the end of a chain
 *  the engine's stack could not follow, and never reading more than each reference a
 *  few times. Each is called directly, since what it costs is counted by an accessor
 *  on the test's own schema and a boot reads one schema by many walks. */

/** A hang guard, no expectation of speed. */
vi.setConfig({ testTimeout: 120_000 });

type Schema = Record<string, any>;
/** What one shape of a chain writes to lead to the next. */
type Form = "$ref" | "allOf" | "allOf twice" | "property";

const shapeId = (index: number) => `telo:Acme/S${index}`;

/** `links` shapes, each leading to the next, the last being `end`; `read` is told of each read of a `$ref`. */
function chain(links: number, form: Form, end: Schema, read?: () => void): Map<string, Schema> {
  const to = (next: number): Schema =>
    Object.defineProperty({}, "$ref", { enumerable: true, get: () => (read?.(), shapeId(next)) });
  const linkTo: Record<Form, (next: number) => Schema> = {
    $ref: to,
    allOf: (next) => ({ allOf: [to(next)] }),
    "allOf twice": (next) => ({ allOf: [to(next), to(next)] }),
    property: (next) => ({ type: "object", additionalProperties: false, properties: { next: to(next) } }),
  };
  const shapes = new Map<string, Schema>();
  for (let i = 1; i < links; i++) shapes.set(shapeId(i), linkTo[form](i + 1));
  return shapes.set(shapeId(links), end);
}

const holding = (key: string): Schema => ({ type: "object", properties: { [key]: { $ref: shapeId(1) } } });
const refusal = (run: () => void): string | undefined => {
  try {
    run();
  } catch (error) {
    return `${(error as { code?: string }).code}: ${(error as Error).message}`;
  }
  return undefined;
};

const FRAGMENT = { type: "string" };
const CLOSED = { type: "object", additionalProperties: false, properties: { size: { type: "integer" } } };

let workdir: string;
beforeAll(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-schema-walks-"));
});
afterAll(() => fs.rmSync(workdir, { recursive: true, force: true }));

/** What a validator holding `shapes` names the cache entry of a schema leading to the first of them. */
function writtenUnder(shapes: Map<string, Schema>): unknown {
  const validator = new SchemaValidator();
  for (const [id, shape] of shapes) validator.addSchema(id, shape);
  const dir = fs.mkdtempSync(path.join(workdir, "cache-"));
  validator.setCacheDir(dir);
  // A chain too long for AJV's writer is said not to be kept, under the same name.
  let unwritten: unknown;
  validator.setLogger({ ...NOOP_LOGGER, warn: (_message, attributes) => void (unwritten = attributes?.["telo.validator.hash"]) });
  const compiled = validator.compile(holding("held"));
  expect([compiled.isValid({ held: {} }), compiled.isValid({ held: 1 })]).toEqual([true, false]);
  return unwritten ?? fs.readdirSync(dir)[0]!.replace(/\.cjs$/, "");
}

interface Walk {
  readonly forms: readonly Form[];
  readonly end: Schema;
  read(shapes: Map<string, Schema>, links: number): unknown;
  answer(links: number): unknown;
}

const WALKS: Record<string, Walk> = {
  "a cold cache write": {
    forms: ["property"],
    end: CLOSED,
    read: (shapes, links) => {
      const other = new Map(shapes).set(shapeId(links), { ...CLOSED, title: "another" });
      return writtenUnder(shapes) === writtenUnder(other);
    },
    answer: () => false,
  },
  "a derived validator's own shapes": {
    forms: ["$ref", "allOf", "allOf twice", "property"],
    end: { ...CLOSED, $defs: { "telo:Size": FRAGMENT } },
    read: (shapes) => (new SchemaValidator().withShapes((id) => shapes.get(id)).getSchema(shapeId(1)) as Schema).$defs,
    answer: () => ({ "telo:Size": FRAGMENT }),
  },
  // The validator it derives from holds every shape but the last, so it cannot compile the schema.
  "a derived validator reaching a shape of its own": {
    forms: ["property"],
    end: CLOSED,
    read: (shapes, links) => {
      const parent = new SchemaValidator();
      for (const [id, shape] of shapes) if (id !== shapeId(links)) parent.addSchema(id, shape);
      const derived = parent.withShapes((id) => (id === shapeId(links) ? shapes.get(id) : undefined));
      const compiled = derived.compile(holding("held"), { persist: false });
      return [compiled.isValid({ held: {} }), compiled.isValid({ held: 1 })];
    },
    answer: () => [true, false],
  },
  "a walk for held streams, past a closed schema": {
    forms: ["$ref", "allOf", "allOf twice", "property"],
    end: CLOSED,
    read: (shapes) => {
      const met: unknown[] = [];
      const guide = { schema: { type: "object", properties: { closed: { $ref: shapeId(1) }, open: {} } }, resolveRef: (id: string) => shapes.get(id) };
      const [closed, open] = [new Stream((async function* () {})()), new Stream((async function* () {})())];
      replaceStreams({ closed, open }, guide, (stream) => (met.push(stream === open), stream));
      return met;
    },
    answer: () => [true],
  },
  "a walk for held streams, to a stream's item type": {
    forms: ["$ref"],
    end: { "x-telo-type": { name: "Telo.Stream", of: CLOSED } },
    read: (shapes) => {
      const met: unknown[] = [];
      const guide = { schema: holding("output"), resolveRef: (id: string) => shapes.get(id) };
      replaceStreams({ output: new Stream((async function* () {})()) }, guide, (stream, _held, items) => (met.push(items?.schema), stream));
      return met;
    },
    answer: () => [CLOSED],
  },
  // A resource whose kind declares nothing to check of a host path is not walked.
  "a check a host path declares": {
    forms: ["$ref", "allOf", "allOf twice", "property"],
    end: { type: "string", "x-telo-type": { name: "Telo.HostPath", entry: "directory" } },
    read: (shapes, links) => {
      const undeclaring = new Map(shapes).set(shapeId(links), { type: "string" });
      return [shapes, undeclaring].map((held) => {
        let walked = false;
        const resource = new Proxy({ size: 1 }, { ownKeys: (target) => ((walked = true), Reflect.ownKeys(target)) });
        refuseMismatchedHostPaths(resource, holding("root"), "Acme.Files/site", (id) => held.get(id));
        return walked;
      });
    },
    answer: () => [true, false],
  },
  "an application's input shapes": {
    forms: ["$ref", "allOf", "allOf twice", "property"],
    end: CLOSED,
    read: (shapes, links) => {
      const validator = new SchemaValidator();
      registerModuleInputShapes({ variables: { size: { $ref: shapeId(1) } } }, validator, (id) => shapes.get(id));
      return validator.getSchema(shapeId(links));
    },
    answer: () => CLOSED,
  },
  "an import's input shapes": {
    forms: ["$ref", "allOf", "allOf twice", "property"],
    end: { $ref: "telo:Acme/Absent" },
    read: (shapes) => {
      const shapeOf = (id: string) => shapes.get(id);
      const kernel = { registered: new SchemaValidator(), compile: () => ({ validate: () => {}, isValid: () => true }) };
      const block = { size: { $ref: shapeId(1) } };
      const inputs = importInputShapes({ variables: block, secrets: {} }, { variables: block }, "Lib", shapeOf, shapeOf, kernel, () => new SchemaValidator());
      return refusal(() => inputs.refuseUnresolved("variables", { size: 1 }));
    },
    answer: () =>
      "ERR_SCHEMA_TYPE_REF_UNRESOLVED: Import 'Lib': variables.size: schema $ref 'telo:Acme/Absent' resolves to module 'Acme', " +
      "which declares no Telo.Type named 'Absent' in the configuration this import runs in.",
  },
  "text read into its declared types": {
    forms: ["$ref", "allOf", "allOf twice"],
    end: { type: "object", properties: { size: { type: "integer" } } },
    read: (shapes) => readTextEncoded({ held: { size: "5" } }, holding("held"), (id) => shapes.get(id)),
    answer: () => ({ held: { size: 5 } }),
  },
};

describe.each(Object.entries(WALKS))("%s", (_name, walk) => {
  it.each(walk.forms.filter((form) => form !== "allOf twice"))("is exact at the end of 10,000 links by %s", (form) => {
    const links = 10_000;
    expect(walk.read(chain(links, form, walk.end), links)).toEqual(walk.answer(links));
  });

  it.each(walk.forms)("reads each reference by %s a few times, however many there are", (form) => {
    const readsAt = (links: number): number => {
      let reads = 0;
      const shapes = chain(links, form, walk.end, () => reads++);
      expect(walk.read(shapes, links)).toEqual(walk.answer(links));
      return reads;
    };
    const sizes = form === "allOf twice" ? [8, 16, 32, 64] : [250, 500, 1_000];
    let before = readsAt(sizes[0]!);
    for (const links of sizes.slice(1)) {
      const reads = readsAt(links);
      expect(reads, `${links} links`).toBeLessThanOrEqual(2.5 * before);
      before = reads;
    }
  });
});
