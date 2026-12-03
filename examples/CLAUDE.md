# Examples and starters

Applies to `examples/` and `starters/`.

- **Self-contained**: `telo run ./examples/<name>` works with nothing set up — no placeholder service address (`id.example.com`), no required input without a `default:`, no second process or container started by hand. The only thing it may ask for is a credential of the real remote system it showcases. A service it needs for its own flow (identity provider, token issuer, object store) ships beside it as a stand-in it starts itself (`App.Instance`); an external one is an optional override.
- **Declare the address**: a root Application serving HTTP on one of its `ports:` declares `needs: { site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } } }`. Every absolute URL to itself starts from `resources.site != null ? resources.site.url : resources.server.status.localUrl` — never a literal host — except a sign-in callback, which may use the request's own host.
- **Showcase an API**: an example serving an HTTP API has a UI, an `Http.Reference` mount at `/docs` on a server declaring `openapi:`, or both (a mount on a guarded server declares `authentication: { anonymous: allow }`).
- **Open the page**: an example serving a UI or API docs opens it with a `Telo.OpenUrl` boot target after the server starts, and requires `telo: ">=0.133.0"` or later.

## Tests

An example or starter is tested from its own `tests/` beside its `telo.yaml`, run by `examples/test-suite.yaml` / `starters/test-suite.yaml`. They import the working copy's modules by relative path (`pnpm run imports -- --as=relative --check` keeps it so).

- Stand the application up with `App.Instance` in a `Telo.Sequence`'s `with:` and call it; a one-shot application is `Assert.Manifest`; one that prompts is driven with `Channel.ReadUntil` / `Channel.SendLine` / `Channel.End`.
- Give each test its own port, and identify each row it writes per run (`uuidv4()`) — the database file outlives the test.
