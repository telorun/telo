# Claiming a visitor's data at sign-in

When a visitor signs in, their data can move to their user. No kind is needed: on a route behind the host's authentication, invoke the [verifier](./verifier.md) as a step with the visitor token from the request body, and re-key your own rows from the `subject` it returns.

```yaml
- request:
    path: /claim
    method: POST
    schema: { body: { type: object, additionalProperties: false, required: [visitorToken], properties: { visitorToken: { type: string } } } }
  handler:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [visitorToken, user]
        properties: { visitorToken: { type: string, x-telo-sensitive: true }, user: { type: string } }
    steps:
      - name: visitor
        invoke: !ref visitorVerifier
        inputs:
          presentation: { type: token, token: !cel "inputs.visitorToken", scheme: Visitor }
          confirmation: {}
          resource: null
      - name: move
        if: !cel "has(steps.visitor.result.principal)"
        then:
          - name: rekey
            invoke: { kind: Sql.Command, connection: !ref db }
            inputs:
              sql: "UPDATE conversations SET owner = ? WHERE owner = ?"
              bindings: [!cel "inputs.user", !cel "steps.visitor.result.principal.subject"]
    outputs:
      claimed: !cel "has(steps.visitor.result.principal)"
  inputs:
    visitorToken: !cel "request.body.visitorToken"
    user: !cel "request.principal.subject"
  returns:
    - { status: 200, content: { application/json: { body: { claimed: !cel "result.claimed" } } } }
  catches:
    - when: !cel "error.code == 'ERR_VISITOR_TOKEN_UNAVAILABLE'"
      status: 503
      content: { application/json: { body: { code: !cel "error.code" } } }
```

The route's mount lists only the host's verifier, so only a signed-in user can claim. A refused token, one that expired before sign-in for instance, has nothing to claim: the route answers `claimed: false` and changes nothing.

A claimed token stays valid until it expires. On a shared device, a second person signing in could claim what the first did as a visitor afterwards, so the client deletes its stored token after a successful claim and asks for a new one when it next needs it.
