# I want to describe a website and have a team of agents build it

`build-a-website` is a browser chat in which a coordinator agent talks to you, a builder writes the pages of a small website once you approve its plan, and a reviewer checks them. The result is a folder of HTML and CSS files you can open.

## What you'll see

A page with one chat. Describe a website and the coordinator shows you a plan with Approve and Reject buttons. After you approve it, a `build_page` card runs: it opens by itself and lists the builder's steps as they happen, each file it writes among them, then folds to one line. A review follows, run by a second agent that can only read. Press Stop in the middle of a build and the card reads "Interrupted", keeping the steps it had; reload the page and every card opens again with its steps.

The files are written to `./site`, under the directory you run the command in. The app does not serve them, since scripts a model wrote would run on the chat's own address: open `site/index.html` yourself.

## Run it

```sh
ANTHROPIC_API_KEY=sk-ant-... telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/build-a-website/telo.yaml
```

The key is the only thing it asks for. The settings, each with a default:

| Variable | Default | What it sets |
| --- | --- | --- |
| `SITE_DIR` | `./site` | Where the website is written, shared by every conversation. |
| `STATE_DIR` | `.data/build-a-website` | Conversations and the turn journal. |
| `MESSAGE_LIMIT` | `30` | Messages per hour for the whole app. |
| `MODEL` | `claude-sonnet-5-5` | The model of all three agents. |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com/v1` | Anthropic's API, or a gateway in front of it. |
| `PORT` | `8080` | The port of the page. |

**Add authentication before exposing it** beyond your own machine. The page is open to anyone who can reach it and every message is paid model calls, so the whole app shares one allowance of `MESSAGE_LIMIT` messages an hour, whoever writes them (approving or rejecting a plan sends one too). One message can still cost a lot: the coordinator makes up to 20 model calls and starts up to 8 subagents of up to 15 each, every reply up to 8192 tokens.

The builder's file tool and the reading tool refuse a path that leaves `SITE_DIR`. The check reads the path's text only, so **a symbolic link inside `SITE_DIR` is not caught**: point it at a directory that holds none.

## Try this

1. Ask "A one-page site for my bakery, open Tuesday to Saturday" and click Approve: the page is built in the same turn, from your exact words, then reviewed and corrected. The `build_page` card keeps its steps. Ask for another page and no new approval is needed. [Test](tests/builds-once-approved.yaml)
2. Ask for a build before you approve the plan, reject a newer plan, or edit a message from before the approval: the `build_page` card reads "Failed", says the plan is not approved and nothing is written. [Test](tests/blocks-without-a-current-approval.yaml), and [before the first approval](tests/builds-once-approved.yaml)
3. Ask it to write outside the website: each such path is refused and no file appears there. The coordinator itself is offered no tool that writes. [Test](tests/writes-only-inside-the-site.yaml)
4. Send more messages than the hour's allowance: the next one is answered `429` with a `Retry-After` header. A message request over 16 KiB is answered `413` and starts no turn. [Test](tests/caps-what-the-page-spends.yaml)
5. With your own key, ask for a page and open the file it wrote (needs the key and the network). [Live test](tests/live/builds-a-page.yaml)

## How it works

The page is one `Ui.Chat` over a `Chat.Conversation`, served under `/api/chat`. Its agent is an `Anthropic.AgentStream` whose tools are `propose_plan` and two that list and read the site's files.

- `build_page` is a subagent listed under `subagents.types`. It inherits the two reading tools and brings `write_file` through `toolProviders` of its own, so the coordinator never holds it.
- Its `parameters` make it a tool of its own, taking `page` and `brief`. Its `prompt` adds what you wrote, word for word: the chat passes it as `context` through `inputs:`, declared by the subagent's `contextType`, so the coordinator cannot paraphrase it.
- Its `guard` reads the conversation and refuses the start unless the newest plan was approved. Only a click records that decision, so no agent can claim it. One approval covers later pages until a newer plan is proposed.
- `structuredOutput` holds its answer to `{ summary, files }`, and `result` hands the coordinator the summary alone.
- `review_site` has no `parameters`, so it is started by `run_subagent`. It holds the reading tools only and answers `green` or `blocked` with its findings.

The mount's `guard` counts every `POST` but a stop before the request body is read, and the server's `maxBodyBytes` keeps a message small, since each subagent's prompt repeats the messages. The tests run the app against a stand-in for Anthropic's API, so they need no key.

## Change it

- Give the builder a house style: add a tool to its `toolProviders` that reads a style guide, under a name it does not already inherit.
- Add a specialist, such as one that writes the text of a page, as another entry under `subagents.types` with its own `system` and tools.
- Let the builder work without your approval by removing its `guard`, or ask for one before every file with `approval: true` on `write_file`; a subagent's gated call is decided by the agent's `approver`, and denied without one.
- Hide what the subagents do from the browser with `showSubagentWork: false` on the `Chat.Conversation`.
