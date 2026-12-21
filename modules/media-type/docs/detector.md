# MediaType.Detector

> Examples assume this module is imported under the alias `MediaType`.

Identifies content from its leading bytes and compares the answer with the
media type it was declared to have. An invocable with no configuration:

```yaml
kind: MediaType.Detector
metadata: { name: sniff }
```

## Inputs

| Input | Type | Required | Purpose |
| --- | --- | --- | --- |
| `input` | bytes, or a stream of bytes | yes | The content to identify. |
| `declared` | string | no | The media type the content was said to have — a `Content-Type` header, a multipart part's type. |

`declared` is compared lower-cased and with its parameters dropped:
`Text/Plain; charset=utf-8` is `text/plain`. It is whatever a client sent, so
it never fails the call: omitting it, passing `application/octet-stream` and
passing text that is not a media type at all (`png`, an empty string, `a/b/c`)
all mean the same thing — nothing was claimed, and the result is what the bytes
prove. Only a literal that is not text is refused, by `telo check`
(`CONTRACT_INPUTS_MISMATCH`).

## Outputs

| Output | Type | Meaning |
| --- | --- | --- |
| `mediaType` | media type | The resolved type, as lower-case `type/subtype` with no parameters. |
| `mislabelled` | boolean | The content contradicts `declared`. |
| `output` | stream of bytes | Every byte of `input`, unchanged and in order. |

`mediaType` is always written in the form a storage or response slot expects —
each side starts with a letter or digit, continues with letters, digits and
`!#$&^_.+-`, and is at most 127 characters long.

## The recognised set

The set is closed and is data: `media-types.json` at the module root. A type is
proven by a signature in its own leading bytes; one built on a container (the
Office types, on ZIP) is also vouched for by the container's signature.

| Media type | Proven by |
| --- | --- |
| `image/png` | the eight-byte PNG signature |
| `image/jpeg` | `FF D8 FF` |
| `image/gif` | `GIF87a` or `GIF89a` |
| `image/webp` | `RIFF` at byte 0 and `WEBP` at byte 8 |
| `application/pdf` | `%PDF-` |
| `application/zip` | `PK` followed by `03 04`, `05 06` or `07 08` |
| `audio/mpeg` (MP3) | `ID3`, or a frame sync: `FF` then one of `E2 E3 F2 F3 FA FB` (ADTS AAC, `FF F1` / `FF F9`, is not MP3) |
| `audio/wav` | `RIFF` at byte 0 and `WAVE` at byte 8 |
| `audio/ogg` | `OggS` |
| `audio/flac` | `fLaC` |
| `audio/mp4` (M4A, M4B) | `ftyp` at byte 4 and the brand `M4A `, `M4B ` or `M4P ` at byte 8 |
| `video/quicktime` | `ftyp` at byte 4 and the brand `qt  ` at byte 8 |
| `video/webm` | the EBML magic `1A 45 DF A3` at byte 0 and the DocType `webm` (`42 82 84 77 65 62 6D`) within bytes 4–64 |
| `video/mp4` | `ftyp` at byte 4 and the brand `isom`, `iso2`, `iso4`, `iso5`, `iso6`, `mp41`, `mp42`, `avc1`, `M4V ` or `dash` at byte 8 |
| `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (`.docx`) | a ZIP archive whose leading entries include `[Content_Types].xml` and one under `word/` |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (`.xlsx`) | the same, with an entry under `xl/` |
| `application/vnd.openxmlformats-officedocument.presentationml.presentation` (`.pptx`) | the same, with an entry under `ppt/` |
| `application/vnd.oasis.opendocument.text` (`.odt`) | a ZIP archive whose first entry, `mimetype`, holds exactly that type |
| `application/vnd.oasis.opendocument.spreadsheet` (`.ods`) | the same |
| `application/vnd.oasis.opendocument.presentation` (`.odp`) | the same |
| `application/vnd.oasis.opendocument.graphics` (`.odg`) | the same |

A signature is a list of byte runs that must all hold, and a run is placed
either at one `offset` or, when its position varies, anywhere `within`
`[start, end]`: the run must lie wholly inside bytes `start` up to (not
including) `end`. The window must fit the 4,096-byte read, and a run declares
exactly one of the two; a data file breaking either fails when the module loads.
Most signatures start at the first byte, so content with anything in front of
it proves nothing.

**Only listed brands are recognised.** An ISO base media file (`ftyp`) with any
other major brand — `heic`, `heix`, `avif`, `avis`, `mif1`, `msf1`, the 3GPP
brands — proves nothing and keeps the type it was declared with, so an image is
never reported as video. The same goes for a Matroska file, whose EBML magic is
WebM's but whose DocType is not: it stays as declared. There is no signature for
`text/*`; a text upload keeps the declared type.

**ZIP entries are read from the start of the archive.** The local file headers
are walked from the first byte, as far as the 4,096-byte window reaches; the
walk ends at an entry written without its size (general-purpose flag bit 3, as
a writer streaming its output does), since the next one cannot be located.

**Where the proof is out of reach, the container vouches.** An Office file whose
telling entry lies past the window or behind such an entry is, declared with its
Office type, reported as that type and not mislabelled — and so is any other ZIP
archive declared the same way. With a generic declaration or none, it is
`application/zip`, because that is all the bytes prove.

## The rule

| `declared` | The bytes prove | `mediaType` | `mislabelled` |
| --- | --- | --- | --- |
| absent, `application/octet-stream`, or not a media type | a type P | P | `false` |
| absent, `application/octet-stream`, or not a media type | nothing | `application/octet-stream` | `false` |
| D | D, or the container D is built on | D | `false` |
| D | a type P built on D | P | `false` |
| D | another type P | P | `true` |
| D, a type in the set | nothing | `application/octet-stream` | `true` |
| D, a type not in the set | nothing | D | `false` |

Read as examples:

- PNG bytes declared `image/jpeg` → `image/png`, mislabelled.
- A `.docx` declared with its Office Open XML type → that type, not mislabelled.
- A `.docx` declared `application/zip` or `application/octet-stream` → the Office
  Open XML type, not mislabelled.
- Plain text declared `text/plain` → `text/plain`, not mislabelled. No signature
  exists for text, so the label is all there is and it is taken as given.
- Random bytes declared `image/png` → `application/octet-stream`, mislabelled: a
  PNG would have proven itself.
- An MP3 declared `application/octet-stream` or `text/plain` → `audio/mpeg`
  (the second mislabelled).
- A WebM file declared `video/mp4` → `video/webm`, mislabelled.
- A HEIC image declared `image/heic` → `image/heic`, not mislabelled: the set
  has no signature to contradict it.
- PNG bytes with nothing declared → `image/png`.
- PNG bytes declared `png` → `image/png`, not mislabelled: an unreadable label
  is no label.

So `mislabelled: false` means "nothing in the bytes contradicts the label", not
"the label was verified": a type outside the set is never verified.

## Refusing

The detector never refuses, and declares no error codes. A caller that accepts
only some types checks two things, in this order:

1. `mislabelled` — refuse, whatever the type: the sender described the file
   wrongly.
2. `mediaType` against its own accept list — refuse a type it does not handle.

```yaml
- name: sniffed
  inputs:
    input: !cel "inputs.content"
    declared: !cel "inputs.contentType"
  invoke: !ref sniff
- name: refuseMislabelled
  if: !cel "steps.sniffed.result.mislabelled"
  then:
    - name: mislabelled
      throw: { code: UPLOAD_MISLABELLED, message: The file is not what it was sent as. }
- name: refuseUnwanted
  if: !cel "!(steps.sniffed.result.mediaType in ['image/png', 'image/jpeg', 'application/pdf'])"
  then:
    - name: unwanted
      throw: { code: UPLOAD_TYPE_NOT_ACCEPTED, message: That kind of file is not accepted. }
```

Checking the accept list alone is not enough when it holds a type outside the
set: `text/plain` is returned for any bytes declared `text/plain` that carry no
known signature.

## Reading and the output stream

- **At most 4,096 leading bytes are inspected, before the call returns.** Bytes
  held whole are not read at all beyond that window. A stream is pulled chunk
  by chunk until 4,096 bytes are held or it ends, so the call waits for that
  much of the source and no more.
- **`output` is the whole input.** It yields the chunks already pulled, as they
  arrived, then the rest of the source as it is consumed. Bytes held whole come
  back as one chunk.
- **Use `output` in place of `input`.** A stream handed in has been read from;
  what follows the detector reads `output`.
- **A source failure is raised as it arrived** — from the call when it happens
  inside the window, from `output` when it happens later.
- **Stopping early releases the source.** A consumer that stops reading
  `output`, or never starts, releases the stream that was handed in.
- **A stream must yield bytes.** A chunk that is anything else, or an `input`
  that is neither bytes nor a stream, fails with `ERR_INPUT_INVALID`.
