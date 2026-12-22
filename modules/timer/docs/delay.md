---
description: "Timer.Delay — a declarative, cancellation-aware wait usable as a Telo.Sequence step, an HTTP handler, or any invoke target."
sidebar_label: Timer.Delay
---

# `Timer.Delay`

> Examples below assume this module is imported with an `imports:` entry under alias `Timer`. Kind references (`Timer.Delay`) follow that alias — if you import the module under a different name, substitute your alias accordingly.

`Timer.Delay` waits for a duration, then completes. It's a `Telo.Operation`, so it composes anywhere an invoke target is accepted — a `Telo.Sequence` step, an `Http.Api` route handler, an application `target`.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `duration` | duration | yes | How long to wait (`250ms`, `2s`, `1.5m`, `1h30m`, `1d`). A malformed literal is refused by `telo check`, an integer is milliseconds, and a computed value must already be a duration. |
| `value` | any | no | Echoed back unchanged once the delay elapses — a pipeline passthrough. |

## Output

| Field | Type | Description |
| --- | --- | --- |
| `value` | any | The input `value`, returned after the delay (`null` when omitted). |

## Time

The wait runs on the kernel's clock (`ctx.clock`), so a host stepping the application's time (`KernelOptions.clock`) completes it on an advance with no real waiting, and a shifted clock (`TELO_HOST_CLOCK_START`) moves it with everything else. The wait is pending work: while it runs the process stays up, so a run whose only remaining work is a delay finishes it rather than ending early.

## Cancellation

The wait honors the invocation's cancellation token. If the call is cancelled while waiting — a client disconnecting from an HTTP request, or a deadline elapsing — the pending timer is disarmed and the call fails with `ERR_INVOKE_CANCELLED`, rather than holding the timer (and the work behind it) alive until the duration runs out.

## Examples

Pace a sequence — wait two seconds between steps:

```yaml
kind: Telo.Sequence
metadata: { name: Paced }
steps:
  - name: First
    invoke: { kind: Sql.Command, name: DoWork }
  - name: Wait
    inputs: { duration: 2s }
    invoke: { kind: Timer.Delay }
  - name: Second
    invoke: { kind: Sql.Command, name: DoMoreWork }
```

Delay-then-forward — carry a value through the wait:

```yaml
- name: Hold
  inputs:
    duration: 500ms
    value: !cel "steps.compute.result"
  invoke: { kind: Timer.Delay }
- name: Use
  inputs:
    payload: !cel "steps.Hold.result.value"
  invoke: { kind: Sql.Command, name: Persist }
```

A dynamic duration is just CEL on the caller's side — the value reaching `duration` must be a duration, so build it with `duration(...)`:

```yaml
- name: Backoff
  inputs:
    duration: !cel "duration(string(steps.attempt.result.backoffMs) + 'ms')"
  invoke: { kind: Timer.Delay }
```
