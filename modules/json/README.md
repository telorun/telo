# Json

Read typed values out of JSON documents: API responses, webhook payloads, exports. `Json.Extraction` names each value with a JSON Pointer and a type, and answers a record typed from that declaration, so a misspelled field is caught by `telo check`.

## Why use this

- **Typed, not guessed** — each field says what it must be; a value of another JSON type fails naming the field instead of flowing on.
- **Exact integers** — a 19-digit id keeps every digit (int64), where a float parser would round it.
- **Visible breakage** — an API that renames a member or a list fails at that field rather than answering nothing.
- **One contract** — `Json.Extraction` is a [`Codec.Extraction`](https://hub.telo.run/module/oci/ghcr.io/telorun/codec/), so it goes wherever one is taken.

## Kinds and shapes

| Name | What it is |
| --- | --- |
| `Json.Extraction` | Reads the declared `fields` from a JSON document. |
| `Json.Field` | One field: `pointer`, `type` or nested `fields`, `many`, `nullable`. |

## Example

```yaml
kind: Telo.Application
metadata: { name: OrderTotal, version: 1.0.0 }
imports:
  Json: oci://ghcr.io/telorun/json@<version>
  Console: oci://ghcr.io/telorun/console@<version>
variables: { order: { env: ORDER_JSON, type: string } }
targets:
  - name: order
    invoke:
      kind: Json.Extraction
      fields:
        total: { pointer: /order/total, type: number }
        invoice: { pointer: /order/invoice, type: url }
    inputs: { content: !cel "variables.order", baseUrl: "https://shop.acme.example/orders/7" }
  - name: show
    invoke: { kind: Console.WriteLine }
    inputs: { output: !cel "string(steps.order.result.fields.total) + ' ' + string(steps.order.result.fields.invoice)" }
```

With `ORDER_JSON='{"order":{"total":12.5,"invoice":"/invoices/7.pdf"}}'` it prints `12.5 https://shop.acme.example/invoices/7.pdf`.

## Documentation

- [Extraction](./docs/extraction.md) — pointers, types, lists, failures and the `@telorun/json` code export.
