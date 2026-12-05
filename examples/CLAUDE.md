# Examples and starters

Applies to `examples/` and `starters/`.

- **Self-contained**: `telo run ./examples/<name>` works with nothing set up — no placeholder service address (`id.example.com`), no required input without a `default:`, no second process or container started by hand. The only thing it may ask for is a credential of the real remote system it showcases. A service it needs for its own flow (identity provider, token issuer, object store) ships beside it as a stand-in it starts itself (`App.Instance`); an external one is an optional override.
- **Declare the address**: a root Application serving HTTP on one of its `ports:` declares `needs: { site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } } }`. Every absolute URL to itself starts from `resources.site != null ? resources.site.url : resources.server.status.localUrl` — never a literal host — except a sign-in callback, which may use the request's own host.
- **Showcase an API**: an example serving an HTTP API has a UI, an `Http.Reference` mount at `/docs` on a server declaring `openapi:`, or both (a mount on a guarded server declares `authentication: { anonymous: allow }`).
- **Open the page**: an example serving a UI or API docs opens it with a `Telo.OpenUrl` boot target after the server starts, and requires `telo: ">=0.133.0"` or later.

## Examples catalog

An example is a runnable **scenario** named after what a person does (`job-queue`, never `queue-demo`) with one headline lesson; one feature in isolation is a guide section or module doc, a skeleton to copy is a starter. A scenario you cannot watch gets a page: a control room for background work (re-reading its store every 5 seconds with `reloadEvery`, correct for any number of app copies), `/docs` for a plain API, terminal output for a one-shot program. It runs standalone on SQLite; another backend is a "Change it" exercise.

- **`examples/examples.json` is the table of contents**: an ordered `tracks` list of `{ id, title, description, examples }`, `examples` being directory names in reading order. Every directory holding a `telo.yaml` is listed exactly once. Titles and summaries are never repeated there: the title is the README H1, the summary the first paragraph of `metadata.description`. The published index (`pages/lib/generate-examples-index.ts`) renders one section per track and fails the site build on a disagreement; the rule is `scripts/example-catalog.mjs`, shared with the check.
- **README shape**: one H1 ("I want to…"), then exactly the H2s `What you'll see`, `Run it`, `Try this`, `How it works`, `Change it`, in that order. "Try this" is numbered steps, each linking the test under `tests/` that pins it.
- **`tests/live/`** holds a test that needs a real remote service; only `test-suite-live.yaml` runs it (`examples/test-suite.yaml` excludes it). Every example still has a test outside `tests/live/`, pointing a remote API's base URL at a stand-in.
- **Current surface only**: `telo check` reports no `DEPRECATED_*` diagnostic and applies no migration.

`pnpm run check:examples [<name> …]` enforces all of it (names narrow the README, test and surface rules to those examples; the catalog rule always reads the whole directory) and runs in CI whenever a diff reaches `examples/`. The check also reads the tests of `starters/`. Its unit tests are `scripts/tests/check-examples.test.mjs`.

## Tests

An example or starter is tested from its own `tests/` beside its `telo.yaml`, run by `examples/test-suite.yaml` / `starters/test-suite.yaml`. They import the working copy's modules by relative path (`pnpm run imports -- --as=relative --check` keeps it so).

- Stand the application up with `App.Instance` in a `Telo.Sequence`'s `with:` and call it; a one-shot application is `Assert.Manifest`; one that prompts is driven with `Channel.ReadUntil` / `Channel.SendLine` / `Channel.End`.
- **A test names no port.** It supplies `ports: { <name>: 0 }` on the `App.Instance` and reads the assigned number as `resources.<instance>.status.ports.<name>` in a step's `inputs:` (`!interpolate "http://127.0.0.1:${{ resources.app.status.ports.http }}/…"`). Where observed state cannot be read — a client's `baseUrl`, an import's variables — the test declares a root port `default: 0` (`protocol: http`, `env: TELO_TEST_PORT`) and forwards it with `ports: { http: !cel "ports.http" }`. A server the test serves itself listens on such a root port and writes no `address:`. The example's own `telo.yaml` keeps its fixed default port; a README names the page opening, never `http://localhost:<n>`. `pnpm run check:examples` refuses a literal port in a test's `App.Instance` `ports:` or a `url` / `baseUrl`.
- Identify each row a test writes per run (`uuidv4()`) — the database file outlives the test.
