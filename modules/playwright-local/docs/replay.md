# Replaying sessions

> Examples assume this module is imported as `Pw`.

A host with a `journal` records what each session did, and performs it again in a new
browser after a crash, a restart or a deployment. The rules, and what each call answers
meanwhile, are on the `playwright` module's
[page about replay](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright/).

```yaml
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.journalFile"
---
kind: Pw.Host
metadata: { name: browser }
engine: chromium
journal:
  kind: RecordStream.Journal
  store: { kind: RecordStreamSql.JournalStore, connection: !ref db }
  retention: 1h
idleTimeout: 30m
```

- **Replay repeats side effects.** An order that was placed is placed again. Write
  `replay: false` on such a step, or open the whole session with it.
- **`retention` at least `idleTimeout`.** A shorter one removes a session whose host is
  gone before another could take it over.
- **`writerTimeout` is the wait after a crash.** A host that stops in good order lets its
  sessions go at once. After a crash, calls answer `ERR_PLAYWRIGHT_SESSION_MISDIRECTED`
  until the journal's `writerTimeout` (`30s` when omitted) has passed.
- **A memory journal** covers a crash of the browser, not of the application.

## The key

Records hold what was typed, passwords included, so they are encrypted with the module's
`encryptionKey` need. It is derived from `TELO_HOST_SECRET_SEED`, or supplied at the import:

```yaml
imports:
  Pw:
    source: oci://ghcr.io/telorun/playwright-local@0.1.0
    needs: { encryptionKey: { key: !cel "secrets.browserSessionKey" } }   # 32 bytes, base64url
```

- **Every replica needs the same seed, or the same key.** A derived key also depends on the
  alias the module is imported under, so applications sharing a journal use one alias.
- **A lost or changed key loses the recorded sessions**, and nothing else: each answers
  `ERR_PLAYWRIGHT_SESSION_LOST` and is opened anew.

## What must stay the same

A session belongs to the host that recorded it, by the host's `metadata.name` and its
`engine`. After either changes, an earlier session answers
`ERR_PLAYWRIGHT_SESSION_NOT_FOUND`.
