# I want to chat with an assistant that can look things up

`chat` is a browser chat over Claude. The assistant answers from files you attach, looks up live facts with tools, searches the Telo hub for modules and resource kinds, and saves notes after you approve each one.

## What you'll see

A page with your conversations on the left and the chat on the right. Ask a question and the answer streams in part by part. When the model calls a tool, the call and its result appear in the turn. A note save stops and asks for your approval first. A small model names each new conversation, and a turn keeps running when you close the page: reopen the conversation and it follows the turn that is still going.

## Run it

```sh
ANTHROPIC_API_KEY=sk-ant-... telo run ./examples/chat
```

The key is the only thing it asks for. The page is open to anyone who can reach it and every message is a paid model call, so the app caps what it spends: `MESSAGE_LIMIT` messages per hour across all visitors (60 by default; approving or refusing a tool call sends one too), 64 KiB per message request and 4096 tokens per reply. **Add authentication before exposing it** beyond your own machine. State lives in `.data/chat`; `HUB_MCP_URL` points the hub tools at another MCP endpoint and `ANTHROPIC_BASE_URL` points the model at a gateway.

## Try this

1. Send a message and watch the answer arrive part by part, then see the conversation listed beside the chat. [Test](tests/answers-a-message.yaml)
2. Check the model is offered the example's own tools and the hub's in one set: the same test refuses a request that lacks either. [Test](tests/answers-a-message.yaml)
3. Ask "Use the Telo hub to find a module that serves HTTP" and read the answer, which comes from a hub tool the model called (needs the key and the network). [Live test](tests/live/uses-a-hub-tool.yaml)
4. Send more messages than the hour's allowance: the next one is answered `429` with a `Retry-After` header and starts no turn, whoever sends it. A turn can still be stopped and a file uploaded. [Test](tests/answers-a-message.yaml)

## How it works

A message starts a turn on `Chat.Conversation`, served under `/api/chat` and read by the page for what it offers. The turn runs an `Anthropic.AgentStream` on an Anthropic model, whose request carries the API key and base URL. The turn is written to a journal, so a closed page can reconnect, and the conversation's entries go to SQLite with uploads on disk.

The agent takes its tools from `toolProviders`, and the assistant sees one set:

- `Anthropic.Tools` wraps what you write inline: a `Telo.Sequence` (weather, which geocodes then forecasts), plain HTTP requests whose `inputs:` and `result:` shape the call (Wikipedia, exchange rates), and a file write behind `approval: true`. The model produces the arguments; the `inputs:` mapping turns them into a request. Query values are strings on the wire, so a number is rendered with `string(...)`.
- `AiMcp.ToolProvider` over an `Mcp.HttpClient` lists the hub's tools when a turn starts, so the tool set is discovered at run time and the agent never learns it is MCP. `prefix: hub_` keeps a hub tool's name from clashing with one of the example's own. The endpoint is the `hubMcpUrl` variable, defaulting to the public hub.

Both tools lists live inside the same `toolProviders` list, so the system prompt, the step limit (`maxSteps`) and the turn journal apply to every tool alike. The offline test stands in for both the model and the hub's MCP endpoint, so it needs no key and no network.

The allowance is one `RateLimit.Guard` under a single key, run by the `/api/chat` mount's guard before a request's body is read. It counts every `POST` except an upload and a stop, whose paths it matches whole: a request reaches the guard with its path as the client wrote it, so naming the free routes leaves no spelling of the paid one uncounted. Reading, renaming and deleting conversations are not counted. Its counters live in the process, and the guard is not atomic across concurrent requests, so the cap is a bound, not an exact count.

## Change it

- Add a tool: one more entry under the `Anthropic.Tools` provider, with a `description` the model can choose by and a `parameters` schema.
- Mount a different MCP server by changing `HUB_MCP_URL`, or add a second `AiMcp.ToolProvider` with its own `prefix`.
- Offer only some of the hub's tools by listing them under `include:` on the provider.
- Drop the title model and see conversations stay untitled.
- Make a terminal chat instead: read lines with `Console.readLine`, keep history in a SQLite table, and print the reply from `Anthropic.Agent`'s result, or pipe `Anthropic.TextStream` through `RecordStream.ExtractText` into `Console.WriteStream` to stream it.
