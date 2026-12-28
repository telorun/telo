---
sidebar_label: Security & supply chain
slug: /deploy/security
description: What a Telo module can reach on your host, how import pins and layer digests are verified end to end, how secrets are handled, and how to lock down egress.
---

# Security & supply chain

A Telo application is mostly other people's code: every `kind:` you write is
implemented by a controller that came from a module you imported. This page is
the honest account of what that means — what is verified, what is isolated,
what is not, and what you can turn on.

## The trust model, stated plainly

**Controllers are not sandboxed.** A module's controller runs in the same
process as the kernel, with the full privileges of the user running `telo`. It
can open sockets, read and write files, and spawn processes, whether or not the
kind it implements suggests any of that. There is no capability gate on a
controller today.

The consequence is the rule that should drive your review process:

> Importing a module is equivalent to adding a dependency you execute — treat a
> new import with the same scrutiny as a new `npm install` in a service that
> holds production credentials.

What Telo does give you is a **strong integrity story** — you can guarantee that
the bytes you audited are the bytes that run — plus a small number of runtime
guardrails described below. A default-deny capability sandbox (`grants:` on an
import) is specified but **not implemented**; do not design around it yet.

## Integrity: from the pin to the bytes

Every hop from your manifest to executed code is content-addressed, and each
link verifies the next.

**1. The import pin.** A remote import may carry a `#sha256-…` fragment:

```yaml
imports:
  Http: oci://ghcr.io/telorun/http-server@0.22.0#sha256-1xIdKfDZ_KTlJuI57v2ADUT45nUsVAfk1nQA_kZYvFY
```

The fetched bytes are hashed and compared against the fragment **before the
manifest is parsed or cached**. A mismatch is terminal — never downgraded to a
cache miss, never retried against another source. The fragment is authoritative
across every transport, so the same pin protects an OCI ref and a plain HTTPS
URL alike. A module read from a plain HTTPS URL has no layer index, so the files it claims (`!include-*`, `!module-path`, `ctx.resolveModuleFile`) are fetched from beside its `telo.yaml` unverified — the pin covers the manifest only.

`telo upgrade` maintains these pins for you: an upgraded import is rewritten
with the new version **and** the new version's hash, and an import already at
the latest version that carries no hash is pinned in place. Fetching the hash
is best-effort — when it fails the version is still rewritten and the import is
reported as `left unpinned`, so a pin never silently describes a different
version than the ref beside it.

**2. The layer index.** A published module is an artifact of several layers —
the manifest, one controller layer per platform, assets, and everything else.
The pinned `telo.yaml` carries a `layers:` index naming, per layer, both its OCI
blob digest and a framing-independent content digest. That is what extends the
chain past the manifest:

```
import pin → telo.yaml → layer blob digest → layer contents
```

A layer whose contents do not hash to its recorded `integrity` fails with
`ERR_MODULE_LAYER_INTEGRITY` at materialization. Layers are addressed through
this index rather than through the registry's layer list, so a republish that
reorders or re-tags layers cannot substitute one.

**3. Immutability of the ref itself.** A **mutable OCI tag** (`@latest`) is
exactly what it sounds like: `check` revalidates it with a `HEAD` against the
digest its entry in `.telo/cache/manifests/index/` names and, when the tag has
moved, reads the copy under the new digest. Pin exact versions — plus the `#sha256-` fragment — for anything you
deploy.

**4. Publishing.** `telo publish` refuses to push changed bytes at an unchanged
`metadata.version`, comparing each layer's digest against what is already
published. A module version cannot quietly acquire new contents.

## Reproducible, offline deployment

`telo install` resolves the whole import graph and every controller into the
`.telo/cache/` cache root — beside the manifest, or beside `telo-workspace.yaml` in a
monorepo (see [where the cache lands](./docker.md#where-the-cache-lands)).
Run it in your build stage, ship that directory with the manifest, and the
production process performs **zero network I/O at boot** — so
a compromised or unavailable registry cannot affect a running deployment, and
what you audited in CI is byte-for-byte what starts in production.

Add `--platform os/arch[/libc]` when the build machine differs from the target,
so the right controller layers are baked in. A layer built for one runtime ABI is
baked in only when you name that ABI with `--abi <family>-<version>` (`--abi
node-137` for Node 24); without it, install skips such layers and lists each one.

## Egress control

Module refs are attacker-suppliable once you accept modules from a public index,
so the fetch path can be restricted:

```bash
TELO_EGRESS=public-only telo install ./manifest.yaml
```

With `public-only`, Telo judges the address each module fetch connects to, and
refuses it when it is private, loopback or link-local. Every redirect hop is
judged the same way, and a name that resolves to such an address is refused
like the address itself.

- It covers **module resolution** only: manifests, layers, registry calls and the files a module's `sources:` name.
- It ignores `HTTP_PROXY` and `HTTPS_PROXY`. With the guard on, connections are
  direct, so a proxy cannot be used to reach what the guard refuses.
- It does **not bind controllers**. A running controller opens sockets as it
  likes. What an app connects to is set on its clients, below.

Two things cannot be known from the address alone. A network-specific NAT64
prefix looks like a public address, and so does the host's own public address.
Telo cannot tell either from the rest of the internet, so a network-level
policy (Kubernetes `NetworkPolicy`, a firewall) is still the outer boundary.

## What a running app connects to

A URL from a user, a model or a scraped page can name anything the app can
reach: a cloud metadata endpoint, `localhost`, a database on a private network.
A client that fetches such URLs lists the destinations it may connect to:

```yaml
kind: Http.Client
metadata: { name: reader }
egress: [public]
```

`egress: [public]` goes on the `Http.Client` that takes URLs from users, models
or scraped pages, and on the `Pw.Host` of a browser that opens them. The check
runs when the connection opens, on the address actually dialled, and again on
every redirect. A name that resolves to a private address is refused, however
harmless it looks.

- With a proxy, the proxy enforces. Telo cannot see where the proxy sends the
  request, so configure the proxy to refuse private addresses.
- A client with no `egress` connects anywhere. Set it on each client that
  handles untrusted URLs; there is no application-wide switch.
- Still block private ranges at the network. `egress` is a second line, and it
  guards only the clients that list it.
- A credential goes only to its client's own origins (`baseUrl` and
  `credentialOrigins`). A redirect to another origin is sent without it.

[Handling untrusted input](../guides/untrusted-input.md) shows the whole picture for
an app that takes text or URLs from strangers.

## Secrets

Secrets are declared on the `Telo.Application` and bound from host environment
variables:

```yaml
secrets:
  databaseUrl:
    env: DATABASE_URL
    type: string
```

Three properties follow:

- **They are typed and validated at load.** A missing required secret fails the
  whole load with `ERR_MANIFEST_VALIDATION_FAILED` before any controller
  initializes — not at the first request that needed it.
- **They are redacted in logs automatically.** Every value bound to `secrets:`
  is redacted with no configuration. Additional paths (an `authorization`
  header, a nested token) are named explicitly under `logging.redact.paths`,
  and bad paths are caught by `telo check`. See [Logging](../guides/logging.md).
- **They are not readable from the ambient environment.** Once a name is
  declared, the kernel replaces `process.env` with a guardrail proxy under
  which that key reads back `undefined`, with a warning. A controller cannot
  bypass a declared binding by reading the raw environment. This is a
  **guardrail against accidental bypass, not isolation** — it constrains
  well-behaved code, and undeclared variables pass through untouched.

Child modules never see the host environment: only the root Application binds
env vars, and it forwards values explicitly into imports. A library cannot
declare an `env:` key at all (`LIBRARY_ENV_KEY_REJECTED`).

Telo does not integrate with a secrets manager directly. Inject values the way
your platform already does — a Kubernetes `Secret` mounted as env vars, an ECS
task-definition secret, systemd `EnvironmentFile`, or a wrapper that fetches
from Vault and `exec`s `telo`.

## Reviewing a module before you import it

1. **Read its manifest** — `telo module manifest <ref>`, or the module's page on
   [hub.telo.run](https://hub.telo.run). The `Telo.Definition` docs are the
   complete public surface, and `controllers:` names exactly what will be
   executed.
2. **Check where the controller comes from.** `pkg:telo/local/js` means it ships
   inside the module's own artifact, covered by the layer digests above.
   `pkg:npm/...` means an npm package is fetched at install time — a second
   supply chain, with its own transitive dependencies.
3. **Pin it** — exact version plus `#sha256-`.
4. **Re-run `telo check` in CI.** It resolves imports and verifies pins, so a
   moved dependency fails the build rather than the deploy.

## What is not there yet

Stated explicitly so nothing is designed around a promise:

- **No controller sandbox / capability grants.** The `grants:` spec is a draft.
- **No artifact signing or provenance attestation.** Integrity is verified
  against a hash *you* pinned; there is no publisher signature to verify it
  against. This covers the published `telorun/*` images too: Telo's
  publishing workflows contain no signing, provenance or SBOM step, so pin an
  image by digest and verify what you pull by your own policy.
- **No SBOM generation.**
- **No vulnerability scanning of module dependencies.**

Scan the container image you build and pin your imports; those are the controls
that exist today.

## Hardening checklist

1. **Pin the base image by digest**: `FROM telorun/node:<exact-ver>-slim@sha256:<digest>` — a tag, even an exact one, can be re-pushed.
2. **Pin every module import** with its version and `#sha256-` fragment ([above](#integrity-from-the-pin-to-the-bytes)); `telo upgrade` maintains them.
3. **Gate CI on `telo check`** run with the same CLI version as the image ([Upgrades & version skew](./upgrades.md#the-habit-upgrade-and-check-inside-the-target-image)); it resolves imports and verifies pins.
4. **Prove nothing is fetched at run time**: run the built image with `docker run --network none` and the real environment. A pre-warmed cache boots; a missing controller or manifest fails the step.
5. **Refuse private-network module fetches** in the build with `TELO_EGRESS=public-only` ([Egress control](#egress-control)).
6. **Set `egress: [public]`** on every `Http.Client` and `Pw.Host` that takes URLs from users, models or scraped pages ([What a running app connects to](#what-a-running-app-connects-to)), and block private ranges at the network too.
7. **Protect open paid endpoints.** A public route that reaches a paid model needs `authentication:` or a `RateLimit.Guard`, and limits on tokens ([Handling untrusted input](../guides/untrusted-input.md)).
8. **Never give a secret a default.** A secret with no `default:` fails the load when it is missing, instead of running with a value anyone can read.
9. **Run unprivileged on a read-only filesystem** with dropped capabilities ([Running unprivileged](./production.md#running-unprivileged)).
10. **Scan the final image** with your scanner; Telo does not scan module dependencies.

## Licence for self-hosting

Self-hosting Telo to run your own products is permitted; offering Telo itself as a managed service is not without a commercial licence. The terms are in the [Deploy overview](./overview.md#licensing-for-self-hosting).

## See also

- [Running in production](./production.md) — lifecycle, signals, unprivileged runs, state.
- [Handling untrusted input](../guides/untrusted-input.md) — signed webhooks, paid routes, outbound addresses, prompt injection.
- [Environment variables](../reference/environment-variables.md) — every variable the runtime reads.
- [Docker image](./docker.md) — cache warming and image variants.
- [Module system](../../kernel/docs/modules.md) — refs, transports, and how
  publisher namespaces work.
