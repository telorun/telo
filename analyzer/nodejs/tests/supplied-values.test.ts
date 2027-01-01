import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A value a library types through one of its resource inputs
 * (`x-telo-value-schema-from`) is judged at the import supplying that input,
 * against the declaration supplied, and nowhere else.
 */

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

/** A widget declares the shape of its values; a panel gives a widget values. */
const KINDS = `kind: Telo.Library
metadata: { name: Kinds }
exports: { kinds: [Widget, Panel, Framed, FramedPanel], resources: [Address] }
---
kind: Telo.JsonSchema
metadata: { name: Address }
schema:
  type: object
  required: [path]
  properties:
    path: { type: string }
    pathParams:
      type: object
      additionalProperties: { type: string }
      x-telo-path-params-for: { template: /path }
---
kind: Telo.Definition
metadata: { name: Widget }
extends: Telo.Value
schema:
  type: object
  required: [props]
  properties:
    props: { x-telo-ref: { kind: Telo.Type, use: schema } }
    size: { type: integer, default: 3 }
base: { value: widget }
---
kind: Telo.Definition
metadata: { name: Framed }
extends: Telo.Value
schema:
  type: object
  properties: { widget: { x-telo-ref: { kind: Self.Widget, use: dependency } } }
base: { value: framed }
---
kind: Telo.Definition
metadata: { name: Panel }
extends: Telo.Value
schema:
  type: object
  properties:
    widget: { x-telo-ref: { kind: Self.Widget, use: dependency } }
    props: { type: object, x-telo-value-schema-from: /widget/props, additionalProperties: { x-telo-eval: compile } }
base: { value: panel }
---
kind: Telo.Definition
metadata: { name: FramedPanel }
extends: Telo.Value
schema:
  type: object
  properties:
    framed: { x-telo-ref: { kind: Self.Framed, use: dependency } }
    props: { type: object, x-telo-value-schema-from: /framed/widget/props, additionalProperties: { x-telo-eval: compile } }
base: { value: panel }
`;

const library = (name: string, documents: string, head = "") => `kind: Telo.Library
metadata: { name: ${name} }
imports: { Kinds: /kinds.yaml }
resources: { widget: { kind: Kinds.Widget } }
${head}
---
${documents}`;

const panel = (props: string) => `kind: Kinds.Panel
metadata: { name: panel }
widget: !ref widget
props: ${props}`;

const METER = `kind: Kinds.Widget
metadata: { name: meter }
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [level]
    properties: { level: { type: integer }, link: { $ref: "telo://Kinds/Address" } }`;

const LABEL = `kind: Kinds.Widget
metadata: { name: label }
props: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: { type: string } } }`;

/** `METER`, its values typed by `props`. */
const meterOf = (props: string) => `kind: Kinds.Widget
metadata: { name: meter }
props: ${props}`;

/** A shape named `name` the application's configuration chooses. */
const chosenShape = (name: string, strict: string, loose: string) => `!if
metadata: { name: ${name} }
if: !cel "variables.strict"
then: { kind: Telo.JsonSchema, schema: ${strict} }
else: { kind: Telo.JsonSchema, schema: ${loose} }`;

const STRICT = "variables: { strict: { env: STRICT, type: boolean, default: false } }";
const INTEGER = "{ type: object, properties: { level: { type: integer } } }";
const TEXT = "{ type: object, properties: { level: { type: string } } }";

const app = (imports: string, documents = METER, head = "") => `kind: Telo.Application
metadata: { name: App }
${head}
imports:
  Kinds: /kinds.yaml
${imports.replace(/^/gm, "  ")}
---
${documents}`;

const SUPPLIED = "Boards: { source: /boards.yaml, resources: { widget: !ref meter } }";

/** What an analysis of `/app.yaml` finds: the code, where, and what it says. */
async function findings(files: Record<string, string>, entry = "/app.yaml"): Promise<string[]> {
  const loader = new Loader([inMemorySource({ "/kinds.yaml": KINDS, ...files })]);
  const { diagnostics } = await analyzeLoadedGraph(await loader.loadGraph(entry, { desugarImports: true }));
  return diagnostics
    .filter((d) => d.code !== "UNUSED_DECLARATION")
    .map((d) => {
      const data = d.data as { filePath?: string; path?: string };
      return `${d.code} ${data.filePath} ${data.path}: ${d.message}`;
    });
}

const at = (path: string, code: string, library: string, alias: string, supplied: string, problem: string) =>
  `${code} /app.yaml ${path}: Imported library '${library}', reached through import '${alias}': with ${supplied}, ${problem}`;

/** What a value `{ level: <not a type> }` of `panel` is refused with. */
const LEVEL = "Kinds.Panel/panel: `props` does not satisfy the type declared at `widget.props`: /level must be ";
const refusedLevel = (type: string, label = "", where = "") =>
  at("imports.Boards.resources.widget", "SCHEMA_VIOLATION", "Boards", "Boards", "", "").replace("with , ", "") +
  `${where}with 'meter' supplied as resource input 'widget', ${LEVEL}${type}${label}`;

describe("a value typed through a resource input", () => {
  it("is refused at the supplying import for each way it breaks the supplied shape, and holds where it fits", async () => {
    const refused = (props: string) => findings({ "/boards.yaml": library("Boards", panel(props)), "/app.yaml": app(SUPPLIED) });
    const shape = (problem: string) =>
      at(
        "imports.Boards.resources.widget",
        "SCHEMA_VIOLATION",
        "Boards",
        "Boards",
        "'meter' supplied as resource input 'widget'",
        "Kinds.Panel/panel: `props` does not satisfy the type declared at `widget.props`: " + problem,
      );
    expect(await refused("{ level: high }")).toEqual([shape("/level must be integer")]);
    expect(await refused("{}")).toEqual([shape("/ is missing required property 'level'")]);
    expect(await refused("{ level: 1, colour: red }")).toEqual([shape("/ must NOT have additional properties ('colour' is not allowed)")]);
    expect(await refused('{ level: !cel "\'a\' + \'b\'" }')).toEqual([]);
  });

  it("has its addresses judged with it", async () => {
    const address = (link: string) => findings({ "/boards.yaml": library("Boards", panel(`{ level: 1, link: ${link} }`)), "/app.yaml": app(SUPPLIED) });
    const refused = async (link: string) => (await address(link)).map((found) => found.split(" ", 1)[0]);
    expect(await address('{ path: "/x/{id}" }')).toEqual([
      at(
        "imports.Boards.resources.widget",
        "PATH_PARAMETER_UNBOUND",
        "Boards",
        "Boards",
        "'meter' supplied as resource input 'widget'",
        "Kinds.Panel/panel: 'props.link.path: /x/{id}' reads '{id}', which 'props.link.pathParams' does not bind. Add 'id' to 'props.link.pathParams'.",
      ),
    ]);
    expect(await refused('{ path: /x, pathParams: { id: a } }')).toEqual(["PATH_PARAMETER_UNUSED"]);
    expect(await refused('{ path: "/x/{id" }')).toEqual(["PATH_TEMPLATE_INVALID"]);
    expect(await address('{ path: "/x/{id}", pathParams: { id: a } }')).toEqual([]);
  });

  it("leaves the library alone clean, and what no input types to its own check", async () => {
    const own = `${panel("{ level: high }")}
---
kind: Kinds.Widget
metadata: { name: dial }
props: { kind: Telo.JsonSchema, schema: { type: object, properties: { level: { type: integer } } } }
---
kind: Kinds.Panel
metadata: { name: dialled }
widget: !ref dial
props: { level: high }`;
    const files = { "/boards.yaml": library("Boards", own), "/app.yaml": app(SUPPLIED) };
    expect(await findings(files, "/boards.yaml")).toEqual([
      "SCHEMA_VIOLATION /boards.yaml props.level: Kinds.Panel/dialled: `props` does not satisfy the type declared at `widget.props`: /level must be integer",
    ]);
    const anchored = (await findings(files)).filter((found) => found.includes(" /app.yaml "));
    expect(anchored).toHaveLength(1);
    expect(anchored[0]).toContain("Kinds.Panel/panel:");
  });

  it("is judged wherever the library writes it", async () => {
    const written = `kind: Telo.Sequence
metadata: { name: job }
with:
  - { kind: Kinds.Panel, metadata: { name: inner }, widget: !ref widget, props: { level: a } }
steps:
  - { name: draw, invoke: { kind: Kinds.Panel, widget: !ref widget, props: { level: b } } }
---
kind: Telo.Definition
metadata: { name: Board }
extends: Telo.Operation
schema: { type: object, properties: { tall: { type: boolean } } }
resources:
  - kind: Kinds.Panel
    metadata: { name: drawn }
    widget: !ref widget
    props: !if { if: !cel "self.tall", then: { level: c }, else: { level: 1 } }
invoke: !ref drawn
---
kind: Telo.Definition
metadata: { name: Dial }
extends: Kinds.Panel
schema: { type: object, properties: { title: { type: string } } }
base: { widget: !ref widget, props: { level: !cel "self.title", colour: red } }`;
    const found = await findings({ "/boards.yaml": library("Boards", written), "/app.yaml": app(SUPPLIED) });
    expect(found.map((each) => /'widget', (.*?): `/.exec(each)?.[1]).sort()).toEqual([
      "Kinds.Panel at 'base' of Telo.Definition/Dial",
      "Kinds.Panel at 'resources[0]' of Telo.Definition/Board",
      "Kinds.Panel at 'steps[0].invoke' of Telo.Sequence/job",
      "Kinds.Panel/inner",
    ]);
  });

  it("is judged where a map of the library's holds the input", async () => {
    const rack = `kind: Telo.Definition
metadata: { name: Rack }
extends: Telo.Value
schema:
  type: object
  properties:
    shelves:
      type: object
      additionalProperties: { type: object, properties: { widget: { x-telo-ref: { kind: Kinds.Widget, use: dependency } } } }
    props: { type: object, x-telo-value-schema-from: /shelves/*/widget/props, additionalProperties: { x-telo-eval: compile } }
base: { value: rack }
---
kind: Self.Rack
metadata: { name: rack }
shelves: { top: { widget: !ref widget } }
props: { level: high }`;
    const found = await findings({ "/app.yaml": app(SUPPLIED), "/boards.yaml": library("Boards", rack) });
    expect(found).toEqual([
      at(
        "imports.Boards.resources.widget",
        "SCHEMA_VIOLATION",
        "Boards",
        "Boards",
        "'meter' supplied as resource input 'widget'",
        "Self.Rack (Boards.Rack)/rack: `props` does not satisfy the type declared at `shelves.*.widget.props`: /level must be integer",
      ),
    ]);
  });

  it("is asked for where a condition read in the library and in what is supplied holds", async () => {
    const rack = (when: string) => `kind: Telo.Definition
metadata: { name: Rack }
extends: Telo.Value
schema:
  type: object
  properties:
    shelves:
      type: object
      additionalProperties:
        type: object
        properties:
          shown: { type: boolean }
          widget: { x-telo-ref: { kind: Kinds.Widget, use: dependency } }
    props: { type: object, x-telo-value-schema-from: { from: /shelves/*/widget/props, when: [${when}] } }
base: { value: rack }
---
kind: Self.Rack
metadata: { name: rack }
shelves: { top: { widget: !ref widget, shown: true }, low: { widget: !ref widget, shown: false } }
props: {}`;
    const places = async (when: string) =>
      (await findings({ "/app.yaml": app(SUPPLIED), "/boards.yaml": library("Boards", rack(when)) })).map(
        (found) => /is missing required property 'level'\. 'level' is asked for at (.*)\.$/.exec(found)?.[1],
      ).sort();
    const shown = "{ at: /shelves/*/shown, matches: { const: true }, absent: false }";
    const sized = (size: number) => `{ at: /shelves/*/widget/size, matches: { const: ${size} }, absent: false }`;
    expect(await places(shown)).toEqual(["'shelves.top.widget.props'"]);
    expect(await places(sized(3))).toEqual(["'shelves.low.widget.props'", "'shelves.top.widget.props'"]);
    expect(await places(sized(4))).toEqual([]);
  });

  it("is judged once, at the entry's import, for an input handed on through two libraries", async () => {
    const mid = (alias: string, source: string) =>
      `imports: { Kinds: /kinds.yaml, ${alias}: { source: ${source}, resources: { widget: !ref held } } }\nresources: { held: { kind: Kinds.Widget } }\n`;
    const files = {
      "/boards.yaml": library("Boards", panel("{ level: high }")),
      "/inner.yaml": `kind: Telo.Library\nmetadata: { name: Inner }\n${mid("Boards", "/boards.yaml")}`,
      "/outer.yaml": `kind: Telo.Library\nmetadata: { name: Outer }\n${mid("Inner", "/inner.yaml").replace("widget: !ref held }", "held: !ref held }")}`,
      "/app.yaml": app("Outer: { source: /outer.yaml, resources: { held: !ref meter } }"),
    };
    expect(await findings(files)).toEqual([
      at(
        "imports.Outer.resources.held",
        "SCHEMA_VIOLATION",
        "Boards",
        "Outer",
        "'meter' supplied as resource input 'held'",
        "Kinds.Panel/panel: `props` does not satisfy the type declared at `widget.props`: /level must be integer",
      ),
    ]);
    expect(await findings(files, "/outer.yaml")).toEqual([]);
  });

  it("is judged against a declaration of a library on the way that reaches the input", async () => {
    const boards = library("Boards", `kind: Kinds.FramedPanel\nmetadata: { name: panel }\nframed: !ref frame\nprops: { level: high }`).replace(
      "resources: { widget: { kind: Kinds.Widget } }",
      "resources: { frame: { kind: Kinds.Framed } }",
    );
    const outer = `kind: Telo.Library
metadata: { name: Outer }
imports: { Kinds: /kinds.yaml, Boards: { source: /boards.yaml, resources: { frame: !ref frame } } }
resources: { widget: { kind: Kinds.Widget } }
---
kind: Kinds.Framed
metadata: { name: frame }
widget: !ref widget`;
    const found = await findings({
      "/boards.yaml": boards,
      "/outer.yaml": outer,
      "/app.yaml": app("Outer: { source: /outer.yaml, resources: { widget: !ref meter } }"),
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("/app.yaml imports.Outer.resources.widget: Imported library 'Boards'");
  });

  it("is refused at the one of two imports whose widget it does not fit", async () => {
    const found = await findings({
      "/boards.yaml": library("Boards", panel("{ level: high }")),
      "/app.yaml": app(`${SUPPLIED}\nPlain: { source: /boards.yaml, resources: { widget: !ref label } }`, `${METER}\n---\n${LABEL}`),
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(" imports.Boards.resources.widget: ");
  });

  it("is refused at the member of a scoped import", async () => {
    const scoped = `${METER}
---
kind: Telo.Sequence
metadata: { name: job }
with:
  - kind: Telo.Import
    metadata: { name: Boards }
    source: /boards.yaml
    resources: { widget: !ref meter }
steps: [{ name: draw, invoke: !ref Boards.panel }]`;
    const found = await findings({
      "/boards.yaml": library("Boards", panel("{ level: high }"), "exports: { resources: [panel] }"),
      "/app.yaml": app("Other: /kinds.yaml", scoped),
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^SCHEMA_VIOLATION \/app\.yaml with\[0\]\.resources\.widget: Imported library 'Boards', reached through import 'Boards'/);
  });

  it("holds as the import settles the library's choices, through a library handing its input on", async () => {
    const variables = "variables: { mode: { type: string, enum: [whole, broken], default: whole } }";
    const boards = library("Boards", panel(`!if { if: !cel "variables.mode == 'broken'", then: { level: high }, else: { level: 1 } }`), variables);
    const outer = `kind: Telo.Library
metadata: { name: Outer }
${variables}
imports: { Kinds: /kinds.yaml, Boards: { source: /boards.yaml, variables: { mode: !cel "variables.mode" }, resources: { widget: !ref widget } } }
resources: { widget: { kind: Kinds.Widget } }`;
    const through = (mode: string) =>
      findings({
        "/boards.yaml": boards,
        "/outer.yaml": outer,
        "/app.yaml": app(`Outer: { source: /outer.yaml, variables: { mode: ${mode} }, resources: { widget: !ref meter } }`),
      });
    expect(await through("whole")).toEqual([]);
    expect(await through("broken")).toHaveLength(1);
  });

  it("holds in the configurations supplying a widget it does not fit", async () => {
    const found = await findings({
      "/boards.yaml": library("Boards", panel("{ level: high }")),
      "/app.yaml": app(
        `Boards: { source: /boards.yaml, resources: { widget: !if { if: !cel "variables.metered", then: !ref meter, else: !ref label } } }`,
        `${METER}\n---\n${LABEL}`,
        "variables: { metered: { env: METERED, type: boolean, default: false } }",
      ),
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/must be integer \(when variables\.metered is true\)$/);
  });

  it("is not judged against a supplied resource of another kind, which is the kind mismatch's to refuse", async () => {
    const kinds = `${KINDS.replace("kinds: [", "kinds: [Gauge, ")}---
kind: Telo.Definition
metadata: { name: Gauge }
extends: Telo.Value
schema: { type: object, properties: { props: { x-telo-ref: { kind: Telo.Type, use: schema } } } }
base: { value: gauge }
`;
    const files = { "/kinds.yaml": kinds, "/boards.yaml": library("Boards", panel("{ level: high }")) };
    const gauge = METER.replace("Kinds.Widget", "Kinds.Gauge");
    const codes = async (more: Record<string, string>) => (await findings({ ...files, ...more })).map((found) => found.split(":", 1)[0]);
    expect(await codes({ "/app.yaml": app(SUPPLIED, gauge) })).toEqual(["RESOURCE_INPUT_KIND_MISMATCH /app.yaml resources.widget"]);
    // Handed on by a library whose own input is of the other kind.
    const outer = `kind: Telo.Library
metadata: { name: Outer }
imports: { Kinds: /kinds.yaml, Boards: { source: /boards.yaml, resources: { widget: !ref held } } }
resources: { held: { kind: Kinds.Gauge } }`;
    expect(await codes({ "/outer.yaml": outer, "/app.yaml": app("Outer: { source: /outer.yaml, resources: { held: !ref meter } }", gauge) })).toEqual([
      "RESOURCE_INPUT_KIND_MISMATCH /outer.yaml resources.widget",
    ]);
  });

  it("names the library's configuration holding it, beside the importer's", async () => {
    const boards = library(
      "Boards",
      panel(`!if { if: !cel "variables.mode == 'broken'", then: { level: high }, else: { level: 1 } }`),
      "variables: { mode: { type: string, enum: [whole, broken], default: whole } }",
    );
    const passing = (mode: string) =>
      findings({
        "/boards.yaml": boards,
        "/app.yaml": app(`Boards: { source: /boards.yaml, variables: { mode: ${mode} }, resources: { widget: !ref meter } }`, METER, STRICT),
      });
    const where = "where its variables.mode is broken, ";
    // A computed variable decides nothing; a choice is decided first.
    expect(await passing(`!cel "variables.strict ? 'broken' : 'whole'"`)).toEqual([refusedLevel("integer", "", where)]);
    expect(await passing(`!if { if: !cel "variables.strict", then: broken, else: whole }`)).toEqual([
      refusedLevel("integer", " (when variables.strict is true)", where),
    ]);
  });

  it("reads one refusal in several of the library's configurations once, naming them all", async () => {
    const boards = library(
      "Boards",
      panel(`!switch { switch: !cel "variables.mode", cases: { a: { level: x }, b: { level: y } }, default: { level: 1 } }`),
      "variables: { mode: { type: string, enum: [a, b, c], default: c } }",
    );
    const mode = `!cel "variables.strict ? 'a' : 'b'"`;
    const imports = `Boards: { source: /boards.yaml, variables: { mode: ${mode} }, resources: { widget: !ref meter } }`;
    expect(await findings({ "/boards.yaml": boards, "/app.yaml": app(imports, METER, STRICT) })).toEqual([
      refusedLevel("integer", "", "where its variables.mode is a or b, "),
    ]);
  });

  it("holds as the import supplies the library's other inputs", async () => {
    const boards = library("Boards", panel(`!if { if: !cel "resources.gauge != null", then: { level: high }, else: { level: 1 } }`)).replace(
      "widget: { kind: Kinds.Widget }",
      "widget: { kind: Kinds.Widget }, gauge: { kind: Kinds.Widget, optional: true }",
    );
    const supplying = (gauge: string) =>
      findings({ "/boards.yaml": boards, "/app.yaml": app(`Boards: { source: /boards.yaml, resources: { widget: !ref meter${gauge} } }`) });
    expect(await supplying("")).toEqual([]);
    expect(await supplying(", gauge: !ref meter")).toEqual([refusedLevel("integer", "", "where its resources.gauge is present, ")]);
    // That the widget is there goes without saying.
    const optional = library(
      "Boards",
      `!if
if: !cel "resources.widget != null"
then: { kind: Kinds.Panel, widget: !ref widget, props: { level: high } }
metadata: { name: panel }`,
    ).replace("widget: { kind: Kinds.Widget }", "widget: { kind: Kinds.Widget, optional: true }");
    expect(await findings({ "/boards.yaml": optional, "/app.yaml": app(SUPPLIED) })).toEqual([refusedLevel("integer")]);
  });

  it("holds as the need the import hands on is fulfilled", async () => {
    const need = (name: string) => `needs: { ${name}: { kind: Telo.DurableDirectory, optional: true } }`;
    const boards = library("Boards", panel(`!if { if: !cel "needs.store != null", then: { level: high }, else: { level: 1 } }`), need("store"));
    const supplying = (fulfilled: string) => {
      const props = `!if { if: !cel "needs.files != null", then: { kind: Telo.JsonSchema, schema: ${fulfilled} }, else: { kind: Telo.JsonSchema, schema: ${INTEGER} } }`;
      const imports = "Boards: { source: /boards.yaml, needs: { store: !ref files }, resources: { widget: !ref meter } }";
      return findings({ "/boards.yaml": boards, "/app.yaml": app(imports, meterOf(props), need("files")) });
    };
    expect(await supplying(TEXT)).toEqual([]);
    expect(await supplying(INTEGER)).toEqual([
      refusedLevel("integer", " (when needs.files is present)", "where its needs.store is present, "),
    ]);
  });

  it("has a page its address names read where the library writes the name", async () => {
    const kinds = `${KINDS.replace("kinds: [", "kinds: [Page, ")}---
kind: Telo.Definition
metadata: { name: Page }
extends: Telo.Value
schema: { type: object, properties: { path: { type: string } } }
base: { value: page }
`;
    const linked = meterOf(`
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      link:
        type: object
        properties:
          path: { x-telo-ref: { kind: Kinds.Page, use: schema } }
          pathParams: { type: object, additionalProperties: { type: string }, x-telo-path-params-for: { template: /path, through: path } }`);
    const page = (path: string) => `kind: Kinds.Page\nmetadata: { name: page }\npath: ${path}`;
    // The scope's page, not the library's own of that name.
    const boards = library(
      "Boards",
      `${page("/plain")}
---
kind: Telo.Sequence
metadata: { name: job }
with:
  - { kind: Kinds.Page, metadata: { name: page }, path: "/x/{id}" }
  - { kind: Kinds.Panel, metadata: { name: inner }, widget: !ref widget, props: { link: { path: !ref page, pathParams: {} } } }
steps: [{ name: draw, invoke: !ref inner }]`,
    );
    const found = await findings({ "/kinds.yaml": kinds, "/boards.yaml": boards, "/app.yaml": app(SUPPLIED, linked) });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^PATH_PARAMETER_UNBOUND .*the template 'path: \/x\/\{id\}' of 'page'/);
  });
});

describe("a value typed through a resource input, beside a shape the application's configuration chooses", () => {
  const judged = (props: string, documents: string, more: Record<string, string> = {}, imports = SUPPLIED) =>
    findings({ "/boards.yaml": library("Boards", panel(props)), "/app.yaml": app(imports, documents, STRICT), ...more });
  const STRICTLY = " (when variables.strict is true)";

  it("is judged as if there were none, where the shape is another's", async () => {
    const documents = `${METER}\n---\n${chosenShape("Note", INTEGER, TEXT)}`;
    expect(await judged("{ level: 1 }", documents)).toEqual([]);
    expect(await judged("{ level: high }", documents)).toEqual([refusedLevel("integer")]);
  });

  it("is refused in the configurations it does not fit, where the supplied type is the shape or names it", async () => {
    const named = `${meterOf("!ref Shape")}\n---\n${chosenShape("Shape", INTEGER, TEXT)}`;
    expect(await judged("{ level: high }", named)).toEqual([refusedLevel("integer", STRICTLY)]);
    const nested = meterOf('{ kind: Telo.JsonSchema, schema: { type: object, properties: { level: { $ref: "telo://Self/Level" } } } }');
    expect(await judged("{ level: high }", `${nested}\n---\n${chosenShape("Level", "{ type: integer }", "{ type: string }")}`)).toEqual([
      refusedLevel("integer", STRICTLY),
    ]);
  });

  it("is judged against the part of the shape its location names", async () => {
    const kinds = KINDS.replace("x-telo-value-schema-from: /widget/props,", "x-telo-value-schema-from: /widget/props/inner,");
    const meter = meterOf('{ kind: Telo.JsonSchema, schema: { type: object, properties: { inner: { $ref: "telo://Self/Inner" } } } }');
    expect(await judged("{ level: high }", `${meter}\n---\n${chosenShape("Inner", INTEGER, TEXT)}`, { "/kinds.yaml": kinds })).toEqual([
      refusedLevel("integer", STRICTLY).replace("`widget.props`", "`widget.props.inner`"),
    ]);
  });

  it("is judged against a derived shape as each configuration derives it", async () => {
    const kinds = `${KINDS.replace("kinds: [", "kinds: [Without, ")}---
kind: Telo.Definition
metadata: { name: Without }
extends: Telo.Type
schema:
  type: object
  properties: { of: { x-telo-ref: { kind: Telo.Type, use: schema } }, names: { type: array, items: { type: string } } }
  x-telo-synthesized-schema: { omit: { from: 0/of }, names: { at: 0/names } }
`;
    const without = (schema: string, names: string) => meterOf(`{ kind: Kinds.Without, of: { kind: Telo.JsonSchema, schema: ${schema} }, names: ${names} }`);
    const chosen = without(INTEGER, '!if { if: !cel "variables.strict", then: [other], else: [level] }');
    expect(await judged("{ level: high }", chosen, { "/kinds.yaml": kinds })).toEqual([refusedLevel("integer", STRICTLY)]);
    // Deriving it reads the shape its operand names, before its part is read.
    const inner = kinds.replace("x-telo-value-schema-from: /widget/props,", "x-telo-value-schema-from: /widget/props/inner,");
    const holding = (level: string) => `{ type: object, properties: { inner: ${level} } }`;
    const documents = `${without("{ $ref: \"telo://Self/Shape\" }", "[other]")}\n---\n${chosenShape("Shape", holding(INTEGER), holding(TEXT))}`;
    expect(await judged("{ level: high }", documents, { "/kinds.yaml": inner })).toEqual([
      refusedLevel("integer", STRICTLY).replace("`widget.props`", "`widget.props.inner`"),
    ]);
  });

  it("is judged against a library's shape as the application's import of it has it, not the library's", async () => {
    const kinds = `${KINDS.replace("metadata: { name: Kinds }", "metadata: { name: Kinds }\nvariables: { text: { type: boolean, default: false } }").replace(
      "resources: [Address]",
      "resources: [Address, Level]",
    )}---
!if
metadata: { name: Level }
if: !cel "variables.text"
then: { kind: Telo.JsonSchema, schema: { type: string } }
else: { kind: Telo.JsonSchema, schema: { type: integer } }
`;
    const meter = meterOf('{ kind: Telo.JsonSchema, schema: { type: object, properties: { level: { $ref: "telo://Kinds/Level" } } } }');
    const configured = (props: string) =>
      findings({
        "/kinds.yaml": kinds,
        "/boards.yaml": library("Boards", panel(props)),
        "/app.yaml": app(SUPPLIED, meter, STRICT).replace("Kinds: /kinds.yaml", 'Kinds: { source: /kinds.yaml, variables: { text: !cel "variables.strict" } }'),
      });
    expect(await configured("{ level: high }")).toEqual([refusedLevel("integer", " (when variables.strict is false)")]);
    expect(await configured("{ level: 1 }")).toEqual([refusedLevel("string", STRICTLY)]);
  });

  it("is found through a reference slot such a shape declares, in the supplied resource and in the library's", async () => {
    const kinds = `${KINDS.replace("metadata: { name: Kinds }", "metadata: { name: Kinds }\nvariables: { wide: { type: boolean, default: true } }")
      .replace("resources: [Address]", "resources: [Address, Inside]")
      .replace("properties: { widget: { x-telo-ref: { kind: Self.Widget, use: dependency } } }\n", 'properties: { inside: { $ref: "telo://Self/Inside" } }\n')
      .replaceAll("/framed/widget/props", "/framed/inside/widget/props")}---
!if
metadata: { name: Inside }
if: !cel "variables.wide"
then: { kind: Telo.JsonSchema, schema: { type: object, properties: { widget: { x-telo-ref: { kind: Telo.Value, use: dependency } } } } }
else: { kind: Telo.JsonSchema, schema: { type: object, properties: { other: { x-telo-ref: { kind: Telo.Value, use: dependency } } } } }
`;
    const framed = "kind: Kinds.FramedPanel\nmetadata: { name: panel }\nframed: !ref frame\nprops: { level: high }";
    const frame = (widget: string) => `kind: Kinds.Framed\nmetadata: { name: frame }\ninside: { widget: !ref ${widget} }`;
    const found = (boards: string, imports: string, documents: string) =>
      findings({
        "/kinds.yaml": kinds,
        "/boards.yaml": boards,
        "/app.yaml": app(imports, documents, STRICT).replace("Kinds: /kinds.yaml", 'Kinds: { source: /kinds.yaml, variables: { wide: !cel "variables.strict" } }'),
      });
    const supplied = await found(
      library("Boards", framed).replace("widget: { kind: Kinds.Widget }", "frame: { kind: Kinds.Framed }"),
      "Boards: { source: /boards.yaml, resources: { frame: !ref frame } }",
      `${METER}\n---\n${frame("meter")}`,
    );
    expect(supplied).toHaveLength(1);
    expect(supplied[0]).toMatch(/^SCHEMA_VIOLATION \/app\.yaml imports\.Boards\.resources\.frame: .*\/level must be integer/);
    const own = await found(library("Boards", `${framed}\n---\n${frame("widget")}`), SUPPLIED, METER);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatch(/^SCHEMA_VIOLATION \/app\.yaml imports\.Boards\.resources\.widget: .*\/level must be integer/);
  });
});

describe("a value typed through a resource input, by a shape of a library the application imports twice", () => {
  /** An action's inputs are `Input`, or what it declares itself; a runner gives an action inputs. */
  const ACTIONS = `kind: Telo.Library
metadata: { name: Actions }
variables: { numeric: { type: boolean, default: false } }
exports: { kinds: [Fixed, Typed, Runner], resources: [Input, stock] }
---
!if
metadata: { name: Input }
if: !cel "variables.numeric"
then: { kind: Telo.JsonSchema, schema: ${INTEGER} }
else: { kind: Telo.JsonSchema, schema: ${TEXT} }
---
kind: Telo.Definition
metadata: { name: Fixed }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#Action]
schema: { type: object }
inputType: !ref Input
---
kind: Telo.Definition
metadata: { name: Typed }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#Action]
schema: { type: object, properties: { inputType: { x-telo-ref: { kind: Telo.Type, use: schema } } } }
---
kind: Telo.Definition
metadata: { name: Runner }
extends: Telo.Value
schema:
  type: object
  properties:
    action: { x-telo-ref: { kind: Telo.Operation, use: dependency } }
    with: { type: object, x-telo-value-schema-from: /action/inputType, additionalProperties: { x-telo-eval: compile } }
base: { value: runner }
---
kind: Self.Fixed
metadata: { name: stock }
`;
  const jobs = (level: string) => `kind: Telo.Library
metadata: { name: Jobs }
imports: { Actions: /actions.yaml }
resources: { action: { kind: Telo.Operation } }
---
kind: Actions.Runner
metadata: { name: runner }
action: !ref action
with: { level: ${level} }`;
  const PLAIN = "Plain: { source: /actions.yaml, variables: { numeric: false } }";
  const numeric = (value: string) => `Numeric: { source: /actions.yaml, variables: { numeric: ${value} } }`;
  const supplying = (level: string, action: string, documents: string, imports: readonly string[]) =>
    findings({
      "/actions.yaml": ACTIONS,
      "/jobs.yaml": jobs(level),
      "/app.yaml": app([...imports, `Jobs: { source: /jobs.yaml, resources: { action: !ref ${action} } }`].join("\n"), documents, STRICT),
    });
  const refusedAs = (type: string, label = "") =>
    new RegExp(`^SCHEMA_VIOLATION /app\\.yaml imports\\.Jobs\\.resources\\.action: .*/level must be ${type}${label}$`);

  const typed = (kind: string, inputType: string) => `kind: ${kind}\nmetadata: { name: chosen }\ninputType: ${inputType}`;
  const forms: Record<string, readonly [action: string, documents: string]> = {
    "its kind's own contract": ["chosen", "kind: Numeric.Fixed\nmetadata: { name: chosen }"],
    "the contract of the kind its kind extends": [
      "chosen",
      "kind: Telo.Definition\nmetadata: { name: Mine }\nextends: Numeric.Fixed\nschema: { type: object }\n---\nkind: App.Mine\nmetadata: { name: chosen }",
    ],
    "a contract naming the shape": ["chosen", typed("Numeric.Typed", "!ref Numeric.Input")],
    "a contract naming the shape through another alias than its kind's": ["chosen", typed("Plain.Typed", "!ref Numeric.Input")],
    "a schema referencing the shape through another alias than its kind's": [
      "chosen",
      typed("Plain.Typed", '{ kind: Telo.JsonSchema, schema: { $ref: "telo://Numeric/Input" } }'),
    ],
    "an application shape naming part of it": [
      "chosen",
      `${typed("Plain.Typed", "!ref Own")}
---
kind: Telo.JsonSchema
metadata: { name: Own }
schema: { type: object, properties: { level: { $ref: "telo://Numeric/Input#/properties/level" } } }`,
    ],
    "the contract of an instance it exports": ["Numeric.stock", "kind: Plain.Fixed\nmetadata: { name: unused }"],
  };
  for (const [form, [action, documents]] of Object.entries(forms)) {
    it(`is judged as the import the supplied resource names has it, by ${form}`, async () => {
      for (const imports of [[PLAIN, numeric("true")], [numeric("true"), PLAIN]]) {
        expect(await supplying("1", action, documents, imports)).toEqual([]);
        expect(await supplying("high", action, documents, imports)).toEqual([expect.stringMatching(refusedAs("integer"))]);
      }
      const chained = [PLAIN, numeric('!cel "variables.strict"')];
      expect(await supplying("1", action, documents, chained)).toEqual([
        expect.stringMatching(refusedAs("string", " \\(when variables\\.strict is false\\)")),
      ]);
    });
  }

  it("is judged by nothing where one type names the shape through both imports", async () => {
    const level = (alias: string) => `{ $ref: "telo://${alias}/Input#/properties/level" }`;
    const documents = typed(
      "Plain.Typed",
      `{ kind: Telo.JsonSchema, schema: { type: object, properties: { level: ${level("Numeric")}, name: ${level("Plain")} } } }`,
    );
    expect(await supplying("high", "chosen", documents, [PLAIN, numeric("true")])).toEqual([]);
  });
});
