---
description: "Share a local telo run publicly with telo run --share: every network tcp port gets an HTTPS address through a control plane, the app's Telo.PublicUrl needs are answered from it, choosing the control plane, signing in, names, takeover, watch, shares list and delete, and what a visitor sees when the run is away."
---

# Sharing a local run

An application run with `telo run` is reachable only from the machine running
it. `telo run --share` makes every `tcp` port of the root Application reachable
publicly through a **control plane**, and answers the application's `Telo.PublicUrl`
needs with the addresses it got, so the links, redirects and OAuth callbacks the
app builds point at an address a visitor can open — with nothing to copy by hand.

```console
$ telo auth login https://cp.telo.run
$ telo run --share ./webhook-demo
Shared through https://cp.telo.run (share k3xqz2m7ahc4):
  http   8080      https://8080-k3xqz2m7ahc4.telorun.dev   site
  admin  9090      https://9090-k3xqz2m7ahc4.telorun.dev
  stats  8125/udp  not shared: udp
```

Everything `telo run --share` prints goes to stderr. Anyone who has an address
can open it, so share a run only while you are watching it.

## What the application needs

Nothing in its manifest. The app below has two HTTP ports, a `Telo.PublicUrl`
need and one `udp` port; `--share` shares the first two and lists the third as
not shared:

```yaml
kind: Telo.Application
metadata: { name: WebhookDemo }
ports:
  http: { env: PORT, protocol: http, default: 8080 }
  admin: { env: ADMIN_PORT, protocol: http, default: 9090 }
  stats: { env: STATS_PORT, protocol: dns, transport: udp, default: 8125 }
needs:
  site: { kind: Telo.PublicUrl, parameters: { port: http } }
```

- Every `network` `tcp` port gets its own `<port>-<id>` address, and every address the
  control plane's templates derive for a `Telo.PublicUrl` is added.
- A port declared `exposure: local` is never shared.
- A port of protocol `telo.run/provisioner+http` is never shared: the provisioner protocol has no credentials.
- A `Telo.PublicUrl` whose `TELO_NEED_…__URL` you set keeps that value and is
  listed as `not shared: set by TELO_NEED_SITE__URL`: whoever sets it is its host.
- A `Telo.PublicHostPattern` need, or a `customDomains` one, still comes from
  the environment, as for any partial host.
- A `Telo.OpenUrl` page on a shared port — an `http` address such as a server's
  `status.localUrl` — opens in your browser at the share's address, path, query
  and fragment kept, and a page on one of the share's own addresses opens as
  written; both once the share is first connected. Any other address, one with
  credentials included, opens as the app asked.
- A port that does not speak HTTP answers visitors `502`.
- An application declaring `Telo.DesktopHost`, no `tcp` port that can be shared, or a public address need on a port of protocol `telo.run/provisioner+http`, cannot be shared.

## The control plane and signing in

Sharing is a service of a **control plane**, the same kind of host `telo deploy`
deploys to. telo finds the one to use in this order:

1. `--share-control-plane <address>` on `telo run` (legal only beside `--share`),
   or `--control-plane <address>` on `telo shares list` and `telo shares delete`;
2. else the `TELO_SHARE_CONTROL_PLANE` environment variable;
3. else the only control plane this machine holds an **account** sign-in to,
   made with `telo auth login <address>` (a deploy token, or `TELO_DEPLOY_TOKEN`,
   is no account and does not count), leaving out a control plane on this
   computer (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`);
4. else `https://cp.telo.run`, the public control plane for trying Telo: what it
   serves lives briefly, and keeping an app up is Telo Cloud's job.

When more than one control plane qualifies at step 3 and nothing names one,
nothing is sent and the command stops with `ERR_SHARE_CONTROL_PLANE_AMBIGUOUS`,
listing the addresses; name one with the flag or `TELO_SHARE_CONTROL_PLANE`.

telo asks the control plane what it is exactly as `telo deploy` does: its
discovery document, with a pinned authority when `TELO_DEPLOY_CA_SHA256` names
one, and no redirect followed. A control plane that serves no runner protocol, or
offers no shares, refuses the run with `ERR_SHARE_CONTROL_PLANE_UNSUPPORTED`
before it is asked for anything. Before any sign-in is sent to it, telo also
checks that the control plane is the one named: its discovery and its runner
protocol must name the address you gave, the issuer its discovery signs in with
must be one it accepts, and it must accept ES256 proofs. One that disagrees is
refused with `ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED`, naming what differs, and no
token is requested.

### Signing in

Sharing needs an account sign-in to the control plane, whose browser sign-in
`telo auth login <address>` runs:

```console
$ telo auth login https://cp.telo.run
```

It opens your browser on the control plane's sign-in page and waits for you to
approve; over SSH, where no display or `BROWSER` is found (Linux), when the
browser cannot be opened, or with `--device-code`, it prints a short code and the
address to enter it at instead. The sign-in is kept in `deploy-credentials.json`
in telo's per-user state directory (`~/.local/share/telo`,
`~/Library/Application Support/telo`, `%LOCALAPPDATA%\telo`), readable by you
alone, and refreshed as it is used; a `telo auth login` in another terminal
reaches a share that is already running without a restart. A sign-in that
`telo auth login` (with no address) made to Telo Cloud is used instead when it
covers that control plane.

`telo auth status` lists each control plane signed in to, confirmed with it;
`telo auth logout <address>` forgets one on this machine. See
[Environment variables](../reference/environment-variables.md) for the variables that
choose where a sign-in goes.

At a terminal, `telo run --share` and `telo shares` offer to sign in when no
sign-in covers the control plane, before anything is created:

```console
$ telo run --share ./webhook-demo
Sign in to https://cp.telo.run now? [Y/n]
```

Enter runs that control plane's browser sign-in and the run goes on; a login that
fails reports what `telo auth login <address>` reports. Answering no, running
without a terminal, or `--no-input` refuses with `ERR_SHARE_SIGN_IN_REQUIRED`
(sharing through the address needs an account sign-in there) and the command to
run, `run: telo auth login <address>`. The offer is made only before the application starts: once it runs,
stdin is the application's.

## Names, and the same address tomorrow

A share stays the signed-in user's until it is deleted or, while not connected,
until the control plane's retention period has passed. Its **name** decides which share
a run takes:

- `telo run --share ./app` names the share with a UUID minted once per real
  manifest path and kept in `share-names.json` in telo's per-user state
  directory. Running the same app again gets the same addresses; a copy in
  another directory gets its own, with its own cookies. No path of yours goes to
  the control plane.
- `telo run --share=demo ./app` names it `demo`: the same share on every machine
  signed in as the same user.

## Takeover, and a share that goes away

A second run of the same share takes it over, and the first run ends:

```console
error ERR_SHARE_LOST: share k3xqz2m7ahc4 was taken over by another run
```

Deleting a share (`telo shares delete`) ends the run holding it the same way,
naming that it was deleted. Both exit with status 1.

While the tunnel is away — your network dropped, the sign-in expired, you
already have as many shares connected as the control plane allows, or it is at
capacity — the app keeps running, visitors get `503` with `Retry-After`, and
`telo run` warns once per reason and reconnects, saying `Share <id> reconnected.`
when it does. An expired sign-in names the `telo auth login` to run; the run is
never stopped to ask.

## Under `--watch`

The tunnel belongs to the run, so it survives every reload. A port added to the
manifest is announced without reconnecting:

```console
Reloaded: now also sharing
  metrics  9100    https://9100-k3xqz2m7ahc4.telorun.dev
```

## Your shares

```console
$ telo shares list
ID            NAME                                  APPLICATION  CONNECTED  LAST ACTIVE
p7d2wqe4r6tb  demo                                  WebhookDemo  yes        2026-11-13T10:42:07Z
k3xqz2m7ahc4  6f1c2a9e-4b7d-4e0a-9c3f-2d8e5b1a7c40  WebhookDemo  no         2026-11-13T10:41:15Z

$ telo shares delete k3xqz2m7ahc4
Deleted share k3xqz2m7ahc4
```

Both take `--control-plane <address>`. `-o json` writes `{ ok, shares }` and `{ ok, deleted }`
on stdout; a refusal is on stderr and `ok` is false.

## Refusals

| Code | When |
|---|---|
| `ERR_SHARE_SIGN_IN_REQUIRED` | No account sign-in covers the control plane; the hint is `run: telo auth login <address>`. |
| `ERR_SHARE_CONTROL_PLANE_AMBIGUOUS` | The machine is signed in to more than one control plane and nothing names one. |
| `ERR_SHARE_CONTROL_PLANE_UNSUPPORTED` | The control plane serves no runner protocol, offers no shares, or speaks no tunnel generation this telo offers. |
| `ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED` | The host is no control plane this telo recognizes, or its discovery and runner identity disagree with the address, its issuer or ES256; nothing was sent to it. |
| `ERR_SIGN_IN_FAILED` | A login did not complete: denied, expired, timed out, cancelled or the issuer could not be reached. |
| `ERR_SHARE_APP_UNSUPPORTED` | The root declares no `tcp` port that can be shared, a public address need on a port of protocol `telo.run/provisioner+http`, or `Telo.DesktopHost`. |
| `ERR_SHARE_HOST_VALUE_CONFLICT` | `TELO_HOST_PUBLIC_URL_TEMPLATE` or `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE` is set: `--share` is the host of the run's public addresses. |
| `ERR_SHARE_LOST` | The share was deleted or taken over while the run was going. |

`--share-runner`, `--runner` and `TELO_RUNNER_URL`, which named a runner, were
removed: each is refused as a usage error (exit 2) that names its replacement.
The control plane's own refusals — `too_many_shares` when you keep as many shares
as it allows, `not_found` for a share that is not yours — are printed with its
words.

See [Providing needs](./providing-needs.md#sharing-a-local-run) for how the
share acts as the host of a run's addresses.
