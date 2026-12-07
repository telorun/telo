---
sidebar_label: Telo Studio
slug: /build/studio
description: A web and desktop editor for authoring Telo manifests visually — topology canvas, resource inventory, raw YAML, and running applications on a server.
---

# Telo Studio

Telo Studio is a web and desktop application for authoring and running Telo manifests. It opens a workspace directory, parses every `telo.yaml` and `Telo.Application` it finds, runs the same static analysis the [CLI's `telo check`](/learn/telo-cli) uses, and exposes four coordinated views over the same underlying model.

**Open it at [studio.telo.run](https://studio.telo.run)** — it runs in the browser, with a desktop build for local workspaces.

Studio never owns a hidden representation: the YAML on disk is the source of truth, and every view edits it directly. Diagnostics shown in studio match exactly what the kernel will accept at boot.

## The four views

| View | What it shows |
| --- | --- |
| **Topology** | The resource graph — every `!ref` as an edge, so you can see what calls what and what a change reaches. |
| **Inventory** | Every resource in the workspace as a list, grouped by kind. The fastest way to find a declaration or add one. |
| **Source** | The raw YAML, with the same diagnostics the CLI reports, inline. |
| **Deployment** | Runs the manifest in a container and streams its logs back (below). |

They are views over one model, not separate editors: a rename in Inventory moves the edges in Topology and rewrites the YAML in Source.

## Workspaces

A workspace is any directory containing one or more `Telo.Application` or `Telo.Library` files. Studio walks the tree, resolves each entry in every manifest's `imports:` map, and presents every resource it finds.

Module documentation (schema descriptions) is rendered inline next to each field, so authors don't need to context-switch to a docs site to know what a property does.

### Running a workspace

Nothing is asked when a workspace opens. The desktop build runs it on **This computer** with the agent; the web build runs it on the server that serves the page, or edits only where the page has none. The workspace menu's **Run on** changes the choice for that workspace, and Studio remembers it.

**Run on** lists:

| Entry | What it does |
| --- | --- |
| **This computer** | The server Studio runs on your machine (desktop only), below. |
| A server, by its name | A server Studio lists. Its submenu holds **Run here**, **Sign In** or **Sign out**, and **Remove from Studio**. On the web the page's server is the only one. |
| **Add server…** | Lists another server (desktop only), below. |
| **Edit only** | Contacts no server: Run and the agent are hidden. Editing and checking work as in every other choice. |
| **Agent** toggle | On, the authoring agent works beside your applications; off, the workspace runs without it (Manual). Disabled in Edit only. |

A session is the workspace on the server. Every Application in it has a place ready to run, and nothing runs until you press **Run**; **Stop** ends it. Closing the workspace suspends the session, and opening it again resumes it with its files, its module cache and the agent's conversations. Signed in to a server that accepts your Telo account, a Telo Cloud project resumes the same session on any of your devices. A session left suspended past the server's retention period (30 days by default) is removed, and the next open starts a new one from your files.

## Telo Cloud projects

Signing in is optional: everything above works without an account. Where Studio
is served by Telo Cloud, and in the desktop build, **Sign in** adds **Open from
Telo Cloud**, which lists your Cloud projects, and **New Telo Cloud project**.

A new project asks for a name, a slug and — when your organization has more than
one place to run on — where it runs; the organization's default is preselected.
Telo Cloud gives the project one stage, **Production**, running there, and
Studio opens the project. Organization owners and admins can create projects.
Before an organization's first project, an owner or admin claims its registry
namespace in the same dialog; that name is permanent. An organization with no
hosting yet gets the project without a stage: hosting is set up in the Telo
Cloud console.

Opening one copies its git repository to your device as a working copy, on the
project's default branch. You edit, run and use the agent exactly as in any
other workspace, and nothing reaches Cloud until you commit. The strip above the
tabs shows the project, its branch and how many files have changed.

| Action | What it does |
| --- | --- |
| **Commit** | Lists the changed files, asks for a message, and commits them to the branch as you. |
| **Update** | Offered when the branch has new commits and you have local changes. Files only the branch changed are taken; a file both sides changed is yours to settle with **Keep mine** or **Take theirs**. Nothing is committed by an update. A working copy with no local changes follows the branch by itself. |
| **Publish** | Publishes the open Application or Library at the last commit to your project's private registry and shows its ref, version, digest and integrity pin. Enabled once the module's directory has nothing uncommitted. Publishing an Application creates its app in Telo Cloud. |
| **Publish and deploy** | For an Application: publishes it, then Telo Cloud deploys the published version to the stage you pick, and the dialog follows the deployment step by step. Cloud does the deploying, so closing the dialog or Studio does not stop it. A protected stage is offered to project admins only. |
| **Published modules** | What the project has published, with each module's versions. A project admin can make a module public or private. |

### The Cloud view

While a Cloud project is open, an Application has a **Cloud** tab beside Graph,
Outline, Variables and Source. It shows the application in each of the
project's stages: the version that serves, whether it is running, and the
deployment under way with its steps as they happen — or, when the last one
failed, why.

| Action | What it does |
| --- | --- |
| **Deploy** | Deploys a version the module has published to that stage. |
| **Revert to previous version** | Deploys the newest healthy deployment before the current one again, exactly as it was. |
| **Promote from …** | Deploys the version another stage serves, with this stage's own variables and secrets. |
| **Restart** | Replaces every instance by a new one, one at a time. |
| **Cancel deployment** | Stops a deployment that has not started applying yet. |
| **Variables and secrets** | The stage's environment variables. A secret's value is write-only: it can be replaced, never read. A change takes effect with the next deployment; **Apply changed variables** starts one. |
| **Deployments** | The stage's recent deployments. |

Deploying to a stage needs the project role deployer, and admin when the stage
is protected. Stopping an application, deleting it, scaling it, and adding or
changing stages are done in the Telo Cloud console, which each stage links to.

A project you can only view opens read-only: you can run it and see where it
runs, not edit, commit, publish or deploy. If the git host protects the branch,
Studio offers to commit to a new branch instead. Members, repository
connections, stages and hosting are managed in the Telo Cloud console.

Signing out removes the working copies from the device, after listing the
projects whose changes were never committed.

### Moving a browser workspace into a project

A workspace started in the browser lives in that browser only. To keep it in
git, open it, sign in, and choose **Copy to Telo Cloud project…** in the
workspace menu, then pick a project you can write to.

Studio copies the files to the project's root on your device and opens the
project; the browser workspace is left as it was. The copied files show as
changes, and they reach the project's git repository when you **Commit** —
until then they exist on this device only. The workspace's pinned telo version
comes along. `.telo`, `node_modules`, `.git`, `dist`, `.probes` and
`.telo-agent` directories are not copied.

- A project with uncommitted changes on this device is refused: commit or
  discard them first.
- When the project already holds a file at one of the paths, Studio lists those
  files and asks before replacing them. Discarding the project's changes
  afterwards restores them.
- A copy the repository's limits would refuse is not started, and the message
  names the file.

Once the commit lands, Studio offers to remove the browser workspace — unless
you have edited it since the copy, in which case it is kept without asking.

## Run Studio on your computer

One command installs, verifies and starts `telo-studio-server`, which holds Studio, deployment and an agent for **This computer** with no Docker, and opens your browser signed in:

```sh
curl -fsSL https://telo.sh/studio.sh | sh     # macOS, Linux
```

```powershell
irm https://telo.sh/studio.ps1 | iex           # Windows
```

Everything lives in one per-user directory (`~/Library/Application Support/telo-studio-server` on macOS, `$XDG_DATA_HOME/telo-studio-server` or `~/.local/share/telo-studio-server` on Linux, `%LOCALAPPDATA%\telo-studio-server` on Windows); running the command again downloads only a newer release, then starts it. A Linux system gets the build of its C library, glibc or musl, and `--state-dir <directory>` after `sh -s --` (or after the PowerShell call) moves the directory. Removing it removes the server's files; your browser's site data for `http://127.0.0.1:7600` (the sign-in) stays until you clear it, and if you ran the printed `telo auth login` line, `telo auth logout http://127.0.0.1:7600` forgets that sign-in. A machine that cannot reach GitHub from the script downloads the asset for its system and `checksums.txt` from the release `apps/studio-server@<version>`, checks it with `sha256sum -c --ignore-missing checksums.txt`, and runs it.

## Hosting the web build

Each Studio release publishes the web build as the image
`ghcr.io/telorun/studio-web:<version>` and a Helm chart for it:

```
helm install studio oci://ghcr.io/telorun/charts/studio-web --version <version> \
  --set httpRoute.enabled=true \
  --set 'httpRoute.parentRefs[0].name=<gateway>' \
  --set 'httpRoute.hostnames[0]=studio.example.com'
```

The image is static files: it holds no credentials and no state. `ingress.*`
is the equivalent for a cluster without Gateway API, and `image.digest` deploys
by digest instead of by tag.

Studio reaches Telo Cloud through `/api` on its own host, which this image does
not serve. To offer sign-in, route `/api` on the same host to the Telo Cloud
API; the chart's route takes everything else. On a host with nothing behind
`/api` Studio works as before, with the Telo Cloud controls hidden.

The image serves Studio's runtime configuration as `/config.json`:

```json
{ "controlPlaneUrl": "https://telo.apps.example.com", "accountsUrl": null }
```

- `controlPlaneUrl` (chart value, container `CONTROL_PLANE_URL`) is the address
  of the control plane this Studio edits, runs and deploys on. Empty, it is
  `null`, and Studio uses the origin that served it when that origin is a
  control plane. The control plane must list Studio's origin:
  `telo-control-plane origins add https://studio.example.org`.
- `accountsUrl` (default `https://accounts.telo.run`, container `ACCOUNTS_URL`)
  is the https origin of Telo accounts. Studio's products menu lists what
  `<accountsUrl>/v1/products` names; when that list cannot be read, the menu is
  not shown and everything else works. Empty, it is `null`: no products menu
  and no Telo Cloud sign-in.

The image writes its server configuration to `/etc/nginx/conf.d` when it
starts; with a read-only root filesystem, mount a writable volume there (the
chart does).

## Open a manifest by link

The web build opens a manifest named by the `open` query parameter:

```
https://studio.telo.run/?open=<location>
```

Studio shows what it is about to copy and asks before writing anything. On
confirmation the manifest is copied into the browser's workspace as
`/workspace/apps/<slug>/telo.yaml`, where `<slug>` is the kebab-case form of its
`metadata.name`, and the parameter is removed from the address bar so a reload
does not open it again. An Application and a Library open the same way. The
desktop build does not read the parameter.

`<location>` is one of two forms.

### An `https://` URL

```
https://studio.telo.run/?open=https://example.com/apps/hello/telo.yaml
```

The manifest is fetched directly, so its host must allow cross-origin requests.
Its relative imports and `include:` partials on the same origin are copied beside
it at the same relative paths, and the literal paths its `files:` lists are
fetched too; a glob in `files:` is reported rather than expanded.

### A pinned published ref

```
https://studio.telo.run/?open=oci%3A%2F%2Fghcr.io%2Facme%2Fhello-app%400.1.0%23sha256-viMWXJ7B89yRyqL4NaGWZVtFkOg8QPzlJb2UFwz7YeA
```

The value is `encodeURIComponent("oci://<host>/<repo>@<version>#sha256-<pin>")`.
At minimum the `#` must be written `%23`: left bare, it ends the query and the
pin becomes the page's fragment.

A browser cannot read an OCI registry, so the manifest is read through the hub's
manifest cache (`https://manifests.telo.sh`, or the manifest cache URL set in
Studio's settings) — the same place Studio resolves `oci://` imports from. The
cache holds only versions a hub has ingested, so the version must be
[registered with a hub](/learn/distributing-an-application#register-with-the-hub)
first. The bytes read are verified against the pin before anything is shown, and
written unchanged.

The copy holds the manifest alone. The confirmation lists the payload layers the
manifest's `layers:` index declares — controllers, libraries, native files,
assets — none of which are copied; with no `layers:` index there is nothing to
list. Imports are not copied either: they resolve from the copy like any other
import in the workspace.

A ref that cannot be opened is refused with one of these messages:

| Message | Meaning |
| --- | --- |
| `Studio opens a published application only by version and pin: oci://<host>/<repo>@<version>#sha256-<pin>` | The ref has no `@<version>` or no `#sha256-<pin>`. A tag without a pin can be moved, so Studio does not open one. |
| `` the pin arrived as the page fragment — percent-encode `#` as `%23` `` | The ref has no pin, but the page URL's fragment starts with `sha256-`: the link was written with a bare `#`. |
| `<cache URL> has no copy of <ref>@<version> (HTTP 404). …` | The manifest cache does not hold that version (a `404` or `410`). Register the repository with the hub and open the link again once the hub reports it `ready`. |
| `Integrity check failed for <ref>: expected <pin>, got <pin>. …` | The cache served bytes whose hash is not the pin — the same refusal `telo run` gives. |

Any other failure — the cache unreachable, a server error — is shown as the
loader reports it.

## Editing on a control plane

The web build belongs to one control plane: the one that served it, or the
`controlPlaneUrl` of its `/config.json`. Studio tells a control plane from
Telo Cloud by what `GET /.well-known/telo-deploy` answers, and adds it as the
server it runs on, named as the control plane names itself and dialled by its
address: the same address deploys and runs. Telo Cloud is where you deploy; the
public `Telo` server (`cp.telo.run`) is for trying things out.

**Sign In** in the top bar signs in to the open workspace's server, through its own
page (a password, its identity provider, or a sign-in code), and the account
menu signs out. A sign-in code opened from a terminal
(`http://127.0.0.1:7600/sign-in?code=tsc_…`) signs the page in with no further
click. The page keeps a key that no script can read and the sign-in bound to
it; clearing the site's data removes both. Every session belongs to your
account on that control plane.

### Control planes on the desktop

The desktop build keeps a list of control planes instead, in
`control-planes.json` in its local data directory:

```json
{
  "controlPlanes": [
    { "address": "http://127.0.0.1:7600", "title": "This computer", "ca": null },
    { "address": "https://telo.apps.example.com", "title": "Acme", "ca": null },
    { "address": "https://telo.lab.internal", "title": "Lab", "ca": "4eb996d72bb880dff819f546302b8596a3eaa73511bb6c8c5a2b750ac6f3008b" }
  ]
}
```

A first launch lists the public `Telo` server (`https://cp.telo.run`), which runs your
apps while you try them; once you remove it, it stays removed. Each listed
server appears under **Run on** in the workspace menu by its name, with **Run
here**, **Sign In** or **Sign out**, and **Remove from Studio** in its submenu.
The top bar's **Sign In** signs in to the open workspace's server.

- **Add server…** (in **Run on**) opens a window of its own. Studio asks the
  address nothing until you press **Continue**; then it shows the server's name,
  which you may change, and **Sign in** opens the server's sign-in page
  in your browser, which hands the sign-in back to Studio on this computer.
- **A private CA.** When no public CA vouches for the control plane, the window
  shows the SHA-256 fingerprint of the CA from its `/.well-known/telo-ca.pem`.
  Compare it with the one the control plane's administrator gave you; once you
  confirm, it is pinned as `ca`, and every request Studio makes there and to
  its sessions is verified against that CA alone.
- **A workspace naming a control plane Studio does not list.** **Deploy to…**
  opens **Add server…** with the address of the workspace's `deploy:`
  block filled in. Nothing is sent to it before you continue.
- **This computer.** The local stack Studio runs is listed as **This computer**
  and signed in to with no browser.

Each sign-in's refresh token is kept in this computer's credential store (the
macOS Keychain, the Windows Credential Manager, the Secret Service on Linux)
under the service `com.telo.studio`. Studio's window holds a key no script can
read, one per sign-in, signs every request itself and keeps its access tokens
in memory only: a token copied out of the window does not work without that
key, and the refresh token never reaches the window.

**Remove local data…**, in Settings, stops the local stack (the window closes its input, waits up
to 10 seconds and ends it only if it still runs), deletes its directory — its
sessions and their files included — and `control-planes.json`, deletes every
entry Studio keeps under `com.telo.studio` in the credential store, and quits.
Run it before removing Studio from the computer.

### This computer

**This computer** is `telo-studio-server`: the control plane, the agent that runs
apps and sessions as you, and the Caddy edge, session router and telo release it
bundles, in one program that listens on loopback alone and needs no Docker. The
desktop build starts it for you; from a terminal it starts with no options:

```sh
$ telo-studio-server
Studio   http://127.0.0.1:7600/   (opening your browser, signed in)
Apps     http://<label>.localhost:7700
Deploy from a terminal:
  telo auth login tsc_…
Start it again with the same command, or offline:
  "/home/ana/.local/share/telo-studio-server/bin/telo-studio-server"
Quit with Ctrl-C.
```

- `--port` (default `7600`) is where Studio and the control plane answer; every
  token and saved control plane names it, so keep the port you choose.
  `--edge-port` (default `7700`) is where apps answer: a deployment at
  `http://<label>.localhost:<port>`, a session's port at
  `http://<port>-<session id>.localhost:<port>`. A port another program holds
  is refused `port_in_use`.
- `--allow-origin http://localhost:5173` lets another page sign in, such as a
  Studio dev server; `--no-open` opens no browser; `-o json` prints one line,
  `{"studio","edge","signIn","version"}`, once everything answers.
- `telo-studio-server sign-in` prints another single-use sign-in code, good for
  15 minutes. The first code redeemed makes the computer's owner account.
- Its target is `local`: base domain `localhost`, up to 8 sessions, desktop apps
  when it runs in your graphical session, and nothing isolated — everything runs
  with your access.
- An app, a session or a build runs the telo release its workspace or deployment
  names: the one it bundles needs no network, and any other is downloaded once
  through its control plane, checked against the signed release, and kept in its
  directory until nothing names it. A release it never downloaded does not run
  offline: the deployment fails naming the version.
- Quitting — Ctrl-C, closing the console, logging off or shutting down, or Studio
  closing — stops every app and session it started, and the next start brings
  them back. Nothing it started outlives it, and it exits within 10 seconds: an
  app is given the smaller of its `stopSeconds` and the time left, and what still
  runs then is killed. This is where This computer differs from the other
  machines, which give every app its full `stopSeconds`; a rollout, a stop or a
  redeploy here waits for them in full too.

Everything it writes is in one directory: `telo-studio-server` in your
per-user application data (`$XDG_DATA_HOME`, else `~/.local/share`, on Linux;
`~/Library/Application Support` on macOS; `%LOCALAPPDATA%` on Windows), or
`--state-dir`. Starting it again from the same directory while it runs opens its
Studio instead. Deleting the directory after quitting removes the server's files;
the browser's site data for `http://127.0.0.1:7600` and, if `telo auth login` was
run, its sign-in (`telo auth logout http://127.0.0.1:7600`) are yours to clear.

### Sessions on a control plane

Run, the terminal, the workspace's files and each application's debug
stream reach the session directly at its own address, never through the
control plane. When the machine a suspended session lives on no longer takes
sessions, Run offers **Start a new session**: the session's app data and
agent conversation are lost, and your files stay, because they are Studio's.

### Deploying to a control plane

With a control plane signed in, an Application has **Deploy to…** beside its tabs
and a **Deployments** tab. Telo Cloud keeps its own Cloud tab; the two never mix.

**Deploy to…** lists the environments of the workspace's `telo-workspace.yaml`:
the default stage of its `deploy:` block and every stage it maps. **Another
control plane or stage…** names a control plane you are signed in to and a stage
(blank is the project's default). It shows what the deploy would create there —
project, stage, app, the app's environment — and creates it behind the one
button, as `telo deploy` does. Where the marker does not say yet, the deploy
writes the lines that do:

```yaml
# telo-workspace.yaml
deploy:
  controlPlane: http://127.0.0.1:7600
  project: prj_3Hs8Kd2q
  stages:
    production:
      controlPlane: https://telo.apps.example.com
      project: prj_7Qk2Ab3x
```

It deploys either **This workspace** — packed as a source archive, uploaded
if the project does not hold it, built by the control plane, then followed to its end — or **What `<stage>`
runs**, copied from another environment of the same control plane, as
`telo deploy --from` does.

| Where the workspace lives | What the deployment records |
| --- | --- |
| A folder on the desktop in a git repository | Its commit, when the folder has nothing changed. A folder with changed files is refused, naming them: commit or discard them first. |
| A folder outside git | The source archive's content digest, with no commit. |
| The browser workspace, or a Telo Cloud working copy | The source archive's content digest, shown as **not from git**. |

Studio builds nothing. The source archive is the opened folder as it is edited,
without `node_modules`, `.telo`, `.git` and every sensitive env file (the files
your `telo-workspace.yaml` marks sensitive, and the local env file `.env` with the suffix `.local` where no marker
governs), and the control plane builds the application from it, so controllers
compiled from source, `native:` files and fetched `sources:` deploy from Studio
as they do from `telo deploy`. A control plane that does not take source
versions is refused before anything is sent, naming the upgrade. Which telo the
deployment runs on, and builds with, is the marker's `telo:`, else the version
the module is edited against.

When the build fails, the deployment ends as `preparation_failed`: the dialog
lists the diagnostics, and the **Deployments** history lists them under the
failed deployment, each one that names a file of the workspace opening it at
its line.

The **Deployments** tab shows what runs in each environment of the marker:
health, instances and address, **Resume** for a suspended one, **Roll back** to
the previous healthy deployment, the history (commit, or not from git), the logs
followed live, and the variables. A variable's value is typed to be set and is
never shown; a change takes effect with the next deployment. Targets, tokens and
removing an app stay in the CLI and on the host. Where an environment runs on a
target that is not isolated (the host target), Studio says that sessions and
deployments there run with your own access on that machine.
