---
status: draft
priority: high
depends-on: []
packages: [apps/agent, apps/control-plane, docs]
refinement: not-started
---

# Kubernetes agent: each install owns its namespaces by label, not by name

## Problem

Two kubernetes agent installs in one cluster can touch each other's namespaces. The admission policy `<helm release>-confinement` decides what the agent's account may do by namespace **name** alone. It admits `<prefix>-state`, `<prefix>-closures`, `<prefix>-edge`, `<prefix>-check-a|b|c`, and anything starting with `<prefix>-app-` or `<prefix>-session-`.

`namespacePrefix` is a free string, so one install's names can fall under another's prefix. An install with prefix `acme` is admitted to do the following to every namespace of an install with prefix `acme-app` (`acme-app-state`, `acme-app-app-x`, …):
- bind its own role into it;
- relabel it;
- delete it.

Two installs with the same prefix can do the same to each other.

The delete rule also asks that `deploy.telo.run/machine` be present, but it accepts any value. An update is admitted on the name and the `restricted` label alone, so a relabel comes first and gets past it.

The network policies have the same gap. The relay NetworkPolicy admits copy pods and session-slot pods from any namespace labelled `deploy.telo.run/role: environment` or `session`, whichever install made it. Its own pod selector, `deploy.telo.run/role: agent`, matches every install's agent pod in a shared release namespace. The control plane chart's NetworkPolicy admits `deploy.telo.run/role: agent` pods the same way. Today only the relay's own address check keeps one install's pods out of another's relay.

This matters for anyone running more than one install in a cluster, for example a staging and a production target.

## Constraints

None.

## Surface

**Added**
- Label `deploy.telo.run/install` — on every namespace the agent makes and on the agent's pod; its value is the Helm release name.
- Config member `kubernetes.install` — required; the Helm release name, rendered by the chart; the agent refuses to open without it.

**Changed**
- `<helm release>-confinement` — decides namespace ownership by `deploy.telo.run/install`. Namespace create, update and delete, and the RoleBinding `agent`, are admitted only for this install's value.
- `cluster_rights` check — adds a dry run proving the policy refuses a namespace labelled with another install's value.
- Relay NetworkPolicy (`telo-agent` chart) — every source and its own pod selector also match `deploy.telo.run/install: <helm release>`.
- `telo-control-plane` chart NetworkPolicy — the `deploy.telo.run/role: agent` source and the `<prefix>-edge` router source also match the install label.

## Impact

**Performance:** None.
**Complexity:** one label, one config member, and four policy rules rewritten around it.

## Solution

### Ownership is a label set when the namespace is made

The agent writes `deploy.telo.run/install: <helm release>` on every namespace it makes. Its value comes from `kubernetes.install`, which the chart renders.

The release name works as the install's identity because it is already fixed and unique:
- **Unique:** Helm refuses a second release whose cluster-scoped `<release>-cluster`, `<release>-namespace` and `<release>-confinement` would collide.
- **Fixed for life:** every namespace's binding names `<release>-namespace`, and a binding's role reference is immutable. The docs already require the release name to stay the same across upgrades and reinstalls.

The key is new because existing keys already mean something else:
- `app.kubernetes.io/instance` claims chart-release membership. Argo CD's label tracking could then prune these namespaces, which must outlive `helm uninstall`.
- `deploy.telo.run/instance` already means an application instance on the docker and systemd drivers.
- `deploy.telo.run/release` is already the agent's version annotation.

The agent is told the value; it never derives it from `namespaceRole`. That way the value cannot drift from the literal the policy compares against.

### The policy

Every rule keeps today's name rules: they keep the agent inside its own prefix. The label decides which install owns a namespace.
- **Namespace create:** the name rules, `restricted` enforced, and `deploy.telo.run/install` equal to this install's.
- **Namespace update:** the new object as on create, and the old object carries this install's value. Checking the old object is what stops a takeover by relabelling.
- **Namespace delete:** the name rules, and the old object carries this install's value. This replaces "`deploy.telo.run/machine` present".
- **RoleBinding `agent`:** today's checks, plus the namespace carrying this install's value.

A name overlap between two installs is now refused safely, naming the other install. It is not prevented. When the agent finds a namespace with its own naming carrying another install's value, it says so, naming the namespace, the other install and `namespacePrefix`:
- for `<prefix>-state`, at start: the agent does not open;
- for an environment's namespace: the rollout fails `apply_failed`;
- for a session's namespace: the session fails.

`deploy.telo.run/machine` is unchanged. The agent still uses it to watch, prune and tear down; it no longer decides admission.

### No migration

No agent or control plane is installed anywhere yet. So no namespace exists without the label, and the policy has no rule admitting one. An unlabelled namespace is refused like a namespace of another install.

### Network policies

Every selector meaning "this install's" also matches `deploy.telo.run/install: <helm release>`:
- **Relay NetworkPolicy:**
  - the `<prefix>-closures` source;
  - the `environment` and `session` sources;
  - its own pod selector, through the chart labelling the agent's pod template. The Deployment's `selector` is untouched.
- **The agent's own policies that reach the agent's pod:** the closure store's write port, and a preparation's way out to the relay.
- **`telo-control-plane` NetworkPolicy:** the `deploy.telo.run/role: agent` source and the `<prefix>-edge` router source. The value is the release name, the same as the embedded agent's.

The agent's other policies already select by exact namespace name or by `deploy.telo.run/machine`, so they stay as they are.

### The check

`cluster_rights` adds one dry run after its three existing ones: a server-side apply of `<prefix>-check-a` exactly as the agent makes it, but with `deploy.telo.run/install` holding another value. It must be refused. If it passes, the check fails with: "a namespace `<prefix>-check-a` labelled `deploy.telo.run/install: <other>` passed a dry run: `<policy>` confines nothing of whose namespaces the agent's account makes".

The existing dry runs prove a policy is in place. This one proves the policy installed is one that enforces ownership, not an older or hand-edited one. The binding and delete rules come from the same template. A dry run of them would need a namespace already carrying another install's label, which the policy itself prevents from existing.

The fake cluster in the agent's tests enforces the four rules, replacing today's "namespace without the machine label" refusal.

### Documentation and release

- `docs/deploy/kubernetes.md`:
  - *Installing it:* `kubernetes.install`;
  - the rights section: ownership by label;
  - the policy descriptions: the install label in the selectors.
- The agent package guide's Rights bullet.
- `config-schema.json`: `install` with the label-value pattern, at most 63 characters, described as the Helm release name.
- A changelog fragment for each of the agent and control-plane units, through `telo release add`.

## Verify

- In a kind cluster, install two releases with prefixes `acme` and `acme-app`. Server-side dry runs by `acme`'s account of deleting, relabelling, or binding `agent` into `acme-app-state` are each refused, naming `<release>-confinement`. Each install still runs its own rollouts.
- Every namespace the agent makes carries `deploy.telo.run/install: <helm release>`. `kubectl get ns -l deploy.telo.run/install=<helm release>` lists exactly the namespaces labelled `deploy.telo.run/machine=<id>`.
- An agent started without `kubernetes.install` refuses to open, naming the member.
- An unlabelled namespace named under the agent's prefix is refused for update, delete and binding, like one of another install.
- Against a policy without the ownership rule, `cluster_rights` fails, naming the foreign-label dry run. Against the chart's policy it reports "confined by `<release>-confinement`".
- Render both charts for two releases in one namespace: no policy of one selects the other's agent pod or namespaces. `cluster_network_policy` still passes.
- `scripts/chart-e2e.mjs render` passes for both charts.
