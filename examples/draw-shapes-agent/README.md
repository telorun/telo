# I want an AI agent to draw what I describe

`draw-shapes-agent` is an HTTP API and a web page where a vision model draws rectangles on a canvas from a description. It looks at its own picture, has an independent reviewer judge it against the request, and redraws until the layout matches.

## What you'll see

A page with a prompt box. Describe a layout, press Draw, and after the agent has converged you see a one-sentence summary and a link to the saved PNG. A press takes a while: the agent makes several model calls. The API reference is at `/docs`.

## Run it

```sh
OPENAI_API_KEY=sk-... telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/draw-shapes-agent/telo.yaml
```

The key is the only thing it asks for, and the model must be vision-capable (`MODEL` picks it; `OPENAI_BASE_URL` points it at another OpenAI-compatible endpoint). Drawings are saved under `./drawings`.

The page is open to anyone who can reach it, and every drawing is paid model calls, so the app caps what it spends: `DRAWING_LIMIT` drawings per hour across all visitors (10 by default), 500 characters per prompt and 4096 tokens per model reply. **Add authentication before exposing it** beyond your own machine.

## Try this

1. Open the page. It offers the "Describe a layout" form. [Test](tests/draws-and-saves-a-picture.yaml)
2. Type "a red square top-left and a blue circle centered" and press Draw. You get a summary and an "Open the drawing" link; the same route answers `curl -s -XPOST localhost:8080/v1/drawings -H 'content-type: application/json' -d '{"prompt":"a red square top-left"}'` with `201 { url, summary }`. [Test](tests/draws-and-saves-a-picture.yaml)
3. Follow the link. The saved picture is served as a PNG under `/drawings`. [Test](tests/draws-and-saves-a-picture.yaml)
4. Ask for more than the allowance, or with a prompt over 500 characters: a long prompt is answered `400`, and once the hour's drawings are spent the route answers `429` with a `Retry-After` header, whoever asks. [Test](tests/bounds-what-it-spends.yaml)

The test plays the model's side of the loop against a stand-in for the API, so it needs no key.

## How it works

The handler mints a document id, then invokes one `OpenAI.Agent` with the id and the request in its prompt. The agent has two tools:

- `draw` renders the shapes onto a blank 1024×768 canvas, saves the PNG under the document id, and returns the image straight back to the model as an image tool result. The model looks at what it drew and adjusts.
- `validate` re-renders the same shapes and has `critic`, a separate `OpenAI.Text` shown the image and the original request, reply `PASS` or `FAIL` with concrete fixes. The agent may only finish on `PASS`.

The model only ever passes the document id and the shape list; the bytes never ride through it. The drawings directory is served at `/drawings`, so once the agent converges the handler returns that link. The vision model declares `accepts` for `image/png`: without it the model takes text only and the image result would be refused. If the agent cannot converge within `maxSteps`, the route answers 502 with the error code.

The allowance is one `RateLimit.Guard` under a single key, run by the `/v1` mount's guard before the request body is read, so a refused prompt counts too. Its counters live in the process: replicas sharing one allowance need a store they share, and the guard is not atomic across concurrent requests, so the cap is a bound, not an exact count.

## Change it

- Add a `color` for the whole canvas, or a circle tool beside `draw`.
- Lower `maxSteps` and ask for something hard to see the 502.
- Drop the `validate` tool and compare how often the first drawing is right.
- Point `DRAWINGS_DIR` somewhere else.
- Lower `DRAWING_LIMIT` to 1 and draw twice to see the 429.
