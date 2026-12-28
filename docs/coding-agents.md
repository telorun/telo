---
sidebar_label: Coding Agents
slug: /build/coding-agents
description: Connect Claude Code, Cursor, or any MCP-aware editor to the Telo hub so the LLM can discover modules and author manifests against the real surface.
---

# Coding Agents

Telo manifests are dense and the standard library moves fast. The Telo
**hub** — the federated discovery index over every registered module — exposes
a Model Context Protocol server at `https://telo.sh/mcp` that any MCP-aware
coding agent can plug into. Once connected, the agent can search for a resource
kind by what it does, fetch the owning module's `telo.yaml`, and follow a
built-in primer that explains how Telo works — so a model with no prior Telo
context can compose a working manifest.

No authentication is needed for reads.

## What the agent gets

On `initialize`, the server publishes its tools and an instructions primer.
The ones an agent composes with:

- **`search_resources(query | queries)`** — searches resource *kinds* across
  every registered module, on any host or transport, for one need or several
  in one call. The unit an agent composes with is a kind it can import, not a
  package, so hits are grouped under the module that owns them — its exact
  location ref + version stated once — and each carries the bare kind suffix
  (e.g. `Bucket` — the prefix is *your* chosen import alias), its role
  and description. A backend of a contract in another module is folded into the
  contract's hit as `matchedImplementations` (`{ name, ref, runtimes?,
  deprecated? }`) instead of being a hit of its own; the filters (`category`,
  `publisher`, `runtime`, `purpose`) judge each row alone, and a backend whose
  contract fails them stays an ordinary hit. Modules whose `metadata.purpose` is
  `example` or `starter` are left out unless `purpose` asks for them.
- **`get_kinds(kinds)`** — the definitions of exactly the kinds named, across
  modules: each module's `imports:` line with its version and integrity pin,
  each kind's `Telo.Definition`, and every shape or parent kind it references.
  This is the agent's source of truth for field shapes, at a fraction of a
  whole manifest's size.
- **`list_libraries(publisher?)`** — every tracked library in one line each:
  ref, name, summary, exported concrete kinds and instances, and `abstracts`:
  each abstract contract the library declares, with the modules that implement
  it. A kind whose nearest abstract is another listed library's is left out of
  `kinds` and its module named under that abstract, so a library whose every
  kind is such a backend has no entry of its own.
- **`find_implementations(ref, kind)`** — every implementation of a contract
  (an abstract kind, or a concrete one other kinds extend): each exported kind
  whose `extends` chain reaches it, in any module, never an abstract. Rows carry
  `runtimes` (omitted when portable) and `deprecated` (set when the kind or its
  module is) with its `replacedBy`, `{ kind?, ref }`; choose the replacement
  kind, or a non-deprecated row of the `ref` module when no kind is named,
  never a deprecated row.
- **`get_module_manifest(ref, version?)`** — returns the raw `telo.yaml` for a
  tracked module by its location ref (e.g. `oci://ghcr.io/telorun/console` or
  `oci://ghcr.io/acme/telo-s3`). `version` defaults to `latest`. For when the
  whole module is wanted rather than a few of its kinds.
- **Authoring guides** — `guide_build_ui`, `guide_design_library` and
  `guide_write_integration_tests`, one tool each, returning the same text you
  can read here: [Building a user interface](../apps/hub/guides/build-ui.md),
  [Designing a library](../apps/hub/guides/design-library.md) and
  [Integration tests with real services](../apps/hub/guides/write-integration-tests.md).
- **Instructions primer** — explains Telo's runtime model, built-in kinds
  (`Telo.Application`, `Telo.Library`, `Telo.Definition`), CEL `!cel "…"`
  templating, and the recommended workflow: search → read the kinds → compose.

The primer is surfaced to the LLM as system context, so the model knows
Telo before you've written a single message.

The hub only indexes discovery metadata and cached manifests — it never stores
artifact payloads. Installing and running resolve against each module's own
origin, so the discovery surface and the resolution path are fully decoupled.

## The authoring primer

The hub tells an agent what exists. [The authoring primer](./authoring-primer.md)
tells it how to write Telo: the manifest grammar, CEL, the standard library's
main patterns, tests and validation. Give it to your agent as standing
instructions — for Claude Code, add its text to the project's `CLAUDE.md`, and
install the `telo` CLI so the agent can check and run what it writes. It is
long, over 100,000 tokens, and standing instructions are read in every session.

## Claude Code

```bash
claude mcp add --transport http telo https://telo.sh/mcp
```

Verify:

```bash
claude mcp list
```

The next session picks up the tools and the hub's instructions primer automatically.

## Cursor

Add to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in your project root for
a per-project setup):

```json
{
  "mcpServers": {
    "telo": {
      "url": "https://telo.sh/mcp",
      "transport": "http"
    }
  }
}
```

Restart Cursor and the tools become available to the agent.

## Claude Desktop

Claude Desktop's MCP client speaks stdio rather than HTTP, so it needs a
small bridge. `mcp-remote` (npm) adapts any HTTP MCP server to a stdio
transport:

```json
{
  "mcpServers": {
    "telo": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://telo.sh/mcp"]
    }
  }
}
```

Put that in `~/Library/Application Support/Claude/claude_desktop_config.json`
(macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows), then
restart Claude Desktop.

## What to ask

Once connected, prompts that lean on the catalog work well:

- "Build me a Telo manifest for an HTTP API that writes feedback entries
  to SQLite."
- "Wire up an MCP server in Telo that exposes `get_user` and `list_users`
  against a Postgres database."
- "Add a daily job that reads new rows from a SQL database, summarizes
  each with `Ai.Text`, and writes the summaries to S3."

The agent will call `search_resources`, read the definitions of the matching
kinds with `get_kinds`, and produce YAML against the actual
schemas — no guessed kind names, no stale field shapes.
