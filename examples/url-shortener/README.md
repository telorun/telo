# I want to turn long links into short ones

## What you'll see

A web form, "Shorten a URL": paste an address, press **Shorten**, and get a short link back. Following the short link redirects to the original address. Telo opens the form in your browser. The same thing is available as a JSON API (`POST /links`), and an admin route lists every link.

## Run it

```
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/url-shortener/telo.yaml
```

It serves on port 8080 (set `PORT` to change it) and keeps its links in `./tmp/url-shortener.db` (`DB_FILE`). Nothing else needs to run.

## Try this

1. Shorten a URL with the form, or `POST /ui/api/shorten` with `{ "url": "https://…" }`: you get a generated code and a short URL, and something that is not an http(s) address is refused with a 400. [The test](tests/shortens-and-redirects.yaml) posts both.
2. Create a link under a code of your choice with `POST /links` and read back its short URL. [Same test](tests/shortens-and-redirects.yaml).
3. Open the short URL: a 302 whose `Location` is the original address. An unknown code is a 404. [Same test](tests/shortens-and-redirects.yaml).
4. Read `GET /admin/links` and find your link in the list. [Same test](tests/shortens-and-redirects.yaml).

## How it works

A thin root owns the server and the shared SQLite file, and wires three libraries, one per concern: `database` (the connection and the `links` and `clicks` tables), `redirect` (the public side) and `admin` (the listing). The root mounts them at `/`, `/links` and `/admin`, and mounts the form's API at `/ui/api` and the UI at `/ui`.

Follow one redirect. `GET /{code}` reaches the redirect library's `resolveAndRedirect` sequence. It first asks a `RateLimit.Guard` (60 requests per minute per client IP) whether the request may proceed. It then looks the code up through a `CacheMemory.View` over a SQL read: a hit skips SQL entirely, and a stale entry is served at once and refreshed in the background, so a redirect never waits on the database. If the code exists, a `Run.Detach` hands the click insert to the kernel and returns, so the 302 goes out without waiting for analytics. An unknown code answers 404.

Creating a link goes through the same guard, then inserts the row, and the route builds the short URL from the `site` need's address, or from the server's local address when nothing supplies it. The form's route differs only in generating the eight-character code itself.

## Change it

- Lower the rate limit's `limit` to 3 and watch the fourth creation in a minute answer 429 with `Retry-After`.
- Set `ttl` on the cache view to a few seconds and watch edits to a link show up.
- Add an expiry column to `links` and refuse an expired code with a 410.
- Mount `Http.Reference` at `/docs` to browse the API.
