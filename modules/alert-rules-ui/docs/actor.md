# Who acts

Enabling and disabling a rule are changes made on behalf of an actor, recorded
with the change and announced in the rule's event.

- Through a mount that authenticates its caller, the actor is the request's principal: its `subject` as the id, `user` for a person and `system` for a service.
- Where the mount takes anonymous callers, the actor is `{ kind: system, id: ui }`.

`AlertRulesHttp.Api` derives its actor the same way, with `http` as the anonymous id.
