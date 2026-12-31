# Control sizes

Every control a screen draws — a button, an input, a menu, a badge, a pager — comes
in five steps, `xs`, `sm`, `md`, `lg` and `xl`, written `Ui.Size`. A step is a
name, never a length: what it measures is the brand's, the
[`control-height.<step>`](design-tokens.md#control-heights) tokens, so changing
the look of a step is a token change and the manifest never says how many pixels
anything is.

## Where `size` is written

`size` is a member of the elements that draw controls, and of nothing else:

| Element | What the step reaches |
| --- | --- |
| [`Ui.TextButton`, `Ui.IconButton`](presses.md#button-displays) | the button |
| [`Ui.Badge`, `Ui.Menu`, `Ui.Tabs`, `Ui.List`, `Ui.Markdown`](nodes.md) | that node |
| [`Ui.Form`](form.md), `Ui.Prompt` | every field and action of the form |
| [`Ui.Filters`](filters.md) | every control of the bar |
| [`Ui.Listing`](listing.md) | its toolbar, sort, pager, row actions, delete, empty state and create button, and the controls of its layout |
| [`Ui.Chat`](chat.md) | everything the chat draws, its button displays included |
| [`Ui.Navbar`, `Ui.NavigationColumn`](navigation.md) | the navigation they draw |

A `Ui.Box`, `Ui.Stack`, `Ui.Card`, `Ui.Columns`, `Ui.Bar` or `Ui.QueryView`, a field kind and a plain `Ui.Link`
take none: they draw no control of their own, and a `size` there is refused
(`SCHEMA_VIOLATION`). A link drawn as a button takes its step from the button
display it names.

`Ui.Dialog`, `Ui.Drawer`, `Ui.Panel`, `Ui.Aside` and `Ui.CardLayout` also have a
`size`, and it is a **width** (`sm`, `md`, `lg`, and `full` for a dialog or
drawer), not a control step. The two never mix: the application-wide step never
changes a surface's width.

## Which step a control gets

The first that is written wins:

1. the element's own `size`;
2. the step of the element that draws it as a part — a listing's toolbar and
   pager follow the listing, a chat's buttons follow the chat;
3. the application's `defaults.elements.<element>.size`;
4. the application's `defaults.size`;
5. `md`.

So `size: lg` on a listing makes its pager, its sort and its create button large
at once, a button inside it that writes `size: sm` stays small, and an
application that wants every button compact sets `defaults.elements.button.size`
once. See [the application's defaults](defaults.md).

```yaml
kind: Ui.Listing
metadata: { name: tasks }
source: !ref taskSource
model: !ref task
size: sm
```
