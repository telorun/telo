# I want to receive order webhooks and survive forged and repeated deliveries

`order-webhook` is a webhook receiver for the things providers actually do: sign each delivery, send the same one again until they get a 2xx, and expect an answer before the work is done. A control room plays the provider, so you can send a signed order, replay it and send a forged one, and see what the receiver did.

## What you'll see

A page on `/` with two buttons, "Send a signed order" and "Send a forged order", and a strip of counts: orders received, orders awaiting fulfilment and deliveries sent. Under it, the list of orders received, each with a Replay action and its fulfilment status, and the list of deliveries sent with the provider's reply (`202` `fresh`, `202` `replayed` or `401` `refused`). The page re-reads the database every 5 seconds. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/order-webhook/telo.yaml
```

Nothing else is needed, and nobody has to know the shared secret: the app asks for a generated key, which Telo derives from the host's secret seed. On a terminal, `telo run` offers to create the seed and save it in the workspace's sensitive env file the first time. The orders live in a SQLite file in the app's durable directory (under `.telo/state` in the workspace). `SWEEP_EVERY` sets how often fulfilment runs and `PORT` the port.

## Try this

1. Press "Send a signed order". The receiver answers `202 fresh`, the order appears once in the received list as awaiting fulfilment, and a few seconds later the background sweep marks it sent. [Test](tests/fulfils-in-the-background.yaml)
2. Press Replay on that order. The same delivery arrives again and is answered `202 replayed`. The received list still shows the order once, and the sent list shows both deliveries. [Test](tests/sends-and-replays-from-the-page.yaml)
3. Press "Send a forged order". The signature is wrong, so the receiver answers `401 refused` and creates nothing. [Test](tests/sends-and-replays-from-the-page.yaml)
4. Do the same from a terminal. Start the app with a secret you made, sign the exact bytes of the body with it and send the same delivery twice: the first reply says `fresh`, the second `replayed`, and one order exists.

   ```sh
   export WEBHOOK_SECRET=$(openssl rand -hex 32)
   telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/order-webhook/telo.yaml
   ```

   ```sh
   body='{"deliveryId":"dlv_1","orderId":"ord_1","amountCents":4999,"currency":"EUR"}'
   sig=$(printf %s "$body" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" | cut -d' ' -f2)
   curl -s -XPOST localhost:8099/webhooks/orders -H 'content-type: application/json' \
     -H "x-signature: sha256=$sig" -d "$body"
   ```

   [Test](tests/accepts-a-redelivery.yaml)

## How it works

The receiver is the `/webhooks` mount. Before any route runs, the server's `AuthSignature.Verifier` recomputes the HMAC over the raw body and compares it with the `x-signature` header, so a forged delivery is refused with 401 before its body is parsed.

The `POST /webhooks/orders` route wraps its work in `Idempotency.Once`, keyed by the delivery id. The first delivery claims the key, inserts the order and a pending fulfilment row, and stores the result. A redelivery finds the stored result and replays it without running the body, so the reply says `replayed` and no second order exists. The route answers `202` straight away: fulfilment is not done inline. A `Schedule.Interval` sweeps the pending rows in the background and marks them sent.

The buttons are a provider. `sendOrder` builds a delivery with a fresh id, `deliver` signs the exact body bytes with `Crypto.Hmac` and posts it to the receiver's own URL with `HttpClient.Request`, and every reply is logged in a `deliveries` table. Replay reads the stored order and sends the same delivery id again. A forged delivery is signed with the wrong key.

The idempotency keys live in `kv-store-memory`, so replays are recognised while the app runs. Swapping the store for `kv-store-redis` or `kv-store-sql` keeps the guarantee across a restart and across copies of the app. The page reads the database, not the process.

## Change it

- Start the app with another `WEBHOOK_SECRET` and send the `curl` request above signed with the old one: it is refused with 401, while the buttons keep working because the page signs with the secret the receiver verifies with.
- Use `kv-store-sql` for the idempotency store, restart the app and replay an order from before the restart.
- Lower `claimTtl` and `ttl` and replay after they pass to see when a delivery stops being recognised.
- Let the sweep do real work: call an API for each pending fulfilment instead of marking it sent.
