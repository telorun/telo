# I want a small web app without writing a frontend

## What you'll see

A two-page web app with a header menu: a home page greeting you with a link to a settings page. Telo opens it in your browser when it starts. No HTML or JavaScript is written.

## Run it

```
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-web/telo.yaml
```

It serves on port 8080 (set `PORT` to change it).

## Try this

1. Open `/` and read the greeting, then follow the link to `/settings`. [The test](tests/serves-both-pages.yaml) reads the UI documents of both pages and the header menu.
2. Use the header menu to switch between Home and Settings. [Same test](tests/serves-both-pages.yaml) checks both menu entries.

## How it works

Each page is a `Ui.Page` with a path and a list of children. `UiReact.App` takes a router holding the pages, with a layout whose header holds a `Ui.Navbar` with one item per page, and a theme. An `Http.Server` mounts that app at `/`, and the browser fetches the page documents from it and draws them. A `Telo.OpenUrl` boot target opens the address once the server is up. The app knows nothing about windows, so [hello-desktop](../hello-desktop/README.md) wraps it in a desktop shell unchanged.

## Change it

- Add a third page and a navbar item for it.
- Add a `Ui.Page` child of another type and see how it is drawn.
- Run it in a desktop window with `hello-desktop`.
