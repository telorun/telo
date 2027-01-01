# AI Conversation — SQL

`AiConversationSql.Store` keeps [`ai-conversation`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai-conversation/) conversations in tables on a database you already run (PostgreSQL or SQLite), written against `Sql.Connection` without branching on the engine. The conversation operations (`Create`, `Append`, `Read`, `List`, `Transfer`, …) are re-exported, so an application imports this module and its database alone and writes `AiConversationSql.Create`.

## Why use this

- **It owns its tables** — eight tables under a `tablePrefix`, created on start. Their layout version is recorded and older layouts are upgraded in place; a layout newer than the module understands is refused before anything is touched.
- **Conversations have owners** — each is stored with the owner it was created for, `AiConversationSql.List` answers one owner's, the unowned ones or `all`, and `AiConversationSql.Transfer` moves one owner's to another in one write.
- **Fenced writes in one transaction** — an append locks the conversation's header row while checking the turn, so a superseded turn never writes and two writers never get the same sequence.
- **Bounded paging** — a branch page is one recursive statement walking parent links from the resume point; sibling facts come from one index.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `AiConversationSql.Store` | Provider | `connection`, `tablePrefix` (default `ai_conversation_`), `createTables` (default `true`). |

Tables, schema versions and trade-offs: [store layout](./docs/store-layout.md).

## Example

```yaml
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: AiConversationSql.Store
metadata: { name: store }
connection: !ref db
```
