# Contributing

Zero dependencies, Node >= 18, `node --test` must stay green.

The one rule that matters: **skip, don't guess.** If lockdies cannot parse
something confidently (a prerelease range, a binary `bun.lockb`, a catalog:
specifier), it reports it as skipped or stays silent — it never invents a
finding. A false `DIES AT INSTALL` costs more trust than a missed trap.

New lockfile formats and package managers are welcome with: a real fixture
(not a hand-trimmed idealisation), a clean case, a drift case, and the exact
frozen-install error message CI would print. Keep the verdict binary.
