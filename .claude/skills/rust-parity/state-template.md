# Rust parity campaign

## Charter

Decisions that bind every slice, filled by the user or by `decider` (each listed in the next PR).
The user corrects a line by editing it.

- **Goal:** every manifest test the Node suite passes passes on the Rust kernel; re-measured
  whenever `main` moves.
- **Controller hosting:** <how the Rust kernel runs a kind whose controller is written for Node>
- **Charter surface:** <public surface the charter's decisions approve the campaign to add>

### Build order

Taken in order, before any slice is picked from the ledger. Status: `pending` | `in-pr #<n>` |
`done`.

1. <step> — `pending`

## Ledger

Rebuilt from each sweep. One entry per missing capability, in pick order. Status: `pending` |
`in-pr #<n>` | `merged` | `needs-human` (with the reason) | `rejected` (with the user's reason).

- <capability> — unblocks <n> tests — `pending`

## History

One line per run: the sweep's numbers (head · Rust <green>/<target> · Node <green>/<discovered>),
the slice and its PR or why it stopped, decisions made outside a PR.

- `<time>` campaign opened
