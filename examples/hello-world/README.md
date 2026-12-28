# I want to run my first Telo program

## What you'll see

One line in the terminal, `Hello from Telo!`, and the program exits. It is the smallest runnable application, so it doubles as a check that your setup works.

## Run it

```
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-world/telo.yaml
```

## Try this

1. Run it and read the greeting. [The test](tests/prints-a-greeting.yaml) runs the manifest to completion and checks it printed exactly that line.

## How it works

The application imports the console module and lists one entry under `targets:`. The kernel runs only what `targets:` names, so that step is the whole program: it invokes `Console.writeLine` with `output` as its input, then there is nothing left to hold the application open and it exits.

## Change it

- Change the `output` text and run it again to see your own line.
- Add a second step under `targets:` and watch the two lines print in order.
- Reach for `Telo.Sequence` when the boot entry needs control flow, scopes or a return value.
