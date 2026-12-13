---
description: "Ask for a picture at the terminal, generate it with an image model and save the bytes to a file, reporting a refusal instead of failing. A complete console application using Ai.Image."
sidebar_label: Image console
---

# A console that draws what you describe

This application prompts for a phrase, generates a picture for it, and saves the bytes to `./image.png` next to wherever you ran it.

> Examples assume the modules are imported under the aliases shown. Kind references follow your own aliases.

```yaml
kind: Telo.Application
metadata: { name: ImageConsole, version: 1.0.0 }
imports:
  Ai: oci://ghcr.io/telorun/ai@<version>
  OpenAI: oci://ghcr.io/telorun/openai@<version>
  Http: oci://ghcr.io/telorun/http-client@<version>
  Fs: oci://ghcr.io/telorun/fs@<version>
  Console: oci://ghcr.io/telorun/console@<version>
secrets:
  openaiApiKey: { env: OPENAI_API_KEY, type: string }
targets:
  - name: ask
    invoke: !ref Console.readLine
    inputs: { prompt: "{cyan.bold describe an image} › " }

  - name: generate
    invoke: !ref draw
    inputs:
      prompt: !cel "steps.ask.result.value"

  - name: save
    when: !cel "size(steps.generate.result.images) > 0"
    invoke: !ref writeImage
    inputs:
      path: ./image.png
      content: !cel "steps.generate.result.images[0].data"

  - name: report
    when: !cel "size(steps.generate.result.images) > 0"
    invoke: !ref Console.writeLine
    inputs:
      output: !cel "'{green ✔} wrote ' + string(steps.save.result.bytesWritten) + ' bytes to ./image.png'"

  - name: refused
    when: !cel "size(steps.generate.result.images) == 0"
    invoke: !ref Console.writeLine
    inputs:
      output: !cel "'{red ✖} no image produced (' + steps.generate.result.finishReason + ')'"
---
kind: Fs.FileWrite
metadata: { name: writeImage }
---
kind: Ai.Image
metadata: { name: draw }
model:
  kind: OpenAI.ImageModel
  model: gpt-image-1
  options: { size: 1024x1024, quality: low }
  request:
    kind: Http.Request
    client:
      kind: Http.Client
      baseUrl: https://api.openai.com/v1
      timeout: 120000
      credential:
        kind: Http.BearerToken
        token: !cel "secrets.openaiApiKey"
```

Run it with the key in the environment, or in a local environment file beside the manifest that the CLI reads:

```bash
OPENAI_API_KEY=sk-... telo run ./telo.yaml
```

## How it works

- **The bytes go straight to the file.** `Ai.Image` returns raw bytes on `images[].data`, and `Fs.FileWrite` takes bytes as `content`, so there is no base64 step and no script in between. With no `cwd`, the path resolves against the process working directory.
- **A refusal is a result, not an error.** When the model declines a prompt it returns `finishReason: content-filter` with an empty `images` array. The `save` and `report` steps are gated on there being an image, and the `refused` step reports the reason, so the run ends normally either way.
- **The key lives on the credential.** `secrets.openaiApiKey` has no default, so a run at a terminal asks for it and any other run refuses before anything starts. It reaches the model only through the `Http.BearerToken` on the client, and being a secret it is redacted from logs.
- **One chain, declared where it is used.** The model, its request, the client and the credential are each used once, so they are written inline in the slot that needs them. Name them (and reference them with `!ref`) when a second model or kind should share the same account.
- **A boot step names what it calls.** A `targets:` entry's `invoke:` takes a `!ref` to a named resource, never an inline declaration, so the file writer is its own document.
