# Authz.Authorize

Asks a policy from inside a handler, so a rule can follow what the handler has read, such as who owns the note it just loaded.

```yaml
- name: mayEdit
  invoke: { kind: Authz.Authorize, policy: !ref rbac }
  inputs:
    principal: !cel "inputs.principal"
    action: notes.write
    resource: !cel "steps.note.result.rows[0]"
```

Its inputs are the policy's: `principal` and `action`, optionally `resource` and `context`. Held to the policy's contract, so a literal `action` against an `Authz.RbacPolicy` is checked as on a route and a computed undeclared one is a denial.

When the policy allows, it returns nothing. When it denies, it throws `ERR_AUTHZ_DENIED` with `data: { reason?, requiredScopes? }` as the policy gave them; a route's `catches:` maps it like any code:

```yaml
catches:
  - when: !cel "problem.code == 'ERR_AUTHZ_DENIED'"
    status: 403
    content: { application/problem+json: {} }
```

A failure of the policy itself passes through unchanged. `Authz.Authorize` throws whatever its policy declares, so a route calling an `Authz.RbacPolicy` (or a `CelPolicy`) through it catches `ERR_AUTHZ_LOOKUP_UNAVAILABLE` beside `ERR_AUTHZ_DENIED`, and maps it to 503. There is deliberately no boolean form: every policy already answers `{ allow }`, and an unchecked boolean is a silent allow.
