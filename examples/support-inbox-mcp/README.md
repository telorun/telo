# I want to let an assistant work my support inbox

`support-inbox-mcp` is one app with three front doors onto the same two handlers: a REST API, an MCP server an assistant can call, and a web page where a person works the inbox.

```
Http.Server (:8066)
├── /api → Http.Api          ─┐
├── /mcp → Mcp.HttpEndpoint  ─┼─► searchTickets (SQLite.Query)
└── /    → UiReact.App ──────┘   closeTicket   (Telo.Sequence → SQLite.Command)
                                 (the page calls the /api routes)
```

## What you'll see

The page that opens lists the tickets in a table, each open one with a Close button, and the API reference at `/docs`. An MCP client pointed at `http://localhost:8066/mcp` sees two tools, `search_tickets` and `close_ticket`, and the instructions telling it how to use them.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/support-inbox-mcp/telo.yaml
```

Nothing else is needed: the tickets live in a SQLite file, seeded with three rows.

## Try this

1. Search over HTTP: `curl -s 'localhost:8066/api/tickets?q=login'` returns tickets 1 and 3. [Test](tests/serves-tickets-over-http-and-mcp.yaml)
2. Ask the MCP endpoint what it offers with a `tools/list` call. It answers with `search_tickets` and `close_ticket`. [Test](tests/serves-tickets-over-http-and-mcp.yaml)
3. Call `search_tickets` with `{"query":"login"}`. The same two tickets come back rendered as text lines for a model. [Test](tests/serves-tickets-over-http-and-mcp.yaml)
4. Press Close on ticket 2 in the page. It calls the route the assistant's tool also uses, and the inbox then shows `open, closed, open`. [Test](tests/serves-tickets-over-http-and-mcp.yaml)
5. Call `close_ticket` with an id that does not exist. The result sets `isError: true` and says so, instead of failing the call. [Test](tests/serves-tickets-over-http-and-mcp.yaml)

The MCP calls are plain JSON-RPC over HTTP:

```sh
curl -s -XPOST localhost:8066/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
       "params":{"name":"search_tickets","arguments":{"query":"login"}}}'
```

## How it works

`searchTickets` and `closeTicket` are declared once. The HTTP route describes them for a browser (`request.query` becomes SQL bindings, the rows become a JSON body); the MCP tool entry describes them for a model (`argumentsSchema` becomes `inputs:`, the rows become a rendered `content` block). Neither surface wraps the other, and there is no second process to deploy or keep in step. The page is a `UiReact.App` drawn from the `/api` routes.

Notes worth stealing:

- **A miss is not an error.** `close_ticket` on an unknown id sets `isError: true` in the tool result rather than throwing: the model reads the message and picks another id. Throwing is for the caller, `isError` is for the model. `catches:` is there when you do want a JSON-RPC error.
- **Tool descriptions are the interface.** `description` and `argumentsSchema` are the only things the model sees. "The ticket id, as returned by search_tickets" is what stops it inventing ids. The `instructions:` block on `Mcp.HttpEndpoint` is handed to the client on `initialize`.
- **Stateless by default.** `Mcp.HttpEndpoint` mints no session unless `stateful: true`, so a tools-only server scales horizontally with no sticky routing.

## Change it

- Point Claude Desktop, Cursor or your own agent at `http://localhost:8066/mcp` and ask it to close the login tickets.
- Add a third tool, `reopen_ticket`, over a second `Telo.Sequence`.
- Set `PORT` and `DB_FILE` to run a second copy beside the first.
