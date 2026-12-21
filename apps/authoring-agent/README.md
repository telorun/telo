# authoring-agent

The AI manifest-authoring agent: an HTTP/SSE application that edits a directory
of Telo manifests on a user's behalf. Studio's chat panel drives it, and it is
itself a Telo Application — the model, the tools, the conversation store and the
rate limits are all declared resources, not code.

The root manifest is a thin transport over `chat/`, a `Telo.Library` that owns
the whole chat backend: an Anthropic-backed `Ai.AgentStream`, the filesystem and
shell tools, the turn journal and its projections in SQLite, and the handler
that ties them together. The split exists so the library's own tests drive the
same handler the HTTP routes do.

## The workspace

**Every path a tool call or a client names is rooted at `WORKSPACE_DIR`.**
Every filesystem tool and every spawned command resolves a relative path
against it, and every path the agent or a client supplies is judged before it
is used: one that is absolute, holds a backslash, starts with a drive letter or
has a `..` segment is refused with `ERR_PATH_OUTSIDE_WORKSPACE` — by
`write_file`, `edit_file`, `apply_changes`, `move_file`, `copy_file`, `read_file`, `list_dir`, `search_files`,
`delete_file`, `telo_check` and `run_manifest`, for every argument of the `telo` tool, and by the
`/workspace` routes (400, nothing applied). A path naming the agent's state
directory, or anything inside it, is refused the same way, by the same tools
and routes. So is a removal — `delete_file`, recursive or not, and each
`delete` entry of `POST /workspace` — naming the workspace root or a directory
the state directory lies beneath: refused whole, before anything is listed,
captured or removed, and the root wherever the state directory is. The rule is
lexical: it judges the
text of a path argument — not where a symbolic link inside the workspace
points, and not what a file the agent wrote goes on to reference: `telo check`
follows a manifest's `imports:` wherever they lead and quotes what it cannot
parse, and a manifest run under `ALLOW_MANIFEST_RUNS` reads anything the
container can. It confines what a tool call can NAME, not what the operating
system or the CLI then resolves. It defaults to `./workspace`.

There are two deployments, and they differ only in what that directory is.

**Standalone** — the agent owns a directory inside its own container. Nothing
else writes it, so the editor keeps its own files in step through the agent's
`/workspace` routes: it seeds the difference before a turn and reads back what
the agent wrote after one. The agent can check manifests but cannot observe an
application running, because there is none.

**Co-resident in a runner session** — the runner mounts the session's
workspace and points `WORKSPACE_DIR` at it. That directory is also where each
application's container runs `telo run --watch` once the user presses Run, so a
file the agent writes reloads a running app: **the agent can change a manifest
and see the consequence.**
The editor no longer talks to the agent about files at all — it reads and writes
the same volume through the runner's `/v1/sessions/:id/workspace` surface, which
is the write path its own saves already take. The agent's `/workspace` routes
stay for the standalone case.

Nothing in the image distinguishes the two. The agent is one writer on a
directory; whether anything else watches that directory is the runner's
arrangement, and setting `WORKSPACE_DIR` is the whole of it.

### The agent's own state

The agent's state is a durable directory it asks its host for: a need named
`agentState`, of type `Telo.DurableDirectory`, with `access: single-writer` —
at most one running agent has it at any moment, which SQLite relies on. A host
names it with `AGENT_STATE_DIR`, or sets `TELO_HOST_STATE_DIR` and the agent's
state is `<TELO_HOST_STATE_DIR>/needs/agentState`, created at load; with
neither, the agent refuses to start (`ERR_NEED_UNMET`, naming
`AGENT_STATE_DIR`). The image sets `TELO_HOST_STATE_DIR=/var/lib/telo-agent`,
and a runner sets it to session storage of its own. `telo needs report
apps/authoring-agent` lists the need. The directory holds `agent.sqlite`,
`attachments/` and, once a turn has changed a file, `checkpoints/`.
`agent.sqlite` holds:

- **the turn journal** (`turn_journal`, `turn_journal_keys`) — every record of
  every turn, under the turn's id. It is the one source of truth: the event
  stream, the records route and the model's history are all read from it;
- **`turns`** — which turns belong to which conversation, in order, when each
  was started or last continued, and when a user aborted it. Metadata about
  journal keys: a turn's status is read from its key;
- **`messages` and `turn_projections`** — the model's history, projected from the
  journal (below). Disposable: dropped, they are rebuilt from the journal;
- **`turn_admissions`** — the records an `Idempotency-Key` replays from;
- **`checkpoint_entries`, `turn_reverts`, `turn_changes`** — what each turn's
  file tools changed, what a revert of it did, and the projection its summary
  is read from (see Checkpoints).

`checkpoints/<turnId>/<sha256>` holds the copies those entries name: a file as
it was before a turn's tool changed it, and as the tool left it. One directory
per turn, never shared between turns, removed with the turn.

It lives outside the workspace, on storage the host keeps, because the
container is the ephemeral part: restarting the agent on the same state
directory keeps its conversations, nothing syncs it, and SQLite runs on the
filesystem it was opened on. Wherever it lies — `AGENT_STATE_DIR` may name a
directory inside the workspace — every tool and both `/workspace` routes refuse
a path inside it with `ERR_PATH_OUTSIDE_WORKSPACE`, as they do the removal of a
directory holding it, or of the workspace root. A workspace from before the
state had a directory of its own may still hold a `.telo-agent` directory:
`GET /workspace`, the per-turn `WORKSPACE STATE:` listing and the `list_dir`
tool leave it out, and Studio never syncs it in either direction.

## Changing files — blocks, moves and copies

The agent writes file text in its reply, not in a tool call: a fenced
`telo-edit` block (SEARCH/REPLACE sections of an existing file) or `telo-file`
block (a whole file). `Ai.AgentStream.textTools` gathers a reply's blocks into
ONE `apply_changes` call (`{ changes: [{ path, patch } | { path, content }] }`,
also advertised as a JSON tool). Everything is decided before anything is
written, inside one workspace-lease hold: each path is a regular file or
absent, the "before" copies of all of them count together against
`MAX_CHECKPOINT_BYTES` / `MAX_CHECKPOINT_FILES`, each patch applies (every
SEARCH must occur exactly once, in order, as the earlier sections left it),
changes naming one path compose in order, and every resulting text passes the
credential scan. Any refusal leaves the workspace and the checkpoint as they
were; otherwise one checkpoint entry per distinct path is recorded, the files
are written in path order, and ONE `telo check` runs over all of them. The
result is `wrote <paths>` and the check. A patch that does not apply is
`ERR_EDIT_SECTION_ABSENT`, `ERR_EDIT_SECTION_AMBIGUOUS` or
`ERR_EDIT_BLOCK_MALFORMED`, leading with the change's position, its path and
the section (and the lines of an ambiguous one); a change with both or neither
of `patch` and `content` is `ERR_CHANGE_FORM_INVALID`. A reply that ends inside
a block runs none of its blocks.

`move_file` and `copy_file` (`{ path, destination }`, over `Fs.Move` and
`Fs.Copy`) take a file or a directory tree and refuse an existing destination
(`ERR_PATH_EXISTS`), a destination inside the source (`ERR_MOVE_INTO_ITSELF` /
`ERR_COPY_INTO_ITSELF`), an absent source (`ERR_PATH_NOT_FOUND`), a path outside
the workspace or a source holding the state directory
(`ERR_PATH_OUTSIDE_WORKSPACE`) and a link or a tree holding one
(`ERR_PATH_NOT_A_FILE`), before anything changes. A move is checkpointed as the
removal of every source file and the creation of each at the destination, a copy
as the creation of each destination file, in one call, so one revert undoes it.
References in a moved or copied manifest are not rewritten, and the result says
so.

## Asking before building

A request to build something new usually leaves decisions unmade — what the
thing exposes, where its data lives, whether it needs auth. The agent surfaces
those before it builds. A request that already answers everything material is
built immediately: asking is conditional on something being unsaid, so a
specified request never pays for a round-trip. Neither does an edit, a fix, or a
second request in a thread that already settled them.

**Questions come in rounds that narrow.** Round one settles the shape — what is
being built, how it runs, which systems it talks to — in at most four questions.
Each later round asks only what the previous answers made relevant, which is
where the specifics live: you cannot ask for a spreadsheet tab's column headers
until you know which tab, and asking for everything at once produces compound
questions ("provide: (1) the id, (2) the tab, (3) the headers, (4) the mapping")
that are unanswerable in a text box. Three rounds is the ceiling; past it the
agent builds with a stated assumption rather than asking again.

Each round writes no files and ends with one fenced block:

````
```telo-questions
{
  "questions": [
    {
      "id": "store",
      "question": "Where does the data live?",
      "options": [
        { "label": "SQLite file", "detail": "no server to run alongside", "recommended": true },
        { "label": "Postgres", "detail": "needs a database running" }
      ]
    }
  ]
}
```
````

A question may instead carry **no options at all** — an *open* question, answered
by typing:

```json
{ "id": "sheetColumns", "question": "What are the column headers of that sheet, in order?" }
```

That form exists because the failure it prevents is the expensive one. The agent
reads module fields from the hub and must never guess them; the same rule applies
to the user's own systems — a spreadsheet's columns, a tracker's field names, the
key two sources are joined on — except that no tool can answer, so it asks. A
made-up column name is not a syntax error: the manifest checks clean, runs, and
produces a wrong report, which nothing in the toolchain catches. Offering invented
options there would be worse than asking openly, since picking one makes the user
confirm a guess.

Exactly one option per question carries `recommended: true`, where there are
options at all. Studio renders the block as clickable options and sends the picks
back as an ordinary chat message,
so a client that does not parse it — or a user who turns the options off — reads
the same questions as text and answers them by typing. The agent is never told
which happened.

**Every question also takes an answer in the user's own words.** The options are
the agent's guesses at the useful answers, not the set of legal ones — a card
that accepted only them would make the agent's imagination the limit of what can
be built — so the prompt requires an answer from outside the list to be built as
written, never snapped to the nearest option offered.

It is a block in the reply text rather than a tool call because a tool result
feeds the model loop straight into another step: a tool cannot end a turn, and
ending the turn is what asking a question is for.

**The agent is told what is in the workspace, rather than looking it up.** Every
turn opens with a `WORKSPACE STATE:` message listing the workspace's paths (the
same exclusions the `list_dir` tool applies), or saying it is empty. It exists
because the agent asked "new application, or extend an existing one?" against an
empty workspace — a question the runtime can answer exactly and for free, and one
that reads as not having looked. A tool the model must remember to call is a tool
it sometimes will not; a message in the turn is not.

**It is told the time the same way.** Each turn also opens with a `CURRENT TIME:`
message in UTC, so "last week" and "since Friday" resolve to real dates instead
of guesses, and the agent reports the absolute range it resolved them to. It
rides the per-turn message rather than the system prompt because that prompt is a
literal fixed at load: a date stamped there would be the date the process
started, for as long as it runs. UTC because a report whose boundaries genuinely
depend on your timezone is a question worth asking, not an offset worth guessing.

**Thinking is visible.** The model resource asks for `reasoning.summary`, so each
turn streams a précis of its reasoning as `reasoning-delta` parts alongside the
answer, and Telo Studio shows them as a collapsible **Thinking** block. That
summary is all a client can ever show: the reasoning itself comes back encrypted,
is replayed through `providerState` so the chain survives the tool loop, and is
never readable. It is not persisted as the assistant's message either — the
conversation history keeps the answer, not the thinking.

## What it builds

An application is never one file. The agent splits the work into **feature
libraries** (one `Telo.Library` per domain area), writes **tests** against their
exports, and only then wires the application:

```
apps/todo/telo.yaml            # wiring only — imports, ports, targets
apps/todo/ordering/telo.yaml   # Telo.Library — one domain area
apps/todo/tests/telo.yaml      # Test.Suite over the files beside it
apps/todo/tests/*.yaml         # one test per behaviour
```

That split is what makes the behaviour testable at all: nothing can import a
`Telo.Application`, so anything written into `apps/<slug>/telo.yaml` is
reachable only by running the whole app. A test imports the feature library by
relative path — the same thing the app imports — so it exercises the real code
without standing up ports, servers or secrets.

The suite's `exclude` carries `telo.yaml` because discovery is a plain glob with
no notion of the file it was declared in: without it the suite runs itself.

**Outbound APIs are mocked, not called.** A test that needs a third-party service
stands an `Http.Server` up inside its own sequence — in `with:`, so it is torn
down and its port freed when the run ends; a module-level server would hold the
kernel open and the test would pass and then hang. The library under test is
pointed at it by setting its base-URL variable at the import, which is why that
URL and its credential are library variables from the start: a library with the
vendor's URL written into it cannot be tested at all.

## Running manifests

`run_manifest` executes one manifest — a test suite, a single test, or a
throwaway probe. It is **off by default** and `ALLOW_MANIFEST_RUNS` turns it on;
when off it refuses with `ERR_MANIFEST_RUNS_NOT_ALLOWED` and the agent falls back
to checking manifests and asking questions it might otherwise have answered
itself.

The default is the security boundary, not a preference, and the switch grants
strictly more than "run the tests". A manifest the agent wrote is arbitrary
code: it can declare a `Shell.Command`, read any file the container can, and
reach the network **with whatever credentials that container holds**.
`Shell.LocalHost.env` is an *overlay*, so a child inherits every operator
variable except the ones named — provider keys are scrubbed, and whatever else
is set is not, because a module cannot enumerate it. There is no narrower
reading available: once a manifest can run, it can call your live third-party
systems. So turn it on only where the person prompting owns the container — a
per-session or co-resident agent in the user's own workspace, which is already
where their `telo run --watch` executes the same manifests — and never for an
agent open to anonymous callers.

Runs are bounded by a timeout (`runTimeoutMs`, 120s), because a test suite
terminates and an application does not, and pointing the runner at an app is an
easy mistake.

### Probes — discovering instead of asking

With runs enabled, the agent answers its own questions where it can. Given a
spreadsheet id and a token it writes a throwaway manifest under `.probes/`, runs
it, reads what it printed, and deletes it — so it learns the tabs, the column
headers and the real shape of the data rather than asking you to transcribe
them. What it still has to ask is the part nothing can discover: the identifier,
and which identity to authenticate as where several plausibly exist. It does not
ask what to CALL the environment variable — that name is one the manifest
declares, so it picks it and tells you which vars to set when it is done.

**A missing credential is not the end of it.** The agent drives OAuth consent
itself rather than reporting that it has none: it prints a verification URL and a
code, you approve on your own machine, and it polls. It uses the **device flow**
because it runs in a container your browser cannot reach, so a redirect has
nowhere to land. That happens across two runs — a poll cannot outlast the run
timeout while a human signs in — so the first prints the link, the turn ends
there, and the next run polls and does the reading in one go, since an in-memory
grant does not survive the process that obtained it. The one thing it cannot do
for you is register the application: you create the OAuth client and give it the
id and secret, which it reads from variables it names and reports back to you.

**Probes read; they never write.** That is a rule in the prompt, and the prompt
is not an enforcement mechanism — the agent authors the probe, so nothing in the
tool prevents one that mutates. **The real control is the credential's own
scope.** Hand it a read-only token (`spreadsheets.readonly`) and the boundary
holds regardless of what the model writes. A failed probe is reported and turned
back into a question, never quietly replaced with a guess.

## Routes

| Route | Purpose |
| --- | --- |
| `POST /chat` | Start a turn in a conversation. `200 {turnId}`, or a coded refusal (below). Takes an optional `Idempotency-Key` header |
| `GET /chat/{turnId}/events` | The turn's records as SSE frames, replayed and then tailed (below) |
| `POST /chat/{turnId}/abort` | Cancel the turn's running attempt. No body. `200 {cancelled}` (below) |
| `POST /chat/{turnId}/continue` | Continue an interrupted turn inside the same turn. No body. `200 {turnId, fromId}` (below) |
| `GET /chat/{turnId}/changes` | What the turn changed on balance, as diffs. `200 { files, revert }` (see Checkpoints) |
| `POST /chat/{turnId}/revert` | Put back what the turn changed. No body. `200 { revert, revision }` (see Checkpoints) |
| `POST /conversations` | Mint a conversation. `201` Conversation (see Conversations) |
| `GET /conversations?limit=&archived=&q=&before=&beforeId=` | List conversations, newest activity first. `200 { conversations, next }` |
| `GET /conversations/{id}` | One conversation. `200` Conversation |
| `PATCH /conversations/{id}` | Rename and/or (un)archive: `{ title?, archived? }`. `200` Conversation |
| `DELETE /conversations/{id}` | Delete a conversation and everything it holds. `204` |
| `DELETE /conversations/{id}/turns?from=&revision=` | Remove a turn and every later one. `200 { removedTurns, conversation }` |
| `POST /conversations/{id}/branch` | A new conversation copying every turn through `{ throughTurnId }`. `201` Conversation |
| `GET /conversations/{id}/records` | The conversation's turns and their records, paged (below) |
| `POST /conversations/{id}/attachments` | Upload one file for a message of the conversation. `201 { id, name, mediaType, size }` (see Attachments) |
| `GET /conversations/{id}/attachments/{attachmentId}` | An uploaded file's bytes, as `application/octet-stream` |
| `GET /workspace` | Content-hash tree, for diffing against the client's own files |
| `POST /workspace` | Apply an explicit write/delete change set. `503 ERR_WORKSPACE_BUSY` when the workspace stays locked (see Checkpoints) |
| `GET /workspace/file?path=` | One file's contents |
| `GET /capabilities` | The capability document — who this agent is and what it serves (see The capability document) |
| `GET /health` | `200 { status: "up" }` — liveness. Unguarded |
| `GET /ready` | `200 { ready: true, reasons: [] }`, or `503 { ready: false, reasons: [{ code, message }] }` with `SCHEMA_UNAVAILABLE` (the conversation database cannot be read), `MODEL_CREDENTIAL_MISSING` (`ANTHROPIC_API_KEY` is empty) or `WORKSPACE_NOT_WRITABLE` (writing and removing `.telo/agent-ready-probe` failed). Each message is fixed; the failure's own text goes to the log as a `warn` record. Unguarded |

Every route but `/health` and `/ready` passes one guard, before the request
body is read:

- **Origin.** A request whose `Origin` is not in `ALLOWED_ORIGINS` is refused
  `403 { error, code: "ERR_ORIGIN_NOT_ALLOWED" }` — CORS alone only stops a
  browser from reading the answer, not the request from running. A request
  with no `Origin` (a CLI, a server) goes on to the token check. `*` admits
  every origin except `null` (a sandboxed or file page), which must be listed.
  Narrowing it, list the Studio origins you use: `https://studio.telo.run` for
  the web editor, and the desktop app's `tauri://localhost` (macOS, Linux),
  `http://tauri.localhost` and `https://tauri.localhost` (Windows).
- **Token.** When `AGENT_TOKEN` is set, a request without
  `Authorization: Bearer <token>` (scheme case-insensitive) is refused
  `401 { error, code: "ERR_UNAUTHENTICATED" }` with `WWW-Authenticate: Bearer`.
  The comparison is of HMACs keyed by the token, so its timing reveals nothing
  about a guess. Unset, every route is open, and the agent says so once at boot
  in a `warn` record naming what is exposed.

CORS preflight is answered before the guard, so a browser can ask whether it
may send `Authorization` before it has a token.

Every non-200 answer from `POST /chat` is `{ error, code, … }`, and the `code`
is what a client branches on:

| Status | `code` | Meaning |
| --- | --- | --- |
| 404 | `ERR_CONVERSATION_NOT_FOUND` | No such conversation on this agent — it mints every id (`POST /conversations`) |
| 410 | `ERR_CONVERSATION_REMOVED` | The conversation was deleted |
| 409 | `ERR_CONVERSATION_ARCHIVED` | The conversation is archived; unarchive it to continue it |
| 429 | `ERR_RATE_LIMITED` | Too many turns from this client address. Carries `retryAfter` (seconds) |
| 429 | `ERR_AT_CAPACITY` | The operator's spend ceiling is reached. Carries `retryAfter` (seconds) |
| 409 | `ERR_TURN_IN_PROGRESS` | A turn is already running for the conversation. Carries `activeTurnId` |
| 409 | `ERR_IDEMPOTENCY_KEY_IN_FLIGHT` | A request with the same key is still being admitted; retry with the same key |
| 422 | `ERR_IDEMPOTENCY_KEY_REUSED` | The key was already used for a different message in this conversation |
| 500 | the failure's own code | Anything else |

A refused start leaves nothing behind: the conversation check, the throttle
and the budget refuse before anything is written, and a start refused because
another turn is running — or failing after its reservation, at the claim, the
`turns` row or the lease — takes back its reservation and whatever of its
journal key and `turns` row it wrote. A failure is answered with its own code.

**Admission order.** A turn's journal key is claimed first; only then is its
`turns` row written — in one transaction with the conversation's `revision`
bump, and only while the conversation is live and unarchived. So a `turns` row
never becomes visible before its key is claimed, and a deletion that read the
conversation's revision before the turn existed fails its compare-and-set. A
conversation deleted or archived between the check and that write refuses the
start there with the same codes, and the claimed key is removed and the
reservation refunded.

**`Idempotency-Key`** (optional, 1–255 characters) makes a retried POST safe.
The admission runs at most once per `<conversationId>:<key>`: a repeat returns
the original `200 { turnId }` instead of starting a second turn. The same key
with a different message (compared by SHA-256) is `ERR_IDEMPOTENCY_KEY_REUSED`.
The record lives in `agent.sqlite` for 24 hours, so it survives a restart. A
refusal releases the key, so retrying after a 429 is a fresh attempt rather than
a replay of the refusal. Without the header nothing is deduplicated. Send one key
per message, and the same key on every retry of that message.

One turn at a time per conversation: `ERR_TURN_IN_PROGRESS` refuses a second
turn in the same conversation. Turns of different conversations can run at
once; what keeps two writers off the same file is the workspace write lease
(see Checkpoints). Both locks are held in memory.
There is deliberately no single-file write route — a change set of one is the
same thing without a second set of concurrency rules.

**`POST /chat/{turnId}/abort`** cancels the turn's running attempt through the
conversation's lease: the model call and the running tool see the cancellation
at once, so the workspace stops changing; the journal fails the key with
`ERR_INVOKE_CANCELLED`, which is the event stream's last frame; the reservation
is settled to what the completed model calls cost; and the conversation takes
its next `POST /chat` immediately. It answers `{ cancelled: true }`, or
`{ cancelled: false }` when nothing was running for the turn. An unknown turn is
404 `ERR_TURN_NOT_FOUND`, a removed one 410 `ERR_JOURNAL_KEY_REMOVED`. The
cancellation is process-local, like the lease: it reaches a turn this process
runs.

**`POST /chat/{turnId}/continue`** picks an interrupted turn back up — one that
failed, or whose process died — as another attempt at the **same** turn: same
id, same records, same event stream. The model is given the turn's recorded
history in full — every tool call and result the interrupted attempt recorded —
followed by a note naming what interrupted it and every tool call it started
with no recorded result ("effect unknown — check before repeating"), so it goes
on from where it stopped instead of starting over. It answers
`200 { turnId, fromId }`: `fromId` is the turn's last record before the new
attempt, whose `turn-continued` record comes next, so a client re-attaches to
the event stream from the last id it saw. Refusals, checked in this order:

| Status | `code` | Meaning |
| --- | --- | --- |
| 410 | `ERR_JOURNAL_KEY_REMOVED` | The turn was removed — also while it is marked removed and its cleanup has not finished |
| 404 | `ERR_TURN_NOT_FOUND` | No such turn on this agent |
| 410 / 409 | `ERR_CONVERSATION_REMOVED` / `ERR_CONVERSATION_ARCHIVED` | Its conversation was deleted, or is archived |
| 409 | `ERR_TURN_IN_PROGRESS` | A turn of the conversation is still running — this one (its stream was lost, not its work) or a later one. Carries `activeTurnId` |
| 409 | `ERR_TURN_NOT_CONTINUABLE` | Carries `reason`: `finished`, `aborted` (a user's abort is a chosen ending), or `superseded` (a later turn exists; only the last turn continues) |
| 429 | `ERR_RATE_LIMITED` / `ERR_AT_CAPACITY` | As for `POST /chat`, with `retryAfter` |

Each attempt reserves against the budget and settles on its own; a continue that
fails before its attempt starts refunds its reservation and answers with the
failure's own code. A continue takes the turn's journal key over **before** it
counts as a change to the conversation, so a deletion or truncation that reads
the turn while it is being continued finds it running (409) — and one that
removed the conversation or the turn first leaves the continue refused (410,
or 409 once archived), the key given back failed with its recorded error, and
no attempt started. A continue that finds the turn already taken over by
another continue answers 409 `ERR_TURN_IN_PROGRESS` naming the turn itself.

### Conversations

The agent mints every conversation (`POST /conversations`) and owns its row. Every
conversation route answers the same shape:

```
Conversation = { id, title, createdAt, updatedAt, model, messageCount, totalTokens, archived, revision }
```

`title` is null until one is generated or set. `model` is the model the latest
turn's latest attempt ran on (null with no turns), `messageCount` two per turn
(a failed turn included), `totalTokens` every token the turns' model calls
reported — each agent call, and the calls that named and summarized the
conversation — all derived from the live turns when read, never stored.
`revision` counts changes, and it and `updatedAt` move together, in the same
transaction as the change, on: a turn's admission, a continue, a turn's ending,
a generated title applied, a PATCH, a truncation, the deletion, and a revert
that recorded an outcome. A client
that polls `GET /conversations/{id}` and sees `revision` move re-reads the
records.

- **`GET /conversations`** lists by `updatedAt` then `id`, both descending.
  `limit` (default 50, at most 200); `archived=true` lists only archived
  conversations (default: only unarchived); `q` (1–200 characters) is a
  case-insensitive substring of the title or of the text of a user or assistant
  message — not tool calls or results, reasoning or summaries; a continued
  turn's note is user text and is searched. `next` is `{ before, beforeId }` —
  pass both back for the following page — or null on the last.
- **`PATCH /conversations/{id}`** takes `{ title?, archived? }`, at least one. A
  title is 1–200 characters with one that is not a space, stored trimmed, and
  never reset to null; anything else is 400. An archived conversation is
  listed only with `archived=true` and is readable, exportable, branchable,
  renamable and deletable, but takes no turn: `POST /chat`, continue and
  truncation answer 409 `ERR_CONVERSATION_ARCHIVED`.
- **`DELETE /conversations/{id}`** answers 204. It is refused 409
  `ERR_TURN_IN_PROGRESS` (with `activeTurnId`) while the latest turn runs —
  abort it, wait for its stream to end, then delete. The tombstone is a
  compare-and-set on the `revision` read beside that check, so a turn admitted
  in between makes it re-read and re-check rather than delete a running turn;
  it marks every turn removed and drops their projection rows in the same
  transaction, then each marked turn's journal key and rows are removed.
  Repeating it on a deleted conversation finishes an interrupted removal and
  answers 204 again. An unknown id is 404.
- **`DELETE /conversations/{id}/turns?from={turnId}&revision={n}`** removes
  turn `from` and every later one — what Retry, Edit & resend and Delete from
  here compose before a fresh `POST /chat` with a new `Idempotency-Key` — and
  answers `200 { removedTurns, conversation }`. Refused, in order: 404/410 for
  the conversation, 409 `ERR_CONVERSATION_ARCHIVED`, 404 `ERR_TURN_NOT_FOUND`
  (`from` is not a live turn of it), 409 `ERR_TURN_IN_PROGRESS` (its latest
  turn runs), 409 `ERR_CONVERSATION_CHANGED` carrying the current `revision`
  (compared inside the marking transaction). Removed turns go through the
  deletion's removal; a summary held by a removed turn goes with it.
- **`POST /conversations/{id}/branch`** `{ throughTurnId }` answers 201 with a
  new conversation holding a copy of every live turn through that one, record
  for record under new ids in the same order: a finished turn finishes, a failed
  or aborted one fails with its recorded error, a summary is remapped onto the
  copies, and the title is `<title> (branch)` when that is at most 200
  characters, else the source title's first 190 characters, trailing
  whitespace trimmed, followed by `… (branch)` — within PATCH's bound, counted
  the same way (null when untitled). The source,
  which may be archived, is never modified. Refused: 404/410 for the source,
  404 `ERR_TURN_NOT_FOUND`, 409 `ERR_TURN_IN_PROGRESS` when a copied turn runs,
  409 `ERR_CONVERSATION_CHANGED` when one is removed during the copy.

A deleted conversation answers 410 `ERR_CONVERSATION_REMOVED` on every conversation route except a repeated `DELETE` (204, which finishes the removal), and to `POST /chat`, for `RETENTION_DAYS`, then 404; its turns answer 410 `ERR_JOURNAL_KEY_REMOVED` as long.

| Status | `code` | Where |
| --- | --- | --- |
| 404 | `ERR_CONVERSATION_NOT_FOUND` | Every conversation route and `POST /chat`: no such conversation |
| 410 | `ERR_CONVERSATION_REMOVED` | Every conversation route, `POST /chat` and continue: it was deleted |
| 409 | `ERR_CONVERSATION_ARCHIVED` | `POST /chat`, continue, truncation: it is archived |
| 409 | `ERR_CONVERSATION_CHANGED` | Truncation (with `revision`) and branch: it changed under the request |
| 409 | `ERR_TURN_IN_PROGRESS` | Deletion, truncation, branch: a turn runs (with `activeTurnId`) |
| 404 | `ERR_TURN_NOT_FOUND` | Truncation and branch: the turn is not a live turn of the conversation |
| — | `ERR_CONTEXT_COMPACTION_FAILED` | A turn's recorded error when summarizing its history failed (see The model's history); `data.cause` is the call's own error, or `ERR_SUMMARY_INCOMPLETE` (the reply did not end with `stop` — cut at its cap, say) or `ERR_SUMMARY_EMPTY` (it held no text) |
| — | `ERR_TITLE_INCOMPLETE` | A `conversation-title` record's error when the model's reply did not end with `stop` (cut at its cap, say) |
| — | `ERR_TITLE_EMPTY` | A `conversation-title` record's error when the model's reply held no usable title |

### A turn's records

`POST /chat` claims the turn's journal key before it answers, so the turn exists
the moment its id does. The turn then records, in order:

| Record `type` | What it is |
| --- | --- |
| `user-message` | Always first: `{ content, model }` — what was asked, and the model answering it |
| `turn-continued` | Opens each attempt after the first: `{ note, model }` — what the model was told about the interruption, and the model answering |
| `conversation-title` | Right after the lead record of a new turn in an untitled conversation, in one of three forms: `{ title, model, usage }` — the conversation took `title`; `{ model, usage }` — the call returned a title, but the conversation was named meanwhile, so it was not applied; or `{ error: { code, message } }` (with `model` and `usage` when the call returned) when naming it failed. A `title` in the record is always one the conversation was given |
| `context-summary` | Right after the lead record (and title) of an attempt that compacted the history: `{ throughTurnId, summary, model, usage }` — the summary covers every turn through `throughTurnId`. When the summary call returned an unusable reply, `{ throughTurnId, error: { code, message }, model, usage }` with no `summary`, right before the turn fails: it is no summary, and counts only for its usage |
| `text-delta`, `reasoning-delta` | The reply and the model's summary of its thinking, as they stream |
| `tool-call`, `tool-result` | A tool the model called, and what came back (`toolCall.id` = `toolResult.toolCallId`) |
| `provider-state` | The model's own replay material (encrypted reasoning); nothing to render |
| `step-finish` | The end of one model call, with its usage |
| `finish` | The end of the turn, with the usage of every call summed; `limit: "max-steps"` when the turn spent its step budget (below) |

A turn that fails records no terminal record of its own: the journal marks the
key failed with the error's code, message and data, and every reader is told.
Its status is `running` while its key is open, `finished` once the key finished,
`failed` once the key failed — including a turn whose process died, which the
journal fails as `ERR_JOURNAL_WRITER_LOST` once its writer has been silent for 30
seconds — and `aborted` when a user's abort failed it with
`ERR_INVOKE_CANCELLED`. A shutdown cancels a turn the same way, and that turn
stays `failed`, so it can be continued.

**A spent step budget is a completed turn, not a failure.** A turn may take 40
model calls. When they are spent, one more call is made in which the model may
not use a tool — the tools stay declared, with `tool_choice: "none"` — and
writes a wrap-up: what is done, what is not, and the next step. The turn ends
`finished`, settled and projected like any other, with a summary, and its
`finish` record carries `limit: "max-steps"`. A client offers "Continue" on such
a turn by starting a NEW turn whose message is `Continue.`; the agent's prompt
tells it to resume the next step it listed. `POST /chat/{turnId}/continue` stays
what it was: another attempt at an *interrupted* turn.

**`GET /chat/{turnId}/events`** streams them as SSE frames: each record is a
`message` event whose `id:` line is the record's id and whose data is
`{ id, data }`. A running turn replays and then tails; a finished one replays and
ends; a failed one replays and ends with an `event: error` frame carrying
`{ code, message }` — and so does a turn removed while it is read
(`ERR_JOURNAL_KEY_REMOVED`). Resume after the last id seen with the
`Last-Event-ID` header (a browser's `EventSource` sends it by itself) or
`?lastEventId=`; the header wins, and a value that is not digits is 400. A turn
nobody started is 404 `ERR_TURN_NOT_FOUND`; a removed one is 410
`ERR_JOURNAL_KEY_REMOVED` for `RETENTION_DAYS` after its removal.

**`GET /conversations/{id}/records?fromTurn=&fromId=&limit=`** returns
`{ turns: [{ turnId, status, error, startedAt, summary, revert, records: [{ id, data }] }], next }`
— `limit` records per page (default 2000, at most 10000). `summary` is null
while the turn runs and `revert` null until the turn was reverted (see
Checkpoints). Each turn's status and
error come from the same snapshot its page was planned from, so a turn that ends
while the page is read is reported `running` with the records up to that point,
and a client attaching to its event stream from the last of them receives the
rest. `next` is `{ fromTurn, fromId }` for the following page, or
null on the last. A `fromTurn` that is not one of its turns is 404
`ERR_TURN_NOT_FOUND`; an unknown conversation is 404
`ERR_CONVERSATION_NOT_FOUND`, a deleted one 410 `ERR_CONVERSATION_REMOVED`, and a
removed turn is not listed. The records of a turn are
exactly the frames its event stream delivers, so a client renders a conversation
it opens and a turn it follows with the same fold.

### Attachments

A message may carry files. A client uploads each one to the conversation first,
then names the ids it got back in `POST /chat`'s `attachments`.

- **`POST /conversations/{id}/attachments`** takes a `multipart/form-data` body
  holding **one** part named `file`, read as it arrives, and answers 201 with
  `{ id, name, mediaType, size }`. `name` is the part's file name without any
  directory. `mediaType` is what the file's own leading bytes prove, or the
  part's declared type where bytes prove nothing (text).
- **`POST /chat`** takes `attachments: [id]` — at most 10, each an upload of
  that conversation. The turn's first record keeps what each is:
  `user-message { content, attachments: [{ id, name, mediaType, size, sha256 }], model }`
  (`attachments` is absent on a message with none).
- **`GET /conversations/{id}/attachments/{attachmentId}`** streams the bytes
  back. The response is always `application/octet-stream`; the name and media
  type are on the upload's answer and on the record.

**What the model receives.** An image (`image/png`, `image/jpeg`, `image/gif`,
`image/webp`) and a PDF reach it as themselves, on every turn whose history
still holds the message. Any other accepted type — `text/*`,
`application/json`, `application/yaml`, `application/x-yaml` — reaches it as
text, headed `ATTACHED FILE <name> (<mediaType>):` and cut at
`MAX_TOOL_RESULT_BYTES` characters with a `[truncated: …]` marker. A text file
that is not UTF-8 is replaced by a note saying so, and an upload whose bytes
are gone by a note that it is no longer available.

**An upload belongs to its conversation and is removed with it, never
before.** A turn names it by id, so Retry and Edit & resend send the same ids
again, and a branch gets its own copy of every upload under the same ids. A
file uploaded and never sent therefore stays until the conversation is deleted
or retention removes it; a conversation holds at most 100 files.

| Status | `code` | When |
| --- | --- | --- |
| 404 / 410 / 409 | `ERR_CONVERSATION_NOT_FOUND` / `ERR_CONVERSATION_REMOVED` / `ERR_CONVERSATION_ARCHIVED` | The conversation cannot take an upload |
| 409 | `ERR_ATTACHMENT_LIMIT` | The conversation already holds 100 files (with `max`) |
| 400 | `ERR_ATTACHMENT_MISSING` | The body is not multipart, holds more than one part, or has no part named `file` |
| 415 | `ERR_ATTACHMENT_MISLABELLED` | The content contradicts the declared type (with the proven `mediaType`) |
| 415 | `ERR_ATTACHMENT_TYPE_NOT_ACCEPTED` | A type the agent does not take (with `mediaType` and `accepted`) |
| 413 | `ERR_ATTACHMENT_TOO_LARGE` | The file is larger than `MAX_ATTACHMENT_BYTES` (with `maxBytes`) |
| 413 | `ERR_REQUEST_BODY_TOO_LARGE` | The whole request is larger than `MAX_ATTACHMENT_BYTES` + 64 KiB — the server's own answer, in its `{ error: { code, message, data } }` envelope |
| 404 | `ERR_ATTACHMENT_NOT_FOUND` | Reading an id this conversation does not hold, or whose bytes are gone |
| 422 | `ERR_ATTACHMENT_NOT_FOUND` | `POST /chat` names an id this conversation does not hold (with `attachmentIds`); no turn starts |
| 422 | `ERR_TOO_MANY_ATTACHMENTS` | `POST /chat` names more than 10 (with `max`); no turn starts |

A refused upload stores nothing. A body that is not multipart at all is
answered by the server before the route runs, as 500
`ERR_REQUEST_BODY_NOT_STREAMED`.

### The model's history

The model does not read the journal record by record: each turn is **projected**
into `messages` — the user's message, then per model call an assistant row (its
text and the tool calls that got a result) followed by the `tool` rows answering
them — and `turn_projections` records how far each turn was projected, the
provider state it ended with and the model that produced it. A turn is projected
when it ends, however it ends — after its reservation is settled, so a failed
projection still ends the turn with its error but never leaves the reservation
held — and before any history read every turn whose
journal holds records its projection has not seen is caught up. A tool call with
no recorded result is left out, since the provider refuses a call with no
answer. A `turn-continued` record closes the interrupted model call like the end
of a call does and adds its note as a user message, so a continued turn replays
every attempt in order. The last recorded provider state is replayed only to an
attempt running on the model that produced it, and never across a summary.
`rebuildProjection` (exported by the chat library) projects a conversation again
from its journal; `catchUpProjections` runs at boot and projects every turn a
migration left unprojected, and every turn whose projection was not taken at
its ending — one a crash cut off.

### Checkpoints

**Every change `write_file`, `edit_file`, `apply_changes`, `delete_file`, `move_file` and `copy_file` make is checkpointed
under its turn, before the workspace is touched.** Per call: the files it
touches are found (the path; for a recursive delete, every regular file under
it), the bounds below are checked, each file's current copy is stored under
`checkpoints/<turnId>/<sha256>`, one entry per path is recorded — turn, path,
the digest before (null: the file did not exist) and the digest the call will
leave (null: deleted) — only while the turn exists and is not removed, then the
file is written and the entries confirmed. A continued attempt keeps the turn
id, so its entries extend the same checkpoint. The digest after a write is that
of the exact bytes written, and that copy is stored too. A call for a turn
removed meanwhile is refused and removes the copies it stored, so copies exist
only under live turns; the copies of a write that failed stay in the turn's
directory and go with the turn.

**An entry is settled, never assumed.** An entry of a live turn whose write is
not known to have happened is settled from the file it names: confirmed when
the file holds the entry's "after" (for a deletion: the path is absent),
removed otherwise. Entries of a turn marked removed go with that turn's
removal instead. Settlement happens at three moments. By the failing call
itself; a cancelled call leaves its entries to its turn's ending: a call that
fails after recording its entries settles them before it raises, so a
recursive delete that fails part-way keeps an entry for each file already
gone. At a turn's ending, which settles what that turn left before its summary
is projected. And at boot, which settles every unconfirmed entry of a live
turn before any route is served — which is how a change a killed process
wrote, with no tool result to show for it, is still in the
turn's summary and changes and can be reverted. The summary, the changes route
and a revert read confirmed entries only.

**What is at a path is learned from metadata, never by reading it.** A path's
kind and size come from its parent directory's listing. A directory at a
`write_file` or `edit_file` path is refused without being walked, and a file
over the byte bound is refused from its listed size; the one read of a file's
content is the bounded capture read whose digest is the entry's "before".

**Only those three tools are checkpointed.** A file a manifest writes when
`run_manifest` runs it, or a writing `telo` subcommand an operator added to
`teloVerbs`, changes the workspace outside the checkpoint: it is not in a turn's
changes and a revert never touches it. The prompt tells the agent never to use
a run to change files it authored.

The tools' structured `output` (on the `tool-result` record; the text the model
reads is unchanged) gains `changes` — a list of Change: none or one for a write
or an edit, one per deleted file — and, for a write or an edit, `hunks`, that
call's own line diff:

```
Change = { path, status: "created" | "modified" | "deleted",
           before: <sha256> | null, after: <sha256> | null,
           added: <int> | null, removed: <int> | null }
Hunk   = { oldStart, oldLines, newStart, newLines,
           lines: [{ op: "context" | "added" | "removed", text, noNewline? }] }
```

`added`, `removed` and `hunks` are null when a side is not UTF-8 text (its
bytes do not decode to text that re-encodes to the same digest) or is larger
than the diff compares (262144 bytes), or the turn's diff budget (4194304
bytes of copies, taken in path order) is spent. The budget covers a turn's
diff as a whole — in its summary and on the changes route alike: a file is
read and compared when the sizes of its two copies fit what the budget has
left; one that does not fit is not read, and a later, smaller one may still
fit. Such a file is still listed, with its `path`, `status`, `before`, `after`,
`checkExitCode` and `changedSince`.

**Bounds.** One tool call may capture at most `MAX_CHECKPOINT_BYTES` of
"before" copies and at most `MAX_CHECKPOINT_FILES` files. A recursive delete is
enumerated first, metadata only and page by page, stopping at the first bound
crossed, so no content is read before both pass; every capture read is bounded
by what the byte bound has left. Tool errors the checkpoint adds — each leads
its message with its code, since the message is all the model receives:

| `code` | When |
| --- | --- |
| `ERR_CHECKPOINT_TOO_LARGE` | The call would capture more bytes or files than one call may. Names the path, what was reached and the bound; nothing was changed |
| `ERR_FILE_NOT_TEXT` | `edit_file` on a file whose bytes are not UTF-8 text; nothing was written |
| `ERR_WORKSPACE_BUSY` | The workspace lease stayed held through every retry (below); nothing was changed |
| `ERR_PATH_OUTSIDE_WORKSPACE` | The path is inside the agent's state directory, or `delete_file` names the workspace root or a directory holding the state directory — refused before anything is listed, captured or removed (or the path is outside the workspace, as before) |
| `ERR_PATH_NOT_A_FILE` | The path is not a regular file: a directory at a `write_file` / `edit_file` path, or a symbolic link, a device or a socket at any of the three tools' paths. A recursive delete of a tree holding such an entry is refused whole, naming the first one, and so is one whose root is a symbolic link — the link is never followed. Nothing was changed |

A `delete_file` on a directory without `recursive` is refused by the removal
itself, as before.

**`GET /chat/{turnId}/changes`** answers `200 { files, revert }`. `files` is the
turn's NET changes — one per path whose first "before" differs from its last
confirmed "after" — each a Change plus `firstLine` (the line its first hunk
starts at in the new file; null for a deleted file, a non-comparable one and
one the turn's diff budget did not reach), `hunks` (from the first
"before" to the last confirmed "after"; null for the same files) and `changedSince`, which has
three states: `true` (the workspace file now differs from what the turn left —
a file of another kind or size counts as changed without being read, and a
deletion is judged from metadata), `false` (it still holds what the turn
left) and `null` (not compared). One request reads at most 4194304 bytes of
workspace files to answer it, in path order — an allowance of its own, beside
the diff budget: a file that must be read and does not fit what is left is
`null`, never `true` or `false`, and a later, smaller one may still fit.
`revert` is the recorded revert, null until one ran. It
is served for an archived conversation and while the turn runs (its confirmed
entries so far). A turn that ran before the agent kept checkpoints answers
`200 { files: null, revert: null }` — the same meaning as its summary's
`files: null`.

| Status | `code` | Meaning |
| --- | --- | --- |
| 410 | `ERR_JOURNAL_KEY_REMOVED` | The turn was removed — its conversation deleted or truncated |
| 404 | `ERR_TURN_NOT_FOUND` | No such turn on this agent |
| 404 / 410 | `ERR_CONVERSATION_NOT_FOUND` / `ERR_CONVERSATION_REMOVED` | Its conversation, as the records route answers |

**`POST /chat/{turnId}/revert`** (no body) answers `200 { revert, revision }`:

```
revert = { revertedAt, files: [{ path, status, outcome: "restored" | "skipped" }] }
```

Per path, from what the file holds NOW: a file holding what the turn left is
put back to what it held before (its copy rewritten, or the file deleted when
the turn created it) — `restored`; a file already holding the "before" is
`restored` with nothing written; anything else was changed since and is
`skipped`, never overwritten. The file is read only when its size is that of
one of the turn's two copies of the path; any other size is a change, unread.
Files only: a directory the turn's files lived in is neither removed nor
recreated empty. ANY turn may be reverted, not only the latest; a path a later
turn changed is skipped until that turn is reverted.

**What a revert records.** A path's outcome is written the first time the path
is evaluated and afterwards only moves to `restored` — when the file is
replaced, or is found already holding the "before" (a path the user put back
by hand). A path restored earlier and edited since stays `restored` and is
left alone. `revertedAt`, `revision` and `updatedAt` move exactly when a
path's outcome was written or changed — also when the revert then stops, at
503 or at a path it cannot write (500): what it recorded is stamped before it
answers — or when the turn's first revert runs to its end, even with nothing
to restore or every path skipped (`files: []` for a turn that changed
nothing). A revert refused or failed before any outcome was written leaves
`revert` null and `revision` where it was. So `revert` being non-null means at
least one path was evaluated, or a revert of a turn with nothing to restore
completed — not that every path was restored. Repeating a revert that changes
no outcome changes no file, no `revertedAt` and no `revision`. The reverted fact is state on the turn, not a journal
record: it shows as `revert` here, on the changes route and on the turn's
entry of the records route.

Refusals, checked in this order:

| Status | `code` | Meaning |
| --- | --- | --- |
| 410 | `ERR_JOURNAL_KEY_REMOVED` | The turn was removed |
| 404 | `ERR_TURN_NOT_FOUND` | No such turn on this agent |
| 404 | `ERR_CONVERSATION_NOT_FOUND` | Its conversation is hidden: a branch still being assembled |
| 410 | `ERR_CONVERSATION_REMOVED` | Its conversation was deleted |
| 409 | `ERR_CONVERSATION_ARCHIVED` | Its conversation is archived |
| 409 | `ERR_TURN_IN_PROGRESS` | A turn of THIS conversation is running. Carries `activeTurnId`. A turn running in another conversation does not block |
| 409 | `ERR_TURN_NOT_CHECKPOINTED` | The turn ran before the agent kept checkpoints — also when it was continued since |
| 503 | `ERR_WORKSPACE_BUSY` | The workspace lease stayed held through every retry; paths already restored stay restored and recorded, and the revert can be repeated |

A turn from before checkpoints that is continued after the upgrade writes
through the same tools — bounded, leased and recorded like any other — and
stays a turn from before checkpoints: its summary's and its changes' `files`
are null and a revert of it is refused.

**The workspace write lease.** One lease over the whole workspace is held by
`write_file`, `edit_file`, `apply_changes`, `delete_file`, `move_file` and `copy_file` (capture and write are one hold),
by `POST /workspace` (the whole change set is one hold) and by a revert (one
hold per batch of up to 25 paths, in path order: within one hold the batch's
paths get their kind and size from one listing per parent directory, then each
is compared, replaced and recorded in turn). Whoever finds it taken waits for it:
up to 200 further attempts, 5 ms apart at first and doubling to at most 50 ms,
each wait drawn at random up to that — about 5 seconds in expectation and
never more than about 10 — then gives up: a tool with an error leading
`ERR_WORKSPACE_BUSY`, `POST /workspace` and the revert with 503
`ERR_WORKSPACE_BUSY`. The wait is a bound on how long a caller is kept, not a
promise of entry: a refused caller resends, and refusal under load is
expected. A revert pauses 100 ms between holds, so a push or a tool waiting
behind a long revert gets in. `run_manifest`, the `telo` tool and anything
outside the agent do not take it. What it guarantees: **a revert never
overwrites a change written through the agent** — a tool's or a pushed one.
What it does not: a process writing the disk directly can land a write within
one hold — between the listing a revert's batch starts from, or a path's
comparison, and that path's replacement — and is overwritten.

**The summary.** Every ended turn's entry on the records route carries
`summary`, projected from its checkpoint's confirmed entries and its records
at every ending — completed, failed, aborted — and at boot for a turn a crash
cut off:

```
summary = { files, check, runs, usage }
```

- `files` — one Change per path the turn changed on balance, each with
  `firstLine` (null for a deleted file, a non-comparable one and one the
  turn's diff budget did not reach) and `checkExitCode`: the exit code of the
  last `write_file`, `edit_file` or `telo_check` result for that path (null
  for a deleted file).
  Null for a turn that ran before the agent kept checkpoints.
- `check` — `"failing"` when any created or modified file's known
  `checkExitCode` is non-zero; `"clean"` when every one is known and 0; null
  when the turn created and modified nothing, or when none failed and at least
  one such file has no check result.
- `runs` — every `run_manifest` call that returned a result, in order, as
  `{ path, exitCode }`. A call refused as a tool error is not a run.
- `usage` — `{ promptTokens, completionTokens, totalTokens }` over every model
  call of every attempt: the agent's steps, the naming call and the summary
  call — what the turn's settled amount counts.

**The history is bounded.** Every tool result feeds the model at most
`MAX_TOOL_RESULT_BYTES` of text; a longer one keeps its first bytes and ends with
`[truncated: <omitted> of <total> bytes cut; a tool result passes at most <limit> bytes to the model]`,
while the tool-result record's `output` stays whole. And once a turn's last model
call reported a context (prompt plus completion tokens) of at least
`MAX_CONTEXT_TOKENS`, the next attempt **compacts**: the history before it — the
latest summary and the turns after the one it covers — keeps its newest turns
holding at most a quarter of its bytes raw and summarizes everything older, in
one call capped at `MAX_CONTEXT_TOKENS / 8` output tokens (15000 by default).
The summary is journaled as `context-summary` and the model then reads it as the
first message, `CONVERSATION SUMMARY: …`, followed by the raw turns after it;
that attempt replays no provider state. A summary is accepted only when the reply
ended with `stop`: one cut short would replace the covered turns with part of
them. A summary call that fails fails the turn with
`ERR_CONTEXT_COMPACTION_FAILED` (its cause in `data.cause`), which a continue
retries; when the call returned — a reply cut short (`ERR_SUMMARY_INCOMPLETE`,
naming the reason and the cap) or empty (`ERR_SUMMARY_EMPTY`) — a
`context-summary` carrying the error and the call's usage is journaled first,
and a refused call journals nothing. The raw turns stay in the records route and
in an export.

**The naming and summary calls run on a model of their own**: the agent's
`MODEL` through the same endpoint, without extended thinking. The main agent uses adaptive thinking at high effort with a 24,000-token total
output cap. Title, summary and discovery calls use low effort with thinking
disabled.

**Naming.** While a conversation is untitled, every new turn (never a continue)
asks the low-effort model, capped at 1024 output tokens, for a title from the
conversation's first user message (its first 4000 characters), before the
agent runs; the reply's first line, trimmed, without quotes or a trailing
period and at most 80 characters, becomes the title unless one was set meanwhile — then the record carries the
call's model and usage alone, and the naming changes nothing. A reply that did
not end with `stop` is `ERR_TITLE_INCOMPLETE`, an empty one `ERR_TITLE_EMPTY`. A
failure is the `conversation-title` record's error and never fails the turn; the
next new turn tries again. Characters are Unicode code points, so an emoji is
never split by the cut or by a stripped quote or period.

Every model call a turn makes — the agent's, the title's and the summary's, an
unusable summary included — is in its records, in its settled budget amount and
in the conversation's `totalTokens`.

### Retention

**What the agent keeps, and for how long.** A conversation — its title, its
turns' journal records, their projected history, the files uploaded to it
(their rows in `agent.sqlite` and their bytes under
`<AGENT_STATE_DIR>/attachments/`, sent in a message or not), and their
checkpoints: the
entries in `agent.sqlite` and the file copies under
`<AGENT_STATE_DIR>/checkpoints/<turnId>/`, which are copies of workspace files
as they were before and after each change — is kept until it is
deleted or until it has not changed for `RETENTION_DAYS`, whichever comes first.
Retention then deletes it **whole**, through the same path `DELETE
/conversations/{id}` takes: a tombstone, every turn marked, then every turn's
journal key, its checkpoint directory, and its `messages`, `turn_projections`,
checkpoint and `turns` rows, then every uploaded file's bytes and row — nothing
of a conversation outlives it. A
truncation removes its turns the same way and keeps the conversation's uploads,
and a branch copies each turn's
checkpoint — entries, copies in a directory of its own, and a recorded revert —
and every uploaded file, so it outlives its source. The tombstone (id and timestamps only) answers 410
for another `RETENTION_DAYS`, then is forgotten and the id answers 404; a
removed turn's event stream answers 410 as long (the journal's removal marker).
A conversation whose latest turn is running, or that changed during the sweep,
is left for a later round. The sweep also finishes any removal a crash cut
short. A branch is assembled under a conversation hidden from every route (404)
until its last turn is copied; one a crash cut short stays hidden and is removed
like any idle conversation, and one refused partway is removed at once. It runs at boot and
hourly, exported as `retentionSweep { idleBefore }`, and every step of it is
safe to repeat. `Idempotency-Key` admission records are not part of a
conversation and lapse after 24 hours.

Breaking against earlier releases: the agent mints conversation ids —
`POST /chat` refuses an id it did not mint with 404 `ERR_CONVERSATION_NOT_FOUND`,
so a client creates a conversation with `POST /conversations` first. Every
conversation recorded before this release is kept under its own id, with its
title unset. Earlier still, `POST /conversations/{id}/messages` was removed — a
client no longer seeds history, because the agent keeps it.

### The capability document

`GET /capabilities` answers:

```
{
  agent: { name, version },
  prompt: { id },
  auth: "none" | "bearer",
  features: ["conversations", "conversation-truncation", "conversation-branching",
             "turn-changes", "turn-revert", "turn-summary", "turn-conclusion",
             "attachments"],
  manifestRuns: true | false,
  attachments: { maxBytes, maxPerMessage, mediaTypes: [...] }
}
```

`prompt.id` is the lowercase hex SHA-256 of the system prompt the agent runs
with: `docs/authoring-primer.md` and `chat/primer.md` joined by a newline. `features` says which surfaces a client may offer:
`conversations` (the conversation routes, their refusals on `POST /chat`,
export), `conversation-truncation` (`DELETE /conversations/{id}/turns`: Retry,
Edit & resend, Delete from here), `conversation-branching`
(`POST /conversations/{id}/branch`), `turn-changes`
(`GET /chat/{turnId}/changes`, and `changes` / `hunks` in the file tools'
`output`), `turn-revert` (`POST /chat/{turnId}/revert`), `turn-summary`
(`summary` and `revert` on the records route), `turn-conclusion` (a spent
step budget ends in a wrap-up, its `finish` carrying `limit: "max-steps"`) and
`attachments` (the two attachment routes, `attachments` on `POST /chat` and on
the `user-message` record). A
client ignores an entry it does not know
and treats a missing one as unsupported. `manifestRuns` is `ALLOW_MANIFEST_RUNS`.
`attachments` says what an upload may be, so a client can refuse a file before
sending it: `maxBytes` is `MAX_ATTACHMENT_BYTES`, `maxPerMessage` is 10, and
`mediaTypes` lists the types taken, where `type/*` stands for every subtype.

## Configuration

Secrets:

| Env var | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Required. The Anthropic API credential; any value when `MODEL_ENDPOINT` names a keyless endpoint |
| `AGENT_TOKEN` | Default empty. The bearer token every guarded route requires; empty leaves them open (one `warn` at boot says so). A runner that mints a per-session token injects it here — the runner's `AGENT_TOKEN_ENV` names `AGENT_TOKEN` |

Variables:

| Env var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `WORKSPACE_DIR` | `./workspace` | The directory every tool is rooted at (see above) |
| `AGENT_STATE_DIR` | none | The agent's state directory — `agent.sqlite`, checkpoints, attachments (see above). Unset, it is `<TELO_HOST_STATE_DIR>/needs/agentState`; with neither set the agent refuses to start |
| `MODEL` | `claude-haiku-5-5` | The Claude model every turn runs on. Changing it drops the recorded thinking on the next turn |
| `MODEL_ENDPOINT` | `https://api.anthropic.com/v1` | The Anthropic Messages API endpoint, a gateway, or the local stub the tests use |
| `HUB_MCP_URL` | `https://telo.sh/mcp` | The Telo hub's MCP endpoint, which discovery reads. Unreachable, a turn runs without the library index and logs a warning |
| `RETENTION_DAYS` | `30` | Days a conversation may sit idle before it is deleted whole, and how long its removed turns then answer 410 rather than 404 (at least 1) |
| `BUDGET_LIMIT` | `4000000` | Total tokens across all turns per window — the operator's spend cap. Exhausted, `POST /chat` answers 429 |
| `MAX_CONTEXT_TOKENS` | `120000` | The context, in tokens, a conversation may reach before its older turns are summarized (see The model's history) (at least 8, so the summary's cap is at least 1 token) |
| `MAX_TOOL_RESULT_BYTES` | `32768` | The most UTF-8 bytes of text one tool result feeds the model; a longer one is cut and marked `[truncated: …]` |
| `MAX_CHECKPOINT_BYTES` | `16777216` | The most bytes of "before" copies one `write_file` / `edit_file` / `apply_changes` / `delete_file` / `move_file` / `copy_file` call may capture into its turn's checkpoint; over it the call is refused with `ERR_CHECKPOINT_TOO_LARGE` before anything changes |
| `MAX_CHECKPOINT_FILES` | `1000` | The most files one such call may capture — what bounds a recursive delete (at least 1) |
| `MAX_ATTACHMENT_BYTES` | `10485760` | The largest file one upload may store; a larger one is refused 413 and stores nothing (at least 1) |
| `ALLOW_MANIFEST_RUNS` | `false` | Lets the agent execute manifests — its tests, and probes against your live systems. Arbitrary code execution in this container, with its credentials — read the section above before turning it on |
| `ALLOWED_ORIGINS` | `*` | Comma-separated origins a browser may call the guarded routes from (see Routes) |
| `OTLP_ENDPOINT` | empty | An OpenTelemetry collector's base URL: traces go to `<url>/v1/traces` and log records to `<url>/v1/logs`. Empty, every finished span is written as a `debug` log record instead, which the default `info` level does not print |
| `TELO_PROGRAM` | `["telo"]` | How the agent invokes the `telo` CLI, as a JSON array — the program and any leading arguments — for its check loop and its `telo` tool alike |

The library takes several more that the root does not surface as env (the
budget window, the per-IP throttle, and the `telo` verb list below); change
them at the import in `telo.yaml`.

## Traces and what to count

With `OTLP_ENDPOINT` set the agent exports spans; there is no separate metrics
signal. **One turn is one trace**, rooted at the detached turn body (the span
carrying `telo.agent.turn.id` and `gen_ai.conversation.id`), with the agent run
(`invoke_agent author`), one `chat <model>` span per model call and one
`execute_tool <name>` span per tool call beneath it, in call order, and the
tool's own span under that. The span that settles a turn's budget carries
`gen_ai.usage.input_tokens` / `gen_ai.usage.output_tokens`, and every write,
edit and check span carries `telo.check.exit_code`. No span carries a prompt,
a message or a file's content. Every counter and histogram is an aggregation a
collector computes over those spans:

| Measure | Aggregation |
| --- | --- |
| Turns started | count of turn root spans (`telo.agent.turn.id` present, no parent) |
| Turns finished / aborted / failed | the same, grouped by `telo.span.outcome` (`ok`, `cancelled`, `failed` / `rejected`) |
| Tool calls by name × outcome | count of `execute_tool` spans grouped by `gen_ai.tool.name` and `telo.span.outcome` (`error.type` on a failure) |
| Check failures | count of spans with `telo.check.exit_code` ≠ 0 |
| Tokens by conversation | sum of `gen_ai.usage.input_tokens` + `gen_ai.usage.output_tokens`, grouped by the trace root's `gen_ai.conversation.id` |
| Turn duration | histogram of the turn root span's end − start |
| Steps per turn | histogram of `ai.agent.steps` on the `invoke_agent` span |

With `OTLP_ENDPOINT` empty the same spans are written as `debug` log records
(`event_name: telo.span`), which the default `info` level does not print.

## What the agent is allowed to do

The tools are the security boundary, and they are declared:

- **File tools** (`write_file`, `edit_file`, `apply_changes`, `move_file`, `copy_file`, `read_file`, `list_dir`,
  `search_files`, `delete_file`) are rooted at `WORKSPACE_DIR`, and a path outside it is
  refused (see The workspace).
- **Every change `write_file`, `edit_file`, `apply_changes`, `delete_file`, `move_file` and `copy_file` make is
  checkpointed** under its turn before the file is touched, within
  `MAX_CHECKPOINT_BYTES` and `MAX_CHECKPOINT_FILES` per call, so the user can
  see a turn's changes and revert them (see Checkpoints).
- **A write or edit whose resulting content holds a credential is refused**
  with `ERR_SECRET_IN_MANIFEST` before anything is written, naming each line
  and rule — `secret-scan`'s `credentialFindings`: provider key prefixes, PEM
  private keys and long high-entropy tokens, with integrity pins exempt. There
  is no override; the agent is told to declare a `secrets:` entry instead. The
  editor's own `POST /workspace` is not scanned.
- **Every tool result is text the model reads**: a write is `wrote <path>`
  then `check: clean` or one `file:line:col CODE message` line per
  diagnostic; a read is the file as it is; a listing is one path per line; a
  command is its output. The structured result still rides the recorded
  tool-result record as `output` for clients.
- **`telo check` runs automatically after every write and edit**, and its verdict
  comes back in the tool result — so the agent validates its own output rather
  than being asked to remember to.
- **The `telo` tool may only invoke a subcommand in `teloVerbs`**, which defaults
  to the verbs that merely inspect: `check`, `cel`, `module`, `search`,
  `builtins` (the built-in vocabulary's exact field shapes, which the system
  prompt sends the agent to rather than describing them) and `describe` (what a
  written manifest does, which the system prompt has the agent read to confirm
  it built what was asked). `run`,
  `publish`, `install` and `upgrade` are absent on purpose — `run` is arbitrary
  code execution on this host driven by an anonymous prompt, and `publish` would
  spend the operator's registry credentials. The check is on `argv[0]`, which
  also closes the CLI's default-command hole: `telo ./x.yaml` means `run`, and a
  bare path matches no verb, so it is rejected rather than silently executed.
  One argv is answered whatever the list holds: exactly `--version`, the telo
  the agent checks against (`X`, or `X+unreleased` for a working copy), which it
  reads before passing a version to the hub's `get_kinds`. `--version` followed
  by anything is refused like an unlisted verb, so the guard admits it alone
  rather than relying on every CLI answering it before a command.
- **Executing a manifest is `run_manifest`, a separate switch**
  (`ALLOW_MANIFEST_RUNS`, off by default) rather than a `run` entry in
  `teloVerbs`. Two different people make those two decisions: the verb list says
  which *inspection* commands are available, while this one turns code execution
  on. Folding `run` into the list would hide a security decision inside a list
  read as a convenience.
- **Every subprocess is execed without a shell and without provider keys** —
  `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are unset in the child, so a tool call cannot read them back out.
- **Hub discovery** reads the live hub's MCP endpoint (`https://telo.sh/mcp`)
  three ways, so the agent looks modules up live instead of from a frozen
  list. A `LIBRARY INDEX:` message leads every turn: one line per library of
  the publisher `hubPublisher` names (`ghcr.io/telorun`), read from the hub's
  `list_libraries` tool — its concrete kinds and instances, and an `Abstracts:`
  part naming, under each abstract contract a library declares, the modules
  that implement it (a backend-only library has no line of its own) — held for an hour and served for a day past that while
  the hub cannot be reached; a turn started with no index at all runs without
  one and logs a warning. `get_kinds` returns the definitions of kinds the
  agent names, with each module's `imports:` line. `find_kinds` takes needs in
  plain words: a second agent on the low-effort model (`discoveryMaxSteps`
  model responses, 6 by default) searches the hub and names kinds, and their
  definitions are then fetched from the hub directly — the search results
  never enter the authoring agent's context. That agent's token usage is part
  of the turn's own (`tokens` on the turn, the settled budget amount). The
  hub's authoring guides on building a user interface, writing tests that start
  a real service, and designing a library are hub tools (`guide_build_ui`,
  `guide_write_integration_tests`, `guide_design_library`) the agent calls
  before writing the first file of the work a guide covers; a guide the hub
  adds is offered once its name joins the agent's list of hub tools.

A deployment whose callers are trusted can widen `teloVerbs` at the import.

## Running it

```bash
ANTHROPIC_API_KEY=sk-ant-... AGENT_STATE_DIR=$PWD/.agent-state pnpm run telo apps/authoring-agent/telo.yaml
```

Without `AGENT_STATE_DIR` (or `TELO_HOST_STATE_DIR`), `telo run` at a terminal
asks for the state directory, and a non-interactive run refuses to start.

The image is one self-contained artifact built on the Telo CLI image, with every
controller pre-fetched by `telo install` so boot does no network I/O. Its build
context holds the Telo half of the prompt only once `pnpm install` (or
`node scripts/stage-authoring-primer.mjs`) has staged it:

```bash
docker build -t telorun/authoring-agent apps/authoring-agent
```

The control plane offers it as every editor session's co-resident agent, from the
closed file `TELO_CONTROL_PLANE_SESSION_AGENT_FILE` names: this application's module
reference (`source`), the port it listens on (`port`, handed over as `portEnv`), its
`env`, and `secrets` read from `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>`
variables. Those stay server-side; a client only asks for the agent by name. See
[the environment variables reference](../../docs/reference/environment-variables.md).

## Tests

`test-suite-e2e.yaml` is separate from the repo suite: it drives a real model
against the live hub, and imports the standard library from the checkout by
relative path. `Mcp` and `Run` (the application), `Mcp`, `AiMcp`,
`Ai`, `Anthropic`, `Run`, `Stream` and `HttpClient` (the chat library), and the same
names in every test that imports the chat library, all come from the checkout,
since a module loaded both from the checkout and from a published
version is two identities for one kind. The live case skips itself when `ANTHROPIC_API_KEY` is
unset. CI runs it as the `Authoring Agent E2E` workflow on every pull request
touching the agent or the checkout's `telo` (never a fork's, which holds no
API key), and it can be started by hand against any branch.

The offline cases run whole turns against `chat/tests/__fixtures__/provider-stub`,
a local stand-in for Anthropic's Messages endpoint reached through `MODEL_ENDPOINT`: it replies, calls one tool, refuses, or holds a reply until a test calls its `POST /release` (an aborted turn's request ends with the abort) depending on the message, and keeps every request it was sent for a test to read.

`find-kinds.yaml` and `guide-tools.yaml` run discovery against
`chat/tests/__fixtures__/hub-stub`, a local stand-in for the hub serving its
three discovery tools and one stub guide tool, `guide_build_ui`. The first pins
what a `find_kinds` call shows the agent and what it costs; the second that the
guide is offered with its description and no parameters, that a call returns
its text whole, and that the call adds no usage. The provider stub serves the
same tools at its own `/mcp`, so every other offline case points the hub there
and no test reaches the network.

`asks-before-building.yaml` is the one case that drives a real model: a vague request writes nothing and comes back with questions, then the answers build a small application whose last `telo check` is clean without asking again.

`boundary-auth.yaml`, `workspace-tools.yaml` and `turn-tracing.yaml` need no
model either. The first pins the guard — 401 on every guarded route without the
bearer, 403 for a foreign origin even with it, preflight, `/health`, `/ready`,
`/capabilities` and the boot warning, read from an in-test OTLP collector
(`chat/tests/__fixtures__/otlp-receiver`). The second scripts tool calls through
the stub (`STUB_CALLS:`) and asserts what the model reads back: every text
rendering, path confinement, secret refusal, and both `/workspace` routes. The
third runs one build turn against the collector and asserts its one trace, then
starts the agent with no endpoint and watches a span arrive as a log record.

`run-manifest-tool.yaml` and `telo-cli-tool.yaml`
need no model or key: they assert the two execution gates directly.

`agent-state-survives-restart.yaml`, `chat-start-idempotency.yaml` and
`journal-history.yaml` boot the application itself (`App.Instance`, the stub or a
dummy key, a workspace of their own under `chat/tests/.scratch/`) and need no
model: the first restarts the agent on the same workspace and reads the same
records page back; the second pins `Idempotency-Key` replay, key reuse, a key
still being admitted, and that a start refused for capacity or for a running
turn leaves nothing behind; the third drives the event stream and the records
route — a failed turn's error frame, 404, 410, paging, `Last-Event-ID` — and
that recorded reasoning reaches only the model that produced it.
`abort-continue.yaml` boots it the same way: aborting a running turn ends its
stream with `ERR_INVOKE_CANCELLED`, reads as `aborted` and frees the
conversation; a refused turn is continued inside the same turn with the note the
model then receives; and every refusal of both routes answers its code.
`reservation-settlement.yaml` boots it the same way and pins that a reservation is always given back or settled: an admission that fails after reserving answers with its own error, leaves its key removed and refunds; a turn whose projection fails at its ending is still settled; a continue that fails after reserving refunds.
`projection-rebuild.yaml` imports the chat library and rebuilds the projection
from the journal; `retention-sweep.yaml` imports it too and deletes an idle
conversation whole while an active one with old turns is untouched, including
after a sweep or a deletion a crash cut short, and forgets a tombstone after
the window. `turn-spend.yaml` and `tool-result-bound.yaml` import it as well:
the first pins that the naming and summary calls are charged to their turn —
an empty summary that failed the turn included —, the second that a 100 KB tool result reaches the model bounded while its
`output` stays whole.

The conversation cases boot the application against the stub, which answers a
naming call (instructions starting `You name conversations`) and a summary call
(`You summarize conversations`) on their own and can refuse, empty, cut or hold
them (`STUB_TITLE_FAIL`, `STUB_SUMMARY_FAIL`, `STUB_SUMMARY_EMPTY`,
`STUB_TITLE_CUT`, `STUB_SUMMARY_CUT`, each with an `_ONCE` form, and
`STUB_TITLE_SLOW`), or script a naming call's reply
(`STUB_TITLE_REPLY:<base64>`):
`conversations.yaml` (create, read, rename, archive, list, paging, `q`, and the
refusals), `conversation-title.yaml`, `context-compaction.yaml`,
`conversation-removal.yaml` (deletion, a stale-revision tombstone, twenty
deletions racing twenty admissions, twenty deletions racing twenty continues,
and deletion beside a continue), `conversation-truncation.yaml`,
`conversation-branch.yaml` and `conversation-migration.yaml`, which boots the
agent on a database written before conversations existed. `context-floor.yaml`
pins that the agent refuses to boot with `maxContextTokens` below 8, naming
the variable.

The checkpoint cases script tool calls the same way; the stub can also fail a
turn after its tools ran (`STUB_BREAK`) and keep asking for a tool until tools
are forbidden (`STUB_LOOP`). `turn-checkpoints.yaml` pins what the three file
tools record — entries, copies, `changes` and `hunks`, a failed write leaving
no entry while a revert still restores the turn's earlier changes, a user's
push mid-turn not charged to the turn, a write for a removed turn leaving no
checkpoint directory — and every refusal (`ERR_FILE_NOT_TEXT`,
`ERR_CHECKPOINT_TOO_LARGE` for bytes, for 1001 files and for listed sizes,
`ERR_PATH_NOT_A_FILE` for a directory, a link to one and a tree holding a
link, the state directory, a delete of the workspace root) — and that an
aborted turn's ending settles entries left unconfirmed, and that an agent whose
state directory lies two levels down refuses a pushed delete of the first
level. `turn-revert.yaml` drives both routes: changes as
diffs, a revert that restores and skips, what repeating it records, a path a
later turn changed, a failed and an aborted turn, a revert stopped by a path
it cannot write, a turn from before checkpoints continued since, every
refusal, and a pushed delete of the workspace root; then it restarts the agent on
the same workspace over what a crash leaves — unconfirmed entries and a
projection not taken at the ending — and reads the settled entries and the
summary back. `turn-summary.yaml` pins the summary after each ending and after
a continue, and a turn that spends a two-step budget ending in a wrap-up.
`workspace-lease.yaml` races a revert against pushes and an edit against a
push, judged by where they end with either side resending; and it holds the
lease on purpose — a push whose change set names a named pipe stops inside
its hold until the test reads the pipe — to show a revert and a push waiting
and then getting in, and, with the lease taken between two holds of a long
revert and kept, every caller refused: both routes, the tool, and the long
revert with what it had restored recorded.
`checkpoint-removal.yaml` pins that deletion, truncation and the
sweep remove a turn's checkpoint, and that a branch's copy outlives its source.
`attachments.yaml` uploads an image and a text file, sends them in a turn and
reads what the model received and what the turn recorded; sends one long text
file alone and reads the cut the model was given and the title's prompt; pins
each upload refusal; and deletes a branched conversation to show the source's bytes gone
and the branch's still readable.

```bash
pnpm run telo apps/authoring-agent/test-suite-e2e.yaml
```
