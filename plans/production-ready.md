---
status: in-progress
priority: medium
depends-on: []
packages: [modules/ai, modules/ai-mcp, apps/hub]
---

# Authoring agent — production readiness

## Problem

The authoring agent's production-readiness work (editor tools, bring-your-own model credentials, documentation retrieval) needs three things from Telo's standard library and hub, which every other agent and hub client can use as well:

1. A tool handler cannot key anything by the tool call it is answering: it receives the model's `arguments` and the caller's typed `context`, never the call's id.
2. A tool provider's listing is cached per agent-stream instance, so a per-turn instance lists every tool provider's tools on every turn — a `tools/list` round trip to the hub each time.
3. The agent knows kinds (from the hub) and grammar (from its primer), but nothing of the guides — so it reasons from schema shape where a guide would have told it the intended pattern.

## Constraints

None.

## Solution

The platform half — the agent's routes, editor tools, bring-your-own-key stack, chat UX and Studio's side — is `plans/production-ready.md` in telorun/platform. It waits on a telo release carrying this half.

**D0 — the call's id and name in a tool's `inputs:` mapping.** The `tool-call` part carries the one id dispatch uses and the `tool-result` answers under, and a call without a provider id gets a generated `call_<uuid>`, unique across turns and processes. A tool handler, though, receives the model's `arguments` and the caller's typed `context`, never the call's id, so the `ai` module changes in one way: a tool's `inputs:` mapping can read the call's id and name.
*Verify:* two concurrent turns whose provider gave no call ids never deliver one turn's editor result to the other's handler.

**H1 — a cached tool listing in the MCP tool provider.** Tool assembly is cached per agent-stream instance, so a per-turn instance would list every tool provider's tools on every turn — a `tools/list` round trip to the hub each time. That listing therefore moves to a cache in the provider, which stays at module level: the MCP tool provider keeps its listing and invalidates it on the server's list-changed notification. Per-turn assembly then reads from that cache.
*Verify:* a turn issues no `tools/list` to the hub after the first.

**F1 — Documentation retrieval.** A `search_docs` tool over the hub's indexed guides and module docs, and `get_module_docs(ref)` beside the existing manifest lookup.
*Before:* the agent knows kinds (from the hub) and grammar (from its primer), but nothing of the guides — so it reasons from schema shape where a guide would have told it the intended pattern.
*After:* it reads the same docs a human would. Delivered as tools on the hub's MCP surface, so every client of the hub gets them rather than this agent alone.
*Verify:* a question about execution zones or durable replay produces an answer that cites the guide's vocabulary rather than the schema's.

## Housekeeping

- Module changes take a `telo release` fragment each:
  - `ai`'s tool-call binding (D0): the call's id and name readable in a tool's `inputs:` mapping, beside `arguments` and `context`. The binding is new vocabulary on `Ai.Tools`' own schema, delivered in `ai`'s artifact, so `ai` needs no floor for it. The agent, which writes it, declares its own.
  - `ai-mcp`'s cached tool listing (H1).
  - The hub's docs tools (F1).
- Nothing in `ai`'s contracts, `openai`, `http-client` or the runner contract changes for H. That is a claim to check at the end, not an assumption to carry.
