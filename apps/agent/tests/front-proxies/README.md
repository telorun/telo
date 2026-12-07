# A proxy of your own in front

With `--behind-proxy` the machine answers plain HTTP on one address, `127.0.0.1:8080`, and your own proxy has one rule, once: `*.<your domain>` goes there, with `Host` kept. Nothing in your proxy changes for a deploy, an application or a need. A custom domain is added to the same rule, with its certificate.

Each file here is that one rule, for `*.apps.example.com`, and is what the agent's tests run:

| Proxy | File |
| --- | --- |
| nginx | [`nginx.conf`](nginx.conf) |
| Caddy | [`Caddyfile`](Caddyfile) |
| Traefik | [`traefik.yaml`](traefik.yaml), with [`traefik-rule.yaml`](traefik-rule.yaml) as its file provider's |
| HAProxy | [`haproxy.cfg`](haproxy.cfg) |

What each of them says besides where requests go:

- **No limit of a body, and none buffered**: an application archive is up to 100 MiB, and a prepared version up to 2 GiB.
- **Answers are passed on as they come**: logs are followed, and an application's streams are.
- **A wait of at least 130 seconds for an answer**: requests are held while an application that writes alone is replaced (30 seconds) and while the control plane starts (120).
- **Upgrades are passed on**, and a WebSocket is left open.
- **`X-Forwarded-For` holds who asked and nothing that client wrote**, and `X-Forwarded-Proto` is the scheme it asked by.

A proxy in a container has a loopback of its own: give `--behind-proxy` an address of the machine it reaches, and that container's network as `--trusted-proxies`. Only those are believed, and applications never reach the listener.
