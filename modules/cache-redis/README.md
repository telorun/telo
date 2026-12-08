# Cache Redis

`CacheRedis.Store` — a Redis-backed implementation of the [`Cache.Store`](https://hub.telo.run/module/oci/ghcr.io/telorun/cache/) abstract, for caching and rate-limit counters shared across instances. The operations (`Lookup`, `Entry`, `View`) are re-exported, so an application imports this module alone and writes `CacheRedis.Entry`.

## Why use this

- **Shared** — multiple app instances see the same cache and the same rate-limit counters.
- **Freshness-aware** — stores a JSON envelope with the fresh/stale windows and a Redis TTL; classifies `fresh` / `stale` / `miss` on read like the memory backend.
- **Degrades, observably** — when Redis is unreachable it falls back to an optional `fallback` store (e.g. `CacheMemory.Store`), emits a `cache.degraded` event, and recovers (`cache.recovered`) on the next successful op. With no `fallback`, the error is surfaced — never swallowed.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `CacheRedis.Store` | Provider | Redis cache store; satisfies `Cache.Store`. |

## Fields

| Field | Required | Description |
| --- | --- | --- |
| `url` | yes | Redis URL (`redis://…`, `rediss://…`). |
| `fallback` | no | A `Cache.Store` served while Redis is down (degraded mode). |
| `connectTimeout` | no | Wait before degrading (a duration, default `2s`). |
| `keyPrefix` | no | Prefix applied to every key (namespacing a shared Redis). |

## Example

```yaml
imports:
  CacheMemory: oci://ghcr.io/telorun/cache-memory@0.5.0
  CacheRedis: oci://ghcr.io/telorun/cache-redis@0.5.0
---
kind: CacheMemory.Store
metadata: { name: Local }       # in-process fallback
---
kind: CacheRedis.Store
metadata: { name: Store }
url: !cel "secrets.redisUrl"
fallback: !ref Local
```

Pulling Redis down logs a `cache.degraded` event and serves from `Local` until Redis returns.
