# Playwright AI

`playwright-ai` — give an AI agent a real web browser: open a browser session, navigate, click,
type, fill forms, upload files, take screenshots and accessibility snapshots, and read pages
built by JavaScript.

The library takes the browsers as its `host` input and exports two tool providers of an
[`Ai.Agent`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/):

| Export | Holds |
|---|---|
| `tools` | the 26 browser tools |
| `unsafeTools` | `browser_run_code_unsafe` alone, which needs approval before it runs |

```yaml
kind: Telo.Application
metadata: { name: ShopAssistant, version: 1.0.0 }
imports:
  Ai: oci://ghcr.io/telorun/ai@0.40.0
  OpenAI: oci://ghcr.io/telorun/openai@0.28.0
  Http: oci://ghcr.io/telorun/http-client@0.28.0
  Pw: oci://ghcr.io/telorun/playwright-local@0.1.0
  PwAi:
    source: oci://ghcr.io/telorun/playwright-ai@0.1.0
    resources: { host: !ref browser }
secrets: { openaiApiKey: { env: OPENAI_API_KEY, type: string } }
targets: [!ref ask]
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
allowedOrigins: ["https://*.acme.example"]
---
kind: Ai.Agent
metadata: { name: assistant }
model:
  kind: OpenAI.ChatModel
  model: gpt-4o-mini
  request:
    kind: Http.Request
    client:
      kind: Http.Client
      baseUrl: https://api.openai.com/v1
      credential: { kind: Http.BearerToken, token: !cel "secrets.openaiApiKey" }
system: Open a browser session first, pass its id to every browser tool, and answer from what the pages show.
maxSteps: 12
toolProviders:
  - provider: !ref PwAi.tools
  - provider: !ref PwAi.unsafeTools
    approval: { include: [browser_run_code_unsafe] }
---
kind: Telo.Sequence
metadata: { name: ask }
steps:
  - name: answer
    invoke: !ref assistant
    inputs: { prompt: "What does the first product on https://shop.acme.example/catalog cost?" }
outputs: { text: !cel "steps.answer.result.text" }
```

**The prompt has to say to open a session first.** The agent's first call is then
`browser_session_open`, and it passes the id to every other tool; there is no default session.
A call to `browser_run_code_unsafe` ends the run asking for a decision (`interrupt` and
`approvalRequests` on the answer) until an approver or a resumed run decides it.

**What `unsafeTools` grants.** `browser_run_code_unsafe` runs the caller's script in the
process that runs the browsers, not in the page: it can read files and environment variables
and reach whatever that machine reaches. It is remote code execution for whoever can call
the tool, so list it only where every caller, and whatever text can steer a model, is trusted
that far. `browser_evaluate` runs inside the page and can do no more than the page's own scripts.

## More

- [The browser tools](docs/browser-tools.md) — every tool and argument, what a call answers,
  failures, and using a remote browser.
