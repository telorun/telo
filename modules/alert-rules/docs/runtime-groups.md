# Runtime groups

A rule group may be written while the app runs — by an operator's screen, an API or a deployment — instead of in a manifest. `AlertRules.SaveGroup` takes the group as data and keeps it through an `AlertRules.Ruler`, and an evaluator over that ruler evaluates it beside the declared ones, through one evaluation path. Every operation here holds `ruler`; none needs an evaluator to run, so an application that only manages groups declares none.

## Where a saved rule reads from

A saved rule cannot name a resource: what it calls comes only from the ruler. Its `source` names a key of the ruler's `sources`, and a recording rule's `record` a key of its `recordTargets`. A source is called with `time` from the evaluator and the rest of its arguments from each saved rule's `inputs`, and answers `{ samples }`; so a source may require arguments of its own (a metrics query's `expr`), and `telo check` asks only that each of them is data — a member holding a stream is `SCHEMA_NOT_SERIALIZABLE` at the `sources` entry. A save is where a missing one is refused (below). A record target takes `time` and `samples` and nothing else.

```yaml
kind: AlertRules.Ruler
metadata: { name: ruler }
store: !ref rules
alertmanagers: [{ kind: Alerting.PostAlerts, manager: !ref manager }]
sources: { failures: !ref failuresQuery }
recordTargets: { failureRate: !ref failureRateWrite }
---
kind: AlertRules.SaveGroup
metadata: { name: saveGroup }
ruler: !ref ruler
```

```yaml
- name: saved
  invoke: !ref saveGroup
  inputs:
    actor: { kind: user, id: ada }
    group:
      name: checkout
      interval: 30s
      rules:
        - type: alerting
          name: CheckoutFailing
          source: failures
          condition: "type(sample.value) == double && sample.value > 0.5"
          for: 5m
          labels: { reason: !literal "${{ sample.labels.reason }}" }
          annotations: { summary: "Checkout is failing for {$reason}" }
```

A rule is written as its declaration is: `condition` is the CEL text a declared rule writes behind `!cel`, each label value the text it writes behind `!interpolate`, and each annotation a text. A manifest that writes such a value as a literal spells it `!literal`, since `${{` in a plain string would be read as its own interpolation.

A rule's `inputs` are the source's arguments beside `time`, written in their plain encoding — a duration as `"300s"`, a timestamp as RFC 3339 text — and checked against the source's contract at save, a value it cannot read refused at its place (`/group/rules/0/inputs/window/span`). They are stored and digested in that encoding, so a duration a caller computes (`!cel "duration('5m')"`) is stored, and answered by `GetRuleVersion`, as `"300s"`, and the source receives each value as its contract types it.

## Validation

A save is judged as `telo check` judges the same group declared in place of the ruler's own declaration — `sample` typed from the source the key names, a recording rule's samples held to its target, two rules of one name — with one difference: an expression reads only what the kind declares and `clock`, never `variables`, `secrets` or `resources`. Every finding is one entry of the `RULE_INVALID` error's `data.issues`, `{ pointer, code, message }`, its pointer into the input (`/group/rules/0/condition`), its code the one `telo check` reports — a required argument of the source that the rule's `inputs` leave out is `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` at `/group/rules/0/inputs`. A group holding more than 256 KiB, 30,000 values (each list item and each member counted), 5,000 expressions (each condition, and each hole of a label value) or 1,000 declarations (the group and each of its rules) is the one issue `PREPARED_LIMIT_EXCEEDED` at `/group`, its message naming the limit. Nothing is stored. `source` and `record` are keys of the ruler's `sources` and `recordTargets`, plain text: an inline declaration there is refused by `telo check` where the group is written, and by the save's input contract when the group is computed.

Each evaluator prepares a saved group again when it first evaluates each version of it. A group that no longer validates — the source behind a key now answers other labels, a key was removed — is not evaluated: its alerts stay as they were, and every rule's health is `error` with the same findings as its `lastError`.

A saved rule cannot keep the evaluator busy. One evaluation of it, its condition, labels and annotations over every sample, may cost 1,000,000 units and 1,000 more per sample. In an expression a unit is one read, call or element, so an ordinary condition over one sample costs a few. An annotation is read once per evaluation, a unit for every 8 characters, and then costs 8 units for each active sample, with 1 more for each placeholder and each stretch of text between them, 1 for every 16 characters written, and some 20 for each number formatted; every case of a plural is counted. Past the limit the rule is stopped and its `health` is `error`, handled by its `onError`, and the group's next rule is evaluated. A rule declared in a manifest has no such limit.

## Versions

A saved group has a `version`, 1 when it is created, advancing only when what the group says changes (its digest; whether a rule is enabled is not part of it). `SaveGroup` takes `expectedVersion`: omitted, the save only creates, and a group of that name existing is `VERSION_CONFLICT`; given, the group must be at it, so of two saves racing at one version one wins and the other is `VERSION_CONFLICT`. A save equal to what is stored changes nothing and answers the current version with `changed: false`, whatever `expectedVersion` said, so a retried save succeeds. Every version is kept; `GetRuleVersion` answers one rule as a version defined it (`version` omitted, the current one), with `savedAt` and `actor`, and `VERSION_NOT_FOUND` / `RULE_NOT_FOUND` otherwise.

## Declared groups

A declared group belongs to its manifest: it has no version (`null`) and no history. Every operation reads it through the ruler, whether or not an evaluator has written it to the store, so what a name means is decided the same way everywhere:

- a group saved under the name is that saved group, even when the ruler also declares the name (the evaluator evaluates the saved one);
- otherwise, a name the ruler declares is that declared group as its manifest says it — its digest, interval and rules in order — with each rule's state taken by name from the stored group where it lists that rule, and as never evaluated (`health: unknown`) where it does not, as when another application's declaration of the group, without that rule, holds the store;
- otherwise, a group another application declares on the same store, as the store holds it, while it is held for a ruler declaring it (see [evaluation](evaluation.md));
- otherwise, no group.

`SaveGroup` refuses a name its ruler declares, or one a declared group of another application holds, with `GROUP_READ_ONLY` before it validates anything. `RemoveGroup`, `Enable` and `Disable` refuse a declared group with `GROUP_READ_ONLY` and an absent one with `GROUP_NOT_FOUND`; a group saved under a declared name stays removable and switchable, and removing it hands the name back to the manifest. A declared group whose hold has expired is absent: a save under its name creates a new saved group in its place, deleting the old group's state and posting its firing alerts resolved, as `RemoveGroup` does. `GetRuleVersion` answers a declared group's rules with their ids and no definition (`RULE_NOT_FOUND` for a rule it does not declare, `VERSION_NOT_FOUND` for any `version`).

## Alert state across changes

A series' state is kept by group, rule name and label set, so an edit that keeps those — an annotation, a threshold — keeps a firing alert firing and sends nothing resolved. A rule removed by a save, or disabled, has its firing alerts posted resolved at the next evaluation and its state dropped; `RemoveGroup` posts the group's firing alerts resolved itself.

## Switching rules

`Enable` and `Disable` take `{ group, rules, actor }` and switch every named rule in one change, answering `{ changed }`, the rules that were not already so; nothing changes when one name is unknown (`RULE_NOT_FOUND`). A switch makes no version, and a later save keeps each remaining rule as it was switched; a rule a save adds starts enabled.

## Events

Each change is announced inside its transaction, one event per rule — `AlertRules.RuleAdded`, `RuleChanged`, `RuleRemoved`, `RuleEnabled`, `RuleDisabled` — with `{ group, groupName, rule, ruleName, version, digest, actor }`: the ids `rgp_…` and `rul_…` (a rule's id is kept while its name stays in the group; a name added again is a new rule), the version after the change, and the rule's definition digest (for a removed rule, its last). A save announces the added and changed rules in the new order, then the removed ones in the old order; a save that changes nothing, and a declared group, announce nothing. An application handles them with `Domain.Handler`; a handler that fails rolls the change back. `actor` (`{ kind: user | system, id }`) is required on every change.

## Reading

`GetGroup` (`{ group, version? }`) answers a saved group whole as a version defined it — `{ id, declared, version, digest, savedAt, actor, group }`, `group` a `GroupDefinition` in the shape `SaveGroup` takes, so an editor reads a group, changes one rule and saves it back at that `version` as `expectedVersion`; saving it back unchanged answers `changed: false`. A declared group answers its id and digest with `version`, `savedAt`, `actor` and `group` all null (`VERSION_NOT_FOUND` for any `version`); `GROUP_NOT_FOUND` when no group has the name.

`ListGroups` answers every group of the ruler, declared and saved, by name, with its version, digest, interval and last evaluation, and per rule its id, whether it is enabled, its health, last error, last evaluation, how long it took, and how many alerts it holds pending and firing. A declared group no evaluator has written yet is listed with the ids it keeps once one does, every rule enabled, `health: unknown` and nothing evaluated.

## A source's arguments as a shape

`AlertRules.SourceInputType` is a data shape standing for the `inputs` a saved rule writes for one source: the source's input contract without `time`, which the evaluator supplies. A form over a source's arguments takes it as its model:

```yaml
kind: Ui.Form
metadata: { name: failuresArguments }
model: { kind: AlertRules.SourceInputType, source: !ref failuresQuery }
fields: ["*"]
```

A property of the contract that references a named shape keeps that reference, so a field kind over that shape fits it. Close the source's contract (`additionalProperties: false`) for a closed shape.
