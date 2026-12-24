# Operations

`Apply`, `Get` and `Delete` each take a `connection` and act in its namespace. All three are safe to
repeat, so a plain `retry:` repeats them after every failure, one with an unknown outcome
included.

## Which kinds the cluster serves

The resource name in a request URL (`clusters` for `Cluster`) comes from API discovery, read
once per connection and remembered. A kind the connection has not found is looked up again at
every call before it is reported missing, so an operator installed after the application started
is found by the next call without a restart. A 404 from a place remembered earlier makes the call
look the kind up again, so a kind the cluster no longer serves is reported as such, never as an
absent object.

| Call | A kind the cluster does not serve |
| --- | --- |
| `Apply`, `Get` | `ERR_KUBERNETES_KIND_NOT_SERVED`: *The cluster serves no acme.example/v1 Cluster. Install the operator that defines it.* |
| `Delete` | `deleted: true` when the kind is served in no version of its group, since it has no objects. `ERR_KUBERNETES_KIND_NOT_SERVED` when the group serves it in another version than the one named. |

A cluster-scoped kind is refused (`ERR_KUBERNETES_REJECTED`): the connection acts in one
namespace.

## Apply

Server-side apply as field manager `telo`, conflicts forced, answering the object the server
holds afterwards, `status` included. Only `apiVersion`, `kind` and `metadata.name` are required;
the API server judges the rest. `metadata.namespace` may be omitted or equal the connection's
namespace; any other is `ERR_KUBERNETES_REJECTED`.

An object may hold sensitive values (a `Secret`). The module prints neither the object nor the
token in any message or log line.

## Get

Answers `{ object }`, with `object: null` when no such object exists. Judge readiness in CEL
over it:

```yaml
outputs:
  message: !cel >-
    steps.cluster.result.object == null ? 'the cluster does not exist'
    : steps.cluster.result.object.?status.?phase.orValue('the cluster is being made')
```

## Delete

Sends the deletion, then reads the object once. `deleted` is true when it no longer exists
(including an object that never existed) and false while it is going, held by a finalizer; the
caller calls again.

## Failures

The message is the server's own wherever it sent one.

| Code | When |
| --- | --- |
| `ERR_KUBERNETES_KIND_NOT_SERVED` | The cluster serves no such kind. |
| `ERR_KUBERNETES_FORBIDDEN` | 401 or 403: the token is not accepted or may not do this. |
| `ERR_KUBERNETES_REJECTED` | Any other 4xx except 429: the object or the request itself is refused. |
| `ERR_KUBERNETES_UNAVAILABLE` | 429, a 5xx, no answer within 30 seconds, a server that cannot be reached or whose certificate does not chain to the need's authority. |

`ERR_KUBERNETES_UNAVAILABLE` is the failure a repeat usually cures. A certificate authority the
server does not chain to, or a missing token file, has the same code and will not cure itself.

A plain `retry:` also repeats refusals. To stop at once on them:

```yaml
retry: { attempts: 3, nonRetryable: [ERR_KUBERNETES_FORBIDDEN, ERR_KUBERNETES_REJECTED] }
```

Leave `ERR_KUBERNETES_KIND_NOT_SERVED` out of that list while an operator may still be
installing: each call looks the kind up again. `deleted: false` is a result, not a failure, so
`retry:` does not wait for a deletion to finish; call `Delete` again until it answers true.

Each carries `data.status` when the server answered. A call honours the caller's cancellation.
