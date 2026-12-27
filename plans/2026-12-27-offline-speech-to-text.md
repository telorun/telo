---
status: draft
priority: medium
depends-on: []
packages:
  [
    kernel,
    analyzer,
    sdk,
    cli,
    packages/oci-client,
    modules/speech-to-text,
    modules/whisper,
    modules/whisper-model,
    modules/whisper-models,
    .github,
    docs,
  ]
refinement: not-started
---

# Offline speech to text, and module layers streamed through disk

## Problem

**Telo cannot transcribe audio.** No published module takes a recording and returns its text. An author with a voicemail, a meeting recording or a voice message has to run a separate service, or start a command-line tool through `Shell` and parse what it prints. OCR has no such gap: `Ocr.Recognizer` is the contract, `tesseract` the offline engine, and each language is a module.

**A model cannot be delivered as a module either.** OCR models are a few megabytes; useful speech models are 60 MB to 1 GB, and three parts of Telo assume files are small:

- **Unpacking holds the layer in memory several times over.** Repeating today's steps on files of random bytes peaked at 0.8 GB for a 150 MB layer, 2.8 GB for 550 MB and 8 GB for 1.6 GB. `telo install` of a good model would be killed on a small server or in a container.
- **Packing does the same, twice.** The layer is compressed once to compute its digest and again to push it: 20 s each time for 550 MB, 68 s for 1.6 GB. The upload is one request with no second attempt.
- **`sources:` cannot stage a model.** It reads only `tar.gz` archives, while the models are published as plain files. It refuses a download over 512 MiB, which `large-v3-turbo-q5_0` (574 MB) exceeds, and one that takes longer than 5 minutes.

```yaml
sources:
  model:
    version: 5359861c739e955e79d9a303bcbc70fb988958b1
    purl: pkg:huggingface/ggerganov/whisper.cpp
    url: https://huggingface.co/ggerganov/whisper.cpp/resolve/{version}/{upstream}
    archive: tar.gz # the only accepted value, and false: the URL is the model itself
```

The two halves are one feature. Without streaming, the models that transcribe well cannot be installed where people run Telo.

## Constraints

None.

## Surface

**Added**

- `oci://ghcr.io/telorun/speech-to-text` (`SpeechToText`) — the engine-neutral contract.
- `SpeechToText.Transcriber` — abstract `Telo.Operation`. Input `audio` (bytes or a byte stream) and `language?`; output `text`, `language`, `duration`, `segments[]` (`start`, `end`, `text`).
- `ERR_UNSUPPORTED_AUDIO`, `ERR_AUDIO_TOO_LARGE`, `ERR_UNSUPPORTED_LANGUAGE`, `ERR_TRANSCRIPTION_OVERLOADED`, `ERR_TRANSCRIPTION_ENGINE_FAILED`, `ERR_TRANSCRIPTION_LIMIT_EXCEEDED` — the contract's failures.
- `oci://ghcr.io/telorun/whisper` (`Whisper`) — the offline engine.
- `Whisper.Transcriber` — extends `SpeechToText.Transcriber`. Keys `model`, `threads`, `concurrency`, `queueLimit`, `maxTranscriptionTime`, `maxAudioBytes`, `maxAudioDuration`, `voiceActivityDetection`; extra call input `prompt?`.
- `ERR_WHISPER_MODEL_INVALID` — the model file cannot be loaded; raised at boot.
- `oci://ghcr.io/telorun/whisper-model` (`WhisperModel`) — `WhisperModel.Model` with one key, `file`. `whisper` re-exports it, so authors write `Whisper.Model`.
- `oci://ghcr.io/telorun/whisper-models/<name>` — one module per model, `<name>` being `tiny-q5_1`, `base-q5_1`, `small-q5_1`, `medium-q5_0`, `large-v3-turbo-q5_0` or `large-v3-q5_0`. Each exports one instance, `model`.
- `native:` name `whisper-engine` — the engine program, a directory per platform.
- `.github/workflows/whisper-engine.yml` and release tags `whisper-engine-v<whisper.cpp version>-<revision>` — build and hold the engine archives.
- `<cache root>/spool/` — where a layer is held while it is downloaded or packed.
- `ERR_MODULE_LAYER_WRITE_FAILED` — the disk is full or failing while a layer is stored; names the path, the bytes needed and `TELO_CACHE_DIR`.
- One progress line, naming the module and size, for a layer over 50 MiB.

**Changed**

- `sources.<name>.archive` — optional. Without it the URL is the file itself, and an entry takes `upstream`, `sha256` and `executable`, never `member`.
- `SOURCE_ENTRY_INVALID` — also reported for `member`, `executable: true` or a directory entry on a source without `archive`.
- `sources:` limits — a download may be 4 GiB (was 512 MiB) and extract to 8 GiB (was 2 GiB). It fails after 60 s without a byte or 1 h in all (was 5 min in all).
- Layer download — resumes after a dropped connection instead of failing.
- Layer upload — attempted up to three times instead of once.
- `kernel/specs/module-artifact.md` §3.3 and §5 — the verification order below.
- `telo package` — refuses a compressed payload over 1 GiB for macOS packages and Windows desktop apps, naming the platform.

**Removed**

None.

## Vocabulary

`+0 −0`; one term widened.

**`sources.<name>.archive` becomes optional**

- **Need:** the Problem manifest. No `sources:` block can name a file that is not inside an archive.
- **Existing vocabulary:** loses. Re-hosting each model as `tar.gz` on our own releases puts a copy nobody can check between the pin and upstream, and every other module with a plain file would have to do the same.
- **A module:** loses. `sources:` is read by the release tooling and by a kernel on a source checkout, before any module runs.
- **Another value (`archive: none`) or key (`format: raw`):** loses. The first is a value saying that its key does not apply; the second is a second switch beside `archive`.
- **Replacing a term:** nothing to replace.
- **Future uses:** an embedding or reranking model in a local inference module; a single `.wasm` or `.ttf` attached to an upstream release; a published word list or time zone table.
- **Editor:** completion, hover and the missing-key diagnostic come from the generic reader of the built-in document schemas. No new work.

## Impact

- **Performance:** none at run time; an install writes the compressed layer to disk before unpacking it, in exchange for memory that no longer grows with the layer.
- **Complexity:** one spool-and-verify path in each kernel, one Rust engine program with its own build workflow and six platform archives, and ten small modules, six of them generated.

## Solution

### Transcribing

`SpeechToText.Transcriber` is what an application types a slot against; the engine is chosen where the resource is declared. `audio` takes bytes or a stream, so an upload is piped in without buffering an hour of WAV. `language` is a hint, and omitting it means detect. The result is the whole text, the language, the length of the audio, and segments in order with offsets from its start. Silence is a success with empty text and no segments.

A caller bounds a call with the step's `timeout:`, as with OCR. `ERR_TRANSCRIPTION_OVERLOADED` is the one code marked `retryable: true`, because it is raised before the audio is read. Unsupported audio, size, language and time-limit failures are marked `retryable: false`. An engine failure is unmarked, since a stream may already be consumed.

### The engine

`Whisper.Transcriber` loads its model at start and holds it once.

| Key | Default | Bounds |
|---|---|---|
| `model` | required | a `WhisperModel.Model` |
| `threads` | cores the process may use ÷ `concurrency`, at most 8 | 1–256, per transcription |
| `concurrency` | 1 | 1–32 |
| `queueLimit` | 10 | at least 0 |
| `maxTranscriptionTime` | 1h | 1s–24h, counted from when the engine starts the call |
| `maxAudioBytes` | 268435456 | at least 1 |
| `maxAudioDuration` | 2h | 1s–24h |
| `voiceActivityDetection` | true | boolean |

`prompt` gives the engine names and vocabulary to expect. It is an input of this kind and not of the contract, since an engine without prompts would have to ignore it.

Whisper invents text over silence, so speech detection is on by default and its small model ships with the engine. It can be turned off because a detector may drop singing or very quiet speech.

**whisper.cpp runs in a child process**, a program of our own shipped as a native file. A crash in native code then fails the calls in flight, never the application. The program is a Rust crate in `modules/whisper/rust`, its own Cargo workspace so that ordinary Rust CI does not build whisper.cpp. It reads work on its standard input and exits when that closes, so it cannot outlive its owner.

- **Platforms:** Linux, macOS and Windows, each on amd64 and arm64, CPU only. The Linux program is fully static, so one file serves glibc, slim and Alpine images with nothing to install.
- **Processor levels:** each amd64 directory holds builds for x86-64-v2, v3 and v4; Linux and Windows arm64 hold a baseline and one with dot-product and half-precision instructions. The baseline build reports which one to use.
- **Stopping:** a cancelled or timed-out call settles at once and the engine is told to abort. If it has not confirmed in 30 s, the process is killed and replaced. Queued calls wait for the replacement, their audio still unread.

**Formats are recognised by content**, never by file name: WAV, MP3, FLAC, OGG (Vorbis, Opus), WebM and MKV (Opus, Vorbis), and MP4 or M4A (AAC-LC). That covers browser recordings and phone memos as uploaded. Anything else is `ERR_UNSUPPORTED_AUDIO`, naming what was found. Decoding uses Symphonia and libopus inside the engine. Their notices, and those of whisper.cpp and the speech detector, ship with the module; Symphonia's MPL-2.0 requires saying where its source is.

**Building and pinning** follow the SQLite musl addons. A workflow run by hand attaches one archive per platform to a dedicated release that is never replaced. The module's `sources:` pins each file, names the crate under `build:`, and lists the bundled components under `contains:`. `telo release check` then fails when the crate moves without a rebuild.

### The models

| Module | Download |
|---|---|
| `tiny-q5_1` | 32 MB |
| `base-q5_1` | 60 MB |
| `small-q5_1` | 190 MB |
| `medium-q5_0` | 539 MB |
| `large-v3-turbo-q5_0` | 574 MB |
| `large-v3-q5_0` | 1081 MB |

All are multilingual and named as upstream names them. The modules are generated from one table by a script, as the OCR languages are. Each exports its instance as `model`, so changing models is changing one import source. The docs suggest `base-q5_1` to start with and `large-v3-turbo-q5_0` for accuracy, and state no speed or accuracy figure we have not measured.

A fine-tuned model, an English-only one or a full-precision one is a `Whisper.Model` whose `file` is a path on the machine.

### Layers through disk

**Download.** The blob is streamed into the spool and hashed as it arrives. On a mismatch it is deleted, with nothing decompressed. It is then extracted in one pass into the private directory that already precedes every tree. Each path is checked before it is written, and symbolic links are created last, once every link has passed the link rule. `integrity` is computed as files are written and checked before the directory takes its final name. The spool file is then deleted.

The spec changes to match. A runtime must not decompress unverified bytes and must not publish a tree whose integrity was not verified; today it must verify integrity before extracting anything. An implementation that verifies everything in memory first still conforms.

**Interruptions.** A download that receives nothing for 60 s, or drops, resumes from the received byte. It gives up after three attempts in a row that gain nothing. A digest mismatch is never retried, and the order in which mirrors are asked does not change.

**Publishing.** A layer is packed once into the spool, giving its digest, size and integrity together, and that same file is uploaded. Compressed bytes stay identical to today's, so published digests and pins do not move.

**The spool** lives in the cache root and never in the system's temporary directory, which is often memory. Each new file also clears any left untouched for 24 h by a crash.

**Who gets it:** `telo install`, `telo run`, `telo publish`, `telo release stage`, `telo package`, staging on a source checkout, and the Rust kernel's download, unpacking and staging. Manifest and `sbom` layers stay in memory, being small.

### Proven first

Three things the engine relies on are proven in its crate before anything is built on them. Each has its outcome decided:

- **Several transcriptions over one loaded model.** If whisper.cpp does not allow it safely, the engine runs one process per slot. Memory then grows with `concurrency`, the docs say so, and no key changes.
- **A fully static Linux build with threads.** If it cannot be made stable, Linux ships a glibc and a musl directory, each needing only what its platform promises.
- **Opus inside WebM through Symphonia and libopus.** If the pair does not work, the engine reads the WebM container itself and hands the packets to libopus.

The licence of the speech-detection model is confirmed before it is shipped. If it does not permit redistribution, the engine detects silence by signal level, under the same key.

### Documentation and release

README and `docs/` for `speech-to-text`, `whisper` and `whisper-model`, a generated README per model, the native-files guide (plain files and the new limits), `modules/CLAUDE.md`, the authoring primer, and an entry in `docs/guides/what-you-get.md`. `telo-workspace.yaml` lists the model family. Floors are measured, and each released unit gets its fragment.

### Verify

- Installing `large-v3-q5_0` stays under 300 MB of resident memory on both kernels.
- Cutting the connection midway resumes from the received byte; killing the process midway and running again leaves no partial tree.
- A blob with one altered byte is refused before anything is decompressed; a layer with wrong contents never appears under its final name.
- Every existing module packs to the same `blob` digest as before.
- A full disk reports `ERR_MODULE_LAYER_WRITE_FAILED` with the path and bytes needed.
- A `sources:` block without `archive` stages and pins a file; `member` beside it is `SOURCE_ENTRY_INVALID` in `telo check` and in both kernels.
- The engine transcribes on bare Alpine and on `node:24-slim` with nothing installed.
- One spoken sample per listed container and codec transcribes; HE-AAC is `ERR_UNSUPPORTED_AUDIO`.
- A silent file returns empty text and no segments.
- Killing the engine mid-call fails the calls in flight, and the next call succeeds.
- A cancelled call settles at once, and its slot is free within 30 s.
- A consumer typed against `SpeechToText.Transcriber` passes `telo check` and runs with `Whisper.Transcriber`.

## Decisions

- **`speech-to-text` and `Transcriber`** — the category's common name and the operation's. `transcription` also fits documents, and `speech` would later hold synthesis too.
- **Buffered result only** — partial output needs its own failure rules and can be added as a separate kind. Live microphone transcription revises its results, so it is a different contract.
- **No confidence and no word timings in the contract** — engines' confidence figures cannot be compared, and whisper.cpp marks its token times experimental. Both can be added without a break.
- **A child process, not a Node addon** — whisper.cpp aborts its process on internal failures, which in an addon takes the application down.
- **Our own build, not published prebuilds** — the most complete one we found has no Alpine build, and its Linux binary needs `libgomp`, which slim images lack.
- **Decoding inside the engine** — refusing WebM and M4A would reject the most common recordings, and a separate module would pass raw samples through the application. FFmpeg's LGPL duties do not suit a static program.
- **No model in the engine module** — everyone using another model would download it too.
- **A separate `whisper-model` module** — a model module importing the engine would be republished with every engine release, and users would download the same bytes again.
- **No translation to English** — the contract returns the spoken language; a translated result would contradict `language`.
- **Verify the whole blob, then extract** — extracting while downloading hands unverified bytes to the decompressor and cannot resume.
- **One upload request, not chunks** — GitHub's registry documents limits of 10 GB per layer and 10 minutes per upload, which these files fit.
- **The Rust kernel is included** — otherwise the same module would need several times its size in memory on one kernel only.
- **No hosted backend here** — it shares no code with the Whisper modules. One whose models return timestamps fits the contract unchanged.

## Complete example after the change

A library that turns a recording into subtitle lines, offline. It works from any holder of a recording: a route, a queue worker or an agent's tool.

```yaml
kind: Telo.Library
metadata: { name: Subtitles, version: 1.0.0 }
imports:
  Whisper: oci://ghcr.io/telorun/whisper
  Model: oci://ghcr.io/telorun/whisper-models/large-v3-turbo-q5_0
exports: { resources: [subtitle] }
---
kind: Whisper.Transcriber
metadata: { name: transcriber }
model: !ref Model.model
concurrency: 2
maxAudioDuration: 1h
---
kind: Telo.Sequence
metadata: { name: subtitle }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [recording]
    properties:
      recording: { x-telo-type: Telo.Bytes }
steps:
  - name: transcript
    invoke: !ref transcriber
    inputs:
      audio: !cel "inputs.recording"
      language: pl
      prompt: Telo, Studio, manifest
outputs:
  text: !cel "steps.transcript.result.text"
  lines: !cel "steps.transcript.result.segments.map(s, {'from': s.start, 'to': s.end, 'text': s.text})"
```

Changing the model is changing the `Model` import. A model of your own is a resource instead, given to `model:` as `!ref callCentre`:

```yaml
kind: Whisper.Model
metadata: { name: callCentre }
file: !cel "variables.modelFile" # a variable typed Telo.HostPath
```
