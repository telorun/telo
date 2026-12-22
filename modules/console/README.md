# Console

Direct access to the process's standard streams. Useful for CLI-style manifests, interactive demos, and tests that want to print without a logger layer.

## Why use this

- **Stdout and stdin primitives** — `WriteLine` and `ReadLine` for line-oriented I/O, `Write` for text or bytes exactly as given; no logger between you and the terminal.
- **Stream sink** — `WriteStream` drains any `Stream<string | Uint8Array>` straight to stdout; producers own framing.
- **Loading animations** — `StreamWait` animates a single-cell spinner while the next stream blocks, then forwards every byte unchanged.
- **TTY-aware markup** — a small `{style content}` syntax renders to ANSI on a TTY and strips to plain text otherwise; one source string, right thing happens at the sink.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Console.WriteLine` | Write a templated string to stdout, followed by a newline. |
| `Console.Write` | Write one string or byte chunk to stdout exactly as given — no newline, no markup. |
| `Console.ReadLine` | Write a prompt and read a single line from stdin. |
| `Console.WriteStream` | Drain a `Stream<string \| Uint8Array>` to stdout. |
| `Console.StreamWait` | Animate a one-cell spinner while waiting for the first item of an input stream, then forward the stream verbatim. |

## Exported instances

`WriteLine`, `Write` and `ReadLine` are config-free, so the library also ships ready-made singletons via `exports.resources`. Reference them directly with `!ref Console.<name>` instead of declaring your own instance — no boilerplate, one shared console per import:

| Export | Kind | Use |
| --- | --- | --- |
| `Console.writeLine` | `Console.WriteLine` | shared stdout line writer |
| `Console.write` | `Console.Write` | shared raw stdout writer (text or bytes, as given) |
| `Console.readLine` | `Console.ReadLine` | shared stdin line reader |

```yaml
kind: Telo.Application
metadata: { name: Hello, version: 1.0.0 }
imports:
  Console: oci://ghcr.io/telorun/console@0.12.0
targets:
  - invoke: !ref Console.writeLine
    inputs:
      output: "Hello!"
```

Reach for the `Console.WriteLine` / `Console.Write` / `Console.ReadLine` **kinds** directly only when you want a distinctly-named instance of your own; for the common case the exported singleton is all you need.

## Example

```yaml
kind: Telo.Sequence
metadata:
  name: Greeter
steps:
  - name: Ask
    invoke: { kind: Console.ReadLine }
    inputs:
      prompt: "Name: "
  - name: Greet
    invoke: { kind: Console.WriteLine }
    inputs:
      output: !interpolate "Hello, ${{ steps.Ask.result.value }}!"
```

## Console.WriteLine

Writes `inputs.output` to stdout followed by a newline. Pass `output` via the step's `inputs:` so its CEL (`!cel`, `!interpolate` holes) resolves against the caller's scope (variables, secrets, resource snapshots, and — inside a `Telo.Sequence` — `steps.<name>.result`).

```yaml
- name: Greet
  invoke: { kind: Console.WriteLine }
  inputs:
    output: !interpolate "Hello, ${{ steps.Ask.result.value }}!"
```

## Console.Write

Writes `inputs.output` — a string or a `Telo.Bytes` value — to stdout exactly as given. A string is encoded as UTF-8; bytes are written unchanged. No newline is added, and **no markup is interpreted**: `{green x}` prints as `{green x}` and `a\\b` keeps both backslashes. Returns the value it wrote. Bytes need the JavaScript controller — the default on the Node.js kernel; the Rust controller writes text only (see [Runtimes](#runtimes)).

```yaml
- name: Show
  invoke: !ref Console.write
  inputs:
    output: !cel "steps.Run.result.stdout"
```

Use it instead of `WriteLine` whenever the text is not markup you wrote yourself: command output, file contents, JSON, anything that may legitimately contain `{`, `}` or `\`. `WriteLine` and `WriteStream` run every string through the markup renderer, which unescapes `\\` and `\{` and, when the output is piped, strips anything that parses as a known style tag — so that text would reach stdout silently altered. Use it instead of `WriteStream` when you hold one value rather than a stream, or when you are writing a stream's items one at a time from a per-item handler.

## Console.ReadLine

Reads a single line from stdin. Pass `prompt` via the step's `inputs:`. The prompt is written to stdout character-for-character — no trailing newline, no auto-appended `: ` — so the caret stays on the same line wherever you put it.

```yaml
- name: AskName
  invoke: { kind: Console.ReadLine }
  inputs:
    prompt: "What's your name? "
```

The captured value surfaces as `steps.<name>.result.value`. Markup tags inside `prompt` are rendered at write time. On a TTY, `prompt: "{cyan you} > "` shows the label in cyan; piped to a file the same prompt is plain text.

## Console.WriteStream

Drains a `Stream<string | Uint8Array>` to stdout. Strings go through Node's native UTF-8 path; `Uint8Array` chunks pass through unchanged. No newline policy — producers control framing.

```yaml
kind: Console.WriteStream
metadata:
  name: Stdout
```

Inside a `Telo.Sequence`, wire an upstream stream to the resource's `input`:

```yaml
- name: Print
  invoke: !ref Stdout
  inputs:
    input: !cel "steps.SomeProducer.result.output"
```

`WriteStream` pairs naturally with text producers like `RecordStream.ExtractText` (`Stream<string>`) and with byte-producing codecs like `Ndjson.Encoder` / `Sse.Encoder` / `Octet.Encoder` (`Stream<Uint8Array>`).

## Console.StreamWait

Stream passthrough that animates a single-cell frame sequence on stdout while waiting for the first item from its input, then clears the cell and forwards every item unchanged. Useful for "loading" indicators in CLI flows where the next step is a stream that has measurable startup latency (HTTP requests, AI completions, file reads, queue drains).

```yaml
kind: Console.StreamWait
metadata:
  name: ChatSpinner
prefix: "{magenta.bold ai}  > "
```

```yaml
- name: Spin
  invoke: !ref ChatSpinner
  inputs:
    input: !cel "steps.SomeProducer.result.output"
- name: Print
  invoke: { kind: Console.WriteStream }
  inputs:
    input: !cel "steps.Spin.result.output"
```

Every byte emitted by `StreamWait` flows through its output stream — the resource never writes to stdout directly. The downstream sink (typically `Console.WriteStream`) is the sole writer, so there's no two-writer race.

### Reserved-cell mechanics

The animation occupies one cell, reserved by the head of the output:

```text
prefix       -> written verbatim (with markup rendered if TTY)
' \b'        -> reserve the next column with a space, park the cursor on it
frames[0]+\b -> initial frame, painted immediately (no `intervalMs` blank gap)
... ticks    -> each tick: frame[i] + \b, overwriting the same cell
' \b'        -> clear the cell when first input item arrives
items...     -> every input item forwarded verbatim, starting at the cleared column
```

### Field reference

| Field        | Default                             | Notes                                                           |
| ------------ | ----------------------------------- | --------------------------------------------------------------- |
| `prefix`     | `""`                                | Markup-aware. Must not contain `\n` `\r` `\b` `\x1b`.            |
| `frames`     | braille spinner cycle               | Each frame must be exactly one character (`length === 1`).      |
| `intervalMs` | `80`                                | Tick period. Minimum 16.                                        |

### Caveats

- `\b` cursor parking assumes a TTY-like terminal. Piped output captures the literal `\b` bytes — readable but not visually clean.
- Frames are validated as single-character strings; **terminal cell width** isn't checked. Pick width-1 glyphs (Braille, ASCII, simple punctuation).
- Same goes for `prefix`: control chars are rejected, but multi-cell glyphs aren't validated.

## Markup

Every `Console.*` text path except `Console.Write` runs strings through a tiny chalk-template-style markup parser before writing. On a TTY (`process.stdout.isTTY === true`) tags become ANSI SGR codes; otherwise the markup is stripped to plain text. The manifest author writes one source string; the right thing happens at the sink.

### Syntax

```text
{red error}                 red foreground
{red.bold ERROR}             dot-chained styles
{red.bgWhite warning}        background via bgRed / bgWhite / ...
{#ff8800 highlight}          truecolor hex foreground
{bg#222244 banner}           truecolor hex background
hi {red {bold WORLD}!}       nesting (LIFO)
literal: \{red\} not a tag   escaped braces - backslash also escapes itself
```

### Recognized styles

| Category   | Names                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| Foreground | `black` `red` `green` `yellow` `blue` `magenta` `cyan` `white` `gray` (also `grey`)                              |
| Bright fg  | `brightBlack` `brightRed` `brightGreen` `brightYellow` `brightBlue` `brightMagenta` `brightCyan` `brightWhite`   |
| Background | `bgBlack` `bgRed` `bgGreen` `bgYellow` `bgBlue` `bgMagenta` `bgCyan` `bgWhite` `bgGray` (+ `bgBright<Color>`)    |
| Hex        | `#RRGGBB` (foreground), `bg#RRGGBB` (background)                                                                 |
| Attribute  | `bold` `dim` `italic` `underline` `reverse` `strikethrough`                                                      |

### Behaviour

- **Open-close pairing.** Every `{` opens a tag; the next whitespace separates the style chain from the content; the matching `}` closes the tag. Tags must be balanced and properly nested (LIFO).
- **Unknown styles fall through to literal.** A typo (`{notARealStyle hi}`) or a future grammar addition this implementation doesn't yet recognize renders the entire tag as literal text — the consumer sees what they wrote, no crash.
- **Same-axis nesting reverts to default on inner close.** `{red {green X}} more` emits red, then green, then resets foreground to terminal default (not back to red). Avoid nesting same-axis styles; nest cross-axis instead (`{red {bold X}} more red` is fine — bold and color are independent).
- **CEL coexists.** A `${{ ... }}` hole of `!interpolate` (dollar + double brace) is CEL; `{ ... }` (single brace, no `$`) is markup. CEL evaluation runs first; markup runs at sink write time on the post-CEL string.

### Render targets

- **TTY**: ANSI SGR codes. 16-color baseline + 256-color and truecolor for hex variants.
- **Non-TTY** (piped, redirected): all markup stripped, content emitted verbatim.

Detection happens once per controller invocation, against whichever stream that controller writes to: `ctx.stdout.isTTY` for the JavaScript controllers, the process's own standard output for the Rust ones (see [docs/runtime-rust.md](./docs/runtime-rust.md)). No environment variables, no `--color` flag plumbing required either way.

## Runtimes

`WriteLine`, `Write` and `ReadLine` ship a native Rust controller alongside the JavaScript one, so the Rust kernel can print. The Rust `Write` accepts text only: on the Node.js kernel the napi bridge refuses bytes before the controller runs, failing the dispatch with `ERR_EXECUTION_FAILED`, and the controller refuses any other non-string value with `ERR_OUTPUT_NOT_TEXT`. Which controller runs is decided by the kernel and the import's `runtime:` field — see [docs/runtime-rust.md](./docs/runtime-rust.md).

## Notes

- Intended for the root Application process. When a kernel runs inside a non-interactive environment (a detached container, a Temporal worker), `Console.ReadLine` will block indefinitely — wrap it with an outer sequence that only runs in interactive contexts.
- Output is unbuffered line-by-line. Each `Console.WriteLine` call is a single `stdout.write` of the rendered string + `\n`. Each `Console.Write` call is a single `stdout.write` of the value as given. `Console.WriteStream` writes one chunk per iteration — chunk boundaries are upstream-defined.
- If a manifest needs literal `{` / `}` characters in markup-rendered output, escape them with `\{` and `\}` — or write the text with `Console.Write`, which renders no markup.
