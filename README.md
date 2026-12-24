<div align="center">

# lockdies
### Green locally. Dies at `npm ci`.

[![tests](https://img.shields.io/badge/tests-11%2F11-brightgreen)](#) [![zero dependencies](https://img.shields.io/badge/dependencies-0-blue)](#) [![license](https://img.shields.io/badge/license-MIT-lightgrey)](#)

![lockdies verdict card](assets/demo.svg)

**[Try it](#try-it-in-10-seconds) · [What it catches](#what-it-catches) · [How it works](#how-it-works) · [Limitations](#limitations)**

</div>

Your agent added `zod`, bumped React, ran install, staged `package.json` — and forgot the lockfile. Locally everything is green, because your disk already has the fix. The commit ships the old lock. Ten minutes later CI dies:

```
npm error `npm ci` can only install packages when your package.json and
package-lock.json are in sync. Missing: zod@^3.23.0 from lock file
```

Frozen installs can't catch this locally — they read your working tree, not your commit. `lockdies` reads **git's index**: the exact manifest + lockfile pair CI will receive, across **npm, pnpm, Yarn and Bun**, root and workspace manifests, in one offline command. Zero config, zero dependencies, no account, no network.

## Try it in 10 seconds

```sh
npx lockdies --demo   # watch it catch a commit that dies at npm ci
npx lockdies          # audit your repo (after git add — it reads the index)
```

Real output from the demo (a real temp git repo in the exact failure state):

```
lockdies — demo repo (agent staged package.json, forgot the lock) · npm · 2 declared deps checked
✗ [multiple-lockfiles] package-lock.json, yarn.lock
    package-lock.json + yarn.lock in one repo — someone ran the wrong package manager; the stray lockfile is stale and whichever CI picks, the other tree is unreviewed
    fix: keep only the npm lockfile, delete the rest, reinstall
✗ [lock-fix-not-staged] package-lock.json
    package.json is staged but the updated package-lock.json is modified and unstaged — locally green, but the commit ships the old lockfile and CI dies at npm ci
    fix: git add package-lock.json
✗ [staged-snapshot-drift] package.json
    in the staged snapshot (what you are about to commit): react: package.json asks ^19.0.0, package-lock.json recorded ^18.2.0 — manifest was edited (by hand, a bot, or an agent) without reinstalling; npm ci refuses
    fix: run npm install and commit package-lock.json with package.json
✗ [staged-snapshot-drift] package.json
    in the staged snapshot (what you are about to commit): zod@^3.23.0 (dependencies) is declared but absent from package-lock.json — npm ci dies: "Missing: zod@^3.23.0 from lock file"
    fix: run npm install and commit package-lock.json with package.json

VERDICT  DIES AT INSTALL  ·  4 error(s), 0 warning(s)
```

## What it catches

| Trap | The failure it prevents |
|---|---|
| **Staged manifest, unstaged lock fix** | The agent-era classic: fix exists on disk, commit ships the old lock, CI dies. Invisible to `npm ci` locally |
| **Staged-snapshot drift** | Audits the manifest+lock pair *inside the index* (`git show :package.json`), not your working tree |
| **Specifier drift** | `package.json` asks `^19.0.0`, lock recorded `^18.2.0` — hand/bot/agent edit without reinstall |
| **Missing from lock** | Declared dep with no lock entry/descriptor (`Missing: zod@… from lock file`) |
| **Locked version out of range** | Bad merge or hand-edited lock: locked `2.1.2` vs declared `^2.1.3` (real semver check, prereleases skipped not guessed) |
| **Multiple lockfiles** | `package-lock.json` + `yarn.lock`: someone ran the wrong manager; one tree is stale and unreviewed |
| **Manager mismatch** | `packageManager: pnpm@…` but only an npm lock exists — corepack runs pnpm against a foreign lock |
| **Lock not tracked / gitignored** | Lock exists on your disk, fresh CI clone has none |
| **Missing lockfile** | Deps declared, no lock: frozen install dies, unfrozen resolves an unreviewed tree every run |
| **Workspace drift** | A `packages/*` manifest changed, root lock didn't (npm/pnpm importers, `pnpm-workspace.yaml`) |
| **Shrinkwrap shadowing, ancient lockfileVersion, extraneous entries, binary `bun.lockb`** | Warnings: the lock you update isn't the lock CI reads |

Every finding ships its fix command. Output: terminal receipt (default), `--md` for a PR comment, `--json` for scripts/agents, `--svg card.svg` for a shareable verdict card, `--strict` as a CI/pre-commit gate (exit 1 on errors; warnings too under `--strict`).

Also ships as an agent skill: `skills/lockdies/SKILL.md` — point Claude Code / Codex at it and it audits the index before every push.

## How it works

1. Parses every manifest (root + workspaces) and the lockfile in its native format: npm `packages` map (v2/v3, v1 fallback), pnpm `importers:` (v6/v9), Yarn v1 + Berry descriptors, Bun text `bun.lock` (JSONC).
2. Compares recorded specifiers exactly, then checks the locked version actually satisfies the declared range with its own semver implementation.
3. Reads git state — staged, unstaged, untracked, tracked, ignored — and re-audits the **staged snapshot** as its own file set. That's the pair CI receives.
4. Verdict is binary: `SURVIVES INSTALL` or `DIES AT INSTALL`, evidence per finding. No score, no vibes.

## Why not just run the frozen install?

`npm ci --dry-run` / `pnpm install --frozen-lockfile` are the ground truth for one manager, on your working tree, if that manager is installed, and they still miss the staged/unstaged split, the stray second lockfile, the gitignored lock, and the `packageManager` mismatch. lockdies is the pre-commit receipt for all four managers at once; the frozen install remains the final word in CI.

## Limitations

- Direct dependencies only: it verifies the manifest↔lock contract a frozen install enforces, not the full transitive tree (peer resolution, overrides internals). `overrides`/`resolutions` edits that only change transitive picks are not detected.
- Prerelease ranges, `catalog:`, `patch:` and other non-registry specifiers are skipped, not guessed — a false `DIES AT INSTALL` would kill trust faster than a missed trap.
- Binary `bun.lockb` cannot be verified offline; it warns and tells you to migrate to text `bun.lock`.
- Yarn PnP (`.pnp.cjs`, no `node_modules`) descriptor checking still applies; PnP resolution itself is not simulated.
- It checks the index: stage first (`git add`), or the staged-snapshot checks have nothing to read. Working-tree drift is still reported either way.

## License

MIT
