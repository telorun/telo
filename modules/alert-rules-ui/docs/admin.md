# The rule manager

`AlertRulesUi.Admin` draws a rule manager on a page. `api` names the
`AlertRulesUi.Api` it reads and writes, mounted at `basePath` ([mounting](mounting.md)); the
editor's forms are built from that API's ruler's sources:

```yaml
kind: AlertRulesUi.Api
metadata: { name: rulesApi }
ruler: !ref ruler
---
kind: AlertRulesUi.Admin
metadata: { name: rulesAdmin }
api: !ref rulesApi
basePath: /api/rules
sources:
  metrics: { fields: [{ kind: MetricsUi.ExpressionField, property: expr, basePath: /api/metrics }] }
---
kind: Ui.Page
metadata: { name: rulesPage }
path: /rules
title: Rules
children:
  - { kind: Ui.Text, text: Rules, style: title }
  - !ref rulesAdmin
```

From top to bottom:

- **Rule groups** — each group's name, version (`declared, read-only` for a group a manifest declares), interval, rule count, health (`error` when a rule's is, else `unknown` when a rule has not been evaluated yet, else `ok`) and when it was last evaluated.
- **Rules** — every rule of every group with whether it is enabled, its health, last error, the alerts it holds pending and firing, and when it was last evaluated. **Enable** and **Disable** switch one rule; each can be pressed only for a rule of a saved group in the other state, and says why otherwise.
- **Versions** and **Edit** — choose a group and a rule to list the versions of the group that changed that rule, newest first, with when and by whom each was saved and its source, condition and `for`, and to edit the rule below them ([editing](#editing-a-rule)). A declared group has no versions and no editor.
- **New rule** — choose a group and a source to add a rule to that group ([adding](#adding-a-rule)).
- **Preview** — choose a group, a rule and a past range to see each alert the rule would have raised: its labels, last value, and when it became active, fired and resolved. Nothing is written or posted.

The three choices are kept in the page's address, so a link or a reload shows the same rule, new-rule form and preview.

## The rule form

Each source key of the ruler has its own form, `ruleForms['<key>']` for
editing and `ruleCreateForms['<key>']` for adding, sharing one field list, top
to bottom:

1. `type` and `name`;
2. `inputs` — the source's arguments as one nested record (an object field over
   `AlertRules.SourceInputType`: the source's input contract without `time`,
   which the evaluator supplies);
3. for an alerting rule, `condition`, `for`, `keepFiringFor`, `onNoData`,
   `onError`, and `labels` and `annotations` as key–value rows (a structured
   annotation is shown as written and kept);
4. for a recording rule, `record`, a choice among the ruler's
   `recordTargets` keys.

A field the rule's type hides is not sent, so each type sends only its own
properties. `source` is the form's key and is never entered.

## Editing a rule

The rule chosen above is read from `GET <basePath>/groups/{group}/rules/{rule}`
and drawn in the form of its source. Saving sends the whole rule to `PUT` at
that same path, carrying the read's `ETag` as `If-Match`; a rule another
person saved since is refused (`412`) and read again. Renaming sends the new
`name` to the old path: the rule keeps its place in the group, and the editor,
still pointed at the old name, shows that the rule is not found.

## Adding a rule

Choose a group and a source: the group is read from `GET <basePath>/groups/{group}`,
and unless it is declared, the source's form is drawn empty. Saving sends the
rule to `POST <basePath>/groups/{group}/rules` and starts the form again; a name
the group holds is refused (`RULE_EXISTS`). A group that does not exist shows
that it is not found: create it with `PUT <basePath>/groups/{group}` first.

## A source's arguments

The `inputs` record enters, top to bottom, the fields `sources.<key>.fields`
lists for that source, then every other argument. An argument the default controls enter — a
string, a number, a boolean, one of an `enum`, a list of those — needs no entry,
so a source taking only such arguments needs none. An argument of another shape
needs a field kind that enters it, such as an expression field over a metrics
expression or a parsed-text field over a named shape; without one, `telo check`
refuses the Admin at the object field of both forms (`ruleForms['metrics']`, `ruleCreateForms['metrics']`) and the page refuses
to start. A `sources` key the ruler does not declare is
`ALERT_RULES_UI_SOURCE_UNKNOWN`. Each source's contract should be closed
(`additionalProperties: false`), or its form has no fixed set of arguments.
