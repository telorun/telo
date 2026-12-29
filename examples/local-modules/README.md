# I want to write my own module beside my app

`local-modules` races two modules written next to the app, one in TypeScript and one in Rust, on the same proof-of-work search. Both are imported by relative path and used like the standard library.

## What you'll see

The terminal prints the nonce each module found and how long it took, with the Rust speed-up. The nonce is the same for both; only the time differs.

## Run it

```sh
git clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo
telo run ./examples/local-modules
```

It needs `cargo` installed: the Rust module is compiled on first load. Nothing else is needed.

## Try this

1. Run it and compare the two lines: both modules find the same nonce and the same hash for the same text. [Test](tests/both-miners-agree.yaml)
2. Check that the nonce is right, not just equal: the test compares it with a value computed outside either module (nonce 965 for "Hello, Telo!" at 12 bits). [Test](tests/both-miners-agree.yaml)

## How it works

`pow-ts/` and `pow-rust/` are each a `Telo.Library` with one kind, `Mine`, and its controller beside the manifest. The TypeScript controller is bundled from source when the app loads, so there is nothing to install. The Rust controller is a crate built by `cargo build --release` on first load.

The app imports both by path (`PowTs: ./pow-ts`, `PowRust: ./pow-rust`) and the `race` sequence invokes `PowTs.Mine` then `PowRust.Mine` with the same `text` and `difficulty`. Both kinds take the same inputs, so the kinds are checked like any other: a wrong input fails `telo check`. Each call does all its work at once, because values cross between Node and Rust on every call: Rust pays off on large units of work, not on many tiny calls.

## Change it

- Run it on other input: `telo run ./examples/local-modules "any text" --difficulty 22`. Each extra bit doubles the work.
- Edit `pow-ts/nodejs/src/mine-controller.ts` and run again: no build step.
- Publish one module and change only its import's `source:`.
