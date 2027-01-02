---
status: draft
priority: medium
depends-on: []
packages: [modules/codec, modules/ocr, modules/docx, modules/pdf, docs]
refinement: not-ready
---

# Reading the text of PDF and DOCX files, scans included

## Problem

An application that indexes files, answers questions about them or checks what they say needs their text. Today:
- **A DOCX cannot be read.** No kind reads one. An application runs a converter service beside itself and reads the PDF it answers.
- **A scan reads as nothing.** `PDF.Text` answers the text layer only, so a scanned contract is empty text, and a scan pasted into a typed page is missing with no sign of it. `Ocr.Recognizer` reads one image, and nothing says where on the page that image stood.
- **A scanner's hidden text looks exact.** Many scanners store their own recognition invisibly over the picture, or as text under it, and `PDF.Text` answers it as if the document's author had typed it.
- **Nothing says what was recognized.** Text read from an image can hold misread characters, and a caller who shows it as a quotation cannot tell it apart.
- **A filled form reads as an empty one.** `PDF.Text` answers a form's labels and none of the values typed into it, nor text typed onto a page in a viewer.

## Constraints

None.

## Surface

**Added**
- `Codec.TextExtraction` — the contract of an operation reading a document's text: `{ data }` → `{ text, segments, unreadImages }`.
- `segments` — `[{ text, recognized, page?, confidence? }]`, in reading order; `recognized` says the text was read from an image, `confidence` how surely, where that is known.
- `unreadImages` — `[{ page?, message }]`, each place where an image's text is missing, and why.
- module `docx`, kind `Docx.Text` — reads a Word document.
- `recognition` on `PDF.Text` and `Docx.Text` — `{ recognizer, maxImages? }`; the `Ocr.Recognizer` that reads text on images, and the most different images it is given per document, 500 when omitted.
- `Ocr.ImageRecognition` — the shape of `recognition`.
- `@telorun/ocr` — the code export both readers recognize a document's images with.
- `maxUncompressedBytes` on `Docx.Text` — the most the file may unpack to; 104857600 when omitted.
- `ERR_DOCUMENT_UNREADABLE`, `ERR_DOCUMENT_TOO_LARGE`, `ERR_RECOGNITION_UNAVAILABLE` — codes of `Codec.TextExtraction`, beside `ERR_INVALID_INPUT`.

**Changed**
- `PDF.Text` — extends `Codec.TextExtraction` and answers `segments` and `unreadImages` beside `text`, `pages` and `pageCount`. Data that is not a readable PDF is `ERR_DOCUMENT_UNREADABLE` instead of `ERR_INVALID_INPUT`. A blank page adds no line to `text`; `pages` still holds `""` for it. Form values and typed notes are part of the text.

**Removed**
- None.

## Vocabulary

`+0 −0`. None. Every new term is a module's kind, shape, key or code, looked up on the hub.

## Impact

**Performance:** A PDF is read in a thread of its own, so the application keeps answering. Finding the images of a typed page adds about 1 ms, and of a scanned page 0.1 to 0.4 s, with or without a recognizer. With one, each different image also costs about 3 s of drawing and encoding for A4 and 7 s or more for A3, and one recognition; a 100-page scan takes about seven minutes with one engine and about five with two or more. Images of a Word file are not drawn. One canvas at a time per `PDF.Text`, about 35 MB for A4 and at most 100 MB.
**Complexity:** One contract; a DOCX reader over a zip and an XML library; image places, text-free drawing, hidden-text detection and form values in `pdf`, run in a worker thread; one shared library for recognizing a document's images. No service, table or stored state.

## Solution

**One contract, one reader per format.** `Codec.TextExtraction` is an abstract operation that names no format. `PDF.Text` and `Docx.Text` extend it, and a kind over a converter service can too, for `.doc`, `.odt` or exact Word pages. A consumer holds whichever one it is given.
- `text` is the segments joined by a line break.
- A segment carries `page` (1-based) where the format has pages, and never spans two. `recognized` is true when its text was read from an image. `confidence` (0 to 1) says how surely, and is absent when the file's maker recognized it, since nobody knows.
- Text the file shows, on one page and not interrupted by an image, is one segment. Each image's text is a segment of its own, and so is a stretch of a scanner's hidden text. No segment is blank, so a blank page adds none.
- The contract's result is open at its top level, so a kind may answer more: `PDF.Text` keeps `pages` and `pageCount`, and its `page` input. `pages` holds recognized text too.

**Failures.** The first three always fail the same way, so they are marked `retryable: false`:
- `ERR_INVALID_INPUT` — the call is malformed, such as a `page` out of range.
- `ERR_DOCUMENT_UNREADABLE` — damaged, password-protected, or another format.
- `ERR_DOCUMENT_TOO_LARGE` — over a size bound.
- `ERR_RECOGNITION_UNAVAILABLE`, retryable — the document would be left without any text because the recognizer had no capacity or its engine failed.

**Text on images is read by the format's own reader**, because only it knows where an image stands. `recognizer` takes any `Ocr.Recognizer`; its languages are the recognizer's own setting.
- **Four at a time.** Images are drawn or unpacked one by one, each when one of the four is free, so at most four wait encoded. An image refused as overloaded waits for one of the document's others to finish and is asked again. The result is in reading order, and cancelling the call stops them all.
- **A repeated image is recognized once**, counts once, and its text stands at each place, as a typed letterhead's does.
- **An engine failure is asked once more.** After that the image is listed and the rest of the document is read.
- **What is missing is listed.** An image past `maxImages`, in a format or size the recognizer refuses, turned or flipped in a Word file, over its time limit, failed twice, refused for lack of capacity with none of the document's others left to wait for, or met without a `recognizer` is in `unreadImages`. An image on which no text is found adds no segment and is not listed. An image with a scanner's hidden text is not listed and does not count.

The rules live in `@telorun/ocr`, which names no document format, and a page of `ocr`'s docs states them for a reader in another language. Cutting and joining segments stays in each reader.

**In a PDF, one rule covers every page:** text the page shows is kept as the file holds it. Two kinds of text are a scanner's own reading of the image they lie on: text drawn invisibly over an image, and text covered by an opaque image that is painted after it and takes more than half the page. That text is kept, as `recognized` without a `confidence`, and the image is not recognized again. Words under a smaller picture, such as a signature or a stamp, were typed and stay exact. Every other image is drawn without the page's text and recognized, and its text goes in at its height on the page.

| Page | Result |
|---|---|
| Wholly scanned | The image is the page, so all of it is recognized |
| Typed, with a scanned picture | Typed text exact, the picture's text in its place |
| Typed, with a signature or stamp picture over a line | Typed text exact, covered words included; the picture's text in its place |
| Scan with a hidden text layer | The hidden text, marked `recognized`; the image is not recognized |
| Scan with a typed stamp | The stamp kept, the scan recognized |
| Typed, over a background picture | Typed text exact |
| Typed, under a transparent watermark | Typed text exact |
| Filled form, or text typed onto the page in a viewer | Each value and each typed text in its place, exact; a tick box as `☒` or `☐` |

- Touching or overlapping images are one image, since scanners store a page in strips or layers.
- An image is drawn in grey at 300 DPI, or lower so that it has at most 25,000,000 pixels, which keeps it inside Tesseract's default limits.
- An image the page shows through covers nothing.
- A hidden form field is not read.
- A document is read in a worker thread, one per `PDF.Text`, started by the first call and ended with the resource. It draws one image at a time, for all the documents it is reading.

**A DOCX is read in-process**, with nothing to install:

| Content | Result |
|---|---|
| Paragraph | One line |
| Table row | One line, cells separated by a tab |
| List item | Its computed number or bullet before its text, since contracts are cited by clause number |
| Header | Each distinct one Word shows, once, before the body; by section, and in a section first page, odd, even |
| Footnotes, endnotes, then footers | After the body; the mark stays in the text, and footers follow the headers' rule |
| Text box | Once, where it is anchored |
| Tracked changes | As if accepted |
| Image | Its recognized text, after the paragraph it is anchored to, without what a crop hides; sent to the recognizer as stored, so a TIFF or a Windows metafile is listed as not read, and so is a picture the document turns or flips |
| Text formatted as hidden | Not read, as Word does not show it |
| Comments, charts, SmartArt, equations | Not read; the docs say so |

- No segment of a DOCX has a `page`: the file stores none.
- A picture is turned when its placement, with that of a group it stands in, turns it by more than 45 degrees; flipped when either one flips it. It is listed with the message "The picture is turned or flipped in the document", is not sent to the recognizer and does not count towards `maxImages`. A smaller tilt is ignored. The same picture standing upright elsewhere in the file is read there.
- Unpacked size is counted while unpacking, never taken from the archive's own headers. Document type definitions and entities are refused, and an external link is never fetched.

## Examples

### A contract as Word and as a partly scanned PDF

Both files ship in `documents/`. `lease.docx` holds a typed clause list, a table and a pasted scan; `lease.pdf` has one typed page and one scanned page.

```yaml
kind: Telo.Application
metadata: { name: ReadLeases }
imports:
  PDF: ../../modules/pdf
  Docx: ../../modules/docx
  Tesseract: ../../modules/tesseract
  Console: ../../modules/console
targets:
  - name: word
    invoke:
      kind: Telo.Sequence
      steps:
        - name: read
          invoke: { kind: Docx.Text, recognition: { recognizer: !ref ocr }, maxUncompressedBytes: 52428800 }
          inputs: { data: !include-bytes ./documents/lease.docx }
        - name: print
          invoke: { kind: Console.WriteLine }
          inputs: { output: !cel "json({'segments': steps.read.result.segments, 'unreadImages': steps.read.result.unreadImages})" }
  - name: pdf
    invoke:
      kind: Telo.Sequence
      steps:
        - name: read
          invoke: { kind: PDF.Text, recognition: { recognizer: !ref ocr, maxImages: 50 } }
          inputs: { data: !include-bytes ./documents/lease.pdf }
        - name: print
          invoke: { kind: Console.WriteLine }
          inputs: { output: !cel "json({'segments': steps.read.result.segments, 'unreadImages': steps.read.result.unreadImages})" }
---
# English is bundled; another language is one import, such as tesseract-lang/pol.
kind: Tesseract.Recognizer
metadata: { name: ocr }
languages: [!ref Tesseract.eng]
```

`telo run ./read-leases.yaml` prints, laid out here for reading:

```json
{
  "segments": [
    { "text": "1. Term\n1.1. The lease runs for 24 months.\nRent\tEUR 900\nDeposit\tEUR 1,800", "recognized": false },
    { "text": "Signed in Lublin on 4 May 2026.", "recognized": true, "confidence": 0.93 }
  ],
  "unreadImages": []
}
```

```json
{
  "segments": [
    { "text": "Lease agreement\nThe lease runs for 24 months.", "recognized": false, "page": 1 },
    { "text": "Either party may terminate with three months' notice.", "recognized": true, "page": 2, "confidence": 0.71 }
  ],
  "unreadImages": []
}
```

The same PDF read by `{ kind: PDF.Text }` alone:

```json
{
  "segments": [{ "text": "Lease agreement\nThe lease runs for 24 months.", "recognized": false, "page": 1 }],
  "unreadImages": [{ "page": 2, "message": "No recognizer is set" }]
}
```

Had the scanner stored its own hidden text on page 2, both reads would answer it as `{ "text": "Ether party may terrninate with 3 rnonths notice.", "recognized": true, "page": 2 }` and list nothing.

Before, `Docx.Text` did not exist, and the whole answer of `PDF.Text` for the PDF was

```json
{ "text": "Lease agreement\nThe lease runs for 24 months.\n", "pages": ["Lease agreement\nThe lease runs for 24 months.", ""], "pageCount": 2 }
```

After, with `recognition`:

```json
{
  "text": "Lease agreement\nThe lease runs for 24 months.\nEither party may terminate with three months' notice.",
  "pages": ["Lease agreement\nThe lease runs for 24 months.", "Either party may terminate with three months' notice."],
  "pageCount": 2,
  "segments": [
    { "text": "Lease agreement\nThe lease runs for 24 months.", "recognized": false, "page": 1 },
    { "text": "Either party may terminate with three months' notice.", "recognized": true, "page": 2, "confidence": 0.71 }
  ],
  "unreadImages": []
}
```

After, without it, `text` is `"Lease agreement\nThe lease runs for 24 months."`, `pages` and `pageCount` are as before, and `segments` and `unreadImages` as shown above.

A one-page form with the label "Tenant:" filled in as Jan Kowalski and a ticked box before "I have read the rules" gives this segment, where before the text was only `"Tenant:\nI have read the rules"`:

```json
{ "text": "Tenant:\nJan Kowalski\n☒\nI have read the rules", "recognized": false, "page": 1 }
```

### A kind that takes any reader

A library lists what a person should check in a document, whatever its format. Its `extract` slot takes every kind extending the contract:

```yaml
kind: Telo.Library
metadata:
  name: DocumentChecks
  version: 1.0.0
  categories: [Data]
  description: Lists the parts of a document a person should check before relying on its text, such as words read from a scan with little certainty and pictures that could not be read, each with its page.
imports: { Codec: ../../modules/codec }
exports: { kinds: [Doubts] }
---
kind: Telo.Definition
metadata:
  name: Doubts
  description: Reads one document and answers the text read from images with a confidence under a chosen bound or none known, and every picture that was not read, each with its page where the format has pages.
extends: Telo.Operation
schema:
  type: object
  additionalProperties: false
  required: [extract]
  properties:
    extract: { title: Reader, description: What reads the document., x-telo-ref: { kind: Codec.TextExtraction, use: call } }
    minConfidence: { title: Least confidence, description: Recognized text under this is listed., type: number, minimum: 0, maximum: 1, default: 0.8 }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [data], properties: { data: { x-telo-type: Telo.Bytes } } }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [doubtful, missing]
    properties:
      doubtful: { type: array, items: { type: string } }
      missing: { type: array, items: { type: string } }
resources:
  - kind: Telo.Sequence
    metadata: { name: list }
    inputType:
      kind: Telo.JsonSchema
      schema: { type: object, required: [data], properties: { data: { x-telo-type: Telo.Bytes } } }
    steps:
      - name: read
        invoke: !cel "self.extract"
        inputs: { data: !cel "inputs.data" }
    outputs:
      doubtful: !cel >-
        steps.read.result.segments.filter(s, s.recognized && s.?confidence.orValue(0.0) < self.minConfidence)
          .map(s, (has(s.page) ? 'page ' + string(s.page) + ': ' : '') + s.text)
      missing: !cel >-
        steps.read.result.unreadImages.map(u, (has(u.page) ? 'page ' + string(u.page) + ': ' : '') + u.message)
invoke: !ref list
inputs: { data: !cel "inputs.data" }
```

An application imports it and gives it a reader:

```yaml
kind: Telo.Application
metadata: { name: CheckLease }
imports:
  Checks: ./document-checks
  PDF: ../../modules/pdf
  Tesseract: ../../modules/tesseract
  Console: ../../modules/console
targets:
  - name: check
    invoke:
      kind: Telo.Sequence
      steps:
        - name: doubts
          invoke:
            kind: Checks.Doubts
            extract: { kind: PDF.Text, recognition: { recognizer: { kind: Tesseract.Recognizer, languages: [!ref Tesseract.eng] } } }
          inputs: { data: !include-bytes ./documents/lease.pdf }
        - name: print
          invoke: { kind: Console.WriteLine }
          inputs: { output: !cel "steps.doubts.result.doubtful.join('\\n')" }
```

```
$ telo run ./check-lease.yaml
page 2: Either party may terminate with three months' notice.
```

With `extract: { kind: PDF.Rasterizer }`, `telo check` refuses the slot with `REFERENCE_KIND_MISMATCH`.

### Refusals

`recognition` without its recognizer, in the first example as `recognition: { maxImages: 5 }`:

```
$ telo check ./read-leases.yaml
read-leases.yaml:24:50  error  PDF.Text: /recognition/recognizer is required
  SCHEMA_VIOLATION
```

The first example with a password-protected `lease.docx`, with one that unpacks past the limit, and with one that is only a scan, while the recognizer's queue is full:

```
$ telo run ./read-leases.yaml
ERR_DOCUMENT_UNREADABLE: the document is password-protected

$ telo run ./read-leases.yaml
ERR_DOCUMENT_TOO_LARGE: the document unpacks to more than 52428800 bytes (maxUncompressedBytes)

$ telo run ./read-leases.yaml
ERR_RECOGNITION_UNAVAILABLE: the recognizer has no capacity for the document's images
```

With the full queue and `lease.pdf` as it is, the call succeeds, because page 1 has text. A plain `retry:` does not repeat it, and the answer lists what is missing:

```json
{
  "segments": [{ "text": "Lease agreement\nThe lease runs for 24 months.", "recognized": false, "page": 1 }],
  "unreadImages": [{ "page": 2, "message": "The recognizer has no capacity" }]
}
```

`PDF.Text` given a file that is not a PDF. Before, then after:

```
ERR_INVALID_INPUT: data is not parseable as a PDF
ERR_DOCUMENT_UNREADABLE: data is not a readable PDF
```

## Decisions

- **In-process, not a converter service.** A service such as Gotenberg also reads older formats and gives exact pages, and asks everyone running the smallest application to install and keep a second program. It stays possible behind the same contract.
- **The reader merges recognized text, not a composed library or a sequence.** Only the reader knows an image's place, and composing it outside would need every image's position in the contract. What is the same for every format is shared code, in `ocr`: it owns the meaning of the recognizer's codes, and `codec` would have to learn them.
- **Every image without a scanner's hidden text is recognized; there is no threshold.** Recognizing a page only when it has little text misses a scan pasted into a typed page. Skipping small images would drop a stamp or a reference number unasked; small repeated marks cost one recognition.
- **A contract in `codec`, not one shared kind.** A kind choosing its format by media type would import every format. `Codec.Extraction` is not widened: it answers typed fields named by its settings, a different promise.
- **Recognized text is marked per segment**, by `recognized`. A confidence alone would leave a scanner's own hidden text looking exact; a flag on the whole document would put a doubt on typed text; a three-valued origin would make every consumer join two values to ask its one question.
- **Hidden text is kept, and its image not recognized again.** A recognizer without the document's language, or a page lying on its side, gives noise, and nothing tells that noise from a better reading. Dropping the scanner's text for it would lose what reads today. A poor hidden layer therefore stays poor, and is marked.
- **Covered text is a scanner's only under an image over more than half the page.** A signature or stamp saved with a white background also covers words, and taking those for a scanner's would lose the stamp's own text with no sign. A page scan may stand inside margins, so the bound is not the whole page. A smaller scan with its text stored under it is read twice.
- **An image that cannot be read does not fail the document**, and the list says which page lost what. A bare count cannot be acted on, and a fixed set of reasons would have every reader map its failures onto it. Only a document left with no text at all because the engine failed is an error, since an outage must not read as an empty file. An outage that begins midway, or over a scan with a typed page number, gives a partial reading with its gaps listed. An engine that is down and an image it cannot stand answer alike, so nothing could mark one as worth asking again.
- **What is read is what the document shows.** Word's hidden text, cropped-away parts of a picture and switched-off headers are quotations nobody could find; a form's values are what the form says. The exception is words under a picture of half the page or less: often only part of a line is covered, and dropping it could lose a clause the page shows.
- **A picture turned in Word is listed, not turned back.** Word keeps the turn on the placement and leaves the pixels alone, so a sideways photograph set upright would reach the recognizer sideways and answer noise. Turning it back needs the image decoded in `docx`, or a rule about turns and box positions that every recognizer must keep. The same document saved as a PDF is read, since a PDF is drawn as it is shown.
- **Images are found with no recognizer too.** Otherwise a scan would still read as nothing with no sign of it.
- **500 images.** A bound stops an abnormal file; scanned contracts of 150 pages are ordinary. An application that must answer fast sets a lower one.
- **Four at a time, not a setting.** The capacity is the recognizer's own `concurrency`. One at a time would add the time of drawing to that of recognizing, and leave the recognizer idle on a long Word file.
- **A PDF is read in a thread, and every image is drawn.** Drawing an A4 page takes about 2 s, and in the application's own process it would answer nobody for that long, page after page. A thread per call would be as many threads and canvases as there are uploads. Using the stored pixels of a page that is one upright image takes 0.07 s, and is not done: strips, layers and turned images must be drawn anyway, one engine is slower than the drawing, and a wrong guess about a mirrored or inverted image gives noise marked as text.
- **A fixed size of drawing, not the recognizer's limit.** The contract of `Ocr.Recognizer` states none, and every engine would have to for one caller.
- **Left out:**
  - TIFF images in Word files, until a recognizer reads TIFF; a scan in a PDF is read whatever its compression, since it is redrawn;
  - pictures turned or flipped in a Word file, which are listed;
  - what a scanner's own text misses, such as a stamp picture pasted over the scan;
  - `.doc`, `.odt`, `.rtf`, spreadsheets and slides;
  - comments, highlights and stamps added to a PDF;
  - handwriting, and images lying on their side, a photograph turned only by its EXIF orientation included;
  - text whose PDF font does not name its characters, which stays garbled;
  - confidence per line, and layout: columns, positions, styles, rows of a PDF table.
- **Refusals and floors:** the codes above, and the schemas' own. No kernel or analyzer surface changes; `telo release floor` measures the modules.
- **Bookkeeping:**
  - **Docs:** the contract beside `codec`'s extraction contract; `ocr`'s page "Reading the images of a document"; `pdf`'s text page, with what is read of forms and notes, how text under a picture is answered, how long a scan takes with one engine and with two, and that one `PDF.Text` reads its documents in one thread; `docx`'s README and docs, with TIFF, turned pictures and saving as PDF to read them, hidden text, crops, headers and the unread content.
  - **Benefits ledger:** "Text of PDF and Word files, scans included".
  - **Release fragments:** one `Added` per module; `pdf`'s names the changed code.
  - **License:** `modules/docx` is MIT and carries its `LICENSE`; the libraries it bundles are checked for theirs.

**Settle first:**
- That hidden text is told from shown text on real scans, by matching the page's text to its drawing operations. On generated PDFs the library draws a page's images with no text, reports where they stand, marks invisible text, tells a transparent image from an opaque one, and answers form values and typed notes with their places. Test on files from several scanners, and from ABBYY FineReader with text under the page image, where that image must take more than half the page.
- That the library and its drawing addon run in a worker thread on every platform the module ships for. Confirmed on one Linux machine: with A4 pages drawn in a thread, the main thread was at most 6 ms late.

**Verify**
- **PDF:** one fixture per row of the page table gives the stated result; a typed paragraph above and one below a scan give three segments in that order; a scan stored in strips is recognized once; an A3 and an A0 colour scan are read under Tesseract's defaults; no segment of a two-page typed file holds text of both pages.
- **Hidden text:** invisible text, and text under an opaque page picture, stored whole, in strips or inside a margin, are answered `recognized` without a `confidence`, alike with and without `recognition`, and call the recognizer not once; an opaque stamp over part of a typed line, and one over a whole short caption, leave the typed words exact and answer the stamp's own text as `recognized`, or list the stamp when there is no recognizer, also on a page with a full-page background picture; a typed page under a transparent watermark is exact.
- **Forms:** a form made by `PDF.FormFields` and filled in a viewer answers its values and ticks between the labels above and below them; a typed note is answered, a sticky note and a hidden field are not.
- **DOCX:** a file with a header, a nested numbered list, a table, a footnote, a text box, a tracked deletion and a picture gives exactly the expected segments; no segment has a `page`; a TIFF leaves the typed text and one entry naming the format; a picture cropped to its lower half answers only that half's lines; a picture turned a quarter, one turned a half, one flipped and one upright inside a turned group are each listed as turned or flipped and call the recognizer not once, one tilted by 5 degrees is read, and a picture standing once upright and once turned gives its text once and one entry; a hidden paragraph is absent; a file with a first-page letterhead and two sections sharing one header answers each once, and a first-page header that is switched off not at all.
- **Without `recognition`:** every existing `PDF.Text` test passes, apart from the changed code, the blank page's line and form values; a scan's page is in `unreadImages`.
- **Bounds:** with `maxImages: 2` a document of three different images lists the third, naming `maxImages`; one logo in three places, in each format, calls the recognizer once, holds its text three times and fits `maxImages: 1`; a small archive unpacking past `maxUncompressedBytes` is refused while memory stays near the bound; a file with an entity declaration is `ERR_DOCUMENT_UNREADABLE`.
- **Failures,** in the library's own tests, and once per reader: a stand-in failing once on an image gives its text; one failing twice lists the image and the typed text is answered; a one-page scan over a failing engine, and an overloaded recognizer, are `ERR_RECOGNITION_UNAVAILABLE`, which a plain `retry:` repeats; it repeats no other code; the same overloaded recognizer over a file with typed text answers that text and lists the image. A protected and a damaged file of each format are `ERR_DOCUMENT_UNREADABLE`.
- **Parallel:** a stand-in counts at most four calls in progress; a recognizer with `concurrency: 1` and `queueLimit: 0` reads a file of five images; cancelling stops all of them; while a ten-page scan is read, and a ten-page scan stored in strips, a timer of the same application is never more than 200 ms late; two scans read at once by one `PDF.Text` never hold two canvases; an application that has read a PDF exits by itself when its work is done.
- **Contract:** the slot of `Doubts` takes both kinds and a test kind over a stand-in converter, and refuses `PDF.Rasterizer`.
- **Examples:** the manifests above print the answers shown, the scans' text matched on its words.
