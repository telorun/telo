# Telo Standard Library

The Telo standard library is the collection of modules that ship with the kernel — ready-to-import building blocks for AI, HTTP, storage, durable execution, encoding, runtime targets, scripting, and ops. Each module is self-contained, declared by its own `telo.yaml`, and composes into your application through `Telo.Import`.

For how modules are defined, imported, and composed, see the [Module Specification](../kernel/docs/modules.md).

## Modules by domain

### AI

| Module | Description |
| --- | --- |
| [ai](./ai/README.md) | LLM access via `Ai.Model`, `Ai.Text` (buffered), and `Ai.TextStream` (streaming). |
| [openai](./openai/README.md) | Every OpenAI surface under one import: chat (buffered and streaming), images, embeddings. Supersedes `ai-openai` and `embedding-openai`. |
| [anthropic](./anthropic/README.md) | Claude models over Anthropic's Messages API (`Anthropic.MessagesModel`, `Anthropic.MessagesModelStream`), complete or streamed, with prompt caching and thinking that survives a tool loop. |

### HTTP & APIs

| Module | Description |
| --- | --- |
| [http-server](./http-server/README.md) | Language-agnostic HTTP server and routing (`Http.Server`, `Http.Api`). |
| [http-client](./http-client/README.md) | Outgoing HTTP calls (`Http.Client`, `Http.Request`). |
| [mcp-server](./mcp-server/README.md) | Model Context Protocol server transports and tool bundles. |
| [mcp-client](./mcp-client/README.md) | MCP client transports plus `tools/call` and `tools/list` dispatch. |

### Messaging

| Module | Description |
| --- | --- |
| [mail](./mail/README.md) | Transactional email through one transport contract (`Mail.Transport`), with `Mail.Smtp` and the `Mail.Capture` test transport. |
| [mail-resend](./mail-resend/README.md) | Email through Resend's HTTP API (`MailResend.Transport`). |
| [sms](./sms/README.md) | Text messages through one transport contract (`Sms.Transport`), with the `Sms.Capture` test transport. |
| [sms-twilio](./sms-twilio/README.md) | Text messages through Twilio's HTTP API (`SmsTwilio.Transport`). |

### Storage & Data

| Module | Description |
| --- | --- |
| [sql](./sql/README.md) | PostgreSQL and SQLite via `Sql.Connection`, `Sql.Query`, `Sql.Command`, `Sql.Selection`, `Sql.Transaction`, and migrations. |
| [sql-repository](./sql-repository/README.md) | Domain-shaped CRUD over a table via `SqlRepository.Read/Create/Delete`. |
| [s3](https://hub.telo.run/module/oci/ghcr.io/telorun/s3/) | S3-compatible object storage. |
| [yaml](./yaml/README.md) | YAML parsing primitives. |

### Workflow & Control Flow

| Module | Description |
| --- | --- |
| [run](./run/README.md) | Unified sequence execution with invoke, if, while, switch, and try steps. |
| [durable](./durable/README.md) | Backend-neutral pieces for work that survives process death, including waits measured in days. |
| [durable-local](./durable-local/README.md) | Durable execution with no engine to deploy: records progress, waits, and resumes after a crash. |
| [durable-journal-file](./durable-journal-file/README.md) | Stores durable runs as append-only files in a directory. |
| [durable-journal-postgres](./durable-journal-postgres/README.md) | Stores durable runs in PostgreSQL: several machines record to one place, claiming and waking are the database's own. |

### Encoding & Streams

| Module | Description |
| --- | --- |
| [codec](./codec/README.md) | `Codec.Encoder`, `Codec.Decoder` and `Codec.Extraction` abstracts. |
| [plain-text-codec](./plain-text-codec/README.md) | UTF-8 plain-text encoder and decoder. |
| [ndjson-codec](./ndjson-codec/README.md) | Newline-delimited JSON encoder. |
| [csv-codec](./csv-codec/README.md) | CSV encoder and decoder that neutralize spreadsheet formulas. |
| [sse-codec](./sse-codec/README.md) | Server-Sent Events encoder. |
| [octet-codec](./octet-codec/README.md) | Raw byte encoder and decoder. |
| [record-stream](./record-stream/README.md) | Record stream primitives. |
| [record-stream-sql](./record-stream-sql/README.md) | Durable SQL store for the record-stream replay journal. |
| [json](./json/README.md) | Typed fields read out of JSON documents by JSON Pointer. |

### Runtime Targets

| Module | Description |
| --- | --- |
| [lambda](https://hub.telo.run/module/oci/ghcr.io/telorun/lambda/) | Run your manifest as an AWS Lambda function (`Lambda.Function`, `Lambda.HttpApi`, `Lambda.Sqs`, `Lambda.Direct`). |

### Scripting

| Module | Description |
| --- | --- |
| [javascript](./javascript/README.md) | Inline JavaScript execution via `JavaScript.Script`. |

### Configuration & Ops

| Module | Description |
| --- | --- |
| [config](./config/README.md) | Environment variables, secrets, and composed config via `Config.*`. |
| [console](./console/README.md) | Console I/O via `Console.WriteLine` and `Console.ReadLine`. |
| [benchmark](./benchmark/README.md) | Load benchmarking for any invocable Telo resource. |

### Security

| Module | Description |
| --- | --- |
| [crypto](./crypto/README.md) | Random tokens, digests, HMAC, password hashing with transparent upgrade, constant-time comparison and HKDF via `Crypto.*`. |
| [jose](./jose/README.md) | JWT signing and verification with rotating key sets, published and remote JWKS, and sealed values via `Jose.*`. |

### Testing

| Module | Description |
| --- | --- |
| [assert](./assert/README.md) | Assertion and value verification for testing. |
| [test](./test/README.md) | Test runner for YAML-based test suites. |
