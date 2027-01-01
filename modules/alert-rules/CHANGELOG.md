# Changelog

## 0.4.2 - 2026-12-31
### Fixed
* A saved group or a preview too large or too costly to evaluate is refused or stopped instead of keeping the application busy, and a refusal says what is wrong as a full sentence.

  - Past its cost limit, a condition, label or annotation of a saved rule is that rule's evaluation error (`ERR_EVALUATION_LIMIT_EXCEEDED`).
  - A preview whose evaluations together cost too much is refused with `PREVIEW_INVALID`; every preview lets other work in after each evaluation and stops once its caller has gone.
  - A group of more than 256 KiB, 30,000 values or 5,000 expressions is refused with the issue `PREPARED_LIMIT_EXCEEDED`.
  - The answer refusing a saved rule group says what is wrong at its `pointer`, without the kind, name or tag that stood before it.

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Rule sources, record targets and alertmanagers are operations.

  - Breaking: every `source`, `record`, `sources`, `recordTargets` and `alertmanagers` slot takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.3.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.2.0 - 2026-12-07
### Added
* A new module: scheduled alerting and recording rules over any source answering labelled values, such as a metrics query. Rule groups declared in the manifest are evaluated at aligned instants by any number of replicas under leases, with pending and firing state kept on a rule store across restarts, no-data and error handling, alert limits, and resends to any alert manager.
* A rule source answers { samples }, a list or stream of { labels, value }, so a Telo.Sequence mapping SQL rows to samples with CEL, or one combining two queries, drives an alerting rule with no rule-specific module; a source answering a bare list or { rows } is refused by telo check at the rule's source. A recording rule hands only the samples to its record target, a stream passed through as the target reads it rather than held, and an annotation reads the value as {$value}.
* A saved rule's inputs are stored and digested in their plain encoding and checked against its source's contract at save: a duration computed by the caller is stored as its text, text the contract cannot read is RULE_INVALID at its pointer under /group/rules/<i>/inputs, and the source receives each value typed as its contract declares. GetRuleVersion reads a stored definition back through RuleDefinition. AlertRules.PreviewInput is exported as the named shape of Preview's input.
* A saved rule's `source` and `record` are plain keys of the ruler's `sources` and `recordTargets`: `AlertRules.RuleDefinition` types both as non-empty text, so a group written with an inline declaration there is refused by `telo check` (previously refused only when saved, as `INVALID_REFERENCE`), and a computed one by the save's input contract.
* `AlertRules.GetGroup` reads a saved rule group whole at its current or an earlier version — `{ id, declared, version, digest, savedAt, actor, group }`, `group` in the shape `SaveGroup` takes — so an editor can change one rule and save the group back at that version; and `AlertRules.SourceInputType` is the shape of the arguments a saved rule writes for one source: the source's input contract without `time`.
* `AlertRules.Ruler` `sources` may name a source requiring arguments beyond `time`, such as a metrics query's `expr`: each saved rule's `inputs` supply them, a save leaving a required one out is refused with `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` at `/group/rules/<n>/inputs`, and `telo check` asks only that each is data.
* Declared rule groups are read through the ruler whether or not an evaluator has run: `ListGroups`, `GetGroup`, `GetRuleVersion` and `Preview` answer a group its manifest declares with the ids an evaluator later writes, and `SaveGroup`, `RemoveGroup`, `Enable` and `Disable` refuse it with `GROUP_READ_ONLY`, a save before it validates anything. A group saved under a declared name stays the saved group until it is removed. Each running evaluator holds its declared groups on the store for 2 minutes, renewed every 5 seconds whatever it is evaluating, so a group another application stops declaring is deleted, and its firing alerts posted resolved, only once that hold has expired; a save over an expired one replaces it. An evaluator leases only the groups it can evaluate — every saved group and the declared groups its own ruler declares — so another application's declared group is never marked failed by it. A group declared differently by two applications (a rolling deployment) is held once per declaration: the stored group follows the newest declaration until its hold lapses, each evaluator evaluates it by its own declaration, and each ruler lists its own rules. A stopped evaluator releases the leases it held, so one started again over the store evaluates at once. Breaking for a store backend: a stored group carries `declaration: { holds: [{ digest, generation, expiresAt }] }` (null for a saved group, exactly when `version` is not) in place of `declared`, and `leaseGroups` and `nextDueAt` take `declaredNames`, leasing a declared group only under a name in it.
* Rule groups can be saved, versioned, switched rule by rule, removed and previewed while the app runs: `SaveGroup` validates a group exactly as `telo check` validates a declared one and refuses it with every finding at its place in the input, the ruler's `sources` and `recordTargets` name what a saved rule may call, `RemoveGroup`, `Enable`, `Disable`, `ListGroups` and `GetRuleVersion` manage and read groups, each change is announced as `RuleAdded`, `RuleChanged`, `RuleRemoved`, `RuleEnabled` or `RuleDisabled`, and `Preview` shows what a rule would have done over a past range without writing anything.
* RuleDefinition.for and keepFiringFor carry a title and a description naming the duration form, such as 5m or 1h30m.
* Rules are managed and evaluated by two kinds: `AlertRules.Ruler` holds the `store`, `alertmanagers`, `sources`, `recordTargets` and `resendDelay` that every operation, preview and evaluator works through and performs no work until called, so an application that only saves, lists and previews groups declares no evaluator; `AlertRules.Evaluator` takes only `ruler`, evaluates its groups, and holds the application open while it runs, so an application whose only target is an evaluator stays up, and stopping it settles the pass in flight before the application exits. Every operation (`SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `ListGroups`, `GetRuleVersion`, `GetGroup`, `Preview`) holds `ruler:` in place of `evaluator:`.
