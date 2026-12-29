# I want to answer questions from my own documents

`semantic-search` is retrieval-augmented answering as a handful of resources: embed the documents at boot, embed the question per request, take the nearest passages and hand them to the model as context.

## What you'll see

At boot the terminal prints `indexed 4 passages at 512 dimensions`, and the API reference opens at `/docs`. `/search` returns the retrieved passages with their scores; `/ask` returns a two-sentence answer and the sources it came from. The corpus is four short runbook passages: rollbacks, migrations, on-call escalation and backups.

## Run it

```sh
OPENAI_API_KEY=sk-... telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/semantic-search/telo.yaml
```

The key is the only thing it asks for. `OPENAI_BASE_URL` points both models at another OpenAI-compatible endpoint.

The routes are open to anyone who can reach them, and every request is a paid model call, so the app caps what it spends: `REQUEST_LIMIT` requests per hour across all callers (120 by default), 300 characters per question and 1024 tokens per answer. **Add authentication before exposing it** beyond your own machine.

## Try this

1. Look at what retrieval finds before asking anything: `curl -s 'localhost:8079/search?q=how+do+i+roll+back+a+bad+release'` returns the rollback passage first, with the highest score. A wrong answer is usually wrong retrieval rather than a wrong model, so check here first. [Test](tests/answers-from-retrieved-passages.yaml)
2. Change the topic: `curl -s 'localhost:8079/search?q=database+migrations'` puts the migrations passage first. [Test](tests/answers-from-retrieved-passages.yaml)
3. Ask: `curl -s 'localhost:8079/ask?q=how+do+i+roll+back+a+bad+release'` answers from the retrieved passages and lists them as `sources`. The test checks that the passage reached the model's prompt. [Test](tests/answers-from-retrieved-passages.yaml)
4. Ask more than the hour's allowance, or a question over 300 characters: a long question is answered `400`, and once the allowance is spent every request is `429` with a `Retry-After` header. [Test](tests/answers-from-retrieved-passages.yaml)

The test points the example at a stand-in for the API, so it needs no key.

## How it works

At boot `indexCorpus` embeds every passage in one batched call and writes the vectors to the store with the text alongside as metadata, so a match carries what it matched and answering needs no second lookup. The store pins `dimensions` to what the embedding model produces, so a mismatched vector is rejected at the write rather than ranked against vectors it has nothing to do with.

A request to `/ask` runs `search`, then `answerFromContext`. `search` embeds the question and asks the store for the nearest `topK` passages; `ask` puts them in the prompt as context. That is the whole of augmented generation: the instruction not to go beyond the context is on the resource, and when the context lacks the answer the model is told to say so plainly.

The two halves of retrieval are separate kinds on purpose. `Embedding.Passage` embeds what you index and `Embedding.Query` embeds what you ask: same model, different wrapping, because providers score a question against a document better when each is told which it is. `VectorStore.Match` takes a vector rather than text and never embeds, so the index does not depend on an embedding provider and swapping one is a one-resource change.

The account is the client: the base URL and the bearer credential sit on one `HttpClient.Client`, so neither model carries a key and both inherit the 401 re-acquire-and-retry.

The allowance is one `RateLimit.Guard` under a single key, run by the mount's guard before the request is read, so a refused question counts too. Its counters live in the process: replicas sharing one allowance need a store they share, and the guard is not atomic across concurrent requests, so the cap is a bound, not an exact count.

## Change it

- Add a passage to `corpus` and ask about it.
- Change `topK` to 1 or 5 and read the difference in `/ask`.
- Keep the index in PostgreSQL: point the same `VectorStoreMemory.Record` and `Match` pair at `vector-store-pgvector` and nothing above them changes.
- Read the corpus from a file or a database instead of inline.
