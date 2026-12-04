# Alert rules on PostgreSQL

Import this module under the alias `AlertRules` and a store needs one connection, one schema and two tables:

```yaml
imports:
  AlertRules: oci://ghcr.io/telorun/alert-rules-postgres@0.1.0
  Postgres: oci://ghcr.io/telorun/postgres@0.1.0
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref ruleGroups, !ref ruleState]
---
kind: AlertRules.GroupTable
metadata: { name: ruleGroups }
table: alert_rule_groups
---
kind: AlertRules.StateTable
metadata: { name: ruleState }
table: alert_rule_state
---
kind: AlertRules.Store
metadata: { name: ruleStore }
connection: !ref db
schema: !ref appSchema
groups: !ref ruleGroups
state: !ref ruleState
```

Pass the store to `AlertRules.Ruler` and declare groups on it with `AlertRules.RuleGroup`, or save them at run time with `AlertRules.SaveGroup` through the ruler. Run an `AlertRules.Evaluator` over the ruler in every replica: they share the schedule through the groups table. Leasing, versions and transactions are described in [alert-rules-sql's documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sql/).
