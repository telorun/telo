---
status: draft
priority: low
depends-on: []
packages: []
refinement: not-started
---

# PDF SDK component spike

## Problem

Check how we can incorporate https://sdk.pdf.net/docs/v1/guides/getting-started

## Constraints

None.

## Surface

None — internal only. The spike builds a throwaway library and ships nothing.

## Vocabulary

None.

## Impact

**Performance:** None.
**Complexity:** None; the spike is discarded unless step 4 decides to build a module.

## Solution

An investigation in four steps, each with a pass/fail check:

1. **Bundles.** A throwaway `Telo.Library` with one `ui_react-1` browser entry, the SDK bundled in, built by the kernel. Pass: the page loads it with no `ERR_UI_COMPONENT_*` error.
2. **Renders.** A `Ui.ComponentExport` wrapping `PdfProviders`, `useLoadPdf` and `Viewport`, placed with `Ui.Component`, loading PDF bytes through `host.fetch`. Pass: the PDF shows with a trial license key.
3. **Saves.** Switch to the editor policy, build the document with `prepareDocument()` and PUT the bytes to a route, then `notifyChanged`. Pass: the saved file reopens with the edit.
4. **Scope.** From 1 to 3, write down what a real module covers (view only, view plus forms, or full editing), that only Free and Business tiers are supported (Enterprise needs a private registry), and the module's name, which cannot be `pdf` because that module exists.

Step 4's output, if the spike passes, is the input to a real plan.
