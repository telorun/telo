# Preview

`AlertRules.Preview` shows what an alerting rule would have done over a past range, before it is saved or to understand one that fired. It holds `ruler` and takes an `AlertRules.PreviewInput`:

- `rule` — `{ group, name }`, a rule of a declared or saved group as it is now (a group saved under a name the ruler declares is the saved one, which is what the evaluator evaluates; a group only another application declares is `GROUP_NOT_FOUND`, since this ruler holds no declaration of it), or a `RuleDefinition` not yet saved, validated as `SaveGroup` validates it (`RULE_INVALID`, pointers under `/rule`).
- `start`, `end` — the range; the rule is evaluated at every instant in it that is a whole multiple of the interval.
- `interval` — omitted, the group's, or `1m` for a definition not yet saved.

Each evaluation reads the source at that instant less the group's query offset, and pending and firing are held in memory as `for` and `keepFiringFor` say, exactly as the evaluator holds them. Nothing is written to the store and nothing is posted.

The answer is `{ evaluations, failed, lastError, alerts, truncated }`: each alert is one time a label set was active — `labels`, `annotations`, its last `value`, `activeAt`, `firedAt` (null if it never fired) and `resolvedAt` (null if still active at the end), in the order they became active. At most 500 are listed; `truncated` counts the rest.

A range ending before it starts, more than 11,000 evaluations, or a recording rule is `PREVIEW_INVALID`. So is a rule whose expressions and annotations cost too much to preview over the range: the evaluations of a saved rule, or of a definition not yet saved, may together cost 10,000,000 units and 1,000 more for each sample read, beside the [limit each evaluation has](runtime-groups.md#validation). The `reason` says after how many evaluations it stopped and how the last failed one failed, and no part of the history is answered; preview a shorter range, or simplify the rule. An evaluation that passes only its own limit is counted in `failed`, and the preview goes on. A rule declared in a manifest has neither limit. A preview lets other work of the application in after every evaluation, and ends once its caller has gone.

A source that answers the same samples whatever `time` it is given previews them at every instant.
