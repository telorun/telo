import { dirname, join, resolve } from "node:path/posix";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A path template a library's template computes from its own configuration is
 * text by the time the entry exists, so its parameters are judged against that
 * text where the consumer's values give it, and left to the run where they do
 * not. An expression read as the resource runs is never expanded.
 */

const LIBRARY = (path: string, pathParams: string) => `
kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Screen] }
---
kind: Telo.Definition
metadata: { name: Link }
extends: Telo.Operation
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  additionalProperties: false
  properties:
    url:
      type: object
      additionalProperties: false
      properties:
        path: { type: string }
        pathParams: { type: object, additionalProperties: { type: string }, x-telo-path-params-for: { template: /path } }
      x-telo-context: { type: object, additionalProperties: false, properties: { row: { type: object, properties: { href: { type: string } } } } }
---
kind: Telo.Definition
metadata: { name: Screen }
extends: Telo.Operation
schema:
  type: object
  additionalProperties: false
  properties: { base: { type: string, x-telo-eval: compile }, role: { type: string }, href: { type: string, x-telo-eval: runtime } }
resources:
  - { kind: Self.Link, metadata: { name: link }, url: { path: ${path}, pathParams: ${pathParams} } }
invoke: !ref link
`;

async function errors(path: string, pathParams: string, base: string, extra = ""): Promise<[code: string, place: string, message: string][]> {
  const files: Record<string, string> = {
    acme: LIBRARY(path, pathParams),
    app: `
kind: Telo.Application
metadata: { name: Shop }
imports: { Acme: ../acme }
variables: { base: { env: BASE, type: string, default: /api }, mode: { env: MODE, type: string, enum: [open, closed], default: closed } }
---
kind: Acme.Screen
metadata: { name: screen }
base: ${base}
role: admin
${extra}
`,
  };
  const source: ManifestSource = {
    supports: (url) => url.startsWith("/"),
    async read(url) {
      const dir = url.endsWith("telo.yaml") ? dirname(url) : url;
      return { text: files[dir.slice(1)]!, source: join(dir, "telo.yaml") };
    },
    resolveRelative: (from, relative) => resolve(dirname(from), relative),
  };
  const graph = await new Loader([source]).loadGraph("/app", { desugarImports: true });
  const { diagnostics } = await analyzeLoadedGraph(graph);
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d): [string, string, string] => [String(d.code), (d.data as { path: string }).path, d.message]);
}

const ROLE = "{ role: !cel self.role }";
const forwarded = (at: string) => `Acme.Screen/screen: 'role' is forwarded into the Acme.Link entry 'link' as '${at}', which checks it as its own field — `;
const inBody = (at: string) => `Acme.Screen/screen: \`Acme.Screen\` body entry \`link\`, field \`${at}\`: `;

describe("a path template a template computes from its own configuration", () => {
  it.each([`!cel "self.base + '/{role}'"`, '!interpolate "${{ self.base }}/{role}"'])("binds what its text reads: %s", async (path) => {
    expect(await errors(path, ROLE, "/api")).toEqual([]);
  });

  it("names a variable its text reads and nothing binds, an entry it does not read, and a text that is no template", async () => {
    const path = `!cel "self.base + '/{role}'"`;
    expect(await errors(path, "{}", "/api")).toEqual([
      ["PATH_PARAMETER_UNBOUND", "", `${inBody("url")}'url.path: /api/{role}' reads '{role}', which 'url.pathParams' does not bind. Add 'role' to 'url.pathParams'.`],
    ]);
    expect(await errors(path, "{ role: a, more: !cel self.role }", "/api")).toEqual([
      [
        "PATH_PARAMETER_UNUSED",
        "role",
        `${forwarded("url.pathParams.more")}'url.pathParams.more' names no variable of 'url.path: /api/{role}' — it reads 'role'. Remove the entry, or name the variable it fills.`,
      ],
    ]);
    expect((await errors(path, ROLE, "/{role}")).map(([code, place]) => [code, place])).toEqual([["PATH_TEMPLATE_INVALID", ""]]);
  });

  it("is judged in each configuration its value is chosen in", async () => {
    const chosen = `!if { if: !cel "variables.mode == 'open'", then: "/{org}", else: /api }`;
    expect(await errors(`!cel "self.base + '/{role}'"`, ROLE, chosen)).toEqual([
      [
        "PATH_PARAMETER_UNBOUND",
        "",
        `${inBody("url")}'url.path: /{org}/{role}' reads '{org}', which 'url.pathParams' does not bind. Add 'org' to 'url.pathParams'. (when variables.mode is open)`,
      ],
    ]);
  });

  it("is left to the run where the consumer's value is not known", async () => {
    expect(await errors(`!cel "self.base + '/{role}'"`, ROLE, "!cel variables.base")).toEqual([]);
    expect(await errors(`!cel "self.base + '/{role}'"`, "{}", "!cel variables.base")).toEqual([]);
  });

  // The last is the consumer's own, handed on.
  it.each([
    ["row.href", ""],
    ["self.base + row.href", ""],
    ["self.href", "href: !cel row.href"],
  ])("is no template where it is read as the resource runs: %s", async (source, extra) => {
    expect(await errors(`!cel "${source}"`, ROLE, "/api", extra)).toEqual([
      [
        "PATH_PARAMETER_UNUSED",
        "role",
        `${forwarded("url.pathParams.role")}'url.pathParams.role' is never read: 'url.path' is an expression, read as a whole address and ` +
          "never expanded. Remove 'url.pathParams', or write 'url.path' as a template.",
      ],
    ]);
  });
});
