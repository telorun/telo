# I want to define my own resource kind

`custom-kind` adds two notification kinds to Telo in YAML alone, and uses them like built-in ones. There is no controller code, no package and no publish step.

## What you'll see

The app posts two notifications to a webhook receiver it starts itself, then exits. The terminal shows what the receiver got: the generic payload verbatim, and a Slack-shaped `{text}` message the second kind built for you, then one line with both HTTP statuses.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/custom-kind/telo.yaml
```

Nothing else is needed: the receiver is a throwaway server that lives only for the run.

## Try this

1. Run it and read the first received line: `Notify.Webhook` posted the payload you gave it, unchanged. [Test](tests/delivers-to-both-receivers.yaml)
2. Read the second line: `Notify.Slack` was given only `text` and the webhook URL, and the receiver got `{"text": …}`. [Test](tests/delivers-to-both-receivers.yaml)
3. Read the last line: both calls answered `HTTP 200` and the app exited on its own. [Test](tests/delivers-to-both-receivers.yaml)

## How it works

`notify/` is a `Telo.Library` that exports two kinds. `Notify.Webhook` is a `Telo.Definition` with a schema (`url`, `headers`), an `inputType` (`payload`) and a body: one `Http.Request` resource, `invoke:` naming it, and `inputs:` / `result:` translating between the caller's contract and the request's. A non-2xx answer raises.

`Notify.Slack` `extends` it. `base:` is the call to the inherited kind: it fills `url` from the one field Slack needs, `webhookUrl`, and `inputs:` turns `{ text }` into the payload Slack expects. The app imports the library and declares `deploys` and `teamChat` like any other resources.

The app's `demo` sequence declares the receiver in its `with:` scope, so the server starts before the first call and is torn down after the last one. That is why the run exits instead of hanging on a listening port.

## Change it

- Add a `Notify.Discord` kind that extends `Notify.Webhook` and sends `{ content: … }`.
- Make `Notify.Webhook` retry: give its `Http.Request` a retry policy and watch the receiver see the repeat.
- Point `teamChat` at a real Slack incoming webhook.
