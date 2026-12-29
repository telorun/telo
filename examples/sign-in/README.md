# I want users to sign in and keep their own notes

## What you'll see

A notes page. Signed out, it offers a sign-in button; pressing it goes through an identity provider and back, and the page then lists your notes with create, edit and delete. Another user signs in to an empty list of their own and can never read, change or delete yours. Telo opens the page in your browser. The provider is a stand-in that ships with the example and signs `alice` in at once, so nothing is registered anywhere.

## Run it

```sh
git clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo
telo run ./examples/sign-in
```

The app serves on port 8080 and the stand-in provider on 8081 (`PORT`, `PROVIDER_PORT`). `STAND_IN_USER` changes who the stand-in signs in. To use a real provider set `PROVIDER_URL` and `CLIENT_ID`, and register `/auth/callback` at the address you open the app at (`http://localhost:<PORT>/auth/callback`, say). With the stand-in reachable publicly every visitor is signed in as `STAND_IN_USER`, so a real use sets `PROVIDER_URL`.

## Try this

1. Press the sign-in button and come back signed in: `GET /api/session` names the user and the home page reads it. The provider can return the code in the redirect's query or as a form POST (`RESPONSE_MODE`), and the sign-in works through `localhost` as well as `127.0.0.1`. [The test](tests/signs-in.yaml) signs in each way, even beside a stale state cookie.
2. Try to cheat the return: a `state` that is not the one in your cookie, or a replay of a code already used, is answered 400. [Same test](tests/signs-in.yaml).
3. Write, list, edit and delete a note as `alice`, then sign in as `bob` over the same database: his list is empty, and her note answers 404 to him exactly as one that does not exist. A request with no session is 401. [The test](tests/keeps-notes-apart.yaml).
4. Give the app a public address and provider address (the `site` and `provider` needs): sign-in sends the browser to the provider's public address and returns it to the site's, with a `Secure` state cookie. [The test](tests/public-site.yaml).

## How it works

Follow one sign-in. `GET /auth/login` sets a state cookie (`notes-state`) and redirects to `<provider>/authorize` with `client_id`, `redirect_uri`, `state` and `response_mode`. The `redirect_uri` is `/auth/callback` at the site's address when the page is opened there, and otherwise on the host the browser used, so the state cookie returns with it whether the page is opened as `localhost` or `127.0.0.1`. The provider answers with a code and the same state. `GET|POST /auth/callback` checks the state against the cookie, trades the code at `<provider>/token` with `HttpClient`, and starts a session in `Session.Sessions` (the `notes-session` cookie); a mismatched state, an unknown code or an already used one is a 400.

The stand-in (`identity-provider/`, started with `App.Instance`) authenticates nobody: `/authorize` answers with the code in the redirect's query or as a self-submitting form, and `/token` redeems a code exactly once.

Sessions live in the same SQLite file as the notes (`DB_FILE`, `sign-in.db` in the working directory), so a restart signs nobody out; a browser holding a session the server no longer has is shown a sign-in again. The server's mounts carry the rule: `/auth` and `/` allow anonymous callers, `/api` lets the session cookie verify who is calling, and `/api/notes` has no `anonymous` allowance, so a request without a session is answered 401. `GET /api/session` answers `{ user }`, `""` when nobody is signed in.

`/api/notes` serves the collection contract the page's listing reads: `GET /` (a page, filtered by `text.contains`, sorted by `updatedAt`), `GET /{id}`, `POST /`, `PATCH /{id}` (a merge patch of `text`; clearing it is a 400 `required` issue at `/body/text`) and `DELETE /{id}`. Each note is stored with its owner's subject and every statement is held to the caller's own rows, which is why another user's note is a 404. A write must come from the page's own origin: the session cookie is refused on a cross-origin write.

Cookies are `Secure` when the site's address is https and not otherwise, so the app works over plain http on this machine. A `form_post` return that arrives cross-site needs `SameSite=None` over https, which a desktop host avoids because it re-submits the form from the app's own origin; the "Providing needs" guide shows this app wrapped in a desktop window.

## Change it

- Set `RESPONSE_MODE=form_post` and sign in again.
- Run a second stand-in user by starting another copy with `STAND_IN_USER=bob` on other ports and see the notes stay apart.
- Point `PROVIDER_URL` at a real provider and register its callback.
- Add a `title` to a note and see the listing and form follow.
