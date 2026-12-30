# I want a support chat on my website where each customer sees only their own conversations

`chat-widget` is a chat over Claude shown on another site. A stand-in shop's product page carries a corner button that opens it, the chat is told which product the page shows, visitors and signed-in customers each have their own conversations, and a conversation begun before signing in follows the customer into their account.

## What you'll see

The shop's page about a kettle, with "Chat with us" in the bottom corner and buttons to sign in as Alice or Bob. Open the chat without signing in and ask "Does it switch off by itself?": the answer streams in, and the model knows which product you mean. Sign in as Alice: the conversation is still there, now hers. Sign out: the chat starts empty again. Telo opens the page in your browser.

## Run it

```sh
git clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo
ANTHROPIC_API_KEY=sk-ant-... telo run ./examples/chat-widget
```

The key is the only thing to bring. The keys that sign tokens are wrapped by secrets derived from the host's seed: `telo run` at a terminal offers to generate one and keep it. The chat serves on port 8080 and the shop on 8081 (`PORT`, `SHOP_PORT`), state lives in `.data/chat-widget`, and `ANTHROPIC_BASE_URL` points the model at a gateway.

Anyone who can reach it may chat and every message is a paid model call, so the app caps what it spends: `MESSAGE_LIMIT` messages per hour across everybody (120 by default), 20 new visitor identities per address per hour, 64 KiB per message request and 2048 tokens per reply. **The shop signs anybody in as its two users, so put real authentication in front before exposing it** beyond your own machine.

## Try this

1. Open the chat from the button on the product page. The page's script tag names the product and the function that says who is signed in, and only the shop may frame the chat. [Test](tests/shows-the-chat-on-the-shop.yaml)
2. Ask a question without signing in, then open the chat in a second browser: it starts empty, and over the API each visitor lists only their own conversations and the other's address answers 404. The model is told the product inside your message. [Test](tests/keeps-visitors-apart.yaml)
3. Sign in as Alice with that conversation open: it moves to her, and the visitor no longer has it. [Test](tests/keeps-visitors-apart.yaml)
4. Sign out: the chat carries on as a visitor. A session that has ended is answered 401 at `/chat-token`, which the page reports as nobody signed in. [Test](tests/signs-in-at-the-shop.yaml)
5. Send more messages than the hour's allowance: the next one is answered `429` with a `Retry-After` header and starts no turn. [Test](tests/keeps-visitors-apart.yaml)

## How it works

Two applications, started as one. The chat (`telo.yaml`) starts the shop (`shop/telo.yaml`) with `App.Instance`; in your own setup the shop is your website.

**The chat on the shop's page.** `launcher:` on the `UiReact.App` serves `/_telo/ui/launcher.js`, and the product page loads it with one script tag. `frameAncestors:` lists the sites that may show the chat. `?product=kettle` in the script's address reaches the chat's page as `query.product`, and `Ui.Chat.messageContext` sends it with every message, held to the conversation's `messageContextType`. The model reads it as information inside the customer's message.

**Who is writing.** The mount of `/api/chat` accepts two credentials. A visitor's token is issued by the app's own `/api/visitor` route, within a budget per address. A customer's token is signed by the shop: the page's `getChatToken` function asks the shop's `/chat-token`, which signs a ten-minute token for whoever the session cookie names, and the chat checks it against the key the shop publishes at `/.well-known/jwks.json`. A session that has ended is answered 401, which the function reports as nobody signed in. `issuer` and `audience` are names the two agree on.

**Conversations are private.** Every conversation is owned by the caller who started it, and `Chat.Api` serves each caller only their own. When a customer signs in, the page posts its visitor token to `/api/account/claim`, which checks it and moves that visitor's conversations with `AiConversationSql.Transfer`.

**What it spends.** A guard on the `/api/chat` mount counts every `POST` but an upload and a stop against one shared `RateLimit.Guard`, and schedules remove the turn journal's old entries and uploads no message sent.

## Change it

- Show the chat inline: write an `<iframe name="telo:token-provider">` over the chat's address and answer its token request, as the embedding guide of the `ui-react` module shows.
- Let any site show the chat with `frameAncestors: "*"`, or name your own site there.
- Pass more than the product: add a property to `messageContextType`, bind it in `messageContext` and put it in the script's address.
- Drop `visitor:` and watch only signed-in customers be able to write.
- Put the chat behind a proxy: set the server's `trustProxy`, or every visitor shares one address's budget of identities.
