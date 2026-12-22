---
description: "Telo's licences in plain terms — what is free, what you can build and sell on it, what needs a commercial licence, and which parts are MIT."
---

# Licensing

Telo is free to use, including for commercial work. Almost all of it is MIT:
the runtime, the command-line tool, the editor tooling, the SDK, the standard
library, the documentation and the website. One thing is reserved: you may not
sell Telo's hosted platform — the control plane, the agent, Studio and the
authoring agent, which live in the separate
[`telorun/platform`](https://github.com/telorun/platform) repository — as a service. This page says what that means in plain terms. It is a summary, not legal advice; the licence texts decide.

## What is free

Everything Telo ships is free of charge to download, read, run, modify
and distribute, commercial use included. The software comes with no warranty.

## What you can do

- Build an application on Telo and sell it, or run it inside your own company.
- Host it yourself, on your own servers or in your own cloud account.
- Modify the runtime, the command-line tool and the editor tooling, and ship your changes or your own product built on them.
- Charge your customers for your product, including when it runs on Telo.

## What you cannot do without a commercial licence

You may not offer the **control plane, the agent, Studio or the authoring agent** to other people
as a managed service — a hosted Telo platform, "Telo as a service", or a
backend-as-a-service whose main value to the customer is the functionality of
those components. If you want to do that, contact CodeNet Sp. z o.o. for a
commercial licence (below).

This restriction is about reselling that platform. It does not apply to the
runtime, the command-line tool or the editor tooling, which are MIT, nor to an
application you build that happens to run on Telo.

## Two licences, and why that matters

| Licence | Covers | Why it matters to you |
| --- | --- | --- |
| **MIT** | The runtime that loads, checks and runs your application, the command-line tool, the editor tooling (the VS Code extension included), the debug wire format and debug UI, the standard-library modules you build with, the SDK for writing your own modules, the expression engine, the documentation, the website, the examples and the starters: everything else Telo ships | Anything you write against these, and anything you build on or embed from them, is entirely yours. MIT places almost no conditions on it. |
| **Sustainable Use** ("fair-code") | The hosted platform: the control plane, the agent and the local stack built from them, Studio and the authoring agent | The source is public and free to use, but the resale restriction above applies. |

"Fair-code" and "source-available" mean the same here: you can read and use the
code, but the resale restriction means the Sustainable Use part is not "open
source" in the strict sense. Releases published before the runtime became MIT
keep the licence they were published under.

Your application's own files stay in your repository and are yours. The
platform's programs depend on Telo, never the reverse: nothing MIT depends on
a Sustainable Use program. Every Telo package carries its
own licence text, and so does the platform.

## Contact

Commercial licensing, managed-hosting exemptions and enterprise inquiries:
[contact@codenet.pl](mailto:contact@codenet.pl). The copyright holder is
CodeNet Sp. z o.o.

The licence texts are the [MIT License](../../LICENSE) and the
[Sustainable Use License](https://github.com/telorun/platform/blob/main/LICENSE).
