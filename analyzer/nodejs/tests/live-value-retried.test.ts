import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A live value handed to a dispatch re-attempted by the policy of what the
 * target sends through. Each case is checked by both drivers — a set no choice
 * varies, and the same set beside a choice — and they must agree.
 */

const KINDS = `kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Source, Link, Upload] }
---
kind: Telo.Definition
metadata: { name: Source }
extends: Telo.Operation
controllers: ["pkg:npm/acme"]
outputType: { type: object, required: [output], properties: { output: { x-telo-type: Telo.Stream } } }
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Link }
extends: Telo.Provider
controllers: ["pkg:npm/acme"]
schema: { type: object, properties: { retry: { $ref: "telo://manifest#/$defs/RetryPolicy" } } }
---
kind: Telo.Definition
metadata: { name: Upload }
extends: Telo.Operation
controllers: ["pkg:npm/acme"]
inputType: { type: object, properties: { body: { x-telo-type: Telo.Stream } } }
schema:
  type: object
  properties:
    link: { x-telo-ref: { kind: Self.Link, use: dependency } }
    retry: { $ref: "telo://manifest#/$defs/RetryPolicy" }
    retries: { $ref: "telo://manifest#/$defs/RetryAttempts" }
`;

const VARYING = `---
kind: Telo.Sequence
metadata: { name: varying }
steps: [{ name: pick, value: !if { if: !cel "variables.flag", then: 1, else: 2 } }]
`;

const files = (app: string): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = { "/app/telo.yaml": app, "/acme/telo.yaml": KINDS }[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function errors(app: string): Promise<string[]> {
  const graph = await new Loader([files(app)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}: ${/but (.*) re-attempts/.exec(d.message)?.[1]}`);
}

/** What both drivers report of a stream uploaded over `link`, by an upload writing `upload`. */
async function reported(link: string, upload = ""): Promise<string[]> {
  const app = `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../acme/telo.yaml }
variables: { flag: { env: FLAG, type: boolean, default: false }, n: { env: N, type: integer, default: 1 } }
targets: []
---
{ kind: Acme.Link, metadata: { name: api }${link && `, ${link}`} }
---
{ kind: Acme.Upload, metadata: { name: upload }, link: !ref api${upload && `, ${upload}`} }
---
kind: Telo.Sequence
metadata: { name: job }
steps:
  - { name: read, invoke: { kind: Acme.Source } }
  - { name: send, invoke: !ref upload, inputs: { body: !cel "steps.read.result.output" } }
`;
  const [plain, varied] = [await errors(app), await errors(app + VARYING)];
  expect(varied).toEqual(plain);
  return plain;
}

const VIA_LINK = ["LIVE_VALUE_RETRIED steps[1].inputs.body: the link's `retry`"];

describe("a live value handed to a target sending through what retries", () => {
  it("is refused where the target writes no retry of its own", async () => {
    expect(await reported("retry: { attempts: 2 }")).toEqual(VIA_LINK);
    expect(await reported("retry: { attempts: 0 }")).toEqual([]);
    expect(await reported("")).toEqual([]);
  });

  it("is judged by what the target writes, a stated 0 and a policy stating none included", async () => {
    const retrying = "retry: { attempts: 2 }";
    expect(await reported(retrying, "retry: { attempts: 0 }")).toEqual([]);
    expect(await reported(retrying, "retry: { maxDelay: 1s }")).toEqual([]);
    expect(await reported(retrying, "retries: 0")).toEqual([]);
    expect(await reported("retry: { attempts: 0 }", "retry: { attempts: 2 }")).toEqual(["LIVE_VALUE_RETRIED steps[1].inputs.body: the target's `retry`"]);
  });

  it("is left alone under a budget an expression decides, wherever it is written", async () => {
    expect(await reported('retry: { attempts: !cel "variables.n" }')).toEqual([]);
    expect(await reported("retry: { attempts: 2 }", 'retry: { attempts: !cel "variables.n" }')).toEqual([]);
  });

  it("is refused in the configurations whose dependency retries", async () => {
    expect(await reported('retry: { attempts: !if { if: !cel "variables.flag", then: 2, else: 0 } }')).toEqual(VIA_LINK);
  });
});
