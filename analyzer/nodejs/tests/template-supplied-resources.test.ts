import { dirname, join, resolve } from "node:path/posix";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A template's choices reading past a resource its importer supplied: each
 * declaration is read where it was written. A router repeats over a realm's
 * `links` only where its choice is taken, so a link keyed `2024` is a finding
 * exactly where the check decided the choice and took it.
 */

const controller = "controllers: [pkg:npm/acme@1.0.0]";

const repeated = (title: string, choice: string, links: string) => `
  - !if
    if: !cel "${choice}"
    then: !for-each { in: !cel "${links}", emit: { kind: Self.Page, title: ${title} } }`;

const router = (name: string, slot: string, kind: string, targets: string) => `
---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Task
schema:
  type: object
  additionalProperties: false
  required: [${slot}]
  properties: { ${slot}: { x-telo-ref: { kind: ${kind}, use: schema } } }
targets:${targets}
`;

const LIBRARIES: Record<string, string> = {
  acme: `
kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Place, Realm, Api, Page, Router, RealmRouter, ModeRouter, TokenRouter, MemberRouter, ShapeRouter, Nest, HouseNest, CountNest] }
---
kind: Telo.NeedType
metadata: { name: Place }
fields: { url: { x-telo-type: Telo.Url } }
required: [url]
---
kind: Telo.Definition
metadata: { name: Realm }
extends: Telo.Provider
${controller}
schema:
  type: object
  additionalProperties: false
  properties:
    mode: { type: string, x-telo-eval: compile }
    email: { type: object, properties: { from: { type: string } } }
    setup: { type: object, properties: { token: { type: string, x-telo-eval: compile } } }
    links: { type: object, additionalProperties: { type: string } }
    profile: { x-telo-ref: { kind: Telo.JsonSchema, use: schema } }
---
kind: Telo.Definition
metadata: { name: Api }
extends: Telo.Provider
${controller}
schema:
  type: object
  additionalProperties: false
  required: [realm]
  properties: { realm: { x-telo-ref: { kind: Self.Realm, use: dependency } } }
---
kind: Telo.Definition
metadata: { name: Page }
extends: Telo.Task
${controller}
schema: { type: object, additionalProperties: false, properties: { title: { type: string } } }
${router("Router", "api", "Self.Api", repeated("mail", "has(self.api.realm.email)", "self.api.realm.links"))}
${router("RealmRouter", "realm", "Self.Realm", repeated("mail", "has(self.realm.email)", "self.realm.links"))}
${router("ModeRouter", "realm", "Self.Realm", repeated("open", "self.realm.mode == 'open'", "self.realm.links"))}
${router("TokenRouter", "realm", "Self.Realm", repeated("has", "has(self.realm.setup.token)", "self.realm.links"))}
${router("MemberRouter", "realm", "Self.Realm", repeated("in", "'token' in self.realm.setup", "self.realm.links"))}
${router("ShapeRouter", "realm", "Self.Realm", repeated("plan", "has(self.realm.profile.schema.properties.plan)", "self.realm.links"))}
${router("Nest", "api", "Self.Api", "\n  - { kind: Self.Router, api: !cel self.api }")}
---
kind: Telo.Definition
metadata: { name: CountRouter }
extends: Telo.Task
schema: { type: object, additionalProperties: false, properties: { count: { type: integer }, links: { type: object, additionalProperties: { type: string } } } }
targets:${repeated("many", "self.count > 5", "self.links")}
---
# Hands its router a number it computes.
kind: Telo.Definition
metadata: { name: CountNest }
extends: Telo.Task
schema: { type: object, additionalProperties: false, properties: { count: { type: integer }, links: { type: object, additionalProperties: { type: string } } } }
targets: [{ kind: Self.CountRouter, count: !cel self.count * 3, links: !cel self.links }]
---
# Nests a router over an API of its own.
kind: Telo.Definition
metadata: { name: HouseNest }
extends: Telo.Task
schema: { type: object, additionalProperties: false }
targets: [{ kind: Self.Router, api: !ref houseApi }]
---
kind: Self.Realm
metadata: { name: houseRealm }
---
kind: Self.Api
metadata: { name: houseApi }
realm: !ref houseRealm
`,
  screens: library("Screens", "{ Acme: ../acme }", "{ api: { kind: Acme.Api } }", "[pages]", "kind: Acme.Router\nmetadata: { name: pages }\napi: !ref api"),
  nests: library("Nests", "{ Acme: ../acme }", "{ api: { kind: Acme.Api } }", "[pages]", "kind: Acme.Nest\nmetadata: { name: pages }\napi: !ref api"),
  "realm-screens": library("RealmScreens", "{ Acme: ../acme }", "{ realm: { kind: Acme.Realm } }", "[pages]", over("RealmRouter")),
  // A `mode` of its own, which a realm's `variables.mode` is never read as.
  "mode-screens": library("ModeScreens", "{ Acme: ../acme }", "{ realm: { kind: Acme.Realm } }", "[pages]", over("ModeRouter"), variable("closed")),
  TokenScreens: library("TokenScreens", "{ Acme: ../acme }", "{ realm: { kind: Acme.Realm } }", "[pages]", over("TokenRouter")),
  MemberScreens: library("MemberScreens", "{ Acme: ../acme }", "{ realm: { kind: Acme.Realm } }", "[pages]", over("MemberRouter")),
  "shape-screens": library(
    "ShapeScreens",
    "{ Acme: ../acme }",
    "{ realm: { kind: Acme.Realm } }",
    "[pages]",
    `${over("ShapeRouter")}\n---\nkind: Telo.JsonSchema\nmetadata: { name: Base }\nschema: { type: object }`,
  ),
  "shared-screens": library("SharedScreens", "{ Acme: ../acme }", "{ realm: { kind: Acme.Realm } }", "[pages]", over("RealmRouter"), "lifecycle: shared\n"),
  "optional-screens": library("OptionalScreens", "{ Acme: ../acme }", "{ realm: { kind: Acme.Realm, optional: true } }", "[pages]", over("RealmRouter")),
  forwarding: library("Forwarding", "{ Acme: ../acme, Screens: { source: ../screens, resources: { api: !ref api } } }", "{ api: { kind: Acme.Api } }", "[Screens.pages]"),
  building: library(
    "Building",
    "{ Acme: ../acme, Screens: { source: ../screens, resources: { api: !ref api } } }",
    "{ realm: { kind: Acme.Realm } }",
    "[Screens.pages, api]",
    "kind: Acme.Api\nmetadata: { name: api }\nrealm: !ref realm",
  ),
  owner: library("Owner", "{ Acme: ../acme }", "{}", "[realm, api]", `${realm(MAIL())}\n${api()}`),
  gate: `
kind: Telo.Library
metadata: { name: Gates }
imports: { Acme: ../acme }
exports: { kinds: [Gate] }
${router("Gate", "realm", "Acme.Realm", repeated("gate", "has(self.realm.email)", "self.realm.links").replace("Self.Page", "Acme.Page"))}`,
  "gated-screens": library("GatedScreens", "{ Acme: ../acme, Gate: ../gate }", "{ realm: { kind: Acme.Realm } }", "[pages]", over("Gate").replace("Acme.Gate", "Gate.Gate")),
  // Whose own variable decides the mode it writes and the realm its API holds.
  choosing: library(
    "Choosing",
    "{ Acme: ../acme }",
    "{}",
    "[realm, api]",
    [
      realm(`mode: !cel variables.mode\n${LINKS()}`),
      realm(MAIL(), "mailed"),
      realm(LINKS(), "plain"),
      api(`!if { if: !cel "variables.mode == 'open'", then: !ref mailed, else: !ref plain }`),
    ].join("\n"),
    variable("closed"),
  ),
  reading: library("Reading", "{ Acme: ../acme }", "{}", "[realm]", `${realm(`mode: !cel resources.other.mode\n${LINKS()}`)}\n${realm("mode: open", "other")}`),
};

function LINKS() {
  return 'links: { "2024": a }';
}
function MAIL() {
  return `email: { from: a@acme.example }\n${LINKS()}`;
}
function variable(value: string, name = "mode") {
  return `variables: { ${name}: { type: string, enum: [open, closed], default: ${value} } }\n`;
}
function over(kind: string) {
  return `kind: Acme.${kind}\nmetadata: { name: pages }\nrealm: !ref realm`;
}
function realm(fields: string, name = "realm") {
  return `---\nkind: Acme.Realm\nmetadata: { name: ${name} }\n${fields}`;
}
function api(held = "!ref realm", name = "api") {
  return `---\nkind: Acme.Api\nmetadata: { name: ${name} }\nrealm: ${held}`;
}
function library(name: string, imports: string, resources: string, exported: string, body = "", extra = "") {
  return `kind: Telo.Library\nmetadata: { name: ${name} }\nimports: ${imports}\n${extra}resources: ${resources}\nexports: { resources: ${exported} }\n${body.startsWith("---") || body === "" ? "" : "---\n"}${body}\n`;
}

const MODE = "variables: { mode: { env: MODE, type: string, enum: [open, closed], default: closed } }\n";
const TOKEN = "secrets: { token: { env: TOKEN, type: string } }\n";

/** An application importing `imports`, declaring `body`. */
function app(imports: string, body: string, extra = "") {
  return `kind: Telo.Application\nmetadata: { name: Shop }\nimports: { Acme: ../acme${imports && `, ${imports}`} }\n${extra}${body}\n`;
}
const supplied = (source: string, resources: string, alias = "Screens") => `${alias}: { source: ../${source}, resources: { ${resources} } }`;

/** Every error of the application's check: its code, the entry's path it stands
 *  at, and what it says. */
async function errors(text: string): Promise<[code: string, place: string, message: string][]> {
  const files: Record<string, string> = { app: text, ...LIBRARIES };
  const source: ManifestSource = {
    supports: (url) => url.startsWith("/"),
    async read(url) {
      const dir = url.endsWith("telo.yaml") ? dirname(url) : url;
      return { text: files[dir.slice(1)]!, source: join(dir, "telo.yaml") };
    },
    resolveRelative: (base, relative) => resolve(dirname(base), relative),
  };
  const graph = await new Loader([source]).loadGraph("/app", { desugarImports: true });
  const { diagnostics } = await analyzeLoadedGraph(graph);
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d): [string, string, string] => {
      const { filePath, path, resource } = d.data as { filePath: string; path: string; resource?: { kind: string; name: string } };
      const within = resource?.kind === "Telo.Import" ? `imports.${resource.name}.` : "";
      return [String(d.code), `${filePath === "/app/telo.yaml" ? within : `${filePath}:`}${path}`, d.message];
    })
    .sort((a, b) => a.join().localeCompare(b.join()));
}

/** The finding of a choice the check decided and took. */
const taken = (library: string, kind: string, { through = library, holder = "realm", when = "" } = {}): [string, string, string] => [
  "REPEAT_NUMERIC_KEY",
  `imports.${through}`,
  `Imported library '${library}', reached through import '${through}': Acme.Realm/${holder}: '2024' is an integer-like key of a map the ` +
    `template of ${kind} repeats over. Such keys are ordered numerically, not as written, so the order the repeat emits in would not be ` +
    `the one written here. Give it a key that is not an integer.${when && ` (when ${when})`}`,
];

const crossing = (subject: string, kind: string, prefix = "") =>
  `${prefix}${subject}: a choice of the template of ${kind} is decided by this value when the instance is created, but it crosses into a ` +
  `declaration of module 'Owner', whose configuration is not this one's to decide. Write a literal here, or a '!cel' reading only inputs ` +
  `whose values are decided before boot (an 'enum', 'const' or boolean variable, a member an 'enum' argument binds, a presence test).`;

describe("a template's choice past a supplied resource is read where it was written", () => {
  it.each([
    ["by a bare reference", api()],
    ["by a reference through Self", api("!ref Self.realm")],
  ])("decides on the realm an API names %s", async (_, declared) => {
    const imports = supplied("screens", "api: !ref api");
    expect(await errors(app(imports, `${realm(MAIL())}\n${declared}`))).toEqual([taken("Screens", "Acme.Router")]);
    expect(await errors(app(imports, `${realm(LINKS())}\n${declared}`))).toEqual([]);
  });

  it("decides on a realm written inline in the API", async () => {
    const inline = (fields: string) => app(supplied("screens", "api: !ref api"), api(`\n  kind: Acme.Realm\n  ${fields.replaceAll("\n", "\n  ")}`));
    const [[code, place, message] = []] = await errors(inline(MAIL()));
    expect([code, place]).toEqual(["REPEAT_NUMERIC_KEY", "imports.Screens"]);
    expect(message).toContain("'2024' is an integer-like key of a map the template of Acme.Router repeats over.");
    expect(await errors(inline(LINKS()))).toEqual([]);
  });

  it("decides on what an application hands through a library to the next", async () => {
    expect(await errors(app(supplied("forwarding", "api: !ref api", "Forwarding"), `${realm(MAIL())}\n${api()}`))).toEqual([
      taken("Screens", "Acme.Router", { through: "Forwarding" }),
    ]);
  });

  it("reads a library's own API in that library, and the realm it holds in the application", async () => {
    expect(await errors(app(supplied("building", "realm: !ref realm", "Building"), realm(MAIL())))).toEqual([
      taken("Screens", "Acme.Router", { through: "Building" }),
    ]);
    expect(await errors(app(supplied("building", "realm: !ref realm", "Building"), realm(LINKS())))).toEqual([]);
  });

  it("decides on a realm another library exports", async () => {
    expect(await errors(app(`Owner: ../owner, ${supplied("realm-screens", "realm: !ref Owner.realm")}`, ""))).toEqual([
      taken("RealmScreens", "Acme.RealmRouter", { through: "Screens" }),
    ]);
  });

  it("decides each import of one library by its own realm", async () => {
    const two = `${supplied("realm-screens", "realm: !ref realm", "Mailed")}, ${supplied("realm-screens", "realm: !ref plain", "Plain")}`;
    expect(await errors(app(two, `${realm(MAIL())}\n${realm(LINKS(), "plain")}`))).toEqual([
      taken("RealmScreens", "Acme.RealmRouter", { through: "Mailed" }),
    ]);
  });

  it("decides a block and a realm the application chooses per configuration", async () => {
    const when = "variables.mode is open";
    const block = `email: !if { if: !cel "variables.mode == 'open'", then: { from: a } }\n${LINKS()}`;
    expect(await errors(app(supplied("screens", "api: !ref api"), `${realm(block)}\n${api()}`, MODE))).toEqual([taken("Screens", "Acme.Router", { when })]);
    const chosen = `realm: !if { if: !cel "variables.mode == 'open'", then: !ref realm, else: !ref plain }`;
    expect(await errors(app(supplied("realm-screens", chosen, "RealmScreens"), `${realm(MAIL())}\n${realm(LINKS(), "plain")}`, MODE))).toEqual([
      taken("RealmScreens", "Acme.RealmRouter", { when }),
    ]);
  });

  it("decides for a router of a kind the application does not import", async () => {
    expect(await errors(app(supplied("gated-screens", "realm: !ref realm", "GatedScreens"), realm(MAIL())))).toEqual([taken("GatedScreens", "Gates.Gate")]);
  });

  it("reads a supplied realm's named shape among its writer's shapes", async () => {
    // The library declares a `Base` of its own, which holds no `plan`.
    const shapes = `---\nkind: Telo.JsonSchema\nmetadata: { name: Base }\nschema: { type: object, properties: { plan: { type: string } } }
---\nkind: Telo.JsonSchema\nmetadata: { name: Profile }\nextends: Base\nschema: { type: object }`;
    expect(await errors(app(supplied("shape-screens", "realm: !ref realm", "ShapeScreens"), `${realm(`profile: !ref Profile\n${LINKS()}`)}\n${shapes}`))).toEqual([
      taken("ShapeScreens", "Acme.ShapeRouter"),
    ]);
  });

  it("evaluates a computed value in the scope of the module that wrote it", async () => {
    const computed = realm(`mode: !cel variables.mode\n${LINKS()}`);
    const screens = supplied("mode-screens", "realm: !ref realm", "ModeScreens");
    expect(await errors(app(screens, computed, MODE))).toEqual([taken("ModeScreens", "Acme.ModeRouter", { when: "variables.mode is open" })]);
    const exported = (mode: string) => `Choosing: { source: ../choosing, variables: { mode: ${mode} } }, ${supplied("mode-screens", "realm: !ref Choosing.realm", "ModeScreens")}`;
    expect(await errors(app(exported("open"), ""))).toEqual([taken("ModeScreens", "Acme.ModeRouter")]);
    expect(await errors(app(exported("closed"), ""))).toEqual([]);
  });

  it("evaluates a value computed from a need in the module that declares the need", async () => {
    const computed = realm(`mode: !cel "needs.place != null ? 'open' : 'closed'"\n${LINKS()}`);
    const place = "needs: { place: { kind: Acme.Place, optional: true } }\n";
    expect(await errors(app(supplied("mode-screens", "realm: !ref realm", "ModeScreens"), computed, place))).toEqual([
      taken("ModeScreens", "Acme.ModeRouter", { when: "needs.place is present" }),
    ]);
  });

  it("reads a choice the supplying library writes through that import's binding", async () => {
    const exported = (mode: string) => `Choosing: { source: ../choosing, variables: { mode: ${mode} } }, ${supplied("screens", "api: !ref Choosing.api")}`;
    expect(await errors(app(exported("open"), ""))).toEqual([taken("Screens", "Acme.Router", { holder: "mailed" })]);
    expect(await errors(app(exported("closed"), ""))).toEqual([]);
    expect(await errors(app(exported("!cel variables.mode"), "", MODE))).toEqual([
      taken("Screens", "Acme.Router", { holder: "mailed", when: "variables.mode is open" }),
    ]);
  });

  it("leaves a value another library computes from what no binding decides to the run", async () => {
    expect(await errors(app(`Reading: ../reading, ${supplied("mode-screens", "realm: !ref Reading.realm")}`, ""))).toEqual([]);
  });
});

describe("a router another template of its library holds reads what it is handed where that was written", () => {
  const nest = (api: string) => `---\nkind: Acme.Nest\nmetadata: { name: nest }\napi: !ref ${api}`;
  /** The finding of the nested router's choice, decided and taken. */
  const own = (when = "") => ["REPEAT_NUMERIC_KEY", "links.2024", taken("", "Acme.Router", { when })[2].replace(/^.*?': /, "")];

  it("decides on the application's API, beside the router placed alone", async () => {
    const alone = "---\nkind: Acme.Router\nmetadata: { name: alone }\napi: !ref api";
    expect(await errors(app("", `${realm(MAIL())}\n${api()}\n${nest("api")}`))).toEqual([own()]);
    expect(await errors(app("", `${realm(MAIL())}\n${api()}\n${nest("api")}\n${alone}`))).toEqual([own()]);
    expect(await errors(app("", `${realm(LINKS())}\n${api()}\n${nest("api")}`))).toEqual([]);
  });

  it("decides where a configuration chooses the realm's block", async () => {
    const block = `email: !if { if: !cel "variables.mode == 'open'", then: { from: a } }\n${LINKS()}`;
    expect(await errors(app("", `${realm(block)}\n${api()}\n${nest("api")}`, MODE))).toEqual([own("variables.mode is open")]);
  });

  it("decides on an API its library's importer supplies", async () => {
    expect(await errors(app(supplied("nests", "api: !ref api", "Nests"), `${realm(MAIL())}\n${api()}`))).toEqual([taken("Nests", "Acme.Router")]);
    expect(await errors(app(supplied("nests", "api: !ref api", "Nests"), `${realm(LINKS())}\n${api()}`))).toEqual([]);
  });

  it("decides on an API the library's own body names", async () => {
    expect(await errors(app("", "---\nkind: Acme.HouseNest\nmetadata: { name: house }"))).toEqual([]);
  });

  it("decides on a number the holding template computes", async () => {
    const counted = (count: unknown) => errors(app("", `---\nkind: Acme.CountNest\nmetadata: { name: nest }\ncount: ${count}\n${LINKS()}`, MODE));
    expect((await counted(2)).map(([code, place]) => [code, place])).toEqual([["REPEAT_NUMERIC_KEY", "links.2024"]]);
    expect(await counted(1)).toEqual([]);
    const [[, , message] = []] = await counted(`!if { if: !cel "variables.mode == 'open'", then: 2, else: 1 }`);
    expect(message).toContain("(when variables.mode is open)");
  });

  it("refuses another library's API where the application hands it over, and an API holding another library's realm", async () => {
    const handed = "'api' is forwarded into the Acme.Router entry 'targets_0' as 'api', which checks it as its own field — ";
    expect(await errors(app("Owner: ../owner", nest("Owner.api")))).toEqual([
      ["BRANCH_UNDECIDABLE", "api", crossing("Acme.Nest/nest", "Acme.Router").replace("a choice", `${handed}a choice`)],
    ]);
    expect(await errors(app("Owner: ../owner", `${api("!ref Owner.realm")}\n${nest("api")}`))).toEqual([
      ["BRANCH_UNDECIDABLE", "realm", crossing("Acme.Api/api", "Acme.Router")],
    ]);
    expect(await errors(app(`Owner: ../owner, ${supplied("nests", "api: !ref api", "Nests")}`, api("!ref Owner.realm")))).toEqual([
      ["BRANCH_UNDECIDABLE", "imports.Nests", crossing("Acme.Api/api", "Acme.Router", "Imported library 'Nests', reached through import 'Nests': ")],
    ]);
  });
});

describe("a presence test reads no value", () => {
  const answers = async (kind: string, setup: string, extra = "") =>
    errors(app(supplied(kind, "realm: !ref realm", kind), realm(`setup: ${setup}\n${LINKS()}`), extra));

  it.each([
    ["a literal", "{ token: abc }", "", ""],
    ["a secret", "{ token: !cel secrets.token }", TOKEN, ""],
    ["chosen by !if", `{ token: !if { if: !cel "variables.mode == 'open'", then: abc } }`, MODE, "variables.mode is open"],
  ])("answers has(a.b) and 'b' in a alike for %s", async (_, setup, extra, when) => {
    expect(await answers("TokenScreens", setup, extra)).toEqual([taken("TokenScreens", "Acme.TokenRouter", { when })]);
    expect(await answers("MemberScreens", setup, extra)).toEqual([taken("MemberScreens", "Acme.MemberRouter", { when })]);
  });

  it("answers has(a.b) and 'b' in a alike for an absent key, and one beneath an absent key", async () => {
    for (const kind of ["TokenScreens", "MemberScreens"]) {
      expect(await answers(kind, "{}")).toEqual([]);
      expect(await errors(app(supplied(kind, "realm: !ref realm", kind), realm(LINKS())))).toEqual([]);
    }
  });
});

describe("what a supplied resource does not decide is refused where it is written", () => {
  it("refuses a router beside another library's API, and an API holding another library's realm", async () => {
    const direct = `---\nkind: Acme.Router\nmetadata: { name: pages }\napi: !ref`;
    expect(await errors(app("Owner: ../owner", `${direct} Owner.api`))).toEqual([["BRANCH_UNDECIDABLE", "api", crossing("Acme.Router/pages", "Acme.Router")]]);
    expect(await errors(app("Owner: ../owner", `${api("!ref Owner.realm")}\n${direct} api`))).toEqual([
      ["BRANCH_UNDECIDABLE", "realm", crossing("Acme.Api/api", "Acme.Router")],
    ]);
    expect(await errors(app(`Owner: ../owner, ${supplied("screens", "api: !ref api")}`, api("!ref Owner.realm")))).toEqual([
      ["BRANCH_UNDECIDABLE", "imports.Screens", crossing("Acme.Api/api", "Acme.Router", "Imported library 'Screens', reached through import 'Screens': ")],
    ]);
  });

  it("reports a name nothing declares at the reference alone", async () => {
    const unresolved: [string, string, string] = ["UNRESOLVED_REFERENCE", "realm", "Acme.Api/api: reference at 'realm' → resource 'typo' not found"];
    expect(await errors(app(supplied("screens", "api: !ref api"), api("!ref typo")))).toEqual([unresolved]);
    expect(await errors(app("", `${api("!ref typo")}\n---\nkind: Acme.Router\nmetadata: { name: pages }\napi: !ref api`))).toEqual([unresolved]);
  });

  it("reports an input not supplied, unresolved or omitted as that alone", async () => {
    expect(await errors(app("Screens: ../screens", ""))).toEqual([
      [
        "RESOURCE_INPUT_MISSING",
        "imports.Screens.resources",
        "Import 'Screens' does not supply the resource input 'api', which module 'Screens' requires (kind 'Acme.Api'). Add `resources: { api: !ref <name> }` to the import.",
      ],
    ]);
    expect(await errors(app(supplied("screens", "api: !ref nope"), ""))).toEqual([
      ["RESOURCE_INPUT_UNRESOLVED", "imports.Screens.resources.api", "Import 'Screens': resource input 'api' → resource 'nope' not found"],
    ]);
    expect(await errors(app("Screens: ../optional-screens", ""))).toEqual([
      ["RESOURCE_INPUT_OPTIONAL_REFERENCED", "/optional-screens/telo.yaml:realm", expect.stringContaining("'realm' references resource input 'realm', which is optional and may be absent.")],
    ]);
  });

  it("refuses two imports of a shared library over different realms", async () => {
    const two = `${supplied("shared-screens", "realm: !ref realm", "One")}, ${supplied("shared-screens", "realm: !ref plain", "Two")}`;
    expect((await errors(app(two, `${realm("mode: a")}\n${realm("mode: b", "plain")}`))).map(([code, place, message]) => [code, place, message.split(" —")[0]])).toEqual([
      ["SHARED_LIBRARY_CONFLICT", "imports.Two.resources.realm", "Import 'Two' and import 'One' both reach a 'lifecycle: shared' library"],
    ]);
  });
});
