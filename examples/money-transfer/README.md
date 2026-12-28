# I want to move money between accounts and be sure an overdraft changes nothing

`money-transfer` is two accounts, a balance page and a transfer form. The balance check, the debit and the credit all happen inside one `SQLite.Transaction`, so nobody can spend the same money twice between the check and the write, and a refused transfer leaves every balance as it was.

## What you'll see

A page with the balances of two accounts (ada and grace) and a transfer form: the sending and receiving accounts, each picked from a list of owners, and an amount in cents. A transfer that fits shows how much moved and the balances change. An overdraft shows why it was refused and the balances stay put. The page re-reads the ledger every 5 seconds. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/money-transfer/telo.yaml
```

Nothing else is needed. The ledger is a SQLite file in the app's durable directory (under `.telo/state` in the workspace), so balances persist between runs. `PORT` changes the port.

The API answers the same way the page uses it:

```sh
curl -s localhost:8055/api/accounts
curl -s -XPOST localhost:8055/api/transfers -H 'content-type: application/json' \
  -d '{"from":1,"to":2,"amountCents":2500}'
curl -s -XPOST localhost:8055/api/transfers -H 'content-type: application/json' \
  -d '{"from":1,"to":2,"amountCents":999999999}'   # 409, and no balance moved
```

## Try this

1. Open the page and read the two balances. [Test](tests/shows-the-balances.yaml)
2. Transfer 2,500 cents from ada to grace. Ada's balance falls by 2,500 and Grace's rises by the same. [Test](tests/moves-money.yaml)
3. Transfer more than Ada holds. The page says why it was refused, and both balances are exactly what they were. [Test](tests/refuses-an-overdraft.yaml)
4. Run `telo check https://raw.githubusercontent.com/telorun/telo/stable/examples/money-transfer/broken.yaml`. It is the same app with one extra caller that writes outside the transaction, and the checker refuses it before it runs. [Test](tests/refuses-a-write-outside-the-transaction.yaml)

## How it works

The form posts to `/api/transfers`. The route hands `from`, `to` and `amountCents` to `transferTx`, a `SQLite.Transaction`, which opens a transaction and runs a sequence inside it: read the sender's balance, and only if it covers the amount, debit one account and credit the other. A throw anywhere rolls the whole thing back.

`moveMoney` is declared with `transaction:` rather than `connection:`:

```yaml
kind: SQLite.Command
metadata: { name: moveMoney }
transaction: !ref transferTx
```

`SQLite.Command`'s schema marks that slot `x-telo-requires-zone`, and `SQLite.Transaction`'s `steps:` slot marks itself `x-telo-provides-zone`. Together they say: *this statement is reachable only through that transaction's body*. The analyzer walks the call graph and enforces it. [`broken.yaml`](broken.yaml) is the same app with one extra caller that invokes the statement directly:

```
$ telo check https://raw.githubusercontent.com/telorun/telo/stable/examples/money-transfer/broken.yaml
error  SQLite.Command 'moveMoney' requires a SQL.Transaction zone on
       SQLite.Connection 'db', and the path
       moveMoney → payout → MoneyTransferBroken.targets[0]
       reaches the application's boot targets, which nothing encloses.
       the statement would execute outside any transaction.
       ZONE_REQUIREMENT_UNSATISFIED
```

The diagnostic names the path, not just the resource, which is the difference between a rule and a usable rule. A write that is transactional on the path you tested and not on the one you didn't is normally found in production; here it is found by `telo check`, and it works the same way for any kind that declares a zone, not just SQL.

**Why the decline is a return value, not a throw.** An overdraft answers `declined: true` and the transaction commits having written nothing, so the route renders 409 from `when: !cel "result.declined"`. A throw would work too, since anything raised inside the body rolls the transaction back, but a declined transfer is an expected outcome, not a failure. Modelling it as data keeps the 409 visible in the route's `returns:`. Its body is the problem shape (`code`, `detail`) the form's `failure` reads, so the page shows the route's own words.

The balances come from `GET /api/accounts`, read by a `Ui.Query` with `reloadEvery: 5s`, and a successful transfer invalidates that read so the page updates at once. The page reads the database, not the process, so it stays right with any number of copies of the app. That route is a `Crud.Reader` over the `accounts` collection, which speaks the collection contract, so the form's two account lists (`Ui.ChoiceField` over `Ui.CollectionOptions`) read and search the same endpoint. The table is created by an imperative migration: a declared table's seed rows are asserted on every boot, which would reset the balances, while `INSERT OR IGNORE` seeds them once.

## Change it

- Add a third account in the migration; it shows up in the balances and in both account lists.
- Make a declined transfer throw instead of return, and map the code in `catches:`.
- Add an audit row inside the transaction for every transfer, and see it vanish with a rollback.
- Move to PostgreSQL: import `postgres` instead of `sqlite` and replace the connection and schema kinds.
