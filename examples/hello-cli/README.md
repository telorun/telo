# I want to write a command-line program

`hello-cli` is a small program written as a manifest. It greets people by a positional name and flags, lists what it accepts when you pass `--help`, and asks you one question at the terminal. Every input has a default, so it runs with nothing set up.

## What you'll see

Lines of greeting printed to the terminal, then the prompt `Favourite language? `. Whatever you type comes back as `<answer> it is.`; press enter with no answer and it says `Telo it is.`. Then the program exits.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-cli/telo.yaml
```

Pass arguments after the path, and ask for the usage with `--help`:

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-cli/telo.yaml Ada --also Grace -a Linus --greeting Hi --shout
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-cli/telo.yaml --help
```

## Try this

1. Greet three people at once, in capitals, with another word: give the name `Ada`, the extra names `Grace` and `Linus`, the greeting `Hi` and the shout switch, and read `HI, ADA!` to `HI, LINUS!`. The test supplies these values by name to the program, which is what the flags in "Run it" set. [Test](tests/greets-by-name-and-flags.yaml)
2. Answer the question: type `Rust` at the prompt and read `Rust it is.`. [Test](tests/answers-the-question.yaml)
3. Press enter at the prompt with no answer and read `Telo it is.`. [Test](tests/falls-back-when-unanswered.yaml)

## How it works

Each input is a `variables:` entry bound to the command line with `arg:` — a positional name, a repeatable flag with a short alias, and a boolean switch with its `--no-` form. `name` and `shout` also fall back to the environment variables `GREET_NAME` and `GREET_SHOUT`. The command line belongs to the application: Telo reads everything after the manifest against those bindings, refuses what is not declared, and builds `--help` from the declarations.

The three `targets:` run in order. The first builds one line per person with a CEL expression over `variables` and prints it with `Console.writeLine`. The second, `Console.readLine`, writes the prompt and waits for a line. The third reads that line as `steps.ask.result.value` and prints the reply, using `Telo` when the line is empty.

The tests start the program with `App.Instance` and talk to it over a `Channel`: wait for the prompt, send a line, read the reply.

## Change it

- Add a `--language` flag with a default, and skip the question when it is given.
- Add an `enum` or `minLength` to a variable and see how the usage and the refusal change.
- Ask a second question and print both answers.
