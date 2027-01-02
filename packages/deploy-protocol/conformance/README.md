# Deploy protocol vectors

The executable form of the package README and `deploy-protocol-schema.json`. Any implementation, in any language, loads them and must agree with each. `generate-vectors.mjs` writes `requests.json`, `refusals.json` and `tokens.json`, and reads nothing of the package.

- `requests.json` — `{ name, request, parameters, query, headers, body?, response: { status, headers?, body?, text? } }`, at least one per request. `request` is an id of the schema's `x-telo-requests`; `body` is valid by the definition that row names, and the response by the one of its status. `text` is an event stream, each event's `data` valid by the stream's definition. Several hold values and members of tomorrow: a reader accepts them.
- `refusals.json` — `refusals`: a request and the problem it is answered, at least one per refusal code; `requests`: `{ name, definition, value, pointer }`, a body that is refused, `pointer` the member at fault.
- `tokens.json` — `valid`: `{ name, text, content }`, `text` decodes to `content` and, unless `reencodes` is false, `content` encodes to `text`; `invalid`: text that is refused; `several`: the value of a variable holding several tokens, and the addresses they are for.
- `roles.json` — `{ name, sources, place, role }`: what `effectiveRole` answers for the sources, each a `role` and its `projects` and `stages` limits, in a `place`: a stage, `{ projectId, id, protected }`, or a project as a whole, `{ projectId, stageIds }`.
- `addresses.json` — `addresses`: the normalized address and the discovery URL of a text, or `refused`; `same`: whether two are one host's; `origins`: whether a generation's `url` may be the address's; `repositories`: what is stored of a repository's URL.
- `authorities.json` — `files`: a PEM file as a host answers it, and the SHA-256 of each certificate read from it, null for one that is refused; `urls`: where the certificates of an address are fetched.
- `event-stream.json` — `{ name, chunks, events, lastEventId }`: the text as it arrives, the events read, and what `Last-Event-ID` resumes after.
- `headers.json` — `etags`, `idempotencyKeys`, `retryAfter`, and `problems`: an answer and the problem read from it.
- `scenarios.json` — `{ name, features?, steps }`, run against a host that serves `features`, freshly made each time, with one app in two environments and only versions of type `oci` where no feature is named. `$environment`, `$other`, `$app` and `$project` stand for its ids, and `save` names a value of an answer for later steps. A step expects a `status`, a problem's `code`, members of the `body` or `problem` by pointer, members that are `not` something, or the `count` of a page's items.

`@telorun/deploy-protocol/conformance` runs against a live host instead: discovery, the nine required requests and every feature the host advertises.
