---
name: lockdies
description: Audit package.json against its lockfile (npm/pnpm/Yarn/Bun) and the git index before committing or pushing, catching the staged-manifest/unstaged-lock trap that makes CI die at npm ci / frozen install while local is green. Use after editing dependencies, after an agent or bot touched package.json, or when CI fails with "not in sync" / "lockfile would have been modified".
---

# lockdies

Run `npx lockdies --json` in the repo root **after** staging (`git add`), because
the highest-value check reads the git index: what the commit will contain.

- Verdict `DIES AT INSTALL`: fix every `error` finding using its `fix` field,
  re-run until `SURVIVES INSTALL`. The usual fix is running the project's own
  package manager install and staging manifest + lockfile together — never
  hand-edit a lockfile, never delete it to make the error go away.
- `lock-fix-not-staged`: the fix already exists on disk. Just `git add` the lockfile.
- `multiple-lockfiles`: delete the stray lockfile only after confirming which
  manager the project uses (`packageManager` field wins); tell the user which you kept.
- Warnings: fix if cheap, otherwise report them verbatim.
- Never claim CI will pass from a clean lockdies run alone — it proves the
  frozen install will not die on manifest/lock drift, not that tests pass.
