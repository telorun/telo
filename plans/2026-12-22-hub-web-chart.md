---
status: draft
priority: medium
depends-on: []
packages: [apps/hub, apps/hub-web, scripts, .github]
refinement: not-started
---

# Helm chart for the hub web, carried by the hub chart

## Problem

The hub site (`apps/hub-web`, the image `telorun/hub-web`) has no chart. The only hub chart, `oci://ghcr.io/telorun/charts/hub`, deploys the API alone and says so in its description. An operator who wants the site on Kubernetes writes the Deployment, Service, probes, security context and route by hand, and wires three origins that must agree with the hub's own address and host.

- **A hub-web deployment cannot be installed from a chart.** `HUB_API_ORIGIN`, `HUB_BROWSER_API_ORIGIN` and `SITE_ORIGIN` are plain environment variables, and a wrong one fails late. A missing `HUB_API_ORIGIN` stops the process at boot; a wrong `SITE_ORIGIN` ships wrong canonicals and a wrong sitemap; a browser origin left at the in-cluster address breaks search and registration in every reader's browser.
- **The hub chart cannot install the whole hub.** An operator of `hub.telo.run` runs two things (the API on one host, the site on another) from two sources, and nothing keeps their versions or addresses together.
- **A stale site goes unnoticed.** The site reads fields the hub serves. A site image left behind a hub upgrade renders module pages that throw (a kind's `capability` became `role`, and the older site failed on every module page). Shipping the site with the hub chart means one `helm upgrade` moves both.

## Constraints

None.

## Surface

**Added**

- Chart `hub-web` at `apps/hub-web/chart`, published as `oci://ghcr.io/telorun/charts/hub-web`; its version and `appVersion` are the `apps/hub-web` unit's, so it deploys `telorun/hub-web` at that version.
- Hub chart dependency `hub-web` under the alias `web`, from `file://../../hub-web/chart`, enabled by `web.enabled` (default `true`).
- Hub chart values `web.enabled` and `web.hubApiOrigin` (set to `http://telo-hub:8040`); every other `web.*` key is a hub-web chart value.
- hub-web chart values `hubApiOrigin`, `hubBrowserApiOrigin`, `siteOrigin`, `oidc.issuer`, `oidc.clientId`, `plausibleScriptUrl`, `replicas` (default 2), `image.repository` / `image.tag` / `image.digest` / `image.pullPolicy`, `imagePullSecrets`, `resources`, `podAnnotations`, `nodeSelector`, `tolerations`, `extraEnv`, `ingress.enabled` / `className` / `annotations` / `host` / `tlsSecretName`, `httpRoute.enabled` / `hostnames` / `parentRefs`.
- Kubernetes objects `telo-hub-web`: a Deployment, a Service on port 8050, a PodDisruptionBudget (only when `replicas` is above 1), and an Ingress or an HTTPRoute when enabled.
- `values.schema.json` in both charts: closed (`additionalProperties: false`, `global` admitted), refusing an unknown key at install.
- Install refusals, each naming the key to set: hub-web `hubApiOrigin` empty; no route and no `siteOrigin`; both routes enabled with different first hosts and no `siteOrigin`; `oidc.issuer` without `oidc.clientId` or the reverse; a route enabled without its host(s) or, for `httpRoute`, `parentRefs`; an origin that is not `scheme://host[:port]`. Hub chart: `web.hubBrowserApiOrigin` empty while `web.enabled`; the web's host equal to the hub's host.
- Release unit: `apps/hub-web` gains a `helm: chart` anchor in `telo-workspace.yaml`.

**Changed**

- Hub chart description: no longer "deploys the hub alone"; says it can carry the site.
- Hub chart `replicas` / `replicaCount`: still refused, now by the closed schema admitting them so the explanatory message is the one shown.
- Hub chart Service port: fixed at 8040.
- `.github/workflows/publish-docker.yml` `charts` job waits for the `hub-web` image job.
- `scripts/chart-e2e.mjs` and its `render` step in `test.yml` cover the hub and hub-web charts.
- `.github/workflows/e2e.yml` `charts` job reaches `apps/hub-web/**` and `apps/hub/chart/**`, and installs the hub-web chart standalone.
- `RELEASING.md` names the hub-web chart among the published charts.

**Removed**

- Hub chart value `service.port`: the in-cluster address the embedded site reads is fixed, so a configurable port could silently break it. A value set today is refused by the closed schema.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** One more chart and one more `file://` dependency edge, the pattern the control plane already runs for the agent; CI gains two render cases and one install case.

## Solution

**The hub-web chart** is a stateless site: a Deployment of `telorun/hub-web` (image tag defaults to the chart's `appVersion`, or a digest), a ClusterIP Service on 8050, readiness and liveness on `GET /health`, which never reads the hub, so a hub outage does not restart the site. It runs as the image's `node` user (uid 1000) with a read-only root filesystem and an `emptyDir` on `/tmp`, no capabilities and no service account token. Two replicas with a PodDisruptionBudget (`maxUnavailable: 1`) by default; the site keeps no state replicas must agree on. It has no Secret: nothing the site reads is a credential (the OIDC client is public).

**Origins.** Each is a value of the chart that uses it, named after the app's variable. `hubApiOrigin` is required. `hubBrowserApiOrigin` is optional and left empty falls back to `hubApiOrigin` inside the app. `siteOrigin`, left empty, is `https://<ingress.host>` or `https://<first httpRoute hostname>`. The route is the chart's own (`ingress`, `httpRoute`, the shape the hub and Studio charts already use), on the site's own host. The hub chart sets only static defaults: `web.hubApiOrigin: http://telo-hub:8040`, which is why its Service port becomes fixed. Helm gives a subchart only its own values and `global`, so the hub chart cannot hand it the hub's public host; it refuses an empty `web.hubBrowserApiOrigin` and the message suggests `https://<the hub's own host>`.

**Embedded in the hub chart**, the site is on by default:

- An operator who wants the full hub sets the three web settings once: a route host under `web.ingress` or `web.httpRoute`, and `web.hubBrowserApiOrigin`. `siteOrigin` and `hubApiOrigin` are filled in.
- An operator who wants the API alone sets `web.enabled: false`; no `telo-hub-web` object renders.
- An operator who wants the site alone installs `oci://ghcr.io/telorun/charts/hub-web` and sets `hubApiOrigin` and a route.

**Release.** `apps/hub-web` becomes a unit with a chart: its own version and changelog, no group with the hub. The hub chart's dependency version is rewritten by `telo release apply` to hub-web's chart version, so a change to the hub-web chart alone releases a new hub chart, whose `appVersion` stays the hub image tag; a hub release never moves hub-web. The published hub chart vendors the web chart (`publish-charts.mjs` already packages `file://` dependencies). The hub-web image of every version a chart names is pushed, candidates included, so a candidate chart never names a tag the registry lacks. Fragments: `apps/hub-web` gets an `Added` for the chart; `apps/hub` gets an `Added` stating that the chart now carries the site by default, that an install must set the web settings or `web.enabled: false`, and that `service.port` is gone.

**Docs.** `apps/hub/README.md` "Deploy on Kubernetes" documents `web.*` and the two ways out of the install refusal; `apps/hub-web/README.md` gains a chart section (values, what is derived, what is refused); `RELEASING.md` names the chart.

## Decisions

- **Separate units, no group, no `payload:`.** The hub-web image already ships and versions on its own and its README promises independent deploys; a group would publish a hub-web version on every hub release with no change in it. The import edge and the vendored layer already digest the web chart, so a `payload:` entry would declare it twice.
- **`web` alias, `web.enabled`, default on.** Helm's `<alias>.enabled` condition is the converged spelling; the site is how people reach the hub; `hubWeb` repeats the parent's name and `site` collides with `SITE_ORIGIN`.
- **Each chart owns its route; the parent renders none.** The hub-web chart is also installed alone and would otherwise have no route. The hub already routes `/` on its host, so the site needs a host of its own, and the parent refuses the two being equal.
- **Origins are per-chart values, not `global`, and not a parent-rendered ConfigMap.** `global` would put the hub's host into a key standalone users of both charts must write; a ConfigMap rendered by the parent cannot carry a checksum onto the subchart's pods, so a host change would leave the site on its old origin until a manual restart.
- **`hubApiOrigin` is required in the web chart and defaulted by the hub chart.** The web chart is released apart and must not hold a guess about another chart's Service; the hub chart owns that address.
- **`service.port` is removed from the hub chart.** The embedded default only holds while the port cannot move, and nothing could refuse a changed one without string-matching the default.
- **Two replicas and a PodDisruptionBudget by default.** The site is stateless; this survives node drains with no extra settings. An autoscaler needs a metrics server for no measured load.
- **Closed `values.schema.json` in both charts, plus cross-key refusals in `validate-values`.** Helm ignores unknown keys, so a misspelled `wbe.enabled: false` would keep the site on; the schema refuses shape and unknown keys, `validate-values` refuses combinations.
- **Verification:** `scripts/chart-e2e.mjs render` (lint, strict render, the cases below, value coverage) on every PR, plus one install of the hub-web chart standalone on kind. The hub chart is not installed on kind: its pod needs PostgreSQL, a bucket and an embedder, which the hub's own e2e suite already covers. A render-only check would pass a broken pod spec or a server that writes outside `/tmp`.

Verify:

- Hub chart with defaults plus a web route and `web.hubBrowserApiOrigin` renders `telo-hub-web` with `HUB_API_ORIGIN=http://telo-hub:8040` and `SITE_ORIGIN=https://<web host>`; with `web.enabled=false` it renders no `telo-hub-web` object.
- Each refusal under Surface fails the render with the key named; an unknown key and `replicas` on the hub chart are refused.
- No render contains a `Secret` or `secretKeyRef`; the PodDisruptionBudget appears only above one replica.
- The kind install brings the hub-web pod Ready as uid 1000 on a read-only root, and `/health` answers 200 through the ingress.
- `telo release status` on a change touching only `apps/hub-web/chart` plans both `apps/hub-web` and `apps/hub`; on a hub-only change it plans `apps/hub` alone.
- A published hub chart's `web` dependency version equals hub-web's version at the same commit.

## Complete example after the change

Install the whole hub, site included:

```sh
helm install hub oci://ghcr.io/telorun/charts/hub \
  --set database.existingSecret.name=hub-db \
  --set bucket.name=telo-manifests \
  --set bucket.endpoint=https://<account>.r2.cloudflarestorage.com \
  --set bucket.existingSecret.name=hub-bucket \
  --set embedder.baseUrl=http://embedder/v1 \
  --set ingress.enabled=true --set ingress.host=telo.example.com \
  --set web.ingress.enabled=true --set web.ingress.host=hub.example.com \
  --set web.hubBrowserApiOrigin=https://telo.example.com
```

The API alone: add `--set web.enabled=false` and drop the three `web.*` settings. The site alone, against an existing hub:

```sh
helm install hub-web oci://ghcr.io/telorun/charts/hub-web \
  --set hubApiOrigin=http://telo-hub.hub.svc:8040 \
  --set hubBrowserApiOrigin=https://telo.example.com \
  --set ingress.enabled=true --set ingress.host=hub.example.com
```
