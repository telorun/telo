# telo-studio-server

The whole Telo stack on one computer, in one executable, listening on loopback alone: the control plane (deployment, editor sessions, the authorization server), this computer's agent on the host driver (**This computer**), and, as its child processes, the bundled Caddy edge, the session router, each session's supervisor and every app, each run by the telo release it names: the bundled one, or another fetched once through the control plane. No Docker, on Windows, macOS and Linux; the first start needs no network. Rust only, no Node twin; under the Sustainable Use licence in its own `LICENSE`.

## Installing it

```sh
curl -fsSL https://telo.sh/studio.sh | sh        # macOS, Linux
```

```powershell
irm https://telo.sh/studio.ps1 | iex              # Windows
```

The script downloads the executable of its release for this machine into `<root>/bin/telo-studio-server`, holds it to the release's `checksums.txt`, and starts it, which opens the browser signed in. Run again, it downloads only a newer release, then starts. A mismatch installs nothing: `studio.sh: telo-studio-server-0.144.0-linux-amd64-gnu does not match checksums.txt; nothing was installed.` A machine with no build is refused by name (`no telo-studio-server for freebsd-amd64. Builds exist for linux, darwin and windows on amd64 and arm64.`). A Linux system gets the build of its C library, glibc or musl. On Windows, `studio.ps1` refuses to replace an executable that is running (`<root>\bin\telo-studio-server.exe could not be replaced (…); if a telo-studio-server is running from this root, quit it and run this again. Nothing was installed.`).

Arguments reach the server unchanged (`curl -fsSL https://telo.sh/studio.sh | sh -s -- --port 7601`, and for PowerShell `& ([scriptblock]::Create((irm https://telo.sh/studio.ps1))) --port 7601`). **`--state-dir <directory>` (or `--state-dir=<directory>`) is the scripts' only setting**: the script reads it as well, installs into `<directory>/bin`, and passes it on, so the install and the server share one root. Nothing is written outside the root, and no environment variable changes where the script installs or downloads from; with no `--state-dir` and no `HOME` (`LOCALAPPDATA` on Windows) the script refuses, naming `--state-dir`.

The assets of a release are `telo-studio-server-<version>-linux-{amd64,arm64}-{gnu,musl}`, `telo-studio-server-<version>-darwin-{amd64,arm64}`, `telo-studio-server-<version>-windows-{amd64,arm64}.exe` and `checksums.txt`. A machine that cannot reach GitHub from the script downloads the asset for its system and `checksums.txt` from the release `apps/studio-server@<version>` by hand, checks it (`sha256sum -c --ignore-missing checksums.txt`, or `Get-FileHash -Algorithm SHA256` against the file's line), puts it at `<root>/bin/telo-studio-server` (`.exe` on Windows) with the executable bit, and runs it; the install scripts download nothing when the installed `version` is not older.

The scripts are assets of the release `apps/studio-server@<version>` with that version and the address of that release's files in place, which `telo.sh/studio.sh` and `telo.sh/studio.ps1` redirect to for the newest final release. The release's executables are built per OS, architecture and (on Linux) C library by `.github/workflows/studio-server-release.yml`: the glibc builds on Ubuntu 22.04, so they run wherever glibc 2.35 does, and the musl builds static, each bundling the telo release of its libc; `checksums.txt` is the trust the installers check (the telo release inside each executable is signed, and verified when the server starts).

## Running it

```
telo-studio-server [--port <port>] [--edge-port <port>] [--allow-origin <origin>]…
                   [--state-dir <directory>] [--no-open] [--quit-on-stdin-close] [-o json]
telo-studio-server sign-in [--state-dir <directory>] [-o json]
telo-studio-server version
```

- `--port` — where Studio and the control plane answer, `http://127.0.0.1:<port>/` (default `7600`). Every token and saved control plane names this address, so keep the port once chosen.
- `--edge-port` — where apps answer, `http://<label>.localhost:<port>` for a deployment and `http://<port>-<session id>.localhost:<port>` for a session's port (default `7700`), on `127.0.0.1` and `::1`.
- `--allow-origin` — a page origin that may sign in and call the control plane beside its own, as `http://localhost:5173` for a Studio dev server; repeatable, `https`, or `http` on this computer. Refused `origin_invalid` otherwise. Studio desktop's webview origins (`tauri://localhost`, `http://tauri.localhost` and `https://tauri.localhost`) are always admitted by every control plane, so naming one is refused `origin_invalid` too.
- `--state-dir` — the root (below), in place of the per-user one; a relative path is read against the working directory.
- `--no-open` — opens no browser, and names the page to sign in at instead.
- `--quit-on-stdin-close` — for a program that owns the server it starts, as the desktop shell does: the server quits, as for Ctrl-C and within the same 10 s, once its standard input reaches its end or cannot be read (the bytes written to it are read and discarded), so it ends with whoever holds the other end of the pipe; and a root another server holds is refused `root_in_use` instead of answered (the root stays held until a quit in progress ends, so a caller starts again, as the desktop shell does every 500 ms for up to 10 s).
- `-o json` — once everything answers, prints one line and nothing else on standard output:

  ```json
  {"studio":"http://127.0.0.1:7600/","edge":"http://localhost:7700","signIn":"tsc_…","version":"0.1.0"}
  ```

  A refusal is then one line `{"error":{"code":…,"message":…}}`, and the same on standard error as text.

Text instead names Studio, the apps' addresses, each admitted origin, a `telo auth login tsc_…` line for deploying from a terminal, the command that starts it again (with `--state-dir "<root>"` whenever the root is not the per-user one, so a second start never meets another root), and `Quit with Ctrl-C.`; the browser is opened at `http://127.0.0.1:<port>/sign-in?code=tsc_…`, which signs it in as the owner. The first code redeemed makes the owner account; every code is good once, for 15 minutes.

`version` prints the version alone on standard output and exits 0.

`sign-in` prints another code of the root's control plane, running or not (it needs a start before):

```
telo auth login tsc_…
Single use, valid 15 minutes. Or open http://127.0.0.1:7600/sign-in?code=tsc_…
```

`-o json` prints `{"signIn":"tsc_…","url":"http://127.0.0.1:7600/sign-in?code=tsc_…"}`.

### Refusals

- `error port_in_use: 127.0.0.1:7600 is held by another program. Quit it, or start with --port <n>; tokens and saved control planes name this address, so keep the port you choose.` — and the same for `--edge-port`, whose addresses apps carry.
- A root a running server holds is not started twice: the second start prints `telo-studio-server is already running from this root.` and the Studio line, opens the browser with a new code (`-o json`: the start's line with it), and exits 0.
- `error root_in_use: <root> is held by another telo-studio-server. Quit it, or start with another --state-dir.` — that second start instead, where it is given `--quit-on-stdin-close`; it exits 1.
- `error bundle_missing: …` — a build that embeds no telo release, Caddy, session router or Studio web build (a plain checkout's).

### Quitting

Ctrl-C, SIGTERM (Unix), closing the console, logging off or shutting down (Windows), or with `--quit-on-stdin-close` the end of standard input quits: every deployed instance is stopped and every session's supervisor with its storage kept, then the control plane stops. **The server exits within 10 s of being asked to quit, whichever way**: the whole quit runs against one deadline, each instance and supervisor gets the smaller of its own grace (`stopSeconds`, 60 unless its environment sets another; 60 s for a supervisor) and the time left, the control plane's requests in flight get what remains, and at the deadline whatever still lives is killed through containment. A rollout, stop or redeploy of a deployment still waits for its `stopSeconds` in full; only the program's quit is capped. Every process the stack started is contained (`packages/process-containment`): a Job Object of its own on Windows, a process group of its own ended by the keeper (this executable run again as `keep-children`) on Linux and macOS, so none outlives the server however it ends. The next start makes all of it again from the agent's ledger, each on the ports it had.

## What it runs

- **The control plane** at `http://127.0.0.1:<port>`, its state in `<root>/control-plane`, reading nothing of the environment but `SSL_CERT_FILE`. On Windows its DNS servers (for proving domains) are read from the registry's TCP/IP interface settings.
- **The local target** `local`, made at the first start: base domain `localhost`, up to 8 sessions, enrolled by this computer's agent on the host driver. Its capability `sessions` is available, `desktopHost` where the server runs in a graphical session, and it says `isolated: false`: everything runs as you, with your access.
- **The bundled telo release**, kept by the control plane by its signed release document, so sessions and deployments resolve to it with no network. A workspace or deployment naming another telo release runs that release: the agent fetches it once through its control plane's mirror, as the archive for this computer's system, held to the SHA-256 the signed release lists, and keeps it under `agent/runtimes/<sha256>/` until nothing names it; offline, a release never fetched is refused naming its version.
- **This computer's agent**, its state in `<root>/agent`, reaching the control plane over loopback HTTP; its edge listens on `127.0.0.1:<edge port>` (and `::1`), plain HTTP.

## The root

Everything it writes is below one directory: `$XDG_DATA_HOME/telo-studio-server` (else `~/.local/share/telo-studio-server`) on Linux, `~/Library/Application Support/telo-studio-server` on macOS, `%LOCALAPPDATA%\telo-studio-server` on Windows, or `--state-dir`.

| Path | What |
| --- | --- |
| `server.lock` | held while a server runs from the root |
| `server.json` | the address, edge and version the last start announced (`sign-in` reads it) |
| `server.log`, `server.log.1` | the stack's log, JSON lines, 16 MiB each |
| `programs/<sha256>/` | what the executable bundles, laid down by digest: `telo`, `caddy` (with Caddy's `LICENSE`), `telo-router` |
| `control-plane/` | the control plane's state |
| `agent/` | the agent's state: instances, sessions and their storage, every `TELO_HOST_DESKTOP_STATE_DIR` |
| `agent/runtimes/<sha256>/` | a telo release other than the bundled one, fetched once and kept while something names it: `telo` (`telo.exe` on Windows) |
| `bin/` | where an install script puts the executable |

Nothing is written outside it: no PATH or shell edits, login items, services, hosts or resolver entries, or certificates. Deleting the directory after quitting removes the server's files; what a browser keeps for `http://127.0.0.1:<port>` (its site data, the sign-in) and what `telo auth login` stored for that address (`telo auth logout http://127.0.0.1:7600`) are theirs to remove.

## Building it

A release build embeds, by build-time variables naming files built or fetched for its target: `TELO_STUDIO_SERVER_TELO` (the telo executable), `TELO_STUDIO_SERVER_TELO_RELEASE` (that release's signed `release.dsse.json`), `TELO_STUDIO_SERVER_TELO_LIBC` (`gnu` or `musl`, Linux only; the executable is built for that libc), `TELO_STUDIO_SERVER_CADDY` (the Caddy executable), `TELO_STUDIO_SERVER_ROUTER` (`apps/router/scripts/build.sh <target> <file>`) and, for the control plane it links, `TELO_CONTROL_PLANE_STUDIO` (the directory of Studio's web build of the same commit, `apps/studio/dist`, which it serves at `/`). A plain checkout embeds none and refuses to start (`bundle_missing`).

## Its library

`telo_studio_server::stack` starts the stack in a process of one's own: `stack::bind(port)` (the loopback listener, `port_in_use`), `stack::start(Settings, Bundle, Seams)` returning a `Running` (its `announcement`, the control plane's `host`, `ended()`, `quit(deadline)`; `stack::QUIT_WITHIN` is the 10 s a quit takes). A program's `main` first returns `telo_studio_server::hidden(arguments)` where it answers, for the keeper and a session's front.
