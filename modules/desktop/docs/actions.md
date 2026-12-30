# Actions

An action is `{ invoke, inputs? }`: it dispatches any operation or task of the application as an inbound trigger, the way a schedule fires its body. `inputs` are evaluated on each run and checked by `telo check` against its contract.

```yaml
action:
  invoke: !ref Console.writeLine
  inputs: { output: Hello is running }
```

`invoke` is a `!ref` to a declared resource or an inline resource. Each click or menu-item choice is one unit of work, and writes one `desktop.action` record when the action ends: `debug` when it succeeds, `error` with the failure when it does not. The record carries `desktop.action` (`<tray> click` or `<tray> menu item <n>`, also the name of its span while tracing is on), `telo.unit.id`, `telo.unit.outcome`, `telo.unit.duration` and what the action added with `Log.setUnitAttributes`; every line logged during the action carries the same `telo.unit.id`. A failing action leaves the menu usable; the host is not told.

Two operations cover what every tray needs:

- `Desktop.ShowWindow` (`window:` a `Desktop.Window`) shows and focuses it.
- `Desktop.Quit` (`host:` the `Telo.DesktopHost` need) asks the host for the same graceful stop as a termination signal. The host closes the connection, which releases the application's holds.

A `Desktop.ShowWindow` or `Desktop.Quit` can also run from any other trigger, such as a step of a `Telo.Sequence`.
