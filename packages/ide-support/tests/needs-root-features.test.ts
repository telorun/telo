import {
  analyzeLoadedGraph,
  AnalysisRegistry,
  Loader,
  type ManifestSource,
} from "@telorun/analyzer";
import { beforeAll, describe, expect, it } from "vitest";

import { buildCompletions } from "../src/completions/build.js";
import { buildDefinition } from "../src/definition/build-definition.js";
import { buildHover } from "../src/hover/build-hover.js";
import { prepareRename } from "../src/rename/index.js";

/** The editor on the `needs` root, over a real load: the reads sit in a partial,
 *  the block they name in the owner file. */

const OWNER = "/app/telo.yaml";
const PARTIAL = "/app/more.yaml";

const FILES: Record<string, string> = {
  [OWNER]: `kind: Telo.Application
metadata: { name: Newsletter }
include: [./more.yaml]
ports: { http: { env: PORT, default: 8080, protocol: http } }
needs:
  site: { kind: Telo.PublicUrl, parameters: { port: http } }
  data: { kind: Telo.DurableDirectory }
`,
  [PARTIAL]: `kind: Telo.Value
metadata: { name: letter }
value: !cel "needs.site.url"
`,
};

const source: ManifestSource = {
  supports: () => true,
  read: async (url) => ({ text: FILES[url]!, source: url }),
  resolveRelative: (base, relative) => new URL(relative, `file://${base}`).pathname,
};

let editor: Awaited<ReturnType<typeof open>>;

async function open() {
  const graph = await new Loader([source]).loadGraph(OWNER, { desugarImports: true });
  const registry = new AnalysisRegistry();
  const { manifests } = await analyzeLoadedGraph(graph, { registry });
  return { graph, registry, analysis: registry.analysisOf(manifests) };
}

beforeAll(async () => {
  editor = await open();
});

/** The partial with its expression replaced by `body`, the cursor at `|`. */
function cursor(body: string): { text: string; line: number; character: number } {
  const marked = FILES[PARTIAL]!.replace("needs.site.url", body);
  const at = marked.indexOf("|");
  const before = marked.slice(0, at).split("\n");
  return { text: marked.slice(0, at) + marked.slice(at + 1), line: before.length - 1, character: before.at(-1)!.length };
}

async function complete(body: string): Promise<string[]> {
  const { text, line, character } = cursor(body);
  const items = await buildCompletions(text, line, character, editor.registry, undefined, undefined, editor.analysis);
  return items.map((item) => item.label).sort();
}

function definition(body: string) {
  const { text, line, character } = cursor(body);
  const found = buildDefinition(text, line, character, editor.graph, PARTIAL, undefined, editor.analysis);
  return found && { uri: found.uri, line: found.range.start.line };
}

describe("the `needs` root in the editor", () => {
  it("completes the module's needs, then the fields of the need's type", async () => {
    expect(await complete("needs.|")).toEqual(["data", "site"]);
    expect(await complete("needs.site.|")).toEqual(["url"]);
  });

  it("hovers a field with its type and the need type's description", () => {
    const { text, line, character } = cursor("needs.site.u|rl");
    const hover = buildHover(text, line, character, editor.registry, undefined, editor.analysis);
    expect(hover?.contents).toContain("Telo.Url");
    expect(hover?.contents).toContain("The address: an http or https origin");
  });

  it("goes from the root to the `needs:` block and from a need to its entry", () => {
    expect(definition("ne|eds.site.url")).toEqual({ uri: OWNER, line: 4 });
    expect(definition("needs.si|te.url")).toEqual({ uri: OWNER, line: 5 });
  });

  it("offers no rename of a need", () => {
    const { text, line, character } = cursor("needs.si|te.url");
    expect(prepareRename(text, line, character, editor.graph, PARTIAL)).toMatchObject({ ok: false });
  });
});
