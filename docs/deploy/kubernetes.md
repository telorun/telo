---
sidebar_label: Kubernetes
slug: /deploy/kubernetes
description: Run a Telo deploy target inside a Kubernetes cluster — requirements, the namespaces it makes and the rights it holds in them, what each application runs as and is confined by, how objects are kept without rewriting them, the closure store and how versions are prepared, routing through Ingress or Gateway API, certificates, how the agent updates itself and the checks.
---

# Kubernetes

A Kubernetes cluster becomes a deploy target with the **kubernetes** driver. The agent
runs in a pod of that cluster, holds the cluster rights alone, and makes each deployed
environment a namespace of its own. It drives the cluster it runs in and no other: no
cluster credential ever leaves it.

## Requirements

- Kubernetes 1.30 or newer, with Linux nodes.
- A network that enforces NetworkPolicy (Calico, Cilium, or a cloud's policy-enforcing
  CNI). Nothing is scheduled on a cluster whose network does not: the agent runs
  `cluster_network_policy` as it starts, and again five minutes after each time it failed.
  Until it passed, no environment is applied and no version is prepared, and a rollout
  meanwhile fails with `apply_failed`, naming why.
- An Ingress controller, or Gateway API with a Gateway routes may attach to, for
  anything with a public address.
- A StorageClass for the closure store, `ReadWriteMany` where applications run on
  more than one node.

## Installing it

`telo deploy targets enroll` prints the line for a cluster beside the others, with the
enrollment token it shows once:

```sh
kubectl create namespace telo-agent && kubectl -n telo-agent create secret generic telo-agent-enrollment --from-file=token=/dev/stdin && helm install telo-agent oci://ghcr.io/telorun/charts/telo-agent --version <version> --namespace telo-agent --set enrollment.existingSecret=telo-agent-enrollment
```

The `kubectl` commands make the namespace and the Secret holding the token (it reads the
token from standard input); the chart's `enrollment.token` makes that Secret itself, at the
price of the token sitting in the release's values. Install into a namespace of your own
that is none of the agent's (see [the namespaces](#the-namespaces-it-makes)): the chart
refuses a release namespace the agent makes namespaces under. `helm uninstall` removes the
agent and leaves the applications running; installing again with the same Secret brings
back the same target.

The Helm release name stays the same for the life of the install, `helm upgrade` and
installing again included: every namespace the agent made binds `<helm release>-namespace`,
and the role a RoleBinding binds never changes. An agent installed under another name
refuses to start, naming the role its namespaces bind.

The release name is also the install's identity: the chart writes it as `kubernetes.install`,
and the agent labels every namespace it makes, and the chart its pod,
`deploy.telo.run/install: <helm release>`. A namespace is an install's by that label, never by its name, so two
installs in one cluster (a staging and a production target) cannot take, relabel or delete
each other's namespaces even when their `namespacePrefix` values overlap (`acme` and
`acme-app`) or are equal. Give each install a prefix no other's names begin with: an
agent that finds a namespace with its own naming that carries another install's label (or none)
refuses it, saying so and naming the namespace, the other install and `namespacePrefix`. It
does not open for `<prefix>-state`, fails the rollout `apply_failed` for an environment's
namespace, fails each volume `storage_unavailable` for an environment that runs nothing but
keeps volumes, and fails the session for a session's.

Everything else is a value, so a configuration is a file:

```yaml
# values.yaml: a cluster with Gateway API and one Gateway for routes to attach to
enrollment: { existingSecret: telo-agent-enrollment }
namespacePrefix: telo
instances: { architecture: amd64, nodeSelector: { pool: apps }, tolerations: [{ key: dedicated, value: apps, effect: NoSchedule }], runtimeClassName: gvisor }
routing: { mode: auto }
gateway: { name: public, namespace: gateway-system, dataPlaneNamespaces: [gateway-system] }
certificates: { dns01Issuer: letsencrypt-dns, internalIssuer: telo-internal-ca }
storage: { storageClass: standard-rwo }
closures: { storageClass: standard-rwx, size: 50Gi, accessMode: ReadWriteMany }
network: { egressExcept: [10.0.0.0/8, 169.254.169.254/32] }
limits: { memoryMiB: 65536, instance: { cpuMillicores: 2000 }, preparation: { timeoutSeconds: 900, memoryMiB: 1536, cpuMillicores: 2000 }, grants: [prepare] }
sessions: { user: { uid: 1000, gid: 1000 }, resources: { memoryMiB: 2048, cpuMillicores: 1000 }, containers: { max: 4 } }
```

```yaml
# values.yaml: a cluster with an IngressClass and a certificate held outside Telo
enrollment: { existingSecret: telo-agent-enrollment }
namespacePrefix: telo
routing: { mode: auto, ingressClassName: nginx, ingressTlsSecret: telo-wildcard }
certificates: { external: true }
storage: { storageClass: gp3 }
closures: { storageClass: efs, size: 50Gi, accessMode: ReadWriteMany }
```

The chart refuses what contradicts itself, naming the values: neither or both of
`enrollment.token` and `enrollment.existingSecret`; `routing.mode: gateway` without
`gateway.name`; `routing.ingressTlsSecret` under a Gateway; an issuer beside
`certificates.external`; `gateway.create` without `gateway.name` and `gateway.className`;
and a value it has no name for, `imagePullSecrets` included (it is `image.pullSecrets`).

### Values

| Value | What it does |
| --- | --- |
| `image.repository`, `image.tag`, `image.digest`, `image.pullPolicy` | The agent's image: the chart's own version of it unless `tag` says otherwise, by digest where `digest` is set. |
| `image.pullSecrets` | Secrets of the release namespace that pull it; copied into every namespace that runs it. |
| `enrollment.token`, `enrollment.existingSecret`, `enrollment.existingSecretKey` | The token, or the Secret holding it (under `token` unless the key says otherwise; the name is rendered as a template). Exactly one of the first two. The agent waits while the Secret holds no token. |
| `namespacePrefix` | What every namespace the agent makes begins with (`telo`). |
| `instances.architecture`, `.nodeSelector`, `.tolerations`, `.runtimeClassName` | Where instances are scheduled, and the RuntimeClass they run under. |
| `runtimeImage.repository`, `runtimeImage.pullSecrets` | A mirror of the runtime images, pulled by digest, and what pulls from it. |
| `routing.mode`, `routing.ingressClassName`, `routing.ingressTlsSecret` | [Routing](#routing) on Ingress. |
| `gateway.name`, `.namespace`, `.dataPlaneNamespaces` | The Gateway routes attach to, and where its data plane runs. |
| `gateway.create`, `gateway.className` | Have the chart make that Gateway, with one HTTP listener admitting routes of every namespace, of that GatewayClass. The Gateway API's CRDs must be there. It has no HTTPS listener, so the target takes no [session](#sessions) on it. |
| `certificates.http01Issuer`, `.dns01Issuer`, `.internalIssuer`, `.external` | cert-manager ClusterIssuers, or certificates held outside Telo. |
| `storage.storageClass` | The StorageClass of volumes. |
| `closures.storageClass`, `.size`, `.accessMode` | The [closure store](#closures-and-preparations)'s claim. |
| `network.egressExcept` | CIDR ranges no instance reaches. |
| `limits` | The agent's `limits`: `memoryMiB`, `instance.cpuMillicores`, `preparation.{timeoutSeconds,memoryMiB,cpuMillicores}` and `grants`. |
| `sessions` | The agent's `sessions`: `user.{uid,gid}`, `resources.{memoryMiB,cpuMillicores}` and `containers.max`, and each [session](#sessions)'s claim: `storageClass` (the cluster's default class where it is left out) and `size` (`10Gi` where it is left out). |
| `resources`, `nodeSelector`, `tolerations` | The agent's own pod. |
| `controlPlane.upstream` | `http://<service>.<release namespace>.svc:<port>` of a control plane in this cluster whose own target this is (rendered as a template; `telo-control-plane` sets it). The agent reaches its control plane there, and routes the hosts the control plane says it is answered at to that Service. |
| `update` | `automatic` (default) or `manual`, the agent's `update`. |

`helm upgrade` with new values never takes the agent back to an older release: where the
agent has moved its own Deployment to a release newer than the chart's, the chart keeps
that image and release.

**With a GitOps controller** (Argo CD, Flux) owning the chart, set `update: manual`: the
agent then never changes its Deployment, which the controller would put back at its next
sync, and moves with the chart's version instead. Such an agent is reported as unsupported
once its control plane stops serving its release, until the chart is upgraded.

## The namespaces it makes

Every name begins with the prefix the agent is configured with (`telo` unless
`namespacePrefix` says otherwise):

| Namespace | What it holds |
| --- | --- |
| `telo-state` | The agent's records, as Secrets, and the Lease `agent`. It outlives the agent's own install. |
| `telo-closures` | The closure store, which keeps what each deployed version is made of, and the Jobs that prepare versions. It outlives the agent's own install. |
| `telo-app-<release>` | One deployed environment, the claims of its volumes, and the Job that copies one of them while it is copied. `<release>` is the label the environment was given once and for good. |
| `telo-session-<id>` | One editor session: the claim of its workspace and its pods (see [Sessions](#sessions)). |
| `telo-edge` | The proxy that answers forwards and the host another target is sent to (see [Forwards](#forwards)), while there is one of either, and the session router (see [Session hosts](#session-hosts)), while the target takes sessions or shares. |
| `telo-check-a`, `-b`, `-c` | The network check's pods, only while it runs. |

Every namespace the agent makes enforces the `restricted` Pod Security standard and
carries the label `deploy.telo.run/install` (the Helm release name, which says whose it
is) and `deploy.telo.run/machine`; everything in it carries `deploy.telo.run/machine` too. `telo-agent
teardown` removes every application's namespace, every session's with its claim, `telo-edge` and `telo-closures`. Without `--purge` it
keeps who the target is, the identity and the release keys, as records of `telo-state`,
and the volumes: an application's namespace that holds a volume's claim stays with its
claims alone, everything else of the agent's in it removed. With `--purge` the claims go
with their namespaces, `telo-state` goes too, last, and nothing labelled
`deploy.telo.run/machine` is left. The agent then waits to be removed: its own Deployment is its chart's, which it
has no right to delete, and `helm uninstall` finishes the job.

## The rights it holds

The agent holds rights inside a namespace only in the namespaces it makes and, for the routes of its control plane's hosts and its own Deployment, in its release namespace. The chart gives
its service account two ClusterRoles:

- `<helm release>-cluster`, bound across the cluster: making and removing namespaces and
  watching them, listing nodes and IngressClasses, reading the Gateway `gateway.name` names,
  and writing a RoleBinding — the one that binds the role below, and no other;
- `<helm release>-namespace`, which the chart never binds: what the agent does inside a
  namespace of its own (its objects, its pods, a preparation's or a copy's Job, its Lease).

Each namespace it makes is set up in order: made under `restricted`, then the RoleBinding
`agent` there, binding `<helm release>-namespace` to the agent's own service account, and
only then watched. `telo-state` is set up the same way before the agent takes its Lease.
Inside each namespace the agent watches only the kinds it keeps there; it watches nothing
namespaced across the cluster, and it watches its namespaces by the label
`deploy.telo.run/machine`. A refusal in one of its own namespaces makes it put its
RoleBinding there again.

Ownership is by label. The admission policy `<helm release>-confinement` keeps each of
the agent's rules inside its prefix's names and adds the label `deploy.telo.run/install`
holding this install's release name: a namespace is made only with it (and `restricted`),
changed only when the namespace carried it before and carries it after (a relabel cannot
take another's), deleted only when it carries it, and the RoleBinding `agent` is written
only in a namespace that carries it. A namespace without the label is refused like one of
another install; `deploy.telo.run/machine` decides none of it. `cluster_rights` proves
this with a dry run of `<prefix>-check-a` labelled with another install's value.

The routes the agent may write in its release namespace are confined too, since that
namespace is one you may share with other things: an Ingress or HTTPRoute there is named
`control-plane-…`, leads to the Service `controlPlane.upstream` names and to nothing else,
and names no TLS Secret but `routing.ingressTlsSecret` and the `tls-…` of its own
certificates; a dry run of an Ingress `x` there is refused by the policy. An Ingress the
agent writes anywhere carries only the annotations `deploy.telo.run/…`,
`cert-manager.io/cluster-issuer` and `nginx.ingress.kubernetes.io/backend-protocol`, so
none can configure the controller (a `configuration-snippet`). An annotation another
party wrote on an Ingress the agent keeps (a controller's own bookkeeping) is let through
while the agent's write leaves it as it was.

The relay's EndpointSlices are the agent's alone. The chart renders only the Service
`<helm release>-relay`; the agent holding the Lease creates `<helm release>-relay-ipv4` or
`-ipv6` in the release namespace, so a `helm upgrade` has nothing of them to conflict over.
The policy holds a slice the agent writes to those two names, labelled
`kubernetes.io/service-name: <helm release>-relay` and
`endpointslice.kubernetes.io/managed-by: telo-agent`, owned by that Service alone and
leading at most to one pod of the release namespace; a dry run of a slice labelled for
another Service is refused by it. `helm uninstall` removes the Service and Kubernetes
removes the slices with it.

Watches are streams of HTTP/2 connections to the API server, at most 200 to a
connection, so a cluster of a thousand environments holds a few dozen connections.

## What the agent's pod needs

- `TELO_AGENT_DRIVER=kubernetes`: the driver is offered in a pod of the cluster it drives,
  and nowhere else.
- Its configuration's `kubernetes` member (see [Configuration](#configuration)), with
  `install`, `relayService` and `namespaceRole` named: the agent refuses to start without
  them.
- Its own image in the pod's annotation `deploy.telo.run/image`, which the pod is given as
  `TELO_AGENT_IMAGE` through the downward API: the agent refuses to start without it. The
  chart writes it by tag unless `image.digest` is set; an update that fails is put back by
  the digest the pod runs, which its container runtime names.
- The labels `deploy.telo.run/role: agent` and `deploy.telo.run/install: <helm release>`,
  which the NetworkPolicies of the closure store, the preparations, the copies, the session
  router's control port and the sessions select it by (the chart sets both on the pod
  template).
- A service account holding [the rights above](#the-rights-it-holds), and in its own
  namespace reading its pods and their ReplicaSets and moving its own Deployment, which
  [updating itself](#updating-itself) takes, creating and writing the relay's EndpointSlices, and
  keeping the Ingresses or HTTPRoutes `control-plane-…` that route its control plane's hosts.
- A readiness probe of `GET /readyz` on port 8090. It answers ready once the agent started,
  its settings are valid, the API server is reached, its control plane answered at the
  agent's generation, and the Lease is held or being waited for. A second agent beside the
  one that runs is ready while it waits, and is sent nothing of the relay: the relay Service
  `<helm release>-relay` selects no pod, and the agent holding the Lease leads it to its own
  pod through the EndpointSlice it makes of the Service's address family,
  `<helm release>-relay-ipv4` or `-ipv6`.

## What it reports

- **Capacity** is the allocatable CPU and memory of the Linux nodes `instances.*`
  selects, within the configuration's `limits` and the target's settings. A version is
  rolled out only where there is room for all of its instances and one more beside them.
- **Output** comes from the cluster's pod log API, and only while a pod is there: a pod
  that was removed takes its output with it. The API gives stdout and stderr together, so
  every line is shown as stdout, at the time the cluster read it.
- **Health**: a pod is ready once `/readyz` answers; whether the main port accepts
  connections is not part of it, as it is on a machine.
- **Routes** are reported as their routing layer took them; whether a host's certificate
  is issued is reported as unknown.
- **Addresses** are hosts. A cluster answers no port of its own, so on a target with no
  base domain a public address is unaddressed, saying "A cluster answers hosts only: give
  the target a base domain.", and a deployment that needs one fails with
  `routing_unavailable`, naming both steps: give the target a base domain, then deploy
  again. Once the target has a base domain each address shows its host there at once, as
  the address the next deployment is given; nothing is deployed by itself, and that next
  deployment runs with it.

## Volumes

A volume is a PersistentVolumeClaim in its environment's namespace, named
`volume-<hash of the volume's id>`, which the cluster provisions from `storage.storageClass`,
or from its default StorageClass where that is left out; it is never bound to a volume that
was there before. The target reports this as its one storage offering, `claim`, and a
volume asked for in any other offering is refused with `storage_unavailable`. A volume one
instance writes alone is `ReadWriteOnce`, and its environment runs as a StatefulSet of one
replica; a shared one is `ReadWriteMany`, which its StorageClass must provision, or the
claim stays pending and so does the volume. A claim's size is what the volume asks for,
and is not changed afterwards.

An instance sees the claim's `files/` directory at the volume's place below `/state`; the
init container `volumes` (the agent's own image, as the instance's user) makes `files/` and
`copy/` there first. The claim outlives every version and the environment itself: an
environment that goes leaves its namespace holding its claims alone, until each volume is
deleted or the environment is purged. A volume is ready once its claim is bound, at the
capacity the claim was given.

### Moving an environment with its volumes

A move of an environment to another target copies its volumes, round after round, from
either end: a cluster sends its claims' files and receives a volume into a new claim, as a
machine does. Each step of a copy runs as a Job `copy-<hash of the volume's id>` in the
environment's namespace: the agent's own image running as the instance's user under
`restricted`, with no service-account token, the claim mounted, and a Secret of its name
holding a token of its own. Its pod reaches nothing but the agent's relay (the NetworkPolicy
`copies`), and the relay passes on only that copy's chunks, writes from a sender and reads
from a receiver, to the control plane under the agent's credential. What a step did is kept
in the agent's records before the Job goes on, and what the copy knows of the files is kept
beside them, in the claim's `copy/`, so a Job that is killed or evicted is followed by
another that goes on from there: chunks a receiver applied are not read again.

- A round while the environment runs reads the claim beside its instance: a claim one
  instance writes alone is mounted on one node at a time, so that round's Job runs on the
  instance's node.
- The final round is sent only once no instance mounts the claim.
- A receiving environment starts its first instance only once the final round is verified.
- Once the copy is over, a last Job empties `copy/`; the volume's files stay.

## Forwards

An environment moved to another target keeps answering at its hosts here until DNS leads
them there: each host is forwarded to the other target's edge. A target moved to is
reached the same way. The operator sets nothing for either.

- **Forwarding from the cluster.** The agent runs a proxy, the Caddy release it is pinned
  to, as Deployment and Service `proxy` in `telo-edge`, and the routing layer leads each
  forwarded host there in place of the environment's own route. The proxy runs under
  `restricted` with no service-account token, takes connections only from the routing
  layer's data plane, and verifies the other edge by the authority it is named with. It
  takes the client's address from the entry the routing layer added to
  `X-Forwarded-For`, and tells the other edge that address alone.
- **Back while still forwarded.** An environment moved back to the cluster while the other
  target still forwards to it answers here what that target forwards, never sending it
  back. Once the forward is no longer asked for, the environment's own route object is
  made, and the proxy's route at that host goes only once the routing layer took the
  environment's.
- **Forwarded to the cluster.** The control plane gives the target a host of its own below
  its default base domain, and the routing layer leads it to the proxy, which answers there
  who a forwarding target is to it. The target reports `https://<that host>` as where it
  is reached — with the authority of `certificates.internalIssuer` where that issuer
  certifies the host on Ingress, and none otherwise, the public authorities verifying it —
  only once the route is taken and the host answers through it. Forwarded requests then
  reach each environment's own route as any client's do. With no default base domain no
  other target is sent here; with `routing.mode: none` neither is any, and a forward from
  the cluster is refused.

The agent's own pod runs as user 65532, never root, with a read-only root filesystem
(its state directory and `/tmp` are `emptyDir` volumes), every capability dropped, no
privilege escalation and the runtime's default seccomp profile, so it passes `restricted`.

## What an application runs as

Each environment's namespace enforces the `restricted` Pod Security standard. An
instance is a pod that:

- runs as user and group 1000, never root, with every capability dropped, no privilege
  escalation, the runtime's default seccomp profile and a read-only root;
- mounts no service-account token;
- writes only to its state directory (`/state`, gone with the pod), its volumes below
  it (each its claim's `files/`), and `/tmp`;
- reads the version it runs at `/telo`, read-only, which its init container `closure`
  fetched from the closure store and verified before the instance starts;
- has its memory and CPU requested and limited at what the deployment asks;
- runs on Linux nodes, with the node labels, tolerations and RuntimeClass the agent is
  configured with (`instances.*`), gVisor's or Kata's for one.

Its values are an immutable Secret of its namespace, named after the deployment.

**Rollouts.** An environment is a Deployment that surges one pod and never has fewer
ready than asked (`maxUnavailable: 0`). A new pod takes traffic once `/readyz` has
answered for 10 seconds. A pod that is replaced stops taking new connections first,
waits the deployment's `drainSeconds`, and is then asked to end. An environment with a
volume only one instance may write to is a StatefulSet of one replica instead. Its
replacement is made only after the pod it replaces is gone, even when that pod's node
cannot be reached, so the volume never has two writers.

**Network.** Each namespace denies all traffic, then admits:

- out: the cluster's DNS, the closure store's read port, and any address except
  link-local ones and the ranges in `network.egressExcept`. Another application's pods
  are kept out by their own deny-all policy; list ranges there that an application must
  not reach and Telo does not make, such as a database outside the cluster;
- in: its routed ports, from the routing layer's data plane and the proxy of
  `telo-edge` only. The data plane is the Gateway's `dataPlaneNamespaces` where they are
  named; otherwise any namespace that is not one of the agent's.

## How objects are kept

The agent applies objects server-side under the field manager `telo-agent`. Each
object carries the hash of what was applied, in the annotation
`deploy.telo.run/applied-hash`. An object is applied again only when:

- what is wanted of it hashes otherwise;
- it was deleted;
- another writer took over a field the agent applied.

The agent watches what it made. A deleted object is applied again on the next event,
and so is a deleted namespace with everything in it. A watch that starts again lists
what it watches and applies what drifted meanwhile. A cluster
whose applications do not change sees no write from the agent. Objects that carry an
environment's label and are no longer wanted are removed.

The agent's records are Secrets of `telo-state`. One record is one Secret, or one
Secret naming immutable Secrets of its content when it is larger than one Secret may
be. It changes in one write, made only against the version the agent last saw. A
second agent that believes it holds the cluster cannot overwrite what the first wrote.

**One agent at a time.** An agent takes the Lease `agent` of `telo-state` before it does
anything else, and renews it every 2 seconds. One that cannot renew it for 10 seconds
stops all work and exits. Another agent takes the Lease only once it has watched it go
15 seconds unrenewed, so the one before has stopped by then. An agent that ends lets go
of the Lease, and the next one takes it at once. A second replica of the agent waits.

**Installed again.** The agent's identity is a record of `telo-state` too, so `helm
uninstall` and `helm install` under the same release name with the same enrollment Secret
bring back the same target, holding what it held. The token in that Secret was taken once and is not used again.

## Closures and preparations

A deployed version runs a **closure**: the application with everything it loads,
prepared once for the cluster's platform. The agent keeps closures in the **closure
store** of `telo-closures`, which nothing of the chart owns, so `helm uninstall` leaves it
and every running application with it. What it is made of:

| Object | What it is |
| --- | --- |
| PersistentVolumeClaim `closure-store` | Where archives are kept, by digest. `closures.storageClass`, `closures.size` and `closures.accessMode` shape it. |
| Deployment `closure-store` | The store, from the agent's own image. One replica, replaced only once the one before is gone, on a `ReadWriteOnce` claim; two, spread over nodes, on `ReadWriteMany`. No account token, `restricted`. |
| Service `closure-store` | Port 8080 reads, port 8081 writes. |
| Secret `closure-store-key` | The store's key. Made once, and kept. |

**Who reaches it.** Application namespaces reach the read port and nothing else of it.
The agent alone reaches the write port, and every write is authorised by the key as
well. A read names the closure's digest and presents its token, which only the pods of
versions that run that closure are given: a pod presenting another closure's digest is
answered 403, and nothing lists what is kept. The store keeps an archive only once its
own unpack verified it as the digest it is written under. The agent removes archives no
deployment names any more.

**How an instance gets its version.** Each application pod starts with the init container
`closure`, from the agent's image pinned when the version first rolled out, so updating
the agent restarts no application. It streams the archive from the store, verifies it as
it unpacks it, and only then is it at `/telo`. A corrupted archive fails the init
container, and the instance never starts.

**Preparing a version.** Each preparation is a Job in `telo-closures`, with no account
token, under `restricted`, never retried in place (`backoffLimit: 0`) and ended at
`limits.preparation.timeoutSeconds`. Its pod has three steps over one scratch volume:
`stage` (the agent's image) places a copy of the agent's program and, for an uploaded
archive, fetches that archive and verifies it; `prepare` (the runtime image) runs
`telo deploy prepare`; `pack` (the agent's image) packs what was prepared, following no
link, and uploads it. Its one way out is the agent's **relay**, the Service
`<helm release>-relay` of the agent's namespace, which a NetworkPolicy lets it reach by
address and nothing else: not the closure store, not the API server, not the internet.
The chart's NetworkPolicy on the agent's own pod (selected by `deploy.telo.run/install`
as well as its role, so another install's agent in the same namespace is none of it) admits the
relay's port from preparation pods (`deploy.telo.run/role: preparation` in `telo-closures`),
from a volume copy's pods (`deploy.telo.run/role: copy` in a namespace of
`deploy.telo.run/role: environment`) and from a session's slot pods
(`deploy.telo.run/role: session-slot` in a namespace of `deploy.telo.run/role: session`, see
[Session containers](#session-containers)) alone, every one of those namespaces labelled
`deploy.telo.run/install: <helm release>` too.
The agent answers there only the address of a preparation pod it knows to be running,
and only what that preparation may ask: registry and source reads through the control
plane, one read of its own application archive, and one upload of its result.

**Building a source.** A source version (a workspace uploaded as it is edited) runs the same Job with
its steps changed: `stage` unpacks the source archive instead, `build` (the runtime image) runs
`telo deploy build` with the packages its lockfile fixes read through the relay's source reads, and `pack`
uploads the application archive the build wrote, read with no link followed. The agent verifies that
archive with its own reader as it arrives and streams it on to the control plane under the fencing token;
nothing is put in the closure store, and the control plane prepares the archive afterwards as any other.

**The preparation's token.** Each preparation has a Secret `prepare-<16 hex>` of its own,
named as its Job and owned by it, holding 32 random bytes under `token`. It is mounted into
`stage` and `pack` and never into `prepare`, which runs what the application brought. The
archive's read and the upload carry `Authorization: Bearer <token>`, and the relay refuses
either without that preparation's token (403), so a pod that took over another's address
gets nothing of it. An agent that restarts while a preparation runs reads its token back
from the Secret. The agent holds the control plane's credential; no preparation ever sees
it.

The agent treats the upload as hostile. It computes the closure's digest itself, holds
it to the closure's size and bounds, reads the closure's contract as it streams it into
the store, and only then sends it to the control plane from the store. A tree holding a
link out of itself, an oversized archive, or one that is not what it claims is refused.
A version that fails its check is reported with its diagnostics.

## Sessions

An editor session is the namespace `telo-session-<id>` (label `deploy.telo.run/role: session`,
`restricted` enforced), holding:

- the claim `storage` (`ReadWriteOnce`, of `sessions.storageClass` or the cluster's default class,
  `sessions.size` or `10Gi`): the session's workspace and its apps' state. It is kept while the
  session is suspended, and goes with the namespace when the session is deleted;
- the pod `front`, the session's front in the agent's image (`telo-agent supervisor front`), which
  serves the session's origin and owns its runs. An init container makes the claim's `workspace`
  and `state` directories as the session's user first;
- a pod per app (`app-<name>`) and one for the session agent (`agent`), each in the image of the
  telo release it runs on, by digest (from `runtimeImage.repository` where it is set), running the
  supervisor's slot role. Each gets the supervisor from the image its front was made with: an init
  container places it at `/runtime/supervisor`, so a slot made after the agent updated speaks what
  its front speaks. Each mounts the claim's `workspace` at `/workspace` and its `state` at
  `/state`, and is placed on the front's node by pod affinity, since the claim is one node's;
- NetworkPolicies: nothing in or out, but the agent's control connection to the front, the front
  to its slots' listeners and to the session agent's port in its slot (`agent`), the slots out to the cluster's DNS and any address but link-local ones
  and `network.egressExcept`, the apps' slots out to the agent's relay and the session's
  containers, the containers in from the apps' slots and out as the slots go, and the session
  router in on the front's session port and the ports the apps and the session agent listen on for
  a host.

Every pod is a bare pod that is never restarted (`restartPolicy: Never`), runs as `sessions.user`
(else user and group 1000) with the claim given to its group, mounts no service-account token, and
is placed where `instances.*` says. The session's resources (`sessions.resources`, else 2048 MiB
and 1000 millicores) are shared: the front a quarter at most, 128 MiB and 250 millicores at most,
and the rest alike to each slot and each of the containers `sessions.containers.max` allows. A
slot keeps the share it was made with until it is made again, since a pod's resources do not
change. A slot pod that cannot be placed on the front's node holds every app of its session back
until it is placed: the agent logs it as a warning, naming the node and what the pod asks.

A restarted agent finds the session's pods as they run, the tokens they were made with in their
own spec, and touches no run. A front that ended (its six hours over, or by itself) or a slot of
another runtime or user is made anew. Nothing is scheduled while the
[network check](#checks) has not passed.

### Session containers

With `sessions.containers.max` above 0, each session is served a container engine of its own, the
subset of the Docker Engine API the `docker` module's `Docker.Engine` sends. Every run of an app is
given `TELO_HOST_CONTAINER_ENGINE_URL=tcp://<ClusterIP of the relay Service>:<its port>` and
`TELO_HOST_CONTAINER_ENGINE_TOKEN`, a token of the session's own. The engine is answered on the
agent's relay: the session is the one whose app slot pod the request comes from, by its address,
and the token must be that session's (401 without one, 403 with another). The session agent's slot
pod, and any other path from a slot, is refused (403); only the apps' slots may reach the relay
port at all. The token is kept in the agent's records until the session's workload stops, so runs
keep reaching the engine across a restart of the agent.

Each container is a bare pod of the session's namespace (`deploy.telo.run/role: session-container`),
never restarted, on no claim and placed by no affinity, with one share of the session's resources
fixed when it is made. It differs from a session container on the docker driver, since the
namespace enforces `restricted`:

- it runs as the numeric user a create names (`User`, `999` or `999:999`), else as
  `sessions.user`, else as 1000, with supplementary group 0. A `User` that is a name or 0 is
  refused (400) naming `User`, so an image that runs only as root does not run here;
- every capability is dropped, privilege escalation is off and the runtime's default seccomp
  profile applies; its root filesystem is writable and it mounts no service-account token;
- there is no limit of processes per container: the node's pod PID limit applies;
- the node pulls its image as the pod starts, so a start answers only once the container runs,
  and an image that cannot be pulled or a pod that cannot be placed fails the start, naming why.

Its ports are reached at the pod's address, which inspect answers as each binding. The containers
go with the session's other pods when it is suspended, stopped or deleted.

A cluster takes sessions only while capability `sessions` is available, judged from the routing
layer: on a Gateway, while it has an `HTTPS` listener whose hostname is `*.<base domain>`, a
wildcard above it, or none (that listener holds the certificate; the agent reads the Gateway as it
tends); on Ingress, `certificates.external`
(with `routing.ingressTlsSecret`, a Secret whose certificate covers `*.<base domain>`), a
`certificates.dns01Issuer` for a public base domain, or a `certificates.internalIssuer` for one no
public authority vouches for. `routing.mode: none`, an HTTP-01 issuer alone, or an environment
routing `*.<base domain>` itself leaves it unavailable, naming the value to set. Capability `shares`
is judged the same way.

### Session hosts

Every session host, and every host of a shared run (`telo run --share`), goes through one route:
the session router, `telo-router`, which the agent's image carries beside the agent. While capability
`sessions` or `shares` is available, `telo-edge` holds:

| Object | What it is |
| --- | --- |
| Deployment `router` | Two pods of `telo-router` (`deploy.telo.run/role: router`), replaced one at a time and only once the new one is ready, under `restricted` with no service-account token, placed where `instances.*` says. They run from the agent image the router's build was recorded with: an agent update moves them only when the router itself changed. |
| Service `router` | Port 80 to the pods' 8080. |
| Secret `router` | The token the agent controls the pods with (`token`), made once and kept. |
| Ingress or HTTPRoute `router` | One rule, `*.<default base domain>` to Service `router`. On Ingress it holds one certificate: of `certificates.dns01Issuer` for a public base domain, of `certificates.internalIssuer` for another, or `routing.ingressTlsSecret`'s with `certificates.external`. Under a Gateway, its listener holds the certificate. |
| NetworkPolicy `router` | In: port 8080 from the routing layer's data plane, the control port 8081 from the agent's pod alone. Out: the session pods of this target's session namespaces, and each present share's relay by its address alone. |

The agent hands every router pod the whole table of hosts — each session's origin to its front, each
port host to its app's pod, each share's hosts to its relay — and a host is reported routed once every
ready pod, and at least one, applied a table holding it: a pod that is not ready is sent no request. A pod is ready only once it holds a table, so it is sent no request
before; one whose agent is gone keeps serving its last table. A host no session holds is answered
`404 host_unrouted`. A session writes no route object, Service, EndpointSlice or certificate of its
own, so sessions coming and going change nothing the routing layer sees. The router's objects go once
neither capability is available, and `telo-edge` with them where no forward needs the proxy.

## Routing

`routing.mode` decides which layer routes an environment's hosts:

| Mode | Routes on |
| --- | --- |
| `auto` (default) | What is configured before what is installed: a named Gateway (`gateway.name`), then an IngressClass (`routing.ingressClassName`), then the class the cluster marks default. Otherwise the one layer the cluster has. |
| `ingress` | Ingress, of `routing.ingressClassName` or the cluster's default class. |
| `gateway` | Gateway API's HTTPRoute, attached to `gateway.name` in `gateway.namespace`. |
| `none` | Nothing: no host is routed. |

`auto` refuses to start on a cluster with two usable layers and neither configured:

```sh
$ kubectl -n telo-agent logs deploy/telo-agent | tail -1
error: routing.mode auto found two usable layers, IngressClass nginx and Gateway API, and neither is configured. Set routing.mode, gateway.name or routing.ingressClassName.
```

Both layers route `http` ports. `https` and `grpc` ports are routed by Ingress alone;
on a Gateway such a host is refused, with that reason. A Gateway's listener must admit
routes from the `telo-app-*` namespaces and from `telo-edge`. The route objects of `telo-edge`
are named after the Service they lead to: `router` for the session hosts, `proxy-…` for the proxy's.

**Certificates.** On Ingress each host's certificate comes from a cert-manager
ClusterIssuer:

- `certificates.http01Issuer` for a host a public authority vouches for;
- `certificates.dns01Issuer` for a wildcard, and for any host where no HTTP-01 issuer is
  named;
- `certificates.internalIssuer` for a host no public authority vouches for.

With `certificates.external`, certificates are held outside Telo, and
`routing.ingressTlsSecret` names a `kubernetes.io/tls` Secret of the agent's namespace.
Every environment's namespace gets a copy of it. Under a Gateway, the Gateway's listener
holds the certificate.

**Route health** is reported apart from whether the application answers. A route is
`routed` once its layer took it: an Ingress whose controller wrote an address, or an
HTTPRoute its Gateway accepted. It is `refused` when the Gateway said no, with the
Gateway's reason, or when nothing claimed it within two minutes. Ingress has no way to
say no, so a class nobody watches is told by that deadline.

## Updating itself

An agent its control plane no longer serves moves to the control plane's release by
itself. It verifies the release's signature, then changes its own Deployment
(`<helm release>`) and nothing else of it: container `agent`'s image becomes the
release's signed multi-platform index, `<repository of its image>@sha256:…`, and the pod
template's annotations `deploy.telo.run/image` and `deploy.telo.run/release` name it.

The chart's Deployment rolls out one pod more and none fewer (`maxSurge: 1`,
`maxUnavailable: 0`). The new agent is ready while it waits for the Lease; the one before
then ends, lets go of the Lease, and the new one takes it. Running applications are not
restarted: each keeps the `closure` image it was pinned to.

If the new pod is not ready within three minutes, the agent puts its image and annotations
back — by the digest its own pod runs, as the cluster's runtime names it, even where the chart
installed it by tag — and reports the update failed, naming what the kubelet said of the new pod — for
example `the next release's pod telo-agent-77aa-y2 waits: ImagePullBackOff (…)`. It tries
again an hour later, if the control plane still serves another release. An agent whose
runtime names no digest of its image does not update itself, since it could not be put
back: install the chart with `image.digest`.

With `update: manual` the agent changes nothing and is reported as unsupported until you
upgrade its chart. Choose it where a GitOps controller (Argo CD, Flux) owns the
Deployment: an image the agent set would be reverted at the controller's next sync.

## Checks

`telo deploy targets test` runs four checks on a cluster:

| Check | Passes when |
| --- | --- |
| `cluster_version` | The API server is Kubernetes 1.30 or newer. |
| `cluster_rights` | The agent's account may do across the cluster what the driver does there, and in `telo-state` what it does in each namespace it makes, binding `<helm release>-namespace` among it. It may not read `kube-system`'s Secrets or pods, create a pod there, list every namespace's Secrets, or bind or escalate any other role. Server-side dry runs of the RoleBinding `agent` in `kube-system`, of deleting the agent's own namespace, of an EndpointSlice there labelled for another Service than the relay, and of making `telo-check-a` labelled `deploy.telo.run/install` with another install's value, are refused by its confinement policy. Each right it lacks or holds beyond these is named. |
| `cluster_network_policy` | Real connections show policies enforced. A pod listens in `telo-check-a` behind a deny-all policy and a policy admitting `telo-check-c`. A pod in `telo-check-b` must not reach it, and one in `telo-check-c` must. |
| `cluster_closure_storage` | The closure store's StorageClass is there (the one named, or the cluster's default), its claim is bound, and the store answers. |

```sh
$ telo deploy targets test k8s-1
k8s-1  kubernetes  failing
  cluster_version          ok      v1.31.2
  cluster_rights           ok      confined by telo-agent-confinement
  cluster_network_policy   failed  a pod in telo-check-b reached telo-check-a across a deny-all policy; this cluster's network does not enforce policies. Install a CNI that does (Calico, Cilium) — nothing is scheduled until then.
  cluster_closure_storage  ok      standard-rwx, ReadWriteMany
```

## The whole stack in one cluster

The chart `oci://ghcr.io/telorun/charts/telo-control-plane` installs a control plane, its
Studio and its share relay, and the agent that makes the same cluster its target `local`,
with one command. The agent is the `telo-agent` chart of the same release, carried inside
it: every value above is written under `agent.` there.

```sh
kubectl create namespace telo
helm install telo oci://ghcr.io/telorun/charts/telo-control-plane --version <version> --namespace telo \
  --set baseDomain=apps.acme.example \
  --set agent.routing.ingressClassName=nginx --set agent.routing.ingressTlsSecret=acme-wildcard \
  --set agent.certificates.external=true
kubectl -n telo exec deploy/telo-control-plane -c control-plane -- /telo-control-plane sign-in
```

The control plane answers at `https://telo.<baseDomain>` (or `controlPlane.host`), Studio
at the same address (or `studio.host`), and applications and sessions at
`<label>.<baseDomain>`. Point one wildcard DNS record, `*.<baseDomain>`, and the control
plane's and Studio's hosts at the routing layer. The chart renders no route of its own:
the agent routes the control plane's host, and Studio's where it is another, to Service
`<release>-control-plane` (port 8080) by a route object per host in the release namespace,
with the certificate rules of an application's host — the wildcard where the host is one
label below `baseDomain` and the routing layer holds one, otherwise its own certificate
from `http01Issuer` / `dns01Issuer`, or `internalIssuer` where no public authority vouches
for the host. How each is taken is in the target's details (`controlPlaneRoutes`).

| Value | What it does |
| --- | --- |
| `baseDomain` | The base domain of the target `local`, which the control plane makes at its first start (`prepare` granted). Required while `agent.enabled`. It seeds the target once: a later change of the value moves nothing, and the target's domain is changed with `telo deploy targets update local --base-domain <domain>`. |
| `controlPlane.host` | The control plane's host; `telo.<baseDomain>` where it is left out. |
| `studio.enabled`, `studio.host` | Studio, at the control plane's host or at a host of its own. Off, its paths say how Studio desktop connects. |
| `image.*` | The control plane's image, the chart's version unless `tag` or `digest` says otherwise. |
| `replicas` | 1. More only with `database`, and `blobs.url` and `backups.url` on `s3://`. |
| `database.existingSecret`, `.existingSecretKey` | A Secret holding a PostgreSQL URL; SQLite on the claim where unset. Needs `encryptionKey`. |
| `encryptionKey.existingSecret`, `.existingSecretKey` | A Secret holding the encryption key. |
| `blobs.url`, `blobs.existingSecret` | Where content is kept (`s3://…`), and a Secret whose keys (`AWS_ACCESS_KEY_ID`, …) the control plane is given as they are; the share relay is given them only while `backups.url` is on `s3://`, and never the session agent's Secret. |
| `backups.url` | Where backups go. |
| `persistence.storageClass`, `.size` | The claim `<release>-control-plane-state` (`10Gi`), made while the store, blobs or backups are in files, and kept by `helm uninstall`. |
| `name` | What people see the control plane called (`TELO_CONTROL_PLANE_NAME`); its host where left out. |
| `trustedProxies` | The proxies whose `X-Forwarded-For` is believed: the routing layer's data plane. |
| `sessions.maxPerOwner`, `shares.maxConnectedPerOwner`, `shares.maxBytesPerSecond`, `packageUpstream` | The control plane's settings of the same names. |
| `sessionAgent.definition`, `sessionAgent.existingSecret` | The co-resident session agent's file (`name`, `title`, `description`, `port`, `portEnv`, `tokenEnv`, `source`, `env`, `secrets`; a key it does not know is refused at render), and a Secret whose keys are the secrets it names. |
| `resources`, `nodeSelector`, `tolerations` | The control plane's pod. |
| `agent.*` | The `telo-agent` chart's values. `agent.enabled: false` installs a control plane alone; `agent.update` stays `manual` (`helm upgrade` moves the agent with its control plane). |

What it makes: Deployment, Service, ServiceAccount and NetworkPolicy
`<release>-control-plane`; the pod's containers `control-plane`, `relay` (the share relay,
at the pod's address, reached by the session routers alone) and `enrollment` (the agent's
image, carrying the control plane's enrollment token into Secret `<release>-enrollment`,
which the agent reads; its account may read and update that one Secret and nothing else);
the claim; and the agent's own objects. The NetworkPolicy admits port 8080 from the agent's
pod (the one labelled `deploy.telo.run/install: <release>`) and from namespaces the agent did
not make (the routing layer's data plane), and the relay's port from the session routers of
`<namespacePrefix>-edge` (that namespace labelled `deploy.telo.run/install: <release>` too) alone. The pod pulls with
the secrets of `image.pullSecrets` and `agent.image.pullSecrets`, and the container
`enrollment` with `agent.image.pullPolicy`.

It refuses at render: no host for the control plane; no `baseDomain` while `agent.enabled`;
`studio.host` with `studio.enabled: false`, or equal to the control plane's host; either
host an IP address; `replicas` above 1 without a database and `s3://` blobs and backups; a
database without an encryption key; `agent.update: automatic`; an `agent.enrollment.token`;
and what `telo-agent` refuses.

**Accounts and settings** stay commands in the pod (`kubectl exec -i` for what reads
standard input):

```sh
plane() { kubectl -n telo exec -i deploy/telo-control-plane -c control-plane -- /telo-control-plane "$@"; }
plane sign-in
plane users add ana@acme.example --role deployer --project shop
kubectl get secret oidc -n telo -o jsonpath='{.data.secret}' | base64 -d \
  | plane identity-provider set --issuer https://login.acme.example --client-id telo --client-secret-file -
plane origins add https://studio.acme.example
plane ca set --input - < acme-ca.pem
plane release import --bundle - < telo-control-plane-<version>-linux-amd64.tar
telo deploy targets update local --max-sessions 8
```

**Upgrading** is `helm upgrade`: the control plane and its agent move together, and the
control plane takes a backup before it changes its store's schema. A `helm rollback` across
a schema change is refused `schema_newer`; the way back is `restore` from that backup.

**Uninstalling** keeps the state claim and everything the agent made, so installing again
brings both back. To remove everything:

```sh
plane targets teardown --purge
kubectl -n telo exec deploy/telo -- /telo-agent teardown --purge --yes
helm uninstall telo -n telo
kubectl -n telo delete pvc telo-control-plane-state
```

**A control plane for Studio desktop alone** (`agent.enabled=false`, `studio.enabled=false`,
`controlPlane.host` set) runs no agent and serves no Studio: route Service
`<release>-control-plane` (port 80) to `https://<controlPlane.host>` yourself, and in Studio
desktop choose **Add server…** under **Run on** with that address. Its targets are other machines and
clusters, enrolled as ever.

## Configuration

The agent reads the `kubernetes` member of its configuration file. The `telo-agent`
chart writes it from its values, so the names are the chart's:

```yaml
kubernetes:
  namespacePrefix: telo
  install: telo-agent                                # <helm release>
  image: { pullSecrets: [acme-pull] }                # what pulls the agent's own image
  relayService: telo-agent-relay                     # <helm release>-relay
  namespaceRole: telo-agent-namespace                # <helm release>-namespace
  confinementPolicy: telo-agent-confinement
  instances: { architecture: amd64, nodeSelector: { pool: apps }, tolerations: [{ key: dedicated, value: apps, effect: NoSchedule }], runtimeClassName: gvisor }
  runtimeImage: { repository: registry.acme.example/telo, pullSecrets: [acme-pull] }
  routing: { mode: auto, ingressClassName: nginx, ingressTlsSecret: acme-wildcard }
  gateway: { name: public, namespace: gateway-system, dataPlaneNamespaces: [gateway-system] }
  certificates: { http01Issuer: letsencrypt-http, dns01Issuer: letsencrypt-dns, internalIssuer: acme-internal-ca }
  storage: { storageClass: standard-rwo }
  closures: { storageClass: standard-rwx, size: 50Gi, accessMode: ReadWriteMany }
  network: { egressExcept: [10.0.0.0/8, 169.254.169.254/32] }
```

The agent refuses to start on contradictory settings, and names them:

- `routing.mode: gateway` without `gateway.name`;
- `routing.ingressTlsSecret` under a Gateway;
- an issuer named beside `certificates.external`.

The agent's own image, which the checks, the closure store and each preparation's `stage`
and `pack` run, is its pod's, never the configuration's. `image.pullSecrets` and
`runtimeImage.pullSecrets` name Secrets of the agent's namespace that are copied into
every namespace running those images. `relayService` is the chart's relay Service, and
`namespaceRole` the ClusterRole the agent binds in each namespace it makes.

The top-level `update` (`automatic` unless set) says whether the agent updates itself.

The memory and CPU limits are the configuration's top-level `limits`, as on a machine.
