---
description: "Ai.StructuredOutput: a model answer returned as a schema-validated, typed object, with repair of invalid answers. Manifest fields, inputs, output, failure codes and how providers enforce the schema."
sidebar_label: Ai.StructuredOutput
---

# `Ai.StructuredOutput`

> Examples assume this module is imported under alias `Ai` and a provider model exists, as in [Ai.Text](./ai-text.md).

`Ai.StructuredOutput` is a `Telo.Operation` that asks any `Ai.Model` for a JSON object of a declared shape and returns it validated and typed. It takes `Ai.Text`'s call inputs (`prompt` or `messages`, `system`, `options`, `context`) and answers `{ object, usage, finishReason, attempts }`.

```yaml
kind: Ai.StructuredOutput
metadata: { name: extractProduct }
model: !ref chat
schema:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [name, price, url]
    properties:
      name: { type: string }
      price: { type: number, minimum: 0 }
      url: { x-telo-type: Telo.Url }
system: Extract the product the page describes.
repairs: 2
```

## Manifest fields

| Field | Meaning |
| --- | --- |
| `model` | Any `Ai.Model`. |
| `schema` | The answer's shape, inline or a `!ref` to a named type. Its root must be an object. |
| `system`, `options`, `resolver` | As on `Ai.Text`. |
| `repairs` | How many times an invalid answer is sent back for correction. Default `1`; `0` accepts or refuses the first answer. |

## Typed output

`object` is typed from `schema`, so `steps.extract.result.object.pirce` is `CEL_UNKNOWN_FIELD` under `telo check`. A `schema` whose root is not an object is `AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT` statically (a resource rule, reported as `RESOURCE_RULE_VIOLATED`) and `ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT` at creation.

## How an answer is checked

The schema goes to the model as plain JSON Schema through `responseFormat`; the provider enforces what its endpoint can. The answer is then parsed, standing alone or in one code fence, validated here against the **full** schema, and decoded, so a `Telo.Url` or timestamp member arrives as an instance and an integer as an int64.

An answer that is not JSON or does not satisfy the schema is sent back with the issues found, up to `repairs` times. Usage is summed over every attempt; `attempts` is how many answers were asked for.

An `Ai.Subagent` with `structuredOutput` holds its answer to a shape by [the same check](./ai-agent.md#a-typed-answer).

## Errors

| Code | When |
| --- | --- |
| `ERR_AI_STRUCTURED_OUTPUT_INVALID` | No attempt produced a valid answer. `data` holds `attempts`, `issues` (each `{ path, message }`, `path` a JSON Pointer into the answer) and `text`, the last answer. |
| `ERR_AI_STRUCTURED_OUTPUT_REFUSED` | The model declined (a `refusal` part or a `content-filter` finish). Not repaired; `data.text` holds what it said. |
| the model's own codes | Escape unchanged and are not retried here — put a retry policy on the caller, so one layer retries them. |
