# Editing in the browser

`DashboardUi.DashboardPages` holds the editor at `/-/edit` for a new dashboard, at `/-/edit/{name}` to change a saved one, and at `/-/copy/{name}` to begin a new one from any other. It needs a catalog with a `store`, and a caller who may edit.

## Building one

- **Add** a chart from the list on the left: press it, or drag it onto the grid. Each begins with a question the chosen dataset can answer; one the dataset cannot answer is greyed out. Marks, charts and maps of other libraries and the composites the catalog lists stand in the same list.
- **Place** it on the grid of twelve columns: drag it by its handle, and by the grip at its right edge to resize it. A section, a tab and a repeat take panels too.
- **Set** it in the form beside it, generated from what the chart takes: a dataset, its dimensions and measures are chosen from lists. A visual property such as a color is a field of the row, a fixed value or an expression. Everything is called by the `title` its dataset's model gives it, in the reader's language; beside an expression stands the name it is read by. The dashboard's own title is plain words, since a list shows it too. A field left empty shows in grey what then holds, and a value no field can show stands as YAML.
- **Let viewers filter** by a dimension from the dashboard's own form, shown while no panel is chosen. It writes the parameter, of the dimension's type, its control and the filter at once.
- **Let a press select** by adding a point selection to a chart. The chart is then left out of that filter, so its other values stay.

The picture is the real one, read from the datasets a moment after typing stops. A composite shows as its title, and is drawn once the dashboard is opened. **Preview** shows the whole without the editor around it.

## With the keyboard

`Tab` reaches everything. On a panel:

| Key | |
| --- | --- |
| the arrows | go to the panel before or after |
| `Enter` | goes to its form |
| `Shift` with `Left` or `Right` | narrower or wider by a column |
| `Ctrl` with an arrow | earlier or later |
| `Delete` | removes it |
| `Ctrl+Z`, `Ctrl+Shift+Z` | undo and redo |

What was done is announced. The form's **Stands in** moves a panel into a section or a tab, or out of it. On a narrow page moving is by keyboard and buttons as well.

## Saving

**Save** writes a version. One equal to what is stored writes none. A dashboard that is wrong is not saved: each mistake stands at its field and its panel, and one that no longer fits its catalog opens with its mistakes shown, everything else drawn.

- **History** lists the versions, and takes one back as the newest.
- **Someone else saved meanwhile:** the page says so and keeps your work, to be saved over theirs, or left for theirs. Where the dashboard was removed, your work is offered to be saved as a new one, under the first free name after its own where that is taken.
- **Unsaved changes** are asked about before the page is left, a version is taken back or theirs is opened.
- **YAML that cannot be read yet** stays in its field with the reason, whatever is chosen or undone in between. It counts as unsaved, and saving goes to that field until it is corrected or discarded.
- **Undo** goes back a hundred steps.
- **Its name** stays once it is saved, whatever is undone or pasted. To rename a dashboard, copy it.
- **A dashboard past what one may hold** is not saved, and the editor says which bound it passes. A stored one that holds more than is read opens as its text, to be shortened.

A dashboard the application declares cannot be changed. **Copy**, on its page, begins a new one from it: what is opened is saved under a name of its own, `sales-copy` for `sales`, and the one it came from stays as it is.

## As text

**Text** is the dashboard as YAML: copy it, download it, or paste another in its place. What no form shows, comments included, is kept as it is written and can be edited there. It is read as YAML 1.2, whatever version it names. A change that cannot be made in place, as in a text using anchors, writes the text anew without its comments, and asks before it does.

To make a dashboard part of the application, put the text into the catalog's `dashboards:` and turn each key into a reference, `dataset: sales` into `dataset: !ref sales`:

```yaml
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { sales: !ref sales }
dashboards:
  - kind: Dashboards.Dashboard
    name: north
    title: North
    cells:
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: revenueToDate
          title: Revenue to date
          query: { dataset: !ref sales, dimensions: [orderedAt], grains: { orderedAt: week }, measures: [revenueToDate] }
          chart:
            kind: Visualization.Plot
            marks: [{ kind: Visualization.LineMark, x: !cel "row.orderedAt", y: !cel "row.revenueToDate" }]
```

A dashboard declared under the name of a saved one stands in its place.

## On a page of your own

```yaml
kind: Ui.Page
metadata: { name: build }
path: /build
title: Build a dashboard
width: full
children:
  - { kind: Ui.Text, text: Build a dashboard, style: title }
  - { kind: DashboardUi.Editor, catalog: !ref catalog, basePath: /api/analytics }
```

The application needs `ui-react` 0.29.0 or later; on an older one the page says so in place of the editor. The editor is one browser file of 343 kB, 199 kB of it the YAML reader that keeps a document's comments. A browser keeps it until the module changes.

`dashboard` names the one to change, or is an expression over the page's `params`; without it a new one is made. With `copy: true` the one it names is saved as a new dashboard instead:

```yaml
kind: Ui.Page
metadata: { name: copyOne }
path: /copy/{dashboard}
title: Copy a dashboard
width: full
children:
  - { kind: Ui.Text, text: Copy a dashboard, style: title }
  - { kind: DashboardUi.Editor, catalog: !ref catalog, basePath: /api/analytics, dashboard: !cel "params.dashboard", copy: true }
```

Once saved, a new dashboard's name stands in the address as `-dashboard`, so a reload goes on with it. So does the new name of one that was removed meanwhile, before the one `dashboard` names.

## Who may edit

The catalog's `policy` decides, with `dashboards.edit` for the dashboard and `dashboards.use` for each part of the catalog. The lists offer only what the caller may use, and a preview reads as the caller. Without a `policy` a dashboard is changed by its owner.
