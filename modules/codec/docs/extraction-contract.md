# Extraction contract

A `Codec.Extraction` reads typed fields from one document. This page is normative for an implementation and for a holder that reads documents through one. The types and the guard are the module's code export, `@telorun/codec`.

## The kind

A kind `extends: Codec.Extraction`, so it is a `Telo.Operation`:

- its `outputType` is `{ fields }`, with `fields` typed from the kind's own settings (`x-telo-schema-projection`), so a holder's expressions over the fields are checked;
- its `inputType` is its own — the abstract declares none;
- its `throws:` codes are its own.

## The instance

An instance has three methods beside `invoke`, and is recognised by them alone, never by its class or by having imported this module's code. `isExtraction(value)` is that test.

```ts
interface Extraction {
  mediaTypes(): readonly string[];
  settings(): Readonly<Record<string, unknown>>;
  extract(document: ExtractionDocument, ctx?: InvokeContext): Promise<ExtractionOutcome>;
}

interface ExtractionDocument {
  readonly content: Uint8Array;
  readonly charset: string | null;
  readonly baseUrl: UrlValue | null;
}

type ExtractionOutcome =
  | { outcome: "extracted"; fields: Readonly<Record<string, unknown>> }
  | { outcome: "malformed"; message: string }
  | { outcome: "fieldFailed"; field: string; selector: string; message: string };
```

- `mediaTypes()` — the media types the instance reads by default, in lower case: exact (`application/json`) or a range (`application/*+json`).
- `settings()` — the evaluated settings as manifest data: everything beside the document that decides which values are read. Two instances with equal settings read equal fields from equal documents, so a holder may digest them to know when to read a document again.
- `extract()` — reads one document. `charset` is the one declared for the content, `baseUrl` what relative addresses resolve against; either may be null.

## Outcomes and failures

| Outcome | When |
| --- | --- |
| `extracted` | Every field was read. |
| `malformed` | The bytes are not a document of the format: a cut or foreign document, undecodable bytes, an unsupported encoding, or content the format refuses (an XML entity declaration). |
| `fieldFailed` | A field is missing or does not convert. `field` is its dotted path, `selector` the text the settings write for it. |

`message` is written for a developer.

Anything else — a defect, a cancellation, a durable suspension — is thrown as raised, never turned into an outcome.

Settings that cannot be used (a selector that cannot be read, an undeclared namespace prefix) fail where the instance is created, under the implementation's own code, never as an outcome of `extract`.

A call through `invoke` raises the same document and field failures as the kind's own error codes.

## Building one from settings

An implementation that a holder must build from stored settings exports a factory that its own kind uses too: `createHtmlExtraction` (`@telorun/html`), `createJsonExtraction` (`@telorun/json`), `createXmlExtraction` (`@telorun/xml`).
