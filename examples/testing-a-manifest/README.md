# I want to test my manifest the way I run it

`testing-a-manifest` is one small app and the structure that makes both a unit test and an integration test of it possible. Each test is an ordinary application that reaches the very resources the app runs.

## What you'll see

A cart-pricing API with its `/docs` page, and a suite of two tests that run in their own kernels and print a pass line each.

```
cart/          Telo.Library — the pricing rule, exported as an instance
api/           Telo.Library — the route over it, exported as an instance
telo.yaml      Telo.Application — mounts the route on a port
tests/         one manifest per test
test-suite.yaml
```

## Run it

The suite finds its tests beside it, so run it from a copy of the files:

```sh
git clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo
telo run ./examples/testing-a-manifest/test-suite.yaml
```

To run the app itself, which opens its `/docs`:

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/testing-a-manifest/telo.yaml
```

Each test manifest runs in its own kernel, a few at a time, so nothing leaks between them: no shared port, no shared database, no ordering to get right.

## Try this

1. Price a small cart directly and read the three numbers the rule returns. The unit test calls the rule with no server and no HTTP. [Test](tests/prices-a-cart.yaml)
2. Price a subtotal of exactly 10000 cents and see the discount apply. That boundary is the value a wrong comparison operator gets wrong. [Test](tests/prices-a-cart.yaml)
3. Post a cart to the route and see 200 with the same priced body. The integration test stands its own server up and calls it over the network. [Test](tests/serves-the-api.yaml)
4. Post an item with no `quantity` and see 400: the route's request schema refuses it before the rule runs. [Test](tests/serves-the-api.yaml)

## How it works

An application cannot be imported, because it is a root. So anything a test needs to reach has to live in a `Telo.Library` and be listed in `exports.resources`. That is not a testing workaround; it is the same seam that lets a second application mount the same route.

Splitting the rule from the route keeps the unit test honest. `tests/prices-a-cart.yaml` imports `cart/` alone, so it cannot depend on a server, a port or a request shape. `tests/serves-the-api.yaml` imports `api/`, because what it asserts is the mapping between a request and the rule.

The integration test owns its server. It declares the server in the sequence's `with:` block, and a `with:` scope is created when the sequence starts and torn down when it ends. So the port is bound for exactly the length of the test and freed after it, the run exits on its own, and two tests can each stand up a server without coordinating.

`Assert.Equals` compares a whole result against a literal rather than probing one field at a time, so a field that appears, disappears or changes type fails the test where it happens.

## Change it

- Change `discountThresholdCents` in `cart/` and see the boundary test fail where the rule moved.
- Add a test for a third rule, such as free shipping, by exporting one more instance from `cart/`.
- Turn the 400 case into a table of malformed bodies, one `Assert.Equals` over all of them.
