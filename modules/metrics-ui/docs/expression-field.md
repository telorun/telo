# The expression field

`MetricsUi.ExpressionField` is a `Ui.Field` for a property holding a metrics expression — the `Metrics.Expression` tree a metrics query takes — shown as PromQL text. The viewer types PromQL; the record holds the tree, so a saved rule stores exactly the expression a metrics query evaluates, and the text is never stored.

```yaml
kind: Telo.JsonSchema
metadata: { name: Rule }
schema:
  type: object
  required: [expr]
  properties: { expr: { $ref: "telo://Metrics/Expression", title: Expression } }
---
kind: Ui.Form
metadata: { name: ruleForm }
model: !ref Rule
fields:
  - { kind: MetricsUi.ExpressionField, property: expr, basePath: /api/metrics }
```

| Key | | |
| --- | --- | --- |
| `property` | required | the model property it enters |
| `basePath` | required | the app-relative path a `MetricsUi.Api` is mounted at — the same value as `MetricsUi.Explorer.basePath` |
| `group`, `visible` | none | as every `Ui.Field` |

It is a parsed-text field (`Ui.ParsedTextField`'s spec, `type: parsedText`) over the API's two expression routes: `POST <basePath>/expression/parse` reads typed text into the tree, and `POST <basePath>/expression/format` writes a held tree as canonical PromQL. Text that is not PromQL is answered 400 with the error's position, placed on the field, and blocks the submission. The renderer knows no PromQL: both directions are the server's.

The property must reference the `Metrics.Expression` shape, through the metrics module or a library re-exporting it; anything else — a string holding PromQL text above all — is refused where the form or prompt is written and when the form is first read (`METRICS_UI_EXPRESSION_PROPERTY_INVALID`). PromQL text in a string property is a plain text field.

The field states its rule once, over the model it is called with (`resolveInputs: [/model]`), so it is judged wherever it is placed: a form, a prompt, a `Ui.ObjectField` — against the object field's `model`, not the form's, so a rule whose `inputs` hold an expression enters it in the nested record — and a listing's inline fields, against the collection's update shape.

`MetricsUi.ParseExpression` (`{ text }` to `{ expr }`) and `MetricsUi.PrintExpression` (`{ expr }` to `{ text }`) are the round trip between PromQL text and the tree; a syntax error raises `ERR_METRICS_UI_PROMQL_SYNTAX` with the position. The tree is printed in canonical form, so printing what was parsed gives text that parses to the same tree. On the wire the tree's durations are text (`{ "range": "300s" }`): `/expression/parse` answers `{ value }` with them written so, and `/expression/format` reads its body through `Metrics.Expression`, so a duration that is not a duration's text is answered 400 at its pointer (`/body/value/range`) and the OpenAPI document types `value` as the tree.
