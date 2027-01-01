---
description: "Telo is MIT licensed: build, sell, host, modify and embed it freely. The optional hosted platform is source-available under its own licence."
---

# Licensing

Telo is open source under the [MIT License](../../LICENSE). You can use it,
change it, embed it and sell what you build with it. This page is a summary,
not legal advice; the licence texts decide.

## Telo runtime

Everything you need to write, check and run an application is MIT:

- the runtime and the expression engine
- the `telo` command-line tool
- the standard library, and the SDK for writing your own modules
- the editor tooling, including the VS Code extension
- the debug UI and its wire format
- the documentation, the website, the examples and the starters

With it you can:

- build an application and sell it, or run it inside your own company
- host it anywhere, for yourself or for your customers
- modify any part of it and ship your changes, or a product built on them

MIT asks one thing: keep the copyright and licence notice with copies of
Telo's code. The software comes with no warranty.

Your application's own files are yours. Nothing in the runtime depends on the
platform below, so you can build and run applications without it.

Releases published before the runtime became MIT keep the licence they were
published under.

## Telo platform

The platform is a separate, optional set of programs for hosting Telo
applications: the control plane, the agent and the local stack built from
them, Studio and the authoring agent. It lives in
[`telorun/platform`](https://github.com/telorun/platform) under the
[Sustainable Use License](https://github.com/telorun/platform/blob/main/LICENSE).
The source is public ("fair-code"), though not open source in the strict
sense.

You can run it free of charge, modify it, and host your own commercial
products on it. You may not offer the platform itself to others as a managed
service, such as a hosted "Telo as a service", without a commercial licence.
Applications you build are not affected.

For a commercial licence or an enterprise inquiry, write to
[contact@codenet.pl](mailto:contact@codenet.pl). The copyright holder is
CodeNet Sp. z o.o.
