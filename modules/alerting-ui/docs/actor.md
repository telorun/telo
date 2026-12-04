# Who acts

Acknowledging and unacknowledging an alert are made on behalf of an actor, and a silence records who created it.

- Through a mount that authenticates its caller, the actor is the request's principal: its `subject` as the id, `user` for a person and `system` for a service.
- Where the mount takes anonymous callers, the actor is `{ kind: system, id: ui }` and a silence's `createdBy` is `ui`.

`AlertingHttp.Api` derives its actor the same way, with `http` as the anonymous id.
