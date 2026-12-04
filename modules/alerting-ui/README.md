# alerting-ui

An alert console page for `ui` pages, over an `alerting` manager.

- `AlertingUi.Admin` — a composite: a filter bar by label and state, the alert groups and the alerts with acknowledge and unacknowledge on each, the timeline of one alert, a silence form with a preview of the alerts it would mute, the silences with an expire action, the receivers and the notification log.
- `AlertingUi.Api` — the JSON routes the console reads and writes, mounted on an `Http.Server`.

Imports `alerting`, `ui` and `http-server`; no core module imports it.

Docs: [console](docs/console.md), [API routes](docs/api.md), [mounting](docs/mounting.md), [who acts](docs/actor.md).
