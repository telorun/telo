// check-examples: each rule's failure, over scratch example directories.
// Run: node --test scripts/tests/check-examples.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";

import { examplesProblems, libraryMigrationCodes, starterProblems, testPortProblems } from "../check-examples.mjs";

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const README = [
  "# I want to greet someone",
  "## What you'll see",
  "A greeting.",
  "## Run it",
  "`telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/greeter/telo.yaml`",
  "## Try this",
  "1. Say hello. Pinned by [says hello](tests/says-hello.yaml).",
  "## How it works",
  "A resource.",
  "## Change it",
  "Change the name.",
].join("\n");

/** A passing `greeter` example, with `override` replacing files by relative path (null deletes). */
function tree(override = {}, catalog = { tracks: [{ id: "start", title: "Start", description: "d", examples: ["greeter"] }] }) {
  const files = {
    "examples.json": JSON.stringify(catalog),
    "greeter/telo.yaml": "kind: Telo.Application\nmetadata: { name: Greeter, purpose: example }\n",
    "greeter/README.md": README,
    "greeter/tests/says-hello.yaml": "kind: Telo.Application\n",
    ...override,
  };
  const root = mkdtempSync(join(tmpdir(), "check-examples-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const run = (root, lint = () => [], only = []) =>
  examplesProblems({ examples: root, lint, only, migrationCodes: new Set(["DEPRECATED_UNTAGGED_INTERPOLATION", "ACME_FIELD_RENAMED"]) }).map(
    ({ example, rule, message }) => [example, rule, message],
  );

describe("check-examples", () => {
  it("passes a conforming example", () => {
    assert.deepEqual(run(tree()), []);
  });

  it("refuses a listed example that declares no purpose, or another one", () => {
    const undeclared = tree({ "greeter/telo.yaml": "kind: Telo.Application\n" });
    assert.deepEqual(run(undeclared), [["greeter", 7, "telo.yaml must declare `metadata.purpose: example`, found none"]]);
    const other = tree({ "greeter/telo.yaml": "kind: Telo.Application\nmetadata: { purpose: starter }\n" });
    assert.deepEqual(run(other), [["greeter", 7, 'telo.yaml must declare `metadata.purpose: example`, found "starter"']]);
  });

  it("refuses a listed starter without the starter purpose, or whose category disagrees with its root kind", () => {
    const starters = [
      { id: "good", category: "library", path: "libs/good/telo.yaml" },
      { id: "plain", category: "app", path: "apps/plain/telo.yaml" },
      { id: "misfiled", category: "app", path: "libs/good/telo.yaml" },
    ];
    const root = tree({
      "starters.json": JSON.stringify({ starters }),
      "libs/good/telo.yaml": "kind: Telo.Library\nmetadata: { purpose: starter }\n",
      "apps/plain/telo.yaml": "kind: Telo.Application\n",
    });
    assert.deepEqual(
      starterProblems({ starters: root }).map(({ starter, rule, message }) => [starter, rule, message]),
      [
        ["plain", 7, "telo.yaml must declare `metadata.purpose: starter`, found none"],
        ["misfiled", 8, 'starters.json category "app" needs a Telo.Application root, found Telo.Library'],
      ],
    );
  });

  it("refuses a directory the catalog does not list, and a listed name with no directory", () => {
    const root = tree({ "extra/telo.yaml": "kind: Telo.Application\n" });
    const found = run(root).filter(([, rule]) => rule === 1);
    assert.deepEqual(found, [
      ["examples.json", 1, "extra: has examples/extra/telo.yaml but is not listed in examples/examples.json"],
    ]);
    const missing = run(tree({}, { tracks: [{ id: "s", title: "S", description: "d", examples: ["greeter", "ghost"] }] }));
    assert.deepEqual(missing, [
      ["examples.json", 1, 'ghost: listed in track "s" but examples/ghost/telo.yaml does not exist'],
    ]);
  });

  it("refuses a README missing a section", () => {
    const readme = README.replace("## Change it\nChange the name.", "");
    assert.deepEqual(run(tree({ "greeter/README.md": readme })), [
      [
        "greeter",
        2,
        `README H2s must be exactly "What you'll see", "Run it", "Try this", "How it works", "Change it" in order, found "What you'll see", "Run it", "Try this", "How it works"`,
      ],
    ]);
  });

  it("refuses a Try this step linking no test, or a test that does not exist", () => {
    const unlinked = README.replace(" Pinned by [says hello](tests/says-hello.yaml).", "");
    assert.deepEqual(run(tree({ "greeter/README.md": unlinked })), [
      ["greeter", 3, '"Try this" step 1 links no file under tests/'],
    ]);
    const dangling = README.replace("tests/says-hello.yaml", "tests/nope.yaml");
    assert.deepEqual(run(tree({ "greeter/README.md": dangling })), [
      ["greeter", 3, '"Try this" step 1 links tests/nope.yaml, which does not exist'],
    ]);
  });

  it("refuses a run command no released telo runs, and one naming no file", () => {
    const stable = "https://raw.githubusercontent.com/telorun/telo/stable/examples/greeter";
    const rules = (readme) => run(tree({ "greeter/README.md": readme })).map(([, rule, message]) => [rule, message]);
    const refused = (target) => [
      [6, `\`telo run ${target}\` runs neither a https://raw.githubusercontent.com/telorun/telo/stable/examples/<path> URL nor a file of a checkout "Run it" clones with --branch stable`],
    ];
    const main = `${stable}/telo.yaml`.replace("/stable/", "/main/");
    assert.deepEqual(rules(README.replace(`${stable}/telo.yaml`, main)), refused(main));
    const local = README.replace(`${stable}/telo.yaml`, "./examples/greeter");
    assert.deepEqual(rules(local), refused("./examples/greeter"));
    const clone = "```sh\ngit clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo\n```\n";
    assert.deepEqual(rules(local.replace("## Run it\n", `## Run it\n${clone}`)), []);
    assert.deepEqual(rules(README.replace(`${stable}/telo.yaml`, `${stable}/other.yaml`)), [
      [6, `\`telo run ${stable}/other.yaml\` names a file that does not exist`],
    ]);
  });

  it("refuses an example whose only test is under tests/live/", () => {
    const live = README.replace("tests/says-hello.yaml", "tests/live/says-hello.yaml");
    const root = tree({
      "greeter/README.md": live,
      "greeter/tests/says-hello.yaml": null,
      "greeter/tests/live/says-hello.yaml": "kind: Telo.Application\n",
    });
    assert.deepEqual(run(root), [
      ["greeter", 3, "no test outside tests/live/ — the normal suite would not cover this example"],
    ]);
  });

  it("refuses a deprecated kind and an applied migration", () => {
    const root = tree();
    const file = join(root, "greeter", "telo.yaml");
    const diagnostics = [
      { code: "DEPRECATED_KIND", file, line: 3, message: "Kind is deprecated\nmore" },
      { code: "DEPRECATED_UNTAGGED_INTERPOLATION", file, line: 5, message: "untagged" },
      { code: "MESSAGE_TRANSLATION_MISSING", file, line: 7, message: "unrelated" },
      { code: "DEPRECATED_KIND", file: join(root, "elsewhere", "telo.yaml"), line: 1, message: "another example's" },
    ];
    assert.deepEqual(run(root, () => diagnostics), [
      ["greeter", 4, `DEPRECATED_KIND at ${file}:3 — Kind is deprecated`],
      ["greeter", 4, `DEPRECATED_UNTAGGED_INTERPOLATION at ${file}:5 — untagged`],
    ]);
  });

  it("refuses an applied library migration whose code is not DEPRECATED_", () => {
    const root = tree();
    const file = join(root, "greeter", "telo.yaml");
    const diagnostics = [{ code: "ACME_FIELD_RENAMED", file, line: 2, message: "renamed\nmore" }];
    assert.deepEqual(run(root, () => diagnostics), [["greeter", 4, `ACME_FIELD_RENAMED at ${file}:2 — renamed`]]);
  });

  it("reads library migration codes off the migrations map of a Telo.Library", () => {
    const root = mkdtempSync(join(tmpdir(), "check-examples-lib-"));
    made.push(root);
    mkdirSync(join(root, "modules", "acme"), { recursive: true });
    writeFileSync(
      join(root, "modules", "acme", "telo.yaml"),
      "kind: Telo.Library\nmetadata: { name: Acme }\nmigrations:\n  ACME_FIELD_RENAMED:\n    reason: r\n    rules: []\n",
    );
    assert.ok(libraryMigrationCodes(root).has("ACME_FIELD_RENAMED"));
  });

  it("refuses a named argument that is not an example directory", () => {
    assert.deepEqual(run(tree(), () => [], ["greeter", "greter"]), [
      ["greter", 0, "not an example directory (no examples/greter/telo.yaml)"],
    ]);
  });

  it("refuses a literal port in an App.Instance ports map and in a request URL, and accepts 0 and interpolated ones", () => {
    const test = [
      "kind: Telo.Sequence",
      "with:",
      "  - kind: App.Instance",
      "    metadata: { name: app }",
      "    source: ../telo.yaml",
      "    ports: { http: 8881, admin: 0, metrics: !cel \"ports.metrics\" }",
      "steps:",
      "  - name: fixed",
      "    invoke: { kind: HttpClient.Request, url: \"http://127.0.0.1:8881/api\" }",
      "  - name: assigned",
      "    invoke: { kind: HttpClient.Request }",
      "    inputs: { url: !interpolate \"http://127.0.0.1:${{ resources.app.status.ports.http }}/api\" }",
    ].join("\n");
    assert.deepEqual(
      testPortProblems(test).map(({ line, message }) => [line, message.split(" — ")[0]]),
      [
        [6, "App.Instance ports.http is 8881"],
        [9, "url names a literal port (http://127.0.0.1:8881)"],
      ],
    );
    const found = run(tree({ "greeter/tests/says-hello.yaml": test }));
    assert.deepEqual(
      found.map(([example, rule, message]) => [example, rule, message.split(" — ")[0]]),
      [
        ["greeter", 5, "tests/says-hello.yaml:6 App.Instance ports.http is 8881"],
        ["greeter", 5, "tests/says-hello.yaml:9 url names a literal port (http://127.0.0.1:8881)"],
      ],
    );
  });
});
