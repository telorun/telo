# telo-deploy-agent-protocol

The contract between a control plane and its **agents**: what a target is wanted to run, what it runs, the output it prints, and how application inputs reach it sealed. Private: the two programs of one release group speak it, across at most two generations.

This README is the normative specification of generation 1; the shapes of the crate are the one definition of every body, type and reader alike. `conformance/` holds the vectors. The crate depends on `telorun-deploy-protocol`, whose ids, problem codes, outcome codes and settings-schema reader it shares, and on aws-lc for its cryptography. It does no I/O; `FakeAgent` (§10) does, behind a feature.

"Driver" and "ledger" are the agent's own. Nothing here names a container, a process or a cluster object: a Docker, a systemd and a Kubernetes driver read the same desired state.

## 1. Requests

Below `<control plane address>/agent/v1`, always outward from the agent. `AGENT_REQUESTS` is the table both sides use; `agent_url` writes a request's address, and `match_agent_request` finds it.

| Request | Answers | |
| --- | --- | --- |
| `POST /enroll` | 201 | §3 |
| `GET /desired?after=<cursor>` | 200, 204 | §4 |
| `POST /observed` | 200 | §6 |
| `POST /log-batches` | 200 | §7 |
| `GET /archives/{digest}` | 200, 206 | §8 |
| `GET /closures/{key}` | 200, 206 | §8 |
| `PUT /closures/{key}` | 200, 201 | §8 |
| `GET /deploy-agent.sh` | 200 | §8.1 |
| `GET /images/deploy-agent?platform=linux/<arch>` | 200 | §8.1 |
| `PUT /volume-copies/{copy}/chunks/{n}` | 200, 201 | §8.2 |
| `GET /volume-copies/{copy}/chunks/{n}` | 200, 204 | §8.2 |

- **Credentials.** `enroll` carries the whole enrollment token (`tet_…`) as `Bearer`; `deploy-agent.sh` none; `images/deploy-agent` the enrollment token as `Bearer` or the agent's `Basic`. Every other request carries `Basic`, the agent id and its secret; the control plane stores the secret's SHA-256. An enrollment token holding a `ca` is used by the deploy protocol's rule for one (§3.2 there). The read half of the registry API (`/v2`, with `ns`) and the source mirror take the same credential. A 401 stops the agent asking, never what it runs.
- **Challenges.** A 401 carries exactly one, of its route's scheme, since registry clients read `Bearer` as the address of a token service:

  | Route | Challenge | Credentials taken |
  | --- | --- | --- |
  | `/v2`, `/v2/…`, `/sources` | `Basic realm="telo-deploy"` | an agent's; or as Bearer, or as the Basic password under any other user name (`token`), a `tet_…` token (what a release is made of) or a `tdt_…` token (`ghcr.io/telorun/releases/telo` alone) |
  | `/agent/v1/enroll` | `Bearer realm="telo-deploy"` | enrollment token |
  | `/agent/v1/deploy-agent.sh` | none | none |
  | `/agent/v1/images/deploy-agent` | `Basic realm="telo-deploy"` | enrollment token as `Bearer`, or agent id and secret |
  | the rest of `/agent/v1/` | `Basic realm="telo-deploy"` | agent id and secret |

  A user name that is an agent's id is judged as that agent.
- **Errors** are the deploy protocol's problems (`application/problem+json`, clients read `code`). 429, 502, 503 and 504 are sent again after `Retry-After`, or a pause that grows to 30 seconds; nothing else is.
- **Bodies an agent sends are closed**: an unknown member, word or variant is 400 `validation_failed`, and the one entry of `errors` names the first member at fault by JSON Pointer. **Answers are open**: an agent ignores a member it does not know, and carries a word or variant it does not know, except where acting on a guess would be wrong (§9). An unknown word is never a refusal of an answer.
- **Bounds**, each a constant of `bounds`: a body of `enroll` is at most 1 MiB, of `observed` 13 MiB and 1000 items, of `log-batches` 2 MiB; an answer of the desired state at most 6 MiB and 1000 items, one item 5 MiB, a deployment 3 MiB; any other answer an agent reads whole 1 MiB; a chunk of a volume copy 64 MiB compressed and 1 GiB unpacked (§8.2). An agent reads a deployment by its item's bound alone; a control plane holds each deployment it sends, its values sealed, to `DEPLOYMENT_BYTES` and to what the agent reads, and each item it keeps to the agent's reader and to `DESIRED_ITEM_BYTES` at the longest generation, before either is sent. A list past the items of its body is refused at its first item past them. `observed` and the desired state hold the worst of what they carry, as the crate's test measures; what a target holds is bounded per kind, never by an answer or a report. Within one, each list and text has its own.

## 2. Ids and generations

Ids are the deploy protocol's, `prp_…` (preparation), `ltl_…` (log tail) and `chk_…` (check) besides.

**Every item of the desired state has an id and a `generation`**, an integer that grows with every change of the item and is never used for another content. That makes a replay harmless:

- An agent applies an item exactly when its generation is higher than the one its ledger holds. Equal and the same, there is nothing to do. The ledger keeps the generation of what was removed, so nothing removed comes back by a late read.
- Lower, or equal and another content, the agent keeps what it has and reports the item `ahead` (§6). Only a generation above the reported one changes it.

**Absence removes nothing**, nor does `removed`: the item is unlisted, kept as it is and reported `unlisted`. Removal is `state: "absent"`, listed until it was reported absent.

## 3. Enrollment

The agent makes its sealing key pair (§5) **before** it asks, and sends the public half with its version, generation, features and facts. The answer is its id, its secret (shown this once), the target it now is, and the generations the control plane serves.

- The token is single-use and lives 15 minutes. A repeat with the same token and the same sealing key, before any request with the credential of the first answer, is the same agent with a new secret: an answer lost on the way costs no token. Anything else with a used token is 401 `unauthorized`.
- A generation the control plane does not serve, a driver other than the target's, a settings schema written in a keyword nothing reads (`settings_schema`), and a sealing key nothing may be sealed to (`check_sealing_key`) are 422 `validation_failed` at `/agent/generation`, `/facts/driver/name`, the keyword below `/facts/driver/settingsSchema` and `/sealingKey`, and leave the token unused.
- `previousAgentId` is the identity the machine had. An enrollment of the same target replaces its agent, whose credential stops working; a new sealing key is a new enrollment.
- The address asked must be the one the token names, and `controlPlane` in the answer repeats it.

## 4. Desired state

`GET /desired` answers the items that changed after `after`, in the order they changed, each whole, at most 1000 and 6 MiB at a time, with `removed` for each item no longer listed. `more` asks for the next answer at once, from `cursor`. Without `after`, or with one too old, the answer is a `listing`: the same scan from the start. Once it is `complete`, an item it did not name is unlisted. With nothing after `after`, it is held 25 seconds at most, then 204. One request at a time; another for the same agent ends the first.

The agent applies each answer as it arrives, volumes first, then forwards, then environments; an environment that mounts a volume no answer named yet waits for it. It keeps what it read in its ledger and keeps it true every 30 seconds, with or without the control plane. It keeps only the `cursor` of the last answer with `more` false on disk, and reports it as `revision` (§6); after a start it lists from the start again.

| Member | |
| --- | --- |
| `protocol`, `generation`, `features` | what answers, and what it reads in a request (§9) |
| `cursor` | what the next `after` names; a revision where `more` is false |
| `more` | the next answer is to be asked for at once |
| `listing` | null for the items that changed; `{ complete }` for an answer of a scan from the start, `complete` on its last |
| `removed` | `{ kind, id }` of each item no longer listed: `environment`, `volume`, `preparation`, `logTail`, `check` or `forward` |
| `controlPlaneCa` | the certificates (PEM) the control plane is verified by, the first being what new tokens name; null where public authorities vouch for its address. An agent that read them over a verified connection trusts these, and nothing else, from then on: an authority is changed by naming the old one and the new one for a while, and no agent enrolls again |
| `controlPlaneSealingKey` | the control plane's own sealing key (§5), which an agent seals the inputs it holds to when it reports them (§6) |
| `release` | the release agents move to, its OCI reference and the target's `update`; null for none |
| `settings` | the target's settings by the driver's schema, and its grants. The limits of the agent's own configuration win (`facts.limits`) |
| `teardown` | `{ purge }` where the agent is to remove everything the control plane put on its machine, itself included (§4.5); null otherwise |
| `deployments` | the target's environments that changed, one entry each |
| `volumes` | its volumes that changed |
| `preparations` | closures to make (`prepare` grant) |
| `logTails` | output to send (§7) |
| `checks` | checks of the machine or cluster somebody asked for |
| `forwards` | addresses of environments that run on another target now, answered here and handed to that target's edge (§4.5) |

Every answer carries the head — `protocol`, `generation`, `features`, `controlPlaneCa`, `controlPlaneSealingKey`, `release`, `settings`, `teardown` — whatever items it holds.

### 4.1 An environment

`present` holds one **deployment**, fixed for its life, and what changes **in place**, with no rollout: `replicas`, `suspended`, `routes`, `holdSeconds`, `retained`. Another `deployment.id` is a rollout; the same id with another generation never is. After a deployment failed, the item names the one that serves again: an id that already serves is nothing to roll out.

- `deployment.closure` is verified by its digest before it is used, and read at `/telo` by every instance. `runtime.artifacts` is open by `type`: an agent takes the first its driver runs, and with none the outcome is `agent_unsupported`.
- `deployment.version` is what the closure is prepared from, as a preparation's `version` says it.
- `deployment.trigger` is the deploy protocol's word for what made the deployment (`deploy`, `drain`, …): provenance only, an open set the agent never acts on, carried back as it was in `held` (§6).
- `deployment.provenance` and `deployment.origin` are what the control plane recorded of the version's source and of the deployment it copies, the deploy protocol's `Provenance` and `Origin`, null where it recorded none: carried for a restored control plane, never read by the agent, and part of no closure's key.
- A closure's `missing` is true while the control plane holds no bytes for it, on `deployment.closure` and on each `retained[].closure`: an agent holding it sends it (§8). Its turning is a change in place, never a rollout.
- `environment` is exactly the variables an instance gets from the control plane, each with its source: the sealed inputs, a value in the clear (an address), or the number of a port. The agent adds the host values that are its own: `TELO_CACHE_DIR`, `TELO_HOST_STATE_DIR` and `TELO_HOST_HEALTH_LISTEN`. `hostValues` are set where they are not null.
- **Volumes and needs.** An instance has one state directory. Each mount puts a volume at `at` below it — `needs/<need path>`, or `apps/<application path>/needs/<need path>` — which is where the kernel looks for a durable directory, so no variable names one. What is below it and no mount is not kept.
- **Rollout.** An instance is healthy when `GET /readyz` answers 200 and `mainPort` (when there is one) accepts connections, and both have held for 10 seconds. One instance at a time plus one, except beside a `single-writer` mount: the old one stops first, and requests wait for up to `holdSeconds`. An exit before healthy is `rollout_failed`; `startSeconds` without health is `rollout_timeout`. A failed deployment changes nothing that serves.
- `retained` versions are kept on the machine without running, so a rollback needs no network. What serves is kept too; anything else may be collected.
- `replicas` is at least 1; running nothing is `suspended`. `suspended` runs nothing, keeps everything, and its routes answer that nothing serves.
- `routes` are public addresses: a host (exact or `*.`) or, on a target without a domain, a port of the machine; where it leads, whether it is the need's address or an extra domain; and how its certificate is had: `acme`, the machine's own CA (`internal`), or the proxy the operator runs in front (`external`). Everything else about a certificate is the machine's own configuration: the challenge, the ACME directory, a DNS provider, and the hosts it has a certificate for, which always use it whatever the policy says. Certificate and DNS secrets are the machine's and never on this wire. A wildcard host needs a certificate that covers it, or the machine's CA; without one its outcome is `routing_unavailable`.
- Every request the edge sends to an instance carries `X-Forwarded-For` replaced by the one client address the edge determined — directly, through a forward, or behind the operator's own proxy — with `X-Forwarded-Proto` and `-Host` as the client used them, so an application trusts one hop.

- A route's `forwardedFrom` are the machines whose `X-Forwarded-For` (and `-Proto`, `-Host`) is believed at that address — the targets forwarding it here (§4.4); everyone else's is dropped there, so a client says nothing of itself. Empty normally. Its `certificateAttempt` only rises: a rise is to try the address's certificate again now, which the control plane asks once DNS leads the address here. 0 normally.

`absent` stops the environment and releases its routes. Its volumes stay, each until it is absent itself; with `purge` they and every record are destroyed now. `movedToTargetId` is the target the environment is bound to now where it is absent because it runs there (a move, an adoption elsewhere), null where it stopped here; the agent keeps it and carries it back on the environment in every report (§6), and acts on it never.

### 4.2 Volumes

A volume outlives its environment. Its id names its files, so one **moved** to a renamed need only has another `need`, and mounts follow with the next deployment. A size only grows. `absent` deletes it with its data, and is refused by the agent while a running deployment mounts it.

`copy` is null, or `{ id, role, round, final }`: the volume's files are being carried to or from another target through the control plane (§8.2), round after round. `role` is `send` or `receive`, and both it and `final` are strict.

- A sender walks the volume at the start of each round and sends what changed since the base the receiver is certain to hold — the newest round below any round an item named — every path and block sent since that base being sent again with its content now, or removed.
- `final` on `send`: the round is sent only once nothing that mounts the volume runs. `final` on `receive`: what mounts the volume starts as soon as the round is verified, and its environment's requests count as held from when the final copy was read until its address leads to an instance that answers.
- **An environment waits while a volume it mounts has a `receive` copy that is not both final and verified.** Its routes lead to its service address from the first load, so requests wait for it up to its `holdSeconds`.
- **A copy back** follows a move that failed once its destination started on the final round: the same copy, its roles turned. It opens in one change of the source's desired state: the environment present again with the deployment it served before the move, its volume's item naming the copy back's final `receive` round, and its forward absent. The source then waits and holds requests as a destination does, and starts once the round is verified; the copy back's end clears its `copy` and sends the destination its volume absent. A destination silent too long has the source's `copy` cleared alone, and the source starts on its data as it stopped.

### 4.3 Preparations

A closure made by an agent holding the grant, by Telo's deploy contract at `contract`, with the runtime and for the platform named. The `key` is `closure_key` of `{ version, runtime, platform, contract }`: `sha256` of the RFC 8785 JSON of `{ format: 1, … }`, `runtime` being the digest of the runtime's artifact for the platform. An `oci` version's `pin` is `sha256-` and 64 hex digits; the release is given it as a Telo reference, `<ref>@<digest>#sha256-<base64url>`, the pin written as a Telo import writes one.

`fencingToken` grows with every agent the work is given to. An agent that learns of a higher one for another agent — its item gone, or `absent` — stops.

### 4.4 Forwards

A forward is an environment's addresses answered here while it runs on another target, until DNS leads them there. Its id is the environment's: `{ state: "present", environmentId, generation, edge: { url, ca }, routes }` or `{ state: "absent", environmentId, generation }`.

- `edge` is where the other target's edge is reached: `https://<address>` verified by `ca`, that machine's own authority (PEM), or `http://<listener>` with `ca` null behind the operator's own proxy; a reader refuses an `http` URL with a `ca`.
- Each route is `{ at, to, certificate }`: `at` is answered here as this machine's own route was, its certificate had by `certificate`; `to` a host is asked at the edge with that host (the request's own where it is `at`'s), a port at the edge's host and that port. Each request goes to the edge on a connection of its own, its `X-Forwarded-For` replaced by the client's address this machine determined.
- **At an address holding both a forward and the environment's own route**, a request from a peer that route believes (`forwardedFrom`) is answered by the environment here, and every other one is forwarded. So an environment going absent after its forward is in force stops answering nothing, and one moved back to a machine that still forwards it answers here what the other machine forwards to it, never sending it back; where this machine has no route of its own the request is forwarded as usual. A forward going absent stays until the load that first carries the environment's own route at each of its addresses, or until no item of the environment is present.
- With `routes` empty the forward only asks the edge who this machine is to it: `GET <edge>/.well-known/telo-peer-address`, with the edge's own address as the host, answers the address the request came from. The agent asks it, again and again for 30 seconds at most, and again at every reconcile while the forward is present.
- It reports a forward (§6) `forwarding` once every route of its generation is in force and the edge answered, with `from` what the edge said; `refused` with why, once that did not come about within 30 seconds; before either, nothing.

An agent that runs an edge answers `/.well-known/telo-peer-address` at the address its facts give as `edge`, routes or none.

### 4.5 Teardown

`teardown` asks the agent to remove everything the control plane put on its machine, as `telo-deploy-agent teardown` does by hand: setting it raises the target's revision, so a held poll answers at once.

1. The agent keeps it in its ledger before anything else, and applies nothing more of the desired state, that answer included.
2. It cancels its preparations and ends its log tails.
3. It stops every instance and removes what teardown removes — instances, networks, images, closures, the proxy — and, with `purge`, every volume.
4. It reports `teardown: { purge }` (§6), a report of no items.
5. Only after that report is answered, or refused 401 (the control plane let the target go), it forgets: with `purge` every file of its state, identity included; without it everything but `identity.json`, `ca/`, `release-keys.dsse.json` and `volumes/`, so a machine enrolled again keeps its identity, its authority and its volumes.
6. It is started again by nothing and removes its own container. The agent of the control plane's own machine (`controlPlane` in its configuration) never removes its container: the control plane's uninstall does.

A kill anywhere is finished at the next start, before anything else and with nothing else of the agent running, and reported once. A teardown begun is never undone.

## 5. Sealing

Application inputs arrive sealed to the target's agent: HPKE (RFC 9180) base mode, the single suite DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-256-GCM, empty `info`, one message per encapsulation.

- Sealing key: `{ kty: "OKP", crv: "X25519", x }`. Envelope: `{ enc, ciphertext }`, unpadded base64url. A public key or an `enc` of small order is refused.
- Associated data, UTF-8: `telo-deploy-agent/1\n<target id>\n<environment id>\n<deployment id>`. An envelope opens for that deployment alone.
- Plaintext: the JSON `{ values: { <name>: { value, secret } } }`, the values of the variables whose source is `sealed`. `secret` says what the agent keeps out of logs (§7).
- The ledger keeps envelopes sealed; values are opened when an instance is made. The private key is the machine's (`0600`) and leaves it never. No refusal quotes what was sealed.
- **The other direction.** What an agent holds of a deployment is sealed to the control plane's own key (`controlPlaneSealingKey`, the same shape) when it reports it (§6): the same suite and plaintext, associated data `telo-deploy-agent/1\nheld\n<target id>\n<environment id>\n<deployment id>`, so an envelope of one direction never opens as the other. The control plane's private key is sealed in its store, so every replica and every backup has it.

## 6. Observed state

`POST /observed` sends what changed since the last report the control plane answered — each item whole — with the agent's own facts, one report at a time, at most 1000 items; with nothing changed, every 30 seconds with none. At the start of each run, and when an answer says `resendAll`, the agent carries every item its ledger holds, then names the sequence that pass began at in `completeSince`; only such a pass proves an item gone. A report of a teardown (§4.5) carries `teardown: { purge }` and no item; every other report carries `teardown: null`. `run` names one start of the agent and `sequence` grows within it; a sequence of the run seen already is 412 `version_mismatch` and changes nothing, so a late repeat never takes a later report's place. `completeSince` above the report's own sequence is 400 `validation_failed`. A preparation's diagnostics and refusals are 1 MiB of JSON together at most: the agent keeps the first that fit, refusals first, then the diagnostics, errors first.

- **Deployments.** `deployment` is what is being made to serve: `applying`, `progressing`, then `healthy` or `failed` with an outcome — a code of the deploy protocol, a sentence that names nothing of the machine, and a detail that may. `serving` is what serves. A report repeats an outcome until the next deployment, so one that was lost is learned.
- **Instances** have an opaque label, the state and health they are in, how often they were restarted, and how they last ended (`finished` is by itself with status 0).
- **Routes** answer, per address, whether it is routed, whether its certificate is ready, and until when it is valid. Where the policy is `external` the certificate is null and `tls` `unknown`: it is the proxy's in front. `message` is set where `routing` is `refused` or `tls` is `failed`, and where `pending` has a reason; the control plane makes the code of it.
- **Preparations** answer what is stored under the key — whoever made it — with the application's contract (`application`, `entry`, `inputs`, `needs`) out of its `closure.json`, or an outcome with the release's diagnostics and refusals.
- **Forwards** answer `{ environmentId, generation, relation, state, from, message }`: `forwarding` with `from`, the address the edge saw this machine's requests come from, or `refused` with `message`. An absent one is not reported; the control plane lets go of it once a report names a revision at or after it. A forward the store does not want is sent absent above the reported generation, and one it wants below what the agent holds is sent again above it.
- An environment entry carries `movedToTargetId` as its absent item named it, null otherwise.
- **Volumes** carry `copy`, `{ id, round, sentChunk, appliedChunk, complete }`, while their item names one: `round` the one being worked on, `sentChunk` the highest chunk the control plane stored of this sender's and `appliedChunk` the highest this receiver applied (each null on the other side), `complete` that the round is done on this side — every chunk through its end stored, or applied and its manifest matched. `usedMiB` is the apparent bytes of the volume's regular files, rounded up to MiB, measured by a sender in each round's walk and counted by a receiver as §8.2 says; null where no copy measures it. A receiver whose manifest does not match, or that refuses a chunk, or that would leave less than 10 % of its disk free, reports `outcome` `storage_unavailable` naming the first differing path or why.
- **`relation`** is `current`, `ahead` or `unlisted` (§2), judged against the desired state the report's `revision` names; every entry carries the environment's `names`, and the agent reports no environment it never knew the names of. `ahead` and `unlisted` entries carry `held`, what the ledger has of the environment — the deployment as it was received, with its `closure.json` contract and its inputs sealed to the control plane (§5) — every time they are carried, until the desired state names the environment above the generation it holds. `contract` is the same shape, and means the same, as a preparation's; the agent reads it once, when it unpacks the closure, and a closure whose `closure.json` does not read is refused as one of another digest is. An agent that has not read the control plane's key yet, or whose ledger holds inputs it cannot open, sends `held` null. **A control plane restored from a backup adopts by them**, each in the transaction of the report carrying it: it records what runs as it is, values, provenance and origin included, continues above the reported generation, and rolls nothing back; it asks for the closures of what it adopted back (§8). An environment the restored store binds to another target is adopted where it is held, when that target has not reported it since or reports it stopped with `movedToTargetId` — a restore older than the environment's move — and its placement follows, its volumes going with it by the move's own rules: it stays bound where it is, and the reporting target lets go of what it holds of it, where a volume it mounts is still being received there with nothing of it started; what was written there is copied back first where it started, or failed with every round received whole, since a failed rollout ends what it started; a deployment still on its way decides nothing, and until it is judged what the target holds of its volumes is recorded with their copies, not shown as orphaned; and a volume a target reports absent above what is wanted of it is never sent there present again, nor anywhere else: it is kept, `failing`, mounted by nothing — a deployment that would mount it is refused `storage_unavailable` — until the target holding it reports the environment held and the volume with it, the target it is bound to runs a deployment not mounting it, its environment is deleted, or it is deleted by hand, which lets its need start empty. Of an environment the restored store holds deleted, its volumes decide: a volume its bound target reports absent ahead is bound to the one target reporting it held with no copy on its way, and the environment follows once none of its volumes is left where it was bound; until a target reports one, the volume is kept. A report naming another target never deletes it, and the store waits, the environment keeping everything, until a target reports it held, it is deployed again or it is deleted. What is sent after is above every generation an agent reported since the restore. A `current` relation in a report whose `revision` is of the desired state before the restore says nothing of the restored one. What it cannot place, or what its own stored closure declares otherwise, it shows as orphaned and leaves running until someone removes it.
- **Facts** are the driver and the JSON Schema of its settings, what it runs on, `capacity`, what is allocated of it, disk, `limits`, storage offerings, capabilities, `certificateHosts` (the hosts, exact or `*.`, the agent's own configuration has a certificate for, from files or by DNS-01) and `refusedHosts`. `edge` is where another machine's edge reaches this one's: `{ url: "https://<address>", ca }` with the machine's own authority, `{ url: "http://<listener>", ca: null }` behind the operator's own proxy (a listener on all addresses written as the machine's own address, one on loopback as it is), null where it runs none. `routingAddresses` is where the target's DNS records point, and **null behind the operator's own proxy**: records point there, every route's policy is `external`, and `caSha256` is null unless the machine has a CA of its own. `update` is the agent's own move to another release; `checks` answer what was asked. `capacity` is what there is in all, its memory within the machine's limit, and `capacity.instance` the most one instance may be given. **`limits`** is what the machine's own configuration does not let the target's settings exceed, null where it limits nothing: each limit has the path of the setting it caps, the lower of the two wins, and one left out limits nothing. `limits.grants` is the grants that are honoured there.

The answer is the revision now, the control plane's features, and `resendAll`: a control plane restored from a backup, or one whose target has a new agent, asks for a pass until one that began after it asked is done.

## 7. Logs

A `logTail` asks for an environment's output until it is absent or `expiresAt`. Filters run where the lines are read. The agent answers it with batches.

- **Order.** Batches of one tail are numbered from 0 and sent one after the other; entries are in the order the lines were recorded, per instance. A repeated batch is acknowledged and not delivered again. One beyond the next is 412 `version_mismatch`, its `currentVersion` the sequence expected. `next` and `stop` answer each.
- **Entries**: `line`, `instance` (came or went), `gap`, `live` (once, after the backlog, when following) and `end`, the last. Each means what the deploy protocol's event of that name does.
- **Gaps.** Lines are never left out in silence: a bound exceeded, a backlog longer than what is kept, a source that started over is a `gap` with how many lines it stands for, where that is known.
- **Redaction.** Before a line leaves the machine every secret value of its deployment of at least 8 characters — as it is, as JSON spells it in a string, and each line of one that has several — is `[redacted]`, in text, in messages and anywhere in a record (`Redactor`). It comes before a line is cut, so no part of a secret is left at the end.
- **Limits** (`bounds`): 16 KiB a line, then `truncated`; 500 entries and 1 MiB a batch; a batch waits 250 ms at most. While the control plane cannot be reached 4 MiB are held back per tail and 8 MiB in all, the oldest going first.

## 8. Transfers

An agent reads an archive a preparation of its own names, and a closure its deployments, retained versions or preparations name; any other is 404 `not_found`, so a digest reveals nothing. One `Range` is honoured (206), and an agent resumes by it. Bytes are verified by the listing digest before they are used.

`PUT /closures/{key}` (media type `application/vnd.telo.closure.v1.tar+gzip`) takes `Telo-Closure-Digest`, and `Telo-Fencing-Token` for a preparation's key.

- A token lower than the key has seen, or a preparation not given to this agent, is 412 `version_mismatch`.
- **Without a token**, an agent stores a closure its deployments or retained versions name and the control plane marks `missing`; its digest is the reference's, and its `closure.json` must say what the deployment recorded — runtime, platform, entry and contract. Another digest is 422 `archive_digest_mismatch`, another `closure.json` 422 `validation_failed` (the closure stays missing), and a key nothing of the agent's names 412 `version_mismatch`. An agent packs the tree again, which gives the digest it was verified by, and sends it once per generation of the item.
- **The first closure stored for a key is the key's** (compare-and-set): 201 with `stored: true`. A later one is discarded: 200 with `stored: false` and the digest of the one stored, which the agent reports and everyone uses.
- The bytes are verified against the digest as they arrive: 422 `archive_digest_mismatch`, 413 `archive_too_large` (2 GiB compressed, 4 GiB unpacked, 200 000 files), 507 `storage_full`. Nothing is kept of a refused or cut-off upload. An upload cut off, by a restart of the control plane for one, is sent again whole.

### 8.1 What a machine installs its agent from

A machine that is to be a target needs nothing but the control plane: no registry, no `docker login` and none of Docker's own configuration.

- **`GET /deploy-agent.sh`**, with no credential, answers the `deploy-agent.sh` of the control plane's own release (product `control-plane`, its own version), verified against that release's signature. The line `createEnrollment` answers fetches it from here and holds it to the SHA-256 the signed release payload lists, then runs it: `curl -fsSL[k] <address>/agent/v1/deploy-agent.sh -o deploy-agent.sh && echo '<sha256>  deploy-agent.sh' | sha256sum -c - && sudo sh deploy-agent.sh`, `-k` exactly when the address's authority is private. A control plane holding no release of its own version answers 404 `not_found` and its enrollments list no command.
- **`GET /images/deploy-agent?platform=linux/<arch>`**, by the enrollment token or the agent's credential, answers the agent image of that release for the platform as the archive `docker load` reads (`application/x-tar`, `Content-Length` given): `config.json`, each layer as it is published, and `manifest.json` naming them and the tag the release names the image by. A platform the release lists that the control plane neither holds nor can fetch is 404 `not_found`, its `detail` naming the bundle that brings it in (`sudo telo-control-plane upgrade --bundle telo-control-plane-<version>-linux-<arch>.tar`); a platform the release does not list is 404 too, a malformed one 400 `validation_failed`.
- **The script** reads the token's `address` and, where it has one, its `ca`: it fetches the authorities (`/.well-known/telo-ca.pem`, unverified), keeps the one whose DER's SHA-256 is `ca`, and asks everything after by that authority alone, so an authority put in its place is refused before the image is read. On a machine enrolled before with no token left, it asks with the agent's credential and the authority of `identity.json`.

### 8.2 Volume copies

A volume's files go from one machine to another as numbered chunks the control plane keeps until the receiver asks past them. It reads nothing of a chunk but its digest and its length.

- **`PUT /volume-copies/{copy}/chunks/{n}`**, by the copy's sender, one at a time, `Content-Digest: sha-256=:<base64>:` (RFC 9530) and media type `application/vnd.telo.volume-copy.v1.tar+gzip`. `n` one above the highest stored is 201; `n` the highest with the same digest is 200, a repeat; any other `n` is 412 `version_mismatch`, `currentVersion` the highest stored, and the sender goes on at one above it, a restarted round beginning after whatever was stored. Past `VOLUME_COPY_WINDOW` (4) chunks its receiver has not asked past it is 503 `overloaded` with `Retry-After`, decided before the body is read. Bytes that are not their digest are 422 `archive_digest_mismatch`, more than 64 MiB 413 `archive_too_large`, no room 507 `storage_full`, and a copy that is not this agent's to send, or is over, 404 `not_found`.
- **`GET /volume-copies/{copy}/chunks/{n}`**, by its receiver: asking for `n` lets go of every chunk below it. A chunk stored is 200 with its `Content-Digest`; `n` at or below the highest that is not stored is 412 `version_mismatch`, `currentVersion` the lowest stored above it or one above the highest; above the highest it is held until the chunk is stored, 25 seconds at most, then 204. A copy that is not this agent's to receive, or is over, is 404.
- Another media type is 400 `validation_failed` at `/header/content-type`.
- A restore of the control plane moves every live copy's numbering and its round 1 000 000 ahead, forgets the chunks it held, and sends both sides their items again, so no number is used twice and no round a side did since the backup is taken for the one asked: the sender's next `PUT` learns the new highest from one 412, as the receiver its next number. A side that says it holds its item ahead of what is sent, or unlisted, is sent it again above that. **A 412 to a `PUT` after a chunk of the same attempt was stored ends the attempt**: the sender begins the round again from its first chunk, numbered one above `currentVersion`, so a receiver led there by its own 412 misses nothing of the round; a 412 before any chunk of the attempt was stored is only the number to go on at. A copy taken back after a restore asks a round above both the round the store holds and the one the reporting side names, moved as far.

**A chunk** is one gzip member holding one whole ustar archive, PAX extended headers before each entry and two zero blocks after the last, at most 64 MiB compressed and 1 GiB unpacked, cut at whichever comes first; no entry spans two chunks, so a large file is several range entries.

- Entries are `volume/<path>` for the volume's own and `copy/end` for the round's end, the volume's in the order of their paths' bytes. A path's segments are 1 to 255 bytes, never `.` or `..`, with no NUL and no `/`; one that is not UTF-8 is written with `hdrcharset=BINARY`, and no name is normalized or folded.
- Kinds: a directory, a link whose target stays inside the volume read from where the link is, and a regular file, each with its permission bits and its modification time (PAX `mtime`, below the second). A file's entry is a range: PAX `TELO.offset`, a multiple of 64 KiB, and `TELO.size`, the file's size after the round, to which the receiver truncates it; neither reaches 2^63, what a signed 64-bit file offset holds, and a chunk saying either does is `archive_malformed` for `range`. `TELO.removed=1` removes what is at the path, a directory with everything beneath it. An all-zero block of a file the receiver does not hold yet is not sent. What else a walk finds — a socket, a device, a link leading out — is skipped and counted.
- **`copy/end`**, the last entry of a round's last chunk, is the JSON `{ round, entries, files, bytes, skipped, manifest }`. `manifest` is `sha256:` and the SHA-256 of one line per path the volume holds after the round, sorted by bytes, the volume's own directory left out: `<d|f|l> <mode, 4 octal digits> <size> <mtime, whole seconds> <path, hex> <SHA-256 of a link's target, hex, or ->` and a newline, a link's mode written `0777` and its size its target's length. The receiver applies entries as they arrive, inside the volume only and following nothing on the way, sets the directories' modes and times at the end, walks its tree and compares; equal is the round verified.
- Both sides keep the manifest of their base and a SHA-256 of every 64 KiB block of every file on disk, never in memory. A sender passes over a file whose size, modification and change times, inode and mode are as at the base, unless its modification time is within 2 seconds of the walk's start, which is read again next round.
- **A receiver is bounded by its own filesystem.** It counts the apparent bytes of the volume's regular files — none at a new copy, what the volume holds where the copy turns back — as each entry changes them: a file's entry sets that path to its `TELO.size`, a removal takes away the files it unlinks, and each verified round sets the count to what its walk found. A file entry after which the count would pass the bytes of the filesystem the volume is on is refused before anything of it is written, and the copy reports `storage_unavailable` with `after <path> the volume would hold <n> bytes, more than the <m> bytes of the disk it is on`. That count, rounded up to MiB, is the receiver's `usedMiB`.

A reader refuses a chunk as `archive_malformed` or `archive_too_large` with a `reason` (`path-segment`, `path-outside`, `link-outside`, `entry-type`, `range`, `pax-key`, `entry-order`, `entry-after-end`, `unpacked-too-large`, …), and the crate's `ChunkWriter` and `ChunkReader` are the format's one implementation: machines that do no I/O, over `telorun-application-archive`'s gzip.

## 9. Versioning

- A control plane serves the generation before its own for at least 180 days after its successor, so an agent one generation behind keeps working and can move itself forward. A generation not served is 404 `feature_unsupported` at its path, and the target's agent is shown as unsupported.
- Within a generation, members are only added. **A new member, word or variant of the desired state that an agent must not ignore is gated by a word of `features`**: the control plane sends it only to an agent whose `agent.features` (in `enroll` and every `observed`) holds the word, and a deployment needing it elsewhere is `agent_unsupported`. One an agent may ignore needs none.
- **A new member, word or variant of a request** is gated the other way: an agent sends it only once `features` of an answer hold the word.
- What an unknown value of would be guessed — an item's `state` (a forward's included), a variable's source, a version's type, `update`, an access, a removal's `kind`, `teardown`, a copy's `role` and `final` — is strict in both directions; everything else in an answer is open.
- An absent environment's `movedToTargetId` is carried back as it was sent and never read by the agent.
- A held deployment's `trigger` is the one word a report carries open: any word of 1 to 64 of `a-z`, `0-9` and `_`, `a-z` first, so an agent echoes what it was sent whatever generation named it; anything else is 400 at its pointer.

`read_…` functions hold each body to its shape (`ShapeError`, with the pointer of what is refused and no value, and `bound` where it is past a length, a count of items or members, or bytes of JSON): closed for what an agent sends, open for what it reads. `check_deployment` and `check_desired_item` are what a control plane holds a deployment and an item to before it sends them, as §1 says. Every shape is a serde type as well, written as it is sent and read open, so a ledger keeps what arrived.

## 10. The crate

- **Cryptography** is aws-lc's: X25519, HKDF, AES-256-GCM, SHA-256 and the random source. The suite is written over its primitives rather than taken from rustls's HPKE, whose sealing takes no ephemeral key: that way the RFC's own vectors, encapsulation included, run against the code that seals. aws-lc rather than ring, because the agent's private key is stored and loaded again. `SealingKeyPair` is that key; its `Debug`, and that of a sealed value or an agent's secret (`SecretText`), shows nothing of it.
- **`test-support`** adds `fake_agent`: an agent that runs nothing and speaks the whole wire over `telorun-http-transport`, for a control plane's tests. `FakeAgent::enroll(client, token, options)` enrolls, over TCP or a Unix socket. `poll` reads the desired state answer by answer, a listing at its start and after `restarted`, and `step` drives it one request at a time; `run` until it is stopped, sending again what may be sent again. `desired` is what it holds as listed, under the head of the last answer, and `cursor` what its next poll asks after. It reads an archive a preparation names, packs a closure and stores it under its fencing token, sends a closure it made that the control plane marks missing, brings a deployment from `applying` over `progressing` to where its `Script` says (`Succeeds`, `Fails(outcome)`, `Waits`, for all of them or by closure key and environment id), answers log tails with redacted lines, and reports what changed, with a pass at each start and when an answer asks for one. It copies volumes as §8.2 says, each an in-memory tree (`trees`, a test's to write and read) written into chunks and read out of them by the crate's own machines (`fake_copies::FakeTree`, whose manifest digest is an agent's of the same tree), its sender beginning a round again after a 412 as §8.2 says, `usedMiB` what its tree holds unless the script names a volume's (`used_mib`), a final round sent only once no environment it holds mounts the volume, a deployment mounting a volume still being received staying `progressing`; one nothing holds back reports its instance `starting` until it is healthy or fails, as an agent ends what a failed rollout started. It holds forwards as §2 says and reports each by its script (`forwards`, or by environment `forward`: `Succeeds` forwarding from `forwardedFrom`, `Fails` refused with the outcome's message, `Waits` nothing), carries an absent environment's `movedToTargetId` back, and reports a certificate a public authority issues as being issued while `certificates_ready` is false. Asked for a teardown, it applies nothing more, forgets what it holds (its volumes only with `purge`), reports the teardown once (`teardown`), and is `gone` once that report is answered or refused 401; then it asks nothing more and `run` ends. Its ledger follows §2, so what is `ahead` or `unlisted` carries what it takes to adopt it — the deployment, its inputs sealed to the control plane, and the contract of the closure it made, or its script's for one it did not — and `restarted` begins another run. `remove` forgets an environment as if it were removed on the machine by hand.
