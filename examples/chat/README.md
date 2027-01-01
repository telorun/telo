# I want to chat with an assistant that can look things up

`chat` is a browser chat over Claude. The assistant answers from files you attach, looks up live facts with tools, splits a comparison between subagents, researches a topic in the background, searches the Telo hub for modules and resource kinds, and saves notes after you approve each one.

## What you'll see

A page with your conversations on the left and the chat on the right. Ask a question and the answer streams in part by part. When the model calls a tool, the call and its result appear in the turn. Ask it to compare two things and it hands each to a subagent, then answers from both. A note save stops and asks for your approval first. Research goes on while you keep chatting: it is listed above the message box with a Stop button, and the assistant gives the report by itself when it is ready. A small model names each new conversation, and a turn keeps running when you close the page: reopen the conversation and it follows the turn that is still going.

## Run it

```sh
ANTHROPIC_API_KEY=sk-ant-... telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/chat/telo.yaml
```

The key is the only thing it asks for. The page is open to anyone who can reach it and every message is a paid model call, so the app caps what it spends: `MESSAGE_LIMIT` messages per hour across all visitors (60 by default; approving or refusing a tool call sends one too), 64 KiB per message request and 4096 tokens per reply. The hourly count is of messages, not of model calls: one message starts at most 4 subagents of up to 5 calls of 4096 tokens each, one research report is up to 9 calls of 2048 tokens each, a chat runs at most 2 at once and each for at most 5 minutes, and at most 3 replies in a row start by themselves to deliver reports. **Add authentication before exposing it** beyond your own machine. State lives in `.data/chat`; `HUB_MCP_URL` points the hub tools at another MCP endpoint and `ANTHROPIC_BASE_URL` points the model at a gateway.

## Try this

1. Send a message and watch the answer arrive part by part, then see the conversation listed beside the chat. [Test](tests/answers-a-message.yaml)
2. Check the model is offered the example's own tools and the hub's in one set: the same test refuses a request that lacks either. [Test](tests/answers-a-message.yaml)
3. Ask "Use the Telo hub to find a module that serves HTTP" and read the answer, which comes from a hub tool the model called (needs the key and the network). [Live test](tests/live/uses-a-hub-tool.yaml)
4. Send more messages than the hour's allowance: the next one is answered `429` with a `Retry-After` header and starts no turn, whoever sends it. A turn can still be stopped and a file uploaded. [Test](tests/answers-a-message.yaml)
5. Ask "Research the history of the bicycle while we keep chatting", then ask something else before it is done: you get that answer at once, and the report arrives by itself. [Test](tests/delivers-research-later.yaml)
6. Ask "Compare the history of the bicycle and the typewriter": two `run_subagent` calls appear in the turn, one per subject, each card showing what its subagent does while it works and keeping those steps afterwards, and the answer draws on both. [Test](tests/splits-a-question.yaml)

## How it works

A message starts a turn on `Chat.Conversation`, served under `/api/chat` and read by the page for what it offers. The turn runs an `Anthropic.AgentStream` on an Anthropic model, whose request carries the API key and base URL. The turn is written to a journal, so a closed page can reconnect, and the conversation's entries go to SQLite with uploads on disk.

The agent takes its tools from `toolProviders`, and the assistant sees one set:

- `Anthropic.Tools` wraps what you write inline: a `Telo.Sequence` (weather, which geocodes then forecasts), plain HTTP requests whose `inputs:` and `result:` shape the call (Wikipedia, exchange rates), and a file write behind `approval: true`. The model produces the arguments; the `inputs:` mapping turns them into a request. Query values are strings on the wire, so a number is rendered with `string(...)`.
- `AiMcp.ToolProvider` over an `Mcp.HttpClient` lists the hub's tools when a turn starts, so the tool set is discovered at run time and the agent never learns it is MCP. `prefix: hub_` keeps a hub tool's name from clashing with one of the example's own. The endpoint is the `hubMcpUrl` variable, defaulting to the public hub.

The `research_topic` tool is itself an agent: `Anthropic.Agent` with its own model, step budget and the same `wikipedia_lookup` tool, which is why that one is a named `Anthropic.Tools` both refer to. `background: { include: [research_topic] }` on the provider entry lets the assistant start it and go on. The turn ends without waiting; the report is kept with the conversation, and a new turn tells the assistant about it. `maxBackgroundTasks` on the agent and `tasks:` on the conversation bound what that costs. A report still running when the app stops is not resumed: it is reported as interrupted.

`subagents` gives the assistant one more tool, `run_subagent`. A subagent is the same agent run again with a fresh conversation, a prompt the assistant writes and the same tools, so nothing is listed twice; what it looks up stays out of the assistant's context, and only its answer comes back. Several asked for in one reply run side by side. `subagents.system` replaces the assistant's prompt, `subagents.tools` withholds `save_note` — a subagent cannot ask you for approval, so a note is saved by the assistant — and `research_topic`, and `maxSteps`, `maxPerRun` and `maxDepth: 1` bound what one message can spend.

All the tool providers live inside the same `toolProviders` list, so the system prompt, the step limit (`maxSteps`) and the turn journal apply to every tool alike. The offline test stands in for both the model and the hub's MCP endpoint, so it needs no key and no network.

The allowance is one `RateLimit.Guard` under a single key, run by the `/api/chat` mount's guard before a request's body is read. It counts every `POST` except an upload and a stop, whose paths it matches whole: a request reaches the guard with its path as the client wrote it, so naming the free routes leaves no spelling of the paid one uncounted. Reading, renaming and deleting conversations are not counted. Its counters live in the process, and the guard is not atomic across concurrent requests, so the cap is a bound, not an exact count.

## Change it

- Run another slow tool in the background: add its name under `background.include` on its provider entry, or write `background: {}` for all of an entry's tools.
- Declare a specialist: a `kind: Ai.Subagent` (`Anthropic.Subagent` here) with a `description` and a `system` of its own, listed under `subagents.types`.
- Add a tool: one more entry under the `Anthropic.Tools` provider, with a `description` the model can choose by and a `parameters` schema.
- Mount a different MCP server by changing `HUB_MCP_URL`, or add a second `AiMcp.ToolProvider` with its own `prefix`.
- Offer only some of the hub's tools by listing them under `include:` on the provider.
- Drop the title model and see conversations stay untitled.
- Make a terminal chat instead: read lines with `Console.readLine`, keep history in a SQLite table, and print the reply from `Anthropic.Agent`'s result, or pipe `Anthropic.TextStream` through `RecordStream.ExtractText` into `Console.WriteStream` to stream it.
