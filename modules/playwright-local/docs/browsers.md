# Choosing and installing a browser

> Examples assume this module is imported as `Pw`.

## Downloaded

With no `executable`, the host downloads the build of `engine` that this version of the
module is made for, at the first session, into the directory of the module's `browsers`
need. `telo run` answers that need under the application's state directory; elsewhere set
`TELO_HOST_STATE_DIR`, or supply the directory at the import:

```yaml
imports:
  Pw:
    source: oci://ghcr.io/telorun/playwright-local@0.1.0
    needs: { browsers: { path: /var/lib/acme/browsers } }
```

- A session that gives up waiting does not stop the download, and the next one uses it.
- It is fetched through `HTTPS_PROXY` when that is set.
- Replicas may share the directory, on different systems too. Several may download at once;
  the first copy stands.
- Another version of the module may bring another build, which is kept beside the old one.
  Remove a build nothing uses any more.

## A browser that stops answering

A call given up on is not held by it, and nothing it was still opening is left behind. A
browser that has not closed what it was asked to within ten seconds, or has not answered an
open given up on within that time, has its process ended, so it never keeps the application
from stopping or from opening sessions; the next session starts a new one. An open nobody gives up
on fails after 30 seconds with `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE`.

## Installed

`executable` names a browser that is there already, and nothing is downloaded:

```yaml
kind: Pw.Host
metadata: { name: browser }
engine: chromium
executable: chrome                        # Google Chrome, where its installer puts it
---
kind: Pw.Host
metadata: { name: firefox }
engine: firefox
executable: { path: /opt/browsers/firefox/firefox }
```

This is the way on a **machine without network access**. Install Chrome or Edge, or copy a
build over: run a host with no `executable` once on a machine of the same system that has
network, and copy its `browsers` directory. The log line `Downloading the browser.` names
the build's directory. A recent Chrome, Edge or Chromium works; Firefox and WebKit work
only in the builds made for Playwright.

## In a container

A slim image has no browser and lacks the system libraries one needs, so a downloaded
build does not start in it. The error names the first library missing:

```
chromium could not start: this machine lacks libglib-2.0.so.0, which the browser needs.
```

Install the distribution's Chromium, which brings its libraries, and name it:

```dockerfile
FROM telorun/node:<ver>-slim
USER root
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation
USER 1000
```

```yaml
kind: Pw.Host
metadata: { name: browser }
engine: chromium
executable: { path: /usr/bin/chromium }
```

- The container then needs no volume for browsers.
- Run it with an init process (`docker run --init`), which reaps the browser's processes.
- Pages in languages the installed fonts do not cover show boxes; add the font packages.
- Chromium runs without its own sandbox, as containers rarely allow it one. Run it as a
  user with no rights, and limit [where pages go](origins.md) when they are not yours.
